// Resolved by Vite and tsconfig: the private workbook when present, otherwise the
// committed blank seed, so a clean checkout still typechecks and builds.
import seed from '@workbook';
import { advanceAsOfToLatestTransaction, buildEngine, latestTransactionDate, type Dataset } from '../../core/engine';
import type { Theme } from './types';
import { HOSTED_WEB } from './runtime';
import { applyDataFixes } from './dataFixes';
import { rekeyHolidaysByStartYear } from '../../core/holidays';
import { dropYearsAfter, fillPlanYears, PLAN_LAST_YEAR, PURE_CREMATION_END_YEAR, recordLiveYear, restorePureCremationBill, shapeRestartYear } from '../../core/providerPlans';
import { syncProviderPaymentsFromBills } from '../../core/providerBillLink';
import { alignStarlingStatementOpening, restoreStarlingAnchorPayment, retireWaterPaymentResume, scopeWaterBillMonthZeros } from '../../core/accountRepairs';
import { repairDataset } from '../../core/datasetSchema';
import { mergeProviderSeed } from '../../core/providerMerge';
import { idbRemove, idbSet, idbValues } from './idbStore';
import { todayIso } from './format';
import type { EncryptedVault } from './vault';
import { randomId } from '../../core/ids.ts';
import { DEFAULT_THEME, isThemeChoice } from './themePreference.ts';
import { THEME_PREFERENCE_PREFIX } from './themeKeys.ts';
import { BRIDGE_PREFERENCE_KEY } from './bridge/bridgeMode.ts';

export interface AppState {
  version: 1;
  dataset: Dataset;
  theme: Theme;
  savedAt: string;
  /** End-to-end encrypted provider credentials; never contains plaintext secrets. */
  vault?: EncryptedVault | null;
}

const KEY = 'financehub.state.v1';
const OWNER_KEY = 'financehub.owner.v1';
const LAST_GOOD_SUFFIX = '.last-good.v1';
const DAMAGED_SUFFIX = '.damaged.v1';
const BROWSER_STORE_PATH = '/api/store';
const BROWSER_STORE_KEY = /^financehub\./;
export const LOCAL_USER_ID = 'local';

let browserStoreCache: Map<string, string> | null = null;
let browserHeartbeat: number | null = null;
const scopedKey = (userId: string) => `${KEY}:${userId}`;
const storageKey = (userId?: string) => userId && userId !== LOCAL_USER_ID ? scopedKey(userId) : KEY;
const lastGoodKey = (userId?: string) => `${storageKey(userId)}${LAST_GOOD_SUFFIX}`;
const damagedKey = (userId?: string) => `${storageKey(userId)}${DAMAGED_SUFFIX}`;

function nativeStorage(): DesktopSecureStorage | null {
  if (typeof window === 'undefined') return null;
  return window.financeHubDesktop?.secureStorage ?? null;
}

function requireBrowserStore(): Map<string, string> {
  if (!browserStoreCache) {
    throw new Error('The shared desktop data store is not connected. Open FinanceHub from the FinanceHub Browser shortcut.');
  }
  return browserStoreCache;
}

function postBrowserStore(key: string, value: string | null) {
  const request = new XMLHttpRequest();
  request.open('POST', BROWSER_STORE_PATH, false);
  request.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
  request.send(JSON.stringify({ key, value }));
  if (request.status < 200 || request.status >= 300) {
    let message = request.status === 0
      ? 'The shared desktop data store is not reachable. Open FinanceHub Browser again.'
      : `The shared data store rejected the write (${request.status}).`;
    try {
      const body = JSON.parse(request.responseText) as { error?: unknown };
      if (typeof body.error === 'string' && body.error) message = body.error;
    } catch {
      /* keep the status message */
    }
    throw new Error(message);
  }
}

