import test from 'node:test';
import assert from 'node:assert/strict';
import type { Dataset, Tx } from '../core/engine.ts';
import {
  AUDIT_LIMIT,
  appendAudit,
  auditEntries,
  auditFieldChanges,
  deletedRecords,
  deletedTransactions,
  diffRecords,
  recordHistory,
  revertAuditEntry,
} from '../core/audit.ts';

const TX: Tx = {
  row: 1,
  date: '2026-11-09',
  account: 'Current',
  type: 'Expense',
  amountPence: 1250,
  comments: 'Coffee',
  status: '',
  budgetTreatment: '',
};

function base(): Dataset {
  return {
    settings: {
      targetYear: 2026,
      startMonth: 1,
      monthsInYear: 12,
      currency: '£',
      asOfDate: '2026-11-09',
      lockCutoff: '2026-11-01',
      anchorDate: '2026-11-09',
      primaryAccount: 'Current',
    },
    accounts: [{ name: 'Current', targetPence: 0, openingPence: 0, sortOrder: 1, active: true }],
    people: [],
    cards: [],
    bills: [],
    billChanges: [],
    transactions: [structuredClone(TX)],
    incomeSchedules: { pip: [], uc: [] },
    providers: {},
    monthLocks: {},
    audit: [],
  };
}

const at = '2026-11-09T12:00:00.000Z';

test('a new transaction is recorded with its full record and can be reverted', () => {
  const before = base();
  const after = structuredClone(before);
  after.transactions.push({ ...structuredClone(TX), row: 2, amountPence: 2500, comments: 'Lunch' });

  const entries = diffRecords(before, after, at);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].section, 'transactions');
  assert.equal(entries[0].action, 'create');
  assert.equal(entries[0].before, null);
  assert.equal(entries[0].after?.amountPence, 2500);

  const dataset = structuredClone(after);
  appendAudit(dataset, entries);
  assert.equal(recordHistory(dataset, 'transactions', '2').length, 1);
  const result = revertAuditEntry(dataset, entries[0].id, at);
  assert.equal(result.ok, true);
  assert.equal(dataset.transactions.length, 1);
  assert.ok(auditEntries(dataset)[0].revertedAt);
});

test('an edit records only the changed fields and reverts the previous value', () => {
  const before = base();
  const after = structuredClone(before);
  after.transactions[0].amountPence = 2000;
  after.transactions[0].comments = 'Coffee and cake';

  const entries = diffRecords(before, after, at);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].action, 'update');
  assert.deepEqual(auditFieldChanges(entries[0]).map((change) => change.field).sort(), ['amountPence', 'comments']);

  const dataset = structuredClone(after);
  appendAudit(dataset, entries);
  assert.equal(revertAuditEntry(dataset, entries[0].id, at).ok, true);
  assert.equal(dataset.transactions[0].amountPence, 1250);
  assert.equal(dataset.transactions[0].comments, 'Coffee');
});

test('a deleted transaction enters the trash and can be restored', () => {
  const before = base();
  const after = structuredClone(before);
  after.transactions = [];

  const entries = diffRecords(before, after, at);
  assert.equal(entries[0].action, 'delete');
  assert.equal(entries[0].after, null);

  const dataset = structuredClone(after);
  appendAudit(dataset, entries);
  assert.equal(deletedTransactions(dataset).length, 1);
  const result = revertAuditEntry(dataset, entries[0].id, at);
  assert.equal(result.ok, true);
  assert.equal(dataset.transactions.length, 1);
  assert.equal(dataset.transactions[0].row, 1);
  assert.equal(deletedTransactions(dataset).length, 0);
  assert.ok(auditEntries(dataset)[0].restoredAt);
});

test('generated bill rows do not flood the audit history', () => {
  const before = base();
  const after = structuredClone(before);
  after.transactions.push({ ...structuredClone(TX), row: 2, autoBill: true, billKey: 'Rent:2026-11' });
  assert.equal(diffRecords(before, after, at).length, 0);
});

test('account edits use the same per-record audit path', () => {
  const before = base();
  const after = structuredClone(before);
  after.accounts[0].targetPence = 50000;
  const entries = diffRecords(before, after, at);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].section, 'accounts');
  assert.equal(entries[0].action, 'update');
  assert.equal(entries[0].label, 'Current');
});

