import type { Dataset } from './engine.ts';

/**
 * Receipt scans used to be saved as photos, and the row kept the photo's id.
 * The scan is read for its figures and thrown away now, so an id still in a
 * dataset points at a file that no longer exists — a restored backup or a synced
 * copy would carry a receipt that cannot be shown. Dropping the id leaves the
 * row, its amount and every other field exactly as they were.
 */
export function stripReceiptIds(dataset: Dataset): void {
  for (const tx of dataset.transactions ?? []) {
    delete (tx as unknown as { receiptId?: string }).receiptId;
  }
}