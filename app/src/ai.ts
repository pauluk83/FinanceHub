import type { Dataset, Engine } from '../../core/engine';
import { savingsPlan } from '../../core/savingsPlan.ts';
import { safeToSpend } from '../../core/calendar.ts';
import { buildForecast } from '../../core/forecast.ts';
import { savedCaps } from '../../core/caps.ts';

/**
 * The shared half of FinanceHub's AI assistant.
 *
 * The agent itself is hosted on camelRun and reached through the app's own
 * same-origin /api/ai functions (see aiClient.ts and functions/_lib/camelrun.ts).
 * The key stays on the server, so nothing in this module holds or reads a key.
 */

/** A compact, read-only view of the budget for the model. Money stays in pence. */
export function budgetSnapshot(ds: Dataset, engine: Engine, year: number, month: number) {
  return {
    asOfDate: ds.settings.asOfDate,
    targetYear: ds.settings.targetYear,
    primaryAccount: ds.settings.primaryAccount ?? '',
    accounts: ds.accounts.map((account) => ({
      name: account.name,
      openingPence: account.openingPence,
      targetPence: account.targetPence,
      active: account.active,
    })),
    cards: ds.cards.map((card) => ({ name: card.name, limitPence: card.limitPence, openingPence: card.openingPence })),
    people: ds.people.map((person) => ({ name: person.shortName, openingPence: person.openingPence, active: person.active })),
    bills: ds.bills.map((bill) => ({
      name: bill.name,
      amountPence: bill.amountPence,
      dueDay: bill.dueDay,
      account: bill.account ?? '',
      paymentMethod: bill.paymentMethod,
      linkedSheet: bill.linkedSheet,
      active: bill.active,
    })),
    savings: (ds.savings ?? []).map((account) => ({
      name: account.name,
      type: account.type,
      balancePence: account.balancePence,
      targetPence: account.targetPence,
      monthlyContributionPence: account.monthlyContributionPence,
      active: account.active,
    })),
    debts: (ds.debts ?? []).map((debt) => ({
      name: debt.name,
      creditor: debt.creditor ?? '',
      balancePence: debt.balancePence,
      monthlyPaymentPence: debt.monthlyPaymentPence,
      dueDay: debt.dueDay,
      active: debt.active,
    })),
    incomeSchedules: {
      pipPayments: (ds.incomeSchedules?.pip ?? []).length,
      ucPayments: (ds.incomeSchedules?.uc ?? []).length,
    },
    regularIncome: (ds.incomeSources ?? [])
      .filter((source) => source.active !== false && Number(source.amountPence) > 0)
      .map((source) => ({ name: source.name, amountPence: source.amountPence, payDay: source.payDay })),
    spendingCaps: savedCaps(ds),
    safeToSpend: safeToSpend(ds, engine, ds.settings.asOfDate),
    forecast: (() => {
      try {
        const forecast = buildForecast(ds, engine);
        return {
          through: forecast.through,
          startPence: forecast.startPence,
          endPence: forecast.endPence,
          endSavingsPence: forecast.endSavingsPence,
          endPositionPence: forecast.endPositionPence,
          lowestPence: forecast.lowestPence,
          lowestKey: forecast.lowestKey,
          monthsNegative: forecast.monthsNegative,
          totalIncomePence: forecast.totalIncomePence,
          totalOutgoPence: forecast.totalOutgoPence,
          months: forecast.months.map((entry) => ({
            key: entry.key,
            incomePence: entry.incomePence,
            billsPence: entry.billsPence,
            debtPence: entry.debtPence,
            savingsPence: entry.savingsPence,
            closingPence: entry.closingPence,
            positionPence: entry.positionPence,
          })),
          notes: forecast.notes,
        };
      } catch {
        return null;
      }
    })(),
    providers: Object.keys(ds.providers ?? {}),
    monthLocks: Object.keys(ds.monthLocks ?? {}),
    view: engine.dashboard(year, month),
    plan: savingsPlan(ds, engine, year, month),
  };
}

export type AiAction =
  | {
    type: 'add_bill';
    name: string;
    amountPence: number;
    dueDay: number;
    account?: string;
    paymentMethod?: string;
  }
  | {
    type: 'update_bill';
    name: string;
    amountPence?: number;
    dueDay?: number;
    account?: string;
    active?: boolean;
  }
  | {
    type: 'add_transaction';
    date: string;
    description: string;
    amountPence: number;
    account: string;
    kind: 'Expense' | 'Income';
    category?: string;
  };

export interface AiReply {
  reply: string;
  actions: AiAction[];
}

function positivePence(value: unknown): number | null {
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number <= 0) return null;
  return Math.round(number);
}

function dueDay(value: unknown): number | null {
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) return null;
  return Math.min(31, Math.max(1, Math.round(number)));
}