test('a restore never overwrites a transaction that already uses the old row', () => {
  const before = base();
  const after = structuredClone(before);
  after.transactions = [];
  const entries = diffRecords(before, after, at);
  const dataset = structuredClone(after);
  dataset.transactions.push({ ...structuredClone(TX), row: 1, comments: 'New occupant' });
  appendAudit(dataset, entries);
  assert.equal(revertAuditEntry(dataset, entries[0].id, at).ok, true);
  assert.equal(dataset.transactions.length, 2);
  assert.equal(dataset.transactions.find((transaction) => transaction.comments === 'Coffee')?.row, 2);
});

test('both legs of a deleted transfer are restored atomically', () => {
  const before = base();
  before.transactions.push(
    { ...structuredClone(TX), row: 2, account: 'Current', type: 'Expense', amountPence: 5000, comments: 'Move', budgetTreatment: 'Transfer' },
    { ...structuredClone(TX), row: 3, account: 'Savings', type: 'Income', amountPence: 5000, comments: 'Move', budgetTreatment: 'Transfer' },
  );
  const after = structuredClone(before);
  after.transactions = after.transactions.filter((transaction) => transaction.budgetTreatment !== 'Transfer');

  const entries = diffRecords(before, after, at);
  assert.equal(entries.length, 2);
  assert.ok(entries[0].groupId);
  assert.equal(entries[0].groupId, entries[1].groupId);

  const dataset = structuredClone(after);
  appendAudit(dataset, entries);
  assert.equal(deletedTransactions(dataset).length, 2);
  assert.equal(revertAuditEntry(dataset, entries[0].id, at).ok, true);
  assert.equal(dataset.transactions.filter((transaction) => transaction.budgetTreatment === 'Transfer').length, 2);
  assert.equal(deletedTransactions(dataset).length, 0);
});

test('deleted accounts, people, cards and bills wait in one list and restore', () => {
  const before = base();
  before.accounts.push({ name: 'Old account', targetPence: 0, openingPence: 0, sortOrder: 2, active: true });
  before.people = [{ shortName: 'Sam', fullName: 'Sam Test' } as unknown as Dataset['people'][number]];
  before.cards = [{ name: 'Old card', limitPence: 1000, openingPence: 0, sortOrder: 1, active: true }];
  before.bills = [{
    name: 'Old bill', amountPence: 500, dueDay: 3, linkedSheet: '', frequency: 'Monthly',
    latestBalancePence: 0, latestPaymentPence: 0, sortOrder: 1, active: true,
    effectiveFrom: '', paymentMethod: 'Direct Debit', baseAmountPence: 500, baseDueDay: 3,
  }];
  const after = structuredClone(before);
  after.accounts = after.accounts.filter((account) => account.name !== 'Old account');
  after.people = [];
  after.cards = [];
  after.bills = [];

  const entries = diffRecords(before, after, at);
  assert.deepEqual(entries.map((entry) => entry.section).sort(), ['accounts', 'bills', 'cards', 'people']);

  const dataset = structuredClone(after);
  appendAudit(dataset, entries);
  assert.equal(deletedRecords(dataset).length, 4, 'every delete is listed, not just transactions');

  for (const entry of entries) {
    assert.equal(revertAuditEntry(dataset, entry.id, at).ok, true, `${entry.section} restores`);
  }
  assert.equal(dataset.accounts.some((account) => account.name === 'Old account'), true);
  assert.equal(dataset.people.some((person) => person.shortName === 'Sam'), true);
  assert.equal(dataset.cards.some((card) => card.name === 'Old card'), true);
  assert.equal(dataset.bills.some((bill) => bill.name === 'Old bill'), true);
  assert.equal(deletedRecords(dataset).length, 0);
});

