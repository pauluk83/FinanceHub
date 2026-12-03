/**
 * `financehub://add?...` — a link a Shortcuts action (or another app) opens the
 * app with, to land in the Add transaction form already filled in.
 *
 * The shell parses the URL and fires `financehub:native-add`; the draft is
 * queued here because the event can arrive before the Transactions view mounts.
 * Everything in the link is untrusted input, so it is also sanitised here.
 */

export interface QuickAddDraft {
  amount?: string;
  comments?: string;
  date?: string;
  account?: string;
  type?: string;
}

const QUICK_ADD_TYPES = new Set(['Expense', 'Income']);

let pending: QuickAddDraft | null = null;
const listeners = new Set<(draft: QuickAddDraft) => void>();

export function queueQuickAdd(draft: QuickAddDraft): void {
  pending = draft;
  for (const listener of [...listeners]) listener(draft);
}

export function takeQuickAdd(): QuickAddDraft | null {
  const draft = pending;
  pending = null;
  return draft;
}

export function onQuickAdd(handler: (draft: QuickAddDraft) => void): () => void {
  listeners.add(handler);
  return () => {
    listeners.delete(handler);
  };
}

/**
 * Keep only what the form can use: a plain positive amount with at most two
 * decimals, a real ISO date, an account that exists, one of the two types the
 * bare form supports, and a comment cut to a sensible length.
 */
export function cleanQuickAdd(draft: QuickAddDraft, accounts: string[]): QuickAddDraft {
  const clean: QuickAddDraft = {};

  const amount = String(draft.amount ?? '').replace(/[^0-9.]/g, '');
  if (/^\d+(\.\d{1,2})?$/.test(amount) && Number(amount) > 0) clean.amount = amount;

  const comments = String(draft.comments ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
  if (comments) clean.comments = comments;

  const date = String(draft.date ?? '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(new Date(`${date}T00:00:00Z`).getTime())) clean.date = date;

  const account = String(draft.account ?? '');
  if (account && accounts.includes(account)) clean.account = account;

  const type = String(draft.type ?? '');
  if (QUICK_ADD_TYPES.has(type)) clean.type = type;

  return clean;
}
