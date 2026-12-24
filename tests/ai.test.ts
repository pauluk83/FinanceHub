import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildEngine, lockCutoffFor, type Dataset } from '../core/engine.ts';
import { storedPayments } from '../core/incomePlan.ts';
import {
  applyAiAction,
  budgetSnapshot,
  describeAiAction,
  parseAssistantReply,
  type AiAction,
} from '../app/src/ai.ts';

const seed = JSON.parse(readFileSync(new URL('../data/workbook.json', import.meta.url), 'utf8')) as Dataset;
const clone = () => structuredClone(seed);
const apply = (ds: Dataset, action: AiAction) => applyAiAction(ds, action, ds.settings.asOfDate);

test('a JSON reply keeps its text and valid actions', () => {
  const parsed = parseAssistantReply(JSON.stringify({
    reply: 'Here you go.',
    actions: [
      { type: 'add', entity: 'holiday', fields: { event: 'Test trip', start: '2026-12-22' } },
      { type: 'update', entity: 'bill', match: { name: 'Rent' }, fields: { dueDay: 1 } },
      { type: 'delete', entity: 'holiday', match: { event: 'Test trip', start: '2026-12-22' } },
      { type: 'delete', entity: 'bill', match: {} },
      { type: 'add', entity: 'settings', fields: { asOfDate: '2026-12-01' } },
      { type: 'add', entity: 'spaceship', fields: { name: 'X' } },
      { type: 'add_bill', name: 'Water', amountPence: 3450, dueDay: 12 },
    ],
  }));

  assert.equal(parsed.reply, 'Here you go.');
  assert.deepEqual(parsed.actions.map((action) => `${action.type}:${action.entity}`), [
    'add:holiday',
    'update:bill',
    'delete:holiday',
  ]);
});

test('a fenced or plain answer still reaches the chat', () => {
  const fenced = parseAssistantReply('```json\n{"reply":"£12.00 left","actions":[]}\n```');
  assert.equal(fenced.reply, '£12.00 left');

  const plain = parseAssistantReply('The Current balance is £61.16.');
  assert.equal(plain.reply, 'The Current balance is £61.16.');
  assert.deepEqual(plain.actions, []);
});

test('the snapshot carries the whole budget, including holidays, and never a key', () => {
  const ds = clone();
  ds.holidays = ds.holidays ?? {};
  ds.holidays['2026'] = [...(ds.holidays['2026'] ?? []), {
    event: 'Attachment test',
    start: '2026-08-01',
    end: '2026-08-02',
    nights: 1,
    totalPence: 1000,
    attachment: { name: 'ticket.pdf', mime: 'application/pdf', size: 1234, data: 'data:application/pdf;base64,QUJDRA==' },
  }];
  const engine = buildEngine(ds);
  const snapshot = budgetSnapshot(ds, engine, ds.settings.targetYear, 11) as any;
  const text = JSON.stringify(snapshot);

  assert.ok(snapshot.bills.length > 0);
  assert.ok(snapshot.view.accounts.length > 0);
  assert.equal(typeof snapshot.safeToSpend.availablePence, 'number');
  assert.ok(snapshot.forecast);
  assert.ok(Array.isArray(snapshot.forecast.months));
  assert.ok(snapshot.holidays['2026'].length > 0, 'holidays are in the snapshot');
  const holiday = snapshot.holidays['2026'].find((row: any) => row.event === 'Unity - Mum');
  assert.ok(holiday, 'a real holiday trip reaches the model');
  assert.equal(holiday.start, '2026-03-23');
  assert.ok(holiday.totalPence > 0);
  const attached = snapshot.holidays['2026'].find((row: any) => row.event === 'Attachment test');
  assert.equal(attached.attachment.name, 'ticket.pdf');
  assert.equal(attached.attachment.data, undefined, 'the attachment file itself is never sent');
  assert.doesNotMatch(text, /data:application/);
  assert.equal(snapshot.transactions.length, ds.transactions.length, 'every transaction row is available');
  assert.equal(snapshot.transactions[0].row, ds.transactions[0].row);
  assert.equal(snapshot.transactions[0].amountPence, ds.transactions[0].amountPence);
  assert.ok(snapshot.providers.water, 'provider records are readable');
  assert.equal(snapshot.settings.asOfDate, ds.settings.asOfDate);
  assert.deepEqual(snapshot.monthLocks, ds.monthLocks ?? {});
  assert.ok(Array.isArray(snapshot.expiries));
  assert.ok(Array.isArray(snapshot.assets));
  assert.ok(snapshot.incomePayments.length > 0, 'PIP and UC payments are listed');
  assert.ok(snapshot.incomeSchedules.pip.length > 0);
  assert.ok(snapshot.spendingCapPresets.some((preset: any) => preset.id === 'food'));
  assert.equal(typeof snapshot.today, 'string');
  assert.ok(text.length < 500_000, 'the snapshot stays inside the AI request limit');
  assert.doesNotMatch(text, /sk-or|apiKey|password|cr_live_/i);
});

