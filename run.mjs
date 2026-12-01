#!/usr/bin/env node
/**
 * Zero-configuration launcher.
 *
 *   node run.mjs
 *
 * Checks your Node version, makes sure DATABASE_URL is set and reachable,
 * applies migrations, seeds demo data if the database is empty, builds the
 * web client if needed, then starts the API and the worker side by side.
 *
 * Everything is skipped intelligently, so running it twice is safe.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname);
const isWin = process.platform === 'win32';

/**
 * Run the Prisma CLI directly through Node.
 *
 * `npx prisma` goes through node_modules/.bin/prisma, which is a *symlink* on
 * a normal install. Archives (and some Windows extractors) turn symlinks into
 * copies, and Prisma then looks for its .wasm engines next to that copy —
 * where they do not exist. Invoking build/index.js avoids that entirely and
 * removes any dependence on npx being on PATH.
 */
function prisma(args, opts = {}) {
  return spawnSync(
    process.execPath,
    [path.join(root, 'node_modules', 'prisma', 'build', 'index.js'), ...args],
    { cwd: root, ...opts },
  );
}

const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const cyan = (s) => `\x1b[36m${s}\x1b[0m`;

function fail(msg, hint) {
  console.error(`\n${red('✗ ' + msg)}`);
  if (hint) console.error('  ' + hint.split('\n').join('\n  '));
  console.error('');
  process.exit(1);
}

// ── 1. Node version ─────────────────────────────────────────────────
const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  fail(
    `Node.js 20 or newer is required (you have ${process.versions.node}).`,
    'Download the LTS release from https://nodejs.org',
  );
}

