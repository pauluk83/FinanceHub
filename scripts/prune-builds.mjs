#!/usr/bin/env node
/**
 * Keep only the newest local Windows installers and iPhone IPAs.
 *
 *   node scripts/prune-builds.mjs [--dry-run]
 *
 * A release version can have several iPhone files (unsigned, signed, Future),
 * so the limit counts versions, not files. Sidecars for a kept version stay;
 * sidecars for a removed version go with it. The download tools in
 * release/ios (Sideloadly, iTunes) are never touched.
 */
import { existsSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KEEP = 2;
const WINDOWS_BUILD = /^FinanceHub-Setup-(\d{4}\.\d{1,2}\.\d{1,2}(?:\.[1-9]\d*)?)\.exe(?:\.blockmap)?$/;
const IPHONE_BUILD = /^FinanceHub-(\d{4}\.\d{1,2}\.\d{1,2}(?:\.[1-9]\d*)?)(?:-signed|-Future)?\.ipa(?:\.json)?$/;

function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 4; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function newestVersions(versions, keep) {
  return [...new Set(versions)].sort(compareVersions).slice(-keep);
}

function pruneDir(dir, pattern, keep, dryRun, removed) {
  if (!existsSync(dir)) return [];
  const matches = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name, version: entry.name.match(pattern)?.[1] }))
    .filter((entry) => entry.version);
  const kept = newestVersions(matches.map((entry) => entry.version), keep);
  for (const entry of matches) {
    if (kept.includes(entry.version)) continue;
    const path = join(dir, entry.name);
    if (!dryRun) unlinkSync(path);
    removed.push(path);
  }
  return kept;
}

export function pruneBuilds({ root = ROOT, keep = KEEP, dryRun = false } = {}) {
  const removed = [];
  const windows = pruneDir(join(root, 'release'), WINDOWS_BUILD, keep, dryRun, removed);
  const ios = pruneDir(join(root, 'release', 'ios'), IPHONE_BUILD, keep, dryRun, removed);
  return { removed: removed.sort(), kept: { windows, ios } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dryRun = process.argv.includes('--dry-run');
  const result = pruneBuilds({ dryRun });
  console.log(`Windows installers kept: ${result.kept.windows.join(', ') || '(none)'}`);
  console.log(`iPhone IPAs kept: ${result.kept.ios.join(', ') || '(none)'}`);
  for (const path of result.removed) console.log(`${dryRun ? 'would remove' : 'removed'} ${path}`);
  if (result.removed.length === 0) console.log('No old builds to remove.');
}
