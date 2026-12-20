import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  builtInCsvRows, detectCsvProfile, guessDelimiter, mapCsvRows, parseAmountPence, parseCsvDate,
  parseDelimited,
} from '../core/csvMapping.ts';
import {
  BUDGET_TEMPLATES, STARTER_BILLS, applyStarterAccounts, applyTemplate, buildStarterBudget, isPristineBudget,
  starterBillDefaults, starterBillName, starterBudgetOptions, starterBuildBlocked, starterHousingExample,
  starterTemplateId, templateProblem,
} from '../core/templates.ts';
import { categoryOptions } from '../core/categories.ts';
import { buildEngine, primaryAccountName, type Dataset, type Tx } from '../core/engine.ts';
import { safeToSpend } from '../core/calendar.ts';

test('impossible CSV dates and overflowing amounts are refused at the parser', () => {
  assert.equal(parseCsvDate('29/02/2024', 'uk'), '2024-02-29', 'a real leap day is kept');
  assert.equal(parseCsvDate('29/02/2025', 'uk'), '', 'a non-leap 29 February is refused');
  assert.equal(parseCsvDate('31/02/2026', 'uk'), '');
  assert.equal(parseCsvDate('1/13/2026', 'uk'), '', 'a US month is not silently stored as month 13');
  assert.equal(parseCsvDate('2026-13-01'), '');
  assert.equal(parseCsvDate('2026-00-00'), '');
  assert.equal(parseCsvDate('2026-11-18'), '2026-11-18');

  assert.equal(parseAmountPence('1e308'), 0, 'a pence value that would be Infinity becomes 0');
  assert.equal(parseAmountPence('-1e308'), 0);
  assert.equal(parseAmountPence('12.34'), 1234);
});

function dataset(): Dataset {
  return {
    settings: {
      targetYear: 2026, startMonth: 1, monthsInYear: 12, currency: '£',
      asOfDate: '2026-11-18', lockCutoff: '2026-11-01', anchorDate: '2026-11-01',
    },
    accounts: [], people: [], cards: [], bills: [], billChanges: [],
    incomeSchedules: { pip: [], uc: [] }, transactions: [], providers: {}, monthLocks: {},
  };
}

const tx = (row: number): Tx => ({
  row, date: '2026-11-02', account: 'Current', type: 'Expense', amountPence: 100,
  comments: '', status: '', budgetTreatment: '',
});

const STARLING = [
  'Date,Amount,Counter Party,Type',
  '18/11/2026,-12.50,TESCO STORES,Debit',
  '17/11/2026,1500.00,EMPLOYER,Credit',
  '16/11/2026,-4.20,COFFEE SHOP,Debit',
].join('\n');

test('a detected profile reproduces the built-in parser exactly', () => {
  const grid = parseDelimited(STARLING, guessDelimiter(STARLING));
  const builtIn = builtInCsvRows(grid);
  const profile = detectCsvProfile(grid);

  assert.ok(builtIn);
  assert.ok(profile);
  assert.equal(profile.dateFormat, 'uk');
  assert.deepEqual(mapCsvRows(grid, profile), builtIn);
});

test('the sign convention decides direction when there is no direction column', () => {
  const text = 'Date,Amount,Description\n2026-11-01,12.50,TESCO\n';
  const grid = parseDelimited(text, ',');
  const profile = detectCsvProfile(grid);
  assert.ok(profile);
  assert.equal(profile.typeColumn, null);

  const normal = mapCsvRows(grid, profile);
  assert.equal(normal[0].type, 'Income', 'a positive amount reads as income');
  assert.equal(normal[0].amountPence, 1_250);

  const inverted = mapCsvRows(grid, { ...profile, sign: 'inverted' });
  assert.equal(inverted[0].type, 'Expense', 'a file where plus means spending');
  assert.equal(inverted[0].amountPence, 1_250);
});

test('a semicolon file is detected and parsed as one grid', () => {
  const text = 'Date;Amount;Description\n2026-11-01;-4.50;COFFEE\n';
  assert.equal(guessDelimiter(text), ';');
  const grid = parseDelimited(text, guessDelimiter(text));
  assert.equal(grid[0].length, 3);
  assert.deepEqual(builtInCsvRows(grid), [{ date: '2026-11-01', description: 'COFFEE', amountPence: 450, type: 'Expense' }]);
});

