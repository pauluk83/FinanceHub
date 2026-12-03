#!/usr/bin/env node
/**
 * Proves the Windows app still writes real export bytes and a real multi-page
 * PDF. Electron is the only place this can run: it needs a live Chromium, the
 * production CSP and Chromium's PDF writer.
 *
 *   npm run check:electron
 */
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = path.join(root, 'tmp', 'electron-check');
mkdirSync(work, { recursive: true });

// The report builder is TypeScript inside core/, so bundle it for the entry.
await build({
  entryPoints: [path.join(root, 'core', 'exporters.ts')],
  outfile: path.join(work, 'exporters.cjs'),
  bundle: true,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent',
});

const child = spawn(electronPath, [path.join(root, 'scripts', 'electron-print-check.entry.cjs')], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
});
child.on('exit', (code, signal) => {
  process.exit(signal ? 1 : code ?? 1);
});
