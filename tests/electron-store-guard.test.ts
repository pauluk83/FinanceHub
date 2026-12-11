/**
 * The desktop's local surfaces have to stay shut to everything except the app.
 * These are the pure rules the main process applies; the socket and the secure
 * store are not started here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { appStorageKey, quickAddFromLink, storeRequestAllowed, storeRequestAuthorised } = require('../electron/storeGuard.cjs');

const HOSTS = new Set(['127.0.0.1:53683', 'localhost:53683']);

test('the shared store answers only on its own loopback host', () => {
  assert.equal(storeRequestAllowed({ host: '127.0.0.1:53683' }, HOSTS), true);
  assert.equal(storeRequestAllowed({ host: 'localhost:53683' }, HOSTS), true);
  assert.equal(storeRequestAllowed({ host: '127.0.0.1:53684' }, HOSTS), false);
  assert.equal(storeRequestAllowed({ host: 'evil.example:53683' }, HOSTS), false);
  assert.equal(storeRequestAllowed({}, HOSTS), false);
});

test('the shared store refuses a page from another origin', () => {
  assert.equal(storeRequestAllowed({ host: '127.0.0.1:53683', origin: 'http://localhost:5173' }, HOSTS), true);
  assert.equal(storeRequestAllowed({ host: '127.0.0.1:53683', origin: 'https://evil.example' }, HOSTS), false);
  assert.equal(storeRequestAllowed({ host: '127.0.0.1:53683', referer: 'https://evil.example/page' }, HOSTS), false);
  assert.equal(storeRequestAllowed({ host: '127.0.0.1:53683', referer: 'http://127.0.0.1:5173/' }, HOSTS), true);
});

test('a local client with no browser origin needs this launch token', () => {
  const headers = { host: '127.0.0.1:53683' };
  assert.equal(storeRequestAuthorised(headers, 'launch-token'), false);
  assert.equal(storeRequestAuthorised({ ...headers, 'x-financehub-store-token': 'wrong' }, 'launch-token'), false);
  assert.equal(storeRequestAuthorised({ ...headers, 'x-financehub-store-token': 'launch-token' }, 'launch-token'), true);
  // The browser shortcut cannot read the token, so its loopback origin stands in.
  assert.equal(storeRequestAuthorised({ ...headers, origin: 'http://localhost:5173' }, 'launch-token'), true);
});

test('the renderer reaches budget keys and sign-in keys only', () => {
  assert.equal(appStorageKey('financehub.state.v1'), true);
  assert.equal(appStorageKey('financehub.oauth.verifier.v1'), true);
  assert.equal(appStorageKey('sb-project-auth-token'), true);
  assert.equal(appStorageKey('bank.starling.personal-token'), false);
  assert.equal(appStorageKey('evil.key'), false);
  assert.equal(appStorageKey(''), false);
  assert.equal(appStorageKey('financehub.' + 'x'.repeat(300)), false);
  assert.equal(appStorageKey(null), false);
});

test('a financehub://add link keeps only the known fields', () => {
  const parsed = quickAddFromLink('financehub://add?amount=4.20&note=Coffee%20shop&date=2026-12-11&account=Starling&type=Expense&secret=1');
  assert.deepEqual(parsed, {
    draft: { amount: '4.20', comments: 'Coffee shop', date: '2026-12-11', account: 'Starling', type: 'Expense' },
  });
  assert.deepEqual(quickAddFromLink('financehub://add?note=%20%20'), { draft: {} }, 'blank fields are dropped');
  assert.match(quickAddFromLink('financehub://open?amount=1').error, /not understood/);
  assert.match(quickAddFromLink('https://example.com/add?amount=1').error, /not understood/);
  assert.match(quickAddFromLink('not a url').error, /not understood/);
});
