import type { BudgetNotification } from '../../core/notifications';
import { toNativeNotifications } from './nativeNotifications.ts';
import type { NativeNotificationItem } from './nativeShell.ts';

/**
 * Windows notifications for the desktop app.
 *
 * The app derives its alerts from the live budget, so the page keeps owning the
 * set and hands it to the main process, which owns the clock. A minimised or
 * hidden window still gets the 09:00 bill alert because the timer is in the main
 * process, not in a sleeping web page. The mapping is shared with the iPhone
 * shell (`toNativeNotifications`), so both platforms alert at the same times.
 *
 * Everything here is inert in a browser and on the hosted site.
 */

interface DesktopNotificationReply {
  supported?: boolean;
  scheduled?: number;
}

interface DesktopNotificationBridge {
  status?: () => Promise<DesktopNotificationReply | null>;
  schedule?: (items: readonly NativeNotificationItem[]) => Promise<DesktopNotificationReply | null>;
  onOpen?: (callback: (payload: { view?: string } | null) => void) => () => void;
}

function bridge(): DesktopNotificationBridge | null {
  if (typeof globalThis === 'undefined') return null;
  const root = globalThis as {
    financeHubDesktop?: { notifications?: DesktopNotificationBridge };
  };
  const notifications = root.financeHubDesktop?.notifications;
  return notifications && typeof notifications.schedule === 'function' ? notifications : null;
}

/** True only inside the Electron app, which is the only place toasts exist. */
export function isDesktopShell(): boolean {
  return bridge() !== null;
}

/**
 * Replace the pending Windows alerts with the ones the bell shows now. Returns
 * how many the app is holding; 0 in a browser, or when Windows refuses toasts.
 * An empty list is still sent, so a paid bill cancels its scheduled alert.
 */
export async function scheduleDesktopBudgetNotifications(
  notifications: readonly BudgetNotification[],
  now: Date = new Date(),
): Promise<number> {
  const desktop = bridge();
  if (!desktop?.schedule) return 0;
  const items = toNativeNotifications(notifications, now);
  try {
    const reply = await desktop.schedule(items);
    const scheduled = Number(reply?.scheduled);
    return Number.isFinite(scheduled) && scheduled > 0 ? Math.floor(scheduled) : 0;
  } catch {
    // A refused schedule must not break the app: the bell still shows the alert.
    return 0;
  }
}

/** Whether Windows will show a toast at all, and how many are pending. */
export async function desktopNotificationStatus(): Promise<DesktopNotificationReply | null> {
  const desktop = bridge();
  if (!desktop?.status) return null;
  try {
    return await desktop.status();
  } catch {
    return null;
  }
}

/**
 * A click on a toast. The main process brings the window back first, so the
 * handler only has to open the section the alert came from.
 */
export function onDesktopNotificationOpen(handler: (view: string) => void): () => void {
  const desktop = bridge();
  if (!desktop?.onOpen) return () => {};
  return desktop.onOpen((payload) => {
    const view = typeof payload?.view === 'string' ? payload.view.trim() : '';
    if (view) handler(view);
  });
}
