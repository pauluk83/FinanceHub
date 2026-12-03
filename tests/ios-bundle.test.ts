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
