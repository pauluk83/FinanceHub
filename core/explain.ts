/**
 * Explain a headline figure.
 *
 * The total is read from the engine, never recomputed here: the money rules live
 * in one place, and a second copy of them would drift. What this module adds is
 * the trail behind the figure — the ledger rows that feed it, the import rule
 * that named each one, and an honest note when part of the total is not a ledger
 * row (a locked month's frozen total, scheduled bills, or a PIP/UC schedule row).
 */
import type { Dataset, Engine, Tx } from './engine.ts';
import { classifyAccount, type AccountKind } from './accounts.ts';
import { findInternalTransferRows } from './internalTransfers.ts';
import { ruleFieldText, suggestForTransaction } from './importRules.ts';

export type ExplainWhich = 'income' | 'expenses' | 'net';

export interface ExplainRow {
  date: string;
  description: string;
  account: string;
  type: string;
  amountPence: number;
  category: string;
  /** The rule that named the row, as the rules sheet shows it; blank when none. */
  ruleLabel: string;
}

export interface ExplainFigure {
  totalPence: number;
  rows: ExplainRow[];
  /** A locked month explains from its frozen total; an open month from the ledger. */
  source: 'lock' | 'ledger';
  note: string;
}

/** A sheet, not a page dump: beyond this the note says the list was cut. */
export const MAX_EXPLAIN_ROWS = 200;

const pad = (value: number) => String(value).padStart(2, '0');
const monthStart = (year: number, month: number) => `${year}-${pad(month)}-01`;
const monthEnd = (year: number, month: number) => {
  const last = new Date(Date.UTC(year, month, 0));
  return `${year}-${pad(month)}-${pad(last.getUTCDate())}`;
};

const isHaircut = (tx: Tx) => String(tx.comments ?? '').toLowerCase() === 'haircut';

/**
 * The engine falls back to the busiest active account when Settings names none.
 * The same fallback is repeated here only to find internal transfers, so the
 * rows offered as evidence match the rows the engine counted.
 */
function primaryAccountOf(ds: Dataset): string {
  const named = String(ds.settings.primaryAccount ?? '').trim();
  if (named) return named;
  const counts = new Map<string, number>();
  for (const tx of ds.transactions) counts.set(tx.account, (counts.get(tx.account) ?? 0) + 1);
  let best: { name: string; count: number } | undefined;
  for (const account of ds.accounts) {
    if (!account.active) continue;
    const count = counts.get(account.name) ?? 0;
    if (!best || count > best.count) best = { name: account.name, count };
  }
  return best?.name ?? ds.accounts.find((account) => account.active)?.name ?? '';
}

function money(pence: number): string {
  return `£${(Math.abs(pence) / 100).toFixed(2)}`;
}

/**
 * One explain answer for one figure of one month. `which: 'net'` lists income
 * and expense rows together, so the two halves can be seen to make the net.
 */
export function explainMonth(
  ds: Dataset,
  engine: Engine,
  year: number,
  month: number,
  which: ExplainWhich,
): ExplainFigure {
  const summary = engine.monthlySummary(year, month);
  const totalPence = which === 'income'
    ? summary.incomePence
    : which === 'expenses'
      ? summary.expensesPence
      : summary.netPence;
  const source = summary.locked ? 'lock' as const : 'ledger' as const;

  const start = monthStart(year, month);
  const end = monthEnd(year, month);
  const primary = primaryAccountOf(ds);
  const banks = new Set(ds.accounts.map((account) => account.name));
  const internal = findInternalTransferRows(ds.transactions, banks, primary);
  const kindOf = (name: string): AccountKind => classifyAccount(name, ds);

  const inMonth = (tx: Tx) => tx.date >= start && tx.date <= end;
  const counted = (tx: Tx) => inMonth(tx) && tx.autoBill !== true && !internal.has(tx.row);

  const ruleFor = (tx: Tx): string => {
    const suggestion = suggestForTransaction(ds.importRules ?? [], {
      description: String(tx.comments ?? ''),
      account: tx.account,
      amountPence: tx.amountPence,
    });
    const rule = suggestion.rule;
    if (!rule) return '';
    return String(rule.label ?? '').trim() || ruleFieldText(rule);
  };

  const rowFor = (tx: Tx, amountPence: number): ExplainRow => ({
    date: tx.date,
    description: String(tx.comments ?? ''),
    account: tx.account,
    type: String(tx.type ?? ''),
    amountPence,
    category: String(tx.category ?? ''),
    ruleLabel: ruleFor(tx),
  });

  const incomeRows: ExplainRow[] = [];
  const expenseRows: ExplainRow[] = [];
  for (const tx of ds.transactions) {
    if (!counted(tx)) continue;
    const kind = kindOf(tx.account);
    if (tx.type === 'Income') {
      const countsIncome = (kind === 'bank' && tx.account === primary)
        || (kind === 'person' && !isHaircut(tx));
      if (countsIncome && tx.budgetTreatment !== 'Transfer') incomeRows.push(rowFor(tx, tx.amountPence));
    }
    if (kind === 'card' && tx.type === 'Income' && tx.budgetTreatment === 'Refund') {
      // A card refund is netted off card spend by the engine, so it shows here
      // as a negative line and the rows still add up in the reader's head.
      expenseRows.push(rowFor(tx, -Math.abs(tx.amountPence)));
      continue;
    }
    if (tx.type !== 'Expense') continue;
    if (kind === 'person' && !isHaircut(tx) && tx.budgetTreatment !== 'Transfer') {
      expenseRows.push(rowFor(tx, tx.amountPence));
    } else if (kind === 'bank' && tx.account === primary
      && tx.budgetTreatment !== 'Transfer' && tx.budgetTreatment !== 'Bill'
      && String(tx.comments ?? '') !== 'Previous Balance') {
      expenseRows.push(rowFor(tx, tx.amountPence));
    } else if (kind === 'pseudo' && tx.budgetTreatment !== 'Transfer') {
      expenseRows.push(rowFor(tx, tx.amountPence));
    } else if (kind === 'card' && tx.budgetTreatment !== 'Transfer') {
      expenseRows.push(rowFor(tx, tx.amountPence));
    }
  }

  const sortRows = (rows: ExplainRow[]) => rows
    .sort((left, right) => left.date.localeCompare(right.date) || left.description.localeCompare(right.description));
  sortRows(incomeRows);
  sortRows(expenseRows);

  const rows = which === 'income'
    ? incomeRows
    : which === 'expenses'
      ? expenseRows
      : sortRows([...incomeRows, ...expenseRows]);

  const listed = rows.length > MAX_EXPLAIN_ROWS ? rows.slice(0, MAX_EXPLAIN_ROWS) : rows;
  const recorded = rows.reduce((sum, row) => sum + row.amountPence, 0);
  const difference = totalPence - recorded;

  const notes: string[] = [];
  if (source === 'lock') {
    notes.push('This month is locked, so the figure is its final total. The rows below are the ledger entries recorded for it.');
  }
  if (rows.length > MAX_EXPLAIN_ROWS) {
    notes.push(`Showing the first ${MAX_EXPLAIN_ROWS} of ${rows.length} rows.`);
  }
  if (difference !== 0) {
    notes.push(`${money(difference)} of the total is not a ledger row — scheduled bills, PIP or Universal Credit schedule income, or a frozen month total.`);
  }

  return {
    totalPence,
    rows: listed,
    source,
    note: notes.join(' '),
  };
}