test('an unrecognisable file returns nothing rather than guessed rows', () => {
  const grid = parseDelimited('Reference,Value\nabc,12\n', ',');
  assert.equal(builtInCsvRows(grid), null);
  assert.equal(detectCsvProfile(grid), null);
});

test('the template library is structure only', () => {
  assert.equal(BUDGET_TEMPLATES.length, 4);
  for (const template of BUDGET_TEMPLATES) {
    assert.ok(template.accounts.length > 0, `${template.id} needs an account`);
    assert.ok(template.bills.length >= 4, `${template.id} needs bills`);
    assert.ok(template.categories.includes('Housing'), `${template.id} needs categories`);
  }
});

test('the mortgage template assumes a mortgage and home costs', () => {
  const mortgage = BUDGET_TEMPLATES.find((template) => template.id === 'mortgage');
  assert.ok(mortgage);
  assert.ok(mortgage.bills.some((bill) => bill.name === 'Mortgage'));
  assert.ok(mortgage.bills.some((bill) => bill.name === 'Council Tax'));
  assert.ok(mortgage.bills.some((bill) => bill.name === 'Buildings & contents insurance'));
  assert.ok(mortgage.savings.some((account) => account.name === 'Emergency fund'));
});

test('the two starter answers pick the rent, benefits or mortgage path', () => {
  assert.equal(starterTemplateId({ housing: 'rent', benefits: false }), 'ukHousehold');
  assert.equal(starterTemplateId({ housing: 'rent', benefits: true }), 'benefits');
  assert.equal(starterTemplateId({ housing: 'mortgage', benefits: false }), 'mortgage');
  assert.equal(starterTemplateId({ housing: 'mortgage', benefits: true }), 'mortgage');
  assert.equal(starterTemplateId({ housing: 'own', benefits: false }), 'mortgage');
  assert.equal(starterTemplateId({ housing: 'own', benefits: true }), 'mortgage');
});

test('the starter budget stays empty until the account step and keeps one editable account', () => {
  const options = { year: 2026, asOf: '2026-11-18', anchor: '2026-11-01' };
  const first = buildStarterBudget(dataset(), { housing: 'mortgage', benefits: false }, { ...options, account: null });
  assert.ok(first);
  assert.equal(first.accounts.length, 0, 'first run stays on setup until an account is added');
  assert.equal(first.transactions.length, 0);
  assert.ok(first.bills.some((bill) => bill.name === 'Mortgage'));
  assert.ok(first.bills.every((bill) => bill.linkedSheet === '' && bill.amountPence > 0));
  assert.ok((first.categories ?? []).includes('Housing'));

  const withAccount = buildStarterBudget(dataset(), { housing: 'mortgage', benefits: false }, {
    ...options,
    account: { name: 'Main account', openingPence: 125_000 },
  });
  assert.ok(withAccount);
  assert.equal(withAccount.accounts.length, 1);
  assert.equal(withAccount.accounts[0].name, 'Main account');
  assert.equal(withAccount.accounts[0].openingPence, 125_000);
  assert.equal(withAccount.settings.primaryAccount, 'Main account');
  assert.equal(withAccount.transactions.length, 0);
  assert.deepEqual(withAccount.providers, {});
});

