/** A reviewed import row before it becomes a transaction. */
export type StageRow = {
  id: string;
  date: string;
  description: string;
  amountPence: number;
  type: 'Income' | 'Expense';
  duplicateWith: 'existing' | 'staged' | null;
  outOfWindow: boolean;
  add: boolean;
  /** A bank row that has not settled yet; it starts unticked. */
  pending?: boolean;
  /** A PIP or Universal Credit credit the Income page already carries; unticked. */
  benefit?: boolean;
  /** The tidy name written as the comment; falls back to the description. */
  comment?: string;
  /** Descriptive fields only; a rule can never change a money total. */
  category?: string;
  tags?: string[];
  targetAccount?: string;
  /** Who chose the account: a rule, or the owner in the grid. */
  accountSource?: 'rule' | 'manual';
  ruleId?: string;
  ruleLabel?: string;
};

/** What a CSV, a mapped profile or a bank feed hands to the review grid. */
export type StageCandidate = Omit<StageRow, 'duplicateWith' | 'add'>;

/**
 * An automatic Starling check must never replace work already in the grid: a
 * CSV staged in the same visit, a comment the owner typed, or a row they
 * unticked. Existing rows keep their edits; only new ids are appended, and one
 * that repeats a staged payment is flagged and left unticked.
 */
export function mergeStagedRows(
  current: StageRow[],
  incoming: StageRow[],
  options: { refreshStarling?: boolean } = {},
): StageRow[] {
  const seen = new Set(current.map((row) => row.id));
  const merged = current.map((row) => {
    // A manual or automatic pull may settle a row that was pending, or correct
    // it; the owner's tick, comment and tags stay exactly as they set them.
    const fresh = incoming.find((candidate) => candidate.id === row.id);
    if (!fresh || !options.refreshStarling || !row.id.startsWith('starling_')) return row;
    return {
      ...row,
      date: fresh.date,
      description: fresh.description,
      amountPence: fresh.amountPence,
      type: fresh.type,
      pending: fresh.pending,
      outOfWindow: fresh.outOfWindow,
    };
  });
  const added = incoming.filter((row) => !seen.has(row.id)).map((row) => {
    // The same payment can arrive from a CSV and from the bank under different
    // ids; flag it as already staged and leave it unticked so it cannot post twice.
    const alreadyStaged = merged.some((existing) => sameStagedPayment(existing, row));
    return alreadyStaged ? { ...row, duplicateWith: 'staged' as const, add: false } : row;
  });
  return [...merged, ...added];
}

/** A ticked row inside the open window. The Add button adds exactly these. */
export function isReadyToAdd(row: Pick<StageRow, 'add' | 'outOfWindow'>): boolean {
  return row.add && !row.outOfWindow;
}

/**
 * Split the review grid so the ticked rows sit above the Add button and the
 * rest sit below it. Both groups keep the newest row first.
 */
export function reviewGroups(rows: readonly StageRow[]): { likely: StageRow[]; other: StageRow[] } {
  const sorted = [...rows].sort((a, b) => b.date.localeCompare(a.date));
  return {
    likely: sorted.filter(isReadyToAdd),
    other: sorted.filter((row) => !isReadyToAdd(row)),
  };
}

const paymentKey = (row: StageRow) => `${row.date}|${row.amountPence}|${row.description.trim().toLowerCase().replace(/\s+/g, ' ')}`;
const sameStagedPayment = (a: StageRow, b: StageRow) => paymentKey(a) === paymentKey(b);
