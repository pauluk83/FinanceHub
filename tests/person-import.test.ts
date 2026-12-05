import test from 'node:test';
import assert from 'node:assert/strict';
import { baseDataset } from './support/dataset.ts';
import { buildEngine, type Dataset, type Person, type Tx } from '../core/engine.ts';
import { importAccountTarget } from '../core/accounts.ts';
import { suggestForTransaction } from '../core/importRules.ts';
import {
  buildPersonImportRules,
  categoryFromDescription,
  matchesPersonName,
  personCategoryRuleProblem,
  personImportProfile,
  personNameRuleProblem,
} from '../core/personImport.ts';

const person = (shortName: string, fullName = shortName, trackOwed?: boolean): Person => ({
  shortName,
  fullName,
  openingPence: 0,
  sortOrder: 1,
  active: true,
  ...(trackOwed === false ? { trackOwed: false } : {}),
});

const tx = (overrides: Partial<Tx> = {}): Tx => ({
  row: 1,
  date: '2026-10-02',
  account: 'Starling',
  type: 'Expense',
  amountPence: 5_000,
  comments: '',
  status: '',
  budgetTreatment: '',
  ...overrides,
});

const budget = (people: Person[], transactions: Tx[], patch: Partial<Dataset> = {}): Dataset => baseDataset({
  people,
  transactions,
  ...patch,
});

const pair = (rules: ReturnType<typeof buildPersonImportRules>) => {
  assert.ok(rules, 'expected the person rules to build');
  return [rules.nameRule, ...(rules.categoryRule ? [rules.categoryRule] : [])];
};

test('a logged name teaches every readable form of a person’s name', () => {
  const people = [person('Dan', 'Dan', false), person('Steve', 'Steve Schioller')];
  const ds = budget(people, [
    tx({ row: 1, account: 'Dan', comments: 'Daniel Champion — Loan' }),
    tx({ row: 2, date: '2026-10-03', comments: 'DANIEL CHAMPION — LOAN' }),
  ]);

  const profile = personImportProfile(ds, people[0]);
  for (const alias of ['Daniel Champion', 'Dan Champion', 'Danny Champion', 'D Champion', 'D. Champion', 'Daniel', 'Dan']) {
    assert.ok(profile.aliases.includes(alias), `expected ${alias} in ${profile.aliases.join(' · ')}`);
  }
  assert.equal(profile.category, 'Loan');
  assert.equal(profile.visibilityOnly, true, 'Dan is visibility only');
  assert.equal(personImportProfile(ds, people[1]).visibilityOnly, false, 'Steve is tracked as owed');
  assert.ok(profile.evidenceRows >= 2);
  assert.equal(profile.pattern.startsWith('\\b(?:'), true);
  assert.equal(matchesPersonName(profile.aliases, 'DANIEL CHAMPION — LOAN'), true);
  assert.equal(matchesPersonName(profile.aliases, 'D. Champion loan'), true);
  assert.equal(matchesPersonName(profile.aliases, 'Danielle Brown'), false, 'a longer word is not Dan');
  assert.equal(matchesPersonName(profile.aliases, 'Danger Ltd'), false, 'a word that starts with Dan is not Dan');
  for (const alias of profile.aliases) {
    assert.equal(matchesPersonName(profile.aliases, alias), true, `the built pattern must cover ${alias}`);
  }

  const rules = buildPersonImportRules(profile, []);
  assert.ok(rules);
  const { nameRule, categoryRule } = rules;
  assert.equal(nameRule.targetAccount, 'Dan');
  assert.equal(nameRule.category, undefined, 'the name rule must not categorise a present as a loan');
  assert.equal(nameRule.operator, 'regex');
  assert.equal(nameRule.name, undefined, 'the bank line keeps its reference');
  assert.deepEqual(nameRule.aliases, profile.aliases);
  assert.ok(categoryRule);
  assert.equal(categoryRule.category, 'Loan');
  assert.ok(categoryRule.pattern.length <= 120, 'the category rule must fit the rule limit');

  for (const description of ['Daniel Champion — Loan', 'D. Champion — Loan', 'D Champion — Loan']) {
    const loan = suggestForTransaction(pair(rules), {
      description,
      account: 'Starling',
      amountPence: 5_000,
    });
    assert.equal(loan.rule?.id, categoryRule.id, description);
    assert.equal(loan.targetAccount, 'Dan', description);
    assert.equal(loan.category, 'Loan', description);
  }

  const present = suggestForTransaction(pair(rules), {
    description: 'Daniel Champion — Birthday present',
    account: 'Starling',
    amountPence: 5_000,
  });
  assert.equal(present.rule?.id, nameRule.id);
  assert.equal(present.targetAccount, 'Dan');
  assert.equal(present.category, '', 'a present is assigned, not mislabelled as a loan');
});

