import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEngine, type Dataset } from '../core/engine.ts';
import { buildMoneyBrief } from '../core/moneyBrief.ts';
import { buildForecast } from '../core/forecast.ts';

function dataset(): Dataset {
  return {
    settings: {
      targetYear: 2026,
      startMonth: 1,
      currency: '£',
      monthsInYear: 12,
      asOfDate: '2026-11-10',
      lockCutoff: '2026-11-01',
      anchorDate: '2026-11-01',
      primaryAccount: 'Current',
    },
    accounts: [{ name: 'Current', targetPence: 0, openingPence: 100_000, sortOrder: 1, active: true }],
    people: [],
    cards: [],
    bills: [{
      name: 'Rent',
      amountPence: 20_000,
      dueDay: 15,
      linkedSheet: '',
      frequency: 'Monthly',
      latestBalancePence: 0,
      latestPaymentPence: 0,
      sortOrder: 1,
      active: true,
      effectiveFrom: '',
      paymentMethod: 'Standing Order',
      baseAmountPence: 20_000,
      baseDueDay: 15,
    }],
    billChanges: [],
    incomeSchedules: {
      pip: [{
        month: 'Nov',
        year2026: { date: '2026-11-20', amountPence: 50_000 },
        year2027: { date: '2027-11-20', amountPence: 51_000 },
        year2028: { date: '2028-11-20', amountPence: 52_000 },
      }],
      uc: [],
    },
    transactions: [],
    providers: {},
    savings: [{
      id: 'sav_1',
      name: 'ISA',
      balancePence: 200_000,
      monthlyContributionPence: 5_000,
      contributionDay: 12,
      active: true,
    }],
    debts: [],
    holidays: {},
  };
}

test('the money brief leads with safe to spend and the next bill before any question', () => {
  const ds = dataset();
  const brief = buildMoneyBrief(ds, buildEngine(ds), '2026-11-10');

  const safe = brief.items.find((item) => item.id === 'safe-to-spend');
  assert.ok(safe);
  assert.equal(safe.tone, 'good');
  assert.match(safe.title, /£750\.00 safe to spend before PIP on 20\/11\/2026/);
  assert.match(safe.detail, /Cash £1,000\.00 minus £200\.00 of bills and £50\.00 set aside for savings/);
  assert.equal(safe.view, 'calendar');

  const nextBill = brief.items.find((item) => item.id === 'next-bill');
  assert.ok(nextBill);
  assert.match(nextBill.title, /Next bill: Rent £200\.00/);
  assert.match(nextBill.detail, /Due 15\/11\/2026 \(in 5 days\)/);
  assert.equal(nextBill.view, 'bills');

  assert.ok(brief.items.some((item) => item.id === 'forecast-negative'), 'the forecast warning is proactive');
  assert.ok(brief.questions.includes('Why is my safe-to-spend figure what it is?'));
  assert.ok(brief.questions.includes('What bills are due before my next income?'));
  assert.ok(brief.questions.length <= 4);
});

test('a shortfall becomes the first brief point in plain words', () => {
  const ds = dataset();
  ds.accounts[0].openingPence = 10_000;
  const brief = buildMoneyBrief(ds, buildEngine(ds), '2026-11-10');
  const safe = brief.items[0];

  assert.equal(safe.id, 'safe-to-spend');
  assert.equal(safe.tone, 'danger');
  assert.match(safe.title, /Short by £150\.00 before PIP on 20\/11\/2026/);
  assert.equal(brief.safe.availablePence, -15_000);
});

test('a spending cap near its limit appears in the brief', () => {
  const ds = dataset();
  ds.spendingCaps = [{ id: 'food', label: 'Food', amountPence: 10_000 }];
  ds.transactions = [{
    row: 1,
    date: '2026-11-05',
    account: 'Current',
    type: 'Expense',
    amountPence: 9_000,
    comments: 'Tesco',
    status: '',
    budgetTreatment: '',
    category: 'Food',
  }];
  const brief = buildMoneyBrief(ds, buildEngine(ds), '2026-11-10');
  const cap = brief.items.find((item) => item.id === 'cap-food');

  assert.ok(cap);
  assert.equal(cap.tone, 'warn');
  assert.match(cap.title, /Food cap at 90%/);
  assert.match(cap.detail, /£90\.00 of £100\.00 used; £10\.00 left this month/);
  assert.ok(brief.questions.includes('How can I stay under my Food cap?'));
});

test('an empty budget gets setup prompts instead of invented figures', () => {
  const ds = dataset();
  ds.accounts = [];
  ds.bills = [];
  ds.savings = [];
  ds.incomeSchedules = { pip: [], uc: [] };
  const brief = buildMoneyBrief({ ...ds, settings: { ...ds.settings, primaryAccount: '' } }, buildEngine(ds), '2026-11-10');

  assert.equal(brief.items[0].id, 'no-account');
  assert.equal(brief.items[0].view, 'setup');
  assert.ok(brief.items.some((item) => item.id === 'no-bills'));
  assert.equal(brief.items.some((item) => item.id.startsWith('forecast')), false, 'no forecast is invented for an empty budget');
  assert.ok(brief.questions.length > 0);
});

test('the brief uses today for caps and the forecast even when the As-of date is older', () => {
  const ds = dataset();
  ds.settings.asOfDate = '2026-10-31';
  ds.settings.lockCutoff = '2026-10-01';
  ds.settings.anchorDate = '2026-10-31';
  ds.spendingCaps = [{ id: 'food', label: 'Food', amountPence: 10_000 }];
  ds.transactions = [{
    row: 1, date: '2026-11-05', account: 'Current', type: 'Expense', amountPence: 9_000,
    comments: 'Tesco', status: '', budgetTreatment: '', category: 'Food',
  }];

  const brief = buildMoneyBrief(ds, buildEngine(ds), '2026-11-10');
  assert.ok(brief.items.some((item) => item.id === 'cap-food'), 'the cap compares against today\'s month, not the As-of month');
  const forecast = buildForecast(ds, buildEngine(ds), { through: '2026-11-10' });
  assert.equal(forecast.months[0].key, '2026-11', 'the forecast starts at today when the brief asks for it');
});
