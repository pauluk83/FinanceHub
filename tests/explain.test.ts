import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEngine, type Dataset, type Tx } from '../core/engine.ts';
import { explainMonth, MAX_EXPLAIN_ROWS } from '../core/explain.ts';

let nextRow = 1;
const tx = (overrides: Partial<Tx> = {}): Tx => ({
  row: nextRow++,
  date: '2026-11-10',
  account: 'Starling',
  type: 'Expense',
  amountPence: 1_000,
  comments: 'Tesco',
  status: '',
  budgetTreatment: '',
  ...overrides,
});

const dataset = (transactions: Tx[], extra: Record<string, unknown> = {}): Dataset => ({
  settings: {
    targetYear: 2026, startMonth: 1, currency: '£', monthsInYear: 12,
    asOfDate: '2026-11-30', lockCutoff: '2026-12-01', anchorDate: '2026-11-30',
    primaryAccount: 'Starling',
  },
  accounts: [
    { name: 'Starling', openingPence: 0, active: true },
    { name: 'Backup', openingPence: 0, active: true },
  ],
  people: [{ shortName: 'Dan', openingPence: 0, active: true }],
  cards: [{ name: 'Visa', limitPence: 200_000, openingPence: 0 }],
  bills: [],
  billChanges: [],
  incomeSchedules: [],
  transactions,
  providers: {},
  holidays: [],
  guides: [],
  changelog: [],
  audit: [],
  importRules: [],
  savings: [],
  debts: [],
  ...extra,
}) as unknown as Dataset;

/** A month with income, a person, a card, a cash row and a petrol row. */
function monthRows(): Tx[] {
  nextRow = 1;
  return [
    tx({ date: '2026-11-01', type: 'Income', amountPence: 200_000, comments: 'Wages' }),
    tx({ date: '2026-11-06', type: 'Income', account: 'Dan', amountPence: 5_000, comments: 'Dan repayment' }),
    tx({ date: '2026-11-08', amountPence: 1_200, comments: 'TESCO STORES 3245' }),
    tx({ date: '2026-11-09', account: 'Dan', amountPence: 500, comments: 'Loan to Dan' }),
    tx({ date: '2026-11-10', account: 'Petrol', amountPence: 3_000, comments: 'Shell' }),
    tx({ date: '2026-11-11', account: 'Visa', amountPence: 2_000, comments: 'Amazon' }),
    tx({ date: '2026-11-12', account: 'Visa', type: 'Income', amountPence: 300, comments: 'Amazon refund', budgetTreatment: 'Refund' }),
    // The other side of a movement between the owner's own accounts.
    tx({ date: '2026-11-13', amountPence: 2_500, comments: 'To backup space' }),
    tx({ date: '2026-11-13', account: 'Backup', type: 'Income', amountPence: 2_500, comments: 'From Starling' }),
  ];
}

test('every figure matches the dashboard for the same month', () => {
  const ds = dataset(monthRows());
  const engine = buildEngine(ds);
  const summary = engine.monthlySummary(2026, 11);

  assert.equal(explainMonth(ds, engine, 2026, 11, 'income').totalPence, summary.incomePence);
  assert.equal(explainMonth(ds, engine, 2026, 11, 'expenses').totalPence, summary.expensesPence);
  assert.equal(explainMonth(ds, engine, 2026, 11, 'net').totalPence, summary.netPence);
  assert.equal(engine.dashboard(2026, 11).current.incomePence, summary.incomePence);
});

test('the rows add up to an open month, and a movement between own accounts is left out', () => {
  const ds = dataset(monthRows());
  const engine = buildEngine(ds);

  const income = explainMonth(ds, engine, 2026, 11, 'income');
  assert.equal(income.source, 'ledger');
  assert.deepEqual(income.rows.map((row) => row.description), ['Wages', 'Dan repayment']);
  assert.equal(income.rows.reduce((sum, row) => sum + row.amountPence, 0), income.totalPence);

  const expenses = explainMonth(ds, engine, 2026, 11, 'expenses');
  // Cash, person, petrol, card spend, and the refund as a negative line.
  assert.deepEqual(expenses.rows.map((row) => row.amountPence), [1_200, 500, 3_000, 2_000, -300]);
  assert.equal(expenses.rows.some((row) => row.description === 'To backup space'), false,
    'the primary side of an own-account movement is not spending');
  assert.equal(expenses.rows.reduce((sum, row) => sum + row.amountPence, 0), expenses.totalPence);
  assert.equal(expenses.note, '', 'an open month needs no explanation of a difference');
});

test('a locked month explains from its lock, not from the ledger', () => {
  const ds = dataset(monthRows(), {
    monthLocks: {
      '2026-11': { incomePence: 205_000, expensesPence: 6_000, netPence: 199_000, owedPence: 0 },
    },
  });
  const engine = buildEngine(ds);
  const explained = explainMonth(ds, engine, 2026, 11, 'net');

  assert.equal(explained.source, 'lock');
  assert.equal(explained.totalPence, 199_000);
  assert.match(explained.note, /locked/i);
  assert.ok(explained.rows.length > 0, 'the ledger rows are still listed as evidence');
});

test('rows are sorted by date and then by description', () => {
  nextRow = 1;
  const ds = dataset([
    tx({ date: '2026-11-20', amountPence: 400, comments: 'Zebra' }),
    tx({ date: '2026-11-02', amountPence: 100, comments: 'Beta' }),
    tx({ date: '2026-11-02', amountPence: 200, comments: 'Alpha' }),
  ]);
  const engine = buildEngine(ds);
  const rows = explainMonth(ds, engine, 2026, 11, 'expenses').rows;
  assert.deepEqual(rows.map((row) => `${row.date} ${row.description}`), [
    '2026-11-02 Alpha', '2026-11-02 Beta', '2026-11-20 Zebra',
  ]);
});

test('a long month is capped and says so', () => {
  nextRow = 1;
  const many = Array.from({ length: MAX_EXPLAIN_ROWS + 30 }, (_, index) =>
    tx({ date: '2026-11-15', amountPence: 100, comments: `Row ${String(index).padStart(3, '0')}` }));
  const ds = dataset(many);
  const engine = buildEngine(ds);
  const explained = explainMonth(ds, engine, 2026, 11, 'expenses');
  assert.equal(explained.rows.length, MAX_EXPLAIN_ROWS);
  assert.match(explained.note, new RegExp(`first ${MAX_EXPLAIN_ROWS} of ${MAX_EXPLAIN_ROWS + 30}`));
});

test('a rule that names the merchant is shown on its row', () => {
  const ds = dataset(monthRows(), {
    importRules: [{
      id: 'rule_tesco', label: 'Tesco shops', field: 'description', operator: 'contains',
      pattern: 'TESCO', priority: 10, category: 'Food', tags: [], enabled: true,
    }],
  });
  const engine = buildEngine(ds);
  const rows = explainMonth(ds, engine, 2026, 11, 'expenses').rows;
  const tesco = rows.find((row) => row.description.startsWith('TESCO'));
  assert.equal(tesco?.ruleLabel, 'Tesco shops');
  assert.equal(rows.find((row) => row.description === 'Shell')?.ruleLabel, '');
});