test('holidays and cost lines can be added, changed and removed', () => {
  const ds = clone();
  const before = (ds.holidays?.['2026'] ?? []).length;

  const added = apply(ds, {
    type: 'add', entity: 'holiday',
    fields: { event: 'Center Parcs', start: '2026-12-22', end: '2026-12-29', totalPence: 45_000, notes: 'Family trip', ref: 'CP1' },
  });
  assert.equal(added.ok, true);
  assert.match(String(added.label), /Center Parcs added to Holidays/);
  const trip = ds.holidays!['2026'].find((row: any) => row.event === 'Center Parcs') as any;
  assert.equal(trip.nights, 7);
  assert.equal(trip.totalPence, 45_000);
  assert.equal(trip.paid, '✓ Paid');

  const cost = apply(ds, {
    type: 'add', entity: 'holiday',
    fields: { event: 'Airport parking', start: '2026-12-22', end: '2026-12-29', costLine: true, totalPence: 3_500 },
  });
  assert.equal(cost.ok, true);
  const parking = ds.holidays!['2026'].find((row: any) => row.event === 'Airport parking') as any;
  assert.equal(parking.nights, '-');

  const moved = apply(ds, {
    type: 'update', entity: 'holiday',
    match: { event: 'Center Parcs', start: '2026-12-22' },
    fields: { end: '2026-12-30', notes: 'One more night' },
  });
  assert.equal(moved.ok, true);
  assert.equal(trip.end, '2026-12-30');
  assert.equal(trip.nights, 8, 'nights follow the dates');
  assert.equal(trip.notes, 'One more night');
  assert.equal(parking.start, '2026-12-22');
  assert.equal(parking.end, '2026-12-30', 'the cost line moves with its trip');
  assert.equal(parking.nights, '-');

  const costEdit = apply(ds, {
    type: 'update', entity: 'holiday',
    match: { event: 'Airport parking', start: '2026-12-22' },
    fields: { totalPence: 4_000, paid: 'Unpaid' },
  });
  assert.equal(costEdit.ok, true);
  assert.equal(parking.totalPence, 4_000);
  assert.equal(parking.paid, 'Unpaid');

  // Moving the start date into another year moves the row to that year's bucket.
  const nextYear = apply(ds, {
    type: 'update', entity: 'holiday',
    match: { event: 'Center Parcs', start: '2026-12-22' },
    fields: { start: '2027-01-05', end: '2027-01-12' },
  });
  assert.equal(nextYear.ok, true);
  assert.ok((ds.holidays!['2027'] ?? []).some((row: any) => row.event === 'Center Parcs' && row.start === '2027-01-05' && row.end === '2027-01-12'));
  assert.ok(!(ds.holidays!['2026'] ?? []).some((row: any) => row.event === 'Center Parcs'));
  assert.ok((ds.holidays!['2027'] ?? []).some((row: any) => row.event === 'Airport parking' && row.start === '2027-01-05' && row.end === '2027-01-12' && row.nights === '-'));
  assert.ok(!(ds.holidays!['2026'] ?? []).some((row: any) => row.event === 'Airport parking'), 'the cost line moves year with its trip');

  const removedCost = apply(ds, { type: 'delete', entity: 'holiday', match: { event: 'Airport parking', start: '2027-01-05' } });
  assert.equal(removedCost.ok, true);
  assert.ok(!(ds.holidays!['2027'] ?? []).some((row: any) => row.event === 'Airport parking'));

  const removedTrip = apply(ds, { type: 'delete', entity: 'holiday', match: { event: 'Center Parcs', start: '2027-01-05' } });
  assert.equal(removedTrip.ok, true);
  assert.ok(!(ds.holidays!['2027'] ?? []).some((row: any) => row.event === 'Center Parcs'));
  assert.equal((ds.holidays!['2026'] ?? []).length, before, 'the original holidays are untouched');
});

test('a holiday change is refused when the record or dates do not work', () => {
  const ds = clone();
  const missing = apply(ds, { type: 'delete', entity: 'holiday', match: { event: 'Nowhere', start: '2026-12-22' } });
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /No holiday called/);

  const backwards = apply(ds, {
    type: 'add', entity: 'holiday',
    fields: { event: 'Bad dates', start: '2026-12-29', end: '2026-12-22' },
  });
  assert.equal(backwards.ok, false);
  assert.match(String(backwards.error), /end date cannot be before the start date/);

  const badDate = apply(ds, { type: 'update', entity: 'holiday', match: { event: 'Unity - Mum', start: '2026-03-23' }, fields: { start: '23/03/2026' } });
  assert.equal(badDate.ok, false);
  assert.match(String(badDate.error), /YYYY-MM-DD/);
});