function startBrowserHeartbeat() {
  if (browserHeartbeat !== null || typeof window === 'undefined') return;
  const ping = () => {
    void fetch('/api/ping', { method: 'POST', keepalive: true }).catch(() => { /* the next request can reconnect */ });
  };
  ping();
  browserHeartbeat = window.setInterval(ping, 10000);
  window.addEventListener('pagehide', () => {
    if (browserHeartbeat === null) return;
    window.clearInterval(browserHeartbeat);
    browserHeartbeat = null;
  }, { once: true });
}

/** Load the browser's visible copy from the same DPAPI-backed store the desktop app uses. */
export async function hydrateBrowserStore(): Promise<void> {
  if (HOSTED_WEB) return;
  if (typeof window === 'undefined' || nativeStorage() || browserStoreCache) return;
  const response = await fetch(BROWSER_STORE_PATH, { cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`The shared data store answered ${response.status}.`);
  const payload = await response.json() as { ok?: boolean; values?: Record<string, unknown> };
  if (!payload.ok || !payload.values || typeof payload.values !== 'object') {
    throw new Error('The shared data store returned an invalid snapshot.');
  }
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(payload.values)) {
    if (BROWSER_STORE_KEY.test(key) && typeof value === 'string') values.set(key, value);
  }
  browserStoreCache = values;
  startBrowserHeartbeat();
}

function webStorage(): Storage {
  if (typeof window === 'undefined') throw new Error('Browser storage is only available in a browser.');
  try {
    return window.localStorage;
  } catch {
    throw new Error('Browser storage is unavailable. Allow site data for FinanceHub and reload.');
  }
}

async function readRaw(key: string): Promise<string | null> {
  const native = nativeStorage();
  if (native) return native.getItem(key);
  if (HOSTED_WEB) {
    const cache = idbValues();
    if (cache?.has(key)) return cache.get(key) ?? null;
    return webStorage().getItem(key);
  }
  return requireBrowserStore().get(key) ?? null;
}

async function writeRaw(key: string, value: string): Promise<void> {
  const native = nativeStorage();
  if (native) {
    await native.setItem(key, value);
    return;
  }
  if (HOSTED_WEB) {
    // A hydrated IndexedDB cache is authoritative; localStorage is the fallback
    // for a browser that refuses IndexedDB.
    if (idbValues()) {
      // Awaited: a save may only report success once the document is on disk.
      await idbSet(key, value);
      return;
    }
    webStorage().setItem(key, value);
    return;
  }
  postBrowserStore(key, value);
  requireBrowserStore().set(key, value);
}

async function removeRaw(key: string): Promise<void> {
  const native = nativeStorage();
  if (native) {
    await native.removeItem(key);
    return;
  }
  if (HOSTED_WEB) {
    if (idbValues()) {
      await idbRemove(key);
      try { webStorage().removeItem(key); } catch { /* already gone */ }
      return;
    }
    webStorage().removeItem(key);
    return;
  }
  postBrowserStore(key, null);
  requireBrowserStore().delete(key);
}

/**
 * Which keys a hosted sign-out may remove. The outbox holds the only copy of edits
 * that have not reached the server, so nothing is removed while it has an item.
 *
 * True when the queue of unsaved edits is not empty, readable or not.
 */
export function hostedClearBlocked(outboxRaw: string | null): boolean {
  if (!outboxRaw) return false;
  try {
    const parsed = JSON.parse(outboxRaw) as unknown;
    return Array.isArray(parsed) ? parsed.length > 0 : true;
  } catch {
    return true; // an unreadable outbox is treated as unsynced work
  }
}

/**
 * Device preferences and encrypted safety copies that a hosted sign-out keeps.
 * None of them holds readable budget data, and losing the restore points would
 * take away the daily copies a person relies on if the account is ever wrong.
 */
const KEPT_ON_SIGN_OUT = [
  'financehub.applock.',
  'financehub.restore-points.v1:',
  'financehub.auto-backup-key.v1:',
  'financehub.last-backup-export.v1:',
];

