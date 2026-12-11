/**
 * The menu layout has to let a phone owner choose what sits on the bottom bar
 * and the order of the sidebar. Both are saved in the budget's navLayout, so a
 * reorder is not lost on the next launch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (relative: string) => readFileSync(new URL(relative, root), 'utf8');
const menu = read('app/src/views/menuLayout.tsx');
const settings = read('app/src/views/tools/settings.tsx');

test('Settings offers the menu order and the phone bar', () => {
  assert.match(settings, /<MenuLayoutSection[\s\S]*?bridgeMode=\{bridgeMode\}[\s\S]*?setBridgeMode=\{setBridgeMode\}/, 'the Interface switch reaches the view');
  assert.match(settings, /bridgeMode, setBridgeMode \}: ViewProps\)/, 'Settings takes the switch from the shell');
  assert.match(menu, /aria-label=\{`Move \$\{item\.label\} up`\}/);
  assert.match(menu, /aria-label=\{`Move \$\{item\.label\} down`\}/);
  assert.match(menu, /order: ids/, 'the new order is saved in the layout');
  assert.match(menu, /const trimmed = slots\.slice\(0, lastFilled \+ 1\)/, 'the bar keeps its slots, empty ones included');
  assert.match(menu, /phoneTabs: trimmed/, 'the phone bar is saved in the layout');
  assert.match(menu, /Phone tab bar/);
  assert.match(menu, /aria-label=\{`Phone tab \$\{slot \+ 1\}`\}/);
});

test('a reorder button steps within its own section only', () => {
  assert.match(menu, /const section = list\.filter\(\(entry\) => effectiveGroup\(entry, current\) === group\)/);
  assert.match(menu, /const neighbour = section\[at \+ delta\]/);
  assert.match(menu, /disabled=\{at <= 0\}/);
  assert.match(menu, /disabled=\{at < 0 \|\| at >= section\.length - 1\}/);
});

test('a tab already on another slot swaps places instead of doubling up', () => {
  assert.match(menu, /const already = slots\.indexOf\(id\)/);
  assert.match(menu, /slots\[already\] = slots\[slot\]/);
  assert.match(menu, /Leave a slot empty to keep that page in More/);
});