test('a name only in the current pull still builds the rules', () => {
  const people = [person('Dan', 'Dan', false)];
  const ds = budget(people, []);
  const profile = personImportProfile(ds, people[0], ['Daniel Champion — Loan']);

  assert.ok(profile.aliases.includes('Daniel Champion'));
  assert.equal(profile.category, 'Loan');
  assert.equal(profile.evidenceRows, 0, 'the pull is not yet a log row');

  const rules = buildPersonImportRules(profile, [], { aliases: profile.aliases, category: profile.category });
  assert.ok(rules?.categoryRule);
  assert.equal(suggestForTransaction(pair(rules), {
    description: 'Daniel Champion — Loan',
    account: 'Starling',
  }).category, 'Loan');
});

test('another person’s first name is never turned into a surname', () => {
  const people = [person('Dan'), person('Steve', 'Steve Schioller')];
  const ds = budget(people, [tx({ account: 'Dan', comments: 'Dan Steve' })]);
  const profile = personImportProfile(ds, people[0]);
  assert.equal(profile.aliases.includes('Dan Steve'), false);
});

test('an everyday note cannot invent a surname without a reference separator', () => {
  const people = [person('Mum'), person('Sue'), person('Dan'), person('Rowan')];
  const ds = budget(people, [
    tx({ row: 1, account: 'Mum', comments: 'mum airfreshner' }),
    tx({ row: 2, account: 'Sue', comments: 'Sue Page' }),
    tx({ row: 3, account: 'Dan', comments: 'Dan Voucher' }),
    tx({ row: 4, account: 'Rowan', comments: 'Rowan Pub' }),
  ]);
  for (const person of people) {
    const profile = personImportProfile(ds, person);
    for (const junk of ['Airfreshner', 'Page', 'Voucher', 'Pub']) {
      assert.equal(
        profile.aliases.some((alias) => alias.toLowerCase().includes(junk.toLowerCase())),
        false,
        `${person.shortName} must not learn ${junk}: ${profile.aliases.join(' · ')}`,
      );
    }
  }
  // A real reference still teaches the surname.
  const withReference = personImportProfile(
    budget([person('Dan')], [tx({ account: 'Dan', comments: 'Daniel Champion — Loan' })]),
    person('Dan'),
  );
  assert.ok(withReference.aliases.includes('Daniel Champion'));
});

test('the rule is updated in place, keeping both ids and priorities', () => {
  const people = [person('Dan')];
  const ds = budget(people, []);
  const profile = personImportProfile(ds, people[0], ['Daniel Champion — Loan']);
  const first = buildPersonImportRules(profile, []);
  assert.ok(first?.categoryRule);

  const existing = pair(first);
  const withRule = { ...ds, importRules: existing };
  const again = personImportProfile(withRule, people[0], ['Daniel Champion — Loan']);
  assert.equal(again.rule?.id, first.nameRule.id);
  assert.equal(again.categoryRule?.id, first.categoryRule.id);

  const updated = buildPersonImportRules(again, existing, { aliases: again.aliases, category: 'Family' });
  assert.ok(updated?.categoryRule);
  assert.equal(updated.nameRule.id, first.nameRule.id);
  assert.equal(updated.nameRule.priority, first.nameRule.priority);
  assert.equal(updated.categoryRule.id, first.categoryRule.id);
  assert.equal(updated.categoryRule.category, 'Family');
});

test('saved name forms are the ones the panel and the rule use again', () => {
  const people = [person('Dan')];
  const ds = budget(people, []);
  const detected = personImportProfile(ds, people[0], ['Daniel Champion — Loan']);
  const custom = buildPersonImportRules(detected, [], { aliases: ['Dan', 'Danny Champion'], category: 'Loan' });
  assert.ok(custom);
  const withRule = { ...ds, importRules: pair(custom) };
  const reloaded = personImportProfile(withRule, people[0], ['Daniel Champion — Loan']);
  assert.deepEqual(reloaded.rule?.aliases, ['Dan', 'Danny Champion']);
  assert.equal(reloaded.rule?.pattern, custom.nameRule.pattern);
});

test('a person row already comes out of the Starling balance, once', () => {
  const run = (account: string) => {
    const people: Person[] = account === 'Dan'
      ? [person('Dan', 'Dan', false)]
      : account === 'Steve'
        ? [person('Steve', 'Steve Schioller')]
        : [];
    const ds = budget(people, [
      tx({ date: '2026-11-05', account, comments: 'Daniel Champion — Loan', category: 'Loan' }),
    ]);
    return buildEngine(ds);
  };

  const steve = run('Steve');
  assert.equal(steve.starlingBalance('2026-11-05'), -5_000);
  assert.equal(steve.owedAt('2026-11-05'), 5_000);
  assert.equal(steve.monthlySummary(2026, 11).expensesPence, 5_000);

  // Dan is tracked for visibility only, so his row lowers Starling without
  // becoming money owed to the owner.
  const dan = run('Dan');
  assert.equal(dan.starlingBalance('2026-11-05'), -5_000);
  assert.equal(dan.owedAt('2026-11-05'), 0);

  // The same payment left on Starling lowers the balance by the same amount.
  // Routing it to a person therefore never deducts it twice.
  const bank = run('Starling');
  assert.equal(bank.starlingBalance('2026-11-05'), -5_000);
  assert.equal(bank.monthlySummary(2026, 11).expensesPence, 5_000);
});

