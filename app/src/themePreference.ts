import type { Theme } from './types';
import { THEME_PREFERENCE_KEY } from './themeKeys.ts';
import { THEME_IDS } from './themeCatalog.ts';

export { THEME_PREFERENCE_KEY, THEME_PREFERENCE_PREFIX } from './themeKeys.ts';

/** The appearance a device opens in until it chooses another. */
export const DEFAULT_THEME: Theme = 'starfleet';

/**
 * A theme is a device preference, not part of a budget. Keeping it in its own
 * key lets the sign-in screen apply the last choice before a user (or a budget)
 * has loaded, and keeps the choice when a hosted sign-out clears cached budget
 * data. The same key is read by `public/theme-boot.js` before React mounts.
 */
type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): ThemeStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export const isThemeChoice = (value: unknown): value is Theme =>
  typeof value === 'string' && THEME_IDS.includes(value as Theme);

/**
 * The last theme chosen on this device, or null when the store is unreachable.
 * A choice that is no longer offered (such as a removed theme) moves to the
 * default and is replaced, so the next launch opens cleanly. The same rule runs
 * in `public/theme-boot.js` before React mounts.
 */
export function readThemePreference(storage: ThemeStorage | null = browserStorage()): Theme | null {
  if (!storage) return null;
  try {
    const saved = storage.getItem(THEME_PREFERENCE_KEY);
    if (saved !== null && isThemeChoice(saved)) return saved;
    if (saved !== null) storage.setItem(THEME_PREFERENCE_KEY, DEFAULT_THEME);
    return DEFAULT_THEME;
  } catch {
    return null;
  }
}

/** Persist the choice for the next app launch and the signed-out screens. */
export function writeThemePreference(
  theme: Theme,
  storage: ThemeStorage | null = browserStorage(),
): boolean {
  if (!storage || !isThemeChoice(theme)) return false;
  try {
    storage.setItem(THEME_PREFERENCE_KEY, theme);
    return true;
  } catch {
    return false;
  }
}
