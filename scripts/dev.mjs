#!/usr/bin/env node
/**
 * Development orchestrator: builds the client, then runs the API (which also
 * serves the built client) and the background worker side by side.
 * One port, one origin → no CORS or proxy complexity in dev.
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const children = [];

const port = Number(process.env.PORT ?? 3000);
try {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(port, '0.0.0.0', () => probe.close(resolve));
  });
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`[dev] Port ${port} is already in use. If the app is running, open http://localhost:${port}; otherwise stop the process using that port.`);
  process.exit(1);
}

function run(name, command, args, color) {
  const child = spawn(command, args, {
    cwd: root,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, isErr) =>
    stream.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        if (line.trim()) (isErr ? process.stderr : process.stdout).write(prefix + line + '\n');
      }
    });
  pipe(child.stdout);
  pipe(child.stderr, true);
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`${prefix}exited with code ${code}`);
    }
  });
  children.push(child);
  return child;
}

// 1. Build the client synchronously so the server has assets on first request.
const build = spawn(process.execPath, [path.join(root, 'scripts/build-client.mjs')], { cwd: root, stdio: 'inherit' });
await new Promise((resolve) => build.on('exit', resolve));

// 2. Start API + worker.
run('api', process.execPath, ['--env-file-if-exists=.env', '--import', 'tsx', 'apps/api/src/server.ts'], '36');
run('worker', process.execPath, ['--env-file-if-exists=.env', '--import', 'tsx', 'apps/worker/src/worker.ts'], '35');

const shutdown = () => {
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(0), 1500);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
