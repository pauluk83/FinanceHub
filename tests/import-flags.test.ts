import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Dataset } from '../core/engine.ts';
import { isScheduledBenefitRow, isScheduledBillRow, scheduleChecker } from '../core/importFlags.ts';
import {
  isReadyToAdd, mergeStagedRows, reviewGroups, withPetrolDefaults, withScheduleFlags, type StageRow,
} from '../app/src/views/tools/staging.ts';

/** A budget that carries nothing but the schedule a test needs. */
const budget = (schedules: { pip?: any[]; uc?: any[] } = {}, bills: any[] = []): Dataset => ({
  settings: {
    targetYear: 2026, startMonth: 1, currency: 'GBP', monthsInYear: 12,
    asOfDate: '2026-12-05', lockCutoff: '2026-01-01', anchorDate: '2026-01-01',
    primaryAccount: 'Starling',
  },
  accounts: [], people: [], cards: [], bills, billChanges: [],
  incomeSchedules: { pip: schedules.pip ?? [], uc: schedules.uc ?? [] },
  transactions: [], providers: {},
});

const bill = (name: string, amountPence: number, dueDay: number, extra: Record<string, unknown> = {}) => ({
  name, amountPence, dueDay, linkedSheet: '', frequency: 'Monthly', latestBalancePence: 0,
  latestPaymentPence: 0, sortOrder: 1, active: true, effectiveFrom: '', paymentMethod: 'Direct Debit',
  baseAmountPence: amountPence, baseDueDay: dueDay, ...extra,
});

const scheduledBillRow = (
  ds: Dataset,
  description: string,
  date = '2026-12-18',
  amountPence = 950,
  account = 'Starling',
  type = 'Expense',
) => isScheduledBillRow(ds, { description, date, amountPence, account, type });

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

test('a generic DWP credit matches a scheduled PIP or UC payment by amount', () => {
  const ds = budget({
    pip: [payment('Dec', '2026-12-01', 30_680)],
    uc: [payment('Dec', '2026-12-24', 130_894)],
  });
  assert.equal(benefit('DWP', '2026-12-01', 'Income', ds), true, 'without an amount, the date is enough');
  const dwp = (date: string, amountPence: number) => isScheduledBenefitRow(ds, {
    description: 'DWP', type: 'Income', date, amountPence,
  });
  assert.equal(dwp('2026-12-01', 30_680), true);
  assert.equal(dwp('2026-12-24', 130_800), true, 'a small deduction still matches the planned payment');
  assert.equal(dwp('2026-12-01', 50_000), false, 'a different amount is a different payment');
});

test('a scheduled bill debit starts unticked when the Bills page already counts it', () => {
  const ds = budget({}, [bill('PureGym', 950, 27)]);
  assert.equal(scheduledBillRow(ds, 'PureGym'), true);
  assert.equal(scheduledBillRow(ds, 'PURE GYM', '2026-12-27'), true, 'spacing and due date match');
  assert.equal(scheduledBillRow(ds, 'PureGym 1234', '2026-12-18', 800), true, '80% of the plan still settles the bill');
  assert.equal(scheduledBillRow(ds, 'PureGym', '2026-12-18', 700), false, 'a token charge does not settle it');
  assert.equal(scheduledBillRow(ds, 'Tesco', '2026-12-18', 950), false, 'another shop is left alone');
  assert.equal(scheduledBillRow(ds, 'PureGym', '2026-12-18', 950, 'Petrol'), false, 'another account is left alone');
  assert.equal(scheduledBillRow(ds, 'PureGym', '2026-12-18', 950, 'Starling', 'Income'), false, 'only expenses can be bills');
});

test('a bill paid just before next month is matched to that month', () => {
  const ds = budget({}, [bill('Water', 4_400, 2)]);
  assert.equal(scheduledBillRow(ds, 'Water', '2026-12-30', 4_400), true, 'paid 30 Dec for the 2 Jan bill');
  assert.equal(scheduledBillRow(ds, 'Water', '2026-12-20', 4_400), true, 'still December\u2019s bill');
});

test('choosing the Petrol account defaults category and tags', () => {
  const row = { category: 'Food', tags: ['lunch'], targetAccount: 'Starling' };
  assert.deepEqual(withPetrolDefaults(row, 'Petrol'), {
    ...row, category: 'Transport', tags: ['petrol'],
  });
  assert.equal(withPetrolDefaults(row, 'Starling'), row, 'other accounts are unchanged');
  assert.deepEqual(withPetrolDefaults({ category: undefined, tags: undefined }, 'Petrol'), {
    category: 'Transport', tags: ['petrol'],
  });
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
  assert.match(importView, /const checker = scheduleChecker\(ds\)/);
  assert.match(importView, /applyStagingDefaults\(checker, preparedRow, account\)/);
  assert.match(importView, /add: flags\[index\] === null && !candidate\.outOfWindow && !flagged\.benefit && !flagged\.scheduledBill/);
  assert.match(importView, /PIP\/UC scheduled/);
  assert.match(importView, /Scheduled bill/);
});

test('the import review applies the Petrol defaults whenever the account is chosen', () => {
  const importView = readFileSync(new URL('../app/src/views/tools/import.tsx', import.meta.url), 'utf8');
  assert.match(importView, /applyStagingDefaults\(checker, preparedRow, account\)/);
  assert.match(importView, /applyStagingDefaults\(checker, \{ \.\.\.entry, targetAccount: next, accountSource: 'manual' \}, account\)/);
  assert.match(importView, /applyStagingDefaults\(checker, \{ \.\.\.row, targetAccount: next \}, next\)/);
  assert.match(importView, /changeRowAccount\(r, event\.target\.value\)/);
  assert.match(importView, /onFeedAccountChange=\{changeFeedAccount\}/);
});

test('moving a scheduled bill row to another account clears its schedule flag', () => {
  const ds = budget({}, [bill('PureGym', 950, 27)]);
  const checker = scheduleChecker(ds);
  const row = staged('starling_gym', {
    description: 'PureGym', date: '2026-12-18', amountPence: 950, targetAccount: 'Starling',
    scheduledBill: true, add: false,
  });
  const moved = withScheduleFlags(checker, { ...row, targetAccount: 'Petrol' }, 'Starling');
  assert.equal(moved.scheduledBill, false);
  assert.equal(moved.benefit, false);
  assert.equal(withScheduleFlags(checker, row, 'Starling').scheduledBill, true);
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
