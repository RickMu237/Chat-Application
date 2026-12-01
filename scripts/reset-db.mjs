#!/usr/bin/env node
/**
 * Resets the database: drops every table, re-applies the migrations and
 * reseeds the demo data.
 *
 *   npm run reset:db
 *
 * Requires DATABASE_URL to point at the database you want to clear.
 * There is no undo — this deletes all chats, users and uploads metadata.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

// Load .env so DATABASE_URL is available even without --env-file.
const envFile = path.join(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    const key = m[1];
    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

if (!process.env.DATABASE_URL) {
  console.error('\x1b[31m✗ DATABASE_URL is not set.\x1b[0m');
  console.error('  Copy .env.example to .env and set DATABASE_URL, e.g.');
  console.error('  postgresql://chat:chat_dev_password@127.0.0.1:5432/chatapp?schema=public\n');
  process.exit(1);
}

// Invoke Prisma's CLI entrypoint directly (see run.mjs for why npx is avoided).
const run = (args, label) => {
  console.log(`\n\x1b[1m▸ ${label}\x1b[0m`);
  const r = spawnSync(
    process.execPath,
    [path.join(root, 'node_modules', 'prisma', 'build', 'index.js'), ...args],
    { cwd: root, stdio: 'inherit', env: process.env },
  );
  if (r.status !== 0) {
    console.error(`\x1b[31m✗ ${label} failed.\x1b[0m`);
    process.exit(r.status ?? 1);
  }
};

// `migrate reset` drops the schema, replays every migration and then runs the
// seed command configured in package.json (prisma.seed).
run(['migrate', 'reset', '--force'], 'Dropping and rebuilding the schema');

console.log('\n\x1b[32m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\x1b[0m');
console.log('\x1b[1mDatabase reset complete.\x1b[0m');
console.log('  Sign in with: maya@northwind.dev / password123\n');