// ── 2. Environment ──────────────────────────────────────────────────
// Load .env without a dependency, so `node run.mjs` works before anything is
// installed. Values already in the environment win.
const envFile = path.join(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

if (!process.env.DATABASE_URL) {
  fail(
    'DATABASE_URL is not set.',
    `Create a .env file next to run.mjs containing:
DATABASE_URL="postgresql://chat:chat_dev_password@127.0.0.1:5432/chatapp?schema=public"

Start PostgreSQL with Docker if you do not have one:
  docker run -d --name chat-pg -p 5432:5432 \\
    -e POSTGRES_USER=chat -e POSTGRES_PASSWORD=chat_dev_password \\
    -e POSTGRES_DB=chatapp pgvector/pgvector:pg17`,
  );
}
process.env.JWT_SECRET ??= 'local-development-secret-change-me';
process.env.NODE_ENV ??= 'development';
process.env.PORT ??= '3000';

// ── 3. Dependencies ─────────────────────────────────────────────────
// Native modules (esbuild, the Prisma query engine, rollup) are compiled
// per platform, so a node_modules folder can never be shipped in an archive.
// npm resolves the right binaries for the current machine; this is the one
// step that genuinely must run locally.
const nodeModules = path.join(root, 'node_modules');
const installedStamp = path.join(nodeModules, '.package-lock.json');
const lockFile = path.join(root, 'package-lock.json');
const lockIsNewer =
  existsSync(lockFile) &&
  existsSync(installedStamp) &&
  statSync(lockFile).mtimeMs > statSync(installedStamp).mtimeMs;

if (!existsSync(nodeModules) || lockIsNewer) {
  const npm = isWin ? 'npm.cmd' : 'npm';
  const probe = spawnSync(npm, ['--version'], { encoding: 'utf8', shell: isWin });
  if (probe.status !== 0) {
    fail(
      'npm was not found on your PATH.',
      `npm ships with Node.js. Install Node 20+ from https://nodejs.org
then run this again. (Node is at: ${process.execPath})`,
    );
  }
  console.log(
    bold(
      lockIsNewer
        ? '\n▸ package-lock.json changed — refreshing dependencies…'
        : '\n▸ Installing dependencies (first run only, 1–3 minutes)…',
    ),
  );
  const args = existsSync(lockFile) ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund'];
  const r = spawnSync(npm, args, { cwd: root, stdio: 'inherit', shell: isWin });
  if (r.status !== 0) {
    console.error(red('\n✗ Dependency installation failed.\n'));
    console.error('  Most often this means Node.js is absent or too old.');
    console.error(`  Installed Node: ${process.versions.node}   npm: ${probe.stdout.trim()}`);
    console.error('  Get Node 20+ (LTS) from https://nodejs.org and try again.\n');
    process.exit(1);
  }
}

// ── 4. Prisma client + migrations ───────────────────────────────────
// `npm ci` creates node_modules/.prisma/client as a stub (types + shims but no
// index.js). Prisma only writes index.js when the client is actually generated,
// so that is the reliable marker — a bare directory check produces a client that
// throws "@prisma/client did not initialize yet" at runtime.
const prismaGenerated = path.join(root, 'node_modules', '.prisma', 'client', 'index.js');
if (!existsSync(prismaGenerated)) {
  console.log(bold('\n▸ Generating the Prisma client…'));
  const r = prisma(['generate'], { stdio: 'inherit' });
  if (r.status !== 0) fail('prisma generate failed.');
}

console.log(bold('\n▸ Applying database migrations…'));
{
  const r = prisma(['migrate', 'deploy'], { stdio: 'pipe', encoding: 'utf8' });
  if (r.status !== 0) {
    const output = (r.stdout || '') + (r.stderr || '');
    const missingExt = /extension|pgvector|superuser|permission denied/i.test(output);
    fail(
      'Could not reach or migrate the database.',
      missingExt
        ? `${output}

The pgvector extension is missing and your database role cannot install it.
Run these once as an administrator, then start again:

  psql -U postgres -d chatapp -c "CREATE EXTENSION vector;"
  psql -U postgres -d chatapp -c "CREATE EXTENSION pg_trgm;"
  psql -U postgres -d chatapp -c 'CREATE EXTENSION "uuid-ossp";'

(The pgvector/pgvector:pg17 Docker image already includes them.)`
        : `${output}
Check that PostgreSQL is running and DATABASE_URL is correct.`,
    );
  }
  const out = (r.stdout || '').trim();
  console.log(green('  ✓ ') + (out.split('\n').pop() || 'up to date'));
}

// ── 5. Seed if empty ────────────────────────────────────────────────
console.log(bold('\n▸ Checking demo data…'));
{
  const r = spawnSync(
    process.execPath,
    ['--import', 'tsx', '-e', `
      const { PrismaClient } = await import('@prisma/client');
      const db = new PrismaClient();
      const n = await db.user.count().catch(() => 0);
      await db.$disconnect();
      console.log(n);
    `],
    { cwd: root, encoding: 'utf8' },
  );
  const users = Number((r.stdout || '0').trim().split('\n').pop());
  if (users > 0) {
    console.log(green(`  ✓ ${users} users already present — keeping existing data`));
  } else {
    console.log('  seeding…');
    const s = spawnSync(
      process.execPath,
      ['--env-file-if-exists=.env', '--import', 'tsx', 'scripts/seed.ts'],
      { cwd: root, stdio: 'inherit' },
    );
    if (s.status !== 0) console.log(yellow('  ! seeding failed — the app can still start'));
  }
}

// ── 6. Web client ───────────────────────────────────────────────────
if (!existsSync(path.join(root, 'client', 'dist', 'index.html'))) {
  console.log(bold('\n▸ Building the web client…'));
  const r = spawnSync(process.execPath, [path.join('scripts', 'build-client.mjs')], {
    cwd: root,
    stdio: 'inherit',
  });
  if (r.status !== 0) fail('Client build failed.');
}

// ── 7. Start API + worker ───────────────────────────────────────────
const children = [];
function start(name, script, color) {
  const child = spawn(process.execPath, ['--env-file-if-exists=.env', '--import', 'tsx', script], {
    cwd: root,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        if (line.trim()) process.stdout.write(prefix + line + '\n');
      }
    });
  }
  child.on('exit', (code) => {
    if (code && code !== 0) console.error(`${prefix}exited with code ${code}`);
  });
  children.push(child);
  return child;
}

console.log(`\n${green('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}`);
console.log(bold('  Starting Chat Platform'));
console.log(`  Open:      ${cyan(`http://localhost:${process.env.PORT}`)}`);
console.log('  Sign in:   maya@northwind.dev / password123');
console.log('  Stop:      Ctrl+C');
console.log(`${green('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}\n`);

start('api', 'apps/api/src/server.ts', '36');
start('worker', 'apps/worker/src/worker.ts', '35');

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) c.kill('SIGTERM');
  setTimeout(() => process.exit(0), 1500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