export function hostedKeysToClear(keys: string[], outboxRaw: string | null): string[] {
  if (hostedClearBlocked(outboxRaw)) return [];
  return keys.filter((key) => key.startsWith('financehub.')
    && !KEPT_ON_SIGN_OUT.some((prefix) => key.startsWith(prefix))
    && !key.startsWith(THEME_PREFERENCE_PREFIX)
    && key !== BRIDGE_PREFERENCE_KEY);
}

/**
 * Remove this browser's cached budget after a hosted sign-out. The hosted build
 * keeps the document in plaintext `localStorage`, so leaving it behind would make
 * the signed-out budget readable to anyone using the same browser profile.
 */
export function clearHostedCache(userId: string): number {
  if (!HOSTED_WEB || typeof window === 'undefined') return 0;
  // The document goes away, so the next save must not be compared with it.
  lastWrittenSavedAt = null;
  try {
    const cache = idbValues();
    if (cache) {
      const outboxRaw = cache.get(`financehub.sync.outbox.v1:${userId}`) ?? null;
      const doomed = hostedKeysToClear([...cache.keys()], outboxRaw);
      for (const key of doomed) void idbRemove(key).catch(() => { /* sign-out still finishes */ });
      return doomed.length;
    }
    const store = webStorage();
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key) keys.push(key);
    }
    const doomed = hostedKeysToClear(keys, store.getItem(`financehub.sync.outbox.v1:${userId}`));
    for (const key of doomed) store.removeItem(key);
    return doomed.length;
  } catch {
    return 0;
  }
}

async function preserveDamaged(userId: string | undefined, raw: string): Promise<void> {
  try { await writeRaw(damagedKey(userId), raw); } catch { /* the original remains untouched */ }
}

/** Persistence helpers for sync metadata. They use the same DPAPI-backed store. */
export async function readPersistedValue(key: string): Promise<string | null> {
  try { return await readRaw(key); } catch { return null; }
}

export async function writePersistedValue(key: string, value: string): Promise<boolean> {
  try { await writeRaw(key, value); return true; } catch { return false; }
}

export async function removePersistedValue(key: string): Promise<void> {
  try { await removeRaw(key); } catch { /* storage unavailable */ }
}

/**
 * Corrections confirmed against the bank after the workbook was imported.
 * Each runs once per budget and records its id, so a row the user deliberately
 * deletes afterwards does not reappear on the next load.
 */

export function seedState(): AppState {
  return normaliseHolidayYears(healPlanYears(applyDataFixes(hydrateProviderPaid(hydrateRentMatched({
    version: 1,
    dataset: structuredClone(seed) as unknown as Dataset,
    theme: DEFAULT_THEME,
    savedAt: new Date().toISOString(),
  })))));
}

/**
 * Lay out any plan year that is present without rows before the budget is read.
 *
 * A saved budget can hold a year block that a fix skipped while it was empty, so
 * the statement opened on a blank grid and the fix was already recorded as done.
 * This runs on every load instead of once per budget, and only adds rows to a
 * block that has none — a typed statement is never replaced.
 */
/** Repair id for a Pure Cremation bill that a plan-year delete removed everywhere. */
const PURE_CREMATION_BILL_REPAIR = 'pure-cremation-bill-2026-11-28';


