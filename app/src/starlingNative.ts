import { isNativeShell } from './nativeShell.ts';

/**
 * The Starling personal-API feed on iPhone.
 *
 * WKWebView cannot call Starling directly (no CORS, and the token must not sit
 * in the page), so the shell's local server does the HTTP: it holds the token in
 * the Keychain and exposes the same five calls the Windows bridge offers. The
 * server only answers requests that carry the per-launch token the shell injects
 * into the page.
 */

type StarlingAccount = {
  accountUid: string;
  defaultCategoryUid: string;
  name: string;
  accountType: string;
  currency: string;
  createdAt?: string;
};

type StarlingFeedItem = {
  feedItemUid?: string;
  status?: string;
  direction?: string;
  amount?: { currency?: string; minorUnits?: number } | null;
  transactionTime?: string;
  counterPartyName?: string;
  reference?: string;
  transactionType?: string;
};

type StarlingBalance = {
  currency?: string;
  clearedPence?: number | null;
  effectivePence?: number | null;
  pendingPence?: number | null;
  availablePence?: number | null;
};

type StarlingResult<T> = { ok: boolean; value?: T; error?: string };

export type StarlingBridge = NonNullable<NonNullable<NonNullable<Window['financeHubDesktop']>['bank']>['starling']>;

function localToken(): string {
  const source = (typeof window !== 'undefined' ? window : globalThis) as { __financehubLocalToken?: unknown };
  return typeof source.__financehubLocalToken === 'string' ? source.__financehubLocalToken : '';
}

/** Only the loopback copy of the app can talk to the shell's local server. */
function onLocalOrigin(): boolean {
  return typeof window !== 'undefined'
    && typeof window.location !== 'undefined'
    && /^http:\/\/127\.0\.0\.1:\d+$/.test(window.location.origin);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<StarlingResult<T>> {
  try {
    const response = await fetch(path, {
      ...init,
      headers: { 'X-FinanceHub-Token': localToken(), ...(init.headers ?? {}) },
    });
    const payload = await response.json().catch(() => null) as { ok?: unknown; value?: unknown; error?: unknown } | null;
    if (!payload || typeof payload !== 'object') return { ok: false, error: 'The FinanceHub app did not answer.' };
    if (payload.ok === true) return { ok: true, value: payload.value as T };
    return {
      ok: false,
      error: typeof payload.error === 'string' && payload.error ? payload.error : 'The Starling request failed.',
    };
  } catch {
    return { ok: false, error: 'The FinanceHub app could not be reached.' };
  }
}

const post = (body?: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

function buildBridge(): StarlingBridge {
  return {
    status: () => request<{ hasToken: boolean; secureStorage: boolean }>('/starling/status'),
    saveToken: (token: string) => request<{ hasToken: boolean; secureStorage: boolean }>('/starling/token', post({ token })),
    forget: () => request<{ hasToken: boolean; secureStorage: boolean }>('/starling/forget', post()),
    accounts: () => request<StarlingAccount[]>('/starling/accounts'),
    balance: (params) => request<StarlingBalance>(`/starling/balance?${new URLSearchParams({ accountUid: params.accountUid }).toString()}`),
    transactions: (params) => {
      const query = new URLSearchParams({
        accountUid: params.accountUid,
        categoryUid: params.categoryUid,
        min: params.min,
        max: params.max,
      });
      return request<StarlingFeedItem[]>(`/starling/transactions?${query.toString()}`);
    },
  };
}

let bridge: StarlingBridge | null = null;

/**
 * The shell's Starling bridge, or null on the hosted build and in a browser,
 * where there is no local server behind the page.
 */
export function nativeStarlingBridge(): StarlingBridge | null {
  if (!isNativeShell() || !onLocalOrigin()) return null;
  bridge ??= buildBridge();
  return bridge;
}

/**
 * The Starling bridge this build can reach: the Windows bridge, or the iPhone
 * shell's local server. Null on the hosted site and in a plain browser, where
 * there is nothing to talk to and no button should offer the feed.
 */
export function currentStarlingBridge(): StarlingBridge | null {
  const desktop = typeof window !== 'undefined' ? window.financeHubDesktop?.bank?.starling : undefined;
  return desktop ?? nativeStarlingBridge();
}
