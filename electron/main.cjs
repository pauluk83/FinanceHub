'use strict';
const { app, BrowserWindow, Menu, Notification, dialog, shell, ipcMain, session } = require('electron');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { createSecureStore } = require('./secure-store.cjs');
const {
  appStorageKey,
  quickAddFromLink,
  storeRequestAllowed,
  storeRequestAuthorised,
} = require('./storeGuard.cjs');
const { createWindowsHello, nativeWindowHandle } = require('./windows-hello.cjs');
const { writePdf } = require('./print-pdf.cjs');
const { pdfFileName } = require('./pdf-name.cjs');
const { parseOAuthCallback } = require('./oauthCallback.cjs');
const {
  buildBlockPlan,
  reconstructAsar,
  shouldOfferUpdate,
  validateManifest,
} = require('./update-core.cjs');
const {
  buildHelperLauncher,
  buildInstallHelper,
  canWriteDirectory,
} = require('./update-install.cjs');

let secureStore = null;
let windowsHello = null;
let mainWindow = null;
/** A link or file to hand the page once it has loaded and can take it. */
let pendingOpenScript = null;
let oauthServer = null;
let closeAllowed = false;
let closeRequested = false;
let storeServer = null;
let lastBrowserPing = 0;
let storeStartedAt = 0;
let updateState = { phase: 'idle' };
let updateManifest = null;
let updatePlan = null;
let updateArchivePath = null;
let updateController = null;
let pendingInstall = null;
let installTimer = null;
let installStarted = false;
const OAUTH_PORT = 53682;
const OAUTH_CALLBACK = `http://127.0.0.1:${OAUTH_PORT}/auth/callback`;
const STORE_PORT = 53683;
const AI_ORIGIN = 'https://financehub-uk.pages.dev';
const STARLING_API = 'https://api.starlingbank.com/api/v2';
const STARLING_TOKEN_KEY = 'bank.starling.personal-token';
const UPDATE_MANIFEST_URL = 'https://github.com/pauluk83/FinanceHub/releases/latest/download/update-manifest.json';
const UPDATE_ARCHIVE_URL = 'https://github.com/pauluk83/FinanceHub/releases/latest/download/FinanceHub-app.asar';
const SERVE_ONLY = process.argv.includes('--serve');
// AppX/Store packages are updated by the Microsoft Store. The host sets
// process.windowsStore; financeHubStore also covers local package tests and WACK.
const STORE_BUILD = (() => {
  if (process.windowsStore === true) return true;
  try {
    return require('../package.json').financeHubStore === true;
  } catch {
    return false;
  }
})();
const STORE_STARTUP_TIMEOUT = 2 * 60 * 1000;
// OAuth redirects leave the FinanceHub page for several minutes, so the store must
// outlive the 30-second browser heartbeat long enough for sign-in to return.
const BROWSER_IDLE_TIMEOUT = 15 * 60 * 1000;
// The shared browser store is a loopback service. Only this app's own origins may
// talk to it, and a client with no browser origin must present the launch token.
const STORE_HOSTS = new Set([`127.0.0.1:${STORE_PORT}`, `localhost:${STORE_PORT}`]);
const STORE_TOKEN = crypto.randomUUID();
// Alerts are the only permission the page asks for. Everything else stays off.
const ALLOWED_PERMISSIONS = new Set(['notifications']);
// A file the OS opened for the app: a CSV from Explorer or a share.
const OPENABLE_EXTENSIONS = new Set(['.csv', '.txt']);
const MAX_OPEN_FILE_BYTES = 5 * 1024 * 1024;
const APP_PROTOCOL = 'financehub';

function appPageUrl() {
  return pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href;
}

function isAppPage(url) {
  const page = appPageUrl();
  return url === page || url.startsWith(`${page}#`) || url.startsWith(`${page}?`);
}

function isTrustedSender(event) {
  try {
    return isAppPage(event.senderFrame?.url ?? '');
  } catch {
    return false;
  }
}

function openExternalHttps(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    void shell.openExternal(parsed.toString());
    return true;
  } catch {
    return false;
  }
}