function healPlanYears(state: AppState): AppState {
  fillPlanYears(state.dataset as unknown as { providers?: Record<string, any>; settings?: { targetYear?: number } });
  const parkXmas = (state.dataset as unknown as { providers?: Record<string, any> }).providers?.parkXmas;
  if (parkXmas) {
    const liveYear = Number(state.dataset.settings.targetYear);
    recordLiveYear(parkXmas, liveYear);
    // Each year after the summer payoff keeps an opening balance line for the
    // new plan; the months after it stay empty until a payment is typed.
    for (let year = liveYear + 1; year <= PLAN_LAST_YEAR; year += 1) {
      shapeRestartYear(parkXmas, year, liveYear + 1);
    }
  }
  const cremation = (state.dataset as unknown as { providers?: Record<string, any> }).providers?.pureCremation;
  if (cremation) {
    // The sheet has no year of its own, so every year picked read the live rows.
    // With the live year recorded, 2028 onwards reads its own block instead.
    recordLiveYear(cremation, Number(state.dataset.settings.targetYear));
    // Paid off at the end of 2027: later blocks are copies of a payment that no
    // longer exists, so they go and those years open blank.
    if (Number(cremation.paymentsRemaining) === 0) dropYearsAfter(cremation, PURE_CREMATION_END_YEAR);
    // A whole-bill delete in a plan year once took the bill out of 2026 and 2027
    // too. Repair that once per budget; the 2028 payoff is re-applied with it.
    const meta = (state.dataset.meta ?? {}) as { repairs?: string[] };
    const repairs = Array.isArray(meta.repairs) ? meta.repairs : [];
    if (!repairs.includes(PURE_CREMATION_BILL_REPAIR)) {
      restorePureCremationBill(state.dataset as unknown as Dataset);
      state.dataset.meta = { ...(state.dataset.meta ?? {}), repairs: [...repairs, PURE_CREMATION_BILL_REPAIR] };
    }
  }
  syncProviderPaymentsFromBills(state.dataset as unknown as Dataset);
  // The workbook fixes that never run in the hosted build live here instead, so
  // a budget kept on the web host gets the same corrections as the desktop app.
  // Once the anchor migration has been recorded the correction is already in the
  // opening, and re-running it here would add the payment again on every load.
  const fixMeta = (state.dataset.meta ?? {}) as { dataFixes?: string[] };
  const anchorRecorded = Array.isArray(fixMeta.dataFixes)
    && fixMeta.dataFixes.includes('starling-anchor-cremation-2026-11-28');
  if (!anchorRecorded) restoreStarlingAnchorPayment(state.dataset as unknown as Dataset);
  retireWaterPaymentResume(state.dataset as unknown as Dataset);
  // A Water bill month with no payment is one month's fact; recorded as a
  // standing zero it took the payment out of every month after it.
  scopeWaterBillMonthZeros(state.dataset as unknown as Dataset);
  // Then the opening balance the statement's own figures put right. It is
  // recalibrated when the scheduled plan changes — a bill edited, a payment
  // typed on a sheet — and never when a transaction is imported: an import has
  // to show as the spending it is, not vanish into the opening balance.
  const engine = buildEngine(state.dataset as unknown as Dataset);
  const fingerprint = ['2026-11-26', '2026-11-27']
    .map((date) => {
      const breakdown = engine.starlingBreakdown(date);
      return breakdown.billsOut + breakdown.scheduledIncome;
    })
    .join('/');
  const meta = (state.dataset.meta ?? {}) as { starlingAlignment?: string };
  if (meta.starlingAlignment !== fingerprint) {
    alignStarlingStatementOpening(state.dataset as unknown as Dataset);
    state.dataset.meta = { ...(state.dataset.meta ?? {}), starlingAlignment: fingerprint };
  }
  return state;
}

const seedProviders = seed.providers as Record<string, Record<string, any>>;
const RENT_EDITABLE_FIELDS = new Set(['rentBreakdown', 'paymentPlan', 'agreement', 'monthlyRentPence', 'weeklyChargePence', 'monthlyPaymentPence']);
const WATER_EDITABLE_FIELDS = new Set(['monthlyPaymentPence']);

/** Older local states predate the provider header details and contract blocks in the seed. */
function hydrateProviderDetails(state: AppState): AppState {
  let changed = false;
  const providers = { ...state.dataset.providers };
  for (const [key, seedProvider] of Object.entries(seedProviders)) {
    const current = providers[key];
    if (!current) continue;
    // A-08: the seed fills a gap, never replaces a saved value.
    const preserved = key === 'rent'
      ? RENT_EDITABLE_FIELDS
      : key === 'water'
        ? WATER_EDITABLE_FIELDS
        : new Set<string>();
    const { next, changed: providerChanged } = mergeProviderSeed(current, seedProvider, preserved);
    if (providerChanged) {
      providers[key] = next;
      changed = true;
    }
  }
  return changed ? { ...state, dataset: { ...state.dataset, providers } } : state;
}

