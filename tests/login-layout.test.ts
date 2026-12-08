import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { LoginSection } from '../app/src/loginLayout.ts';

const root = new URL('../', import.meta.url);
const read = (relative: string) => readFileSync(new URL(relative, root), 'utf8');

const store = read('app/src/loginLayout.ts');
const login = read('app/src/views/login.tsx');
const menu = read('app/src/views/menuLayout.tsx');

test('the sign-in parts that can be hidden are one small catalogue', () => {
  assert.match(store, /LOGIN_SECTION_IDS = \['email', 'demo', 'theme'\] as const/);
  assert.match(store, /financehub\.login\.hidden\.v1/);
  assert.match(store, /export function isLoginSectionHidden/);
});

test('the sign-in card honours each hidden part', () => {
  // The theme picker sits in the shared frame, the form and its switches are
  // one block, and the sample budget card is optional.
  assert.match(login, /\{showThemePicker && <AuthThemePicker \/>\}/);
  assert.match(login, /\{!emailHidden && <div className="auth-divider">/);
  assert.match(login, /\{!emailHidden && \(\s*<>\s*<form className="auth-form"/);
  assert.match(login, /\{!demoHidden && onTryDemo && \(/);
});

test('Settings lists the sign-in parts beside the sidebar layout', () => {
  assert.match(menu, /LOGIN_SECTIONS\.map/);
  assert.match(menu, /writeHiddenLoginSections\(next\)/);
  assert.match(menu, /Show \$\{section\.label\} on the sign-in page/);
  assert.match(menu, /Sign-in page/);
});

test('the hidden list round-trips in catalogue order and drops unknown ids', async () => {
  const saved = new Map<string, string>();
  const globals = globalThis as unknown as { window?: unknown };
  globals.window = {
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); },
    },
  };
  try {
    const layout = await import('../app/src/loginLayout.ts');
    assert.deepEqual(layout.readHiddenLoginSections(), []);
    assert.equal(layout.writeHiddenLoginSections(['theme', 'email'] as LoginSection[]), true);
    assert.equal(saved.get('financehub.login.hidden.v1'), '["email","theme"]');
    assert.deepEqual(layout.readHiddenLoginSections(), ['email', 'theme']);
    // A stale or hand-edited value must not invent a part that does not exist.
    saved.set('financehub.login.hidden.v1', '["email","bogus",3]');
    assert.deepEqual(layout.readHiddenLoginSections(), ['email']);
    saved.set('financehub.login.hidden.v1', 'not json');
    assert.deepEqual(layout.readHiddenLoginSections(), []);
  } finally {
    delete globals.window;
  }
});
