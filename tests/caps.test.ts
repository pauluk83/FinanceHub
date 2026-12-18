import assert from 'node:assert/strict';
import test from 'node:test';
import { CAP_PRESETS, capProgress, capSpend, savedCaps } from '../core/caps.ts';
import { buildBudgetNotifications } from '../core/notifications.ts';
import { spendReport } from '../core/reports.ts';
import { buildEngine, type Dataset } from '../core/engine.ts';

function dataset(): Dataset {
  return {
    settings: {
      targetYear: 2026,
      startMonth: 1,
      currency: '£',
      monthsInYear: 12,
      asOfDate: '2026-11-20',
      lockCutoff: '2026-11-01',
      anchorDate: '2026-11-01',
      primaryAccount: 'Starling',
    },
    accounts: [{ name: 'Starling', targetPence: 10_000, openingPence: 50_000, sortOrder: 1, active: true }],
    people: [{ shortName: 'Dan', fullName: 'Dan', openingPence: 0, sortOrder: 1, active: true }],
    cards: [],
    bills: [],
    billChanges: [],
    incomeSchedules: { pip: [], uc: [] },
    transactions: [
      { row: 1, date: '2026-11-02', account: 'Starling', type: 'Expense', amountPence: 2_000, comments: 'AMAZON.CO.UK', status: '', budgetTreatment: '' },
      { row: 2, date: '2026-11-03', account: 'Starling', type: 'Expense', amountPence: 3_000, comments: 'TESCO STORES 323', status: '', budgetTreatment: '' },
      { row: 3, date: '2026-11-04', account: 'Dan', type: 'Expense', amountPence: 2_000, comments: '', status: '', budgetTreatment: '' },
      { row: 4, date: '2026-11-05', account: 'Petrol', type: 'Expense', amountPence: 1_500, comments: '', status: '', budgetTreatment: '' },
      { row: 5, date: '2026-11-06', account: 'Starling', type: 'Expense', amountPence: 500, comments: 'NATIONAL LOTTERY', status: '', budgetTreatment: '' },
      { row: 6, date: '2026-11-07', account: 'Starling', type: 'Expense', amountPence: 9_000, comments: 'Transfer out', status: '', budgetTreatment: 'Transfer' },
      { row: 7, date: '2026-11-08', account: 'Starling', type: 'Expense', amountPence: 1_000, comments: 'Bill generated', status: '', budgetTreatment: '', autoBill: true },
      { row: 8, date: '2026-11-09', account: 'Starling', type: 'Income', amountPence: 1_000, comments: 'Amazon refund', status: '', budgetTreatment: '' },
      { row: 9, date: '2026-11-10', account: 'Starling', type: 'Expense', amountPence: 4_000, comments: 'Coffee and lunch', status: '', budgetTreatment: '' },
    ],
    providers: {},
    monthLocks: {},
  };
}

test('each cap counts its own rows and leaves transfers, bills and income out', () => {
  const spend = capSpend(dataset(), 2026, 11);
  assert.equal(spend.amazon.spentPence, 2_000);
  assert.equal(spend.amazon.count, 1);
  assert.equal(spend.food.spentPence, 7_000, 'Tesco plus the café line');
  assert.equal(spend.loans.spentPence, 2_000, 'money paid to a person');
  assert.equal(spend.petrol.spentPence, 1_500, 'the Petrol account');
  assert.equal(spend.lottery.spentPence, 500);
});

test('a cap is stored as a monthly amount and the year view scales it', () => {
  const ds = dataset();
  ds.spendingCaps = [{ id: 'amazon', label: 'Amazon', amountPence: 2_500 }];
  const month = capProgress(ds, 2026, 11).find((entry) => entry.id === 'amazon');
  assert.equal(month?.amountPence, 2_500);
  assert.equal(month?.spentPence, 2_000);
  assert.equal(month?.remainingPence, 500);
  assert.equal(month?.ratio, 0.8);

  const year = capProgress(ds, 2026, null).find((entry) => entry.id === 'amazon');
  assert.equal(year?.amountPence, 30_000);
  assert.equal(year?.spentPence, 2_000);
});

test('a saved cap with a readable amount wins over the preset and an unknown id is ignored', () => {
  const ds = dataset();
  ds.spendingCaps = [
    { id: 'food', label: 'Food', amountPence: 18_000 },
    { id: 'unknown', label: 'Unknown', amountPence: 1_000 },
    { id: 'food', label: 'Food again', amountPence: 9_000 },
  ];
  const caps = savedCaps(ds);
  assert.deepEqual(caps, [{ id: 'food', label: 'Food', amountPence: 18_000 }]);
  assert.equal(CAP_PRESETS.some((preset) => preset.id === 'unknown'), false);
});

test('a cap warns at 80% and again when it is passed', () => {
  const ds = dataset();
  ds.spendingCaps = [
    { id: 'amazon', label: 'Amazon', amountPence: 2_500 },
    { id: 'lottery', label: 'Lottery', amountPence: 400 },
  ];
  const engine = buildEngine(ds);
  const notices = buildBudgetNotifications(ds, engine, { today: '2026-11-20', horizonDays: 7 });
  const cap = (label: string) => notices.find((notice) => notice.kind === 'target' && notice.title.startsWith(label));

  assert.equal(cap('Amazon')?.severity, 'warning');
  assert.match(cap('Amazon')?.title ?? '', /80% of its monthly cap/);
  assert.equal(cap('Lottery')?.severity, 'critical');
  assert.match(cap('Lottery')?.title ?? '', /over its monthly cap/);
});

test('a cap does not change what the spending report counts', () => {
  const ds = dataset();
  ds.spendingCaps = [{ id: 'amazon', label: 'Amazon', amountPence: 2_500 }];
  const before = spendReport(dataset(), 2026, 11).totalPence;
  const after = spendReport(ds, 2026, 11).totalPence;
  assert.equal(after, before);
  assert.equal(after, 13_000);
});