function hydrateParkXmasPlan(state: AppState): AppState {
  const current = state.dataset.providers.parkXmas;
  const seedRow = seedProviders.parkXmas?.statement?.find((row: any) => row.opening === true);
  if (!current || !Array.isArray(current.statement) || !seedRow) return state;
  if (current.statement.some((row: any) => row.opening === true)) return state;
  const statement = [...current.statement];
  const sepIndex = statement.findIndex((row: any) => row.month === 'Sep' && row.status === 'Paid Off');
  statement.splice(sepIndex >= 0 ? sepIndex + 1 : statement.length, 0, structuredClone(seedRow));
  return {
    ...state,
    dataset: {
      ...state.dataset,
      providers: { ...state.dataset.providers, parkXmas: { ...current, statement } },
    },
  };
}

/** Existing Rent rows are confirmed up to the as-of date; later rows start unset. */
function hydrateRentMatched(state: AppState): AppState {
  const current = state.dataset.providers.rent;
  if (!current || !Array.isArray(current.entries)) return state;
  let changed = false;
  const entries = current.entries.map((entry: any) => {
    if (entry.matched !== undefined) return entry;
    changed = true;
    return {
      ...entry,
      matched: entry.date && entry.date <= state.dataset.settings.asOfDate ? '✓ Yes' : '',
    };
  });
  if (!changed) return state;
  return {
    ...state,
    dataset: {
      ...state.dataset,
      providers: { ...state.dataset.providers, rent: { ...current, entries } },
    },
  };
}

const PROVIDER_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PROVIDER_PAID = '✓ Yes';
const PROVIDER_ROWS_KEY: Record<string, 'statement' | 'entries'> = {
  parkXmas: 'statement',
  pureCremation: 'statement',
  o2: 'statement',
  virgin: 'statement',
};

/** Provider periods through the current month are marked Paid; later periods stay unset. */
function hydrateProviderPaid(state: AppState): AppState {
  const asOf = state.dataset.settings.asOfDate;
  const asOfYear = Number(asOf.slice(0, 4));
  const asOfMonth = Number(asOf.slice(5, 7));
  const asOfMonthStart = asOf.slice(0, 7);
  let changed = false;
  const providers = { ...state.dataset.providers };
  for (const [key, rowsKey] of Object.entries(PROVIDER_ROWS_KEY)) {
    const current = providers[key];
    if (!current || !Array.isArray(current[rowsKey])) continue;
    let providerChanged = false;
    const rows = current[rowsKey].map((row: any) => {
      const rowDate = typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : '';
      const monthIndex = PROVIDER_MONTHS.indexOf(String(row.month ?? ''));
      const year = Number(current.year ?? current.targetYear ?? state.dataset.settings.targetYear);
      const previous = rowDate
        ? rowDate.slice(0, 7) <= asOfMonthStart
        : monthIndex >= 0 && (year < asOfYear || (year === asOfYear && monthIndex + 1 <= asOfMonth));
      if (!previous) {
        if (row.paid === undefined) {
          providerChanged = true;
          return { ...row, paid: '' };
        }
        return row;
      }
      if (row.paid === PROVIDER_PAID) return row;
      providerChanged = true;
      return { ...row, paid: PROVIDER_PAID };
    });
    if (providerChanged) {
      providers[key] = { ...current, [rowsKey]: rows };
      changed = true;
    }
  }
  return changed ? { ...state, dataset: { ...state.dataset, providers } } : state;
}

/**
 * One-time repair for budgets saved before the As-Of cutoff followed new
 * transactions. The marker records the latest transaction date already handled,
 * so a deliberately historical As-Of date survives a reload while genuinely
 * newer synced data can still move the cutoff forward.
 */
