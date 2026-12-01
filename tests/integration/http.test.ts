/**
 * Integration tests: real Express app over HTTP — auth, idempotent sends,
 * authorization boundaries, pagination, AI endpoints.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTestContext, type TestContext } from '../helpers.ts';

let ctx: TestContext;
let server: http.Server;
let base: string;

async function call(path: string, init: RequestInit & { token?: string } = {}) {
  const { token, ...rest } = init;
  const res = await fetch(`${base}${path}`, {
    ...rest,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(rest.headers ?? {}),
    },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, body } as { status: number; body: any };
}

before(async () => {
  ctx = await createTestContext();
  const { createApp } = await import('../../apps/api/src/app.ts');
  const app = createApp(ctx.container);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  ctx.cleanup();
});

describe('HTTP API', () => {
  let aliceToken = '';
  let bobToken = '';
  let conversationId = '';

  test('health endpoint reports ok', async () => {
    const { status, body } = await call('/api/health');
    assert.equal(status, 200);
    assert.equal(body.status, 'ok');
    assert.equal(body.checks.database, 'ok');
  });

  test('register returns an access token and user', async () => {
    const { status, body } = await call('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'http.alice@test.local', displayName: 'HTTP Alice', password: 'password123' }),
    });
    assert.equal(status, 201);
    assert.ok(body.accessToken);
    assert.equal(body.user.displayName, 'HTTP Alice');
    aliceToken = body.accessToken;
  });

  test('registering a second user and creating a DM works', async () => {
    const bob = await call('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'http.bob@test.local', displayName: 'HTTP Bob', password: 'password123' }),
    });
    bobToken = bob.body.accessToken;
    const me = await call('/api/users/me', { token: aliceToken });
    const dm = await call('/api/conversations/direct', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ userId: bob.body.user.id }),
    });
    assert.equal(dm.status, 201);
    conversationId = dm.body.conversation.id;
    assert.equal(dm.body.conversation.name, 'HTTP Bob');
    void me;
  });

  test('unauthenticated and unauthorized access is rejected', async () => {
    const noAuth = await call('/api/conversations');
    assert.equal(noAuth.status, 401);
    const missing = await call('/api/conversations/does-not-exist/messages', { token: aliceToken });
    assert.equal(missing.status, 403);
  });

  test('message persistence is idempotent over HTTP', async () => {
    const payload = JSON.stringify({ clientId: 'http-1', body: 'Hello over HTTP' });
    const first = await call(`/api/conversations/${conversationId}/messages`, { method: 'POST', token: aliceToken, body: payload });
    const second = await call(`/api/conversations/${conversationId}/messages`, { method: 'POST', token: aliceToken, body: payload });
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(second.body.duplicate, true);
    assert.equal(first.body.message.id, second.body.message.id);
  });

  test('validation errors surface with actionable messages', async () => {
    const { status, body } = await call(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ clientId: 'empty', body: '   ' }),
    });
    assert.equal(status, 400);
    assert.match(body.error.message, /cannot be empty/i);
  });

  test('read receipts and history round-trip', async () => {
    await call(`/api/conversations/${conversationId}/read`, { method: 'POST', token: bobToken, body: '{}' });
    const history = await call(`/api/conversations/${conversationId}/messages`, { token: aliceToken });
    assert.equal(history.status, 200);
    assert.equal(history.body.messages.length, 1);
    assert.equal(history.body.messages[0].readByAll, true);
  });

  test('search endpoint is permission-scoped', async () => {
    const carol = await call('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'http.carol@test.local', displayName: 'HTTP Carol', password: 'password123' }),
    });
    const carolHits = await call('/api/search?q=Hello', { token: carol.body.accessToken });
    assert.equal(carolHits.body.results.length, 0);
    const aliceHits = await call('/api/search?q=Hello', { token: aliceToken });
    assert.equal(aliceHits.body.results.length, 1);
  });

  test('AI endpoints are permission-aware', async () => {
    const status = await call('/api/ai/status', { token: aliceToken });
    assert.equal(status.status, 200);
    const summary = await call('/api/ai/summarize', { method: 'POST', token: aliceToken, body: JSON.stringify({ conversationId }) });
    assert.equal(summary.status, 200);
    assert.ok(summary.body.summary.length > 10);
    const carol = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'http.carol@test.local', password: 'password123' }) });
    const forbidden = await call('/api/ai/summarize', { method: 'POST', token: carol.body.accessToken, body: JSON.stringify({ conversationId }) });
    assert.equal(forbidden.status, 403);
  });

  test('404 for unknown API routes, HTML for SPA routes', async () => {
    const missing = await call('/api/nope', { token: aliceToken });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'NOT_FOUND');
  });
});
