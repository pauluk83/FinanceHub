import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { stripReceiptIds } from '../core/receipts.ts';
import { decodeBackupDataset } from '../app/src/backup.ts';
import { scanNativeReceipt } from '../app/src/nativeShell.ts';
import type { Dataset } from '../core/engine.ts';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const seedBackup = () => JSON.parse(readFileSync(new URL('../data/web-seed.json', import.meta.url), 'utf8'));

function datasetWithReceipts(): Dataset {
  return {
    transactions: [
      {
        row: 1, date: '2026-12-01', account: 'Starling', type: 'Expense', amountPence: 499,
        comments: 'Tesco', status: '', budgetTreatment: '', receiptId: 'old-photo-id',
      },
      {
        row: 2, date: '2026-12-02', account: 'Starling', type: 'Expense', amountPence: 999,
        comments: 'Co-op', status: '', budgetTreatment: '',
      },
    ],
  } as unknown as Dataset;
}

test('a receipt id left over from the photo-keeping build is removed', () => {
  const dataset = datasetWithReceipts();
  stripReceiptIds(dataset);
  assert.equal('receiptId' in dataset.transactions[0], false);
  assert.equal(dataset.transactions[0].amountPence, 499, 'the amount is untouched');
  assert.equal(dataset.transactions[0].comments, 'Tesco', 'the description is untouched');
  assert.equal(dataset.transactions[1].amountPence, 999, 'a row without a receipt is untouched');
});

test('stripping twice changes nothing more', () => {
  const dataset = datasetWithReceipts();
  stripReceiptIds(dataset);
  const once = JSON.stringify(dataset);
  stripReceiptIds(dataset);
  assert.equal(JSON.stringify(dataset), once);
});

test('a restored backup cannot bring a receipt id back', () => {
  const backup = seedBackup();
  backup.transactions = [{
    row: 900, date: '2026-12-01', account: 'Starling', type: 'Expense', amountPence: 499,
    comments: 'Tesco', status: '', budgetTreatment: '', receiptId: 'old-photo-id',
  }];
  const restored = decodeBackupDataset(backup);
  assert.ok(restored, 'the seed backup decodes');
  assert.equal('receiptId' in (restored.transactions as unknown as Record<string, unknown>[])[0], false);
  assert.equal(restored.transactions[0].amountPence, 499);
});

test('the cleanup runs once for a dataset that already has receipt ids', () => {
  const fixes = source('../app/src/dataFixes.ts');
  assert.match(fixes, /id: 'receipt-ids-2026-12-05'/);
  assert.match(fixes, /stripReceiptIds\(dataset\)/);
});

test('closing the camera leaves the form alone instead of showing an error', async () => {
  const root = globalThis as { financehubShell?: { call?: () => Promise<Record<string, unknown>> } };
  const previous = root.financehubShell;
  try {
    root.financehubShell = { call: async () => ({ cancelled: true }) };
    assert.equal(await scanNativeReceipt(), null);
    root.financehubShell = { call: async () => ({ amount: '12.34', date: '2026-12-03', merchant: 'Tesco' }) };
    assert.deepEqual(await scanNativeReceipt(), { amount: '12.34', date: '2026-12-03', merchant: 'Tesco' });
  } finally {
    if (previous === undefined) delete root.financehubShell;
    else root.financehubShell = previous;
  }
});

test('nothing in the app keeps, serves or points at a receipt photo', () => {
  assert.doesNotMatch(source('../app/src/views/money.tsx'), /receiptId|nativeReceiptUrl|receipt-thumb|receipt-overlay/);
  assert.doesNotMatch(source('../app/src/nativeShell.ts'), /receiptId|nativeReceiptUrl/);
  assert.doesNotMatch(source('../core/engine.ts'), /receiptId/);
  assert.doesNotMatch(source('../app/src/theme.css'), /\.receipt-/);
  assert.doesNotMatch(source('../ios/FinanceHub/Sources/FinanceHub/LocalWebServer.swift'), /receipts\//);
  const scanner = source('../ios/FinanceHub/Sources/FinanceHub/ReceiptScanner.swift');
  assert.doesNotMatch(scanner, /ReceiptStore|jpegData|\.write\(to:/);
  const appDelegate = source('../ios/FinanceHub/Sources/FinanceHub/FinanceHubAppDelegate.swift');
  assert.match(appDelegate, /enum ReceiptCleanup/);
  assert.match(appDelegate, /ReceiptCleanup\.removeStoredScans\(\)/);
});

test('the page bundled into the iPhone app has no receipt photos', () => {
  const assets = new URL('../ios/FinanceHub/Sources/FinanceHub/Resources/web/assets/', import.meta.url);
  if (!existsSync(assets)) return; // the bundle is built by `npm run bundle:ios`
  for (const name of readdirSync(assets)) {
    if (!name.endsWith('.js')) continue;
    const page = readFileSync(new URL(name, assets), 'utf8');
    assert.doesNotMatch(page, /nativeReceiptUrl|receipt-thumb|\/receipts\//, `${name} still asks for a receipt photo`);
  }
});
