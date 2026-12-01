/**
 * Bootstrap (runs at every API start, idempotent):
 *   • ensures the AI assistant user exists
 *   • on a fresh database, seeds demo users + conversations so the app is
 *     immediately explorable
 *
 * Data access: Prisma + PostgreSQL.
 */
import type { Container } from '../apps/api/src/composition/container.ts';
import { uuidv7 } from '../apps/api/src/shared/domain/ids.ts';
import argon2 from 'argon2';

export const ASSISTANT_ID = '00000000-0000-7000-8000-000000000001';
export const DEMO_ACCOUNT = { email: 'maya@northwind.dev', password: 'password123' };

export async function bootstrapSystemUsers(c: Container): Promise<void> {
  const existingBot = await c.db.user.findFirst({ where: { isBot: true }, select: { id: true } });

  if (!existingBot) {
    await c.db.user.create({
      data: {
        id: ASSISTANT_ID,
        email: 'aria@assistant.local',
        handle: 'aria',
        displayName: 'Aria · AI Assistant',
        passwordHash: '!', // bots cannot log in — fails argon2 verification
        avatarColor: '#0ea5e9',
        bio: 'AI assistant — summaries, action items, translations, smart replies.',
        isBot: true,
      },
    });
    c.log.info('bootstrap.assistant_created');
  }

  const userCount = await c.db.user.count({ where: { isBot: false } });
  if (userCount === 0 && process.env.SEED !== 'false') {
    await seedDemoData(c);
  }
}

interface SeedUser {
  id: string;
  email: string;
  handle: string;
  name: string;
  color: string;
  bio: string;
}

const seedUsers: SeedUser[] = [
  { id: '01900000-0000-7000-8000-000000000101', email: 'maya@northwind.dev', handle: 'maya', name: 'Maya Chen', color: '#ec4899', bio: 'Product lead. Coffee-driven development.' },
  { id: '01900000-0000-7000-8000-000000000102', email: 'leo@northwind.dev', handle: 'leo', name: 'Leo Alvarez', color: '#10b981', bio: 'Backend engineer. Loves queues and clean schemas.' },
  { id: '01900000-0000-7000-8000-000000000103', email: 'priya@northwind.dev', handle: 'priya', name: 'Priya Nair', color: '#f59e0b', bio: 'Design systems & frontend polish.' },
  { id: '01900000-0000-7000-8000-000000000104', email: 'sam@northwind.dev', handle: 'sam', name: 'Sam Okafor', color: '#3b82f6', bio: 'QA + release wrangler.' },
  { id: '01900000-0000-7000-8000-000000000105', email: 'dana@northwind.dev', handle: 'dana', name: 'Dana Silva', color: '#a855f7', bio: 'Growth & support.' },
  { id: '01900000-0000-7000-8000-000000000106', email: 'vik@northwind.dev', handle: 'vik', name: 'Vik Rao', color: '#14b8a6', bio: 'Infra & observability.' },
  { id: '01900000-0000-7000-8000-000000000107', email: 'noor@northwind.dev', handle: 'noor', name: 'Noor Haddad', color: '#f43f5e', bio: 'Data & AI experiments.' },
  { id: '01900000-0000-7000-8000-000000000108', email: 'ken@northwind.dev', handle: 'ken', name: 'Ken Watanabe', color: '#8b5cf6', bio: 'Fractional PM, recovering overthinker.' },
];

const msAgo = (mins: number) => new Date(Date.now() - mins * 60_000);