test('owning outright removes the mortgage bill and benefits lowers the starter bills', () => {
  const options = { year: 2026, asOf: '2026-11-18', anchor: '2026-11-01' };
  const own = buildStarterBudget(dataset(), { housing: 'own', benefits: false }, { ...options, account: null });
  assert.ok(own);
  assert.equal(own.bills.some((bill) => /mortgage/i.test(bill.name)), false);
  assert.ok(own.bills.some((bill) => bill.name === 'Council Tax'));

  const benefits = buildStarterBudget(dataset(), { housing: 'rent', benefits: true }, {
    ...options,
    account: { name: 'Current account', openingPence: 0 },
  });
  assert.ok(benefits);
  assert.equal(benefits.cards.length, 0);
  assert.equal((benefits.debts ?? []).length, 0);
  assert.equal((benefits.savings ?? []).length, 0);
  const rent = benefits.bills.find((bill) => bill.name === 'Rent');
  assert.equal(rent?.amountPence, 52_000);
  assert.equal(rent?.baseAmountPence, 52_000);

  const mortgageBenefits = buildStarterBudget(dataset(), { housing: 'mortgage', benefits: true }, { ...options, account: null });
  assert.ok(mortgageBenefits);
  const mortgage = mortgageBenefits.bills.find((bill) => bill.name === 'Mortgage');
  assert.equal(mortgage?.amountPence, 65_000);
  assert.equal(mortgage?.baseAmountPence, 65_000);
  assert.equal((mortgageBenefits.savings ?? []).length, 0);
  assert.ok((mortgageBenefits.categories ?? []).includes('Health'));
});

test('a starter budget built from the shipped seed is dated today and safe to spend uses the entered balance', () => {
  const seed = JSON.parse(readFileSync(new URL('../data/web-seed.json', import.meta.url), 'utf8')) as Dataset;
  assert.equal(isPristineBudget(seed), true, 'the shipped blank seed opens the starter wizard');
  assert.equal(seed.settings.asOfDate, '2026-11-07');

  const options = starterBudgetOptions(seed, '2026-12-20');
  assert.deepEqual(options, { year: 2026, asOf: '2026-12-20', anchor: '2026-12-20', currency: '£' });
  const built = buildStarterBudget(seed, { housing: 'rent', benefits: false }, {
    ...options,
    account: { name: 'Current account', openingPence: 100_000 },
  });
  assert.ok(built);
  assert.equal(built.settings.asOfDate, '2026-12-20');
  assert.equal(built.settings.anchorDate, '2026-12-20');
  assert.equal(built.settings.lockCutoff, '2026-12-01');
  assert.equal(built.settings.targetYear, 2026);

  const engine = buildEngine(built, { today: '2026-12-20' });
  const safe = safeToSpend(built, engine, '2026-12-20');
  assert.equal(safe.cashPence, 100_000, 'bills before today are not deducted from the balance entered today');
  assert.ok(safe.availablePence > 0);
  assert.equal(safe.availablePence, safe.cashPence - safe.billsPence - safe.savingsPence);
});

test('starter bills use the chosen counts and monthly amounts, with one row per item', () => {
  const options = { year: 2026, asOf: '2026-12-20', anchor: '2026-12-20' };
  const built = buildStarterBudget(dataset(), {
    housing: 'mortgage',
    benefits: false,
    housingCostPence: 120_000,
    incomePence: 320_000,
    incomePayDay: 25,
    bills: {
      councilTax: { count: 1, amountPence: 18_000 },
      gas: { count: 1, amountPence: 7_000 },
      electric: { count: 1, amountPence: 8_000 },
      water: { count: 1 },
      broadband: { count: 1, amountPence: 2_500 },
      mobile: { count: 2, amountPence: 1_500 },
      tvLicence: { count: 0 },
      homeInsurance: { count: 1, amountPence: 2_400 },
      carInsurance: { count: 1, amountPence: 3_000 },
      petInsurance: { count: 0 },
    },
  }, { ...options, account: { name: 'Current account', openingPence: 50_000 } });
  assert.ok(built);

  const named = (name: string) => built.bills.find((bill) => bill.name === name);
  assert.equal(named('Mortgage')?.amountPence, 120_000, 'the entered mortgage payment is used');
  assert.equal(named('Council Tax')?.amountPence, 18_000);
  assert.equal(named('Gas')?.amountPence, 7_000);
  assert.equal(named('Electricity')?.amountPence, 8_000);
  assert.equal(named('Water')?.amountPence, 4_200, 'a missing amount uses the example');
  assert.equal(named('Broadband')?.amountPence, 2_500);
  assert.equal(named('Buildings & contents insurance')?.amountPence, 2_400);
  assert.equal(named('Car insurance')?.amountPence, 3_000);
  assert.equal(built.bills.filter((bill) => /^Mobile phone/.test(bill.name)).length, 2, 'two phones make two bills');
  assert.equal(built.bills.filter((bill) => /^Mobile phone/.test(bill.name)).reduce((sum, bill) => sum + bill.amountPence, 0), 3_000);
  assert.equal(named('TV Licence'), undefined, 'a bill with count zero is left out');
  assert.equal(named('Pet insurance'), undefined);
  assert.equal(built.bills[0].name, 'Mortgage', 'the housing bill comes first');

  assert.equal(built.incomeSources?.length, 1);
  assert.equal(built.incomeSources?.[0].name, 'Take-home pay');
  assert.equal(built.incomeSources?.[0].amountPence, 320_000);
  assert.equal(built.incomeSources?.[0].payDay, 25);
  assert.equal(built.accounts[0].name, 'Current account');
  assert.equal(built.accounts[0].openingPence, 50_000);
});

