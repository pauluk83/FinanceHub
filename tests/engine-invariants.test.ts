/**
 * Phase 2: totals invariants.
 *
 * Adding or removing a bill, account, person or card must move totals by a
 * predictable amount and nothing else. These are the property checks the plan
 * lists as missing, including the bill-table capacity case.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildEngine, type Bill, type BillChange, type Dataset } from '../core/engine.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const ds: Dataset = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'workbook.json'), 'utf8'));
const base = buildEngine(ds);
const ALL = '9999-12-31';

const clone = () => structuredClone(ds);
const bill = (name: string, amountPence: number, dueDay = 15): Bill => ({
  name,
  amountPence,
  dueDay,
  linkedSheet: '',
  frequency: 'Monthly',
  latestBalancePence: 0,
  latestPaymentPence: 0,
  sortOrder: 99,
  active: true,
  effectiveFrom: '',
  paymentMethod: 'Direct Debit',
  baseAmountPence: amountPence,
  baseDueDay: dueDay,
});

test('adding a bill changes only the bill component of expenses', () => {
  const next = clone();
  next.bills.push(bill('ZZZ Test Bill', 1_234));
  const engine = buildEngine(next);

  assert.equal(engine.monthlyIncome(2026, 12).total, base.monthlyIncome(2026, 12).total, 'income is untouched');
  assert.equal(engine.scheduledBillsTotal(2026, 12), base.scheduledBillsTotal(2026, 12) + 1_234);
  assert.equal(engine.monthlyExpenses(2026, 12).total, base.monthlyExpenses(2026, 12).total + 1_234);
  assert.equal(engine.monthlySummary(2026, 12).owedPence, base.monthlySummary(2026, 12).owedPence);
});

test('the bill table has no fixed capacity limit', () => {
  const next = clone();
  const added = [100, 101, 102, 103, 104];
  added.forEach((amount, index) => next.bills.push(bill(`ZZZ Extra ${index}`, amount, 10 + index)));
  const engine = buildEngine(next);

  const visible = engine.scheduledBills(2026, 12);
  assert.equal(
    visible.filter((row) => row.name.startsWith('ZZZ Extra')).length,
    added.length,
    'every added bill is scheduled',
  );
  assert.equal(
    engine.scheduledBillsTotal(2026, 12),
    base.scheduledBillsTotal(2026, 12) + added.reduce((sum, amount) => sum + amount, 0),
    'the total is the sum of every visible bill, not a fixed 13-row block',
  );
});

test('an account, person or card with no transactions changes no total', () => {
  const next = clone();
  next.accounts.push({ name: 'ZZZ Account', targetPence: 0, openingPence: 0, sortOrder: 99, active: true });
  next.people.push({ shortName: 'ZZZ Person', fullName: 'ZZZ Person', openingPence: 0, sortOrder: 99, active: true });
  next.cards.push({ name: 'ZZZ Card', limitPence: 0, openingPence: 0, sortOrder: 99, active: true });
  const engine = buildEngine(next);

  for (const month of [11, 12]) {
    const before = base.monthlySummary(2026, month);
    const after = engine.monthlySummary(2026, month);
    assert.equal(after.incomePence, before.incomePence, `income ${month}`);
    assert.equal(after.expensesPence, before.expensesPence, `expenses ${month}`);
    assert.equal(after.netPence, before.netPence, `net ${month}`);
    assert.equal(after.owedPence, before.owedPence, `owed ${month}`);
  }
  assert.equal(engine.dashboard(2026, 11).totalAccountBalancePence, base.dashboard(2026, 11).totalAccountBalancePence);
  assert.equal(engine.dashboard(2026, 11).cardBalancePence, base.dashboard(2026, 11).cardBalancePence);
});

test('removing one person moves owed by exactly that person', () => {
  const steve = ds.people.find((person) => person.shortName === 'Steve');
  assert.ok(steve, 'Steve is in the dataset');
  const next = clone();
  next.transactions = next.transactions.filter((tx) => tx.account !== steve.shortName);
  const engine = buildEngine(next);

  const steveBalance = base.owedByPerson(ALL).find((person) => person.shortName === 'Steve')!.balancePence;
  assert.equal(
    base.owedAt(ALL) - engine.owedAt(ALL),
    steveBalance - steve.openingPence,
    'owed falls by Steve\'s movements only; his opening balance survives',
  );
  assert.equal(
    engine.owedByPerson(ALL).find((person) => person.shortName === 'Steve')!.balancePence,
    steve.openingPence,
    'a person with no transactions is back to their opening balance',
  );
  for (const other of ds.people.filter((person) => person.shortName !== 'Steve')) {
    assert.equal(
      engine.owedByPerson(ALL).find((person) => person.shortName === other.shortName)!.balancePence,
      base.owedByPerson(ALL).find((person) => person.shortName === other.shortName)!.balancePence,
      `${other.shortName} is unaffected`,
    );
  }
});

/* ---------------------------------------------- bill changes, retired bills */

