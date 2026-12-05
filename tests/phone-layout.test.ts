import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');
const start = css.indexOf('phone shell (R1)');
assert.ok(start > 0, 'the phone shell block is where the tests expect it');
const phone = css.slice(start, css.indexOf('\n}', css.indexOf('th, td { overflow-wrap: break-word; }', start)));

test('phone text scales with the display instead of sitting at the desktop size', () => {
  assert.match(phone, /--phone-text:\s*clamp\(13\.5px, 3\.9vw, 16\.5px\)/);
  assert.match(phone, /--phone-small:\s*clamp\(/);
  assert.match(phone, /body \{ font-size: var\(--phone-text\)/);
  assert.match(phone, /table \{ font-size: var\(--phone-small\)/);
});

test('the bottom tab bar keeps one size so taps land on the icon under the finger', () => {
  assert.match(phone, /--phone-icon:\s*20px;/);
  assert.match(phone, /--phone-tab-h:\s*\d+px;/);
  assert.match(phone, /\.mobile-tab-icon \{ font-size: var\(--phone-icon\)/);
  assert.doesNotMatch(phone, /\.mobile-tab-icon \{ font-size: clamp\(/);
  assert.doesNotMatch(phone, /\.mobile-tab \{ font-size: clamp\(/);
});

test('a row wider than the phone pans sideways instead of clipping', () => {
  assert.match(phone, /\.content \{ overflow-x: auto/);
  assert.match(phone, /-webkit-overflow-scrolling: touch/);
  assert.match(phone, /overscroll-behavior-x: contain/);
});

test('long labels wrap rather than end in an ellipsis on a phone', () => {
  assert.match(phone, /white-space: normal;\s*overflow: visible;\s*text-overflow: clip;/);
  // `anywhere` let a name column shrink past the word, breaking "Vanquis" into
  // fragments; `break-word` keeps the word whole and lets the table pan instead.
  assert.match(phone, /th, td \{ overflow-wrap: break-word; \}/);
});

const ledgerCss = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');

test('a phone shows ledger cards and never the wide table', () => {
  assert.match(ledgerCss, /\.tx-cards \{ display: none; \}/);
  assert.match(ledgerCss, /@media \(max-width: 720px\) \{\s*\.tx-table \{ display: none; \}/);
  assert.match(ledgerCss, /\.tx-card-actions \{ display: flex; gap: 6px; \}/);
});

test('bills, accounts and cards are one card per row on a phone', () => {
  assert.match(ledgerCss, /\.bills-table, \.accounts-table, \.cards-table,/);
  assert.match(ledgerCss, /\.dash-accounts-table, \.dash-cards-table,\s*\.bill-changes-table, \.dash-bills-table \{ display: none; \}/);
  assert.match(ledgerCss, /\.row-cards \{ display: grid; gap: 10px; padding: 12px; \}/);
  assert.match(ledgerCss, /\.row-card \{/);
  const money = readFileSync(new URL('../app/src/views/money.tsx', import.meta.url), 'utf8');
  assert.match(money, /className="bills-table ledger-table-start"/);
  assert.match(money, /className="accounts-table ledger-table-start"/);
  assert.match(money, /className="cards-table ledger-table-start"/);
  assert.match(money, /className="bill-changes-table ledger-table-start"/);
  assert.equal((money.match(/className="row-cards/g) ?? []).length, 4, 'bills, accounts, cards and bill changes each have a card list');
  const overview = readFileSync(new URL('../app/src/views/overview.tsx', import.meta.url), 'utf8');
  assert.match(overview, /className="dash-accounts-table"/);
  assert.match(overview, /className="dash-cards-table"/);
  assert.match(overview, /className="dash-bills-table ledger-table-start"/);
});

test('the dashboard no longer repeats the duplicate warning, and the menu closes on iOS', () => {
  const overview = readFileSync(new URL('../app/src/views/overview.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(overview, /duplicate groups|Review in Data health/);
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /Back to the previous section/);
  assert.match(app, /pushViewHistory/);
  assert.match(app, /window\.visualViewport/);
  assert.match(app, /palette-head/);
  assert.match(app, /aria-label="Back to the page"/);
  assert.match(app, /aria-label="Close the menu"/);
  const css = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');
  assert.match(css, /\.palette-head \{ display: flex;/);
});
