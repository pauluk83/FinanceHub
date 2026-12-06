import test from 'node:test';
import assert from 'node:assert/strict';
import { ipaProvenanceProblem } from '../scripts/release.mjs';

const expected = {
  version: '2026.12.5',
  webAsset: 'assets/index-current.js',
  sha256: 'a'.repeat(64),
  bytes: 1_078_095,
};

const stamp = () => ({ ...expected });

test('an IPA whose provenance matches the release passes', () => {
  assert.equal(ipaProvenanceProblem(stamp(), expected), null);
});

test('a same-version IPA built from an older web asset is rejected', () => {
  const problem = ipaProvenanceProblem({ ...stamp(), webAsset: 'assets/index-older.js' }, expected);
  assert.match(problem ?? '', /contains assets\/index-older\.js, not assets\/index-current\.js/);
});

test('a tampered or replaced IPA is rejected by its hash or size', () => {
  assert.match(ipaProvenanceProblem({ ...stamp(), sha256: 'b'.repeat(64) }, expected) ?? '', /hash does not match/);
  assert.match(ipaProvenanceProblem({ ...stamp(), bytes: 1 }, expected) ?? '', /size does not match/);
  assert.match(ipaProvenanceProblem({ ...stamp(), version: '2026.12.4' }, expected) ?? '', /provenance is for 2026\.12\.4/);
});
