import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');
const start = css.indexOf('phone shell (R1)');
assert.ok(start > 0, 'the phone shell block is where the tests expect it');
const phone = css.slice(start, css.indexOf('\n}', css.indexOf('th, td { overflow-wrap: anywhere; }', start)));

test('phone text scales with the display instead of sitting at the desktop size', () => {
  assert.match(phone, /--phone-text:\s*clamp\(13\.5px, 3\.9vw, 16\.5px\)/);
  assert.match(phone, /--phone-small:\s*clamp\(/);
  assert.match(phone, /body \{ font-size: var\(--phone-text\)/);
  assert.match(phone, /table \{ font-size: var\(--phone-small\)/);
});

test('icons scale with the phone text', () => {
  assert.match(phone, /--phone-icon:\s*clamp\(/);
  assert.match(phone, /\.mobile-tab-icon \{ font-size: var\(--phone-icon\)/);
});

test('a row wider than the phone pans sideways instead of clipping', () => {
  assert.match(phone, /\.content \{ overflow-x: auto/);
  assert.match(phone, /-webkit-overflow-scrolling: touch/);
  assert.match(phone, /overscroll-behavior-x: contain/);
});

test('long labels wrap rather than end in an ellipsis on a phone', () => {
  assert.match(phone, /white-space: normal;\s*overflow: visible;\s*text-overflow: clip;/);
  assert.match(phone, /th, td \{ overflow-wrap: anywhere; \}/);
});

const ledgerCss = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');

test('a phone shows ledger cards and never the wide table', () => {
  assert.match(ledgerCss, /\.tx-cards \{ display: none; \}/);
  assert.match(ledgerCss, /@media \(max-width: 720px\) \{\s*\.tx-table \{ display: none; \}/);
  assert.match(ledgerCss, /\.tx-card-actions \{ display: flex; gap: 6px; \}/);
});
