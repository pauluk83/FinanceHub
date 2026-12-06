#!/usr/bin/env node
/**
 * Push a completed release only after the three-target release check.
 *
 *   npm run release:push
 *
 * The wrapper refuses to push when the tag is missing or does not point at HEAD,
 * then runs `npm run release:check`. That check covers the web bundle, Windows
 * installer assets and the iPhone IPA provenance, so a release cannot be pushed
 * with an old phone build.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const tag = `v${version}`;

function git(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

const tagSha = git(['rev-parse', '--verify', '--quiet', `${tag}^{commit}`]);
if ((tagSha.status ?? 1) !== 0) {
  console.error(`release:push — ${tag} does not exist; create it after committing: git tag ${tag}`);
  process.exit(1);
}
const headSha = git(['rev-parse', 'HEAD']);
if ((headSha.status ?? 1) !== 0 || tagSha.stdout.trim() !== headSha.stdout.trim()) {
  console.error(`release:push — ${tag} does not point at HEAD; move it after committing: git tag -f ${tag}`);
  process.exit(1);
}

const check = spawnSync('npm', ['run', 'release:check'], { cwd: ROOT, stdio: 'inherit', shell: true });
if ((check.status ?? 1) !== 0) {
  console.error('\nrelease:push — release:check failed; nothing was pushed.');
  process.exit(check.status ?? 1);
}

const push = spawnSync('git', ['push', 'origin', 'main', tag], { cwd: ROOT, stdio: 'inherit' });
if ((push.status ?? 1) !== 0) process.exit(push.status ?? 1);
console.log(`\nrelease:push — pushed main and ${tag}`);
