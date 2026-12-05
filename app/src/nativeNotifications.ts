import type { BudgetNotification } from '../../core/notifications';
import { isNativeShell, syncNativeNotifications, type NativeNotificationItem } from './nativeShell.ts';

/** The hour a bill reminder is useful: first thing, not midnight. */
const DELIVERY_HOUR = 9;
/** iOS keeps at most 64 pending requests; stay clear of the ceiling. */
const MAX_ALERTS = 60;

/** 09:00 local time on an ISO date, or null when the date is unreadable. */
function atNine(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(`${iso}T00:00:00`);
  if (!Number.isFinite(date.getTime())) return null;
  date.setHours(DELIVERY_HOUR, 0, 0, 0);
  return date;
}

/** The next 09:00 that has not passed, for an alert that is already true. */
function nextMorning(now: Date): Date {
  const at = new Date(now);
  at.setHours(DELIVERY_HOUR, 0, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}

/**
 * The shell's pending alert set, derived from the same alerts the bell shows.
 *
 * A bill or expiry fires at 09:00 on the day it is due. A balance, card or target
 * alert is already true while the app is open, so scheduling it for "now" would
 * only repeat what the page shows; it goes to the next 09:00 instead. Anything in
 * the past is dropped, because iOS would never deliver it.
 */
export function toNativeNotifications(
  notifications: readonly BudgetNotification[],
  now: Date = new Date(),
): NativeNotificationItem[] {
  const byId = new Map<string, NativeNotificationItem>();
  let morning: Date | null = null;
  for (const notice of notifications) {
    let at: Date | null;
    if (notice.kind === 'bill' || notice.kind === 'expiry') {
      const due = atNine(notice.date);
      at = due && due > now ? due : null;
    } else {
      morning ??= nextMorning(now);
      at = morning;
    }
    if (!at || at <= now) continue;
    const title = String(notice.title ?? '').trim();
    if (!title) continue;
    const item: NativeNotificationItem = {
      id: `financehub.${notice.id}`,
      title,
      body: String(notice.detail ?? ''),
      at: at.toISOString(),
      view: notice.view,
    };
    // The same id replaces its earlier schedule rather than stacking a second
    // alert, so the later duplicate wins.
    byId.set(item.id, item);
  }
  return [...byId.values()]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, MAX_ALERTS);
}

/**
 * Hand the alerts to the shell. Inert outside the iPhone app, where the web push
 * path in `push.ts` is the sender instead. Returns how many iOS now holds.
 */
export async function scheduleNativeBudgetNotifications(
  notifications: readonly BudgetNotification[],
  now: Date = new Date(),
): Promise<number> {
  if (!isNativeShell()) return 0;
  const state = await syncNativeNotifications(toNativeNotifications(notifications, now));
  return state?.scheduled ?? 0;
}
