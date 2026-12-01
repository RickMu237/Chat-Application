/**
 * Test harness — builds an isolated container against its own PostgreSQL
 * schema, so parallel test files never see each other's rows.
 *
 * Requires DATABASE_URL. Each context gets schema `test_<n>` which is dropped
 * on cleanup.
 */
import type { Container } from '../apps/api/src/composition/container.ts';
import { createPrismaClient } from '../apps/api/src/shared/infrastructure/db.ts';

export interface TestContext {
  container: Container;
  schema: string;
  cleanup: () => Promise<void>;
}

let counter = 0;

function withSchema(baseUrl: string, schema: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
}

export async function createTestContext(): Promise<TestContext> {
  const base = process.env.DATABASE_URL;
  if (!base) {
    throw new Error('DATABASE_URL must be set to run tests (PostgreSQL required).');
  }

  const schema = `test_${process.pid}_${counter++}`;

  // Create the schema using a plain connection.
  const admin = createPrismaClient(base);
  await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);

  // Build the schema by applying the Prisma migrations into it.
  const { execFileSync } = await import('node:child_process');
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['prisma', 'migrate', 'deploy'],
    {
      env: { ...process.env, DATABASE_URL: withSchema(base, schema) },
      stdio: 'pipe',
    },
  );

  const db = createPrismaClient(withSchema(base, schema));

  const { buildContainer, resetContainer } = await import(
    '../apps/api/src/composition/container.ts'
  );
  resetContainer();
  const container = await buildContainer({ db });

  const { bootstrapSystemUsers } = await import('../scripts/bootstrap.ts');
  const prevSeed = process.env.SEED;
  process.env.SEED = 'false';
  await bootstrapSystemUsers(container);
  process.env.SEED = prevSeed;

  const cleanup = async () => {
    try {
      await db.$disconnect();
    } catch {
      /* ignore */
    }
    try {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } catch {
      /* ignore */
    }
    await admin.$disconnect();
  };

  return { container, schema, cleanup };
}

export async function registerUser(c: Container, name: string, email?: string) {
  const result = await c.auth.register(
    {
      email: email ?? `${name.toLowerCase().replace(/\s+/g, '.')}@test.local`,
      displayName: name,
      password: 'password123',
    },
    {},
  );
  return result.user;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
