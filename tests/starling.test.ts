import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isStarlingUuid,
  normaliseStarlingAccounts,
  starlingDateRangeProblem,
  starlingFetchWindow,
  starlingLatestWindow,
  starlingBalance,
  starlingImportRows,
} from '../core/starling.ts';

const ACCOUNT_UID = '11111111-1111-4111-8111-111111111111';
const CATEGORY_UID = '22222222-2222-4222-8222-222222222222';

test('Starling accounts are reduced to safe, usable fields', () => {
  const accounts = normaliseStarlingAccounts([
    {
      accountUid: ACCOUNT_UID,
      defaultCategory: CATEGORY_UID,
      name: 'Personal',
      accountType: 'PRIMARY',
      currency: 'gbp',
      createdAt: '2026-01-01T00:00:00Z',
      token: 'must-not-survive',
    },
    { accountUid: 'not-a-uuid', defaultCategory: CATEGORY_UID, name: 'Bad' },
  ]);

  assert.deepEqual(accounts, [{
    accountUid: ACCOUNT_UID,
    defaultCategoryUid: CATEGORY_UID,
    name: 'Personal',
    accountType: 'PRIMARY',
    currency: 'GBP',
    createdAt: '2026-01-01T00:00:00Z',
  }]);
  assert.equal(JSON.stringify(accounts).includes('must-not-survive'), false);
  assert.equal(isStarlingUuid(ACCOUNT_UID), true);
  assert.equal(isStarlingUuid('not-a-uuid'), false);
});

test('feed items become signed review rows, with pending items flagged', () => {
  const rows = starlingImportRows([
    {
      feedItemUid: 'feed-expense',
      status: 'SETTLED',
      direction: 'OUT',
      amount: { currency: 'GBP', minorUnits: 1250 },
      transactionTime: '2026-11-05T12:00:00Z',
      counterPartyName: 'Tesco',
      reference: 'Weekly shop',
    },
    {
      feedItemUid: 'feed-income',
      status: 'SETTLED',
      direction: 'IN',
      amount: { currency: 'GBP', minorUnits: 18000 },
      transactionTime: '2026-11-01T08:00:00Z',
      counterPartyName: 'Employer',
    },
    {
      feedItemUid: 'feed-pending',
      status: 'PENDING',
      direction: 'OUT',
      amount: { currency: 'GBP', minorUnits: 999 },
      transactionTime: '2026-11-06T12:00:00Z',
    },
    {
      feedItemUid: 'feed-zero',
      status: 'SETTLED',
      direction: 'OUT',
      amount: { currency: 'GBP', minorUnits: 0 },
      transactionTime: '2026-11-06T12:00:00Z',
    },
  ]);

  assert.deepEqual(rows.map((row) => [row.date, row.type, row.amountPence, row.description, row.status, row.pending]), [
    ['2026-11-01', 'Income', 18000, 'Employer', 'SETTLED', false],
    ['2026-11-05', 'Expense', 1250, 'Tesco — Weekly shop', 'SETTLED', false],
    ['2026-11-06', 'Expense', 999, 'Starling transaction', 'PENDING', true],
  ]);
  assert.equal(rows.every((row) => row.status !== 'REVERSED'), true);
});

test('Starling transaction timestamps use the UK calendar date', () => {
  const rows = starlingImportRows([
    {
      feedItemUid: 'late-summer',
      status: 'SETTLED',
      direction: 'OUT',
      amount: { minorUnits: 100 },
      transactionTime: '2026-07-01T23:30:00Z',
    },
  ]);

  assert.equal(rows[0]?.date, '2026-07-02');
});

test('a missing direction falls back to the amount sign', () => {
  const rows = starlingImportRows([
    {
      feedItemUid: 'positive',
      status: 'SETTLED',
      amount: { minorUnit: 500 },
      transactionTime: '2026-11-01T00:00:00Z',
    },
    {
      feedItemUid: 'negative',
      status: 'SETTLED',
      amount: { minorUnits: -700 },
      transactionTime: '2026-11-02T00:00:00Z',
    },
  ]);

  assert.deepEqual(rows.map((row) => [row.id, row.type, row.amountPence]), [
    ['positive', 'Income', 500],
    ['negative', 'Expense', 700],
  ]);
});

