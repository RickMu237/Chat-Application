/**
 * CLI: npm run seed — (re)seed demo data.
 *
 * Truncates the application tables, then reseeds. Reproducible by design.
 * Usage: npm run seed        (keeps schema, resets data)
 */
import { getDb, closeDb, createPrismaClient } from '../apps/api/src/shared/infrastructure/db.ts';
import { buildContainer, resetContainer } from '../apps/api/src/composition/container.ts';
import { bootstrapSystemUsers, seedDemoData } from './bootstrap.ts';

const TABLES = [
  'message_embeddings',
  'message_receipts',
  'reactions',
  'messages',
  'conversation_members',
  'conversations',
  'notifications',
  'attachments',
  'refresh_sessions',
  'typing_state',
  'ai_cache',
  'jobs',
  'event_outbox',
  'users',
];

resetContainer();
const db = getDb();

console.log('Clearing demo data…');
await db.$executeRawUnsafe(
  `TRUNCATE TABLE ${TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
);

// Fresh container so caches don't hold stale rows.
resetContainer();
const container = await buildContainer({ db });

process.env.SEED = 'true';
await bootstrapSystemUsers(container);
await seedDemoData(container, { verbose: true });

const [users, conversations, messages] = await Promise.all([
  db.user.count(),
  db.conversation.count(),
  db.message.count(),
]);

console.log(`Seeded: ${users} users · ${conversations} conversations · ${messages} messages`);
await closeDb();

// Some container resources (cache clients, timers) keep the event loop alive.
// Exit explicitly so `npm run seed` terminates.
process.exit(0);
