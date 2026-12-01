#!/usr/bin/env node
/**
 * Builds the React web client into client/dist with esbuild.
 * Produces app.js + app.css + index.html (no external CDN dependencies —
 * the app must render inside restricted preview iframes and offline).
 */
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outdir = path.join(root, 'client', 'dist');
fs.mkdirSync(outdir, { recursive: true });

const watch = process.argv.includes('--watch');

const options = {
  entryPoints: [path.join(root, 'client/src/main.tsx')],
  bundle: true,
  outdir,
  entryNames: 'app',
  assetNames: 'assets/[name]-[hash]',
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  format: 'esm',
  target: ['es2020'],
  jsx: 'automatic',
  minify: !watch,
  sourcemap: watch,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
};

const copyHtml = () => {
  const src = path.join(root, 'client/index.html');
  fs.copyFileSync(src, path.join(outdir, 'index.html'));
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  copyHtml();
  console.log('[client] watching for changes…');
} else {
  const start = Date.now();
  await esbuild.build(options);
  copyHtml();
  const size = fs.statSync(path.join(outdir, 'app.js')).size;
  console.log(`[client] built app.js (${(size / 1024).toFixed(0)} kB) in ${Date.now() - start}ms`);
}
