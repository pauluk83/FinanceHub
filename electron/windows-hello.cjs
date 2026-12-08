'use strict';

/**
 * Windows Hello for the packaged app.
 *
 * Electron has no Windows Hello API, so a small .NET helper asks Windows for
 * consent through IUserConsentVerifierInterop and reports the result on stdout.
 * This module owns the spawn, the availability cache and the one rule the
 * renderer must not be able to skip: a stored vault passphrase is only handed
 * back inside a short window after Hello actually verified the person.
 *
 * The passphrase itself lives in the same DPAPI-backed value store as the rest
 * of the desktop data, so it is encrypted for this Windows account even while
 * FinanceHub is closed. Keeping it is opt-in, mirroring the Keychain copy the
 * iPhone shell keeps behind Face ID.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const PREF_KEY = 'financehub.windowshello.v1';
const PASSPHRASE_KEY = 'financehub.vault.passphrase.v1';
const RECENT_VERIFICATION_MS = 2 * 60 * 1000;
const AVAILABILITY_TTL_MS = 60 * 1000;
const VERIFY_TIMEOUT_MS = 90 * 1000;
const AVAILABILITY_TIMEOUT_MS = 15 * 1000;
const MAX_PASSPHRASE_LENGTH = 1024;

const AVAILABILITY_RESULTS = new Set([
  'Available',
  'DeviceNotPresent',
  'NotConfiguredForUser',
  'DisabledByPolicy',
  'DeviceBusy',
  'RetriesExhausted',
]);

const VERIFICATION_RESULTS = new Set([
  'Verified',
  'DeviceNotPresent',
  'NotConfiguredForUser',
  'DisabledByPolicy',
  'DeviceBusy',
  'RetriesExhausted',
  'Canceled',
]);

/** The unpacked helper path; app.asar cannot be executed by Windows. */
function defaultExePath() {
  if (process.platform !== 'win32') return '';
  const unpacked = process.resourcesPath
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'electron', 'windows-hello', 'FinanceHub-Hello.exe')
    : '';
  if (unpacked && fs.existsSync(unpacked)) return unpacked;
  return path.join(__dirname, 'windows-hello', 'FinanceHub-Hello.exe');
}

/** A prompt result maps to a verified flag and a message the UI can show. */
function parseVerification(code, stdout, stderr) {
  const text = String(stdout || '').trim();
  const detail = String(stderr || '').trim();
  if (text === 'Verified') return { ok: true, verified: true, reason: 'verified' };
  if (VERIFICATION_RESULTS.has(text)) {
    if (text === 'Canceled') return { ok: true, verified: false, reason: 'cancelled' };
    return { ok: true, verified: false, reason: text };
  }
  if (Number(code) === 2) {
    return { ok: false, verified: false, reason: 'interop', error: detail || 'Windows Hello could not be shown.' };
  }
  if (Number(code) === 3) {
    return { ok: false, verified: false, reason: 'helper', error: detail || 'Windows Hello is unavailable.' };
  }
  return { ok: false, verified: false, reason: 'unknown', error: detail || 'Windows Hello did not answer.' };
}

function parseAvailability(code, stdout) {
  const text = String(stdout || '').trim();
  return { available: Number(code) === 0 && text === 'Available', reason: AVAILABILITY_RESULTS.has(text) ? text : 'unknown' };
}

/** The HWND inside Electron's native handle buffer, for the prompt's owner. */
function nativeWindowHandle(window) {
  try {
    const handle = window?.getNativeWindowHandle?.();
    if (!handle || !Buffer.isBuffer(handle) || handle.length < 4) return 0;
    return handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0);
  } catch {
    return 0;
  }
}

