import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRIDGE_PREFERENCE_KEY,
  clockFor,
  neighbours,
  readBridgeChoice,
  stationAt,
  stationCode,
  stationList,
  stardateFor,
  writeBridgeChoice,
} from '../app/src/bridge/bridgeMode.ts';
import type { NavSection } from '../app/src/nav.ts';
import { readFileSync } from 'node:fs';
import { entriesToMigrate } from '../app/src/idbStore.ts';

const storeSource = readFileSync(new URL('../app/src/store.ts', import.meta.url), 'utf8');

const NAV: NavSection[] = [
  {
    group: 'Overview',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: '', tip: '' },
      { id: 'monthly', label: 'Monthly', icon: '', tip: '' },
    ],
  },
  {
    group: 'Ledger',
    items: [
      { id: 'bills', label: 'Bills', icon: '', tip: '' },
      { id: 'accounts', label: 'Accounts', icon: '', tip: '' },
    ],
  },
];

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(key: string) { return map.get(key) ?? null; },
    key(index: number) { return [...map.keys()][index] ?? null; },
    removeItem(key: string) { map.delete(key); },
    setItem(key: string, value: string) { map.set(key, value); },
  } as Storage;
}

test('the bridge is off until this device saves a choice', () => {
  assert.equal(readBridgeChoice(memoryStorage()), 'standard');
});

test('a saved bridge choice is read back', () => {
  assert.equal(readBridgeChoice(memoryStorage({ [BRIDGE_PREFERENCE_KEY]: 'bridge' })), 'bridge');
});

test('an unknown saved value is ignored', () => {
  assert.equal(readBridgeChoice(memoryStorage({ [BRIDGE_PREFERENCE_KEY]: 'warp' })), 'standard');
});

test('writing the choice stores the value', () => {
  const storage = memoryStorage();
  assert.equal(writeBridgeChoice('bridge', storage), true);
  assert.equal(storage.getItem(BRIDGE_PREFERENCE_KEY), 'bridge');
  assert.equal(writeBridgeChoice('standard', storage), true);
  assert.equal(storage.getItem(BRIDGE_PREFERENCE_KEY), 'standard');
});

test('a blocked store reports the write as failed', () => {
  assert.equal(writeBridgeChoice('bridge', null), false);
});

test('station codes number the sector and the station', () => {
  assert.equal(stationCode(0, 0), '01.01');
  assert.equal(stationCode(2, 9), '03.10');
});

test('the station list keeps the menu order', () => {
  assert.deepEqual(stationList(NAV).map((station) => station.code), ['01.01', '01.02', '02.01', '02.02']);
  assert.equal(stationAt(NAV, 'accounts')?.label, 'Accounts');
  assert.equal(stationAt(NAV, 'accounts')?.sectorIndex, 1);
});

test('a swipe stays inside its own sector', () => {
  assert.deepEqual(neighbours(NAV, 'dashboard'), { prev: null, next: 'monthly' });
  assert.deepEqual(neighbours(NAV, 'monthly'), { prev: 'dashboard', next: null });
  assert.deepEqual(neighbours(NAV, 'bills'), { prev: null, next: 'accounts' });
});

test('a station that is not on the menu has no neighbours', () => {
  assert.deepEqual(neighbours(NAV, 'missing'), { prev: null, next: null });
});

test('the stardate rises through the year and changes with the year', () => {
  const january = Number(stardateFor(new Date(2026, 0, 1, 12)));
  const december = Number(stardateFor(new Date(2026, 11, 31, 12)));
  const nextYear = Number(stardateFor(new Date(2027, 0, 1, 12)));
  assert.ok(Number.isFinite(january) && Number.isFinite(december));
  assert.ok(december > january);
  assert.ok(nextYear > december);
  assert.match(stardateFor(new Date(2026, 5, 5, 9, 30)), /^\d{5}\.\d$/);
});

test('the clock is zero-padded and 24 hour', () => {
  assert.equal(clockFor(new Date(2026, 0, 1, 7, 4, 9)), '07:04:09');
  assert.equal(clockFor(new Date(2026, 0, 1, 23, 59, 59)), '23:59:59');
});

const shellSource = readFileSync(new URL('../app/src/bridge/BridgeShell.tsx', import.meta.url), 'utf8');
const deckSource = readFileSync(new URL('../app/src/bridge/BridgeDeck.tsx', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');

test('the bridge keeps the standard controls and the keyboard path', () => {
  assert.match(shellSource, /<a className="skip-link" href="#main">\{skipLabel\}<\/a>/);
  assert.match(shellSource, /\{onLock && \(/, 'the telemetry panel offers Lock now');
  assert.match(shellSource, /ref=\{closeRef\}/);
  assert.match(shellSource, /panelButtonRef\.current\?\.focus\(\)/, 'focus returns to the trigger');
  assert.match(deckSource, /closeRef\.current\?\.focus\(\)/);
  // A tablist needs tabpanels and arrow keys; plain buttons do not.
  assert.doesNotMatch(deckSource, /role="tab"/);
});

test('a month step at December or January moves the year', () => {
  assert.match(appSource, /if \(next < 1\) \{ setMonth\(12\); setActiveYear\(yearRef\.current - 1\); \}/);
  assert.match(appSource, /else if \(next > 12\) \{ setMonth\(1\); setActiveYear\(yearRef\.current \+ 1\); \}/);
  assert.match(appSource, /if \(e\.key === '\['\) stepMonth\(-1\);/);
});

test('shortcuts wait for an open dialog and the palette closed', () => {
  assert.match(appSource, /document\.querySelector\('\[role="dialog"\]'\)/);
  assert.match(appSource, /setViewHistory\(\[\]\);[\s\S]{0,60}setView\(nav\[0\]/);
});

// The menu lists every section of the current budget and has no search box;
// the shell shows which build is running and when it last synced.
test('the menu has no search box and the sidebar shows the build and last sync', () => {
  assert.doesNotMatch(appSource, /palette-input/);
  assert.doesNotMatch(appSource, /Search sections and this budget/);
  assert.match(appSource, /\{allItems\.map\(\(item, index\) => \(/);
  assert.doesNotMatch(appSource, /FH CONSOLE/);
  assert.match(appSource, /build \{APP_CHANGELOG\.buildId\}/);
  assert.match(appSource, /APP_CHANGELOG\.builtAt\.slice\(0, 10\)/);
  assert.match(appSource, /Last sync \$\{sync\.lastSyncedAt/);
  // The bottom of the sidebar no longer carries the version number or the link.
  assert.doesNotMatch(appSource, /v\{APP_VERSION\}<\/span>/);
  assert.doesNotMatch(appSource, /GITHUB_REPO_URL/);
});

// The choice is read at first render. The hosted boot moves every financehub
// key into IndexedDB, so the choice would vanish on the next launch unless it
// stays in localStorage. Signing out would also drop it.
test('the interface choice survives the cache migration and a sign-out', () => {
  const local = { [BRIDGE_PREFERENCE_KEY]: 'bridge', 'financehub.state.v1': '{}' };
  assert.deepEqual(entriesToMigrate(local, new Set()), [['financehub.state.v1', '{}']]);
  // store.ts clears financehub keys after a hosted sign-out; the choice is not one.
  assert.match(storeSource, /key !== BRIDGE_PREFERENCE_KEY/);
});
