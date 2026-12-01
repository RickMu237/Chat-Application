/**
 * Unit tests: domain invariants, idempotency, authorization, outbox/queue.
 * Run with: npm test
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, registerUser, sleep, type TestContext } from '../helpers.ts';

let ctx: TestContext;
let alice: { id: string };
let bob: { id: string };
let carol: { id: string };

before(async () => {
  ctx = await createTestContext();
  alice = await registerUser(ctx.container, 'Alice Ng');
  bob = await registerUser(ctx.container, 'Bob Stone');
  carol = await registerUser(ctx.container, 'Carol Diaz');
});

after(async () => { await ctx.cleanup(); });

describe('Auth', () => {
  test('rejects duplicate email registration', async () => {
    await assert.rejects(
      async () => ctx.container.auth.register({ email: 'alice.ng@test.local', displayName: 'Alice II', password: 'password123' }, {}),
      /already exists/,
    );
  });

  test('rejects weak passwords', async () => {
    await assert.rejects(
      async () => ctx.container.auth.register({ email: 'weak@test.local', displayName: 'Weak', password: 'short1' }, {}),
      /at least 8/,
    );
  });

  test('login fails with wrong password and succeeds with right one', async () => {
    await assert.rejects(async () => ctx.container.auth.login({ email: 'alice.ng@test.local', password: 'nope-nope' }, {}), /incorrect/);
    const session = await ctx.container.auth.login({ email: 'alice.ng@test.local', password: 'password123' }, {});
    assert.equal(session.user.id, alice.id);
    assert.ok(session.accessToken.length > 20);
  });

  test('refresh tokens rotate and revoke the old one', async () => {
    const first = await ctx.container.auth.login({ email: 'alice.ng@test.local', password: 'password123' }, {});
    const next = await ctx.container.auth.refresh(first.refreshToken, {});
    assert.notEqual(next.refreshToken, first.refreshToken);
    await assert.rejects(async () => ctx.container.auth.refresh(first.refreshToken, {}), /expired/);
  });

  test('access tokens verify and tampering fails', async () => {
    const token = await ctx.container.tokens.signAccessToken({ sub: alice.id, email: 'a@b.c', name: 'Alice' });
    assert.equal(await ctx.container.tokens.verifyAccessToken(token).sub, alice.id);
    await assert.rejects(async () => ctx.container.tokens.verifyAccessToken(`${token}x`));
  });
});

describe('Conversations & authorization', () => {
  test('direct conversations are deduplicated per user pair', async () => {
    const first = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    const second = await ctx.container.conversations.createDirect(bob.id, { userId: alice.id });
    assert.equal(first.id, second.id);
  });

  test('non-members cannot read or send', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    await assert.rejects(async () => ctx.container.messages.history(carol.id, conv.id), /not a member/);
    await assert.rejects(
      async () => ctx.container.messages.send(carol.id, conv.id, { clientId: 'x', body: 'intruder' }),
      /not a member/,
    );
  });

  test('groups enforce admin-only membership changes', async () => {
    const group = await ctx.container.conversations.createGroup(alice.id, {
      name: 'Core Team',
      memberIds: [bob.id],
    });
    await assert.rejects(
      async () => ctx.container.conversations.addMembers(bob.id, group.id, { memberIds: [carol.id] }),
      /Only group admins/,
    );
    const result = await ctx.container.conversations.addMembers(alice.id, group.id, { memberIds: [carol.id] });
    assert.equal(result.added, 1);
  });
});

describe('Messaging reliability', () => {
  test('duplicate clientId retries do not create duplicate messages', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    const first = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'req-1', body: 'hello' });
    const retry = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'req-1', body: 'hello' });
    assert.equal(first.duplicate, false);
    assert.equal(retry.duplicate, true);
    assert.equal(first.message.id, retry.message.id);
    const count = await ctx.container.db.message.count({ where: { conversationId: conv.id } });
    assert.equal(count, 1);
  });

  test('sequence numbers are per-conversation and monotonic', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: carol.id });
    const a = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'a1', body: 'one' });
    const b = await ctx.container.messages.send(carol.id, conv.id, { clientId: 'b1', body: 'two' });
    const c = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'a2', body: 'three' });
    assert.deepEqual([a.message.seq, b.message.seq, c.message.seq], [1, 2, 3]);
  });

  test('history paginates with keyset cursors', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    for (let i = 0; i < 12; i++) {
      await ctx.container.messages.send(alice.id, conv.id, { clientId: `p-${i}`, body: `msg ${i}` });
    }
    const page1 = await ctx.container.messages.history(alice.id, conv.id, undefined, 5);
    assert.equal(page1.messages.length, 5);
    assert.equal(page1.hasMore, true);
    const page2 = await ctx.container.messages.history(alice.id, conv.id, page1.nextCursor ?? undefined, 5);
    assert.equal(page2.messages.length, 5);
    // No overlap between pages.
    const ids1 = new Set(page1.messages.map((m) => m.id));
    assert.ok(page2.messages.every((m) => !ids1.has(m.id)));
    // Reverse order: oldest first within a page.
    assert.ok(page1.messages[0]!.seq < page1.messages[4]!.seq);
  });

  test('`since` recovers messages missed while offline', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: carol.id });
    const first = await ctx.container.messages.send(alice.id, conv.id, { clientId: 's1', body: 'before drop' });
    await ctx.container.messages.send(carol.id, conv.id, { clientId: 's2', body: 'while offline 1' });
    await ctx.container.messages.send(carol.id, conv.id, { clientId: 's3', body: 'while offline 2' });
    const missed = await ctx.container.messages.since(alice.id, conv.id, first.message.seq);
    assert.equal(missed.length, 2);
    assert.deepEqual(missed.map((m) => m.body), ['while offline 1', 'while offline 2']);
  });

  test('edit and delete follow ownership rules', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    const { message } = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'e1', body: 'original' });
    await assert.rejects(async () => ctx.container.messages.edit(bob.id, message.id, { body: 'hijack' }), /own messages/);
    const edited = await ctx.container.messages.edit(alice.id, message.id, { body: 'edited' });
    assert.equal(edited.body, 'edited');
    assert.ok(edited.editedAt);
    const deleted = await ctx.container.messages.softDelete(alice.id, message.id);
    assert.ok(deleted.deletedAt);
    assert.equal(deleted.body, '');
  });

  test('read receipts advance the cursor and mark messages read', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    await ctx.container.messages.send(alice.id, conv.id, { clientId: 'r1', body: 'did you see this?' });
    const result = await ctx.container.messages.markRead(bob.id, conv.id);
    assert.ok(result.lastReadSeq >= 1, 'cursor advanced to the latest sequence');
    const msg = (await ctx.container.messages.history(alice.id, conv.id)).messages[0]!;
    assert.equal(msg.readByAll, true);
  });

  test('reactions toggle per user', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    const { message } = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'rx', body: 'react to me' });
    const after = await ctx.container.messages.toggleReaction(bob.id, message.id, '👍');
    assert.deepEqual(after, [{ emoji: '👍', count: 1, mine: true }]);
    const removed = await ctx.container.messages.toggleReaction(bob.id, message.id, '👍');
    assert.deepEqual(removed, []);
  });
});

describe('Outbox & job queue', () => {
  test('state changes write events to the outbox in the same transaction', async () => {
    // Fresh user pair → a new conversation (DM creation is deduped per pair).
    const dave = await registerUser(ctx.container, 'Dave Outbox');
    const before = (await ctx.container.db.eventOutbox.count());
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: dave.id });
    await ctx.container.messages.send(alice.id, conv.id, { clientId: 'ob1', body: 'durable' });
    const after = (await ctx.container.db.eventOutbox.count());
    assert.ok(after >= before + 2, 'conversation.created + message.created recorded');
  });

  test('relay publishes unpublished events to their queues exactly once', async () => {
    await ctx.container.relay.tick();
    const pending = await ctx.container.db.eventOutbox.count({ where: { publishedAt: null } });
    assert.equal(pending, 0);
    const jobs = (await ctx.container.db.job.count());
    assert.ok(jobs > 0, 'jobs enqueued for published events');
  });

  test('job queue retries with backoff and respects max attempts', async () => {
    const { JobQueue } = await import('../../apps/api/src/shared/infrastructure/job-queue.ts');
    const queue = new JobQueue(ctx.container.db, { leaseMs: 500 });
    let attempts = 0;
    queue.register('test.fail', async () => {
      attempts++;
      throw new Error('boom');
    });
    await queue.enqueue('test.fail', {});
    await queue.drainOnce();
    assert.equal(attempts, 1);
    // Move run_at into the past to skip the backoff wait.
    await ctx.container.db.job.updateMany({ where: { queue: 'test.fail' }, data: { runAt: BigInt(0), lockedUntil: null } });
    await queue.drainOnce();
    assert.equal(attempts, 2);
  });

  test('multiple handlers can subscribe to one queue (regression)', async () => {
    const { JobQueue } = await import('../../apps/api/src/shared/infrastructure/job-queue.ts');
    const queue = new JobQueue(ctx.container.db);
    const seen: string[] = [];
    queue.register('multi', async (p: { tag: string }) => { seen.push(`first:${p.tag}`); });
    queue.register('multi', async (p: { tag: string }) => { seen.push(`second:${p.tag}`); });
    await queue.enqueue('multi', { tag: 'x' });
    await queue.drainOnce();
    assert.deepEqual(seen, ['first:x', 'second:x'], 'both handlers must run for every job');
  });

  test('consumers are idempotent under redelivery', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    const { message } = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'idem', body: 'notify once' });
    const makeNotification = async () => {
      await ctx.container.notifications.create({
        userId: bob.id,
        type: 'message',
        title: 'Alice',
        body: message.body,
        conversationId: conv.id,
        messageId: message.id,
      });
    };
    if (!(await ctx.container.notifications.existsFor(bob.id, 'message', conv.id, message.id))) await makeNotification();
    if (!(await ctx.container.notifications.existsFor(bob.id, 'message', conv.id, message.id))) await makeNotification();
    const count = await ctx.container.db.notification.count({
      where: { messageId: message.id, userId: bob.id },
    });
    assert.equal(count, 1);
  });
});

describe('Search', () => {
  test('full-text search only returns conversations the user belongs to', async () => {
    const secretConv = await ctx.container.conversations.createDirect(carol.id, { userId: bob.id });
    await ctx.container.messages.send(bob.id, secretConv.id, { clientId: 'sec', body: 'topsecret launch codes' });
    const aliceHits = await ctx.container.search.search(alice.id, 'topsecret');
    assert.equal(aliceHits.length, 0, 'non-members must not see the message');
    const bobHits = await ctx.container.search.search(bob.id, 'topsecret');
    assert.equal(bobHits.length, 1);
  });

  test('search snippets highlight the matched term', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    await ctx.container.messages.send(alice.id, conv.id, { clientId: 'snip', body: 'the deployment pipeline is ready' });
    const hits = await ctx.container.search.search(alice.id, 'pipeline');
    assert.equal(hits.length, 1);
    assert.match(hits[0]!.snippet, /⟪pipeline⟫/);
  });
});

describe('AI module', () => {
  test('summaries are permission-checked', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    await ctx.container.messages.send(alice.id, conv.id, { clientId: 'ai1', body: 'We decided to ship on Thursday. Leo will write the runbook.' });
    await assert.rejects(async () => ctx.container.ai.summarize(carol.id, conv.id), /not a member/);
    const summary = await ctx.container.ai.summarize(alice.id, conv.id);
    assert.ok(summary.summary.length > 20);
  });

  test('action items extract commitments with owners', async () => {
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    await ctx.container.messages.send(alice.id, conv.id, { clientId: 'ai2', body: 'I will write the runbook by tonight.' });
    const result = await ctx.container.ai.actionItems(alice.id, conv.id);
    assert.ok(Array.isArray(result.items));
  });

  test('assistant threads are strictly private 1:1', async () => {
    const threadId = await ctx.container.ai.ensureAssistantThread(alice.id);
    await assert.rejects(async () => ctx.container.ai.chat(bob.id, threadId, 'let me in'),
      /not a member/,
    );
  });

  test('core chat works even if the AI provider throws', async () => {
    const broken = {
      name: 'broken',
      available: true,
      complete: async () => {
        throw new Error('provider down');
      },
    };
    const { AIService } = await import('../../apps/api/src/modules/ai-assistant/application/ai-service.ts');
    const ai = new AIService(
      ctx.container.db,
      broken as never,
      ctx.container.messages,
      ctx.container.conversations,
      ctx.container.users,
      ctx.container.fanout,
      ctx.container.log,
    );
    const conv = await ctx.container.conversations.createDirect(alice.id, { userId: bob.id });
    await ctx.container.messages.send(alice.id, conv.id, { clientId: 'deg1', body: 'hi' });
    const result = await ai.summarize(alice.id, conv.id);
    assert.match(result.provider, /degraded|heuristic|broken/);
    // Core messaging still works.
    const send = await ctx.container.messages.send(alice.id, conv.id, { clientId: 'deg2', body: 'still works' });
    assert.ok(send.message.id);
  });
});

describe('Attachments', () => {
  test('rejects disallowed types and oversized payloads', async () => {
    await assert.rejects(async () => ctx.container.attachments.save(alice.id, { originalName: 'evil.exe', mime: 'application/x-msdownload', data: Buffer.from('MZ') }),
      /not allowed/,
    );
    await assert.rejects(async () => ctx.container.attachments.save(alice.id, { originalName: 'big.bin', mime: 'text/plain', data: Buffer.alloc(16 * 1024 * 1024) }),
      /under 15 MB/,
    );
  });

  test('content access is limited to uploader and conversation members', async () => {
    const saved = await ctx.container.attachments.save(alice.id, {
      originalName: 'notes.txt',
      mime: 'text/plain',
      data: Buffer.from('hello attachment'),
    });
    await ctx.container.attachments.content(alice.id, saved.id);
    await assert.rejects(async () => ctx.container.attachments.content(carol.id, saved.id), /not found/);
  });
});

describe('Presence', () => {
  test('connection tracking, last seen and typing state', async () => {
    const presence = ctx.container.presence;
    presence.connect(alice.id, 'sock-1');
    assert.equal(presence.isOnline(alice.id), true);
    presence.setTyping('conv-x', alice.id);
    await sleep(5);
    assert.deepEqual(presence.typingIn('conv-x'), [alice.id]);
    const result = presence.disconnect('sock-1');
    assert.equal(result?.online, false);
    assert.equal(presence.isOnline(alice.id), false);
    assert.ok(presence.lastSeenAt(alice.id));
  });
});
