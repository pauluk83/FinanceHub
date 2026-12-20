import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGuess,
  buildGuessRequest,
  merchantGroups,
  merchantKey,
  monthlyPicture,
  parseGuessReply,
  MAX_MERCHANTS,
  type Guess,
} from '../app/src/aiImport.ts';
import type { StageRow } from '../app/src/views/tools/staging.ts';

function row(overrides: Partial<StageRow> = {}): StageRow {
  return {
    id: 'stage_1',
    date: '2026-11-12',
    description: 'TESCO STORES 3932',
    amountPence: 2840,
    type: 'Expense',
    duplicateWith: null,
    outOfWindow: false,
    add: true,
    ...overrides,
  };
}

const CATEGORIES = ['Food', 'Bills', 'Transport', 'Income'];
const ACCOUNTS = ['Starling', 'Petrol', 'Dan'];

test('a merchant key drops the reference digits and keeps the shop', () => {
  assert.equal(merchantKey(row({ description: 'TESCO STORES 3932' })), 'TESCO STORES');
  assert.equal(merchantKey(row({ description: 'tesco  stores   3932' })), 'TESCO STORES');
  assert.equal(merchantKey(row({ description: 'Zilch — ZILCH TESCO PFS 0001' })), 'ZILCH ZILCH TESCO PFS');
  assert.equal(merchantKey(row({ description: '   ' })), '');
});

test('the busiest merchants come first and the request is capped', () => {
  const rows = [
    ...Array.from({ length: 3 }, (_, index) => row({ id: `a${index}`, description: 'TESCO STORES 1' })),
    row({ id: 'b1', description: 'OCTOPUS ENERGY 22' }),
  ];
  const groups = merchantGroups(rows);
  assert.equal(groups[0].key, 'TESCO STORES');
  assert.equal(groups[0].rows, 3);
  assert.equal(groups[1].key, 'OCTOPUS ENERGY');

  const letter = (value: number) => String.fromCharCode(65 + (value % 26));
  const many = Array.from({ length: MAX_MERCHANTS + 10 }, (_, index) =>
    row({ description: `SHOP${letter(index)}${letter(Math.floor(index / 26))} X${index}` }));
  assert.equal(merchantGroups(many).length, MAX_MERCHANTS);
});

test('the request names the budget categories and refuses an empty grid', () => {
  const request = buildGuessRequest({
    rows: [row()],
    transactions: [{ category: 'Utilities' }],
    accounts: ACCOUNTS,
  });
  assert.ok(request);
  const sent = JSON.parse(request.user) as { categories: string[]; accounts: string[]; merchants: { key: string }[] };
  assert.ok(sent.categories.includes('Food'));
  assert.ok(sent.categories.includes('Utilities'));
  assert.deepEqual(sent.accounts, ACCOUNTS);
  assert.equal(sent.merchants[0].key, 'TESCO STORES');
  assert.match(request.system, /JSON only/);

  assert.equal(buildGuessRequest({ rows: [], transactions: [], accounts: ACCOUNTS }), null);
});

test('a fenced reply is read, and an unknown category or account is dropped', () => {
  const text = [
    '```json',
    JSON.stringify({
      merchants: [
        { key: 'TESCO STORES', category: 'food', tags: ['Groceries', 'Groceries'], account: '' },
        { key: 'OCTOPUS ENERGY', category: 'Made up', tags: [], account: 'Petrol' },
        { key: 'MOON BASE', category: 'Nonsense', tags: [], account: 'Mars' },
        { key: 'SHELL', category: 'Transport', tags: ['fuel'], account: 'Dan' },
      ],
      note: ' Labelled 4 merchants. ',
    }),
    '```',
  ].join('\n');

  const guess = parseGuessReply(text, { categories: CATEGORIES, accounts: ACCOUNTS });
  assert.ok(guess);
  assert.equal(guess.note, 'Labelled 4 merchants.');
  assert.deepEqual(guess.merchants.find((entry) => entry.key === 'TESCO STORES'), {
    key: 'TESCO STORES', category: 'Food', tags: ['groceries'], account: '',
  });
  // A made-up category is dropped; the valid account on the same entry stays.
  assert.deepEqual(guess.merchants.find((entry) => entry.key === 'OCTOPUS ENERGY'), {
    key: 'OCTOPUS ENERGY', category: '', tags: [], account: 'Petrol',
  });
  // Nothing usable at all: the entry is left out.
  assert.equal(guess.merchants.some((entry) => entry.key === 'MOON BASE'), false);
  assert.deepEqual(guess.merchants.find((entry) => entry.key === 'SHELL'), {
    key: 'SHELL', category: 'Transport', tags: ['fuel'], account: 'Dan',
  });
});

