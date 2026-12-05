import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMerchantRules, describeMerchant, merchantRuleSeeds, normaliseMerchantName } from '../core/merchantNames.ts';
import { suggestForTransaction, type ImportRule } from '../core/importRules.ts';

test('one name for every spelling of a shop', () => {
  for (const raw of ['Tesco', 'tesco', 'TESCO STORES', 'TESCO STORES 323', 'Tesco 3245 12/11']) {
    const match = describeMerchant(raw);
    assert.equal(match?.name, 'Tesco', raw);
    assert.equal(match?.comment, 'Tesco', raw);
    assert.equal(match?.category, 'Food', raw);
    assert.deepEqual(match?.tags, ['groceries'], raw);
  }
});

test('a filling station is fuel, not groceries', () => {
  assert.equal(describeMerchant('TESCO PFS')?.name, 'Tesco Fuel');
  assert.equal(describeMerchant('Tesco fuel')?.name, 'Tesco Fuel');
  assert.equal(describeMerchant('Tesco fuel')?.category, 'Transport');
  assert.deepEqual(describeMerchant('Tesco fuel')?.tags, ['fuel', 'car']);
});

test('a specific shop beats the plain supermarket name', () => {
  assert.equal(describeMerchant('MORRISONS DAILY')?.name, 'Morrisons Daily');
  assert.equal(describeMerchant('Morrisons')?.name, 'Morrisons');
  assert.equal(describeMerchant('HOME BARGAINS SW')?.name, 'Home Bargains');
  assert.equal(describeMerchant('BETTER BARGA')?.name, 'Better Bargains');
  assert.equal(describeMerchant('better bargin')?.name, 'Better Bargains');
});

test('typos and truncated statement labels fold into one name', () => {
  assert.equal(describeMerchant('Co Op')?.name, 'Co-op');
  assert.equal(describeMerchant('CoOp')?.name, 'Co-op');
  assert.equal(describeMerchant('co op')?.name, 'Co-op');
  assert.equal(describeMerchant('CO-OPERATIVE FOO')?.name, 'Co-op');
  assert.equal(describeMerchant('Mcdonaldods')?.name, "McDonald's");
  assert.equal(describeMerchant('McDonalds 826033')?.name, "McDonald's");
  assert.equal(describeMerchant('Lidi')?.name, 'Lidl');
  assert.equal(describeMerchant('Weatherspoons')?.name, 'Wetherspoon');
  assert.equal(describeMerchant('BOOTS THE CHEMIS')?.name, 'Boots');
});

test('a line with detail keeps its words and still gains a category', () => {
  const match = describeMerchant('tesco air mist');
  assert.equal(match?.name, 'Tesco');
  assert.equal(match?.comment, 'tesco air mist');
  assert.equal(match?.renamed, false);
  assert.equal(match?.category, 'Food');
});

test('a refund keeps the word refund', () => {
  assert.equal(describeMerchant('Amazon Refund')?.comment, 'Amazon Refund');
  assert.equal(describeMerchant('Amazon refund earphones')?.comment, 'Amazon refund earphones');
  const refund = describeMerchant('Refund tesco air mist');
  assert.equal(refund?.comment, 'Refund tesco air mist');
  assert.equal(refund?.renamed, false);
  assert.equal(refund?.category, 'Food');
  assert.equal(describeMerchant('Refund mum airfreshner'), null);
});

test('a lottery win is income, a ticket is not', () => {
  assert.equal(describeMerchant('Lottery Win')?.category, 'Income');
  assert.equal(describeMerchant('Lottery Win')?.name, 'Lottery Win');
  assert.equal(describeMerchant('National Lottery')?.name, 'Lottery');
  assert.equal(describeMerchant('NATIONAL LOTTERY')?.name, 'Lottery');
  assert.equal(describeMerchant('NATIONAL LOTTERY')?.category, 'Entertainment');
});

test('people are capitalised, never categorised', () => {
  assert.deepEqual(describeMerchant('dan'), { name: 'Dan', comment: 'Dan', category: '', tags: [], renamed: true });
  assert.equal(describeMerchant('Lee (v)'), null);
  assert.equal(describeMerchant('Row  food'), null);
});

test('unknown lines are left exactly as the bank wrote them', () => {
  assert.equal(describeMerchant('Zane Stanton (Sent from Revolut)'), null);
  assert.equal(normaliseMerchantName('Some corner shop'), 'Some corner shop');
  assert.equal(normaliseMerchantName(''), '');
});

test('every dictionary entry seeds an editable rule, in first-match order', () => {
  const seeds = merchantRuleSeeds();
  assert.ok(seeds.length > 50, `expected the dictionary in the rules, got ${seeds.length}`);
  for (const seed of seeds) {
    assert.match(seed.pattern, /^[a-z0-9&' .-]+$/, `pattern reads as typed: ${seed.pattern}`);
    assert.ok(seed.name, seed.pattern);
  }
  const tescoFuel = seeds.findIndex((seed) => seed.pattern === 'tesco pfs');
  const tesco = seeds.findIndex((seed) => seed.pattern === 'tesco');
  assert.ok(tescoFuel >= 0 && tescoFuel < tesco, 'the filling station is seeded before the supermarket');
  assert.ok(seeds.some((seed) => seed.operator === 'equals' && seed.name === 'Dan'));
});

test('seeded rules say the same thing as the dictionary', () => {
  const rules = applyMerchantRules([]);
  for (const [description, name] of [
    ['TESCO PFS', 'Tesco Fuel'],
    ['Tesco', 'Tesco'],
    ['better bargin', 'Better Bargains'],
    ['MORRISONS DAILY', 'Morrisons Daily'],
    ['Mcdonaldods', "McDonald's"],
    ['dan', 'Dan'],
  ]) {
    assert.equal(suggestForTransaction(rules, { description }).name, name, description);
  }
  assert.equal(suggestForTransaction(rules, { description: 'Andrew' }).name, '', 'a name inside a longer word is not a person');
});

test('seeding runs once and leaves an existing rule’s priority and category alone', () => {
  const existing: ImportRule = {
    id: 'rule_1', field: 'description', operator: 'contains', pattern: 'ALDI', priority: 5, category: 'Food', tags: [], enabled: true,
  };
  const once = applyMerchantRules([existing]);
  const twice = applyMerchantRules(once);
  assert.equal(twice.length, once.length, 'a second run adds nothing');
  const aldi = twice.find((rule) => String(rule.pattern).toLowerCase() === 'aldi');
  assert.equal(aldi?.priority, 5);
  assert.equal(aldi?.category, 'Food');
  assert.equal(aldi?.name, 'Aldi');
  const priorities = twice.map((rule) => Number(rule.priority));
  assert.equal(new Set(priorities).size, priorities.length, 'every rule has its own priority slot');
});

test('a rule can name the row, and an unnamed rule says nothing about it', () => {
  const named: ImportRule = {
    id: 'rule_1', field: 'description', operator: 'contains', pattern: 'NETFLIX',
    priority: 10, name: 'Netflix', category: 'Entertainment', tags: ['streaming'], enabled: true,
  };
  const suggestion = suggestForTransaction([named], { description: 'NETFLIX.COM 1234' });
  assert.equal(suggestion.name, 'Netflix');

  const unnamed = suggestForTransaction([{ ...named, name: undefined }], { description: 'NETFLIX.COM 1234' });
  assert.equal(unnamed.name, '');

  const none = suggestForTransaction([], { description: 'NETFLIX.COM 1234' });
  assert.equal(none.name, '');
});