test('the Starling fetch window runs through today, and through a later As-of date', () => {
  // The As-of date lags today: recent settled rows still have to be fetched.
  assert.deepEqual(starlingFetchWindow('2026-11-01', '2026-11-13', '2026-11-17'), {
    min: '2026-11-01',
    max: '2026-11-17',
    problem: null,
  });
  // A later As-of date (month-end reconciliation) stays the upper bound.
  assert.deepEqual(starlingFetchWindow('2026-11-01', '2026-11-30', '2026-11-17'), {
    min: '2026-11-01',
    max: '2026-11-30',
    problem: null,
  });
  // Extending a stale open period past a year falls back to the As-of window.
  const stale = starlingFetchWindow('2024-01-01', '2024-12-31', '2026-11-17');
  assert.deepEqual(stale, { min: '2024-01-01', max: '2024-12-31', problem: null });
  // ...and still reports Starling's one-year limit when the As-of window breaks it.
  const tooLong = starlingFetchWindow('2023-01-01', '2024-06-01', '2026-11-17');
  assert.equal(tooLong.max, '2024-06-01');
  assert.match(tooLong.problem ?? '', /one year/i);
});

test('Starling date ranges reject invalid and longer-than-one-year windows', () => {
  assert.equal(starlingDateRangeProblem('2026-01-01', '2026-12-31'), null);
  assert.match(starlingDateRangeProblem('2026-12-31', '2026-01-01') ?? '', /before/i);
  assert.match(starlingDateRangeProblem('2025-01-01', '2026-11-01') ?? '', /one year/i);
  assert.match(starlingDateRangeProblem('', '2026-11-01') ?? '', /valid/i);
});

test('a reversed item is left out, and a pending one keeps its date', () => {
  const rows = starlingImportRows([
    { feedItemUid: 'reversed', status: 'REVERSED', direction: 'OUT', amount: { minorUnits: 500 }, transactionTime: '2026-11-04T10:00:00Z' },
    { feedItemUid: 'pending', status: 'PENDING', direction: 'OUT', amount: { minorUnits: 700 }, transactionTime: '2026-11-05T23:30:00Z', counterPartyName: 'Amazon' },
  ]);
  assert.deepEqual(rows.map((row) => [row.id, row.status, row.pending]), [['pending', 'PENDING', true]]);
  assert.equal(rows[0]?.date, '2026-11-05');
});

test('Starling balance figures are read as pence, never invented', () => {
  assert.deepEqual(
    starlingBalance({
      clearedBalance: { currency: 'GBP', minorUnits: 123_456 },
      effectiveBalance: { currency: 'GBP', minorUnits: 120_000 },
      pendingTransactions: { currency: 'GBP', minorUnits: -3_456 },
      availableToSpend: { currency: 'GBP', minorUnits: 120_000 },
    }),
    { currency: 'GBP', clearedPence: 123_456, effectivePence: 120_000, pendingPence: -3_456, availablePence: 120_000 },
  );
  assert.deepEqual(
    starlingBalance({ effectiveBalance: { currency: 'gbp', minorUnits: 500 } }),
    { currency: 'GBP', clearedPence: null, effectivePence: 500, pendingPence: null, availablePence: null },
  );
  assert.deepEqual(starlingBalance(null), { currency: '', clearedPence: null, effectivePence: null, pendingPence: null, availablePence: null });
});

test('the automatic check looks at the latest month, not the whole open period', () => {
  assert.deepEqual(starlingLatestWindow('2026-11-01', '2026-11-13', '2026-12-05'), {
    min: '2026-11-06',
    max: '2026-12-05',
    problem: null,
  });
  // A lock cutoff inside that month wins: rows before it are never requested.
  assert.deepEqual(starlingLatestWindow('2026-12-01', '2026-11-13', '2026-12-05'), {
    min: '2026-12-01',
    max: '2026-12-05',
    problem: null,
  });
  // A later As-of date (month-end reconciliation) is still the upper bound.
  assert.deepEqual(starlingLatestWindow('2026-11-01', '2026-12-31', '2026-12-05'), {
    min: '2026-12-02',
    max: '2026-12-31',
    problem: null,
  });
  // A stale open period does not drag the automatic check back a year.
  assert.deepEqual(starlingLatestWindow('2024-01-01', '2024-12-31', '2026-12-05'), {
    min: '2026-11-06',
    max: '2026-12-05',
    problem: null,
  });
});

test('the automatic check always fits Starling\'s one-year limit', () => {
  const window = starlingLatestWindow('2026-01-01', '2026-12-05', '2026-12-05', 400);
  assert.equal(window.min, '2026-01-01');
  assert.equal(window.max, '2026-12-05');
  assert.equal(window.problem, null);
  assert.match(starlingLatestWindow('2025-01-01', '2026-12-31', '2026-12-05', 900).problem ?? '', /one year/i);
});
