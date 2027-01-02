import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEngine, type Bill, type Dataset, type Tx } from '../core/engine.ts';
import { buildMonthEndGuide } from '../core/monthEndGuide.ts';

const TX: Tx = {
  row: 1,
  date: '2026-01-05',
  account: 'Current',
  type: 'Income',
  amountPence: 100000,
  comments: '',
  status: '',
  budgetTreatment: '',
};

function base(): Dataset {
  return {
    settings: {
      targetYear: 2026,
      startMonth: 1,
      monthsInYear: 12,
      currency: '£',
      asOfDate: '2026-11-30',
      lockCutoff: '2026-11-01',
      anchorDate: '2026-11-09',
      primaryAccount: 'Current',
    },
    accounts: [{ name: 'Current', targetPence: 0, openingPence: 0, sortOrder: 1, active: true }],
    people: [],
    cards: [],
    bills: [],
    billChanges: [],
    transactions: [TX],
    incomeSchedules: { pip: [], uc: [] },
    providers: {},
    monthLocks: {},
  };
}

function bill(overrides: Partial<Bill> = {}): Bill {
  return {
    name: 'Rent',
    amountPence: 50000,
    dueDay: 1,
    linkedSheet: '',
    frequency: 'Monthly',
    latestBalancePence: 0,
    latestPaymentPence: 50000,
    sortOrder: 1,
    active: true,
    effectiveFrom: '2026-01-01',
    paymentMethod: 'Direct debit',
    baseAmountPence: 50000,
    baseDueDay: 1,
    ...overrides,
  };
}

test('the guided month-end check passes on a clean month', () => {
  const ds = base();
  const guide = buildMonthEndGuide(ds, buildEngine(ds), 2026, 11, { sheets: [] });
  assert.equal(guide.status, 'ok');
  assert.equal(guide.passed, 3);
  assert.equal(guide.total, 3);
  assert.deepEqual(guide.steps.map((step) => step.id), ['unmatched-bills', 'import-gaps', 'balance-drift']);
});

test('the guide shows an unmatched bill and links to bills', () => {
  const ds = base();
  ds.bills = [bill()];
  const guide = buildMonthEndGuide(ds, buildEngine(ds), 2026, 11, { sheets: [] });
  const step = guide.steps.find((entry) => entry.id === 'unmatched-bills');
  assert.equal(guide.status, 'review');
  assert.equal(step?.status, 'review');
  assert.match(step?.items.join(' ') ?? '', /Rent: due 2026-11-01/);
  assert.deepEqual(step?.action, { label: 'Open Bills', view: 'bills' });
});

test('the guide shows import gaps and links to Import', () => {
  const ds = base();
  ds.transactions.push({ ...TX, row: 2, date: '2026-03-05', type: 'Expense', amountPence: 1200 });
  const guide = buildMonthEndGuide(ds, buildEngine(ds), 2026, 11, { sheets: [] });
  const step = guide.steps.find((entry) => entry.id === 'import-gaps');
  assert.equal(step?.status, 'review');
  assert.match(step?.items.join(' ') ?? '', /no transactions in 2026-02/);
  assert.deepEqual(step?.action, { label: 'Open Import', view: 'import' });
});

test('the guide shows balance drift from a locked month and links to Data health', () => {
  const ds = base();
  ds.monthLocks = {
    '2026-01': {
      lockedAt: '2026-02-01T10:00:00.000Z',
      incomePence: 100000,
      expensesPence: 0,
      netPence: 100000,
      owedPence: 0,
      accounts: [{ name: 'Current', balancePence: 99999 }],
      cards: [],
      people: [],
      bills: [],
    },
  };
  const guide = buildMonthEndGuide(ds, buildEngine(ds), 2026, 11, { sheets: [] });
  const step = guide.steps.find((entry) => entry.id === 'balance-drift');
  assert.equal(step?.status, 'review');
  assert.match(step?.items.join(' ') ?? '', /snapshot £999\.99/);
  assert.deepEqual(step?.action, { label: 'Open Data health', view: 'health' });
});