test('bills can be added, changed and deleted', () => {
  const ds = clone();
  const before = ds.bills.length;

  const added = apply(ds, { type: 'add', entity: 'bill', fields: { name: 'AI water', amountPence: 3_450, dueDay: 12, account: 'Starling' } });
  assert.equal(added.ok, true);
  assert.match(String(added.label), /AI water added to Bills/);
  assert.equal(ds.bills.length, before + 1);
  const bill = ds.bills[ds.bills.length - 1];
  assert.equal(bill.amountPence, 3_450);
  assert.equal(bill.baseAmountPence, 3_450);
  assert.equal(bill.account, 'Starling');

  const duplicate = apply(ds, { type: 'add', entity: 'bill', fields: { name: 'AI water', amountPence: 100, dueDay: 1 } });
  assert.equal(duplicate.ok, false);
  assert.match(String(duplicate.error), /already exists/);

  const updated = apply(ds, { type: 'update', entity: 'bill', match: { name: 'AI water' }, fields: { dueDay: 13, amountPence: 4_000 } });
  assert.equal(updated.ok, true);
  const stored = ds.bills.find((entry) => entry.name === 'AI water')!;
  assert.equal(stored.dueDay, 13);
  assert.equal(stored.baseDueDay, 13);
  assert.equal(stored.baseAmountPence, 4_000);

  const badAccount = apply(ds, { type: 'update', entity: 'bill', match: { name: 'AI water' }, fields: { account: 'Nowhere Bank' } });
  assert.equal(badAccount.ok, false);
  assert.match(String(badAccount.error), /No bank account called/);

  const removed = apply(ds, { type: 'delete', entity: 'bill', match: { name: 'AI water' } });
  assert.equal(removed.ok, true);
  assert.equal(ds.bills.length, before);

  // Renaming a bill carries its dated changes with it.
  const rename = apply(ds, { type: 'update', entity: 'bill', match: { name: 'PureGym' }, fields: { name: 'Gym' } });
  assert.equal(rename.ok, true);
  assert.ok(ds.bills.some((entry) => entry.name === 'Gym'));
  assert.ok((ds.billChanges ?? []).every((change) => change.bill !== 'PureGym'));

  // A provider-linked bill changes through its plan, so the forecast follows it.
  const waterBill = ds.bills.find((entry) => entry.linkedSheet === 'Water')!;
  const planEdit = apply(ds, { type: 'update', entity: 'bill', match: { name: waterBill.name }, fields: { amountPence: 3_999 } });
  assert.equal(planEdit.ok, true);
  assert.match(String(planEdit.label), /Water plan amount £39\.99 from 2026-11/);
  assert.equal(buildEngine(ds).billAmount(waterBill, 2027, 3), 3_999, 'the Water plan and its bill now use the new amount');
});

test('transactions can be added, changed and deleted', () => {
  const ds = clone();
  const before = ds.transactions.length;
  const account = ds.accounts[1]?.name ?? ds.accounts[0].name;

  const added = apply(ds, {
    type: 'add', entity: 'transaction',
    fields: { date: '2026-11-20', account, kind: 'Expense', description: 'AI test shop', amountPence: 525, category: 'Food', tags: 'treat' },
  });
  assert.equal(added.ok, true);
  assert.match(String(added.label), /added to Transactions/);
  assert.equal(ds.transactions.length, before + 1);
  const row = ds.transactions[ds.transactions.length - 1];
  assert.equal(row.amountPence, 525);
  assert.equal(row.type, 'Expense');
  assert.equal(row.comments, 'AI test shop');
  assert.deepEqual(row.tags, ['treat']);

  const changed = apply(ds, {
    type: 'update', entity: 'transaction', match: { row: row.row },
    fields: { date: '2026-11-21', amountPence: 625, comments: 'AI test shop corrected', cleared: true },
  });
  assert.equal(changed.ok, true);
  assert.equal(row.date, '2026-11-21');
  assert.equal(row.amountPence, 625);
  assert.equal(row.comments, 'AI test shop corrected');
  assert.equal(row.cleared, true);

  const badType = apply(ds, { type: 'update', entity: 'transaction', match: { row: row.row }, fields: { type: 'Transfer' } });
  assert.equal(badType.ok, false);
  assert.match(String(badType.error), /Income or Expense/);

  const removed = apply(ds, { type: 'delete', entity: 'transaction', match: { row: row.row } });
  assert.equal(removed.ok, true);
  assert.equal(ds.transactions.length, before);
});

