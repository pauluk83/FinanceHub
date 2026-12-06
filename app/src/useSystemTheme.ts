import { useEffect, useState } from 'react';
import type { Theme } from './types';
import { detectSystemTheme } from './themeDom';

/** Follow the operating system's light/dark setting for the life of the page. */
export function useSystemTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(detectSystemTheme);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (event: MediaQueryListEvent) => setTheme(event.matches ? 'light' : 'dark');
    setTheme(media.matches ? 'light' : 'dark');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return theme;
}