test('an optional target account falls back when it is unknown or deactivated', () => {
  const ds = budget([person('Dan'), { ...person('Steve'), active: false }], []);
  assert.equal(importAccountTarget('Dan', 'Starling', ds), 'Dan');
  assert.equal(importAccountTarget('Starling', 'Starling', ds), 'Starling');
  assert.equal(importAccountTarget('Nobody', 'Starling', ds), 'Starling');
  assert.equal(importAccountTarget(undefined, 'Starling', ds), 'Starling');
  assert.equal(importAccountTarget('  Dan  ', 'Starling', ds), 'Dan');
  assert.equal(importAccountTarget('Steve', 'Starling', ds), 'Starling', 'an inactive person gets no new rows');
  assert.equal(importAccountTarget('Dan', 'Starling', ds, { allowPeople: false }), 'Starling');
  assert.equal(importAccountTarget('Dan', 'Starling', ds, { allowPeople: true }), 'Dan');
});

test('the category named in a bank line is read, and nothing is invented', () => {
  assert.equal(categoryFromDescription('Daniel Champion — Loan'), 'Loan');
  assert.equal(categoryFromDescription('loan repayment'), 'Loan');
  assert.equal(categoryFromDescription('Tesco food shop'), 'Food');
  assert.equal(categoryFromDescription('Daniel Champion — Birthday present'), '');
  assert.equal(categoryFromDescription('Daniel Champion'), '');
});

test('saving a person rule moves no money; the running balance moves when the row is added', () => {
  const people = [person('Dan')];
  const ds = budget(people, [
    tx({ row: 1, date: '2026-11-04', account: 'Starling', comments: 'Tesco', amountPence: 2_500 }),
  ]);
  const before = buildEngine(ds);
  const profile = personImportProfile(ds, people[0], ['Daniel Champion — Loan']);
  const rules = buildPersonImportRules(profile, []);
  assert.ok(rules);

  // A rule is review metadata: it writes no transaction and moves no balance.
  const rulesOnly: Dataset = { ...ds, importRules: pair(rules) };
  assert.equal(rulesOnly.transactions.length, ds.transactions.length);
  const afterRule = buildEngine(rulesOnly);
  assert.equal(afterRule.starlingBalance('2026-11-04'), before.starlingBalance('2026-11-04'));
  assert.equal(afterRule.owedAt('2026-11-04'), before.owedAt('2026-11-04'));

  // The normal import adds the reviewed row; the running balance then includes
  // it once, on the person's account, as part of the ongoing ledger.
  const afterAdd = buildEngine({
    ...rulesOnly,
    transactions: [...rulesOnly.transactions, tx({
      row: 2,
      date: '2026-11-05',
      account: 'Dan',
      comments: 'Daniel Champion — Loan',
      category: 'Loan',
      amountPence: 12_345,
    })],
  });
  assert.equal(afterAdd.starlingBalance('2026-11-05'), before.starlingBalance('2026-11-04') - 12_345);
  assert.equal(afterAdd.owedAt('2026-11-05'), 12_345);
});

test('a row before the balance anchor raises what is owed without moving Starling again', () => {
  const ds = budget([person('Dan')], [
    tx({ row: 1, date: '2026-10-30', account: 'Dan', comments: 'Daniel Champion — Loan', amountPence: 12_345 }),
  ], {
    accounts: [{ name: 'Starling', targetPence: 0, openingPence: 100_000, sortOrder: 1, active: true }],
  });
  const engine = buildEngine(ds);
  // The row predates the anchor, so it is already inside the opening balance;
  // the Starling figure does not move again, but Dan's balance does.
  assert.equal(engine.starlingBalance('2026-11-01'), 100_000);
  assert.equal(engine.owedAt('2026-11-01'), 12_345);
});

test('a visibility-only person’s pre-anchor row still comes out of Starling', () => {
  const ds = budget([person('Dan', 'Dan', false)], [
    tx({ row: 1, date: '2026-10-30', account: 'Dan', comments: 'Daniel Champion — Loan', amountPence: 12_345 }),
  ], {
    accounts: [{ name: 'Starling', targetPence: 0, openingPence: 100_000, sortOrder: 1, active: true }],
  });
  const engine = buildEngine(ds);
  // Dan is not a receivable, so the row is still cash out of Starling even
  // before the anchor; there is no owed balance to change.
  assert.equal(engine.starlingBalance('2026-11-01'), 87_655);
  assert.equal(engine.owedAt('2026-11-01'), 0);
});

test('a person rule needs a readable name, and the category rule needs a word to match', () => {
  assert.equal(personNameRuleProblem(['Dan', 'Daniel']), null);
  assert.match(personNameRuleProblem([]) ?? '', /at least one/i);
  assert.match(personNameRuleProblem(['D']) ?? '', /at least one/i);
  assert.equal(personCategoryRuleProblem(['Dan', 'Daniel'], 'Loan'), null);
  assert.equal(personCategoryRuleProblem(['D. Champion'], 'Loan'), null);
  assert.match(personCategoryRuleProblem(['D'], 'Loan') ?? '', /name form/i);
});
