#!/usr/bin/env node
/**
 * One-command setup: install dependencies, build the web client, and seed the
 * database. Works on Windows, macOS and Linux.
 *
 *   npm run setup
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
const npx = isWin ? 'npx.cmd' : 'npx';

const step = (n, total, msg) => console.log(`\n\x1b[1m[${n}/${total}]\x1b[0m ${msg}`);
const ok = (msg) => console.log(`  \x1b[32m✓\x1b[0m ${msg}`);
const warn = (msg) => console.log(`  \x1b[33m!\x1b[0m ${msg}`);

function run(cmd, args, label, returnResult = false) {
  // Prisma: run its CLI entrypoint directly rather than via node_modules/.bin,
  // which is a symlink that archive extraction can flatten.
  const result =
    cmd === 'prisma'
      ? spawnSync(process.execPath, [path.join(root, 'node_modules', 'prisma', 'build', 'index.js'), ...args], {
          cwd: root,
          stdio: 'inherit',
        })
      : spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0 && returnResult) return result;
  if (result.status !== 0) {
    console.error(`\n\x1b[31m✗ ${label} failed.\x1b[0m`);
    console.error('  Try running the failing command manually to see the full error.');
    console.error('  If it is a native-module build error, install a C++ toolchain:');
    console.error('    • Windows: install "Desktop development with C++" from Visual Studio Build Tools');
    console.error('    • macOS:   xcode-select --install');
    console.error('    • Linux:   sudo apt install -y build-essential python3');
    console.error('  Or skip native builds entirely with Docker:  docker compose up\n');
    process.exit(1);
  }
}

const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error(`\x1b[31m✗ Node.js 20+ is required (you have ${process.versions.node}).\x1b[0m`);
  console.error('  Download the LTS release from https://nodejs.org\n');
  process.exit(1);
}

step(1, 5, 'Installing dependencies (this can take 1–3 minutes the first time)…');
run(npm, ['install'], 'npm install');
ok('Dependencies installed');

step(2, 5, 'Building the web client…');
run(process.execPath, [path.join('scripts', 'build-client.mjs')], 'client build');
ok('Web client built into client/dist');

// Always generate: `npm ci` leaves a stub client without index.js.
step(3, 5, 'Generating the Prisma client…');
run('prisma', ['generate'], 'prisma generate');
ok('Prisma client generated');

step(4, 5, 'Applying database migrations…');
if (!process.env.DATABASE_URL && !existsSync(path.join(root, '.env'))) {
  warn('No .env found — skipping migrations.');
  console.log('      Copy .env.example to .env, set DATABASE_URL, then run:');
  console.log('        npm run db:migrate && npm run seed');
} else {
  const migrate = run('prisma', ['migrate', 'deploy'], 'prisma migrate deploy', true);
  if (migrate.status !== 0) {
    console.log('\n  \x1b[33m!\x1b[0m Migration failed. The most common cause on a fresh PostgreSQL is');
    console.log('    the pgvector extension not being installed (it needs superuser).');
    console.log('    Run this once as an administrator, then retry:\n');
    console.log('      psql -U postgres -d chatapp -c "CREATE EXTENSION vector;"');
    console.log('      psql -U postgres -d chatapp -c "CREATE EXTENSION pg_trgm;"');
    console.log('      psql -U postgres -d chatapp -c \'CREATE EXTENSION "uuid-ossp";\'\n');
    console.log('    The prisma/admin image (pgvector/pgvector:pg17) already has them.\n');
    process.exit(1);
  }
  ok('Migrations applied');
}

step(5, 5, 'Seeding demo data…');
const seed = spawnSync(
  process.execPath,
  ['--env-file-if-exists=.env', '--import', 'tsx', 'scripts/seed.ts'],
  { cwd: root, stdio: 'inherit' },
);
if (seed.status === 0) ok('Demo data ready (9 users · 7 conversations · 37 messages)');
else warn('Seeding skipped — run "npm run seed" once DATABASE_URL is reachable');

console.log(`
\x1b[32m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\x1b[0m
\x1b[1mSetup complete.\x1b[0m

  Start the app:   \x1b[36mnpm run dev\x1b[0m
  Then open:       \x1b[36mhttp://localhost:3000\x1b[0m
  Sign in with:    maya@northwind.dev  /  password123

  Stop the app:    Ctrl+C in the terminal
\x1b[32m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\x1b[0m
`);
