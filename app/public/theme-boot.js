/*
 * Apply the saved appearance before React (and the CSP-checked module bundle)
 * mounts. Without this the document keeps the hard-coded theme until the budget
 * loads, so a reload on the sign-in screen lost the chosen scheme.
 *
 * This is a classic external script, not an inline one, because the production
 * Content-Security-Policy allows scripts from this origin only.
 */
(() => {
  'use strict';

  const KEY = 'financehub.theme.v1';
  const DEFAULT = 'starfleet';
  const CHOICES = ['starfleet', 'glass', 'dark'];
  const COLORS = {
    starfleet: '#030817',
    glass: '#04070d',
    dark: '#0a101c',
  };

  const savedChoice = () => {
    try {
      const value = window.localStorage.getItem(KEY);
      if (value === null) return DEFAULT;
      if (CHOICES.includes(value)) return value;
      // A saved choice that is no longer offered moves to the default and is
      // replaced, so the next launch opens cleanly.
      window.localStorage.setItem(KEY, DEFAULT);
      return DEFAULT;
    } catch {
      /* Private mode or a blocked store falls back to the default. */
      return DEFAULT;
    }
  };

  const apply = () => {
    const choice = savedChoice();
    const root = document.documentElement;
    root.dataset.theme = choice;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLORS[choice] || COLORS[DEFAULT]);
  };

  apply();

  // A theme changed in another tab should reach an already-open sign-in screen
  // even though React has not mounted (or is showing an auth screen).
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) apply();
  });
})();
