/**
 * Only Star Trek Academy, Liquid glass and Dark remain. These checks guard the
 * three-theme catalogue, the pre-React boot script, migration of removed saved
 * choices to the default, Dark's contrast, the iPhone shell list, and the
 * shared brand line and glass-£ mark.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const css = readFileSync(new URL('app/src/theme.css', root), 'utf8');
const boot = readFileSync(new URL('app/public/theme-boot.js', root), 'utf8');

const REMOVED = ['futuristic', 'light', 'contrast', 'system'] as const;

const paletteFor = (name: string) => {
  const start = css.indexOf(`:root[data-theme='${name}']`);
  assert.ok(start >= 0, `theme.css has a ${name} theme block`);
  const open = css.indexOf('{', start);
  const body = css.slice(open + 1, css.indexOf('}', open));
  return Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value.trim()]),
  );
};

const channel = (value: number) => {
  const srgb = value / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
};

function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(match, `expected a 6-digit hex colour, got ${hex}`);
  const value = Number.parseInt(match[1], 16);
  return 0.2126 * channel((value >> 16) & 255) + 0.7152 * channel((value >> 8) & 255) + 0.0722 * channel(value & 255);
}

function ratio(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const check = (label: string, foreground: string, background: string, minimum: number) => {
  const value = ratio(foreground, background);
  assert.ok(value >= minimum, `${label}: ${foreground} on ${background} is ${value.toFixed(2)}:1, expected at least ${minimum}:1`);
};

test('only Star Trek Academy, Liquid glass and Dark remain', async () => {
  const { THEMES, nextTheme, themeColor } = await import('../app/src/themeOptions.ts');
  const { DEFAULT_THEME, isThemeChoice } = await import('../app/src/themePreference.ts');

  assert.deepEqual(THEMES.map((entry) => entry.id), ['starfleet', 'glass', 'dark']);
  assert.deepEqual(THEMES.map((entry) => entry.label), ['🖖 Star Trek Academy', '🫧 Liquid glass', '🌙 Dark']);
  assert.equal(DEFAULT_THEME, 'starfleet', 'the picker leads with the default');
  for (const id of REMOVED) assert.equal(isThemeChoice(id), false, `${id} is no longer accepted`);
  for (const entry of THEMES) assert.equal(isThemeChoice(entry.id), true, `${entry.id} is accepted`);

  assert.equal(themeColor('starfleet'), '#030817');
  assert.equal(nextTheme('starfleet'), 'glass');
  assert.equal(nextTheme('glass'), 'dark');
  assert.equal(nextTheme('dark'), 'starfleet', 'the cycle wraps');
});

test('removed theme styles and system matching are gone', () => {
  assert.doesNotMatch(css, /data-theme='(futuristic|light|contrast|system)'/);
  for (const name of ['starfleet', 'glass', 'dark']) {
    assert.ok(Object.keys(paletteFor(name)).length > 0, `the ${name} palette remains`);
  }
  assert.doesNotMatch(css, /prefers-color-scheme/);
  assert.doesNotMatch(boot, /prefers-color-scheme|matchMedia/);
  assert.doesNotMatch(boot, /futuristic|'light'|'contrast'|'system'/);
  assert.doesNotMatch(boot, /themeChoice|data-theme-choice/);

  const html = readFileSync(new URL('app/index.html', root), 'utf8');
  assert.match(html, /<html lang="en-GB" data-theme="starfleet">/);
  assert.match(html, /<meta name="theme-color" content="#030817" \/>/);

  const manifest = JSON.parse(readFileSync(new URL('app/public/manifest.webmanifest', root), 'utf8'));
  assert.equal(manifest.background_color, '#030817', 'the installed PWA splash matches the default');
  assert.equal(manifest.theme_color, '#030817', 'the installed PWA chrome matches the default');
});

test('the boot script keeps the three themes and colours in step', () => {
  assert.match(boot, /const DEFAULT = 'starfleet';/);
  assert.match(boot, /const CHOICES = \['starfleet', 'glass', 'dark'\];/);
  assert.match(boot, /starfleet: '#030817'/);
  assert.match(boot, /glass: '#04070d'/);
  assert.match(boot, /dark: '#0a101c'/);
});

test('removed or unknown saved choices move to Starfleet and are replaced', async () => {
  const { readThemePreference, writeThemePreference, THEME_PREFERENCE_KEY } =
    await import('../app/src/themePreference.ts');
  const store = (initial: Record<string, string> = {}) => {
    const values = new Map(Object.entries(initial));
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
  };

  assert.equal(readThemePreference(store()), 'starfleet', 'a new device opens on Starfleet');

  for (const id of [...REMOVED, 'sepia']) {
    const storage = store({ [THEME_PREFERENCE_KEY]: id });
    assert.equal(readThemePreference(storage), 'starfleet', `${id} moves to the default`);
    assert.equal(storage.values.get(THEME_PREFERENCE_KEY), 'starfleet', `${id} is replaced in storage`);
  }

  for (const kept of ['starfleet', 'glass', 'dark']) {
    const storage = store({ [THEME_PREFERENCE_KEY]: kept });
    assert.equal(readThemePreference(storage), kept, `${kept} stays chosen`);
  }

  const saved = store();
  assert.equal(writeThemePreference('dark', saved), true);
  assert.equal(readThemePreference(saved), 'dark');
  assert.equal(saved.values.get(THEME_PREFERENCE_KEY), 'dark');
});

test('the dark theme keeps text legible on its panels', () => {
  const vars = paletteFor('dark');
  check('dark text', vars.text, vars.panel, 4.5);
  check('dark muted text', vars.muted, vars.panel, 4.5);
  check('dark accent on panels', vars.accent, vars.panel, 4.5);
  check('dark second accent on panels', vars['accent-2'], vars.panel, 4.5);
  check('dark danger on panels', vars.danger, vars.panel, 4.5);
  check('dark warn on panels', vars.warn, vars.panel, 4.5);
});

test('the iPhone shell stays dark with no Follow system bridge', () => {
  const bridge = readFileSync(new URL('ios/FinanceHub/Sources/FinanceHub/ShellBridge.swift', root), 'utf8');
  assert.doesNotMatch(bridge, /themeObserverScript|nativeThemes|themeDefaultsKey|data-theme-choice/);

  const webView = readFileSync(new URL('ios/FinanceHub/Sources/FinanceHub/FinanceWebView.swift', root), 'utf8');
  assert.doesNotMatch(webView, /themeObserverScript/);

  const rootView = readFileSync(new URL('ios/FinanceHub/Sources/FinanceHub/RootView.swift', root), 'utf8');
  assert.doesNotMatch(rootView, /nativeTheme|preferredScheme/);
  assert.match(rootView, /\.preferredColorScheme\(\.dark\)/);
});

test('every brand mark is the glass £ logo, and the sidebar says Planner', () => {
  const app = readFileSync(new URL('app/src/App.tsx', root), 'utf8');
  assert.match(app, /<div className="brand-sub">Income &amp; Expenses Planner<\/div>/);
  assert.doesNotMatch(app, /Income &amp; Expenses \{activeYear\}/, 'the year no longer trails the brand line');

  const mark = readFileSync(new URL('app/src/brandMark.tsx', root), 'utf8');
  assert.match(mark, /icon\.svg/, 'the mark is the app icon artwork');

  for (const file of ['app/src/App.tsx', 'app/src/views/login.tsx', 'app/src/views/legal.tsx',
    'app/src/views/peoplePortal.tsx', 'app/src/views/appChangelog.tsx', 'app/src/views/appUpdate.tsx']) {
    const source = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(source, /brand-mark[^>]*>\s*FH\s*</, `${file} still draws the old FH tile`);
    assert.match(source, /<BrandMark \/>/, `${file} uses the shared mark`);
  }

  assert.match(css, /\.brand-mark img \{ width: 100%; height: 100%; display: block; object-fit: cover; \}/);
});
