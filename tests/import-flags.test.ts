import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isScheduledBenefitRow } from '../core/importFlags.ts';
import { mergeStagedRows, type StageRow } from '../app/src/views/tools/staging.ts';

const benefit = (description: string, type = 'Income') => isScheduledBenefitRow({ description, type });

test('PIP and Universal Credit rows are recognised by the words the bank uses', () => {
  assert.equal(benefit('DWP PIP 2026'), true);
  assert.equal(benefit('PIP PAYMENT'), true);
  assert.equal(benefit('Personal Independence Payment'), true);
  assert.equal(benefit('DWP UC'), true);
  assert.equal(benefit('Universal Credit'), true);
});

test('only income can be a scheduled benefit, and lookalikes are left alone', () => {
  assert.equal(benefit('DWP PIP', 'Expense'), false);
  assert.equal(benefit('Piping hot coffee'), false, 'a word that merely starts with pip is not PIP');
  assert.equal(benefit('Tesco store'), false);
  assert.equal(benefit('Uckfield train'), false, 'uc inside a word is not Universal Credit');
  assert.equal(benefit('Starling'), false);
});

test('the import review starts PIP and UC rows unticked', () => {
  const importView = readFileSync(new URL('../app/src/views/tools/import.tsx', import.meta.url), 'utf8');
  assert.match(importView, /isScheduledBenefitRow/);
  assert.match(importView, /add: flags\[index\] === null && !candidate\.outOfWindow && !benefit/);
  assert.match(importView, /PIP\/UC scheduled/);
});

const staged = (id: string, extra: Partial<StageRow> = {}): StageRow => ({
  id,
  date: '2026-11-01',
  description: id,
  amountPence: 1_000,
  type: 'Expense',
  duplicateWith: null,
  outOfWindow: false,
  add: true,
  ...extra,
});

test('an automatic Starling check adds new rows without replacing staged work', () => {
  const csvRow = staged('csv_1', { add: false, comment: 'kept edit' });
  const oldStarling = staged('starling_a', { add: false });
  const merged = mergeStagedRows([csvRow, oldStarling], [staged('starling_a'), staged('starling_b')]);

  assert.deepEqual(merged[0], csvRow, 'a CSV row staged in the same visit is kept exactly as it was');
  assert.equal(merged.filter((row) => row.id === 'starling_a').length, 1, 'a row already in the grid is not added twice');
  assert.equal(merged.at(-1)?.id, 'starling_b', 'new Starling rows are appended');
  assert.equal(merged.length, 3);
});

test('a bank row that duplicates a staged CSV payment arrives unticked', () => {
  const csvRow = staged('csv_1', { date: '2026-11-02', description: 'Tesco Store', amountPence: 1_234 });
  const bankRow = staged('starling_x', { date: '2026-11-02', description: '  tesco   store ', amountPence: 1_234 });

  const merged = mergeStagedRows([csvRow], [bankRow]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].duplicateWith, 'staged');
  assert.equal(merged[1].add, false, 'the same payment cannot be staged twice');
});

test('a settled Starling row refreshes without losing the owner edits', () => {
  const current = staged('starling_a', { pending: true, add: false, comment: 'my note', category: 'Food' });
  const fresh = staged('starling_a', { pending: false, amountPence: 900 });

  const merged = mergeStagedRows([current], [fresh], { refreshStarling: true });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].pending, false, 'a pending row that settles is updated');
  assert.equal(merged[0].amountPence, 900);
  assert.equal(merged[0].add, false, 'a row the owner unticked stays unticked');
  assert.equal(merged[0].comment, 'my note');
  assert.equal(merged[0].category, 'Food');
});