test('generated bill rows and linked transfer rows keep their rules', () => {
  const ds = clone();
  const from = ds.accounts[1]?.name ?? ds.accounts[0].name;
  const to = ds.accounts.find((entry) => entry.name !== from)?.name ?? 'Other';
  ds.transactions.push(
    { row: 9001, date: '2026-11-20', account: from, type: 'Expense', amountPence: 5_000, comments: 'Move', status: '', budgetTreatment: 'Transfer' },
    { row: 9002, date: '2026-11-20', account: to, type: 'Income', amountPence: 5_000, comments: 'Move', status: '', budgetTreatment: 'Transfer' },
    { row: 9003, date: '2026-11-21', account: from, type: 'Expense', amountPence: 1_000, comments: 'Rent', status: 'Auto', budgetTreatment: 'Bill', autoBill: true, billKey: 'Rent|2026-11' },
  );

  const generatedEdit = apply(ds, { type: 'update', entity: 'transaction', match: { row: 9003 }, fields: { amountPence: 2_000 } });
  assert.equal(generatedEdit.ok, false);
  assert.match(String(generatedEdit.error), /Generated bill rows cannot be edited/);
  const generatedDelete = apply(ds, { type: 'delete', entity: 'transaction', match: { row: 9003 } });
  assert.equal(generatedDelete.ok, false);
  assert.ok(ds.transactions.some((tx) => tx.row === 9003));

  const pairMove = apply(ds, { type: 'update', entity: 'transaction', match: { row: 9001 }, fields: { date: '2026-11-22', amountPence: 5_500 } });
  assert.equal(pairMove.ok, true);
  const legA = ds.transactions.find((tx) => tx.row === 9001)!;
  const legB = ds.transactions.find((tx) => tx.row === 9002)!;
  assert.equal(legA.date, '2026-11-22');
  assert.equal(legB.date, '2026-11-22');
  assert.equal(legA.amountPence, 5_500);
  assert.equal(legB.amountPence, 5_500);

  const pairAccount = apply(ds, { type: 'update', entity: 'transaction', match: { row: 9001 }, fields: { account: to } });
  assert.equal(pairAccount.ok, false);
  assert.match(String(pairAccount.error), /linked to its transfer pair/);

  const pairDelete = apply(ds, { type: 'delete', entity: 'transaction', match: { row: 9002 } });
  assert.equal(pairDelete.ok, true);
  assert.ok(!ds.transactions.some((tx) => tx.row === 9001 || tx.row === 9002), 'both legs of the transfer are removed');
  assert.ok(ds.transactions.some((tx) => tx.row === 9003));
});

test('budget settings, including the As-Of date, can be changed', () => {
  const ds = clone();
  const result = apply(ds, { type: 'update', entity: 'settings', fields: { asOfDate: '2026-12-24', primaryAccount: 'Starling' } });
  assert.equal(result.ok, true);
  assert.equal(ds.settings.asOfDate, '2026-12-24');
  assert.equal(ds.settings.lockCutoff, lockCutoffFor('2026-12-24'));
  assert.equal(ds.settings.primaryAccount, 'Starling');

  const badDate = apply(ds, { type: 'update', entity: 'settings', fields: { asOfDate: '2026-13-40' } });
  assert.equal(badDate.ok, false);
  assert.match(String(badDate.error), /YYYY-MM-DD/);

  const badAccount = apply(ds, { type: 'update', entity: 'settings', fields: { primaryAccount: 'Missing Bank' } });
  assert.equal(badAccount.ok, false);
  assert.match(String(badAccount.error), /No bank account called/);

  const badField = apply(ds, { type: 'update', entity: 'settings', fields: { favourites: true } });
  assert.equal(badField.ok, false);
  assert.match(String(badField.error), /has no field/);
});

