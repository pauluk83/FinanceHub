import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isNativeShell,
  lockLabel,
  normalizeBiometry,
  normalizeShellStatus,
} from '../app/src/nativeShell.ts';

test('the bridge is inert outside the iPhone shell', () => {
  // Node, the browser and the Windows app never inject window.financehubShell.
  assert.equal(isNativeShell(), false);
});

test('unknown biometry falls back to the generic device lock', () => {
  assert.equal(normalizeBiometry('face'), 'face');
  assert.equal(normalizeBiometry('touch'), 'touch');
  assert.equal(normalizeBiometry('passcode'), 'passcode');
  assert.equal(normalizeBiometry('FaceID'), 'none');
  assert.equal(normalizeBiometry(undefined), 'none');
  assert.equal(normalizeBiometry({}), 'none');
});

test('a shell status is read strictly, so a malformed reply cannot unlock', () => {
  assert.deepEqual(normalizeShellStatus(undefined), {
    enabled: false,
    locked: false,
    biometry: 'none',
    passphraseStored: false,
    idleMinutes: 5,
  });

  assert.deepEqual(
    normalizeShellStatus({
      enabled: 'true',
      locked: 1,
      biometry: 'face',
      passphraseStored: 'yes',
      idleMinutes: '10',
    }),
    { enabled: false, locked: false, biometry: 'face', passphraseStored: false, idleMinutes: 10 },
  );

  assert.deepEqual(
    normalizeShellStatus({ enabled: true, locked: true, biometry: 'passcode', passphraseStored: true, idleMinutes: 15 }),
    { enabled: true, locked: true, biometry: 'passcode', passphraseStored: true, idleMinutes: 15 },
  );
});

test('a missing or nonsensical idle time keeps the five-minute default', () => {
  assert.equal(normalizeShellStatus({ idleMinutes: 0 }).idleMinutes, 5);
  assert.equal(normalizeShellStatus({ idleMinutes: -3 }).idleMinutes, 5);
  assert.equal(normalizeShellStatus({ idleMinutes: 'soon' }).idleMinutes, 5);
  assert.equal(normalizeShellStatus({ idleMinutes: 1.6 }).idleMinutes, 1);
});

test('the lock is named after the check the phone will actually show', () => {
  assert.equal(lockLabel('face'), 'Face ID');
  assert.equal(lockLabel('touch'), 'Touch ID');
  assert.equal(lockLabel('passcode'), 'iPhone passcode');
  assert.equal(lockLabel('none'), 'Device lock');
});
