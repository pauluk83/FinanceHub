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

test('the bundled app offers Google sign-in through the system sheet', () => {
  // Google blocks its consent page inside a web view, so the shell runs it in
  // ASWebAuthenticationSession and returns the PKCE callback to the page.
  assert.match(login, /Continue with Google/);
  assert.doesNotMatch(login, /Google and passkey sign-in/);
  // Passkeys stay on the hosted origin, which owns the relying-party domain.
  assert.match(login, /passkeyAvailable && !BUNDLED_APP/);
  assert.match(login, /signInWithPassword/);

  const auth = read('app/src/auth.ts');
  assert.match(auth, /NATIVE_OAUTH_REDIRECT = 'http:\/\/127\.0\.0\.1:53682\/auth\/callback'/);
  assert.match(auth, /startNativeOAuth\(data\.url\)/);
  assert.match(auth, /exchangeCodeForSession\(code\)/);

  const bridge = read('ios/FinanceHub/Sources/FinanceHub/ShellBridge.swift');
  assert.match(bridge, /case "oauth":/);
  const sheet = read('ios/FinanceHub/Sources/FinanceHub/OAuthSignIn.swift');
  assert.match(sheet, /ASWebAuthenticationSession/);
  assert.match(sheet, /127\.0\.0\.1:53682/);
  assert.match(sheet, /\\\(Self\.callbackScheme\):\/\/\\\(Self\.callbackHost\)\/callback/);
});
