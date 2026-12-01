import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/api/**/*.test.ts'],
    // Each file builds its own PostgreSQL schema, so files stay isolated.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
    teardownTimeout: 60_000,
    // pg pools and Prisma engines can hold the event loop open.
    pool: 'forks',
    isolate: true,
  },
});