function installWebContentsGuards() {
  app.on('web-contents-created', (_event, contents) => {
    const blockNavigation = (event, url) => {
      if (isAppPage(url)) return;
      event.preventDefault();
      openExternalHttps(url);
    };

    contents.on('will-navigate', blockNavigation);
    contents.on('will-redirect', blockNavigation);
    contents.setWindowOpenHandler(({ url }) => {
      openExternalHttps(url);
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function oauthPage(title, message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{margin:0;background:#0a101c;color:#e6edf7;font:16px/1.5 Segoe UI,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:32rem;padding:2rem;border:1px solid #2b3f60;border-radius:14px;background:#101a2b}h1{margin:0 0 .6rem;font-size:1.35rem}p{margin:0;color:#8fa3bf}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`;
}

function registerOAuthCallback() {
  ipcMain.on('oauth:open-external', (event, url) => {
    if (!isTrustedSender(event)) {
      console.error('Rejected OAuth request from an untrusted renderer');
      return;
    }
    if (!openExternalHttps(url)) console.error('Rejected OAuth URL');
  });

  oauthServer = http.createServer((req, res) => {
    // The loopback callback is a forgery target, so every decision (host, method,
    // path, payload bounds) lives in a pure module with its own tests.
    const callback = parseOAuthCallback({
      host: req.headers.host ?? '',
      method: req.method,
      url: req.url ?? '/',
      port: OAUTH_PORT,
    });
    if (callback.status === 403) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    if (callback.status === 404) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    if (callback.status === 400) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Bad request');
      return;
    }

    const { code, error } = callback;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('oauth:callback', { code, error });
    }

    const title = error || !code ? 'Sign-in failed' : 'Sign-in complete';
    const message = error || !code
      ? (error || 'The provider did not return an authorization code.')
      : 'You can close this tab and return to FinanceHub.';
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(oauthPage(title, message));
  });

  oauthServer.on('error', (error) => {
    console.error('OAuth callback server unavailable:', error);
    oauthServer = null;
  });
  oauthServer.listen(OAUTH_PORT, '127.0.0.1', () => {
    console.log(`OAuth callback listening at ${OAUTH_CALLBACK}`);
  });
}

async function starlingToken() {
  if (!secureStore) throw new Error('Secure local storage is unavailable');
  const token = await secureStore.get(STARLING_TOKEN_KEY);
  if (!token) throw new Error('Save a Starling personal access token first');
  return token;
}

function validStarlingToken(token) {
  return typeof token === 'string' && /^\S{20,4096}$/.test(token.trim());
}

function starlingDate(value) {
  const text = typeof value === 'string' ? value : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function starlingDateRangeProblem(min, max) {
  const start = starlingDate(min);
  const end = starlingDate(max);
  if (!start || !end) return 'Choose a valid start and end date.';
  if (end < start) return 'The end date must not be before the start date.';
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
  if (days > 365) return 'Starling allows at most one year of transactions per request.';
  return null;
}

async function starlingRequest(path) {
  const token = await starlingToken();
  const response = await fetchWithTimeout(`${STARLING_API}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': `FinanceHub/${app.getVersion()}`,
    },
  }, 20000);
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error('Starling rejected the personal access token. Create a new token and try again.');
    if (response.status === 403) throw new Error('Starling did not grant this token the account:read and transaction:read scopes.');
    if (response.status === 429) throw new Error('Starling is rate-limiting this app. Wait a moment and try again.');
    if (response.status === 400) throw new Error('Starling rejected the date range or account. Check the account and the open period.');
    const detail = payload && typeof payload === 'object' && typeof payload.error_description === 'string'
      ? ` ${payload.error_description.slice(0, 160)}`
      : '';
    throw new Error(`Starling returned HTTP ${response.status}.${detail}`);
  }
  return payload;
}

function registerStarlingBank() {
  const reply = async (event, action) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Untrusted renderer' };
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'The Starling request failed',
      };
    }
  };

  ipcMain.handle('bank:starling:status', (event) => reply(event, async () => ({
    hasToken: Boolean(secureStore ? await secureStore.get(STARLING_TOKEN_KEY) : null),
    secureStorage: Boolean(secureStore),
  })));

  ipcMain.handle('bank:starling:save-token', (event, token) => reply(event, async () => {
    if (!secureStore) throw new Error('Secure local storage is unavailable');
    if (!validStarlingToken(token)) throw new Error('Paste a valid Starling personal access token');
    await secureStore.set(STARLING_TOKEN_KEY, token.trim());
    return { hasToken: true, secureStorage: true };
  }));

  ipcMain.handle('bank:starling:forget', (event) => reply(event, async () => {
    if (!secureStore) throw new Error('Secure local storage is unavailable');
    secureStore.remove(STARLING_TOKEN_KEY);
    return { hasToken: false, secureStorage: true };
  }));

  ipcMain.handle('bank:starling:accounts', (event) => reply(event, async () => {
    const payload = await starlingRequest('/accounts');
    const accounts = Array.isArray(payload?.accounts) ? payload.accounts : [];
    return accounts
      .map((account) => ({
        accountUid: account?.accountUid,
        defaultCategoryUid: account?.defaultCategory ?? account?.defaultCategoryUid,
        name: account?.name,
        accountType: account?.accountType,
        currency: account?.currency,
        createdAt: account?.createdAt,
      }))
      .filter((account) => typeof account.accountUid === 'string'
        && typeof account.defaultCategoryUid === 'string'
        && typeof account.name === 'string');
  }));

  ipcMain.handle('bank:starling:balance', (event, params) => reply(event, async () => {
    const accountUid = typeof params?.accountUid === 'string' ? params.accountUid : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(accountUid)) {
      throw new Error('Choose a valid Starling account first');
    }
    const payload = await starlingRequest(`/accounts/${encodeURIComponent(accountUid)}/balance`);
    const pence = (value) => (value && typeof value === 'object' && Number.isSafeInteger(value.minorUnits)
      ? value.minorUnits
      : null);
    return {
      currency: payload?.clearedBalance?.currency ?? payload?.effectiveBalance?.currency ?? '',
      clearedPence: pence(payload?.clearedBalance),
      effectivePence: pence(payload?.effectiveBalance),
      pendingPence: pence(payload?.pendingTransactions),
      availablePence: pence(payload?.availableToSpend),
    };
  }));

  ipcMain.handle('bank:starling:transactions', (event, params) => reply(event, async () => {
    const accountUid = typeof params?.accountUid === 'string' ? params.accountUid : '';
    const categoryUid = typeof params?.categoryUid === 'string' ? params.categoryUid : '';
    const min = starlingDate(params?.min);
    const max = starlingDate(params?.max);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(accountUid)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(categoryUid)) {
      throw new Error('Choose a valid Starling account first');
    }
    const rangeProblem = starlingDateRangeProblem(min, max);
    if (rangeProblem) throw new Error(rangeProblem);
    const query = new URLSearchParams({
      minTransactionTimestamp: `${min}T00:00:00.000Z`,
      maxTransactionTimestamp: `${max}T23:59:59.999Z`,
    });
    const payload = await starlingRequest(
      `/feed/account/${encodeURIComponent(accountUid)}/category/${encodeURIComponent(categoryUid)}/transactions-between?${query.toString()}`,
    );
    const feedItems = Array.isArray(payload?.feedItems) ? payload.feedItems : [];
    return feedItems.map((item) => ({
      feedItemUid: item?.feedItemUid,
      status: item?.status,
      direction: item?.direction,
      amount: item?.amount && typeof item.amount === 'object' ? {
        currency: item.amount.currency,
        minorUnits: item.amount.minorUnits ?? item.amount.minorUnit,
      } : null,
      transactionTime: item?.transactionTime,
      counterPartyName: item?.counterPartyName,
      reference: item?.reference,
      transactionType: item?.transactionType,
    }));
  }));
}

/**
 * FinanceHub's AI agent is hosted on camelRun behind the same Cloudflare Pages
 * function the hosted site uses. The renderer cannot call HTTPS from file://
 * without loosening its CSP, and the tenant key never leaves the server, so the
 * main process makes the call and returns only the JSON reply.
 */
function registerAiBridge() {
  const reply = async (event, action) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Untrusted renderer' };
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error && error.message ? error.message : 'The FinanceHub agent could not answer.',
      };
    }
  };

  const request = async (path, { method = 'GET', body, token } = {}) => {
    const accessToken = typeof token === 'string' ? token.trim() : '';
    let response;
    try {
      response = await fetchWithTimeout(`${AI_ORIGIN}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, 60000);
    } catch {
      throw new Error('Could not reach the FinanceHub agent. Check the connection and try again.');
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && typeof payload.error === 'string' && payload.error
        ? payload.error
        : `The FinanceHub agent answered ${response.status}.`;
      throw new Error(message);
    }
    if (!payload || typeof payload !== 'object') {
      throw new Error('The FinanceHub agent returned an unreadable reply.');
    }
    return payload;
  };

  ipcMain.handle('ai:status', (event, live, token) => reply(event, () => request(`/api/ai/status${live ? '?live=1' : ''}`, { token })));
  ipcMain.handle('ai:chat', (event, payload, token) => reply(event, () => request('/api/ai/chat', { method: 'POST', body: payload, token })));
  ipcMain.handle('ai:guess', (event, payload, token) => reply(event, () => request('/api/ai/guess', { method: 'POST', body: payload, token })));
  ipcMain.handle('ai:brief', (event, payload, token) => reply(event, () => request('/api/ai/brief', { method: 'POST', body: payload, token })));
  ipcMain.handle('ai:reset', (event, payload, token) => reply(event, () => request('/api/ai/reset', { method: 'POST', body: payload, token })));
}


function registerSecureStorage() {
  try {
    secureStore = createSecureStore(path.join(app.getPath('userData'), 'financehub.sqlite'));
  } catch (error) {
    console.error('Unable to open the secure local database:', error);
  }

  const reply = async (event, action) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Untrusted renderer' };
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Secure storage failed',
      };
    }
  };

  const requireKey = (key) => {
    if (!appStorageKey(key)) throw new Error('This storage key is not available to the app.');
    return key;
  };

  ipcMain.handle('secure-storage:get', (event, key) => reply(event, async () => secureStore ? secureStore.get(requireKey(key)) : null));
  ipcMain.handle('secure-storage:set', (event, key, value) => reply(event, async () => {
    if (!secureStore) throw new Error('Secure local storage is unavailable');
    await secureStore.set(requireKey(key), value);
    return null;
  }));
  ipcMain.handle('secure-storage:remove', (event, key) => reply(event, async () => {
    if (!secureStore) throw new Error('Secure local storage is unavailable');
    secureStore.remove(requireKey(key));
    return null;
  }));
  ipcMain.handle('secure-storage:compact', (event) => reply(event, async () => {
    if (!secureStore) throw new Error('Secure local storage is unavailable');
    return secureStore.compact();
  }));
}

