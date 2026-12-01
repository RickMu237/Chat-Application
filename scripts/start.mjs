#!/usr/bin/env node
/**
 * Production start: builds the client if missing, then runs API + worker.
 * For real deployments run these as two processes/containers (blueprint §17).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
process.env.NODE_ENV ??= 'production';

if (!fs.existsSync(path.join(root, 'client/dist/index.html'))) {
  console.log('[start] building client…');
  const build = spawn(process.execPath, [path.join(root, 'scripts/build-client.mjs')], { cwd: root, stdio: 'inherit' });
  await new Promise((resolve) => build.on('exit', resolve));
}

const children = [];
// TypeScript sources run through the tsx loader, same as `npm run dev`.
const run = (name, args) => {
  const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  });
  child.on('exit', (code) => {
    if (code) process.exitCode = code;
  });
  children.push(child);
};

run('api', ['apps/api/src/server.ts']);
run('worker', ['apps/worker/src/worker.ts']);

const shutdown = () => {
  for (const c of children) c.kill('SIGTERM');
  setTimeout(() => process.exit(0), 2000);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
