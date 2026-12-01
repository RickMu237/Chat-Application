#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const prismaCli = path.join(root, 'node_modules', 'prisma', 'build', 'index.js');
const installedManifest = path.join(root, 'node_modules', '@prisma', 'client', 'package.json');
const generatedDir = path.join(root, 'node_modules', '.prisma', 'client');
const pending = path.join(root, 'node_modules', '.prisma', 'client-generation.pending');
const schema = path.join(root, 'prisma', 'schema.prisma');

function clientIsCurrent() {
  const required = ['index.js', 'index.d.ts', 'package.json', 'schema.prisma'];
  if (!required.every((file) => existsSync(path.join(generatedDir, file)))) return false;

  const installed = JSON.parse(readFileSync(installedManifest, 'utf8'));
  const generated = JSON.parse(readFileSync(path.join(generatedDir, 'package.json'), 'utf8'));
  if (!installed.version || generated.version !== installed.version) return false;

  const tempDir = mkdtempSync(path.join(tmpdir(), 'chat-prisma-'));
  const tempSchema = path.join(tempDir, 'schema.prisma');
  try {
    copyFileSync(schema, tempSchema);
    const formatted = spawnSync(process.execPath, [prismaCli, 'format', '--schema', tempSchema], {
      cwd: root,
      encoding: 'utf8',
    });
    if (formatted.error) throw formatted.error;
    if (formatted.status !== 0) {
      throw new Error(`Could not check the Prisma schema:\n${formatted.stderr || formatted.stdout}`);
    }
    return readFileSync(tempSchema, 'utf8') === readFileSync(path.join(generatedDir, 'schema.prisma'), 'utf8');
  } finally {
    if (existsSync(tempSchema)) unlinkSync(tempSchema);
    rmdirSync(tempDir);
  }
}

if (!existsSync(prismaCli) || !existsSync(installedManifest)) {
  console.error('[prisma] Dependencies are missing. Run npm install first.');
  process.exitCode = 1;
} else if (!existsSync(pending) && clientIsCurrent()) {
  console.log('[prisma] Using the existing generated client.');
} else {
  console.log('[prisma] Generating the client...');
  mkdirSync(path.dirname(pending), { recursive: true });
  writeFileSync(pending, '');
  const result = spawnSync(process.execPath, [prismaCli, 'generate'], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error('[prisma] If the query engine is in use, stop all running API and worker processes before retrying.');
    process.exitCode = result.status ?? 1;
  } else if (!clientIsCurrent()) {
    console.error('[prisma] The generated client could not be verified. Check the Prisma generator configuration.');
    process.exitCode = 1;
  } else {
    rmSync(pending, { force: true });
  }
}