test('accounts, people and cards can be added, renamed and removed', () => {
  const ds = clone();
  const added = apply(ds, { type: 'add', entity: 'account', fields: { name: 'Temp Account', openingPence: 1_200 } });
  assert.equal(added.ok, true);
  const temp = ds.accounts.find((entry) => entry.name === 'Temp Account')!;
  assert.equal(temp.openingPence, 1_200);
  ds.transactions.push({ row: 9101, date: '2026-11-20', account: 'Temp Account', type: 'Expense', amountPence: 100, comments: 'Temp', status: '', budgetTreatment: '' });

  const renamed = apply(ds, { type: 'update', entity: 'account', match: { name: 'Temp Account' }, fields: { name: 'Renamed Account' } });
  assert.equal(renamed.ok, true);
  assert.equal(temp.name, 'Renamed Account');
  assert.equal(ds.transactions.find((tx) => tx.row === 9101)!.account, 'Renamed Account');

  const removed = apply(ds, { type: 'delete', entity: 'account', match: { name: 'Renamed Account' } });
  assert.equal(removed.ok, true);
  assert.ok(!ds.accounts.some((entry) => entry.name === 'Renamed Account'));
  const movedTo = ds.settings.primaryAccount || ds.accounts[0].name;
  assert.equal(ds.transactions.find((tx) => tx.row === 9101)!.account, movedTo, 'the ledger rows move to the main account');

  const collides = apply(ds, { type: 'add', entity: 'account', fields: { name: 'Starling' } });
  assert.equal(collides.ok, false);
  assert.match(String(collides.error), /already used/);

  const person = apply(ds, { type: 'add', entity: 'person', fields: { shortName: 'Sam', fullName: 'Sam Test', openingPence: 0 } });
  assert.equal(person.ok, true);
  ds.transactions.push({ row: 9102, date: '2026-11-20', account: 'Sam', type: 'Expense', amountPence: 100, comments: 'Lent', status: '', budgetTreatment: '' });
  const personRename = apply(ds, { type: 'update', entity: 'person', match: { shortName: 'Sam' }, fields: { shortName: 'Sammy', trackOwed: true } });
  assert.equal(personRename.ok, true);
  assert.equal(ds.transactions.find((tx) => tx.row === 9102)!.account, 'Sammy');
  assert.equal(ds.people.find((entry) => entry.shortName === 'Sammy')!.trackOwed, true);
  const personDelete = apply(ds, { type: 'delete', entity: 'person', match: { shortName: 'Sammy' } });
  assert.equal(personDelete.ok, true);
  assert.ok(!ds.people.some((entry) => entry.shortName === 'Sammy'));

  const card = apply(ds, { type: 'add', entity: 'card', fields: { name: 'Test Card', limitPence: 50_000, openingPence: 1_000 } });
  assert.equal(card.ok, true);
  const cardEdit = apply(ds, { type: 'update', entity: 'card', match: { name: 'Test Card' }, fields: { limitPence: 75_000, active: false } });
  assert.equal(cardEdit.ok, true);
  const cardRecord = ds.cards.find((entry) => entry.name === 'Test Card')!;
  assert.equal(cardRecord.limitPence, 75_000);
  assert.equal(cardRecord.active, false);
  ds.transactions.push({ row: 9103, date: '2026-11-20', account: 'Test Card', type: 'Expense', amountPence: 100, comments: 'Card spend', status: '', budgetTreatment: '' });
  const usedCard = apply(ds, { type: 'delete', entity: 'card', match: { name: 'Test Card' } });
  assert.equal(usedCard.ok, false);
  assert.match(String(usedCard.error), /set active to false instead/);
});

test('savings, debts and assets can be added, changed and removed', () => {
  const ds = clone();
  const saving = apply(ds, { type: 'add', entity: 'saving', fields: { name: 'Test ISA', balancePence: 100_000, targetPence: 500_000, targetDate: '2027-04-05', monthlyContributionPence: 10_000 } });
  assert.equal(saving.ok, true);
  const savingRow = ds.savings!.find((entry) => entry.name === 'Test ISA')!;
  assert.equal(savingRow.balancePence, 100_000);
  assert.equal(savingRow.targetDate, '2027-04-05');
  const savingEdit = apply(ds, { type: 'update', entity: 'saving', match: { id: savingRow.id }, fields: { balancePence: 120_000, targetDate: null } });
  assert.equal(savingEdit.ok, true);
  assert.equal(savingRow.balancePence, 120_000);
  assert.equal(savingRow.targetDate, undefined);
  const savingDelete = apply(ds, { type: 'delete', entity: 'saving', match: { name: 'Test ISA' } });
  assert.equal(savingDelete.ok, true);
  assert.ok(!(ds.savings ?? []).some((entry) => entry.name === 'Test ISA'));

  const debt = apply(ds, { type: 'add', entity: 'debt', fields: { name: 'Test loan', creditor: 'Bank', balancePence: 50_000, monthlyPaymentPence: 5_000, dueDay: 15 } });
  assert.equal(debt.ok, true);
  const debtRow = ds.debts!.find((entry) => entry.name === 'Test loan')!;
  assert.equal(debtRow.monthlyPaymentPence, 5_000);
  const debtEdit = apply(ds, { type: 'update', entity: 'debt', match: { name: 'Test loan' }, fields: { balancePence: 45_000, dueDay: 20 } });
  assert.equal(debtEdit.ok, true);
  assert.equal(debtRow.balancePence, 45_000);
  assert.equal(debtRow.dueDay, 20);
  const debtDelete = apply(ds, { type: 'delete', entity: 'debt', match: { id: debtRow.id } });
  assert.equal(debtDelete.ok, true);

  const asset = apply(ds, { type: 'add', entity: 'asset', fields: { name: 'Car', kind: 'vehicle', valuePence: 500_000, ownershipPct: 50 } });
  assert.equal(asset.ok, true);
  const assetRow = ds.assets!.find((entry) => entry.name === 'Car')!;
  assert.equal(assetRow.kind, 'vehicle');
  assert.equal(assetRow.ownershipPct, 50);
  const assetEdit = apply(ds, { type: 'update', entity: 'asset', match: { name: 'Car' }, fields: { valuePence: 450_000, kind: 'other' } });
  assert.equal(assetEdit.ok, true);
  assert.equal(assetRow.valuePence, 450_000);
  assert.equal(assetRow.kind, 'other');
  const badKind = apply(ds, { type: 'update', entity: 'asset', match: { name: 'Car' }, fields: { kind: 'yacht' } });
  assert.equal(badKind.ok, false);
  assert.match(String(badKind.error), /property, vehicle, pension, investment, other/);
  const assetDelete = apply(ds, { type: 'delete', entity: 'asset', match: { id: assetRow.id } });
  assert.equal(assetDelete.ok, true);
});

