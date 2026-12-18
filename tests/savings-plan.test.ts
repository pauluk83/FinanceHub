import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEngine, type Dataset } from '../core/engine.ts';
import { planQuestion, savingsPlan } from '../core/savingsPlan.ts';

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
    accounts: [
      { name: 'Starling', targetPence: 50_000, openingPence: 20_000, sortOrder: 1, active: true },
      { name: 'Backup Space', targetPence: 100_000, openingPence: 5_000, sortOrder: 2, active: true },
    ],
    people: [{ shortName: 'Dan', fullName: 'Dan', openingPence: 0, sortOrder: 1, active: true }],
    cards: [],
    bills: [],
    billChanges: [],
    incomeSchedules: { pip: [], uc: [] },
    transactions: [
      { row: 1, date: '2026-11-02', account: 'Starling', type: 'Expense', amountPence: 1_000, comments: 'AMAZON.CO.UK', status: '', budgetTreatment: '' },
      { row: 2, date: '2026-11-03', account: 'Starling', type: 'Expense', amountPence: 200, comments: 'NATIONAL LOTTERY', status: '', budgetTreatment: '' },
      { row: 3, date: '2026-11-04', account: 'Dan', type: 'Expense', amountPence: 300, comments: '', status: '', budgetTreatment: '' },
      { row: 4, date: '2026-11-05', account: 'Starling', type: 'Expense', amountPence: 500, comments: 'TESCO STORES', status: '', budgetTreatment: '' },
      { row: 5, date: '2026-11-06', account: 'Petrol', type: 'Expense', amountPence: 400, comments: '', status: '', budgetTreatment: '' },
      { row: 6, date: '2026-11-07', account: 'Backup Space', type: 'Expense', amountPence: 1_500, comments: 'Monthly save', status: '', budgetTreatment: '' },
      { row: 7, date: '2026-11-08', account: 'Backup Space', type: 'Income', amountPence: 500, comments: 'Took some back', status: '', budgetTreatment: '' },
    ],
    providers: {},
    monthLocks: {},
  };
}

test('the plan builds a pot from each targeted account and reads the live balance', () => {
  const ds = dataset();
  const engine = buildEngine(ds);
  const plan = savingsPlan(ds, engine, 2026, 11, '2026-11-20');
  const balance = engine.accountBalances('2026-11-20').find((account) => account.name === 'Starling')?.balancePence;

  assert.equal(plan.pots.length, 2);
  assert.equal(plan.pots[0].name, 'Starling buffer');
  assert.equal(plan.pots[0].balancePence, balance);
  assert.equal(plan.pots[0].targetPence, 50_000);
  assert.equal(plan.pots[0].remainingPence, 50_000 - (balance ?? 0));
  assert.equal(plan.pots[1].name, 'Backup Space emergency fund');
  assert.equal(plan.pots[1].targetPence, 100_000);
});

test('each habit marks itself done, on track, close or over from the month rows', () => {
  const ds = dataset();
  const engine = buildEngine(ds);
  const plan = savingsPlan(ds, engine, 2026, 11, '2026-11-20');
  const habit = (id: string) => plan.habits.find((entry) => entry.id === id);

  assert.equal(habit('amazon')?.spentPence, 1_000);
  assert.equal(habit('amazon')?.state, 'on');
  assert.equal(habit('loans')?.spentPence, 300);
  assert.equal(habit('food')?.spentPence, 500);
  assert.equal(habit('petrol')?.spentPence, 400);
  assert.equal(habit('savings')?.state, 'over', 'money taken back out is flagged');
  assert.equal(habit('savings')?.spentPence, 500);
  assert.equal(plan.setAsidePence, 1_500);
});

test('a saved cap wins and an overspend becomes the first action', () => {
  const ds = dataset();
  ds.spendingCaps = [{ id: 'lottery', label: 'Lottery', amountPence: 100 }];
  const engine = buildEngine(ds);
  const plan = savingsPlan(ds, engine, 2026, 11, '2026-11-20');
  const lottery = plan.habits.find((entry) => entry.id === 'lottery');

  assert.equal(lottery?.limitPence, 100);
  assert.equal(lottery?.state, 'over');
  assert.equal(lottery?.remainingPence, -100);
  assert.match(plan.actions[0].title, /Stop lottery spending/);
  assert.equal(plan.doneHabits, plan.totalHabits - plan.habits.filter((entry) => entry.state !== 'done').length);
});

test('the plan is read-only', () => {
  const ds = dataset();
  const engine = buildEngine(ds);
  const before = JSON.stringify(ds);
  savingsPlan(ds, engine, 2026, 11, '2026-11-20');
  assert.equal(JSON.stringify(ds), before);
});

test('the question handed to the assistant carries the live figures', () => {
  const ds = dataset();
  const engine = buildEngine(ds);
  const text = planQuestion(savingsPlan(ds, engine, 2026, 11, '2026-11-20'));

  assert.match(text, /Pots:/);
  assert.match(text, /Caps:/);
  assert.match(text, /Amazon: spent £10\.00/);
  assert.match(text, /one change that saves the most/);
});
