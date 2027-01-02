import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (relative: string) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

const pkg = JSON.parse(read('package.json'));
const agents = read('AGENTS.md');
const iosReadme = read('ios/README.md');
const readme = read('README.md');

test('the iPhone release has one package step and no signing or automatic install script', () => {
  assert.equal(pkg.scripts['ios:package'], 'node scripts/ios-install.mjs --package-only');
  assert.equal(pkg.scripts['ios:sign'], undefined);
  assert.equal(pkg.scripts['ios:install'], undefined);
  assert.equal(existsSync(new URL('../scripts/ios-sign.mjs', import.meta.url)), false);
  assert.equal(existsSync(new URL('../scripts/ios-sign.py', import.meta.url)), false);
});

test('the release documentation names the unsigned IPA and Sideloadly as the one path', () => {
  for (const doc of [agents, iosReadme, readme]) {
    assert.match(doc, /npm run ios:package/, 'the package step is documented');
    assert.match(doc, /Sideloadly/);
    assert.doesNotMatch(doc, /npm run ios:sign/);
    assert.doesNotMatch(doc, /AppsOnAir/);
    assert.doesNotMatch(doc, /npm run ios:install/);
  }
});