test('junk in place of a reply is refused instead of guessed at', () => {
  assert.equal(parseGuessReply('I cannot help with that.', { categories: CATEGORIES, accounts: ACCOUNTS }), null);
  assert.equal(parseGuessReply('{"merchants":[]}', { categories: CATEGORIES, accounts: ACCOUNTS }), null);
  assert.equal(parseGuessReply('{"note":"nothing"}', { categories: CATEGORIES, accounts: ACCOUNTS }), null);
});

test('the guess fills only empty fields and counts the rows it changed', () => {
  const guess: Guess = {
    note: '',
    merchants: [
      { key: 'TESCO STORES', category: 'Food', tags: ['groceries'], account: '' },
      { key: 'SHELL', category: 'Transport', tags: [], account: 'Petrol' },
    ],
  };
  const rows = [
    row({ id: 'a', description: 'TESCO STORES 1' }),
    // An owner-typed category must survive, while the empty tags are filled.
    row({ id: 'b', description: 'TESCO STORES 2', category: 'Family', targetAccount: 'Starling', accountSource: 'manual' }),
    row({ id: 'c', description: 'SHELL 99' }),
    row({ id: 'd', description: 'SOMETHING ELSE 1' }),
  ];
  const result = applyGuess(rows, guess);
  assert.equal(result.filled, 3);
  assert.equal(result.rows[0].category, 'Food');
  assert.deepEqual(result.rows[0].tags, ['groceries']);
  assert.equal(result.rows[1].category, 'Family');
  assert.deepEqual(result.rows[1].tags, ['groceries']);
  assert.equal(result.rows[2].category, 'Transport');
  assert.deepEqual(result.rows[2].tags, ['petrol'], 'a Petrol account row defaults to the petrol tag');
  assert.equal(result.rows[2].targetAccount, 'Petrol');
  assert.equal(result.rows[2].accountSource, 'manual');
  assert.equal(result.rows[3].category, undefined);
  // The input is not changed: the grid is replaced, never edited in place.
  assert.equal(rows[0].category, undefined);
});

test('the monthly picture averages the months present and ignores what cannot be added', () => {
  const rows = [
    row({ id: '1', date: '2026-09-03', type: 'Income', amountPence: 200_000 }),
    row({ id: '2', date: '2026-10-03', type: 'Income', amountPence: 200_000 }),
    row({ id: '3', date: '2026-09-12', category: 'Food', amountPence: 10_000 }),
    row({ id: '4', date: '2026-10-12', category: 'Food', amountPence: 20_000 }),
    row({ id: '5', date: '2026-10-20', category: 'Transport', amountPence: 6_000 }),
    row({ id: '6', date: '2026-10-21', category: 'Food', amountPence: 99_999, duplicateWith: 'existing', add: false }),
    row({ id: '7', date: '2026-10-22', category: 'Food', amountPence: 50_000, outOfWindow: true }),
    row({ id: '8', date: '2026-09-30', category: '', amountPence: 2_000 }),
  ];
  const picture = monthlyPicture(rows);
  assert.equal(picture.months, 2);
  assert.equal(picture.incomePence, 200_000);
  // £100 + £200 + £60 + £20 of spending over two months.
  assert.equal(picture.spendPence, 19_000);
  assert.deepEqual(picture.byCategory, [
    { category: 'Food', monthlyPence: 15_000 },
    { category: 'Transport', monthlyPence: 3_000 },
    { category: 'Uncategorised', monthlyPence: 1_000 },
  ]);
});

test('an empty grid reports no months rather than dividing by nothing', () => {
  const picture = monthlyPicture([]);
  assert.equal(picture.months, 0);
  assert.equal(picture.incomePence, 0);
  assert.equal(picture.spendPence, 0);
  assert.deepEqual(picture.byCategory, []);
});
