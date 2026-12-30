/**
 * Duplicate detection for the CSV review grid and the read-only duplicate report.
 *
 * The import keeps the workbook/Starling convention: a row matches an existing
 * transaction when the type and absolute amount agree and the dates are within
 * one day. That stays true when the log renamed the comment or moved the row to
 * another account, so a re-import never adds the same payment twice.
 *
 * Inside one file, rows on the same date also need the same account and a
 * shared payee word. This keeps separate equal payments to different people or
 * shops visible instead of hiding them as duplicates. The first occurrence
 * stays unflagged so a genuine new payment is still importable.
 */

export type DuplicateFlag = 'existing' | 'staged' | null;

export interface DedupeCandidate {
  date: string;
  type: string;
  amountPence: number;
  description?: string;
  account?: string;
  targetAccount?: string;
}

export interface DedupeRow extends DedupeCandidate {
  comments?: string;
}

export interface DuplicateGroup<T> {
  key: string;
  date: string;
  account: string;
  type: string;
  amountPence: number;
  rows: T[];
}

const DAY_MS = 86_400_000;

/** Words that describe the payment type, not the payee. */
const GENERIC_PAYEE_WORDS = new Set([
  'apple', 'bank', 'bill', 'card', 'charge', 'credit', 'debit', 'direct', 'faster',
  'from', 'loan', 'loans', 'ltd', 'online', 'order', 'payment', 'payments', 'pay',
  'standing', 'starling', 'subscription', 'the', 'to', 'top', 'up', 'zilch',
]);

function dayValue(iso: string): number {
  return Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);
}

function sameDay(a: string, b: string): boolean {
  return String(a).slice(0, 10) === String(b).slice(0, 10);
}

function payeeWords(value: unknown): Set<string> {
  const raw = String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const words = raw ? raw.split(/\s+/) : [];
  return new Set(words.filter((word) => word.length >= 2 && !GENERIC_PAYEE_WORDS.has(word)));
}

function payeeText(row: DedupeRow): string {
  return String(row.comments ?? row.description ?? '').trim();
}

function candidateAccount(candidate: DedupeCandidate): string {
  return String(candidate.targetAccount ?? candidate.account ?? '').trim().toLowerCase();
}

export function matchesTransaction(candidate: DedupeCandidate, row: DedupeRow): boolean {
  if (row.type !== candidate.type) return false;
  if (Math.abs(row.amountPence) !== Math.abs(candidate.amountPence)) return false;
  const candidateDay = dayValue(candidate.date);
  const rowDay = dayValue(row.date);
  if (!Number.isFinite(candidateDay) || !Number.isFinite(rowDay)) return false;
  return Math.abs(candidateDay - rowDay) <= DAY_MS;
}

/** Two rows in the same file: same date, plus the same account and payee when known. */
function matchesStaged(candidate: DedupeCandidate, row: DedupeCandidate): boolean {
  if (!sameDay(candidate.date, row.date)) return false;
  if (!matchesTransaction(candidate, row)) return false;
  const account = candidateAccount(candidate);
  const otherAccount = candidateAccount(row);
  if (account && otherAccount && account !== otherAccount) return false;
  const candidatePayee = payeeWords(candidate.description);
  const otherPayee = payeeWords(row.description);
  if (candidatePayee.size > 0 && otherPayee.size > 0) {
    let shared = false;
    for (const word of candidatePayee) {
      if (otherPayee.has(word)) {
        shared = true;
        break;
      }
    }
    if (!shared) return false;
  }
  return true;
}

/**
 * Flag staged rows in order: `existing` when a saved transaction matches,
 * `staged` when an earlier row in this file already matched. The first
 * occurrence stays unflagged so a genuine new payment is still importable.
 */
export function detectDuplicates(
  existing: readonly DedupeRow[],
  candidates: readonly DedupeCandidate[],
): DuplicateFlag[] {
  const seen: DedupeCandidate[] = [];
  return candidates.map((candidate) => {
    let flag: DuplicateFlag = null;
    if (existing.some((row) => matchesTransaction(candidate, row))) flag = 'existing';
    else if (seen.some((row) => matchesStaged(candidate, row))) flag = 'staged';
    seen.push(candidate);
    return flag;
  });
}

/**
 * Read-only report: rows that share the exact date, account, type and amount.
 * The caller must not delete anything; the owner reviews each group.
 */
export function duplicateGroups<T extends {
  date: string;
  account: string;
  type: string;
  amountPence: number;
}>(rows: readonly T[]): DuplicateGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.date}|${row.account}|${row.type}|${row.amountPence}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }

  return [...groups.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => ({
      key,
      date: list[0].date,
      account: list[0].account,
      type: list[0].type,
      amountPence: list[0].amountPence,
      rows: list,
    }))
    .sort((a, b) => a.date.localeCompare(b.date)
      || a.account.localeCompare(b.account)
      || a.amountPence - b.amountPence
      || a.type.localeCompare(b.type));
}
