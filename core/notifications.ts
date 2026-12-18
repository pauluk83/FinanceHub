/**
 * In-app notification derivation.
 *
 * Notifications are derived from the live budget, so a due date or balance
 * change always produces a fresh alert. The only persisted state is the read
 * timestamps in `settings.notificationReads` and the deleted (dismissed) IDs in
 * `settings.notificationDismissed`; neither changes any budget figure.
 */
import type { Dataset, Engine } from './engine.ts';
import { expiryReminders } from './billTimeline.ts';
import { targetProgress } from './reports.ts';
import { capProgress } from './caps.ts';

export type NotificationKind = 'bill' | 'expiry' | 'account' | 'card' | 'target';
export type NotificationSeverity = 'info' | 'warning' | 'critical';

export interface BudgetNotification {
  id: string;
  kind: NotificationKind;
  severity: NotificationSeverity;
  title: string;
  detail: string;
  date: string;
  view: string;
}

export interface NotificationOptions {
  /** Defaults to the budget's As-Of date so the app and its tests agree. */
  today?: string;
  /** How many days ahead a bill is announced. */
  horizonDays?: number;
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return iso;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function monthStart(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function nextMonth(iso: string): string {
  const date = new Date(`${monthStart(iso)}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 10);
}

function money(pence: number): string {
  return `${pence < 0 ? '-' : ''}£${(Math.abs(pence) / 100).toFixed(2)}`;
}

function billNotifications(ds: Dataset, engine: Engine, today: string, horizon: string): BudgetNotification[] {
  const notices: BudgetNotification[] = [];
  const seen = new Set<string>();
  let cursor = monthStart(today);
  for (let guard = 0; guard < 3; guard += 1) {
    const year = Number(cursor.slice(0, 4));
    const month = Number(cursor.slice(5, 7));
    for (const bill of engine.scheduledBills(year, month)) {
      if (bill.paid || bill.dueDate < today || bill.dueDate > horizon) continue;
      const id = `bill:${bill.name}:${bill.dueDate}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const days = Math.round((Date.parse(`${bill.dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      notices.push({
        id,
        kind: 'bill',
        severity: days <= 1 ? 'warning' : 'info',
        title: days === 0 ? `${bill.name} is due today` : `${bill.name} is due in ${days} day${days === 1 ? '' : 's'}`,
        detail: `${money(bill.amountPence)} · ${bill.dueDate}${bill.account ? ` · paid from ${bill.account}` : ''}`,
        date: bill.dueDate,
        view: 'bills',
      });
    }
    if (cursor >= horizon) break;
    cursor = nextMonth(cursor);
  }
  return notices;
}

function balanceNotifications(ds: Dataset, engine: Engine, today: string): BudgetNotification[] {
  const notices: BudgetNotification[] = [];
  const month = today.slice(0, 7);
  for (const account of engine.accountBalances(today)) {
    const configured = ds.accounts.find((entry) => entry.name === account.name);
    if (!configured?.active) continue;
    if (account.balancePence < 0) {
      notices.push({
        id: `account:${account.name}:${month}:negative`,
        kind: 'account',
        severity: 'critical',
        title: `${account.name} is below zero`,
        detail: `Balance ${money(account.balancePence)} as of ${today}.`,
        date: today,
        view: 'accounts',
      });
    } else if (configured.targetPence > 0 && account.balancePence < configured.targetPence * 0.1) {
      notices.push({
        id: `account:${account.name}:${month}:target`,
        kind: 'account',
        severity: 'warning',
        title: `${account.name} is close to its target floor`,
        detail: `Balance ${money(account.balancePence)} against a ${money(configured.targetPence)} target.`,
        date: today,
        view: 'accounts',
      });
    }
  }
  for (const card of engine.cardBalances(today)) {
    if (card.limitPence > 0 && card.balancePence > card.limitPence * 0.8) {
      notices.push({
        id: `card:${card.name}:${month}:utilisation`,
        kind: 'card',
        severity: 'warning',
        title: `${card.name} is over 80% used`,
        detail: `${money(card.balancePence)} of a ${money(card.limitPence)} limit.`,
        date: today,
        view: 'cards',
      });
    }
  }
  return notices;
}

/**
 * Category targets are a report-only figure, but they are the earliest warning
 * that a month is drifting. Spend is read through the same report the Reports
 * view shows, so the alert and the target bar can never disagree.
 */
function targetNotifications(ds: Dataset, today: string): BudgetNotification[] {
  const targets = targetProgress(ds, Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  if (targets.length === 0) return [];
  const daysInMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  const day = Math.min(daysInMonth, Math.max(1, Number(today.slice(8, 10)) || daysInMonth));
  const month = today.slice(0, 7);
  const notices: BudgetNotification[] = [];
  for (const entry of targets) {
    if (entry.spentPence <= 0) continue;
    const base = `target:${entry.category}:${month}`;
    if (entry.ratio >= 1) {
      notices.push({
        id: `${base}:over`,
        kind: 'target',
        severity: 'critical',
        title: `${entry.category} is over its monthly target`,
        detail: `Spent ${money(entry.spentPence)} of ${money(entry.targetPence)}; ${money(entry.spentPence - entry.targetPence)} over with ${daysInMonth - day} day${daysInMonth - day === 1 ? '' : 's'} left.`,
        date: today,
        view: 'reports',
      });
    } else if (entry.ratio >= 0.8) {
      notices.push({
        id: `${base}:near`,
        kind: 'target',
        severity: 'warning',
        title: `${entry.category} is at ${Math.round(entry.ratio * 100)}% of its monthly target`,
        detail: `Spent ${money(entry.spentPence)} of ${money(entry.targetPence)}; ${money(entry.remainingPence)} left with ${daysInMonth - day} day${daysInMonth - day === 1 ? '' : 's'} to go.`,
        date: today,
        view: 'reports',
      });
    } else if (day >= 3) {
      const projected = Math.round(entry.spentPence / (day / daysInMonth));
      if (projected <= entry.targetPence) continue;
      notices.push({
        id: `${base}:pace`,
        kind: 'target',
        severity: 'warning',
        title: `${entry.category} is heading for an overspend`,
        detail: `Spent ${money(entry.spentPence)} by day ${day} of ${daysInMonth}; at this pace the month ends near ${money(projected)} against a ${money(entry.targetPence)} target.`,
        date: today,
        view: 'reports',
      });
    }
  }
  return notices;
}

/**
 * A spending cap is the early warning that one habit is drifting. The figure
 * comes from the same cap progress the Reports page draws, so the alert and the
 * bar can never disagree. Caps share the target kind, so they read and dismiss
 * like any other spending warning.
 */
function capNotifications(ds: Dataset, today: string): BudgetNotification[] {
  const caps = capProgress(ds, Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  if (caps.length === 0) return [];
  const daysInMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  const day = Math.min(daysInMonth, Math.max(1, Number(today.slice(8, 10)) || daysInMonth));
  const month = today.slice(0, 7);
  const notices: BudgetNotification[] = [];
  for (const entry of caps) {
    if (entry.spentPence <= 0) continue;
    const base = `cap:${entry.id}:${month}`;
    if (entry.ratio >= 1) {
      notices.push({
        id: `${base}:over`,
        kind: 'target',
        severity: 'critical',
        title: `${entry.label} is over its monthly cap`,
        detail: `Spent ${money(entry.spentPence)} of ${money(entry.amountPence)}; ${money(entry.spentPence - entry.amountPence)} over with ${daysInMonth - day} day${daysInMonth - day === 1 ? '' : 's'} left.`,
        date: today,
        view: 'reports',
      });
    } else if (entry.ratio >= 0.8) {
      notices.push({
        id: `${base}:near`,
        kind: 'target',
        severity: 'warning',
        title: `${entry.label} is at ${Math.round(entry.ratio * 100)}% of its monthly cap`,
        detail: `Spent ${money(entry.spentPence)} of ${money(entry.amountPence)}; ${money(entry.remainingPence)} left with ${daysInMonth - day} day${daysInMonth - day === 1 ? '' : 's'} to go.`,
        date: today,
        view: 'reports',
      });
    }
  }
  return notices;
}

function expiryNotifications(ds: Dataset, today: string, horizonDays: number): BudgetNotification[] {
  return expiryReminders(ds, today, horizonDays).map((item) => ({
    id: `expiry:${item.id}:${item.date}`,
    kind: 'expiry' as const,
    severity: item.days <= 7 ? 'warning' as const : 'info' as const,
    title: item.days === 0 ? `${item.label} is due today` : `${item.label} in ${item.days} day${item.days === 1 ? '' : 's'}`,
    detail: `${item.date} · ${item.kind === 'contract' ? 'Contract end' : item.kind === 'mot' ? 'MOT' : item.kind === 'insurance' ? 'Insurance' : item.kind === 'tenancy' ? 'Tenancy' : 'Expiry'}${item.notes ? ` · ${item.notes}` : ''}`,
    date: item.date,
    view: 'bills',
  }));
}

export function buildBudgetNotifications(ds: Dataset, engine: Engine, options: NotificationOptions = {}): BudgetNotification[] {
  const today = options.today ?? ds.settings.asOfDate;
  const horizonDays = Math.max(0, Math.min(60, options.horizonDays ?? 7));
  const horizon = addDays(today, horizonDays);
  const dismissed = ds.settings.notificationDismissed ?? {};
  return [...billNotifications(ds, engine, today, horizon), ...expiryNotifications(ds, today, horizonDays), ...balanceNotifications(ds, engine, today), ...targetNotifications(ds, today), ...capNotifications(ds, today)]
    .filter((notification) => !dismissed[notification.id])
    .sort((a, b) => {
      const rank: Record<NotificationSeverity, number> = { critical: 0, warning: 1, info: 2 };
      return rank[a.severity] - rank[b.severity] || a.date.localeCompare(b.date) || a.title.localeCompare(b.title);
    });
}

export function unreadBudgetNotifications(ds: Dataset, notifications: readonly BudgetNotification[]): BudgetNotification[] {
  const read = ds.settings.notificationReads ?? {};
  return notifications.filter((notification) => !read[notification.id]);
}