/**
 * Windows Hello: the app lock and the saved vault passphrase both go through
 * this. The passphrase is only released after a real Hello verification, and
 * only when the opt-in preference is on.
 */
function registerWindowsHello() {
  windowsHello = createWindowsHello({ getSecureStore: () => secureStore });

  const reply = async (event, action) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Untrusted renderer' };
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Windows Hello failed' };
    }
  };

  ipcMain.handle('windows-hello:status', (event) => reply(event, () => windowsHello.status()));
  ipcMain.handle('windows-hello:verify', (event, message) => reply(event, () => windowsHello.verify({
    hwnd: nativeWindowHandle(mainWindow),
    message: typeof message === 'string' ? message : 'Unlock FinanceHub',
  })));
  ipcMain.handle('windows-hello:relock', (event) => reply(event, () => windowsHello.lock()));
  ipcMain.handle('vault-passphrase:read', (event) => reply(event, () => windowsHello.readPassphrase()));
  ipcMain.handle('vault-passphrase:save', (event, passphrase) => reply(event, () => windowsHello.savePassphrase(passphrase)));
  ipcMain.handle('vault-passphrase:forget', (event) => reply(event, () => windowsHello.forgetPassphrase()));
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, limit = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function sharedStoreKey(key) {
  return typeof key === 'string' && key.startsWith('financehub.') && key.length <= 200;
}

