/**
 * Star Trek Academy is a 32nd-century Starfleet console: bright fleet-blue hull
 * panes over a blue nebula and starfield, Starfleet division ribbons in command
 * gold, science azure and operations red, LCARS-style pill navigation and
 * Bahnschrift type. These checks keep the palette legible, clearly
 * separate from Glass and Dark, free of external artwork, and wired
 * through the picker, boot script and iPhone bridge.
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
const ruleFor = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
};

const starfleet = varsOf(blockFor('starfleet'));
const dark = varsOf(blockFor('dark'));
const glass = varsOf(blockFor('glass'));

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
  const [light, darkColour] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (darkColour + 0.05);
}

const check = (label: string, foreground: string, background: string, minimum: number) => {
  const value = ratio(foreground, background);
  assert.ok(value >= minimum, `${label}: ${foreground} on ${background} is ${value.toFixed(2)}:1, expected at least ${minimum}:1`);
};

test('the Star Trek Academy theme defines its own Starfleet palette', () => {
  assert.ok(blockFor('starfleet'), "theme.css has a :root[data-theme='starfleet'] block");
  assert.equal(starfleet.bg, '#030817', 'the background is deep fleet blue');
  assert.equal(starfleet.panel, '#0b1f47', 'panels are royal Starfleet blue');
  assert.equal(starfleet.accent, '#ffcb57', 'primary signals use command gold');
  assert.equal(starfleet['accent-2'], '#5bc8ff', 'data uses science azure');
  assert.equal(starfleet.danger, '#ff8585', 'operations use red');
  assert.equal(starfleet.radius, '20px', 'corners follow the rounded Academy console');
});

test('it is a real scheme, not Dark or Glass with a new label', () => {
  for (const other of [dark, glass]) {
    assert.notEqual(starfleet.bg, other.bg);
    assert.notEqual(starfleet.panel, other.panel);
    assert.notEqual(starfleet.accent, other.accent);
    assert.notEqual(starfleet.radius, other.radius);
  }
  // Dark is graphite/green; this theme is blue/gold/red with rounded panes, so
  // a quick glance can tell them apart.
  assert.notEqual(starfleet['accent-2'], dark['accent-2']);
  assert.notEqual(starfleet.danger, dark.danger);
});

test('text and signals meet AA on every bridge surface', () => {
  for (const surface of ['bg', 'panel', 'panel-2', 'panel-3']) {
    check(`body text on ${surface}`, starfleet.text, starfleet[surface], 7);
    check(`muted text on ${surface}`, starfleet.muted, starfleet[surface], 4.5);
    check(`faint text on ${surface}`, starfleet.faint, starfleet[surface], 4.5);
    for (const signal of ['accent', 'accent-2', 'danger', 'warn', 'violet']) {
      check(`${signal} on ${surface}`, starfleet[signal], starfleet[surface], 4.5);
    }
  }
  check('primary button label on gold', '#06102a', starfleet.accent, 7);
  check('active month label on gold', '#06102a', starfleet.accent, 7);
});

test('the backdrop is a vivid nebula and starfield, not the shared console grid', () => {
  const body = ruleFor(":root[data-theme='starfleet'] body");
  assert.match(body, /radial-gradient\(circle 1\.5px at 26px 34px/, 'the sky has star points');
  assert.match(body, /rgba\(64, 140, 255, 0\.48\)/, 'a strong blue nebula glows behind the hull');
  assert.match(body, /rgba\(255, 180, 60, 0\.22\)/, 'a warm gold nebula lights the lower corner');
  assert.match(body, /rgba\(126, 86, 255, 0\.20\)/, 'a violet nebula adds depth');
  assert.match(body, /background-attachment: fixed/, 'the starfield stays fixed while the deck scrolls');
  assert.match(body, /font-family: 'Bahnschrift'/, 'the theme switches to the geometric console font');
  assert.doesNotMatch(css.slice(css.indexOf(":root[data-theme='starfleet'] body {")), /url\(/, 'the theme uses no external artwork');

  const grid = ruleFor(":root[data-theme='starfleet'] body::before");
  assert.match(grid, /opacity: 0;/, 'the shared console grid is hidden');
  assert.match(grid, /background-image: none;/, 'no grid lines remain behind the space scene');
});

test('cards, panels and the topbar carry the Starfleet division ribbon', () => {
  const hull = css.match(/:root\[data-theme='starfleet'\] \.card,[\s\S]*?\{([^}]*)\}/)?.[1] ?? '';
  assert.match(hull, /border-color: #2c579c/, 'hull panes have a bright blue edge');
  assert.match(hull, /border-radius: var\(--radius\)/, 'hull panes use the rounded Academy corner token');
  assert.match(hull, /linear-gradient\(155deg, #102a5c 0%, #0a1d43 60%, #0a1b3e 100%\)/, 'hull panes have a royal-blue gradient fill');
  const hullHead = css.match(/:root\[data-theme='starfleet'\] \.card,[\s\S]*?\{/)?.[0] ?? '';
  for (const selector of ['.card', '.panel', '.metric', '.settings-switcher', '.palette', '.verdict', '.deck-side']) {
    assert.ok(hullHead.includes(`:root[data-theme='starfleet'] ${selector}`), `the shared hull rule covers ${selector}`);
  }
  assert.match(ruleFor(":root[data-theme='starfleet'] .card"), /border-radius: 22px 22px 22px 8px/, 'cards have a swept Academy corner');
  const metric = ruleFor(":root[data-theme='starfleet'] .metric");
  assert.match(metric, /border-radius: 16px 16px 16px 5px/, 'metric tiles use the compact swept corner');
  assert.match(metric, /linear-gradient\(155deg, #14315f 0%, #0d244e 100%\)/, 'metric tiles have a brighter hull fill');

  const cardRibbon = ruleFor(":root[data-theme='starfleet'] .card::before");
  assert.match(cardRibbon, /height: 4px/, 'the card ribbon is a thick band');
  assert.match(cardRibbon, /#ffcb57 0 18%/, 'the card ribbon starts with command gold');
  assert.match(cardRibbon, /#5bc8ff 18% 76%/, 'the card ribbon runs through science azure');
  assert.match(cardRibbon, /#ff7a7a 76% 88%/, 'the card ribbon ends with operations red');

  const panelRibbon = ruleFor(":root[data-theme='starfleet'] .panel-head::after");
  assert.match(panelRibbon, /border-radius: 999px/, 'the panel tick is a rounded ribbon');
  assert.match(panelRibbon, /#ffcb57 0 28%, #5bc8ff 28% 74%, #ff7a7a 74% 100%/, 'the panel tick has all three division colours');

  const topbar = ruleFor(":root[data-theme='starfleet'] .topbar");
  assert.match(topbar, /linear-gradient\(90deg, #0b2453/, 'the topbar is a blue bridge bar');
  const topbarRibbon = ruleFor(":root[data-theme='starfleet'] .topbar::after");
  assert.match(topbarRibbon, /#ffcb57 0 20%, #5bc8ff 20% 78%, #ff7a7a 78% 100%/, 'the topbar has a tricolour underline');
});

test('the hero and sign-in artwork keep their surfaces without a crest watermark', () => {
  const hero = ruleFor(":root[data-theme='starfleet'] .hero");
  assert.match(hero, /border-radius: 28px 28px 28px 10px/, 'the hero has a swept console corner');
  assert.match(hero, /rgba\(91, 200, 255, 0\.38\)/, 'the hero catches bright science-blue light');
  assert.doesNotMatch(hero, /border-left: 3px solid/, 'the hero has no rail card border');

  assert.equal(ruleFor(":root[data-theme='starfleet'] .hero::before"), '', 'the hero has no crest watermark');
  assert.match(ruleFor(":root[data-theme='starfleet'] .hero::after"), /display: none;/, 'the shared corner reticle stays hidden');
  assert.match(ruleFor(":root[data-theme='starfleet'] .hero > *"), /z-index: 1;/, 'hero content stays above the background');

  assert.match(ruleFor(":root[data-theme='starfleet'] .auth-art"), /rgba\(64, 140, 255, 0\.42\)/, 'the sign-in artwork has a blue nebula');
  assert.equal(ruleFor(":root[data-theme='starfleet'] .auth-art::after"), '', 'the sign-in artwork has no crest watermark');
  const starfleetRules = [...css.matchAll(/:root\[data-theme='starfleet'\][^{]*\{([^}]*)\}/g)].map((match) => match[1]).join('\n');
  assert.ok(starfleetRules.length > 0, 'the Starfleet rules are present');
  assert.doesNotMatch(starfleetRules, /clip-path:\s*polygon\(/, 'the Starfleet theme has no arrowhead logo shape');
});

test('sidebar and controls use LCARS-style pill rows, gold pills and Bahnschrift', () => {
  const sidebar = ruleFor(":root[data-theme='starfleet'] .sidebar");
  assert.match(sidebar, /#0c2658/, 'the sidebar is fleet blue');
  assert.match(sidebar, /rgba\(91, 200, 255, 0\.28\)/, 'the sidebar has a science-blue glow');
  assert.match(ruleFor(":root[data-theme='starfleet'] .brand-mark"), /border-radius: 50%/, 'the brand mark gets a round gold ring');

  const nav = ruleFor(":root[data-theme='starfleet'] .nav-item.active");
  assert.match(nav, /border-radius: 999px/, 'the active nav row is a pill');
  assert.match(nav, /#ffcb57 0 9px/, 'the active pill has a gold LCARS cap');
  assert.match(nav, /rgba\(91, 200, 255, 0\.32\) 9px 100%/, 'the active pill body is science blue');
  assert.match(ruleFor(":root[data-theme='starfleet'] .nav-item.active::before"), /display: none;/, 'the shared rail marker is hidden');

  const primary = ruleFor(":root[data-theme='starfleet'] .btn.primary");
  assert.match(primary, /border-radius: 999px/, 'primary buttons are Starfleet gold pills');
  assert.match(primary, /color: #06102a/, 'primary button text is dark for contrast');

  const month = ruleFor(":root[data-theme='starfleet'] .month-btn.active");
  assert.match(month, /linear-gradient\(180deg, #ffcb57, #f0b23b\)/, 'the selected month is a solid gold tile');
  assert.match(month, /color: #06102a/, 'the selected month uses dark text');

  const headingFont = css.match(/:root\[data-theme='starfleet'\] \.panel-head h2,[\s\S]*?\{([^}]*)\}/)?.[1] ?? '';
  assert.match(headingFont, /font-family: 'Bahnschrift'/, 'panel, hero and page headings use the geometric console font');
  for (const selector of ['.panel-head h2', '.hero h2', '.view-title']) {
    assert.ok(headingFont.length > 0 && css.includes(`:root[data-theme='starfleet'] ${selector}`), `${selector} joins the heading font rule`);
  }
  assert.match(css, /:root\[data-theme='starfleet'\] \.kpi-value \{ font-family: 'Bahnschrift'/, 'KPI figures use the geometric console font');
});

test('signed-out screens sit on the space scene and the auth card has a gold cap', () => {
  for (const selector of ['auth-shell', 'legal-shell', 'portal-page', 'lock-screen', 'auth-loading']) {
    assert.match(
      css,
      new RegExp(`:root\\[data-theme='starfleet'\\] \\.${selector}[^{]*\\{[^}]*background: transparent;`),
      `.${selector} shows the starfield behind it`,
    );
  }
  const authCard = ruleFor(":root[data-theme='starfleet'] .auth-card");
  assert.match(authCard, /border-radius: 24px 24px 24px 8px/, 'the sign-in card has the swept console corner');
  assert.match(authCard, /border-top: 4px solid #ffcb57/, 'the sign-in card has a gold cap');
  assert.match(authCard, /linear-gradient\(160deg, #102b5e 0%, #091c42 100%\)/, 'the sign-in card is a blue hull panel');
});

test('the phone chrome uses the gold cap and rounded hull tabs', () => {
  const start = css.indexOf("/* Star Trek Academy on the phone");
  assert.ok(start >= 0, 'there is a phone block for the theme');
  const phone = css.slice(start, start + 1600);
  assert.match(phone, /:root\[data-theme='starfleet'\] \.mobile-tabs \{[^}]*border-top: 3px solid #ffcb57/, 'the phone tab bar has a gold cap');
  assert.match(phone, /:root\[data-theme='starfleet'\] \.mobile-tabs \{[^}]*border-radius: 22px/, 'the phone tab bar is a rounded hull pane');
  assert.match(phone, /:root\[data-theme='starfleet'\] \.mobile-tab\.active \{[^}]*linear-gradient\(180deg, #ffe08b, #ffcb57\)/, 'the selected phone tab is gold with dark text');
  assert.match(phone, /:root\[data-theme='starfleet'\] \.row-card,[\s\S]*?:root\[data-theme='starfleet'\] \.tx-card/, 'phone ledger cards get the hull treatment');
});

test('the theme reaches the picker, the boot script and the topbar cycle', async () => {
  const { THEMES, nextTheme, themeColor, themeLabel } = await import('../app/src/themeOptions.ts');
  const { isThemeChoice } = await import('../app/src/themePreference.ts');
  assert.deepEqual(THEMES.map((entry) => entry.id), ['starfleet', 'glass', 'dark']);
  assert.match(themeLabel('starfleet'), /Star Trek Academy/);
  assert.equal(themeColor('starfleet'), starfleet.bg, 'the browser chrome matches the theme background');
  assert.equal(isThemeChoice('starfleet'), true, 'storage accepts the new theme');
  assert.equal(nextTheme('dark'), 'starfleet', 'the topbar cycle reaches it');
  assert.equal(nextTheme('starfleet'), 'glass', 'the topbar cycle leaves it');

  const boot = readFileSync(new URL('app/public/theme-boot.js', root), 'utf8');
  assert.ok(boot.includes(`const CHOICES = [${THEMES.map((entry) => `'${entry.id}'`).join(', ')}];`), 'the pre-React boot script has the same theme ids');
  assert.ok(boot.includes(`starfleet: '${themeColor('starfleet')}'`), 'the boot script paints the same browser colour');
});
