/**
 * Database bootstrap — Prisma + PostgreSQL.
 *
 * Replaces the previous better-sqlite3 layer. The schema lives in
 * prisma/schema.prisma and is applied with `prisma migrate deploy`, so the same
 * migrations run against a local PostgreSQL 17 instance or a Supabase project.
 *
 * Everything the application does with data goes through this client — there is
 * no second source of truth.
 */
import { PrismaClient } from '@prisma/client';
import { config } from '../../config/config.ts';

export type { PrismaClient } from '@prisma/client';

let instance: PrismaClient | null = null;

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  return new PrismaClient({
    ...(databaseUrl ? { datasources: { db: { url: databaseUrl } } } : {}),
    log:
      config.env === 'development'
        ? [{ emit: 'event', level: 'warn' }, { emit: 'event', level: 'error' }]
        : [{ emit: 'event', level: 'error' }],
  });
}

export function getDb(): PrismaClient {
  if (instance) return instance;

  if (!process.env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL is not set.\n' +
        '  Local PostgreSQL:  postgresql://chat:chat_dev_password@127.0.0.1:5432/chatapp?schema=public\n' +
        '  Supabase:          postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres\n' +
        'Copy .env.example to .env and fill it in.',
    );
  }

  instance = createPrismaClient();
  return instance;
}

/** Prisma transaction client — the type services receive inside `$transaction`. */
export type Tx = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

/**
 * Run `fn` inside a single database transaction.
 *
 * Prisma's interactive transactions are async-aware, so — unlike the old
 * better-sqlite3 layer — callers may await inside the callback.
 */
export async function tx<T>(db: PrismaClient, fn: (t: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(fn, { timeout: 15000 });
}

export async function closeDb(): Promise<void> {
  if (!instance) return;
  await instance.$disconnect();
  instance = null;
}

/** Health probe used by /api/health and the readiness check. */
export async function pingDb(db: PrismaClient): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
