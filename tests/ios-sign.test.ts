import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative: string) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

const pkg = JSON.parse(read('package.json'));
const launcher = read('scripts/ios-sign.mjs');
const helper = read('scripts/ios-sign.py');
const agents = read('AGENTS.md');
const iosReadme = read('ios/README.md');
const readme = read('README.md');

test('npm run ios:sign runs the signing helper inside WSL', () => {
  assert.equal(pkg.scripts['ios:sign'], 'node scripts/ios-sign.mjs');
  assert.match(launcher, /scripts', 'ios-sign\.py'/);
  assert.match(launcher, /'--root', root/);
  assert.match(launcher, /\.\.\.flags/);
  assert.match(helper, /--udid/);
  assert.match(helper, /FINANCEHUB_IOS_UDID/);
});

test('the signing helper gets a development profile for the target UDID', () => {
  assert.match(helper, /downloadTeamProvisioningProfile\.action/);
  assert.match(helper, /ios\/addDevice\.action/);
  assert.match(helper, /ios\/addAppId\.action/);
  assert.match(helper, /ProvisionedDevices/);
  assert.match(helper, /DeveloperCertificates/);
  assert.match(helper, /signing-target\.json/);
  assert.match(helper, /XTLAuthToken/);
  assert.match(helper, /XTLLocalUserUID/);
  assert.match(helper, /X-Apple-I-MD-RINFO/);
});

test('the signing helper uses the xtool identity and profile entitlements', () => {
  assert.match(helper, /privateKey/);
  assert.match(helper, /certificate/);
  assert.match(helper, /Entitlements/);
  assert.match(helper, /application-identifier/);
  assert.match(helper, /plistlib\.dumps\(entitlements/);
  assert.match(helper, /entitlements_path/);
  assert.match(helper, /CFBundleIdentifier/);
});

test('the signing helper pins zsign and writes a separate signed IPA', () => {
  assert.match(helper, /zsign-linux-x86_64\.tar\.gz/);
  assert.match(helper, /e384af9432a86d72262436f6df32c39d4193a31fcde5349f1ac6c3c293c8b8b2/);
  assert.match(helper, /-signed\.ipa/);
  assert.match(helper, /unsignedSha256/);
  assert.match(helper, /FINANCEHUB_ZSIGN/);
});

test('the signing helper verifies the signature before publishing it', () => {
  assert.match(helper, /CodeResources/);
  assert.match(helper, /LC_CODE_SIGNATURE/);
  assert.match(helper, /0x1D/);
  assert.match(helper, /cms/);
  assert.match(helper, /-verify/);
  assert.match(helper, /os\.replace/);
  assert.match(helper, /failed verification/);
});

test('the signing step is listed in the release documentation', () => {
  for (const doc of [agents, iosReadme, readme]) {
    assert.match(doc, /npm run ios:sign/, 'documented in the release flow');
  }
});