test('restoring a removed account moves its ledger rows back', () => {
  const before = base();
  before.accounts.push({ name: 'Old', targetPence: 0, openingPence: 0, sortOrder: 2, active: true });
  before.accounts.push({ name: 'Savings', targetPence: 0, openingPence: 0, sortOrder: 3, active: true });
  before.transactions[0].account = 'Old';
  before.transactions.push({ ...structuredClone(TX), row: 2, account: 'Old', comments: 'Bus' });
  before.transactions.push({ ...structuredClone(TX), row: 3, account: 'Old', comments: 'Moved on' });

  const after = structuredClone(before);
  after.accounts = after.accounts.filter((account) => account.name !== 'Old');
  after.transactions.forEach((transaction) => { if (transaction.account === 'Old') transaction.account = 'Current'; });

  const entries = diffRecords(before, after, at);
  const accountEntry = entries.find((entry) => entry.section === 'accounts');
  assert.ok(accountEntry, 'the removal is recorded as an account delete');

  const dataset = structuredClone(after);
  appendAudit(dataset, entries);
  // Row 3 has been put on another account since the removal; the restore must not drag it back.
  dataset.transactions.find((transaction) => transaction.row === 3)!.account = 'Savings';

  const result = revertAuditEntry(dataset, accountEntry.id, at);
  assert.equal(result.ok, true);
  assert.match(result.message, /moved 2 ledger rows back/);
  assert.equal(dataset.accounts.some((account) => account.name === 'Old'), true, 'the account is back');
  assert.equal(dataset.transactions.find((transaction) => transaction.row === 1)?.account, 'Old');
  assert.equal(dataset.transactions.find((transaction) => transaction.row === 2)?.account, 'Old');
  assert.equal(dataset.transactions.find((transaction) => transaction.row === 3)?.account, 'Savings', 'a later move stands');
  assert.equal(dataset.transactions.length, 3, 'no row is duplicated');
});

test('restoring an account with no moved rows keeps its plain message', () => {
  const before = base();
  before.accounts.push({ name: 'Empty', targetPence: 0, openingPence: 0, sortOrder: 2, active: true });
  const after = structuredClone(before);
  after.accounts = after.accounts.filter((account) => account.name !== 'Empty');
  const entries = diffRecords(before, after, at);
  const dataset = structuredClone(after);
  appendAudit(dataset, entries);

  const result = revertAuditEntry(dataset, entries[0].id, at);
  assert.equal(result.ok, true);
  assert.equal(result.message, 'Restored Empty.');
});

test('a restored account says plainly when the audit history lost its moves', () => {
  const before = base();
  before.accounts.push({ name: 'Old', targetPence: 0, openingPence: 0, sortOrder: 2, active: true });
  const after = structuredClone(before);
  after.accounts = after.accounts.filter((account) => account.name !== 'Old');
  const entries = diffRecords(before, after, at);
  const accountEntry = entries[0];

  const dataset = structuredClone(after);
  const filler: typeof entries = Array.from({ length: AUDIT_LIMIT - 1 }, (_, index) => ({
    id: `audit_filler_${index}`,
    at,
    section: 'transactions' as const,
    action: 'update' as const,
    key: String(index + 10),
    label: `Row ${index + 10}`,
    before: { row: index + 10, account: 'Current', amountPence: 100 },
    after: { row: index + 10, account: 'Current', amountPence: 200 },
  }));
  dataset.audit = [accountEntry, ...filler];
  assert.equal(auditEntries(dataset).length, AUDIT_LIMIT, 'the history is at its cap');

  const result = revertAuditEntry(dataset, accountEntry.id, at);
  assert.equal(result.ok, true);
  assert.match(result.message, /could not be traced back because the audit history no longer holds the account moves/);
});

test('moves that are traced still warn when the history is full', () => {
  const before = base();
  before.accounts.push({ name: 'Old', targetPence: 0, openingPence: 0, sortOrder: 2, active: true });
  before.transactions[0].account = 'Old';
  const after = structuredClone(before);
  after.accounts = after.accounts.filter((account) => account.name !== 'Old');
  after.transactions[0].account = 'Current';
  const entries = diffRecords(before, after, at);
  const accountEntry = entries.find((entry) => entry.section === 'accounts')!;

  const dataset = structuredClone(after);
  const filler: typeof entries = Array.from({ length: AUDIT_LIMIT - 2 }, (_, index) => ({
    id: `audit_filler_${index}`,
    at,
    section: 'cards' as const,
    action: 'update' as const,
    key: `Card ${index}`,
    label: `Card ${index}`,
    before: { name: `Card ${index}`, limitPence: 100 },
    after: { name: `Card ${index}`, limitPence: 200 },
  }));
  dataset.audit = [accountEntry, ...entries.filter((entry) => entry !== accountEntry), ...filler];
  assert.equal(auditEntries(dataset).length, AUDIT_LIMIT, 'the history is at its cap');

  const result = revertAuditEntry(dataset, accountEntry.id, at);
  assert.equal(result.ok, true);
  assert.match(result.message, /moved 1 ledger row back/);
  assert.match(result.message, /Older moves may have been left on their account/);
});