/** A path the OS opened, when it is a small text file the Import view can read. */
function openableFile(candidate) {
  try {
    const resolved = path.resolve(String(candidate));
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > MAX_OPEN_FILE_BYTES) return null;
    if (!OPENABLE_EXTENSIONS.has(path.extname(resolved).toLowerCase())) return null;
    return resolved;
  } catch {
    return null;
  }
}

/** Runs a prepared script once the page is there to receive it. */
function flushOpenScript() {
  const script = pendingOpenScript;
  if (!script) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return;
  void mainWindow.webContents.executeJavaScript(script)
    .then(() => { if (pendingOpenScript === script) pendingOpenScript = null; })
    .catch(() => { /* a reload is starting; did-finish-load tries again */ });
}

/**
 * A link or file from the OS. The page already listens for the same events the
 * iPhone shell fires, so the same code path opens Import or the Add form.
 */
function openTarget(target) {
  if (typeof target !== 'string' || !target) return false;
  if (target.toLowerCase().startsWith(`${APP_PROTOCOL}:`)) {
    const link = quickAddFromLink(target, APP_PROTOCOL);
    if (!link) return false;
    const detail = link.error ? { message: link.error } : link.draft;
    const name = link.error ? 'financehub:native-linkError' : 'financehub:native-add';
    const parked = link.error ? '' : `window.__financehubPendingAdd = ${JSON.stringify(link.draft)}; `;
    pendingOpenScript = `${parked}window.dispatchEvent(new CustomEvent(${JSON.stringify(name)}, { detail: ${JSON.stringify(detail)} }));`;
    flushOpenScript();
    return true;
  }
  const file = openableFile(target);
  if (!file) return false;
  try {
    const payload = { name: path.basename(file), text: fs.readFileSync(file, 'utf8') };
    pendingOpenScript = `window.__financehubPendingImport = ${JSON.stringify(payload)}; `
      + `window.dispatchEvent(new CustomEvent('financehub:native-file', { detail: ${JSON.stringify(payload)} }));`;
    flushOpenScript();
    return true;
  } catch {
    return false;
  }
}

/** The first argument that is a FinanceHub link or an openable file. */
function targetFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  return argv.slice(1).find((arg) => typeof arg === 'string'
    && (arg.toLowerCase().startsWith(`${APP_PROTOCOL}:`) || OPENABLE_EXTENSIONS.has(path.extname(arg).toLowerCase())))
    ?? null;
}

function openLaunchArgv(argv) {
  const target = targetFromArgv(argv);
  if (target) openTarget(target);
}

function startStoreServer() {
  if (storeServer) return;
  storeStartedAt = Date.now();
  storeServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${STORE_PORT}`);
      if (!storeRequestAllowed(req.headers, STORE_HOSTS)) {
        sendJson(res, 403, { ok: false, error: 'This request did not come from FinanceHub.' });
        return;
      }
      if (url.pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, store: Boolean(secureStore) });
        return;
      }
      if (url.pathname === '/api/ping' && req.method === 'POST') {
        lastBrowserPing = Date.now();
        sendJson(res, 200, { ok: true });
        return;
      }
      if (url.pathname === '/api/store') {
        lastBrowserPing = Date.now();
        if (!storeRequestAuthorised(req.headers, STORE_TOKEN)) {
          sendJson(res, 403, { ok: false, error: 'The shared store needs a token from this launch.' });
          return;
        }
        if (!secureStore) {
          sendJson(res, 503, { ok: false, error: 'The desktop secure store is unavailable.' });
          return;
        }
        if (req.method === 'GET') {
          const values = Object.fromEntries(
            Object.entries(await secureStore.list()).filter(([key]) => sharedStoreKey(key)),
          );
          sendJson(res, 200, { ok: true, values });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          if (!sharedStoreKey(body?.key)) {
            sendJson(res, 400, { ok: false, error: 'This key is not available through the shared browser store.' });
            return;
          }
          if (body.value === null) secureStore.remove(body.key);
          else if (typeof body.value === 'string') await secureStore.set(body.key, body.value);
          else {
            sendJson(res, 400, { ok: false, error: 'A string value or null is required.' });
            return;
          }
          sendJson(res, 200, { ok: true });
          return;
        }
      }
      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (error) {
      console.error('Shared store request failed:', error);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'The shared data store could not complete this request.' });
      else res.end();
    }
  });
  storeServer.on('error', (error) => {
    console.error(`Shared store unavailable on 127.0.0.1:${STORE_PORT}:`, error);
    storeServer = null;
  });
  storeServer.listen(STORE_PORT, '127.0.0.1', () => {
    console.log(`Shared store listening at http://127.0.0.1:${STORE_PORT}`);
  });
}

