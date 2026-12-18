import type { Theme } from './types';
import { THEME_CATALOG, THEME_IDS } from './themeCatalog.ts';

/** The Settings picker, the topbar cycle and the browser colour share one list. */
export const THEMES = THEME_CATALOG;

const CYCLE: Theme[] = THEME_IDS;

export const themeEntry = (theme: Theme) => THEMES.find((entry) => entry.id === theme) ?? THEMES[0];
export const themeLabel = (theme: Theme) => themeEntry(theme).label;
export const themeColor = (theme: Theme) => themeEntry(theme).color;

export const nextTheme = (theme: Theme): Theme => {
  const index = CYCLE.indexOf(theme);
  return CYCLE[(index + 1) % CYCLE.length] ?? CYCLE[0];
};
