import type { Theme } from './types';
import { themeColor, themeEntry } from './themeOptions';

/** Apply a known appearance to the document and its browser chrome colour. */
export function applyTheme(choice: Theme): void {
  const theme = themeEntry(choice).id;
  const root = document.documentElement;
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor(theme));
}