function watchStoreHost() {
  setInterval(() => {
    if (mainWindow) return;
    const now = Date.now();
    if (!lastBrowserPing) {
      if (now - storeStartedAt > STORE_STARTUP_TIMEOUT) app.quit();
      return;
    }
    if (now - lastBrowserPing > BROWSER_IDLE_TIMEOUT) app.quit();
  }, 10000);
}

function publishUpdate(patch) {
  updateState = { ...updateState, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('updater:state', updateState);
  }
  return updateState;
}

function resetUpdateState() {
  updateManifest = null;
  updatePlan = null;
  updateArchivePath = null;
}

function safeUpdateError(error) {
  if (error && typeof error === 'object' && 'syscall' in error) {
    return 'The update could not be written to disk. Check free space and folder permissions, then try again.';
  }
  const text = error instanceof Error ? error.message : String(error);
  return text
    .replace(/[A-Za-z]:\\[^\s]+/g, '[local path]')
    .replace(/https?:\/\/\S+/g, '[remote address]')
    .slice(0, 240);
}

function installedAsarPath() {
  return path.join(process.resourcesPath, 'app.asar');
}

/**
 * The Windows Hello helper sits outside app.asar, so a delta update that only
 * swaps the asar cannot install it. Until the helper is present, an in-app
 * update has to go through the full installer.
 */
function windowsHelloInstalled() {
  if (process.platform !== 'win32' || !app.isPackaged) return true;
  const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'electron', 'windows-hello', 'FinanceHub-Hello.exe');
  return fs.existsSync(unpacked);
}


async function readInstalledAsar() {
  try {
    return await fs.promises.readFile(installedAsarPath());
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Same-tag releases replace assets, so bypass GitHub's download CDN cache. */
function freshDownloadUrl(url) {
  return `${url}${url.includes('?') ? '&' : '?'}cb=${Date.now()}`;
}

/**
 * The archive asset this manifest names. A same-version rebuild publishes its own
 * build-id copy, so the manifest and the bytes it hashes always belong together;
 * a manifest without a name uses the stable asset.
 */
function updateArchiveUrl(manifest) {
  const name = manifest?.asar?.name;
  return name ? UPDATE_ARCHIVE_URL.replace(/[^/]+$/, name) : UPDATE_ARCHIVE_URL;
}

function updateAvailable(manifest, plan, requiresFullInstaller, requiresElevation) {
  return {
    phase: 'available',
    version: manifest.version,
    buildId: manifest.buildId,
    notes: manifest.notes,
    totalBytes: manifest.asar.size,
    downloadBytes: plan.downloadBytes,
    reusedBytes: plan.reusedBytes,
    changedBlocks: plan.changedBlocks,
    totalBlocks: plan.totalBlocks,
    requiresFullInstaller,
    requiresElevation,
    downloadedBytes: 0,
    speedBps: 0,
    etaSeconds: null,
    error: null,
  };
}

async function checkForUpdate(current) {
  if (STORE_BUILD) return publishUpdate({ phase: 'unsupported' });
  if (!app.isPackaged) return publishUpdate({ phase: 'unsupported' });
  if (['downloading', 'ready', 'installing'].includes(updateState.phase)) return updateState;
  if (!current || typeof current.buildId !== 'string' || current.version !== app.getVersion()) {
    throw new Error('The running build information is invalid');
  }

  resetUpdateState();
  publishUpdate({ phase: 'checking', currentVersion: app.getVersion(), currentBuildId: current.buildId, error: null });

  try {
    const response = await fetchWithTimeout(freshDownloadUrl(UPDATE_MANIFEST_URL), { cache: 'no-store' });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const text = await response.text();
    if (text.length > 1024 * 1024) throw new Error('The update manifest is too large');
    const manifest = validateManifest(JSON.parse(text));

    // The build time orders two builds of the same version, so a publish that
    // was made before this build can never replace it.
    const builtAt = typeof current.builtAt === 'string' ? current.builtAt : '';
    if (!shouldOfferUpdate({ version: app.getVersion(), buildId: current.buildId, builtAt }, manifest)) {
      return publishUpdate({ phase: 'current' });
    }

    const oldAsar = await readInstalledAsar();
    const plan = buildBlockPlan(oldAsar, manifest);
    const requiresFullInstaller = Boolean(
      manifest.runtime?.electron && manifest.runtime.electron !== process.versions.electron,
    ) || !windowsHelloInstalled();
    const requiresElevation = process.platform === 'win32'
      && !canWriteDirectory(path.dirname(installedAsarPath()));
    updateManifest = manifest;
    updatePlan = plan;
    return publishUpdate(updateAvailable(manifest, plan, requiresFullInstaller, requiresElevation));
  } catch (error) {
    console.error('Update check failed:', error);
    return publishUpdate({
      phase: 'check-error',
      error: 'Could not check GitHub for a newer build. FinanceHub will keep working normally.',
    });
  }
}

function runPowerShellLauncher(powershell, command, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(powershell, [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-Command',
      command,
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ status: 1, stderr: 'The update helper did not respond.' });
    }, timeoutMs);
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4000); });
    child.on('error', (error) => finish({ status: 1, stderr: error.message }));
    child.on('close', (code) => finish({ status: code ?? 1, stderr }));
  });
}

