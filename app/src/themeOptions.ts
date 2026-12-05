import type { Theme } from './types';
import { t } from './i18n.ts';

/**
 * One catalogue for the Settings picker, the topbar cycle and the browser
 * chrome colour, so adding a theme is a single edit.
 */
export const THEMES: { id: Theme; label: string; color: string }[] = [
  { id: 'glass', label: '🫧 Liquid glass', color: '#04070d' },
  { id: 'dark', label: '🌙 Dark', color: '#0a101c' },
  { id: 'light', label: '☀ Light', color: '#f2f5fa' },
  { id: 'contrast', label: '◐ Contrast', color: '#000000' },
  { id: 'system', label: '🖥 Follow system', color: '#0a101c' },
];

const CYCLE: Theme[] = ['dark', 'glass', 'light', 'contrast', 'system'];

export const themeEntry = (theme: Theme) => THEMES.find((entry) => entry.id === theme) ?? THEMES[1];
/** Resolved at call time so a language change relabels the topbar immediately. */
export const themeLabel = (theme: Theme) =>
  theme === 'system' ? `🖥 ${t('theme.system')}` : themeEntry(theme).label;
export const themeColor = (theme: Theme) => themeEntry(theme).color;

export const nextTheme = (theme: Theme): Theme => {
  const index = CYCLE.indexOf(theme);
  return CYCLE[(index + 1) % CYCLE.length] ?? 'dark';
};