test('a renamed first starter account becomes the primary account', () => {
  const options = { year: 2026, asOf: '2026-12-20', anchor: '2026-12-20' };
  const built = buildStarterBudget(dataset(), {
    housing: 'rent', benefits: false, bills: { councilTax: { count: 1 } },
  }, { ...options, account: null });
  assert.ok(built);
  assert.equal(built.settings.primaryAccount, '', 'no account name is assumed before an account is added');

  applyStarterAccounts(built, [{ name: 'Main account', openingPence: 50_000 }]);
  assert.equal(built.accounts[0].name, 'Main account');
  assert.equal(built.settings.primaryAccount, 'Main account');
  assert.equal(primaryAccountName(built), 'Main account');

  built.settings.primaryAccount = 'Current account';
  assert.equal(primaryAccountName(built), 'Main account', 'a stale primary name falls back to the real account');
});

test('the starter bill catalogue covers common household bills and adapts to housing and benefits', () => {
  const ids = STARTER_BILLS.map((option) => option.id);
  for (const id of ['councilTax', 'gas', 'electric', 'water', 'broadband', 'mobile', 'tvLicence', 'homeInsurance', 'carInsurance'] as const) {
    assert.ok(ids.includes(id), `${id} is offered before the budget is built`);
  }
  const rent = starterBillDefaults({ housing: 'rent', benefits: false });
  assert.equal(rent.councilTax.included, true);
  assert.equal(rent.mobile.included, true);
  assert.equal(rent.tvLicence.included, true);
  assert.equal(rent.homeInsurance.included, true);
  assert.equal(rent.carInsurance.included, false);
  assert.equal(starterBillName(STARTER_BILLS.find((option) => option.id === 'homeInsurance')!, 'rent'), 'Contents insurance');
  assert.equal(starterBillName(STARTER_BILLS.find((option) => option.id === 'homeInsurance')!, 'mortgage'), 'Buildings & contents insurance');

  const benefits = starterBillDefaults({ housing: 'rent', benefits: true });
  assert.equal(benefits.councilTax.amountPence, 6_000, 'benefit examples are lower');
  assert.equal(benefits.tvLicence.included, false, 'TV Licence starts unticked for a benefits household');
  assert.equal(benefits.homeInsurance.included, false);
  assert.equal(starterHousingExample({ housing: 'rent', benefits: false }), 95_000);
  assert.equal(starterHousingExample({ housing: 'mortgage', benefits: false }), 85_000);
  assert.equal(starterHousingExample({ housing: 'rent', benefits: true }), 52_000);

  const options = { year: 2026, asOf: '2026-12-20', anchor: '2026-12-20' };
  const own = buildStarterBudget(dataset(), {
    housing: 'own', benefits: false, incomePence: 0,
    bills: {
      councilTax: { count: 1 },
      homeInsurance: { count: 1 },
      tvLicence: { count: 1, amountPence: 1_325 },
      carInsurance: { count: 1, amountPence: 2_800 },
    },
  }, { ...options, account: null });
  assert.ok(own);
  assert.equal(own.bills.some((bill) => /^(Rent|Mortgage)$/.test(bill.name)), false, 'owning outright adds no housing bill');
  assert.ok(own.bills.some((bill) => bill.name === 'Buildings & contents insurance' && bill.amountPence === 2_200));
  assert.ok(own.bills.some((bill) => bill.name === 'TV Licence'), 'a selected bill is kept');
  assert.ok(own.bills.some((bill) => bill.name === 'Car insurance' && bill.amountPence === 2_800));
  assert.equal((own.incomeSources ?? []).length, 0);

  const lowIncome = buildStarterBudget(dataset(), {
    housing: 'rent', benefits: true,
    bills: { councilTax: { count: 1 }, mobile: { count: 2 }, tvLicence: { count: 1 } },
  }, { ...options, account: null });
  assert.ok(lowIncome);
  assert.equal(lowIncome.bills.find((bill) => bill.name === 'Council Tax')?.amountPence, 6_000);
  assert.equal(lowIncome.bills.filter((bill) => /^Mobile phone/.test(bill.name)).length, 2);
  assert.equal(lowIncome.bills.filter((bill) => /^Mobile phone/.test(bill.name)).every((bill) => bill.amountPence === 1_500), true);
  assert.ok(lowIncome.bills.some((bill) => bill.name === 'TV Licence'), 'ticking TV Licence includes it even for a benefits household');
  assert.equal((lowIncome.savings ?? []).length, 0);
});

