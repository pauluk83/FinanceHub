import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isScheduledBenefitRow } from '../core/importFlags.ts';

const benefit = (description: string, type = 'Income') => isScheduledBenefitRow({ description, type });

test('PIP and Universal Credit rows are recognised by the words the bank uses', () => {
  assert.equal(benefit('DWP PIP 2026'), true);
  assert.equal(benefit('PIP PAYMENT'), true);
  assert.equal(benefit('Personal Independence Payment'), true);
  assert.equal(benefit('DWP UC'), true);
  assert.equal(benefit('Universal Credit'), true);
});

test('only income can be a scheduled benefit, and lookalikes are left alone', () => {
  assert.equal(benefit('DWP PIP', 'Expense'), false);
  assert.equal(benefit('Piping hot coffee'), false, 'a word that merely starts with pip is not PIP');
  assert.equal(benefit('Tesco store'), false);
  assert.equal(benefit('Uckfield train'), false, 'uc inside a word is not Universal Credit');
  assert.equal(benefit('Starling'), false);
});

test('the import review starts PIP and UC rows unticked', () => {
  const importView = readFileSync(new URL('../app/src/views/tools/import.tsx', import.meta.url), 'utf8');
  assert.match(importView, /isScheduledBenefitRow/);
  assert.match(importView, /add: flags\[index\] === null && !candidate\.outOfWindow && !benefit/);
  assert.match(importView, /PIP\/UC scheduled/);
});