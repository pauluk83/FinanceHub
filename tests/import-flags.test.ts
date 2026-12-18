import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Dataset } from '../core/engine.ts';
import { isScheduledBenefitRow } from '../core/importFlags.ts';
import { isReadyToAdd, mergeStagedRows, reviewGroups, type StageRow } from '../app/src/views/tools/staging.ts';

/** A budget that carries nothing but the benefit schedule a test needs. */
const budget = (schedules: { pip?: any[]; uc?: any[] } = {}): Dataset => ({
  settings: {
    targetYear: 2026, startMonth: 1, currency: 'GBP', monthsInYear: 12,
    asOfDate: '2026-12-05', lockCutoff: '2026-01-01', anchorDate: '2026-01-01',
  },
  accounts: [], people: [], cards: [], bills: [], billChanges: [],
  incomeSchedules: { pip: schedules.pip ?? [], uc: schedules.uc ?? [] },
  transactions: [], providers: {},
});

const payment = (month: string, date: string, amountPence: number) => ({
  month,
  year2026: { date, amountPence },
  year2027: { date: '', amountPence: 0 },
  year2028: { date: '', amountPence: 0 },
});

const benefit = (description: string, date = '2026-12-05', type = 'Income', ds = budget()) =>
  isScheduledBenefitRow(ds, { description, type, date });

test('PIP and Universal Credit credits are recognised when the Income page carries them', () => {
  const ds = budget({
    pip: [payment('Dec', '2026-12-05', 80_000)],
    uc: [payment('Dec', '2026-12-27', 120_000)],
  });
  assert.equal(benefit('DWP PIP 2026', '2026-12-05', 'Income', ds), true);
  assert.equal(benefit('Personal Independence Payment', '2026-12-06', 'Income', ds), true, 'a credit posting a day late is the same payment');
  assert.equal(benefit('DWP UC', '2026-12-27', 'Income', ds), true);
});

test('a benefit credit the schedule does not carry stays ticked', () => {
  assert.equal(benefit('DWP PIP', '2026-12-05', 'Income', budget()), false, 'no schedule at all means the credit is the only record');
  const november = budget({ pip: [payment('Nov', '2026-11-07', 80_000)] });
  assert.equal(benefit('DWP PIP', '2026-12-05', 'Income', november), false, 'a month with no scheduled payment is not double counted');
  const zero = budget({ pip: [payment('Dec', '2026-12-05', 0)] });
  assert.equal(benefit('DWP PIP', '2026-12-05', 'Income', zero), false, 'a zero-amount row counts no money');
  const ds = budget({ pip: [payment('Dec', '2026-12-05', 80_000)] });
  assert.equal(benefit('DWP PIP', '2026-12-26', 'Income', ds), false, 'a date away from the planned payment is its own row');
});

test('only income can be a scheduled benefit, and lookalikes are left alone', () => {
  const ds = budget({ pip: [payment('Dec', '2026-12-05', 80_000)] });
  assert.equal(benefit('DWP PIP', '2026-12-05', 'Expense', ds), false);
  assert.equal(benefit('Piping hot coffee', '2026-12-05', 'Income', ds), false, 'a word that merely starts with pip is not PIP');
  assert.equal(benefit('Tesco store', '2026-12-05', 'Income', ds), false);
  assert.equal(benefit('Uckfield train', '2026-12-05', 'Income', ds), false, 'uc inside a word is not Universal Credit');
  assert.equal(benefit('Starling', '2026-12-05', 'Income', ds), false);
});

test('the import review ticks a benefit credit unless the Income page already has it', () => {
  const importView = readFileSync(new URL('../app/src/views/tools/import.tsx', import.meta.url), 'utf8');
  assert.match(importView, /isScheduledBenefitRow\(ds, candidate\)/);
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

test('the import review splits ticked rows from the rest, newest first', () => {
  const rows = [
    staged('starling_old_ready', { date: '2026-11-02' }),
    staged('starling_in_log', { date: '2026-11-05', duplicateWith: 'existing', add: false }),
    staged('starling_ticked_in_log', { date: '2026-11-06', duplicateWith: 'existing', add: true }),
    staged('starling_unticked', { date: '2026-11-04', add: false }),
    staged('starling_dup_file', { date: '2026-11-03', duplicateWith: 'staged', add: false }),
    staged('starling_new', { date: '2026-11-07' }),
    staged('starling_out', { date: '2026-11-08', outOfWindow: true, add: true }),
  ];
  const { likely, other } = reviewGroups(rows);
  const ready = rows.filter(isReadyToAdd);

  assert.deepEqual(likely.map((row) => row.id), ['starling_new', 'starling_ticked_in_log', 'starling_old_ready']);
  assert.deepEqual(likely.map((row) => row.id).sort(), ready.map((row) => row.id).sort(), 'the top group is exactly what the button adds');
  assert.equal(likely.every(isReadyToAdd), true);
  assert.deepEqual(other.map((row) => row.id), [
    'starling_out', 'starling_in_log', 'starling_unticked', 'starling_dup_file',
  ]);
  assert.equal(other.some(isReadyToAdd), false, 'every ticked row in the window sits above the button');
});

test('the Add to log button sits directly under the ticked rows, above the other rows', () => {
  const importView = readFileSync(new URL('../app/src/views/tools/import.tsx', import.meta.url), 'utf8');
  const likely = importView.indexOf('Likely to add');
  const addButton = importView.indexOf('Add {ready.length} to log');
  const other = importView.indexOf('review-group-other');

  assert.ok(likely !== -1 && addButton !== -1 && other !== -1);
  assert.ok(likely < addButton, 'the likely rows come before the Add button');
  assert.ok(addButton < other, 'the Add button comes before the other rows');
  assert.match(importView, /const ready = staging\.filter\(isReadyToAdd\)/);
  assert.match(importView, /Ticked rows ready to add/);
  assert.match(importView, /data-stage-toggle=/);
});