function parseAction(raw: unknown): AiAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const type = String(value.type ?? '');

  if (type === 'add_bill') {
    const amount = positivePence(value.amountPence);
    const day = dueDay(value.dueDay);
    if (!name || amount === null || day === null) return null;
    return {
      type: 'add_bill',
      name,
      amountPence: amount,
      dueDay: day,
      ...(typeof value.account === 'string' && value.account.trim() ? { account: value.account.trim() } : {}),
      ...(typeof value.paymentMethod === 'string' && value.paymentMethod.trim() ? { paymentMethod: value.paymentMethod.trim() } : {}),
    };
  }

  if (type === 'update_bill') {
    if (!name) return null;
    const amount = value.amountPence === undefined ? undefined : positivePence(value.amountPence);
    const day = value.dueDay === undefined ? undefined : dueDay(value.dueDay);
    if (amount === null || day === null) return null;
    const action: AiAction = { type: 'update_bill', name };
    if (amount !== undefined) action.amountPence = amount;
    if (day !== undefined) action.dueDay = day;
    if (typeof value.account === 'string' && value.account.trim()) action.account = value.account.trim();
    if (typeof value.active === 'boolean') action.active = value.active;
    return action.amountPence === undefined && action.dueDay === undefined && !action.account && action.active === undefined
      ? null
      : action;
  }

  if (type === 'add_transaction') {
    const amount = positivePence(value.amountPence);
    const date = typeof value.date === 'string' ? value.date.trim() : '';
    const description = typeof value.description === 'string' ? value.description.trim() : '';
    const account = typeof value.account === 'string' ? value.account.trim() : '';
    const kind = value.kind === 'Income' ? 'Income' : value.kind === 'Expense' ? 'Expense' : null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !description || !account || !kind || amount === null) return null;
    return {
      type: 'add_transaction',
      date,
      description,
      amountPence: amount,
      account,
      kind,
      ...(typeof value.category === 'string' && value.category.trim() ? { category: value.category.trim() } : {}),
    };
  }

  return null;
}

/**
 * Models are asked for `{"reply": "...", "actions": []}`, sometimes inside a
 * code fence. If the body is not usable JSON the whole answer is shown as the
 * reply, so a chat answer never disappears because of formatting.
 */
export function parseAssistantReply(content: string): AiReply {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  const candidate = fenced ?? (start >= 0 && end > start ? trimmed.slice(start, end + 1) : '');

  if (candidate) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
      const actions = Array.isArray(parsed.actions)
        ? parsed.actions.map(parseAction).filter((action): action is AiAction => action !== null)
        : [];
      if (reply || actions.length) return { reply: reply || 'Here is the change I suggest.', actions };
    } catch {
      // fall through to plain text
    }
  }

  return { reply: trimmed, actions: [] };
}

export function describeAiAction(action: AiAction): string {
  if (action.type === 'add_bill') return `Add bill “${action.name}”`;
  if (action.type === 'update_bill') return `Update bill “${action.name}”`;
  return `Add ${action.kind.toLowerCase()} “${action.description}”`;
}

/**
 * Apply one approved action to the draft dataset. Returns the label that was
 * applied, or null when the action no longer fits the budget (for example a
 * duplicate bill name), so the caller can say so instead of claiming success.
 */
export function applyAiAction(dataset: Dataset, action: AiAction, today: string): string | null {
  if (action.type === 'add_bill') {
    const name = action.name.trim();
    if (!name || dataset.bills.some((bill) => bill.name.toLowerCase() === name.toLowerCase())) return null;
    const day = Math.min(31, Math.max(1, Math.round(action.dueDay)));
    dataset.bills.push({
      name,
      amountPence: action.amountPence,
      baseAmountPence: action.amountPence,
      dueDay: day,
      baseDueDay: day,
      linkedSheet: '',
      account: action.account || dataset.settings.primaryAccount || dataset.accounts[0]?.name || '',
      frequency: 'Monthly',
      latestBalancePence: 0,
      latestPaymentPence: 0,
      sortOrder: dataset.bills.length + 1,
      active: true,
      effectiveFrom: '',
      paymentMethod: action.paymentMethod || 'Direct Debit',
    });
    return `${name} added to Bills`;
  }

  if (action.type === 'update_bill') {
    const bill = dataset.bills.find((candidate) => candidate.name.toLowerCase() === action.name.trim().toLowerCase());
    if (!bill) return null;
    if (action.amountPence !== undefined) {
      bill.amountPence = action.amountPence;
      bill.baseAmountPence = action.amountPence;
    }
    if (action.dueDay !== undefined) {
      bill.dueDay = action.dueDay;
      bill.baseDueDay = action.dueDay;
    }
    if (action.account) bill.account = action.account;
    if (action.active !== undefined) bill.active = action.active;
    return `${bill.name} updated in Bills`;
  }

  const account = dataset.accounts.find((candidate) => candidate.name.toLowerCase() === action.account.toLowerCase())
    ?? dataset.accounts.find((candidate) => candidate.name === action.account);
  const row = Math.max(0, ...dataset.transactions.map((entry) => Number(entry.row) || 0)) + 1;
  dataset.transactions.push({
    row,
    date: action.date || today,
    account: account?.name ?? action.account,
    type: action.kind,
    amountPence: action.amountPence,
    comments: action.description,
    status: '',
    budgetTreatment: action.kind,
    category: action.category ?? '',
    tags: [],
  });
  return `${action.kind} “${action.description}” added to Transactions`;
}
