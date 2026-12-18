import type { Tx } from '../../core/engine.ts';
import { dateUk, gbp } from './format.ts';

/** How one transaction reads in the picker and on the saved cost line. */
export function txOptionLabel(tx: Tx): string {
  const comment = tx.comments.trim() || tx.type || 'Transaction';
  return `${dateUk(tx.date)} · ${tx.account} · ${comment} · ${gbp(tx.amountPence)}`;
}

/** True when a transaction matches the picker's search text. */
export function transactionMatchesQuery(tx: Tx, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = `${txOptionLabel(tx)} ${tx.date} ${(Math.abs(tx.amountPence) / 100).toFixed(2)} ${tx.type}`.toLowerCase();
  return haystack.includes(needle);
}

/** Cost name and amount suggested when a transaction is linked. */
export function costPrefillFromTransaction(tx: Tx): { label: string; amount: string } {
  return {
    label: tx.comments.trim() || tx.type || `Transaction ${tx.row}`,
    amount: (Math.abs(tx.amountPence) / 100).toFixed(2),
  };
}