test('PIP/UC payments and regular income can be changed', () => {
  const ds = clone();
  const first = storedPayments(ds, 'pip')[0];
  const date = first.date;

  const changed = apply(ds, { type: 'update', entity: 'income_payment', match: { scheme: 'pip', date }, fields: { amountPence: 12_345 } });
  assert.equal(changed.ok, true);
  assert.equal(storedPayments(ds, 'pip').find((payment) => payment.date === date)?.amountPence, 12_345);

  const moved = apply(ds, { type: 'update', entity: 'income_payment', match: { scheme: 'pip', date }, fields: { date: `${date.slice(0, 8)}28` === date ? `${date.slice(0, 8)}27` : `${date.slice(0, 8)}28` } });
  assert.equal(moved.ok, true);
  assert.ok(!storedPayments(ds, 'pip').some((payment) => payment.date === date), 'the old date is cleared');
  const movedPayment = storedPayments(ds, 'pip').find((payment) => payment.amountPence === 12_345 && payment.date.startsWith(date.slice(0, 7)));
  assert.ok(movedPayment, 'the payment moved to its new date');

  const deleted = apply(ds, { type: 'delete', entity: 'income_payment', match: { scheme: 'pip', date: movedPayment!.date } });
  assert.equal(deleted.ok, true);
  assert.ok(!storedPayments(ds, 'pip').some((payment) => payment.date === movedPayment!.date));

  const added = apply(ds, { type: 'add', entity: 'income_payment', fields: { scheme: 'uc', date: '2028-12-27', amountPence: 40_000 } });
  assert.equal(added.ok, true);
  assert.ok(storedPayments(ds, 'uc').some((payment) => payment.date === '2028-12-27' && payment.amountPence === 40_000));
  const tooLate = apply(ds, { type: 'add', entity: 'income_payment', fields: { scheme: 'pip', date: '2029-01-01', amountPence: 100 } });
  assert.equal(tooLate.ok, false);
  assert.match(String(tooLate.error), /2026, 2027 or 2028/);

  const missing = apply(ds, { type: 'delete', entity: 'income_payment', match: { scheme: 'pip', date: '2026-01-01' } });
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /No PIP payment/);

  // Moving a payment onto a date that another year's cell already holds is refused.
  const clash = apply(ds, { type: 'update', entity: 'income_payment', match: { scheme: 'pip', date: '2026-12-01' }, fields: { date: '2027-12-28' } });
  assert.equal(clash.ok, false);
  assert.match(String(clash.error), /already a PIP payment on 2027-12-28/);
  assert.ok(storedPayments(ds, 'pip').some((payment) => payment.date === '2026-12-01'), 'the original payment stays');

  const source = apply(ds, { type: 'add', entity: 'income_source', fields: { name: 'Salary', amountPence: 250_000, payDay: 28 } });
  assert.equal(source.ok, true);
  const sourceEdit = apply(ds, { type: 'update', entity: 'income_source', match: { name: 'Salary' }, fields: { amountPence: 260_000, payDay: 27 } });
  assert.equal(sourceEdit.ok, true);
  const salary = ds.incomeSources!.find((entry) => entry.name === 'Salary')!;
  assert.equal(salary.amountPence, 260_000);
  assert.equal(salary.payDay, 27);
  const sourceDelete = apply(ds, { type: 'delete', entity: 'income_source', match: { name: 'Salary' } });
  assert.equal(sourceDelete.ok, true);
  assert.ok(!(ds.incomeSources ?? []).some((entry) => entry.name === 'Salary'));
});

