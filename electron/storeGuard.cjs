'use strict';

/**
 * The rules for the desktop's two local surfaces: the shared browser store on
 * loopback, and the keys the renderer may read through the secure store.
 *
 * They live in their own module so a test can exercise them without starting
 * Electron. Nothing here reads a file or opens a socket.
 */

/** Only these hosts may reach the shared store: the loopback port, two names. */
const LOOPBACK_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

/** A request from a web page or a native client, judged by what it claims to be. */
function storeRequestAllowed(headers, hosts) {
  const host = String(headers?.host ?? '').toLowerCase();
  if (!hosts || !hosts.has(host)) return false;
  const origin = headers?.origin;
  if (typeof origin === 'string' && origin && origin !== 'null' && !LOOPBACK_ORIGIN.test(origin)) return false;
  const referer = headers?.referer;
  if (typeof referer === 'string' && referer) {
    const base = referer.match(/^https?:\/\/[^/]+/)?.[0] ?? '';
    if (!LOOPBACK_ORIGIN.test(base)) return false;
  }
  return true;
}

/**
 * The browser shortcut reaches this port through the dev server's proxy, so it
 * cannot carry a token. A request that claims no browser origin must present the
 * token this launch generated.
 */
function storeRequestAuthorised(headers, token) {
  const origin = headers?.origin;
  const referer = headers?.referer;
  const fromBrowser = (typeof origin === 'string' && origin && origin !== 'null')
    || (typeof referer === 'string' && Boolean(referer));
  if (fromBrowser) return true;
  return Boolean(token) && headers?.['x-financehub-store-token'] === token;
}

/**
 * Keys the renderer may reach: the budget's own keys and the sign-in library's
 * session keys. A key outside these prefixes is refused.
 */
function appStorageKey(key) {
  return typeof key === 'string'
    && key.length > 0
    && key.length <= 200
    && (key.startsWith('financehub.') || key.startsWith('sb-'));
}

/**
 * `financehub://add?amount=4.20&note=Coffee`, the link a Shortcuts action opens.
 * Only known fields are kept, each trimmed, and `note` is the name Shortcuts
 * users know for the comment.
 */
function quickAddFromLink(raw, protocol = 'financehub') {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return { error: 'That FinanceHub link is not understood.' };
  }
  if (url.protocol !== `${protocol}:` || url.host.toLowerCase() !== 'add') {
    return { error: 'That FinanceHub link is not understood.' };
  }
  const allowed = new Set(['amount', 'comments', 'date', 'account', 'type']);
  const draft = {};
  for (const [rawKey, rawValue] of url.searchParams) {
    const key = rawKey === 'note' ? 'comments' : rawKey;
    if (!allowed.has(key)) continue;
    const value = String(rawValue).trim().slice(0, 200);
    if (value) draft[key] = value;
  }
  return { draft };
}

module.exports = {
  appStorageKey,
  quickAddFromLink,
  storeRequestAllowed,
  storeRequestAuthorised,
};
