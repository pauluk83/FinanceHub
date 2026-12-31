'use strict';

const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { safeStorage } = require('electron');

const PREFIX = Buffer.from('FH1:');

function assertKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 200) {
    throw new Error('Invalid secure-storage key');
  }
}

/**
 * SQLite is the local container; every value is encrypted with Electron's
 * safeStorage (Windows DPAPI, macOS Keychain, or the OS keyring on Linux).
 * This is deliberately not a plaintext JSON/localStorage store.
 */
function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function createSecureStore(filePath) {
  const db = new DatabaseSync(filePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS secure_kv (
      key TEXT PRIMARY KEY,
      value BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const read = db.prepare('SELECT value FROM secure_kv WHERE key = ?');
  const write = db.prepare(`
    INSERT INTO secure_kv (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `);
  const remove = db.prepare('DELETE FROM secure_kv WHERE key = ?');
  const listRows = db.prepare('SELECT key, value FROM secure_kv ORDER BY key');

  async function requireEncryption() {
    if (!await safeStorage.isAsyncEncryptionAvailable()) {
      throw new Error('OS secure storage is unavailable; refusing to persist data');
    }
  }

  /**
   * decryptStringAsync resolves to `{ result, shouldReEncrypt }`, not a string.
   * Reading `.result` is what makes the value usable; when the OS rotated its key
   * the value is written back so the next read does not decrypt twice over.
   */
  async function decryptValue(blob, key) {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(blob);
    if (shouldReEncrypt) {
      try {
        write.run(key, Buffer.concat([PREFIX, await safeStorage.encryptStringAsync(result)]), new Date().toISOString());
      } catch {
        /* the readable value is still returned */
      }
    }
    return result;
  }

  return {
    async get(key) {
      assertKey(key);
      const row = read.get(key);
      if (!row) return null;
      await requireEncryption();
      const value = Buffer.from(row.value);
      if (!value.subarray(0, PREFIX.length).equals(PREFIX)) {
        throw new Error('Unsupported secure-storage value');
      }
      return decryptValue(value.subarray(PREFIX.length), key);
    },

    async set(key, value) {
      assertKey(key);
      if (typeof value !== 'string') throw new Error('Secure-storage values must be strings');
      await requireEncryption();
      const encrypted = await safeStorage.encryptStringAsync(value);
      write.run(key, Buffer.concat([PREFIX, encrypted]), new Date().toISOString());
    },

    remove(key) {
      assertKey(key);
      remove.run(key);
    },

    async list() {
      await requireEncryption();
      const values = {};
      for (const row of listRows.all()) {
        const value = Buffer.from(row.value);
        if (!value.subarray(0, PREFIX.length).equals(PREFIX)) {
          throw new Error('Unsupported secure-storage value');
        }
        values[row.key] = await decryptValue(value.subarray(PREFIX.length), row.key);
      }
      return values;
    },

    /**
     * Rebuild the SQLite file to reclaim free pages. VACUUM writes a compact
     * copy; the WAL checkpoint then truncates the journal so the file shrinks
     * on disk. Returns the file size before and after, including the journal.
     */
    compact() {
      const measure = () => fileSize(filePath) + fileSize(`${filePath}-wal`);
      const beforeBytes = measure();
      db.exec('VACUUM');
      try {
        db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      } catch {
        /* the rebuilt file is already in place */
      }
      return { beforeBytes, afterBytes: measure() };
    },

    close() {
      db.close();
    },
  };
}

module.exports = { createSecureStore };