test('spending caps, targets, categories, expiries and bill changes can be edited', () => {
  const ds = clone();

  const cap = apply(ds, { type: 'add', entity: 'spending_cap', fields: { id: 'food', amountPence: 20_000 } });
  assert.equal(cap.ok, true);
  const capEdit = apply(ds, { type: 'update', entity: 'spending_cap', match: { id: 'food' }, fields: { amountPence: 22_000 } });
  assert.equal(capEdit.ok, true);
  assert.equal(ds.spendingCaps!.find((entry) => entry.id === 'food')!.amountPence, 22_000);
  const capDelete = apply(ds, { type: 'delete', entity: 'spending_cap', match: { label: 'Food' } });
  assert.equal(capDelete.ok, true);
  assert.ok(!(ds.spendingCaps ?? []).some((entry) => entry.id === 'food'));
  const capUnknown = apply(ds, { type: 'add', entity: 'spending_cap', fields: { id: 'yachts', amountPence: 100 } });
  assert.equal(capUnknown.ok, false);
  assert.match(String(capUnknown.error), /Unknown spending cap/);

  const target = apply(ds, { type: 'add', entity: 'category_target', fields: { category: 'Food', amountPence: 25_000 } });
  assert.equal(target.ok, true);
  const targetEdit = apply(ds, { type: 'update', entity: 'category_target', match: { category: 'Food' }, fields: { amountPence: 30_000 } });
  assert.equal(targetEdit.ok, true);
  assert.equal(ds.categoryTargets!.Food, 30_000);
  const targetDelete = apply(ds, { type: 'delete', entity: 'category_target', match: { category: 'Food' } });
  assert.equal(targetDelete.ok, true);
  assert.ok(!('Food' in (ds.categoryTargets ?? {})));

  const category = apply(ds, { type: 'add', entity: 'category', fields: { name: 'Pets' } });
  assert.equal(category.ok, true);
  const categoryRename = apply(ds, { type: 'update', entity: 'category', match: { name: 'Pets' }, fields: { name: 'Animals' } });
  assert.equal(categoryRename.ok, true);
  assert.ok((ds.categories ?? []).includes('Animals'));
  const categoryDelete = apply(ds, { type: 'delete', entity: 'category', match: { name: 'Animals' } });
  assert.equal(categoryDelete.ok, true);
  assert.ok(!(ds.categories ?? []).includes('Animals'));

  const expiry = apply(ds, { type: 'add', entity: 'expiry', fields: { label: 'MOT', kind: 'mot', date: '2027-03-01', leadDays: 14 } });
  assert.equal(expiry.ok, true);
  const expiryRow = (ds.expiries ?? []).find((entry) => entry.label === 'MOT')!;
  assert.equal(expiryRow.kind, 'mot');
  const expiryEdit = apply(ds, { type: 'update', entity: 'expiry', match: { label: 'MOT' }, fields: { date: '2027-03-15', leadDays: 30 } });
  assert.equal(expiryEdit.ok, true);
  assert.equal(expiryRow.date, '2027-03-15');
  const expiryDelete = apply(ds, { type: 'delete', entity: 'expiry', match: { id: expiryRow.id } });
  assert.equal(expiryDelete.ok, true);
  assert.ok(!(ds.expiries ?? []).some((entry) => entry.label === 'MOT'));

  const change = apply(ds, { type: 'add', entity: 'bill_change', fields: { bill: 'PureGym', appliesFrom: '2026-12-01', appliesTo: '2026-12-31', amountOverridePence: 1_500 } });
  assert.equal(change.ok, true);
  const changeRow = (ds.billChanges ?? []).find((entry) => entry.appliesFrom === '2026-12-01')!;
  assert.equal(changeRow.changeType, 'Amount change');
  const changeEdit = apply(ds, { type: 'update', entity: 'bill_change', match: { bill: 'PureGym', appliesFrom: '2026-12-01' }, fields: { amountOverridePence: 1_600, note: 'New price' } });
  assert.equal(changeEdit.ok, true);
  assert.equal(changeRow.amountOverridePence, 1_600);
  assert.equal(changeRow.note, 'New price');
  const changeDelete = apply(ds, { type: 'delete', entity: 'bill_change', match: { bill: 'PureGym', appliesFrom: '2026-12-01', appliesTo: '2026-12-31' } });
  assert.equal(changeDelete.ok, true);
  assert.ok(!(ds.billChanges ?? []).some((entry) => entry.appliesFrom === '2026-12-01'));
  const backwards = apply(ds, { type: 'add', entity: 'bill_change', fields: { bill: 'PureGym', appliesFrom: '2026-12-10', appliesTo: '2026-12-01' } });
  assert.equal(backwards.ok, false);
  assert.match(String(backwards.error), /applies-to date cannot be before/);
});

