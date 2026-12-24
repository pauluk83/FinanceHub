/**
 * Phase 2 acceptance gate: every month of 2026 must match the workbook's own
 * cached results to the penny, less the internal transfers the workbook counted
 * as income and spending. A failure prints the component breakdown so the
 * offending rule is identifiable, not just a delta.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildEngine, MONTHS, monthEnd, type Dataset } from '../core/engine.ts';
import { NOVEMBER_THROUGH_ASOF_PENCE, adjustedCurrentMonth, adjustedMonth, adjustedYtd } from '../core/reference.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const ds: Dataset = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'workbook.json'), 'utf8'));
const engine = buildEngine(ds);
const ref = ds.reference!;
const money = (p: number) => `${p < 0 ? '-' : ''}£${(Math.abs(p) / 100).toFixed(2)}`;

/**
 * The adjustments themselves live in core/reference.ts so the reconciliation
 * report in import/migrate.mjs applies exactly the same expectations:
 * internal transfers the engine removes, the post-workbook November rows, and
 * the November rent payment that was skipped because the account was in credit.
 */

function detail(year: number, month: number) {
  const s = engine.monthlySummary(year, month);
  const inc = s.breakdown.income as Record<string, number> | null;
  const exp = s.breakdown.expenses as Record<string, number> | null;
  return {
    label: s.label, source: s.source, locked: s.locked,
    income: money(s.incomePence), expenses: money(s.expensesPence),
    net: money(s.netPence), owed: money(s.owedPence),
    incomeParts: inc ? Object.fromEntries(Object.entries(inc).map(([k, v]) => [k, money(v as number)])) : 'locked snapshot',
    expenseParts: exp ? Object.fromEntries(Object.entries(exp).map(([k, v]) => [k, money(v as number)])) : 'locked snapshot',
    bills: s.breakdown.bills.map((b) => `${b.name}:${money(b.amountPence)}`),
  };
}

test('2026 monthly income, expenses, net and owed match Dashboard rows 24-35', () => {
  for (const month of ref.months) {
    const actual = engine.monthlySummary(2026, month.month);
    const expected = adjustedMonth(month);
    const message = `${month.label}\n${JSON.stringify(detail(2026, month.month), null, 2)}`;
    assert.equal(actual.incomePence, expected.incomePence, `${month.label} income: ${message}`);
    assert.equal(actual.expensesPence, expected.expensesPence, `${month.label} expenses: ${message}`);
    assert.equal(actual.netPence, expected.netPence, `${month.label} net: ${message}`);
    assert.equal(actual.owedPence, expected.owedPence, `${month.label} owed: ${message}`);
  }
});

test('Dashboard YTD totals match for the as-of month', () => {
  const asOfMonth = Number(ref.asOfDate.slice(5, 7));
  const ytd = engine.yearToDate(2026, asOfMonth);
  const expected = adjustedYtd(ref.ytd);
  assert.equal(ytd.incomePence, expected.incomePence, `YTD income\n${money(ytd.incomePence)} vs ${money(expected.incomePence)}`);
  assert.equal(ytd.expensesPence, expected.expensesPence, 'YTD expenses');
  assert.equal(ytd.netPence, expected.netPence, 'YTD net');
  assert.equal(engine.owedAt(monthEnd(2026, asOfMonth)), expected.totalOwedPence, 'total owed');
});

test('current-month view matches Monthly_Overview less the post-workbook entry', () => {
  const view = adjustedCurrentMonth(ref.currentMonthView);
  const s = engine.monthlySummary(2026, 11);
  assert.equal(s.incomePence, view.incomePence, 'U9 income');
  assert.equal(s.expensesPence, view.expensesPence, 'U10 expenses include the post-workbook rows and exclude the £500 rent skipped in credit');
  assert.equal(s.netPence, view.netPence, 'U15 net');
  assert.equal(s.owedPence, view.owedPence, 'U13 owed');
  assert.ok(Math.abs(s.percentIncomeSpent - view.expensesPence / view.incomePence) < 1e-9, 'U12 % spent');
});

test('scheduled bills reproduce the December bill-only total', () => {
  const dec = engine.monthlySummary(2026, 12);
  assert.equal(dec.expensesPence, 88315, `December is bill-only in the workbook, got ${money(dec.expensesPence)}`);
  assert.equal(engine.scheduledBillsTotal(2026, 12), 88315);
});

