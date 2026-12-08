import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PREF_KEY,
  PASSPHRASE_KEY,
  createWindowsHello,
  nativeWindowHandle,
  parseAvailability,
  parseVerification,
} from '../electron/windows-hello.cjs';

function memoryStore(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => { values.set(key, value); },
    remove: async (key: string) => { values.delete(key); },
  };
}

test('the helper result names map to verified, cancelled and unavailable', () => {
  assert.deepEqual(parseVerification(0, 'Verified\n', ''), { ok: true, verified: true, reason: 'verified' });
  assert.deepEqual(parseVerification(1, 'Canceled\n', ''), { ok: true, verified: false, reason: 'cancelled' });
  assert.deepEqual(parseVerification(1, 'NotConfiguredForUser\n', ''), { ok: true, verified: false, reason: 'NotConfiguredForUser' });
  assert.deepEqual(parseVerification(1, 'RetriesExhausted\n', ''), { ok: true, verified: false, reason: 'RetriesExhausted' });
});

test('an interop or helper failure keeps its reason and never verifies', () => {
  const interop = parseVerification(2, '', 'hr=0x80070005');
  assert.equal(interop.ok, false);
  assert.equal(interop.verified, false);
  assert.equal(interop.reason, 'interop');
  assert.match(interop.error ?? '', /0x80070005/);

  const crashed = parseVerification(3, '', 'AccessViolationException');
  assert.equal(crashed.ok, false);
  assert.equal(crashed.reason, 'helper');
});

test('availability is only true for Available with a zero exit code', () => {
  assert.deepEqual(parseAvailability(0, 'Available'), { available: true, reason: 'Available' });
  assert.deepEqual(parseAvailability(1, 'NotConfiguredForUser'), { available: false, reason: 'NotConfiguredForUser' });
  assert.equal(parseAvailability(0, '').available, false);
});

test('the native window handle is passed through as a number', () => {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(0x1234n);
  assert.equal(nativeWindowHandle({ getNativeWindowHandle: () => buffer }), 0x1234);
  assert.equal(nativeWindowHandle({ getNativeWindowHandle: () => Buffer.alloc(4) }), 0);
  assert.equal(nativeWindowHandle(null), 0);
});

test('a stored passphrase is only released just after a Hello check', async () => {
  const store = memoryStore({ [PREF_KEY]: '1', [PASSPHRASE_KEY]: 'correct horse battery' });
  const hello = createWindowsHello({ getSecureStore: () => store, platform: 'win32', exePath: '' });

  // Nothing has verified this session, so the value is held back.
  assert.deepEqual(await hello.readPassphrase(), { state: 'locked' });
});

test('a verified check releases the passphrase until the app locks', async () => {
  const store = memoryStore({ [PREF_KEY]: '1', [PASSPHRASE_KEY]: 'correct horse battery' });
  const hello = createWindowsHello({
    getSecureStore: () => store,
    platform: 'win32',
    exePath: '',
    runProcess: async () => ({ code: 0, stdout: 'Verified\n', stderr: '', error: null }),
  });
  assert.deepEqual(await hello.readPassphrase(), { state: 'locked' });
  assert.equal((await hello.verify({ message: 'Unlock' })).verified, true);
  assert.deepEqual(await hello.readPassphrase(), { state: 'ok', passphrase: 'correct horse battery' });
  hello.lock();
  assert.deepEqual(await hello.readPassphrase(), { state: 'locked' });
});

test('a cancelled check releases nothing', async () => {
  const store = memoryStore({ [PREF_KEY]: '1', [PASSPHRASE_KEY]: 'correct horse battery' });
  const hello = createWindowsHello({
    getSecureStore: () => store,
    platform: 'win32',
    exePath: '',
    runProcess: async () => ({ code: 1, stdout: 'Canceled\n', stderr: '', error: null }),
  });
  assert.equal((await hello.verify({ message: 'Unlock' })).verified, false);
  assert.deepEqual(await hello.readPassphrase(), { state: 'locked' });
});

test('no opt-in means no stored passphrase is ever handed back', async () => {
  const store = memoryStore({ [PASSPHRASE_KEY]: 'correct horse battery' });
  const hello = createWindowsHello({ getSecureStore: () => store, platform: 'win32', exePath: '' });
  assert.deepEqual(await hello.readPassphrase(), { state: 'disabled' });
  assert.equal((await hello.savePassphrase('another long phrase')).ok, false);
  assert.equal(store.values.get(PASSPHRASE_KEY), 'correct horse battery');
});

test('saving and forgetting the passphrase follows the opt-in', async () => {
  const store = memoryStore({ [PREF_KEY]: '1' });
  const hello = createWindowsHello({ getSecureStore: () => store, platform: 'win32', exePath: '' });
  assert.deepEqual(await hello.readPassphrase(), { state: 'none' });

  assert.deepEqual(await hello.savePassphrase('a long enough passphrase'), { ok: true });
  assert.equal(store.values.get(PASSPHRASE_KEY), 'a long enough passphrase');
  assert.deepEqual(await hello.readPassphrase(), { state: 'locked' });

  assert.deepEqual(await hello.forgetPassphrase(), { ok: true });
  assert.deepEqual(await hello.readPassphrase(), { state: 'none' });
  assert.equal((await hello.savePassphrase('')).ok, false);
  assert.equal(await hello.readPreference(), true);
});

test('a platform without the helper reports unsupported instead of prompting', async () => {
  const hello = createWindowsHello({ getSecureStore: () => memoryStore(), platform: 'darwin', exePath: '' });
  assert.deepEqual(await hello.status(), {
    supported: false, available: false, enabled: false, passphraseSaved: false, reason: 'unsupported',
  });
  const attempt = await hello.verify({ message: 'Unlock' });
  assert.equal(attempt.ok, false);
  assert.equal(attempt.reason, 'unsupported');
});