test('month locks can be unlocked and annotated, and providers take simple field updates only', () => {
  const ds = clone();
  ds.monthLocks = {
    '2026-10': { lockedAt: '2026-11-01T10:00:00.000Z', incomePence: 0, expensesPence: 0, netPence: 0, owedPence: 0, accounts: [], cards: [], people: [] },
  };
  const note = apply(ds, { type: 'delete', entity: 'month_lock', match: { month: '2026-10' } });
  assert.equal(note.ok, true);
  assert.equal(ds.monthLocks['2026-10'], undefined);

  const missing = apply(ds, { type: 'update', entity: 'month_lock', match: { month: '2026-10' }, fields: { note: 'x' } });
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /not locked/);

  ds.monthLocks['2026-10'] = { lockedAt: '2026-11-01T10:00:00.000Z', incomePence: 0, expensesPence: 0, netPence: 0, owedPence: 0, accounts: [], cards: [], people: [] };
  const edit = apply(ds, { type: 'update', entity: 'month_lock', match: { key: '2026-10' }, fields: { note: 'Checked with statement' } });
  assert.equal(edit.ok, true);
  assert.equal(ds.monthLocks['2026-10'].note, 'Checked with statement');

  const before = ds.providers.water.monthlyPaymentPence;
  const provider = apply(ds, { type: 'update', entity: 'provider', match: { key: 'water' }, fields: { monthlyPaymentPence: 4_000 } });
  assert.equal(provider.ok, true);
  assert.equal(ds.providers.water.monthlyPaymentPence, 4_000);
  assert.notEqual(before, 4_000);
  const waterBill = ds.bills.find((entry) => entry.linkedSheet === 'Water')!;
  assert.equal(buildEngine(ds).billAmount(waterBill, 2027, 3), 4_000, 'the Water plan and linked bill use the new payment');

  const rentEdit = apply(ds, { type: 'update', entity: 'provider', match: { key: 'rent' }, fields: { monthlyPaymentPence: 52_000 } });
  assert.equal(rentEdit.ok, true);
  const rentBill = ds.bills.find((entry) => entry.linkedSheet === 'Rent')!;
  assert.equal(buildEngine(ds).billAmount(rentBill, 2027, 3), 52_000, 'the Rent plan and linked bill use the new payment');

  const negative = apply(ds, { type: 'update', entity: 'provider', match: { key: 'water' }, fields: { monthlyPaymentPence: -5 } });
  assert.equal(negative.ok, false);
  assert.match(String(negative.error), /whole number of pence/);
  const nested = apply(ds, { type: 'update', entity: 'provider', match: { key: 'water' }, fields: { years: [] } });
  assert.equal(nested.ok, false);
  assert.match(String(nested.error), /read-only/);
  const unknownKey = apply(ds, { type: 'update', entity: 'provider', match: { key: 'gas' }, fields: { monthlyPaymentPence: 1 } });
  assert.equal(unknownKey.ok, false);
  assert.match(String(unknownKey.error), /No provider called/);
  const unknownField = apply(ds, { type: 'update', entity: 'provider', match: { key: 'water' }, fields: { favouriteColour: 'blue' } });
  assert.equal(unknownField.ok, false);
  assert.match(String(unknownField.error), /has no field/);
});

test('a rejected change leaves the budget untouched', () => {
  const ds = clone();
  const before = JSON.stringify(ds);
  const bill = ds.bills[0];
  const result = apply(ds, { type: 'update', entity: 'bill', match: { name: bill.name }, fields: { amountPence: 100, dueDay: 99 } });
  assert.equal(result.ok, false);
  assert.match(String(result.error), /due day/);
  assert.equal(JSON.stringify(ds), before, 'nothing changed when validation failed');
});

test('describeAiAction names the record and the change', () => {
  assert.match(describeAiAction({ type: 'add', entity: 'holiday', fields: { event: 'Spain', start: '2026-12-22', end: '2026-12-29', totalPence: 45_000 } }), /Add holiday trip “Spain” — 2026-12-22 to 2026-12-29 — £450\.00/);
  assert.match(describeAiAction({ type: 'update', entity: 'bill', match: { name: 'Rent' }, fields: { dueDay: 1, amountPence: 20_000 } }), /Update bill “Rent” — dueDay 1, amountPence £200\.00/);
  assert.match(describeAiAction({ type: 'delete', entity: 'holiday', match: { event: 'Spain', start: '2026-12-22' } }), /Delete holiday “Spain”/);
  assert.match(describeAiAction({ type: 'add', entity: 'transaction', fields: { type: 'Expense', comments: 'Tesco', amountPence: 525, date: '2026-11-20', account: 'Starling' } }), /Add expense “Tesco” — £5\.25 on 2026-11-20 from Starling/);
});