test('bill changes resolve one-off dates and the PureGym intro rate', () => {
  const oct = engine.scheduledBills(2026, 10);
  const pureGym = oct.find((b) => b.name === 'PureGym');
  assert.equal(pureGym?.amountPence, 950, 'PureGym £9.50 in Oct 2026 (Bill Changes row 69)');
  const nov = engine.scheduledBills(2026, 11);
  assert.equal(nov.find((b) => b.name === 'Virgin Media')?.amountPence, 3739, 'the November change carries the £37.39 actually charged');
  const dueDates = engine.scheduledBills(2026, 9).map((b) => `${b.name}@${b.dueDate}`);
  assert.ok(dueDates.includes('Ovo@2026-09-28'), `Ovo Sept override (27th fell on Sunday), got ${dueDates.join(',')}`);
});

test('lock cutoff follows month-start / day<3 rule', () => {
  assert.equal(engine.lockCutoff('2026-11-06'), '2026-11-01');
  assert.equal(engine.lockCutoff('2026-11-02'), '2026-10-01');
  assert.equal(engine.lockCutoff('2026-01-01'), '2025-12-01');
  assert.equal(ds.settings.lockCutoff, '2026-11-01');
});

test('card balances and people balances match the workbook', () => {
  const cards = engine.cardBalances('2026-11-30');
  assert.equal(cards.find((c) => c.name === 'Vanquis')?.balancePence, 0);
  // The November repayments (£42.10 and £57.94) cleared the card's own purchases,
  // which are recorded with them, so the card is clear at the close.
  assert.equal(cards.find((c) => c.name === 'Zable')?.balancePence, 0, 'Zable closes November at zero');
  assert.equal(cards.reduce((s, c) => s + c.balancePence, 0), ref.cardsCurrent.totalBalancePence);
  const owed = engine.owedByPerson('2026-11-30');
  assert.equal(owed.reduce((s, p) => s + p.balancePence, 0), 460800, '£15.00 of 7 November rows plus £90.00 of Steve loans from the statement');
  assert.equal(owed.find((p) => p.shortName === 'Steve')?.balancePence, 280500, '£90.00 of Steve loans imported from the statement');
  assert.equal(owed.find((p) => p.shortName === 'Callum')?.balancePence, 71600);
});

test('Starling balance and monthly flow reconcile after the Dan and Credit Cards corrections', () => {
  const expected = ref.accountsCurrent.find((a: any) => a.name === 'Starling');
  // Only the rows on or before the As-Of date move the 7 November balance; the
  // 8-27 November statement import lands after it.
  assert.equal(engine.starlingBalance('2026-11-07'), 62011, 'the bank settles Healthy Metal on the 8th, so the 7th is its own £620.11');
  assert.equal(engine.starlingBalance('2026-11-07'), expected.expectedPence - NOVEMBER_THROUGH_ASOF_PENCE, 'workbook N12 less the 06/11 Dan payment and the 07/11 rows');
  // November's flow also carries the statement's own movement: the 8-27 November
  // spending, fuel and people cash, the 29-30 November rows, and the 1 November
  // rows the workbook had recorded in October.
  assert.equal(engine.accountFlow('Starling', 2026, 11), -273862, 'M12 monthly flow');
  // Starling £375.29 at the 30 November close, plus Revolut's £400.00: the £400.00
  // credited on 27 November.
  assert.equal(engine.dashboard(2026, 11).totalAccountBalancePence, 77529, 'dashboard account total');
});

test('rent ledger balance as-of date matches Rent!E6', () => {
  const ledger = engine.rentLedger(ref.asOfDate);
  assert.equal(ledger.balancePence, 98329, `rent balance ${money(ledger.balancePence)}`);
});

test('statement running balance closes at the account balance', () => {
  const st = engine.statement('Steve', 2026, null);
  assert.ok(st.lines.length > 0);
  assert.equal(st.closingPence, st.openingPence + st.totalLentPence - st.totalRepaidPence);
  assert.equal(st.closingPence, engine.owedByPerson('2026-11-30').find((p) => p.shortName === 'Steve')?.balancePence);
});

test('monthly statement carries the prior balance into the month', () => {
  const st = engine.statement('Steve', 2026, 11);
  const opening = engine.owedByPerson('2026-10-31').find((p) => p.shortName === 'Steve')?.balancePence;
  const closing = engine.owedByPerson('2026-11-30').find((p) => p.shortName === 'Steve')?.balancePence;
  assert.equal(st.openingPence, opening);
  assert.equal(st.closingPence, closing);
});

