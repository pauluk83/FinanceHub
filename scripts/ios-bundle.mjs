#!/usr/bin/env node
/**
 * Copy the hosted web build into the iPhone app so the shell serves it from the
 * phone instead of fetching financehub-uk.pages.dev.
 *
 * It is the same bundle the site serves, which is deliberate: sign-in, sync, the
 * vault and the AI section keep working, and a release only has to be copied in
 * with `npm run bundle:ios` before the app is rebuilt.
 *
 * `npm run bundle:ios -- --skip-build` copies the hosted build the release command
 * just made, so the phone carries the exact build the site serves.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = join(ROOT, 'dist-web');
// SwiftPM resource paths are relative to the target directory, not the package.
const TARGET = join(ROOT, 'ios', 'FinanceHub', 'Sources', 'FinanceHub', 'Resources', 'web');
const skipBuild = process.argv.includes('--skip-build');

function fail(message) {
  console.error(`bundle:ios — ${message}`);
  process.exit(1);
}

// One command string, so Windows and POSIX both run the project's own script.
if (!skipBuild) {
  try {
    execSync('npm run build:web:hosted', { cwd: ROOT, stdio: 'inherit' });
  } catch (error) {
    fail(`the hosted web build failed (${error.message}); the app keeps its previous bundle`);
  }
}

if (!existsSync(join(SITE, 'index.html'))) {
  fail(skipBuild
    ? 'dist-web/index.html is missing; build or deploy the hosted bundle first'
    : 'dist-web/index.html is missing after the build');
}

rmSync(TARGET, { recursive: true, force: true });
mkdirSync(TARGET, { recursive: true });
cpSync(SITE, TARGET, {
  recursive: true,
  // `_headers` is a Cloudflare Pages file and means nothing inside the app.
  filter: (source) => !source.split(/[\\/]/).pop().startsWith('_headers'),
});

// Settings shows the shell's own bundle version, not the web app's, so stamp the
// plist from package.json here: every rebuild then agrees with the served build.
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const PLIST = join(ROOT, 'ios', 'FinanceHub', 'Info.plist');
const plist = readFileSync(PLIST, 'utf8');
const stamped = plist
  .replace(
    /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/,
    `$1${version}$2`,
  )
  .replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${version}$2`);
if (!plist.includes('<key>CFBundleShortVersionString</key>') || !plist.includes('<key>CFBundleVersion</key>')) {
  fail('Info.plist is missing CFBundleShortVersionString or CFBundleVersion');
}
if (stamped !== plist) {
  writeFileSync(PLIST, stamped);
  console.log(`bundle:ios — Info.plist version stamped ${version}`);
}

let bytes = 0;
function measure(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) measure(child);
    else bytes += statSync(child).size;
  }
}
measure(TARGET);

console.log(`bundle:ios — web build copied into Sources/FinanceHub/Resources/web (${(bytes / 1024 / 1024).toFixed(2)} MiB)`);