test('starter rebuild is safe before an account is added and blocked once real records exist', () => {
  const options = { year: 2026, asOf: '2026-12-20', anchor: '2026-12-20' };
  const templateOnly = buildStarterBudget(dataset(), { housing: 'rent', benefits: false }, { ...options, account: null });
  assert.ok(templateOnly);
  assert.equal(starterBuildBlocked(templateOnly), false, 'template bills and savings alone may be rebuilt');
  assert.equal(isPristineBudget(templateOnly), false, 'but they are not a blank budget');

  const withAccount = buildStarterBudget(dataset(), { housing: 'rent', benefits: false }, {
    ...options,
    account: { name: 'Current', openingPence: 0 },
  });
  assert.ok(withAccount);
  assert.equal(starterBuildBlocked(withAccount), true);
  assert.equal(isPristineBudget(withAccount), false);

  const cardsOnly = { ...dataset(), cards: [{ name: 'Card', limitPence: 100_000, openingPence: 0, sortOrder: 1, active: true }] } as Dataset;
  assert.equal(isPristineBudget(cardsOnly), false, 'a budget with only a card is not blank');
  const providersOnly = { ...dataset(), providers: { rent: { enabled: true } } } as Dataset;
  assert.equal(isPristineBudget(providersOnly), false, 'a budget with only provider data is not blank');
});

test('a template is refused once the budget has money in it', () => {
  assert.equal(templateProblem(dataset()), null);
  const used = dataset();
  used.transactions = [tx(1)];
  assert.match(templateProblem(used) ?? '', /transactions/);
});

test('applying a template starts a zero-balance budget with no transactions or ledgers', () => {
  const built = applyTemplate(dataset(), 'ukHousehold', {
    year: 2026, asOf: '2026-11-18', anchor: '2026-11-01',
  });
  assert.ok(built);
  assert.ok(built.accounts.length >= 2);
  assert.ok(built.bills.length >= 6);
  assert.equal(built.transactions.length, 0);
  assert.deepEqual(built.providers, {});
  assert.deepEqual(built.monthLocks, {});
  assert.equal(built.accounts[0].openingPence, 0);
  assert.equal(built.accounts[0].name, built.settings.primaryAccount);
  assert.ok(built.bills.every((bill) => bill.linkedSheet === '' && bill.amountPence > 0));
  assert.ok((built.categories ?? []).includes('Housing'));
});

test('template categories appear in the category picker', () => {
  const built = applyTemplate(dataset(), 'benefits', {
    year: 2026, asOf: '2026-11-18', anchor: '2026-11-01',
  });
  assert.ok(built);
  assert.ok(categoryOptions([], built.categories ?? []).includes('Housing'));
});

test('an unknown template changes nothing', () => {
  assert.equal(applyTemplate(dataset(), 'not-a-template', {
    year: 2026, asOf: '2026-11-18', anchor: '2026-11-01',
  }), null);
});