async function downloadUpdate() {
  if (STORE_BUILD) throw new Error('Updates are managed by the Microsoft Store');
  if (updateState.phase !== 'available') throw new Error('No update is ready to download');
  if (updateState.requiresFullInstaller) throw new Error('This update needs the full installer');
  if (!updateManifest || !updatePlan) throw new Error('The update manifest is unavailable');

  const manifest = updateManifest;
  const plan = updatePlan;
  const archiveUrl = updateArchiveUrl(manifest);
  const controller = new AbortController();
  updateController = controller;
  const started = Date.now();
  let lastProgressAt = 0;
  let fullArchive = null;

  publishUpdate({
    phase: 'downloading',
    downloadedBytes: 0,
    speedBps: 0,
    etaSeconds: null,
    error: null,
  });

  try {
    const oldAsar = await readInstalledAsar();
    let archive = null;
    for (let attempt = 0; archive === null; attempt += 1) {
      try {
        archive = await reconstructAsar({
          oldAsar: oldAsar ?? Buffer.alloc(0),
          manifest,
          plan,
          readRemote: async (start, end) => {
            const response = await fetch(freshDownloadUrl(archiveUrl), {
          headers: {
            Range: `bytes=${start}-${end}`,
            'Cache-Control': 'no-cache',
            Accept: 'application/octet-stream',
          },
          redirect: 'follow',
          signal: controller.signal,
        });
        if (response.status === 206) {
          return Buffer.from(await response.arrayBuffer());
        }
        // GitHub normally answers a range with 206. If a proxy ignores Range,
        // keep the full body once and slice it rather than downloading it per range.
        if (response.status === 200) {
          if (!fullArchive) {
            fullArchive = Buffer.from(await response.arrayBuffer());
            if (fullArchive.length !== manifest.asar.size) throw new Error('GitHub returned an unexpected update archive');
          }
          return fullArchive.subarray(start, end + 1);
        }
        throw new Error(`GitHub answered ${response.status} for the update download`);
      },
          onProgress: ({ downloadedBytes, totalBytes }) => {
            const now = Date.now();
            if (now - lastProgressAt < 120 && downloadedBytes < totalBytes) return;
            lastProgressAt = now;
            const seconds = Math.max((now - started) / 1000, 0.2);
            const speedBps = downloadedBytes / seconds;
            publishUpdate({
              downloadedBytes,
              speedBps,
              etaSeconds: speedBps > 0 ? Math.max(0, Math.round((totalBytes - downloadedBytes) / speedBps)) : null,
            });
          },
        });
      } catch (error) {
        // A same-version rebuild can replace the archive while its ranges are being
        // read, which shows up as a failed block checksum. One clean retry settles
        // that before the user is told the download is broken.
        const retriable = !controller.signal.aborted
          && attempt === 0
          && /checksum|different update range|unexpected update archive/i.test(String(error?.message ?? error));
        if (!retriable) throw error;
        fullArchive = null;
        publishUpdate({ phase: 'downloading', downloadedBytes: 0, speedBps: 0, etaSeconds: null, error: null });
      }
    }

    const directory = path.join(app.getPath('userData'), 'updates', manifest.buildId);
    await fs.promises.mkdir(directory, { recursive: true });
    // Electron's fs shim treats a path ending in `.asar` as an archive. Stage
    // under a neutral extension; the helper copies it to the real app.asar path.
    const staged = path.join(directory, 'FinanceHub-update.package');
    await fs.promises.writeFile(staged, archive);
    updateArchivePath = staged;
    return publishUpdate({
      phase: 'ready',
      downloadedBytes: plan.downloadBytes,
      speedBps: Math.round(plan.downloadBytes / Math.max((Date.now() - started) / 1000, 0.2)),
      etaSeconds: 0,
      verified: true,
      error: null,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      return publishUpdate({
        phase: 'available',
        downloadedBytes: 0,
        speedBps: 0,
        etaSeconds: null,
        error: null,
      });
    }
    console.error('Update download failed:', error);
    return publishUpdate({
      phase: 'error',
      error: safeUpdateError(error),
      canRetry: true,
    });
  } finally {
    updateController = null;
  }
}

function cancelUpdateDownload() {
  updateController?.abort();
  updateController = null;
  return publishUpdate({
    phase: 'available',
    downloadedBytes: 0,
    speedBps: 0,
    etaSeconds: null,
    error: null,
  });
}

async function startUpdateHelper(pending) {
  const directory = path.dirname(pending.staged);
  const script = path.join(directory, 'install-update.ps1');
  const log = path.join(directory, 'install.log');
  const elevated = pending.elevated === true;
  const body = buildInstallHelper({
    appPid: process.pid,
    staged: pending.staged,
    target: pending.target,
    log,
    exe: pending.exe,
    sha256: pending.sha256,
    elevated,
  });
  fs.writeFileSync(script, body, 'utf8');
  const encoded = Buffer.from(body, 'utf16le').toString('base64');

  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const started = await runPowerShellLauncher(
    powershell,
    buildHelperLauncher({ powershell, encoded, elevated }),
    elevated ? 120000 : 15000,
  );
  if (started.status !== 0) {
    if (elevated) {
      throw new Error('Administrator permission is needed to replace the app files. Approve the Windows prompt, then try again.');
    }
    throw new Error((started.stderr || 'The update helper did not start').trim());
  }
}

async function performInstallAndQuit() {
  if (!pendingInstall || installStarted) return;
  installStarted = true;
  if (installTimer) clearTimeout(installTimer);
  installTimer = null;
  try {
    await startUpdateHelper(pendingInstall);
    pendingInstall = null;
    closeAllowed = true;
    app.quit();
  } catch (error) {
    installStarted = false;
    pendingInstall = null;
    closeAllowed = false;
    console.error('Update install could not start:', error);
    const message = error instanceof Error && /Administrator permission/i.test(error.message)
      ? error.message
      : 'The update could not be started. FinanceHub is still running your current build.';
    publishUpdate({ phase: 'ready', error: message });
  }
}

function installUpdate() {
  if (STORE_BUILD) throw new Error('Updates are managed by the Microsoft Store');
  if (updateState.phase !== 'ready' || !updateArchivePath) throw new Error('No downloaded update is ready');
  if (!app.isPackaged) throw new Error('Updates can only be installed from the packaged app');
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('The FinanceHub window is not available');

  const expectedHash = updateManifest?.asar?.sha256;
  if (typeof expectedHash !== 'string' || !/^[0-9a-f]{64}$/.test(expectedHash)) {
    throw new Error('The downloaded update has no checksum to verify');
  }
  const target = installedAsarPath();
  // Windows access checks can report Program Files as writable while the copy
  // still gets access denied. Probe the folder with a real file so the helper
  // asks for one UAC prompt only when the install folder actually needs it.
  const elevated = !canWriteDirectory(path.dirname(target));

  pendingInstall = { staged: updateArchivePath, target, exe: process.execPath, sha256: expectedHash, elevated };
  installStarted = false;
  publishUpdate({ phase: 'installing', error: null, requiresElevation: elevated });
  mainWindow.webContents.send('app:before-close');
  if (installTimer) clearTimeout(installTimer);
  installTimer = setTimeout(() => {
    if (pendingInstall && !installStarted) void performInstallAndQuit();
  }, 8000);
  return { ok: true };
}

function registerUpdater() {
  if (STORE_BUILD) {
    // The renderer does not mount the update prompt in Store mode. Keep a
    // harmless handler so a stale page cannot reach the GitHub updater.
    ipcMain.handle('updater:check', (event) => {
      if (!isTrustedSender(event)) throw new Error('Untrusted renderer');
      return { phase: 'unsupported' };
    });
    return;
  }
  ipcMain.handle('updater:check', async (event, current) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted renderer');
    return checkForUpdate(current);
  });
  ipcMain.handle('updater:download', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted renderer');
    return downloadUpdate();
  });
  ipcMain.handle('updater:cancel', (event) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted renderer');
    return cancelUpdateDownload();
  });
  ipcMain.handle('updater:install', (event) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted renderer');
    try {
      return installUpdate();
    } catch (error) {
      return { ok: false, error: safeUpdateError(error) };
    }
  });
}

