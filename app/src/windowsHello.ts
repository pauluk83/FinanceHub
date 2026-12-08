/**
 * Windows Hello on the desktop.
 *
 * The packaged Windows app can ask Windows for consent through the helper in
 * electron/windows-hello. Nothing here runs in a browser, on the hosted site or
 * on the iPhone: without the desktop bridge every call answers "unavailable",
 * so the PIN, the passphrase and Face ID keep working exactly as before.
 *
 * Keeping the vault passphrase behind Hello is opt-in. When it is on, the main
 * process stores it in the DPAPI-backed value store and only hands it back for
 * two minutes after a successful Hello check.
 */

import { readPersistedValue, removePersistedValue, writePersistedValue } from './store';
import { normalizeIdleMinutes, type AppLockConfig } from './appLock';

export const WINDOWS_HELLO_KEY = 'financehub.windowshello.v1';
export const WINDOWS_HELLO_IDLE_MINUTES = 5;

export type StoredVaultPassphrase =
  | { state: 'ok'; passphrase: string }
  | { state: 'none' | 'locked' | 'disabled' | 'unavailable' };

function desktop() {
  return typeof window === 'undefined' ? undefined : window.financeHubDesktop;
}

export function windowsHelloSupported(): boolean {
  return Boolean(desktop()?.windowsHello);
}

/** The preference is device-local, like the PIN: never synced, never in a backup. */
export async function readWindowsHelloPreference(): Promise<boolean> {
  return (await readPersistedValue(WINDOWS_HELLO_KEY)) === '1';
}

export async function writeWindowsHelloPreference(enabled: boolean): Promise<void> {
  if (enabled) await writePersistedValue(WINDOWS_HELLO_KEY, '1');
  else await removePersistedValue(WINDOWS_HELLO_KEY);
}

export interface WindowsHelloStatus {
  available: boolean;
  enabled: boolean;
  /** True when this device holds a vault passphrase Hello can release. */
  passphraseSaved: boolean;
}

const NO_HELLO: WindowsHelloStatus = { available: false, enabled: false, passphraseSaved: false };

export async function windowsHelloStatus(): Promise<WindowsHelloStatus> {
  const api = desktop()?.windowsHello;
  if (!api) return NO_HELLO;
  try {
    const reply = await api.status();
    if (!reply?.ok || !reply.value) return NO_HELLO;
    return {
      available: reply.value.available,
      enabled: reply.value.enabled,
      passphraseSaved: reply.value.passphraseSaved === true,
    };
  } catch {
    return NO_HELLO;
  }
}

/** True only when Windows has Hello enrolled and a verification device ready. */
export async function windowsHelloAvailable(): Promise<boolean> {
  return (await windowsHelloStatus()).available;
}

export async function verifyWindowsHello(reason: string): Promise<{ verified: boolean; message?: string }> {
  const api = desktop()?.windowsHello;
  if (!api) return { verified: false, message: 'Windows Hello is only available in the Windows app.' };
  try {
    const reply = await api.verify(reason);
    if (!reply?.ok) return { verified: false, message: reply?.error ?? 'Windows Hello could not be shown.' };
    if (reply.value?.verified) return { verified: true };
    const name = reply.value?.reason;
    if (name === 'cancelled') return { verified: false, message: 'Windows Hello was cancelled.' };
    if (name === 'DeviceNotPresent' || name === 'NotConfiguredForUser' || name === 'DisabledByPolicy') {
      return { verified: false, message: 'Windows Hello is not set up for this account. Use your PIN or passphrase instead.' };
    }
    if (name === 'DeviceBusy') return { verified: false, message: 'Windows Hello is busy. Try again in a moment.' };
    if (name === 'RetriesExhausted') return { verified: false, message: 'Too many Windows Hello attempts. Try again, or use your PIN.' };
    return { verified: false, message: reply.value?.error ?? 'Windows Hello did not verify you.' };
  } catch {
    return { verified: false, message: 'Windows Hello could not be shown.' };
  }
}

/** Ends the release window, so a PIN unlock cannot reuse an earlier Hello check. */
export async function relockWindowsHello(): Promise<void> {
  const api = desktop()?.windowsHello;
  if (!api?.relock) return;
  try {
    await api.relock();
  } catch {
    /* the window expires on its own even if this call fails */
  }
}

export async function readStoredVaultPassphrase(): Promise<StoredVaultPassphrase> {
  const api = desktop()?.vaultPassphrase;
  if (!api) return { state: 'unavailable' };
  try {
    const reply = await api.read();
    const value = reply?.value;
    if (!reply?.ok || !value) return { state: 'unavailable' };
    return value.state === 'ok' ? { state: 'ok', passphrase: value.passphrase } : { state: value.state };
  } catch {
    return { state: 'unavailable' };
  }
}

export async function storeVaultPassphrase(passphrase: string): Promise<boolean> {
  const api = desktop()?.vaultPassphrase;
  if (!api || !passphrase) return false;
  try {
    const reply = await api.save(passphrase);
    return Boolean(reply?.ok && reply.value?.ok);
  } catch {
    return false;
  }
}

export async function forgetStoredVaultPassphrase(): Promise<void> {
  const api = desktop()?.vaultPassphrase;
  if (!api) return;
  try {
    await api.forget();
  } catch {
    /* the preference is off either way, so a leftover value is never released */
  }
}

/** How long the app may idle before it locks: the PIN's window, else Hello's. */
export function lockIdleMinutes(appLock: AppLockConfig | null): number {
  return appLock ? normalizeIdleMinutes(appLock.idleMinutes) : WINDOWS_HELLO_IDLE_MINUTES;
}