function ensureAsOfCoversTransactions(state: AppState): AppState {
  const meta = (state.dataset.meta ?? {}) as { asOfAdvance?: string };
  const today = todayIso();
  const latest = latestTransactionDate(state.dataset, today);
  if (!latest || (meta.asOfAdvance && latest <= meta.asOfAdvance)) return state;
  const dataset = structuredClone(state.dataset);
  advanceAsOfToLatestTransaction(dataset, today);
  dataset.meta = { ...(state.dataset.meta ?? {}), asOfAdvance: latest };
  return { ...state, dataset };
}

/**
 * A holiday belongs to the year it starts, whatever year it was entered under.
 * This runs for every build (the hosted bundle replaces the private data fixes
 * with a no-op), so a 2027 trip saved in the 2026 bucket moves on the next load.
 */
export function normaliseHolidayYears(state: AppState): AppState {
  const holidays = state.dataset.holidays;
  if (!holidays || Array.isArray(holidays)) return state;
  const rekeyed = rekeyHolidaysByStartYear(holidays as Record<string, { start?: string }[]>);
  if (JSON.stringify(rekeyed) === JSON.stringify(holidays)) return state;
  return { ...state, dataset: { ...state.dataset, holidays: rekeyed } };
}

function decodeState(raw: string | null): AppState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AppState;
    if (parsed?.version !== 1 || !parsed.dataset?.settings) return null;
    // A-07: repair the shape instead of refusing to open a damaged document.
    const repaired = repairDataset(parsed.dataset);
    if (!repaired) return null;
    const theme: Theme = isThemeChoice(parsed.theme) ? parsed.theme : DEFAULT_THEME;
    const base: AppState = { ...parsed, dataset: repaired.dataset, theme };
    return normaliseHolidayYears(ensureAsOfCoversTransactions(healPlanYears(applyDataFixes(hydrateProviderPaid(hydrateRentMatched(hydrateParkXmasPlan(hydrateProviderDetails(base))))))));
  } catch {
    return null;
  }
}

/** Validate an object received from the sync boundary before it reaches React. */
export function decodeStoredState(value: unknown): AppState | null {
  if (!value) return null;
  try {
    return decodeState(typeof value === 'string' ? value : JSON.stringify(value));
  } catch {
    return null;
  }
}

export type LoadStatus = 'ok' | 'new' | 'recovered' | 'blocked';

export interface LoadedState {
  state: AppState;
  status: LoadStatus;
  message?: string;
}

function resolveStoredState(currentRaw: string | null, lastGoodRaw: string | null): LoadedState {
  if (!currentRaw) {
    const lastGood = decodeState(lastGoodRaw);
    if (lastGood) {
      return {
        state: lastGood,
        status: 'recovered',
        message: 'The saved budget was missing. FinanceHub recovered the last known-good copy.',
      };
    }
    return { state: seedState(), status: 'new' };
  }

  const current = decodeState(currentRaw);
  if (current) return { state: current, status: 'ok' };

  const lastGood = decodeState(lastGoodRaw);
  if (lastGood) {
    return {
      state: lastGood,
      status: 'recovered',
      message: 'The saved budget could not be read. FinanceHub recovered the last known-good copy and kept the unreadable document.',
    };
  }

  return {
    state: seedState(),
    status: 'blocked',
    message: 'The saved budget could not be read, and no last known-good copy is available. Saving is disabled so the unreadable document is not overwritten.',
  };
}

/** A safe, genuinely empty state for a second account on the same device. */
function blankState(vault?: EncryptedVault | null): AppState {
  const base = seedState();
  const today = new Date().toISOString().slice(0, 10);
  const dataset = blankDataset(base.dataset, {
    year: Number(today.slice(0, 4)) || base.dataset.settings.targetYear,
    asOf: today,
    anchor: today,
    mainAccount: 'Current account',
    openingPence: 0,
    currency: base.dataset.settings.currency || '£',
  });
  dataset.accounts = [];
  dataset.settings.primaryAccount = '';
  dataset.meta = undefined;
  return { ...base, dataset, ...(vault ? { vault } : {}) };
}

