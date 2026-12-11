/**
 * IndexedDB cache for the hosted build.
 *
 * `localStorage` caps an origin at about 5 MB and is synchronous; a growing
 * budget can fill it. IndexedDB has a much larger quota, so the hosted build
 * keeps its documents there and hydrates an in-memory map at boot, which keeps
 * the rest of the store synchronous. Existing `localStorage` documents are
 * migrated once and removed only after their IndexedDB write succeeds.
 *
 * The desktop app never uses this module: it has the DPAPI-backed store.
 */
import { THEME_PREFERENCE_PREFIX } from './themeKeys.ts';
import { BRIDGE_PREFERENCE_KEY } from './bridge/bridgeMode.ts';

const DB_NAME = 'financehub-cache';
const DB_VERSION = 1;
const STORE_NAME = 'documents';

let cache: Map<string, string> | null = null;
let dbPromise: Promise<IDBDatabase | null> | null = null;
let writeChain: Promise<void> = Promise.resolve();

/** Keys that must move; an entry already in IndexedDB wins over a stale copy. */
export function entriesToMigrate(
  local: Record<string, string>,
  cached: ReadonlySet<string>,
): [string, string][] {
  return Object.entries(local)
    .filter(([key, value]) => key.startsWith('financehub.')
      // The boot script reads the theme synchronously from localStorage before
      // this cache hydrates. Moving it into IndexedDB would make the next boot
      // miss it and paint the sign-in screen dark again. The interface choice is
      // the same kind of tiny device flag: it is read at first render, so it
      // stays in localStorage or the next launch drops it.
      && !key.startsWith(THEME_PREFERENCE_PREFIX)
      && key !== BRIDGE_PREFERENCE_KEY
      && typeof value === 'string'
      && !cached.has(key));
}

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/**
 * Run one write after the previous one settles. The chain survives a failure,
 * so the next write still runs, but the caller sees the rejection: a save can
 * only report success once IndexedDB has the document.
 */
function queueWrite(op: () => Promise<void>): Promise<void> {
  const run = writeChain.then(op);
  writeChain = run.catch(() => { /* the next queued write still runs */ });
  return run;
}

async function put(db: IDBDatabase, key: string, value: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function remove(db: IDBDatabase, key: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function localKeys(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key) continue;
      const value = localStorage.getItem(key);
      if (typeof value === 'string') out[key] = value;
    }
  } catch {
    /* sign-out and private mode can both refuse localStorage */
  }
  return out;
}

/** Load the cache, migrating any `localStorage` documents first. */
export async function hydrateIdbCache(): Promise<boolean> {
  const db = await open();
  if (!db) return false;
  const values = new Map<string, string>();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (typeof cursor.value === 'string') values.set(String(cursor.key), cursor.value);
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return false;
  }

  const local = localKeys();
  const pending = entriesToMigrate(local, new Set(values.keys()));
  for (const [key, value] of pending) {
    try {
      await put(db, key, value);
      values.set(key, value);
      localStorage.removeItem(key);
    } catch {
      /* keep the localStorage copy when the migration write fails */
    }
  }

  cache = values;
  return true;
}

/** The hydrated map, or null when IndexedDB is unavailable. */
export function idbValues(): Map<string, string> | null {
  return cache;
}

export function idbSet(key: string, value: string): Promise<void> {
  if (!cache) return Promise.resolve();
  cache.set(key, value);
  return queueWrite(async () => {
    const db = await open();
    if (!db) throw new Error('This browser refused its local database, so the budget was not written.');
    await put(db, key, value);
  });
}

export function idbRemove(key: string): Promise<void> {
  if (!cache) return Promise.resolve();
  cache.delete(key);
  return queueWrite(async () => {
    const db = await open();
    if (!db) throw new Error('This browser refused its local database, so the entry was not removed.');
    await remove(db, key);
  });
}
