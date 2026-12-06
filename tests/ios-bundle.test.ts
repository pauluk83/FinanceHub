import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative: string) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

const manifest = read('ios/FinanceHub/Package.swift');
const script = read('scripts/ios-bundle.mjs');
const ignore = read('ios/FinanceHub/.gitignore');

test('the web bundle is a SwiftPM resource at the path the copy script writes', () => {
  // SwiftPM resolves resource paths against the target directory, so the script and
  // the manifest have to agree or the app ships without its own build.
  assert.match(manifest, /\.copy\("Resources\/web"\)/);
  assert.match(script, /'Sources', 'FinanceHub', 'Resources', 'web'/);
});

test('the copied build stays out of git and out of the package', () => {
  assert.match(ignore, /^Sources\/FinanceHub\/Resources\/web\/$/m);
});

test('the copy script builds the hosted bundle rather than the desktop one', () => {
  assert.match(script, /npm run build:web:hosted/);
  assert.doesNotMatch(script, /build:web:store/);
});

test('the copy script can reuse the released build without rebuilding it', () => {
  // The release command copies dist-web with --skip-build so the phone carries
  // the exact bundle the site serves, not a second build made minutes later.
  assert.match(script, /const skipBuild = process\.argv\.includes\('--skip-build'\)/);
  assert.match(script, /if \(!skipBuild\) \{/);
  assert.match(script, /build or deploy the hosted bundle first/);
});

test('the shell reports the same version as the app it bundles', () => {
  // iOS Settings reads these keys, so they follow package.json rather than a
  // hand-set 1.0 that no longer matches the web build inside the app.
  const pkg = JSON.parse(read('package.json'));
  const plist = read('ios/FinanceHub/Info.plist');
  for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) {
    const match = plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
    assert.ok(match, `${key} is declared`);
    assert.equal(match[1], pkg.version, `${key} matches package.json`);
  }
  assert.match(script, /CFBundleShortVersionString/, 'bundle:ios stamps the plist');
});

test('the shell declares what opens it: CSVs, quick actions and financehub:// links', () => {
  const plist = read('ios/FinanceHub/Info.plist');
  assert.match(plist, /CFBundleURLSchemes/);
  assert.match(plist, /<string>financehub<\/string>/, 'Shortcuts can open financehub://add');
  assert.match(plist, /public\.comma-separated-values-text/, 'Files and Mail can send a CSV');
  assert.match(plist, /LSSupportsOpeningDocumentsInPlace/);
  for (const title of ['Add transaction', 'Import a bank CSV', 'Reports']) {
    assert.ok(plist.includes(title), `${title} quick action is declared`);
  }
});

test('the local server answers Starling only for the page it started', () => {
  const server = read('ios/FinanceHub/Sources/FinanceHub/LocalWebServer.swift');
  for (const route of ['/starling/status', '/starling/token', '/starling/forget', '/starling/accounts', '/starling/balance', '/starling/transactions']) {
    assert.ok(server.includes(`"${route}"`), `${route} is handled`);
  }
  assert.match(server, /x-financehub-token/, 'the per-launch secret is required');
  assert.match(server, /clientToken = UUID\(\)\.uuidString/, 'the secret is fresh for each launch');
  assert.match(server, /api\.starlingbank\.com/, 'the shell calls Starling itself');
  const keychain = read('ios/FinanceHub/Sources/FinanceHub/StarlingKeychain.swift');
  assert.match(keychain, /kSecAttrAccessibleWhenUnlockedThisDeviceOnly/, 'the token never leaves the phone');
});