async function loadFromStorage(userId?: string): Promise<LoadedState> {
  const key = storageKey(userId);
  const currentRaw = await readRaw(key);
  const lastGoodRaw = await readRaw(lastGoodKey(userId));
  const result = resolveStoredState(currentRaw, lastGoodRaw);
  if (result.status === 'recovered' && currentRaw && !decodeState(currentRaw)) {
    await preserveDamaged(userId, currentRaw);
  }
  return result;
}

export async function loadStateWithStatus(userId?: string): Promise<LoadedState> {
  if (!userId || userId === LOCAL_USER_ID) {
    try {
      return await loadFromStorage(userId);
    } catch {
      return {
        state: seedState(),
        status: 'blocked',
        message: 'Device storage could not be read. Editing and saving are disabled so no existing budget is overwritten.',
      };
    }
  }

  try {
    const loaded = await loadFromStorage(userId);
    if (loaded.status !== 'new') return loaded;

    const owner = await readRaw(OWNER_KEY);
    if (!owner) {
      await writeRaw(OWNER_KEY, userId);
      const initial = seedState();
      await writeRaw(scopedKey(userId), JSON.stringify(initial));
      lastWrittenSavedAt = null;
      return { state: initial, status: 'new' };
    }

    const initial = owner === userId ? seedState() : blankState();
    await writeRaw(scopedKey(userId), JSON.stringify(initial));
    lastWrittenSavedAt = null;
    return { state: initial, status: 'new' };
  } catch {
    return {
      state: seedState(),
      status: 'blocked',
      message: 'Device storage could not be read. Editing and saving are disabled so no existing budget is overwritten.',
    };
  }
}

export async function readStoredStateRaw(userId?: string): Promise<string | null> {
  try { return await readRaw(storageKey(userId)); } catch { return null; }
}

export async function hasLocalBudget(): Promise<boolean> {
  try {
    return Boolean(await readRaw(KEY));
  } catch {
    return false;
  }
}

export async function hasAccountState(userId: string): Promise<boolean> {
  try {
    return Boolean(await readRaw(scopedKey(userId)));
  } catch {
    return false;
  }
}

/** Copy the device-only budget into an account only after explicit consent. */
export async function claimLocalBudget(userId: string): Promise<AppState | null> {
  try {
    const local = decodeState(await readRaw(KEY));
    if (!local) return null;
    await writeRaw(scopedKey(userId), JSON.stringify(local));
    lastWrittenSavedAt = null;
    await writeRaw(OWNER_KEY, userId);
    await removeRaw(KEY);
    try {
      await removeRaw(lastGoodKey(LOCAL_USER_ID));
      await removeRaw(damagedKey(LOCAL_USER_ID));
    } catch {
      /* the imported copy is already safe in the account slot */
    }
    return local;
  } catch {
    return null;
  }
}

/**
 * Remove the device-only budget once its account copy is confirmed present.
 * The account document, its last-good copy and sync metadata are untouched.
 */
export async function removeLocalBudget(): Promise<boolean> {
  try {
    lastWrittenSavedAt = null;
    await removeRaw(KEY);
    try {
      await removeRaw(lastGoodKey(LOCAL_USER_ID));
      await removeRaw(damagedKey(LOCAL_USER_ID));
    } catch {
      /* the primary local document is already gone */
    }
    return true;
  } catch {
    return false;
  }
}

/** Create a fresh account workspace without touching any local-only budget. */
export async function startEmptyCloudBudget(userId: string): Promise<boolean> {
  try {
    const current = decodeState(await readRaw(scopedKey(userId)));
    await writeRaw(scopedKey(userId), JSON.stringify(blankState(current?.vault)));
    lastWrittenSavedAt = null;
    await writeRaw(OWNER_KEY, userId);
    try {
      await removeRaw(lastGoodKey(userId));
      await removeRaw(damagedKey(userId));
    } catch {
      /* the new empty workspace is already in place */
    }
    return true;
  } catch {
    return false;
  }
}

export type SaveResult = { ok: boolean; message?: string; savedAt?: string };

/**
 * The savedAt stamp this window last wrote. When the stored document carries a
 * different stamp, another window or tab has saved since, and writing this
 * window's copy would silently undo that edit.
 */
