/*
 * Apply the saved appearance before React (and the CSP-checked module bundle)
 * mounts. Without this the document keeps the hard-coded dark theme until the
 * budget loads, so a reload on the sign-in screen lost Liquid Glass.
 *
 * This is a classic external script, not an inline one, because the production
 * Content-Security-Policy allows scripts from this origin only.
 */
(() => {
  'use strict';

  const KEY = 'financehub.theme.v1';
  const CHOICES = ['glass', 'dark', 'light', 'contrast', 'system'];
  const COLORS = {
    glass: '#04070d',
    dark: '#0a101c',
    light: '#f2f5fa',
    contrast: '#000000',
  };
  const media = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null;

  const savedChoice = () => {
    try {
      const value = window.localStorage.getItem(KEY);
      return CHOICES.includes(value) ? value : null;
    } catch {
      /* Private mode or a blocked store falls back to dark. */
      return null;
    }
  };

  const apply = () => {
    const choice = savedChoice() || 'dark';
    const resolved = choice === 'system' ? (media && media.matches ? 'light' : 'dark') : choice;
    const root = document.documentElement;
    root.dataset.theme = resolved;
    // The shell needs the choice, not the resolved colour, so "Follow system"
    // can release its native appearance override.
    root.dataset.themeChoice = choice;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLORS[resolved] || COLORS.dark);
  };

  apply();

  if (media) {
    if (typeof media.addEventListener === 'function') media.addEventListener('change', apply);
    else if (typeof media.addListener === 'function') media.addListener(apply);
  }

  // A theme changed in another tab should reach an already-open sign-in screen
  // even though React has not mounted (or is showing an auth screen).
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) apply();
  });
})();