function smallDataset(overrides: Partial<Dataset> = {}): Dataset {
  return {
    settings: {
      targetYear: 2026, startMonth: 1, monthsInYear: 12, currency: '£',
      asOfDate: '2026-11-10', lockCutoff: '2026-11-01', anchorDate: '2026-11-01',
      primaryAccount: 'Current',
    },
    accounts: [{ name: 'Current', targetPence: 0, openingPence: 100_000, sortOrder: 1, active: true }],
    people: [], cards: [], bills: [], billChanges: [],
    incomeSchedules: { pip: [], uc: [] }, transactions: [], providers: {},
    ...overrides,
  };
}

const change = (overrides: Partial<BillChange>): BillChange => ({
  bill: 'Test bill', appliesFrom: '2026-01-01', appliesTo: '', amountOverridePence: null,
  dueDateOverride: '', changeType: 'Amount', note: '', ...overrides,
});

const testBill = (overrides: Partial<Bill> = {}): Bill => ({
  name: 'Test bill', amountPence: 5_000, dueDay: 10, linkedSheet: '', frequency: 'Monthly',
  latestBalancePence: 0, latestPaymentPence: 0, sortOrder: 1, active: true, effectiveFrom: '',
  paymentMethod: 'Direct Debit', baseAmountPence: 5_000, baseDueDay: 10, ...overrides,
});

test('a backdated bill change loses to a later one, whatever the row order', () => {
  const june = change({ appliesFrom: '2026-06-01', amountOverridePence: 6_000 });
  const january = change({ appliesFrom: '2026-01-01', amountOverridePence: 7_000 });

  for (const order of [[june, january], [january, june]]) {
    const engine = buildEngine(smallDataset({ bills: [testBill()], billChanges: order }));
    assert.equal(engine.scheduledBills(2026, 11)[0].amountPence, 6_000, 'the June price applies in November');
    assert.equal(engine.scheduledBills(2026, 3)[0].amountPence, 7_000, 'the January price applies in March');
  }
});

test('a bill retired without an effective date keeps the months already recorded', () => {
  const engine = buildEngine(smallDataset({ bills: [testBill({ active: false, effectiveFrom: '' })] }));

  assert.equal(engine.scheduledBillsTotal(2026, 10), 5_000, 'October was recorded while the bill ran');
  assert.equal(engine.scheduledBillsTotal(2026, 11), 0, 'November is the month it was retired in');
  assert.equal(engine.scheduledBillsTotal(2026, 12), 0);
});

test('a year rollover keeps the imported frozen months frozen', () => {
  const ds = smallDataset({
    reference: {
      currentYear: { year: 2026 },
      months: [{ month: 2, label: 'Feb', balanced: '✓ Balanced', incomePence: 100_000, expensesPence: 50_000, netPence: 50_000, owedPence: 0 }],
    },
  });
  ds.settings.targetYear = 2027;
  const engine = buildEngine(ds);

  const february = engine.monthlySummary(2026, 2);
  assert.equal(february.locked, true, 'the 2026 snapshot still applies after the target year moves');
  assert.equal(february.incomePence, 100_000);
  assert.equal(engine.monthlySummary(2027, 2).locked, false, 'a later year is not given the snapshot');
});
