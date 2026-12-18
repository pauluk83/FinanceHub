import type { Theme } from './types';

/**
 * The appearance catalogue. The storage validator, the Settings picker, the
 * topbar cycle and the browser chrome colour all read this one list. The
 * pre-React boot script keeps a plain-JS copy guarded by a test.
 */
export const THEME_CATALOG: { id: Theme; label: string; color: string }[] = [
  { id: 'starfleet', label: '🖖 Star Trek Academy', color: '#030817' },
  { id: 'glass', label: '🫧 Liquid glass', color: '#04070d' },
  { id: 'dark', label: '🌙 Dark', color: '#0a101c' },
];

export const THEME_IDS: Theme[] = THEME_CATALOG.map((entry) => entry.id);
