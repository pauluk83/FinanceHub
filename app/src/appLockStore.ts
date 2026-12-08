import { readPersistedValue, removePersistedValue, writePersistedValue } from './store';
import { parseAppLock, type AppLockConfig } from './appLock';

export const APP_LOCK_KEY = 'financehub.applock.v1';
export const APP_LOCK_ATTEMPTS_KEY = 'financehub.applock.attempts.v1';

export interface LockAttempts {
  failures: number;
  blockedUntil: number;
}

/** Device-local, never part of the synced budget document. */
export async function readAppLock(): Promise<AppLockConfig | null> {
  return parseAppLock(await readPersistedValue(APP_LOCK_KEY));
}

export async function writeAppLock(config: AppLockConfig | null): Promise<boolean> {
  if (!config) {
    await removePersistedValue(APP_LOCK_KEY);
    return true;
  }
  return writePersistedValue(APP_LOCK_KEY, JSON.stringify(config));
}

export async function readLockAttempts(): Promise<LockAttempts> {
  try {
    const parsed = JSON.parse((await readPersistedValue(APP_LOCK_ATTEMPTS_KEY)) ?? 'null') as Partial<LockAttempts> | null;
    const failures = Number(parsed?.failures);
    const blockedUntil = Number(parsed?.blockedUntil);
    return {
      failures: Number.isFinite(failures) && failures > 0 ? Math.floor(failures) : 0,
      blockedUntil: Number.isFinite(blockedUntil) && blockedUntil > 0 ? blockedUntil : 0,
    };
  } catch {
    return { failures: 0, blockedUntil: 0 };
  }
}

export async function saveLockAttempts(attempts: LockAttempts): Promise<void> {
  const clean: LockAttempts = {
    failures: Math.max(0, Math.floor(attempts.failures)),
    blockedUntil: Math.max(0, Math.floor(attempts.blockedUntil)),
  };
  if (clean.failures === 0 && clean.blockedUntil === 0) await removePersistedValue(APP_LOCK_ATTEMPTS_KEY);
  else await writePersistedValue(APP_LOCK_ATTEMPTS_KEY, JSON.stringify(clean));
}