function registerPrint() {
  ipcMain.handle('print:pdf', async (event, payload) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Untrusted renderer' };
    const html = typeof payload?.html === 'string' ? payload.html : '';
    if (!html.trim()) return { ok: false, error: 'The report had no content' };

    // Ask for the file first: rendering a report only to lose the path is worse
    // than the other way round, and a cancel costs nothing.
    const options = {
      title: 'Save report as PDF',
      defaultPath: path.join(app.getPath('documents'), pdfFileName(payload?.filename)),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    };
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const target = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (target.canceled || !target.filePath) return { ok: false, canceled: true };

    try {
      const bytes = await writePdf(html, target.filePath);
      return { ok: true, path: target.filePath, bytes };
    } catch (error) {
      console.error('Could not write the report PDF:', error);
      return { ok: false, error: 'The PDF could not be saved' };
    }
  });
}

/** Alerts the page scheduled, by alert id, so a new set replaces the old one. */
const notificationTimers = new Map();
/** setTimeout stores a signed 32-bit delay, so a far-away alert is re-armed. */
const MAX_NOTIFICATION_DELAY = 2 ** 31 - 1;
/** The same ceiling the iPhone shell keeps, so both platforms agree. */
const NOTIFICATION_LIMIT = 60;

function clearNotificationTimers() {
  for (const timer of notificationTimers.values()) clearTimeout(timer);
  notificationTimers.clear();
}

/** Bring the window back, or make one when the page was closed. */
function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

/** A tap on a toast opens the section the alert belongs to. */
function openNotificationView(view) {
  focusMainWindow();
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const deliver = () => {
    if (win.isDestroyed()) return;
    try {
      win.webContents.send('notifications:open', { view: typeof view === 'string' ? view : '' });
    } catch (error) {
      console.error('Could not tell the page which alert was opened:', error);
    }
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', deliver);
  else deliver();
}

function showBudgetNotification(item) {
  notificationTimers.delete(item.id);
  if (!Notification.isSupported()) return;
  const toast = new Notification({ title: item.title, body: item.body, silent: false });
  toast.on('click', () => openNotificationView(item.view));
  toast.show();
}

/**
 * Arm one alert. A far date is re-armed when the timer that can wait no longer
 * fires, so a bill due in a year still arrives instead of firing at once.
 */
function armBudgetNotification(item) {
  const delay = Date.parse(item.at) - Date.now();
  if (!Number.isFinite(delay) || delay < 0) return;
  if (delay > MAX_NOTIFICATION_DELAY) {
    notificationTimers.set(item.id, setTimeout(() => armBudgetNotification(item), MAX_NOTIFICATION_DELAY));
    return;
  }
  notificationTimers.set(item.id, setTimeout(() => showBudgetNotification(item), delay));
}

/** Keep the fields a toast needs, and drop anything the page got wrong. */
function cleanNotificationItems(value) {
  if (!Array.isArray(value)) return [];
  const items = [];
  const seen = new Set();
  for (const raw of value) {
    if (items.length >= NOTIFICATION_LIMIT) break;
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const when = Date.parse(typeof raw.at === 'string' ? raw.at : '');
    if (!id || id.length > 200 || !title || !Number.isFinite(when) || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      title: title.slice(0, 120),
      body: typeof raw.body === 'string' ? raw.body.slice(0, 240) : '',
      at: new Date(when).toISOString(),
      view: typeof raw.view === 'string' ? raw.view.slice(0, 40) : '',
    });
  }
  return items;
}