test('open months are recomputed by the engine, not read from snapshots', () => {
  const nov = engine.monthlySummary(2026, 11);
  assert.equal(nov.source, 'engine');
  assert.equal(nov.locked, false);
  assert.equal(nov.incomePence, 266691, 'includes the statement credits, and the £10 Revolut receipt the bank calls income');
  assert.equal(nov.expensesPence, 377734, '£500 rent skipped in credit (Nov 2026), includes the 1-30 November statement and the Zable purchases');
  const dec = engine.monthlySummary(2026, 12);
  assert.equal(dec.source, 'engine');
  assert.equal(dec.expensesPence, 88315);
});

test('locked months are immutable imported facts', () => {
  const jan = engine.monthlySummary(2026, 1);
  assert.equal(jan.locked, true);
  assert.equal(jan.source, 'workbook-locked-snapshot');
  assert.equal(jan.incomePence, 205199);
  assert.equal(jan.expensesPence, 228508);
});

test('holidays sort upcoming first and passed to the bottom', () => {
  const rows = engine.holidays('2026-11-06');
  const firstPassed = rows.findIndex((h) => !h.upcoming);
  if (firstPassed !== -1) {
    assert.ok(rows.slice(firstPassed).every((h) => !h.upcoming), 'passed events sink to the bottom');
  }
  assert.ok(rows[0].upcoming, 'soonest upcoming is first');
});

test('a holiday in progress is ongoing, not passed, and stays at the top', () => {
  const rows = engine.holidays('2026-12-24');
  const trip = rows.find((h) => h.event === 'Hesperia Bristol Playa - Mum');
  assert.equal(trip?.ongoing, true, '22-29 Dec trip is ongoing on 24 Dec');
  assert.equal(trip?.upcoming, false);
  assert.equal(trip?.daysToGo, -2);
  assert.equal(rows[0].event, 'Hesperia Bristol Playa - Mum', 'ongoing trips sort before upcoming ones');
  const ongoing = rows.filter((h) => h.ongoing);
  assert.equal(ongoing.length, 4, 'the four December cost rows share 22-29 Dec');
  assert.ok(rows.slice(0, ongoing.length).every((h) => h.ongoing), 'every ongoing row sorts before upcoming and passed ones');
});

test('a bill due today is marked paid from midnight, but the balance stays at the As-Of date', () => {
  const primary = ds.settings.primaryAccount || 'Starling';
  const settings = { ...ds.settings, asOfDate: '2026-11-17' };
  const dueToday: Dataset = {
    ...ds,
    settings,
    bills: ds.bills.map((b) => (b.name === 'PureGym' ? { ...b, dueDay: 18, baseDueDay: 18 } : b)),
  };
  const before = buildEngine(dueToday);
  const after = buildEngine(dueToday, { today: '2026-11-18' });
  const due = after.scheduledBills(2026, 11).find((b) => b.name === 'PureGym');
  assert.equal(due?.dueDate, '2026-11-18');
  assert.equal(before.scheduledBills(2026, 11).find((b) => b.name === 'PureGym')?.paid, false, 'not paid while the As-Of date is behind');
  assert.equal(due?.paid, true, 'paid from midnight on the due date');
  assert.equal(after.throughFor(2026, 11), '2026-11-17', 'the balance cutoff stays at the recorded As-Of date');
  // The scheduled £9.50 is marked paid, but the balance must not run ahead of
  // the recorded rows and scheduled money through today.
  assert.equal(after.starlingBalance(after.throughFor(2026, 11)), before.starlingBalance(before.throughFor(2026, 11)), 'today does not move the recorded balance');
  assert.equal(after.starlingBalance('2026-11-18'), 26904, "18 November itself carries its rows: £9.50 PureGym (logged) + £3.25 Co-op");
  // The statement closes on the same As-Of balance as the Dashboard.
  assert.equal(after.statement(primary, 2026, 11).closingPence, after.starlingBalance(after.throughFor(2026, 11)), 'the statement closes on the As-Of Dashboard balance');
  assert.equal(after.throughFor(2026, 10), '2026-10-31', 'October keeps its month-end cutoff');
  assert.equal(after.starlingBalance('2026-10-31'), before.starlingBalance('2026-10-31'), 'closed months are untouched');

  const tomorrow: Dataset = {
    ...dueToday,
    bills: dueToday.bills.map((b) => (b.name === 'PureGym' ? { ...b, dueDay: 19, baseDueDay: 19 } : b)),
  };
  const waiting = buildEngine(tomorrow, { today: '2026-11-18' });
  assert.equal(waiting.scheduledBills(2026, 11).find((b) => b.name === 'PureGym')?.paid, false, "tomorrow's bill is not paid early");
  assert.equal(waiting.starlingBalance(waiting.throughFor(2026, 11)), after.starlingBalance(after.throughFor(2026, 11)), "tomorrow's bill does not move the balance early");
});

