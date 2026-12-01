/**
 * HTTP-level tests with Vitest + Supertest.
 *
 * These exercise the real Express app (routing, auth middleware, validation,
 * error mapping) against a real PostgreSQL schema — no mocks.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createTestContext, type TestContext } from '../helpers.ts';

let ctx: TestContext;
let app: Express;

beforeAll(async () => {
  ctx = await createTestContext();
  const { createApp } = await import('../../apps/api/src/app.ts');
  app = createApp(ctx.container);
}, 120_000);

afterAll(async () => {
  await ctx?.cleanup();
});

describe('GET /api/health', () => {
  it('reports database, cache, vector and storage state', async () => {
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks.database).toBe('ok');
    expect(res.body.checks.vector).toBe('pgvector');
    expect(['redis', 'memory']).toContain(res.body.checks.cache);
    expect(['local', 'supabase']).toContain(res.body.checks.storage);
  });
});

describe('Auth flow', () => {
  const creds = { email: 'http.tester@example.com', displayName: 'HTTP Tester', password: 'password123' };

  it('registers, sets a refresh cookie and returns an access token', async () => {
    const res = await request(app).post('/api/auth/register').send(creds).expect(201);
    expect(res.body.user.email).toBe(creds.email);
    expect(res.body.accessToken).toMatch(/^ey/);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((c) => c.startsWith('chat_rt='))).toBe(true);
  });

  it('rejects a duplicate registration with 409', async () => {
    const res = await request(app).post('/api/auth/register').send(creds).expect(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('rejects a short password with 422', async () => {
    // 422 = validation failed (well-formed request, invalid semantics).
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'weak@example.com', displayName: 'Weak', password: 'short' })
      .expect(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects bad credentials with 401', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: creds.email, password: 'wrong-password' })
      .expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('requires a token for protected routes', async () => {
    await request(app).get('/api/conversations').expect(401);
  });
});

describe('Conversations and messages over HTTP', () => {
  let token = '';
  let otherId = '';

  beforeAll(async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'http.tester@example.com', password: 'password123' })
      .expect(200);
    token = login.body.accessToken;

    const other = await request(app)
      .post('/api/auth/register')
      .send({ email: 'http.other@example.com', displayName: 'Other Person', password: 'password123' })
      .expect(201);
    otherId = other.body.user.id;
  }, 60_000);

  it('creates a direct conversation', async () => {
    const res = await request(app)
      .post('/api/conversations/direct')
      .set('authorization', `Bearer ${token}`)
      .send({ userId: otherId })
      .expect(201);
    expect(res.body.conversation.type).toBe('direct');
    expect(res.body.conversation.members).toHaveLength(2);
  });

  it('sends a message and returns it with a sequence number', async () => {
    const convs = await request(app)
      .get('/api/conversations')
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    const convId = convs.body.conversations[0].id;

    const sent = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set('authorization', `Bearer ${token}`)
      .send({ clientId: 'http-1', body: 'Hello over HTTP', type: 'text' })
      .expect(201);

    expect(sent.body.message.seq).toBe(1);
    expect(sent.body.message.body).toBe('Hello over HTTP');

    // Idempotency: the same clientId returns the same message.
    const again = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set('authorization', `Bearer ${token}`)
      .send({ clientId: 'http-1', body: 'Hello over HTTP', type: 'text' })
      .expect(200);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.message.id).toBe(sent.body.message.id);
  });

  it('finds the message through PostgreSQL full-text search', async () => {
    const res = await request(app)
      .get('/api/search?q=Hello')
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    const results = res.body.results ?? res.body.messages ?? [];
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].messageId).toBeTruthy();
  });

  it('marks a conversation as read', async () => {
    const convs = await request(app)
      .get('/api/conversations')
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    const convId = convs.body.conversations[0].id;

    const res = await request(app)
      .post(`/api/conversations/${convId}/read`)
      .set('authorization', `Bearer ${token}`)
      .send({})
      .expect(200);
    expect(res.body.lastReadSeq).toBeGreaterThan(0);
  });

  it('denies non-members access to another conversation', async () => {
    const convs = await request(app)
      .get('/api/conversations')
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    const convId = convs.body.conversations[0].id;

    const outsider = await request(app)
      .post('/api/auth/register')
      .send({ email: 'outsider@example.com', displayName: 'Out Sider', password: 'password123' })
      .expect(201);

    await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set('authorization', `Bearer ${outsider.body.accessToken}`)
      .expect(403);
  });
});

describe('AI assistant endpoints', () => {
  let token = '';

  beforeAll(async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'http.tester@example.com', password: 'password123' })
      .expect(200);
    token = login.body.accessToken;
  }, 60_000);

  it('reports assistant status with a provider name', async () => {
    const res = await request(app)
      .get('/api/ai/status')
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body.assistant).toBeTruthy();
    expect(res.body.provider).toBeTruthy();
  });

  it('creates the private assistant thread on demand', async () => {
    const res = await request(app)
      .get('/api/ai/thread')
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body.conversationId).toBeTruthy();
  });
});
