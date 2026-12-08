/**
 * Futuristic is the app's default scheme: a graphite instrument panel with one
 * signal-lime accent and ion-cyan data. These checks keep it legible, keep it
 * distinct from Dark rather than a rename, and keep the pre-React boot script
 * honest. They also guard the brand line and the shared glass-£ mark, which
 * replaced the "FH" monogram on every screen.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const css = readFileSync(new URL('app/src/theme.css', root), 'utf8');

const blockFor = (name: string) =>
  css.match(new RegExp(`:root\\[data-theme='${name}'\\]\\s*\\{([^}]*)\\}`))?.[1] ?? '';
const varsOf = (block: string) => Object.fromEntries(
  [...block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
);

const futuristic = varsOf(blockFor('futuristic'));
const dark = varsOf(blockFor('dark'));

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

test('the futuristic theme defines its own graphite palette', () => {
  assert.ok(blockFor('futuristic'), "theme.css has a :root[data-theme='futuristic'] block");
  assert.equal(futuristic.bg, '#060a0f', 'the background is graphite with a green cast');
  assert.equal(futuristic.accent, '#c2f24e', 'the signal colour is lime');
  assert.equal(futuristic['accent-2'], '#56e1ef', 'data uses ion cyan');
  assert.equal(futuristic.radius, '7px', 'corners are squared for the console look');
});

test('it is a real scheme, not Dark with another label', () => {
  assert.notEqual(futuristic.bg, dark.bg);
  assert.notEqual(futuristic.panel, dark.panel);
  assert.notEqual(futuristic.accent, dark.accent);
  assert.notEqual(futuristic.radius, dark.radius);
});

test('text and signals meet AA on every futuristic surface', () => {
  for (const surface of ['bg', 'panel', 'panel-2']) {
    check(`body text on ${surface}`, futuristic.text, futuristic[surface], 7);
    check(`muted text on ${surface}`, futuristic.muted, futuristic[surface], 4.5);
    check(`faint text on ${surface}`, futuristic.faint, futuristic[surface], 4.5);
    for (const signal of ['accent', 'accent-2', 'danger', 'warn', 'violet']) {
      check(`${signal} on ${surface}`, futuristic[signal], futuristic[surface], 4.5);
    }
  }
});

test('the theme reaches the picker, the boot script and the topbar cycle', async () => {
  const { THEMES, nextTheme, themeColor } = await import('../app/src/themeOptions.ts');
  const { DEFAULT_THEME } = await import('../app/src/themePreference.ts');
  assert.equal(THEMES[0].id, 'futuristic', 'the picker leads with the default scheme');
  assert.equal(DEFAULT_THEME, 'futuristic');
  assert.equal(themeColor('futuristic'), futuristic.bg, 'the browser chrome matches the theme');
  assert.equal(nextTheme('dark'), 'futuristic', 'the topbar cycle reaches it from Dark');

  const boot = readFileSync(new URL('app/public/theme-boot.js', root), 'utf8');
  assert.ok(boot.includes(`futuristic: '${themeColor('futuristic')}'`), 'the pre-React script paints the same colour');
  assert.match(boot, /const DEFAULT = 'futuristic';/, 'the boot script knows the default');

  const html = readFileSync(new URL('app/index.html', root), 'utf8');
  assert.match(html, /<meta name="theme-color" content="#060a0f" \/>/, 'index.html starts on the new colour');
});

test('a device still on the old Dark default moves over once', async () => {
  const { readThemePreference, writeThemePreference, THEME_PREFERENCE_KEY, THEME_DEFAULT_MARKER } =
    await import('../app/src/themePreference.ts');
  const store = (initial: Record<string, string>) => {
    const values = new Map(Object.entries(initial));
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
  };

  const fresh = store({});
  assert.equal(readThemePreference(fresh), 'futuristic', 'nothing saved opens on Futuristic');
  assert.equal(fresh.values.get(THEME_DEFAULT_MARKER), '1', 'the move is recorded');

  const oldDefault = store({ [THEME_PREFERENCE_KEY]: 'dark' });
  assert.equal(readThemePreference(oldDefault), 'futuristic', 'the built-in Dark default follows the new one');
  assert.equal(oldDefault.values.get(THEME_PREFERENCE_KEY), 'futuristic');

  const deliberate = store({ [THEME_PREFERENCE_KEY]: 'light' });
  assert.equal(readThemePreference(deliberate), 'light', 'a chosen scheme is left alone');

  const afterMove = store({ [THEME_PREFERENCE_KEY]: 'dark', [THEME_DEFAULT_MARKER]: '1' });
  assert.equal(readThemePreference(afterMove), 'dark', 'choosing Dark after the move keeps it');
  assert.equal(writeThemePreference('dark', afterMove), true);
  assert.equal(readThemePreference(afterMove), 'dark');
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
