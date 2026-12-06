import type { Theme } from './types';
import { t } from './i18n.ts';
import { THEME_CATALOG, THEME_IDS } from './themeCatalog.ts';

/** The Settings picker, the topbar cycle and the browser colour share one list. */
export const THEMES = THEME_CATALOG;

const CYCLE: Theme[] = ['dark', ...THEME_IDS.filter((id) => id !== 'dark')];

export const themeEntry = (theme: Theme) => THEMES.find((entry) => entry.id === theme) ?? THEMES[1];
/** Resolved at call time so a language change relabels the topbar immediately. */
export const themeLabel = (theme: Theme) =>
  theme === 'system' ? `🖥 ${t('theme.system')}` : themeEntry(theme).label;
export const themeColor = (theme: Theme) => themeEntry(theme).color;

export const nextTheme = (theme: Theme): Theme => {
  const index = CYCLE.indexOf(theme);
  return CYCLE[(index + 1) % CYCLE.length] ?? 'dark';
};