/**
 * Windows notifications. The page owns the alert set; the main process owns the
 * clock, so a minimised or hidden window still gets its bill alert at 09:00.
 */
function registerNotifications() {
  ipcMain.handle('notifications:status', (event) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted renderer');
    return { supported: Notification.isSupported(), scheduled: notificationTimers.size };
  });
  ipcMain.handle('notifications:schedule', (event, items) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted renderer');
    // A new list replaces the old one, so a bill that was paid cannot fire.
    clearNotificationTimers();
    for (const item of cleanNotificationItems(items)) armBudgetNotification(item);
    return { scheduled: notificationTimers.size, supported: Notification.isSupported() };
  });
}

function registerWindowClose() {
  ipcMain.on('app:close-ready', (event) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (event.sender !== mainWindow.webContents) return;
    if (pendingInstall) {
      void performInstallAndQuit();
      return;
    }
    closeAllowed = true;
    mainWindow.close();
  });
}

function buildApplicationMenu() {
  const viewItems = [
    ...(!app.isPackaged ? [
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
    ] : []),
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];

  return Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [{ role: 'quit' }],
    },
    {
      label: 'View',
      submenu: viewItems,
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About FinanceHub',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: 'FinanceHub',
              message: `FinanceHub ${app.getVersion()}`,
              detail: 'Local-only or cloud-synced personal finance.',
            });
          },
        },
      ],
    },
  ]);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 1080,
    minHeight: 680,
    title: 'FinanceHub',
    backgroundColor: '#0b1220',
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
      spellcheck: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  mainWindow = win;
  // Open maximised: the ledger tables want the width. Maximising before the
  // first show avoids a visible resize, and the size above stays the restore
  // size if the window is later un-maximised.
  win.maximize();
  closeAllowed = false;
  closeRequested = false;
  win.on('close', (event) => {
    if (closeAllowed) return;
    event.preventDefault();
    if (closeRequested) return;
    closeRequested = true;
    try {
      win.webContents.send('app:before-close');
    } catch {
      closeAllowed = true;
      win.close();
      return;
    }
    // Never trap a window if the renderer cannot answer (for example after a crash).
    setTimeout(() => {
      if (!win.isDestroyed() && !closeAllowed) {
        closeAllowed = true;
        win.close();
      }
    }, 1500);
  });
  win.once('ready-to-show', () => win.show());
  // A link or file that arrived before this window existed is handed over once
  // the page can take it.
  win.webContents.on('did-finish-load', () => flushOpenScript());
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer process ended:', details.reason);
  });
  void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html')).catch((error) => {
    console.error('Unable to load the FinanceHub renderer:', error);
  });
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
      openLaunchArgv(argv);
      return;
    }
    openLaunchArgv(argv);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.financehub.desktop');

    // Notifications are allowed so a bill alert can appear while the app runs.
    // Every other device permission — camera, microphone, geolocation, MIDI and
    // the rest — is still refused.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => (
      callback(ALLOWED_PERMISSIONS.has(permission))
    ));
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => (
      ALLOWED_PERMISSIONS.has(permission)
    ));

    // A packaged build owns the link scheme; a dev run must not steal it.
    if (app.isPackaged) app.setAsDefaultProtocolClient(APP_PROTOCOL);

    installWebContentsGuards();
    registerSecureStorage();
    registerWindowsHello();
    registerStarlingBank();
    registerAiBridge();
    registerUpdater();
    registerPrint();
    registerWindowClose();
    registerNotifications();
    registerOAuthCallback();
    startStoreServer();
    watchStoreHost();
    Menu.setApplicationMenu(buildApplicationMenu());
    if (!SERVE_ONLY) {
      createWindow();
      openLaunchArgv(process.argv);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // macOS hands a link to the running app this way, not as an argument.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    openTarget(url);
  });

  app.on('window-all-closed', () => {
    if (process.platform === 'darwin') return;
    if (lastBrowserPing && Date.now() - lastBrowserPing < 30000) return;
    app.quit();
  });
}

app.on('will-quit', () => {
  // A toast timer must not keep the process alive after the app quits.
  clearNotificationTimers();
  updateController?.abort();
  updateController = null;
  if (installTimer) clearTimeout(installTimer);
  installTimer = null;
  oauthServer?.close();
  oauthServer = null;
  storeServer?.close();
  storeServer = null;
  secureStore?.close();
  secureStore = null;
});
