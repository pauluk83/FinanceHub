import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative: string) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

const runtime = read('app/src/runtime.ts');
const main = read('app/src/main.tsx');
const login = read('app/src/views/login.tsx');
const server = read('ios/FinanceHub/Sources/FinanceHub/LocalWebServer.swift');
const webView = read('ios/FinanceHub/Sources/FinanceHub/FinanceWebView.swift');
const root = read('ios/FinanceHub/Sources/FinanceHub/RootView.swift');

test('the bundled app is identified by its loopback origin', () => {
  // Guarded for the SSR test harness, where `window` exists without a location.
  assert.match(runtime, /export const BUNDLED_APP = \(typeof window !== 'undefined' \? window\.location\?\.hostname : undefined\) === '127\.0\.0\.1'/);
});

test('the bundled app never keeps a service worker or cache from an older build', () => {
  assert.match(main, /if \(BUNDLED_APP\)/);
  assert.match(main, /getRegistrations\(\)/);
  assert.match(main, /registration\.unregister\(\)/);
  assert.match(main, /caches\.keys\(\)/);
  assert.match(main, /caches\.delete\(key\)/);
  // Registration is for the hosted PWA only.
  assert.match(main, /const pwaOrigin = !BUNDLED_APP &&/);
});

test('the shell asks for a fresh page and the server forbids storing it', () => {
  assert.match(webView, /cachePolicy: \.reloadIgnoringLocalCacheData/);
  assert.match(server, /Cache-Control: no-store, no-cache, must-revalidate/);
  assert.match(root, /URLCache\.shared\.removeAllCachedResponses\(\)/);
});

test('passkey and social sign-in are explained away rather than failing in the app', () => {
  assert.match(login, /BUNDLED_APP && \(/);
  assert.match(login, /\{mode !== 'reset' && !BUNDLED_APP && \(/);
  assert.match(login, /Google and passkey sign-in/);
  // The email and password form is never gated on the origin.
  assert.match(login, /signInWithPassword/);
});
