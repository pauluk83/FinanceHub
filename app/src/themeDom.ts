import type { Theme } from './types';
import { themeColor } from './themeOptions';

/** The operating system's current light/dark appearance. */
export function detectSystemTheme(): Theme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** A "Follow system" choice resolves to light or dark before it reaches CSS. */
export const resolveTheme = (choice: Theme, system: Theme): Theme =>
  choice === 'system' ? system : choice;

/**
 * Apply an appearance choice to the document. The choice is kept separately
 * from the resolved colour because the iPhone shell uses it to release its
 * native appearance override.
 */
export function applyTheme(choice: Theme, system: Theme): Theme {
  const resolved = resolveTheme(choice, system);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themeChoice = choice;
  // iPhone paints the status-bar area with this, so the glass theme gets a
  // night sky there instead of the default dark blue.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor(resolved));
  return resolved;
}