test('future months and years never show an As-Of date past the recorded data', () => {
  const primary = ds.settings.primaryAccount || 'Starling';
  const live = buildEngine(ds, { today: '2026-12-24' });
  for (const [year, month] of [[2026, 11], [2026, 12], [2027, 1], [2027, 6], [2030, 3]] as const) {
    const board = live.dashboard(year, month);
    assert.equal(board.asOf, '2026-11-30', `${year}-${month} stops at the recorded As-Of date`);
    assert.equal(
      board.accounts.find((account) => account.name === primary)?.balancePence,
      live.starlingBalance('2026-11-30'),
      `${year}-${month} Starling balance matches the As-Of balance`,
    );
    assert.equal(
      live.statement(primary, year, month).closingPence,
      live.starlingBalance('2026-11-30'),
      `${year}-${month} statement closes on the As-Of balance`,
    );
  }
  // A historical As-Of date is respected even when the ledger holds newer rows.
  const historical: Dataset = { ...ds, settings: { ...ds.settings, asOfDate: '2026-11-20' } };
  const past = buildEngine(historical);
  assert.equal(past.throughFor(2026, 11), '2026-11-20');
  assert.equal(past.dashboard(2026, 11).asOf, '2026-11-20');
  assert.equal(
    past.dashboard(2026, 11).accounts.find((account) => account.name === primary)?.balancePence,
    past.starlingBalance('2026-11-20'),
  );
  assert.notEqual(past.starlingBalance('2026-11-20'), past.starlingBalance('2026-11-30'), 'the historical cutoff is a real earlier balance');
});

test('planned bills supply linked provider payments and mark them paid on the due date', () => {
  const before = buildEngine({ ...ds, settings: { ...ds.settings, asOfDate: '2026-11-29' } });
  assert.equal(before.scheduledBills(2026, 11).find((b) => b.name === 'Virgin Media')?.paid, false);
  // The sheet reads ahead with the plan: the month is filled before it is due.
  assert.deepEqual(before.providerBillPayments('virgin')['Nov'], {
    bill: 'Virgin Media',
    amountPence: 3739,
    dueDate: '2026-11-30',
    paid: false,
    fromLog: false,
  });

  const onDue = buildEngine({ ...ds, settings: { ...ds.settings, asOfDate: '2026-11-30' } });
  assert.equal(onDue.scheduledBills(2026, 11).find((b) => b.name === 'Virgin Media')?.paid, true);
  // The statement's own £37.39 Direct Debit is logged on 30 November, so on the due
  // date the sheet reads the payment rather than the plan.
  assert.deepEqual(onDue.providerBillPayments('virgin')['Nov'], {
    bill: 'Virgin Media',
    amountPence: 3739,
    dueDate: '2026-11-30',
    paid: true,
    fromLog: true,
  });
  assert.equal(onDue.providerBillPayments('virgin')['Dec']?.amountPence, 3299, 'next month is planned too');
  assert.equal(onDue.providerBillPayments('virgin')['Dec']?.paid, false, 'and is not paid yet');
});

test('a linked provider takes the amount actually paid from the log', () => {
  const live: Dataset = {
    ...ds,
    settings: { ...ds.settings, asOfDate: '2026-11-25' },
    bills: ds.bills.map((b) => (b.name === 'O2' ? { ...b, active: true, effectiveFrom: '' } : b)),
  };
  const engine = buildEngine(live);
  const o2 = engine.providerBillPayments('o2', 2026);
  // O2 bill payments logged on 24 Sep, 26 Oct, and 1-2 Nov — the statement settles
  // the £120.00 bill on 1 November, not 31 October.
  assert.deepEqual(o2['Sep'], { bill: 'O2', amountPence: 933, dueDate: '2026-09-30', paid: true, fromLog: true });
  assert.equal(o2['Oct'].amountPence, 1_000, 'the one October payment');
  assert.equal(o2['Oct'].fromLog, true);
  assert.equal(o2['Nov'].amountPence, 14_250, 'the £120.00 bill on the 1st and £22.50 on the 2nd');
});