export async function seedDemoData(
  c: Container,
  opts: { verbose?: boolean } = {},
): Promise<void> {
  const log = c.log.child({ module: 'seed' });
  const hash = await argon2.hash('password123', { type: argon2.argon2id });
  const [maya, leo, priya, sam, dana, vik, noor, ken] = seedUsers;

  // ── users ──────────────────────────────────────────────────────────
  await c.db.user.createMany({
    data: seedUsers.map((u) => ({
      id: u.id,
      email: u.email,
      handle: u.handle,
      displayName: u.name,
      passwordHash: hash,
      avatarColor: u.color,
      bio: u.bio,
      createdAt: msAgo(60 * 24 * 30),
      updatedAt: msAgo(60 * 24 * 30),
    })),
    skipDuplicates: true,
  });

  // ── conversations ──────────────────────────────────────────────────
  const dmKey = (a: string, b: string) => [a, b].sort().join(':');
  const createdAt = msAgo(60 * 24 * 12);

  async function conv(
    id: string,
    type: 'direct' | 'group',
    o: {
      name?: string;
      description?: string;
      color?: string;
      createdBy: string;
      members: [string, string][];
      directKey?: string;
    },
  ): Promise<string> {
    await c.db.conversation.createMany({
      data: [
        {
          id,
          type,
          name: o.name ?? null,
          description: o.description ?? '',
          avatarColor: o.color ?? '#8b5cf6',
          createdBy: o.createdBy,
          directKey: o.directKey ?? null,
          createdAt,
          updatedAt: createdAt,
        },
      ],
      skipDuplicates: true,
    });
    await c.db.conversationMember.createMany({
      data: o.members.map(([uid, role]) => ({
        conversationId: id,
        userId: uid,
        role,
        joinedAt: createdAt,
      })),
      skipDuplicates: true,
    });
    return id;
  }

  const convLeo = await conv('01900000-0000-7000-8000-000000000201', 'direct', {
    createdBy: leo!.id,
    members: [[leo!.id, 'member'], [maya!.id, 'member']],
    directKey: dmKey(maya!.id, leo!.id),
  });
  const convPriya = await conv('01900000-0000-7000-8000-000000000202', 'direct', {
    createdBy: priya!.id,
    members: [[priya!.id, 'member'], [maya!.id, 'member']],
    directKey: dmKey(priya!.id, maya!.id),
  });
  const convDana = await conv('01900000-0000-7000-8000-000000000203', 'direct', {
    createdBy: dana!.id,
    members: [[dana!.id, 'member'], [maya!.id, 'member']],
    directKey: dmKey(dana!.id, maya!.id),
  });
  const convLaunch = await conv('01900000-0000-7000-8000-000000000204', 'group', {
    name: '🚀 Launch War Room',
    description: 'Everything v1.0 release — cutover plan, QA sign-off, comms.',
    color: '#f97316',
    createdBy: maya!.id,
    members: [
      [maya!.id, 'owner'], [leo!.id, 'admin'], [priya!.id, 'member'],
      [sam!.id, 'member'], [vik!.id, 'member'], [noor!.id, 'member'],
    ],
  });
  const convDesign = await conv('01900000-0000-7000-8000-000000000205', 'group', {
    name: 'Design Critique',
    description: 'Weekly design reviews. Bring screenshots.',
    color: '#0ea5e9',
    createdBy: priya!.id,
    members: [[priya!.id, 'owner'], [maya!.id, 'admin'], [ken!.id, 'member'], [dana!.id, 'member']],
  });
  const convWatercooler = await conv('01900000-0000-7000-8000-000000000206', 'group', {
    name: 'Watercooler ☕',
    description: 'Memes, weekend plans, and the occasional dog photo.',
    color: '#22c55e',
    createdBy: ken!.id,
    members: [
      [ken!.id, 'owner'], [maya!.id, 'member'], [leo!.id, 'member'], [priya!.id, 'member'],
      [sam!.id, 'member'], [dana!.id, 'member'], [vik!.id, 'member'], [noor!.id, 'member'],
    ],
  });

  // ── messages ───────────────────────────────────────────────────────
  async function say(
    conversationId: string,
    senderId: string,
    body: string,
    minsAgo: number,
    seq: number,
    extra: { replyToId?: string; clientId?: string } = {},
  ): Promise<void> {
    await c.db.message.createMany({
      data: [
        {
          id: uuidv7(),
          conversationId,
          senderId,
          clientId: extra.clientId ?? null,
          type: 'text',
          body,
          replyToId: extra.replyToId ?? null,
          seq,
          createdAt: msAgo(minsAgo),
        },
      ],
      skipDuplicates: true,
    });
  }

  const launchScript: [string, string][] = [
    [leo!.id, 'Morning all — staging is green after last night’s deploy. 412 integration tests passing, 0 failures.'],
    [sam!.id, 'I’m finishing the regression pass on the new onboarding flow this morning. Two small nits so far, both cosmetic.'],
    [priya!.id, 'Screenshots for those nits are in the Design Critique group. Honestly they might even be improvements 😄'],
    [maya!.id, 'Great. Decision: we ship Thursday 10:00 IST unless QA finds a blocker. No new features after today EOD.'],
    [vik!.id, 'Monitoring dashboards are ready. I’ve set alerts on p95 API latency > 400ms and error rate > 1%.'],
    [noor!.id, 'Can someone confirm the rollback plan? I want to include it in the release notes appendix.'],
    [leo!.id, 'Yes — one-command rollback to the previous image, < 5 min. I’ll write the exact steps in the runbook by tonight.'],
    [ken!.id, 'I’ll draft the external comms email and social posts today. Need final feature list from Maya by 3pm.'],
    [maya!.id, 'On it. Feature list locked: realtime chat, read receipts, attachments, and AI summaries as a beta.'],
    [dana!.id, 'Support macros updated. Also flagging: users on Safari 16 report a rare reconnect loop — Vik, can you look?'],
    [vik!.id, 'Looking now. Suspect a stale WebSocket token — the client should refresh and retry once. Will patch today.'],
    [sam!.id, 'QA sign-off: conditional pass ✅ pending Vik’s Safari fix. I’ll re-test tonight and confirm by 20:00.'],
  ];
  for (const [i, [sender, body]] of launchScript.entries()) {
    await say(convLaunch, sender, body, 60 * 30 - i * 90, i + 1);
  }

  await say(convLeo, leo!.id, 'Hey! Pushed the pagination refactor — cursor-based now, no more offset drift.', 60 * 5, 1);
  await say(convLeo, maya!.id, 'Amazing, thank you. Did you keep the same response shape for the client?', 60 * 5 - 8, 2);
  await say(convLeo, leo!.id, 'Mostly — `hasMore` moved to the top level. I updated the mobile branch too.', 60 * 5 - 10, 3);
  await say(convLeo, maya!.id, 'Perfect. Let’s test it together tomorrow morning before the release call.', 60 * 3, 4);
  await say(convLeo, leo!.id, 'Works for me. I’ll send a calendar invite for 9:30 📅', 60 * 3 - 5, 5);

  await say(convPriya, priya!.id, 'New color tokens are in Figma — contrast ratio now AA on all surfaces.', 60 * 6, 1);
  await say(convPriya, maya!.id, 'These look great. Ship it.', 60 * 6 - 6, 2);
  await say(convPriya, priya!.id, 'Yay 🎉 I’ll prep the handoff doc.', 60 * 6 - 8, 3);

  await say(convDana, dana!.id, 'Weekly support digest: 41 tickets, 38 resolved, 3 waiting on engineering.', 60 * 9, 1);
  await say(convDana, maya!.id, 'Any themes?', 60 * 9 - 4, 2);
  await say(convDana, dana!.id, 'Reconnect issues (2) and one feature request for message search.', 60 * 9 - 6, 3);

  const designScript: [string, string][] = [
    [priya!.id, 'Sharing three directions for the empty-state illustration. Which one feels most “us”?'],
    [ken!.id, 'B feels calmer. A is a bit loud for an empty state.'],
    [dana!.id, 'B for sure — it matches the tones we use in support macros.'],
    [maya!.id, 'B, but the accent color from C. Can we try that combination?'],
    [priya!.id, 'Trying it now, will post a comp by lunch.'],
  ];
  for (const [i, [s, b]] of designScript.entries()) await say(convDesign, s, b, 60 * 24 - i * 45, i + 1);

  const watercoolerScript: [string, string][] = [
    [ken!.id, 'Friday thought: the best status update is the one nobody has to ask for.'],
    [leo!.id, 'Adding that to my Slack bio 😄'],
    [sam!.id, 'Anyone tried the new ramen place near the office?'],
    [dana!.id, 'Yes! Get the spicy miso. Trust me.'],
    [priya!.id, 'Planning next weekend’s hiking trip — weather looks perfect 🥾'],
    [noor!.id, 'Count me in, I’ll bring the camera.'],
  ];
  for (const [i, [s, b]] of watercoolerScript.entries()) {
    await say(convWatercooler, s, b, 60 * 40 - i * 120, i + 1);
  }

  // ── last activity timestamps ───────────────────────────────────────
  for (const id of [convLeo, convPriya, convDana, convLaunch, convDesign, convWatercooler]) {
    const newest = await c.db.message.findFirst({
      where: { conversationId: id },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (newest) {
      await c.db.conversation.update({
        where: { id },
        data: { lastMessageAt: newest.createdAt },
      });
    }
  }

  // ── read state ─────────────────────────────────────────────────────
  async function markRead(
    conversationId: string,
    userId: string,
    seq: number,
    minsAgo: number,
  ): Promise<void> {
    await c.db.conversationMember.updateMany({
      where: { conversationId, userId },
      data: { lastReadSeq: seq, lastReadAt: msAgo(minsAgo) },
    });
  }

  await markRead(convLaunch, maya!.id, 10, 60 * 2);
  await markRead(convLeo, maya!.id, 5, 60 * 3);
  await markRead(convPriya, maya!.id, 3, 60 * 6);
  await markRead(convDana, maya!.id, 3, 60 * 9);
  await markRead(convDesign, maya!.id, 5, 60 * 24);
  await markRead(convWatercooler, maya!.id, 6, 60 * 40);
  for (const uid of [leo!.id, priya!.id, sam!.id, vik!.id, noor!.id]) {
    await markRead(convLaunch, uid, 12, 60);
  }
  await markRead(convWatercooler, leo!.id, 6, 60);
  await markRead(convWatercooler, ken!.id, 6, 60);

  // ── reactions ──────────────────────────────────────────────────────
  const lastLaunchMsg = await c.db.message.findFirst({
    where: { conversationId: convLaunch },
    orderBy: { seq: 'desc' },
    select: { id: true },
  });
  if (lastLaunchMsg) {
    await c.db.reaction.createMany({
      data: [
        { messageId: lastLaunchMsg.id, userId: maya!.id, emoji: '🎉' },
        { messageId: lastLaunchMsg.id, userId: leo!.id, emoji: '🎉' },
        { messageId: lastLaunchMsg.id, userId: priya!.id, emoji: '👍' },
      ],
      skipDuplicates: true,
    });
  }

  // ── Maya ↔ Aria assistant thread ───────────────────────────────────
  const ariaThreadId = '01900000-0000-7000-8000-000000000299';
  await c.db.conversation.createMany({
    data: [
      {
        id: ariaThreadId,
        type: 'direct',
        name: null,
        description: '',
        avatarColor: '#0ea5e9',
        createdBy: maya!.id,
        directKey: dmKey(maya!.id, ASSISTANT_ID),
        createdAt: msAgo(60 * 18),
        updatedAt: msAgo(60 * 18),
      },
    ],
    skipDuplicates: true,
  });
  await c.db.conversationMember.createMany({
    data: [
      { conversationId: ariaThreadId, userId: maya!.id, role: 'member', joinedAt: msAgo(60 * 18) },
      { conversationId: ariaThreadId, userId: ASSISTANT_ID, role: 'member', joinedAt: msAgo(60 * 18) },
    ],
    skipDuplicates: true,
  });

  await say(
    ariaThreadId,
    ASSISTANT_ID,
    'Hi Maya! I’m Aria, your AI assistant. I can summarize any conversation, pull out action items, translate threads, or answer questions about your chats. Open a conversation and use the ✨ menu — or just ask me here.',
    60 * 18,
    1,
  );
  await say(ariaThreadId, maya!.id, 'What should I focus on before Thursday’s launch?', 60 * 17, 2);
  await say(
    ariaThreadId,
    ASSISTANT_ID,
    'Based on the Launch War Room: (1) finalize the feature list for Ken by 3pm, (2) confirm Vik’s Safari reconnect fix, (3) collect Sam’s QA sign-off by 20:00, and (4) review Leo’s runbook. Everything else looks on track.',
    60 * 17 - 1,
    3,
  );

  await c.db.conversation.update({
    where: { id: ariaThreadId },
    data: { lastMessageAt: msAgo(60 * 17 - 1) },
  });

  log.info('seed.complete', { users: seedUsers.length, conversations: 6 });
  if (opts.verbose) {
    console.log('Seed complete. Sign in with maya@northwind.dev / password123');
  }
}
