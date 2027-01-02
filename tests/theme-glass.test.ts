/**
 * The liquid glass theme promises a dark backdrop with frosted, translucent
 * surfaces. This guards the two things that make it what it is: nothing opaque
 * hiding the colours behind the glass, and text still legible on the night sky.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');
const block = css.match(/:root\[data-theme='glass'\]\s*\{([^}]*)\}/)?.[1] ?? '';
const vars = Object.fromEntries(
  [...block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
);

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

test('the glass theme defines a dark, translucent palette', () => {
  assert.ok(block, "theme.css has a :root[data-theme='glass'] block");
  assert.ok(luminance(vars.bg) < 0.05, `the background is near-black, got ${vars.bg}`);
  for (const name of ['panel', 'panel-2', 'panel-3', 'line']) {
    assert.match(vars[name] ?? '', /^rgba\(/, `--${name} stays see-through so the backdrop shows`);
  }
});

test('glass surfaces are actually frosted', () => {
  const surface = css.match(/:root\[data-theme='glass'\] \.card(?:[\s\S]*?)\{([^}]*)\}/)?.[1] ?? '';
  assert.ok(surface, "theme.css frosts .card in the glass theme");
  assert.match(surface, /backdrop-filter:\s*blur\(/, '.card blurs what is behind it');
  // Safari 17 needs the prefixed property; the production CSS keeps both.
  assert.match(surface, /-webkit-backdrop-filter:\s*blur\(/, 'the prefixed filter is kept for older iOS');
  assert.match(css, /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/, 'only phones without either filter get an opaque pane');
});

test('the production CSS keeps the WebKit glass prefix', () => {
  const vite = readFileSync(new URL('../app/vite.config.ts', import.meta.url), 'utf8');
  assert.match(vite, /cssTarget: \['chrome120', 'safari17'\]/, 'the Safari CSS target preserves -webkit-backdrop-filter');
  assert.match(vite, /cssMinify: 'esbuild'/, 'esbuild keeps the prefixed and unprefixed filters instead of collapsing to one');
});

test('single-layer panes get a stronger specular fill than nested cards', () => {
  const panel = css.match(/:root\[data-theme='glass'\] \.panel:where\(:not\(\.account-details\)\) \{([^}]*)\}/)?.[1] ?? '';
  const metric = css.match(/:root\[data-theme='glass'\] \.metric \{([^}]*)\}/)?.[1] ?? '';
  assert.match(panel, /background-color: rgba\(5, 11, 20, 0\.40\);/, 'section panes carry their own faint tint');
  assert.match(panel, /background-image: linear-gradient\(155deg/, 'section panes keep the specular sheen');
  assert.match(panel, /inset 0 1px 0 rgba\(255, 255, 255, 0\.42\)/, 'section panes get a lit top rim');
  assert.match(metric, /background-color: rgba\(5, 11, 20, 0\.38\);/, 'metric tiles are not left as flat grey glass');
  assert.match(metric, /background-image: linear-gradient\(155deg/, 'metric tiles keep the specular sheen');

  assert.match(metric, /border-radius: var\(--radius\);/, 'metric tiles are as round as the cards beside them');

  const providers = readFileSync(new URL('../app/src/views/providers.tsx', import.meta.url), 'utf8');
  assert.match(providers, /<Section title=\{heading\} actions=\{actions\} className="account-details">/, 'the panel that hosts the KPI cards keeps the shared, darker fill');
  assert.doesNotMatch(css, /:root\[data-theme='glass'\] \.panel:not\(/, 'the stronger pane selector must not outrank the reduced-transparency and no-backdrop rules');
});

test('the glass is a clear lens, not a milky wash', () => {
  // Apple's iOS 26 glass shows the colour behind it. The grey look came from a
  // white haze laid over every pane, so the surface is a thin dark tint that
  // lets the blurred sky through, with the light caught on its top rim only.
  const surface = css.match(/:root\[data-theme='glass'\] \.card(?:[\s\S]*?)\{([^}]*)\}/)?.[1] ?? '';
  assert.match(surface, /background-color: rgba\(5, 11, 20, 0\.48\);/, 'the surface is a dark tint that still shows the sky');
  assert.doesNotMatch(surface, /rgba\(255, 255, 255, 0\.2[0-9]\)/, 'no milky white haze sits on the glass');
  assert.match(surface, /inset 0 1px 0 rgba\(255, 255, 255, 0\.45\)/, 'the top rim catches the light');
  assert.match(surface, /inset 0 -1px 0 rgba\(0, 0, 0, 0\.30\)/, 'the bottom edge falls into shade');
  assert.match(css, /:root\[data-theme='glass'\] [.]mobile-tabs \{[^}]*background: rgba\(5, 11, 20, 0\.50\);/, 'the phone tab bar is clear glass');
  assert.match(css, /:root\[data-theme='glass'\] [.]topbar \{[^}]*background: rgba\(5, 11, 20, 0\.50\);/, 'the phone toolbar is the same clear glass');
});

test('the sky stays behind the glass instead of flooding it', () => {
  // A loud wash under a heavy saturation pulled the colour through every pane,
  // so page and card merged into one teal fog. The wash and the filter are mild,
  // and the console grid is held back so the panes keep a clean edge.
  const sky = css.match(/:root\[data-theme='glass'\] body \{([^}]*)\}/)?.[1] ?? '';
  assert.ok(sky, 'the glass sky is defined');
  const washes = [...sky.matchAll(/rgba\(\d+, \d+, \d+, ([0-9.]+)\)/g)].map((match) => Number(match[1]));
  assert.ok(washes.length >= 4, 'the sky is built from its colour washes');
  assert.ok(Math.max(...washes) <= 0.22, `the strongest wash stays gentle, got ${Math.max(...washes)}`);
  const surface = css.match(/:root\[data-theme='glass'\] \.card(?:[\s\S]*?)\{([^}]*)\}/)?.[1] ?? '';
  assert.match(surface, /backdrop-filter: blur\(32px\) saturate\(125%\)/, 'the frost does not amplify the colour');
  assert.doesNotMatch(surface, /brightness\(/, 'the pane is not lightened on top of the sky');
  assert.match(css, /:root\[data-theme='glass'\] body::before \{ opacity: 0\.18; \}/, 'the grid is dimmed on glass');
});

test('reduce transparency removes the sheen as well as the blur', () => {
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-transparency'), css.indexOf('@supports not'));
  const flattened = reduced.slice(0, reduced.indexOf('}'));
  assert.match(flattened, /background-color: #0b1220;/, 'the flattened pane is opaque');
  assert.match(flattened, /background-image: none;/, 'the translucent sheen is removed with the blur');
  assert.match(flattened, /:root\[data-theme='glass'\] \.panel,/, 'the flat pane selector covers every panel');
});

test('systems without backdrop filters still get an opaque glass pane', () => {
  const fallback = css.slice(css.indexOf('@supports not ((backdrop-filter'));
  for (const selector of ['card', 'panel', 'hero', 'metric', 'notice', 'auth-card', 'auth-points span', 'auth-theme', 'lock-card', 'tour-card', 'update-card', 'guide-intro', 'guide-toc', 'guide-entry', 'nav-tooltip', 'skip-link', 'update-stats > div', 'update-notes', 'topbar', 'mobile-tabs', 'toast']) {
    assert.match(
      fallback,
      new RegExp(`\\.${selector}(?=[\\s,{])`),
      `.${selector} has no backdrop filter support, so it needs an opaque fill`,
    );
  }
});

test('every shared glass surface is also covered by both fallbacks', () => {
  const start = css.indexOf('/* One shared surface');
  const end = css.indexOf('{', start);
  const main = css.slice(start, end);
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-transparency'), css.indexOf('@supports not'));
  const fallback = css.slice(css.indexOf('@supports not'));
  const selectors = [...main.matchAll(/:root\[data-theme='glass'\] (\.[^,\n{]+)/g)]
    .map((match) => match[1].trim());
  assert.ok(selectors.length >= 30, 'the shared glass group is read from the source');
  for (const selector of selectors) {
    const pattern = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(reduced, new RegExp(pattern), `reduced transparency covers ${selector}`);
    assert.match(fallback, new RegExp(pattern), `the no-backdrop fallback covers ${selector}`);
  }
});

test('reduce transparency flattens every glass layer, not only the cards', () => {
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-transparency'), css.indexOf('@supports not'));
  for (const selector of ['auth-social', 'auth-card', 'auth-points span', 'auth-theme', 'lock-card', 'tour-card', 'update-card', 'guide-intro', 'guide-toc', 'guide-entry', 'nav-tooltip', 'skip-link', 'update-stats > div', 'update-notes', 'provider-card', 'portal-note', 'sidebar', 'topbar', 'mobile-tabs', 'thead th']) {
    const pattern = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(reduced, new RegExp(pattern), `the reduced-transparency rule covers ${selector}`);
  }
});

test('the phone chrome floats like iOS 26', () => {
  // The bar is a row inside the visible shell rather than fixed to a layout
  // viewport that a full-bleed WKWebView makes taller than the screen, which is
  // what pushed its labels under the bottom edge of the phone.
  assert.match(css, /[.]app \{[\s\S]*?grid-template-rows: minmax\(0, 1fr\) auto;[\s\S]*?height: var\(--phone-viewport-h, 100dvh\);\s*\}/, 'the tab bar is the last row of the visible shell');
  assert.match(css, /[.]mobile-tabs \{[^}]*margin: 0 6px calc\(2px \+ env\(safe-area-inset-bottom\)\)/, 'the bar floats above the home indicator instead of growing with it');
  assert.match(css, /:root\[data-theme='glass'\] [.]mobile-tabs \{[^}]*margin: 0 calc\(10px \+ env\(safe-area-inset-right\)\)[\s\S]*?border-radius: 28px;[\s\S]*?-webkit-backdrop-filter: blur\(42px\)/, 'the tab bar is a glass capsule above the home indicator');
  assert.match(css, /:root\[data-theme='glass'\] [.]topbar \{[^}]*margin: calc\(env\(safe-area-inset-top\) \+ 4px\)[^}]*border-radius: 22px;/, 'the toolbar floats as the same glass capsule');
  assert.match(css, /:root\[data-theme='glass'\] [.]topbar \{[^}]*padding: 6px 10px;/, 'the capsule keeps a compact padding');
  assert.match(css, /:root\[data-theme='glass'\] [.]topbar [.]month-select,[\s\S]*?border-radius: 999px;/, 'the month and year pickers are glass pills');
  assert.match(css, /:root\[data-theme='glass'\] [.]mobile-tab[.]active \{[\s\S]*?background-image: linear-gradient/, 'the selected tab is a lighter pane');
});

test('one theme catalogue drives the picker, the topbar and the browser colour', async () => {
  const { THEMES, nextTheme, themeColor, themeLabel } = await import('../app/src/themeOptions.ts');
  const { isThemeChoice } = await import('../app/src/themePreference.ts');
  assert.deepEqual(THEMES.map((entry) => entry.id), ['starfleet', 'glass', 'dark']);
  for (const entry of THEMES) assert.equal(isThemeChoice(entry.id), true, `${entry.id} is accepted from storage`);
  assert.equal(isThemeChoice('sepia'), false, 'unknown themes are rejected');
  assert.equal(themeColor('glass'), '#04070d', 'matches the glass --bg');
  assert.match(themeLabel('glass'), /Liquid glass/);
  assert.equal(nextTheme('dark'), 'starfleet');
  assert.equal(nextTheme('glass'), 'dark', 'the cycle wraps');

  const settings = readFileSync(new URL('../app/src/views/tools/settings.tsx', import.meta.url), 'utf8');
  assert.match(settings, /aria-label="Theme"/);
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /applyTheme\(state\.theme\)/);
  const themeDom = readFileSync(new URL('../app/src/themeDom.ts', import.meta.url), 'utf8');
  assert.match(themeDom, /themeColor\(theme\)/, 'the shared document helper owns the browser colour');

  // The boot script cannot import the TS catalogue, so keep its copy honest.
  const boot = readFileSync(new URL('../app/public/theme-boot.js', import.meta.url), 'utf8');
  assert.ok(
    boot.includes(`const CHOICES = [${THEMES.map((entry) => `'${entry.id}'`).join(', ')}];`),
    'the pre-React script has the same theme ids as the catalogue',
  );
  for (const entry of THEMES) {
    assert.ok(boot.includes(`${entry.id}: '${themeColor(entry.id)}'`), `${entry.id} uses the same browser colour`);
  }
  const sw = readFileSync(new URL('../app/public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /NETWORK_FIRST = new Set\(\['\/theme-boot\.js'\]\)/, 'the unhashed boot script is network-first');

  const login = readFileSync(new URL('../app/src/views/login.tsx', import.meta.url), 'utf8');
  assert.match(login, /aria-label="Theme"/, 'the auth card lets a fresh device choose a theme');
  assert.match(login, /writeThemePreference\(next\)/, 'choosing a theme on the auth card saves it');
});

test('the saved theme paints the signed-out screens before React mounts', async () => {
  const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
  const bootAt = html.indexOf('./theme-boot.js');
  const mainAt = html.indexOf('/src/main.tsx');
  assert.ok(bootAt >= 0, 'index.html loads the boot script');
  assert.ok(mainAt >= 0 && bootAt < mainAt, 'the theme is applied before the app bundle');

  const boot = readFileSync(new URL('../app/public/theme-boot.js', import.meta.url), 'utf8');
  assert.match(boot, /financehub\.theme\.v1/, 'the boot script reads the device theme key');
  assert.match(boot, /root\.dataset\.theme/, 'the boot script sets the document theme');
  assert.doesNotMatch(boot, /prefers-color-scheme|matchMedia/, 'there is no Follow system resolution');

  const { readThemePreference, writeThemePreference, THEME_PREFERENCE_KEY } = await import('../app/src/themePreference.ts');
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  assert.equal(readThemePreference(storage), 'starfleet', 'a new device opens on the default');
  assert.equal(writeThemePreference('glass', storage), true);
  assert.equal(readThemePreference(storage), 'glass');
  assert.equal(values.get(THEME_PREFERENCE_KEY), 'glass');
  values.set(THEME_PREFERENCE_KEY, 'unknown-theme');
  assert.equal(readThemePreference(storage), 'starfleet', 'an unknown saved value moves to the default');
  assert.equal(values.get(THEME_PREFERENCE_KEY), 'starfleet', 'the stale value is replaced');

  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /readThemePreference\(\)/, 'the app loads the device theme when a budget opens');
  assert.match(app, /writeThemePreference\(theme\)/, 'selecting a theme saves it for the next launch');
  assert.match(app, /writeThemePreference\(state\.theme\)/, 'the active theme is seeded for the sign-in screen');
});

test('the glass theme reaches the signed-out surfaces instead of an opaque shell', () => {
  for (const selector of ['auth-shell', 'legal-shell', 'portal-page', 'lock-screen', 'auth-loading']) {
    assert.match(
      css,
      new RegExp(`:root\\[data-theme='glass'\\] \\.${selector}[^{]*\\{[^}]*background: transparent;`),
      `.${selector} lets the glass backdrop through`,
    );
  }
  const art = css.match(/:root\[data-theme='glass'\] \.auth-art \{([^}]*)\}/)?.[1] ?? '';
  assert.ok(art, 'the sign-in artwork has a glass treatment');
  assert.match(art, /backdrop-filter:\s*blur\(44px\)/, 'the artwork frosts the backdrop');
  assert.match(art, /-webkit-backdrop-filter:\s*blur\(44px\)/, 'the prefixed artwork filter is kept for iOS');
  assert.match(css, /:root\[data-theme='glass'\] \.legal-head,[\s\S]*?backdrop-filter: blur\(44px\)/, 'legal pages get a glass header');
  for (const selector of ['lock-card', 'tour-card', 'update-card', 'guide-intro', 'guide-toc', 'guide-entry', 'nav-tooltip', 'skip-link', 'update-stats > div', 'update-notes', 'auth-theme']) {
    assert.match(css, new RegExp(`:root\\[data-theme='glass'\\] \\.${selector},`), `.${selector} joins the glass surfaces`);
  }
});

test('text stays legible on the glass backdrop', () => {
  for (const name of ['text', 'muted', 'faint']) {
    const value = ratio(vars[name], vars.bg);
    assert.ok(value >= 4.5, `${name} text is ${value.toFixed(2)}:1 on the background, expected at least 4.5:1`);
  }
  assert.ok(ratio(vars.accent, vars.bg) >= 4.5, 'the accent is readable as text');
  assert.ok(ratio(vars['accent-2'], vars.bg) >= 4.5, 'the second accent is readable as text');
});
