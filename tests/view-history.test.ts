import test from 'node:test';
import assert from 'node:assert/strict';
import { pushViewHistory } from '../app/src/viewHistory.ts';

test('Back returns to the section just left, not the one just opened', () => {
  let history: string[] = [];
  history = pushViewHistory(history, 'dashboard', 'bills');
  history = pushViewHistory(history, 'bills', 'accounts');

  assert.deepEqual(history, ['dashboard', 'bills']);
  assert.equal(history.at(-1), 'bills', 'one press of Back leaves Accounts');
});

test('opening the section already on screen adds no Back step', () => {
  assert.deepEqual(pushViewHistory(['dashboard'], 'bills', 'bills'), ['dashboard']);
});

test('the Back stack keeps the most recent moves and never grows without bound', () => {
  const long = Array.from({ length: 30 }, (_, index) => `view-${index}`);
  const next = pushViewHistory(long, 'view-30', 'view-31');

  assert.equal(next.length, 30);
  assert.equal(next[0], 'view-1');
  assert.equal(next.at(-1), 'view-30');
});