function createWindowsHello({ getSecureStore, exePath = defaultExePath(), platform = process.platform, runProcess = null } = {}) {
  let availability = null;
  let availabilityCheckedAt = 0;
  let lastVerifiedAt = 0;

  const supported = () => Boolean(runProcess) || (platform === 'win32' && Boolean(exePath) && fs.existsSync(exePath));
  const store = () => getSecureStore?.() ?? null;

  const readPreference = async () => {
    try {
      return await store()?.get(PREF_KEY) === '1';
    } catch {
      return false;
    }
  };

  const passphraseSaved = async () => {
    try {
      return Boolean(await store()?.get(PASSPHRASE_KEY));
    } catch {
      return false;
    }
  };

  const run = runProcess || ((args, timeout) => new Promise((resolve) => {
    execFile(exePath, args, { timeout, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? -1 : 0;
      resolve({ code, stdout, stderr, error });
    });
  }));

  async function status() {
    if (!supported()) return { supported: false, available: false, enabled: await readPreference(), passphraseSaved: await passphraseSaved(), reason: 'unsupported' };
    const now = Date.now();
    if (availability !== null && now - availabilityCheckedAt < AVAILABILITY_TTL_MS) {
      return { supported: true, available: availability, enabled: await readPreference(), passphraseSaved: await passphraseSaved() };
    }
    const result = await run(['availability'], AVAILABILITY_TIMEOUT_MS);
    const parsed = parseAvailability(result.code, result.stdout);
    availability = parsed.available;
    availabilityCheckedAt = now;
    return { supported: true, available: parsed.available, enabled: await readPreference(), passphraseSaved: await passphraseSaved(), reason: parsed.reason };
  }

  async function verify({ hwnd = 0, message = 'Unlock FinanceHub' } = {}) {
    if (!supported()) return { ok: false, verified: false, reason: 'unsupported', error: 'Windows Hello is only available in the Windows app.' };
    const text = String(message || '').slice(0, 200);
    const result = await run([text, String(hwnd)], VERIFY_TIMEOUT_MS);
    if (result.error && result.error.killed) {
      return { ok: false, verified: false, reason: 'timeout', error: 'The Windows Hello prompt was not answered.' };
    }
    const parsed = parseVerification(result.code, result.stdout, result.stderr);
    if (parsed.verified) lastVerifiedAt = Date.now();
    return parsed;
  }

  /** Passphrases are only released just after a successful Hello check. */
  async function readPassphrase() {
    if (!await readPreference()) return { state: 'disabled' };
    let stored = null;
    try {
      stored = await store()?.get(PASSPHRASE_KEY) ?? null;
    } catch {
      stored = null;
    }
    if (!stored) return { state: 'none' };
    if (Date.now() - lastVerifiedAt > RECENT_VERIFICATION_MS) return { state: 'locked' };
    return { state: 'ok', passphrase: stored };
  }

  async function savePassphrase(passphrase) {
    if (!await readPreference()) return { ok: false, error: 'Turn on Windows Hello first.' };
    if (typeof passphrase !== 'string' || !passphrase || passphrase.length > MAX_PASSPHRASE_LENGTH) {
      return { ok: false, error: 'That passphrase cannot be saved.' };
    }
    try {
      const target = store();
      if (!target) return { ok: false, error: 'Secure local storage is unavailable.' };
      await target.set(PASSPHRASE_KEY, passphrase);
      return { ok: true };
    } catch {
      return { ok: false, error: 'The passphrase could not be saved.' };
    }
  }

  async function forgetPassphrase() {
    try {
      await store()?.remove(PASSPHRASE_KEY);
      return { ok: true };
    } catch {
      return { ok: false, error: 'The saved passphrase could not be removed.' };
    }
  }

  /**
   * Ending the verification window. Called when the app locks, so a later PIN
   * unlock cannot lean on a Hello check that happened before the lock.
   */
  function lock() {
    lastVerifiedAt = 0;
    return { ok: true };
  }

  return { status, verify, readPassphrase, savePassphrase, forgetPassphrase, lock, readPreference };
}

module.exports = {
  AVAILABILITY_TTL_MS,
  PREF_KEY,
  PASSPHRASE_KEY,
  RECENT_VERIFICATION_MS,
  createWindowsHello,
  defaultExePath,
  nativeWindowHandle,
  parseAvailability,
  parseVerification,
};
