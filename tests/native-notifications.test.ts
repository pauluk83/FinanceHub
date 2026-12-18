import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleNativeBudgetNotifications, toNativeNotifications } from '../app/src/nativeNotifications.ts';
import {
  isDesktopShell,
  scheduleDesktopBudgetNotifications,
} from '../app/src/desktopNotifications.ts';
import type { BudgetNotification } from '../core/notifications.ts';

function notice(overrides: Partial<BudgetNotification> = {}): BudgetNotification {
  return {
    id: 'bill:rent:2026-12-06',
    kind: 'bill',
    severity: 'warning',
    title: 'Rent is due in 1 day',
    detail: '£500.00 · 2026-12-06',
    date: '2026-12-06',
    view: 'bills',
    ...overrides,
  };
}

const at = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);

test('a bill due tomorrow is scheduled at 09:00 with a stable prefixed id', () => {
  const items = toNativeNotifications([notice()], at('2026-12-05T08:00:00'));
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'financehub.bill:rent:2026-12-06');
  const when = new Date(items[0].at);
  assert.equal(when.getHours(), 9);
  assert.equal(when.getDate(), 6);
  assert.equal(when.getMinutes(), 0);
});

test('a bill due today is dropped once its 09:00 has passed', () => {
  const today = notice({ date: '2026-12-05' });
  assert.equal(toNativeNotifications([today], at('2026-12-05T08:59:00')).length, 1);
  assert.equal(toNativeNotifications([today], at('2026-12-05T09:00:00')).length, 0);
});

test('an alert that is already true waits for the next 09:00', () => {
  const balance = notice({ id: 'account:starling:2026-12:negative', kind: 'account', title: 'Starling is below zero', date: '2026-12-05' });
  const early = toNativeNotifications([balance], at('2026-12-05T08:00:00'))[0];
  assert.equal(new Date(early.at).getDate(), 5);
  const late = toNativeNotifications([balance], at('2026-12-05T10:00:00'))[0];
  assert.equal(new Date(late.at).getDate(), 6);
});

test('the same alert id replaces rather than duplicates', () => {
  const items = toNativeNotifications(
    [notice({ title: 'first' }), notice({ title: 'second' })],
    at('2026-12-05T08:00:00'),
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'second');
});

test('an alert with no title is skipped and the schedule is capped', () => {
  const now = at('2026-12-05T08:00:00');
  assert.equal(toNativeNotifications([notice({ title: '   ' })], now).length, 0);
  const many = Array.from({ length: 70 }, (_, index) => notice({ id: `bill:b${index}:2026-12-06` }));
  assert.equal(toNativeNotifications(many, now).length, 60);
});

test('outside the shell nothing is scheduled', async () => {
  assert.equal(await scheduleNativeBudgetNotifications([notice()], at('2026-12-05T08:00:00')), 0);
});

test('the shell receives the set through syncNotifications', async () => {
  const root = globalThis as {
    financehubShell?: { call?: (type: string, payload?: Record<string, unknown>) => Promise<Record<string, unknown>> };
  };
  const previous = root.financehubShell;
  const calls: Array<{ type: string; payload?: Record<string, unknown> }> = [];
  try {
    root.financehubShell = {
      call: async (type, payload) => {
        calls.push({ type, payload });
        return { ok: true, granted: true, scheduled: 1 };
      },
    };
    const count = await scheduleNativeBudgetNotifications([notice()], at('2026-12-05T08:00:00'));
    assert.equal(count, 1);
    assert.equal(calls[0]?.type, 'syncNotifications');
    const items = calls[0]?.payload?.items as Array<{ id: string; at: string; title: string }> | undefined;
    assert.equal(items?.length, 1);
    assert.equal(items?.[0].id, 'financehub.bill:rent:2026-12-06');
    assert.equal((items?.[0] as { view?: string } | undefined)?.view, 'bills');
    assert.match(items?.[0].at ?? '', /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    if (previous === undefined) delete root.financehubShell;
    else root.financehubShell = previous;
  }
});

type DesktopItem = { id: string; title: string; body: string; at: string; view?: string };

async function withDesktopBridge(
  schedule: (items: readonly DesktopItem[]) => Promise<{ supported?: boolean; scheduled?: number } | null>,
  run: () => Promise<void>,
) {
  const root = globalThis as {
    financeHubDesktop?: { notifications?: { schedule?: typeof schedule } };
  };
  const previous = root.financeHubDesktop;
  try {
    root.financeHubDesktop = { notifications: { schedule } };
    await run();
  } finally {
    if (previous === undefined) delete root.financeHubDesktop;
    else root.financeHubDesktop = previous;
  }
}

test('the Windows app receives the same alerts as the phone', async () => {
  const sent: (readonly DesktopItem[])[] = [];
  await withDesktopBridge(async (items) => {
    sent.push(items);
    return { supported: true, scheduled: items.length };
  }, async () => {
    assert.equal(isDesktopShell(), true);
    const count = await scheduleDesktopBudgetNotifications([notice()], at('2026-12-05T08:00:00'));
    assert.equal(count, 1);
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.[0]?.id, 'financehub.bill:rent:2026-12-06');
  assert.equal(sent[0]?.[0]?.title, 'Rent is due in 1 day');
  const when = new Date(sent[0]?.[0]?.at ?? '');
  assert.equal(when.getHours(), 9);
  assert.equal(when.getDate(), 6);
});

test('an empty set still reaches Windows, so a paid bill cannot fire', async () => {
  const sent: (readonly DesktopItem[])[] = [];
  await withDesktopBridge(async (items) => {
    sent.push(items);
    return { supported: true, scheduled: 0 };
  }, async () => {
    assert.equal(await scheduleDesktopBudgetNotifications([], at('2026-12-05T08:00:00')), 0);
  });
  assert.equal(sent.length, 1, 'the main process is told to clear its timers');
  assert.equal(sent[0]?.length, 0);
});

test('outside the desktop app nothing is scheduled', async () => {
  assert.equal(isDesktopShell(), false);
  assert.equal(await scheduleDesktopBudgetNotifications([notice()], at('2026-12-05T08:00:00')), 0);
});
