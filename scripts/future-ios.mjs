#!/usr/bin/env node
/**
 * Build the bridge test app for the iPhone.
 *
 *   npm run ios:future
 *
 * It is the release app with one build flag on: the console interface
 * (VITE_BRIDGE_DEFAULT=1) is the starting shell, so the IPA shows the sector
 * console, the station map and the telemetry panel instead of the sidebar and
 * the tab bar. The budget, the vault, sync and the sign-in of the release are
 * untouched: only the shell differs.
 *
 * The steps are: build the hosted bundle in `future` mode, copy it into the
 * xtool app, build in WSL, package
 * release/ios/FinanceHub-Future-<version>.ipa with a provenance file, then put
 * the normal hosted bundle back so the checkout still matches the release.
 *
 * Install the unsigned IPA with Sideloadly on Windows:
 *
 *   npm run ios:package -- --skip-bundle --skip-build
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const APP = join(ROOT, 'ios', 'FinanceHub', 'xtool', 'FinanceHub.app');
const RELEASE_DIR = join(ROOT, 'release', 'ios');
const IPA = join(RELEASE_DIR, `FinanceHub-Future-${pkg.version}.ipa`);
const STAMP = `${IPA}.json`;
// The future bundle stays in place by default, so the packaged Future IPA is
// the test interface for Sideloadly. A release rebuilds the hosted bundle anyway; --restore
// rebuilds it here when the checkout must match the live site again.
const restore = process.argv.includes('--restore');

function step(message) {
  console.log(`\n▸ ${message}`);
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', shell: true });
  if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);
}

/** `D:\finance` → `/mnt/d/finance`, so WSL sees the same checkout. */
function wslPath(winPath) {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(winPath);
  if (!match) return winPath.replace(/\\/g, '/');
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

function detectDistro() {
  if (process.env.FINANCEHUB_WSL) return process.env.FINANCEHUB_WSL;
  const out = spawnSync('wsl.exe', ['-l', '-q'], { encoding: 'utf8' }).stdout ?? '';
  const names = out.replace(/\0/g, '').split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
  return names[0] ?? 'Ubuntu-24.04';
}

const DISTRO = detectDistro();

function wsl(script, timeoutSeconds = 900) {
  const result = spawnSync('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script], {
    stdio: 'inherit',
    timeout: timeoutSeconds * 1000,
  });
  return (result.status ?? 1) === 0;
}

function findWebIndex(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'web' && existsSync(join(child, 'index.html'))) return join(child, 'index.html');
      const found = findWebIndex(child);
      if (found) return found;
    }
  }
  return null;
}

step(`building the hosted bundle in future mode (v${pkg.version})`);
run('npx', ['vite', 'build', '--config', 'app/vite.config.ts', '--mode', 'future']);

if (!existsSync(join(ROOT, 'dist-web', 'index.html'))) {
  console.error('dist-web/index.html is missing after the future build');
  process.exit(1);
}
const webAsset = (readFileSync(join(ROOT, 'dist-web', 'index.html'), 'utf8').match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [''])[0];
if (!webAsset) {
  console.error('the future build has no hashed web asset; refusing to package');
  process.exit(1);
}
const bridgeFlagBaked = readdirSync(join(ROOT, 'dist-web', 'assets'))
  .filter((name) => name.endsWith('.js'))
  .some((name) => readFileSync(join(ROOT, 'dist-web', 'assets', name), 'utf8').includes('VITE_BRIDGE_DEFAULT'));
console.log(`Web asset: ${webAsset}${bridgeFlagBaked ? '' : ' (warning: the bridge default flag is not visible in the bundle text)'}`);

step('copying the future bundle into the iPhone app');
run('node', ['scripts/ios-bundle.mjs', '--skip-build']);

step('building the iPhone app (xtool in WSL)');
const appDir = wslPath(join(ROOT, 'ios', 'FinanceHub'));
if (!wsl(`cd ${appDir} && xtool dev build`)) {
  console.error('xtool dev build failed');
  process.exit(1);
}
if (!existsSync(APP)) {
  console.error(`The built app is missing at ${APP}`);
  process.exit(1);
}

const plistVersion = readFileSync(join(APP, 'Info.plist'), 'utf8')
  .match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/)?.[1] ?? '';
if (plistVersion !== pkg.version) {
  console.error(`The built app is ${plistVersion || 'unversioned'}, not ${pkg.version}`);
  process.exit(1);
}
const bundledIndex = findWebIndex(APP);
if (!bundledIndex || !readFileSync(bundledIndex, 'utf8').includes(webAsset)) {
  console.error(`The built app does not contain ${webAsset}; run bundle:ios and rebuild it.`);
  process.exit(1);
}

step('packaging');
mkdirSync(RELEASE_DIR, { recursive: true });
const releaseDir = wslPath(RELEASE_DIR);
const ipaName = `FinanceHub-Future-${pkg.version}.ipa`;
const zipped = wsl([
  `cd ${appDir}/xtool`,
  'rm -rf /tmp/financehub-future-ipa /tmp/FinanceHub-Future.ipa',
  'mkdir -p /tmp/financehub-future-ipa/Payload',
  'cp -a FinanceHub.app /tmp/financehub-future-ipa/Payload/',
  'cd /tmp/financehub-future-ipa',
  'zip -qry /tmp/FinanceHub-Future.ipa Payload',
  `mkdir -p ${releaseDir}`,
  `cp /tmp/FinanceHub-Future.ipa ${releaseDir}/${ipaName}`,
].join(' && '), 300);
if (!zipped) {
  console.error('Could not package the IPA: zip failed.');
  process.exit(1);
}

const bytes = readFileSync(IPA);
const sha256 = createHash('sha256').update(bytes).digest('hex');
writeFileSync(STAMP, `${JSON.stringify({
  version: pkg.version,
  interface: 'bridge',
  webAsset,
  sha256,
  bytes: bytes.length,
  packagedAt: new Date().toISOString(),
}, null, 2)}\n`);

console.log(`\nIPA: ${IPA}`);
console.log(`SHA-256: ${sha256}`);
console.log(`Provenance: ${STAMP}`);

if (restore) {
  step('restoring the release hosted bundle');
  run('npm', ['run', 'build:web:hosted']);
  run('node', ['scripts/ios-bundle.mjs', '--skip-build']);
}

console.log('\nBridge test app built. Install it with:');
console.log('  npm run ios:package -- --skip-bundle --skip-build');
console.log('The bridge is also in every build: Settings → Menu layout → Interface.');
if (!restore) {
  console.log('dist-web and the iPhone app now carry the bridge bundle.');
  console.log('Run “npm run build:web:hosted && npm run bundle:ios -- --skip-build” to restore the release bundle.');
}
