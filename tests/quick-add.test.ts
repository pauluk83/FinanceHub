import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanQuickAdd, onQuickAdd, queueQuickAdd, takeQuickAdd } from '../app/src/quickAdd.ts';

test('a quick add draft is queued once and reaches an open form', () => {
  const seen: string[] = [];
  const off = onQuickAdd((draft) => seen.push(String(draft.comments)));

  queueQuickAdd({ amount: '4.20', comments: 'Coffee' });
  assert.deepEqual(seen, ['Coffee'], 'the open form gets the draft immediately');

  assert.equal(takeQuickAdd()?.amount, '4.20');
  assert.equal(takeQuickAdd(), null, 'the queue empties so a remount cannot reopen the form');

  off();
  queueQuickAdd({ comments: 'Later' });
  assert.deepEqual(seen, ['Coffee'], 'an unsubscribed form is not called again');
});

test('a link only fills fields the form can trust', () => {
  const accounts = ['Current', 'Savings'];
  assert.deepEqual(
    cleanQuickAdd(
      { amount: '£4.20', comments: '  Coffee\n at  the station  ', date: '2026-12-03', account: 'Current', type: 'Expense' },
      accounts,
    ),
    { amount: '4.20', comments: 'Coffee at the station', date: '2026-12-03', account: 'Current', type: 'Expense' },
  );
});

test('a link cannot inject an unknown account, type, date or amount', () => {
  const accounts = ['Current'];
  assert.deepEqual(
    cleanQuickAdd({ account: 'Not an account', type: 'Transfer', date: '2026-13-45', amount: 'abc' }, accounts),
    {},
  );
  assert.deepEqual(cleanQuickAdd({ amount: '0' }, accounts), {}, 'a zero amount is not a transaction');
  assert.deepEqual(cleanQuickAdd({ amount: '1.234' }, accounts), {}, 'three decimals are refused rather than rounded');
  assert.equal(cleanQuickAdd({ comments: 'x'.repeat(400) }, accounts).comments?.length, 140);
});
