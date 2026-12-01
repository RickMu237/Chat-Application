import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url));

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'chat-dev-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scriptDir = path.join(root, 'scripts');
  const cliDir = path.join(root, 'node_modules', 'prisma', 'build');
  const installedDir = path.join(root, 'node_modules', '@prisma', 'client');
  const generatedDir = path.join(root, 'node_modules', '.prisma', 'client');
  const schemaDir = path.join(root, 'prisma');
  for (const dir of [scriptDir, cliDir, installedDir, generatedDir, schemaDir]) {
    mkdirSync(dir, { recursive: true });
  }
  copyFileSync(path.join(scripts, 'ensure-prisma-client.mjs'), path.join(scriptDir, 'ensure-prisma-client.mjs'));
  writeFileSync(path.join(installedDir, 'package.json'), JSON.stringify({ version: '6.19.3' }));
  writeFileSync(path.join(generatedDir, 'package.json'), JSON.stringify({ version: '6.19.3' }));
  writeFileSync(path.join(generatedDir, 'index.js'), 'generated');
  writeFileSync(path.join(generatedDir, 'index.d.ts'), 'generated');
  writeFileSync(path.join(schemaDir, 'schema.prisma'), 'model Chat { id Int @id }\n');
  writeFileSync(path.join(generatedDir, 'schema.prisma'), 'model Chat { id Int @id }\n');
  writeFileSync(path.join(cliDir, 'index.js'), `
const fs = require('node:fs');
const path = require('node:path');
const root = process.cwd();
if (process.argv[2] === 'format') {
  const file = process.argv[process.argv.indexOf('--schema') + 1];
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/[ \\t]+/g, ' '));
} else if (process.argv[2] === 'generate') {
  fs.appendFileSync(path.join(root, 'generate.log'), 'generate\\n');
  const dir = path.join(root, 'node_modules', '.prisma', 'client');
  fs.writeFileSync(path.join(dir, 'index.js'), 'generated');
  fs.writeFileSync(path.join(dir, 'index.d.ts'), 'generated');
  fs.writeFileSync(path.join(dir, 'schema.prisma'), fs.readFileSync(path.join(root, 'prisma', 'schema.prisma'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), fs.readFileSync(path.join(root, 'node_modules', '@prisma', 'client', 'package.json'), 'utf8'));
  if (process.env.FAKE_PRISMA_FAIL === '1') process.exit(1);
} else {
  process.exit(1);
}
`);
  const run = (fail = false) => spawnSync(process.execPath, [path.join(scriptDir, 'ensure-prisma-client.mjs')], {
    cwd: root,
    env: { ...process.env, FAKE_PRISMA_FAIL: fail ? '1' : '0' },
    encoding: 'utf8',
    timeout: 10_000,
  });
  return { root, generatedDir, installedDir, schemaDir, run };
}

test('reuses the existing Prisma client when the formatted schema is unchanged', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.schemaDir, 'schema.prisma'), 'model  Chat { id Int @id }\n');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Using the existing generated client/);
  assert.equal(existsSync(path.join(f.root, 'generate.log')), false);
});

test('generates a missing Prisma client', (t) => {
  const f = fixture(t);
  unlinkSync(path.join(f.generatedDir, 'index.js'));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(path.join(f.root, 'generate.log'), 'utf8'), 'generate\n');
});

test('regenerates when the schema or installed Prisma client version changes', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.schemaDir, 'schema.prisma'), 'model Chat { id String @id }\n');
  assert.equal(f.run().status, 0);
  writeFileSync(path.join(f.installedDir, 'package.json'), JSON.stringify({ version: '6.20.0' }));
  assert.equal(f.run().status, 0);
  assert.equal(readFileSync(path.join(f.root, 'generate.log'), 'utf8'), 'generate\ngenerate\n');
});

test('reports generation failures and retries partially generated clients', (t) => {
  const f = fixture(t);
  unlinkSync(path.join(f.generatedDir, 'index.js'));
  const result = f.run(true);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stop all running API and worker processes/i);
  assert.equal(f.run().status, 0);
  assert.equal(readFileSync(path.join(f.root, 'generate.log'), 'utf8'), 'generate\ngenerate\n');
});

test('does not start a second worker when the development port is occupied', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'chat-dev-port-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scriptDir = path.join(root, 'scripts');
  mkdirSync(scriptDir);
  copyFileSync(path.join(scripts, 'dev.mjs'), path.join(scriptDir, 'dev.mjs'));
  writeFileSync(path.join(scriptDir, 'build-client.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('build.log', 'started');");

  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '0.0.0.0', resolve);
  });
  try {
    const address = listener.address();
    assert.ok(address && typeof address === 'object');
    const result = spawnSync(process.execPath, [path.join(scriptDir, 'dev.mjs')], {
      cwd: root,
      env: { ...process.env, PORT: String(address.port) },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /port .* is already in use/i);
    assert.equal(existsSync(path.join(root, 'build.log')), false);
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
});

test('starts the API and worker when the development port is free', async (t) => {
  const root = mkdtempSync(path.join(path.resolve(scripts, '..'), '.chat-dev-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scriptDir = path.join(root, 'scripts');
  const apiDir = path.join(root, 'apps', 'api', 'src');
  const workerDir = path.join(root, 'apps', 'worker', 'src');
  for (const dir of [scriptDir, apiDir, workerDir]) mkdirSync(dir, { recursive: true });
  copyFileSync(path.join(scripts, 'dev.mjs'), path.join(scriptDir, 'dev.mjs'));
  writeFileSync(path.join(scriptDir, 'build-client.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('build.log', 'started');");
  writeFileSync(path.join(apiDir, 'server.ts'), "import { writeFileSync } from 'node:fs'; writeFileSync('api.log', 'started');");
  writeFileSync(path.join(workerDir, 'worker.ts'), "import { writeFileSync } from 'node:fs'; writeFileSync('worker.log', 'started');");

  const reservation = net.createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '0.0.0.0', resolve);
  });
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));

  const result = spawnSync(process.execPath, [path.join(scriptDir, 'dev.mjs')], {
    cwd: root,
    env: { ...process.env, PORT: String(address.port) },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  for (const file of ['build.log', 'api.log', 'worker.log']) {
    assert.equal(readFileSync(path.join(root, file), 'utf8'), 'started');
  }
});
