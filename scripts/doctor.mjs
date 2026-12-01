#!/usr/bin/env node
/**
 * Preflight check — verifies your machine can run Chat Platform before you
 * install anything. Run:  npm run doctor
 */
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const warn = (m) => console.log(`  \x1b[33m!\x1b[0m ${m}`);
const fail = (m) => console.log(`  \x1b[31m✗\x1b[0m ${m}`);

let problems = 0;
let warnings = 0;

console.log('\n\x1b[1mChat Platform — environment check\x1b[0m\n');

// ── Platform-specific native modules ────────────────────────────────
// esbuild, the Prisma query engine and rollup ship compiled binaries per
// platform. They are resolved by npm at install time, so they must match the
// machine you are on. A node_modules folder copied from a different OS fails
// with "You installed esbuild for another platform than the one you're
// currently using" — catch it here with an actionable message instead.
function esbuildTag() {
  const p = process.platform; // win32 | darwin | linux | freebsd | openbsd | aix
  const a = process.arch; // x64 | arm64 | arm | ia32 | ppc64 | s390x | riscv64
  return `${p}-${a}`;
}

if (existsSync(path.join(root, 'node_modules'))) {
  const expected = `@esbuild/${esbuildTag()}`;
  const installed = existsSync(path.join(root, 'node_modules', '@esbuild'))
    ? execSync(`node -e "console.log(require('fs').readdirSync('node_modules/@esbuild').join(' '))"`, {
        cwd: root,
        encoding: 'utf8',
      }).trim()
    : '';

  const platforms = installed.split(/\s+/).filter(Boolean);
  if (platforms.length === 0) {
    warn('node_modules present but no esbuild platform binary found');
    console.log('      Run: npm ci');
    warnings++;
  } else if (!platforms.includes(esbuildTag())) {
    fail(`Dependencies were installed for ${platforms.join(', ')} but this machine needs ${esbuildTag()}`);
    console.log('      This happens when node_modules is copied between operating systems.');
    console.log('      Fix it by reinstalling locally:\n');
    console.log(`        ${process.platform === 'win32' ? 'rmdir /s /q node_modules' : 'rm -rf node_modules'}`);
    console.log('        npm ci\n');
    problems++;
  } else {
    ok(`Native modules match this platform (${esbuildTag()})`);
  }
} else {
  ok('node_modules not installed yet — npm will fetch the right binaries (run: node run.mjs)');
}

// ── Node version ────────────────────────────────────────────────────
const major = Number(process.versions.node.split('.')[0]);
if (major >= 20) {
  ok(`Node.js ${process.versions.node}`);
} else {
  fail(`Node.js ${process.versions.node} — version 20 or newer is required`);
  console.log('      Install the LTS release from https://nodejs.org');
  problems++;
}

// ── npm ─────────────────────────────────────────────────────────────
try {
  const v = execSync('npm --version', { encoding: 'utf8' }).trim();
  ok(`npm ${v}`);
} catch {
  fail('npm not found (it normally ships with Node.js)');
  problems++;
}

// ── platform / native build tooling ─────────────────────────────────
ok(`${os.platform()} ${os.arch()} — ${os.cpus().length} CPUs, ${Math.round(os.totalmem() / 1024 ** 3)} GB RAM`);

const hasPrebuilt =
  (os.platform() === 'linux' && ['x64', 'arm64'].includes(os.arch())) ||
  (os.platform() === 'darwin' && ['x64', 'arm64'].includes(os.arch())) ||
  (os.platform() === 'win32' && os.arch() === 'x64');

if (hasPrebuilt) {
  ok('Prebuilt native binaries available for argon2 (no compiler needed)');
} else {
  warn(`No prebuilt argon2 binary for ${os.platform()}/${os.arch()} — a C++ toolchain may be required`);
  console.log('      Linux: sudo apt install -y build-essential python3');
  console.log('      Or use Docker instead: docker compose up');
  warnings++;
}

// ── Python (only needed if npm has to compile) ──────────────────────
try {
  const v = execSync(process.platform === 'win32' ? 'python --version' : 'python3 --version', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  ok(`${v} (only used if a native module must be compiled)`);
} catch {
  if (!hasPrebuilt) {
    warn('python3 not found — needed to compile native modules on this platform');
    warnings++;
  }
}

// ── disk space ──────────────────────────────────────────────────────
try {
  const free = Number(execSync(process.platform === 'win32' ? 'echo 999999' : 'df -Pk . | tail -1 | awk \'{print $4}\'', { encoding: 'utf8' }).trim());
  const freeGb = free / 1024 / 1024;
  if (freeGb > 0.5) ok(`Disk space: ${freeGb.toFixed(1)} GB free (needs ~300 MB)`);
  else { fail(`Only ${freeGb.toFixed(2)} GB free — need ~300 MB`); problems++; }
} catch { /* skip */ }

// ── port availability ───────────────────────────────────────────────
const port = Number(process.env.PORT ?? 3000);
await new Promise((resolve) => {
  const srv = net.createServer();
  srv.once('error', () => {
    warn(`Port ${port} is already in use — set PORT=3001 before starting`);
    warnings++;
    resolve();
  });
  srv.once('listening', () => {
    srv.close(() => {
      ok(`Port ${port} is free`);
      resolve();
    });
  });
  srv.listen(port, '127.0.0.1');
});

// ── project state ───────────────────────────────────────────────────
console.log('');
if (existsSync(path.join(root, 'node_modules'))) ok('Dependencies installed');
else warn('Dependencies not installed yet — run: npm install');

if (existsSync(path.join(root, 'client', 'dist', 'index.html'))) ok('Web client built');
else warn('Web client not built yet — run: npm run build  (or npm run setup)');

// ── verdict ─────────────────────────────────────────────────────────
console.log('');
if (problems > 0) {
  console.log(`\x1b[31m✗ ${problems} blocking issue(s) above — fix these, then re-run npm run doctor\x1b[0m\n`);
  process.exit(1);
}
if (warnings > 0) {
  console.log(`\x1b[33m! ${warnings} warning(s) — you can probably continue.\x1b[0m`);
} else {
  console.log('\x1b[32m✓ Your machine is ready.\x1b[0m');
}
console.log('\nNext steps:\n  npm run setup     install dependencies and build the client\n  npm run dev       start the app, then open http://localhost:3000\n');