let lastWrittenSavedAt: string | null = null;

export function staleDocumentWrite(storedSavedAt: string | null, lastWrite: string | null): boolean {
  return Boolean(storedSavedAt && lastWrite && storedSavedAt !== lastWrite);
}

function savedAtOf(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { savedAt?: unknown };
    return typeof parsed.savedAt === 'string' ? parsed.savedAt : null;
  } catch {
    return null;
  }
}

export async function saveState(state: AppState, userId?: string): Promise<SaveResult> {
  try {
    const key = storageKey(userId);
    const savedAt = new Date().toISOString();
    // Two tabs on the same budget: the second tab must not write over a newer
    // document. The first save in a window is always allowed, so a reload and a
    // first edit behave as before.
    if (staleDocumentWrite(savedAtOf(await readRaw(key)), lastWrittenSavedAt)) {
      return {
        ok: false,
        message: 'This budget was saved in another window or tab. Reload FinanceHub here to see the newer copy before you edit again.',
      };
    }
    const serialized = JSON.stringify({ ...state, savedAt });
    await writeRaw(key, serialized);
    try {
      // Keep a fallback even after the very first successful save.
      await writeRaw(lastGoodKey(userId), serialized);
    } catch {
      /* a failed fallback write must not turn a successful save into an error */
    }
    lastWrittenSavedAt = savedAt;
    return { ok: true, savedAt };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message
        ? `The budget could not be saved on this device. ${error.message}`
        : 'Local storage is unavailable.',
    };
  }
}

export async function clearState(userId?: string): Promise<AppState> {
  let vault: EncryptedVault | null | undefined;
  try {
    vault = decodeState(await readRaw(storageKey(userId)))?.vault;
  } catch {
    /* the budget can still be reset if the old document cannot be read */
  }
  for (const key of [storageKey(userId), lastGoodKey(userId), damagedKey(userId)]) {
    try {
      await removeRaw(key);
    } catch {
      /* ignore unavailable storage */
    }
  }
  // The next save writes a fresh document, so it is not compared with the old one.
  lastWrittenSavedAt = null;
  const next = seedState();
  if (vault) next.vault = vault;
  return next;
}

/** A genuinely empty budget for a new person, keeping only the guide text. */
export function blankDataset(current: Dataset, opts: {
  year: number; asOf: string; anchor: string; mainAccount: string; openingPence?: number; currency?: string;
}): Dataset {
  const asOf = opts.asOf;
  const day = Number(asOf.slice(8, 10));
  const year = Number(asOf.slice(0, 4));
  const month = Number(asOf.slice(5, 7));
  const previous = month === 1 ? `${year - 1}-12-01` : `${year}-${String(month - 1).padStart(2, '0')}-01`;
  const lockCutoff = day < 3 ? previous : `${year}-${String(month).padStart(2, '0')}-01`;
  const main = opts.mainAccount.trim() || 'Current account';

  return {
    ...current,
    settings: {
      ...current.settings,
      targetYear: opts.year,
      startMonth: 1,
      monthsInYear: 12,
      asOfDate: asOf,
      lockCutoff,
      anchorDate: opts.anchor || asOf,
      primaryAccount: main,
      currency: opts.currency || current.settings.currency || '£',
      billSheets: undefined,
    },
    accounts: [{ name: main, targetPence: 0, openingPence: opts.openingPence ?? 0, sortOrder: 1, active: true }],
    people: [],
    cards: [],
    bills: [],
    billChanges: [],
    incomeSchedules: { pip: [], uc: [] },
    incomeSources: [],
    transactions: [],
    providers: {},
    debts: [],
    savings: [],
    assets: [],
    importRules: [],
    importBatches: [],
    recurringDismissed: [],
    csvProfiles: [],
    categories: [],
    holidays: {},
    changelog: [],
    audit: [],
    monthLocks: {},
    reference: undefined,
  };
}

export const newId = (prefix: string) => randomId(prefix);
