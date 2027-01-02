import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');
const start = css.indexOf('phone shell (R1)');
assert.ok(start > 0, 'the phone shell block is where the tests expect it');
const phone = css.slice(start, css.indexOf('\n}', css.indexOf('th, td { overflow-wrap: break-word; }', start)));

test('phone text scales with the display instead of sitting at the desktop size', () => {
  assert.match(phone, /--phone-text:\s*clamp\(13\.5px, 3\.9vw, 16\.5px\)/);
  assert.match(phone, /--phone-small:\s*clamp\(/);
  assert.match(phone, /body \{ font-size: var\(--phone-text\)/);
  assert.match(phone, /table \{ font-size: var\(--phone-small\)/);
});

test('the bottom tab bar keeps one compact size so taps land on the icon under the finger', () => {
  assert.match(phone, /--phone-icon:\s*16px;/);
  assert.match(phone, /--phone-tab-h:\s*36px;/, 'the tab keeps a short bar so pages show more');
  assert.match(phone, /\.mobile-tab \{[^}]*min-height: var\(--phone-tab-h\);/s);
  assert.match(phone, /\.mobile-tab-icon \{ font-size: var\(--phone-icon\)/);
  assert.doesNotMatch(phone, /\.mobile-tab-icon \{ font-size: clamp\(/);
  assert.doesNotMatch(phone, /\.mobile-tab \{ font-size: clamp\(/);
  assert.match(phone, /\.mobile-tabs \{[^}]*margin: 0 6px calc\(2px \+ env\(safe-area-inset-bottom\)\)/, 'the home-indicator inset sits in the margin, not in the tall bar');
});

test('the phone shell paints under the status bar but keeps the title clear', () => {
  assert.match(phone, /padding: calc\(clamp\(4px, 1\.4vw, 8px\) \+ env\(safe-area-inset-top\)\)/);
});

test('the phone toolbar is one bar with the back button and tab name beside the pickers', () => {
  // Back, title, lock badge, month, year and icons share one compact bar so the
  // top chrome does not take a second row of the screen.
  assert.match(phone, /\.topbar-left \{[^}]*display: flex; align-items: center; gap: 4px;/);
  assert.match(phone, /\.topbar-left \.back-button \{ flex: 0 0 auto;/);
  assert.match(phone, /\.topbar-left \.view-title \{ flex: 1 1 auto; min-width: 0;/);
  assert.match(phone, /\.topbar-left \.view-sub \{ display: none; \}/);
  assert.match(phone, /\.topbar-right \{[^}]*flex-wrap: wrap; align-items: center; gap: 4px; margin-left: 0; min-width: 0; \}/);
  assert.match(phone, /\.topbar \.badge \{ min-height: 28px;/);
  assert.match(phone, /\.topbar-divider \{ display: none; \}/);
});

test('the shell fits the view the web view is actually painted in', () => {
  // WebKit can report a page viewport larger than the view (safe-area insets
  // are added to it), which pushed the tab bar off the bottom and the
  // right-hand cards off the side of the screen. The native size wins.
  assert.match(phone, /\.app \{[\s\S]*?width: var\(--phone-viewport-w, calc\(100% \/ var\(--phone-page-zoom, 1\)\)\)/);
  assert.match(phone, /height: var\(--phone-viewport-h, 100dvh\)/);
  assert.match(phone, /html, body, #root \{[\s\S]*?height: var\(--phone-viewport-h, 100%\);[\s\S]*?\}/);
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /__financeHubViewSize/);
  assert.match(app, /--phone-viewport-w/);
  assert.match(app, /--phone-viewport-h/);
  assert.match(app, /Math\.min\(viewport\.height, screen\) \/ zoom/, 'the browser fallback still measures the visual viewport');
  const web = readFileSync(new URL('../ios/FinanceHub/Sources/FinanceHub/FinanceWebView.swift', import.meta.url), 'utf8');
  assert.match(web, /final class ShellWebView: WKWebView/, 'the shell web view publishes its own size');
  assert.match(web, /func publishLayout\(\)/);
  assert.match(web, /window\.__financeHubViewSize = /);
  assert.match(web, /size\.width \/ zoom/, 'the published size is in the page\'s zoomed pixels');
  assert.match(web, /ShellWebView\(frame: \.zero, configuration: configuration\)/, 'the shell view is the one that loads the page');
  assert.match(web, /webView\.pageZoom = scale/);
});

test('every full-bleed screen keeps its content inside the iOS safe areas', () => {
  assert.match(css, /\.auth-shell \{[\s\S]*?padding-top: env\(safe-area-inset-top\)/, 'the signed-out card clears the status bar');
  assert.match(css, /\.auth-loading \{[^}]*env\(safe-area-inset-top\)/, 'the auth loading screen clears the status bar');
  assert.match(css, /\.portal-top \{[\s\S]*?padding-top: calc\([^;]*env\(safe-area-inset-top\)/, 'the people portal header clears the status bar');
  assert.match(css, /\.legal-head \{[\s\S]*?padding-top: calc\([^;]*env\(safe-area-inset-top\)/, 'the legal header clears the status bar');
  assert.match(css, /\.lock-screen \{[\s\S]*?env\(safe-area-inset-top\)/, 'the device lock screen clears the status bar');
  assert.match(css, /\.mobile-tabs \{[^}]*padding-left: max\(4px, env\(safe-area-inset-left\)\)/, 'the tab bar respects landscape side insets and keeps a 4px gutter');
  assert.match(css, /:root\[data-theme='glass'\] \.mobile-tabs \{[^}]*margin: 0 calc\(10px \+ env\(safe-area-inset-right\)\)[^;]*calc\(10px \+ env\(safe-area-inset-left\)\)/, 'the floating capsule stays inside the landscape inset');
  assert.match(css, /\.content \{[\s\S]*?padding-left: calc\([^;]*env\(safe-area-inset-left\)/, 'the scrolling content clears the landscape sensor housing');
  assert.match(css, /@media \(min-width: 721px\) \{[\s\S]*?\.sidebar \{[\s\S]*?padding-left: env\(safe-area-inset-left\)/, 'the landscape rail clears the sensor housing');
  assert.match(css, /@media \(min-width: 721px\) \{[\s\S]*?\.topbar \{[\s\S]*?env\(safe-area-inset-top\)/, 'the landscape topbar clears the status bar');
  assert.match(css, /@media \(min-width: 721px\) \{[\s\S]*?\.content \{[\s\S]*?env\(safe-area-inset-right\)/, 'the landscape content clears the right safe area');
});

test('the Rent page pairs its action cards at half width', () => {
  assert.match(css, /\.rent-pair \{ display: grid; grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 460px\), 1fr\)\); gap: 16px; align-items: start; \}/);
  assert.match(css, /\.due-day-input \{ width: 64px; min-height: 34px/);
});

test('a phone shows every provider ledger as compact cards with no sideways swipe', () => {
  assert.match(css, /\.ledger-cards \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 720px\) \{\s*\.table-wrap\.phone-ledger-table \{ display: none; \}/);
  assert.match(css, /\.ledger-cards \{ display: grid; gap: 3px; padding: 3px; \}/);
  assert.match(css, /\.ledger-card-line-2 \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /\.ledger-card-line-3 \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /\.ledger-card-line-4 \{ grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /\.ledger-card-field \.table-input,[\s\S]*?min-width: 0 !important;/);
  assert.match(css, /\.ledger-card-actions \{ display: flex; align-items: center; gap: 3px; \}/);
  const providers = readFileSync(new URL('../app/src/views/providers.tsx', import.meta.url), 'utf8');
  assert.match(providers, /className="ledger-cards" ref=\{ledgerCardsRef\}/);
  assert.match(providers, /className="ledger-card-line ledger-card-actions"/);
  assert.match(providers, /phone-ledger-table/);
  assert.match(providers, /water: \[\['month', 'billPeriod', 'billAmountPence'\], \['paymentPence', 'balancePence', 'paid'\]\]/);
  assert.match(providers, /councilTax: \[\['date', 'ref', 'description'\], \['amountPence', 'balancePence', 'paid'\]\]/);
  assert.match(providers, /parkXmas: \[\['month', 'paymentPence', 'balancePence'\], \['totalPaidPence', 'paid'\]\]/);
  assert.match(providers, /pureCremation: \[\['month', 'paymentPence', 'balancePence'\], \['totalPaidPence', 'paid'\]\]/);
  assert.match(providers, /ovo: \[\['month', 'billPeriod', 'billAmountPence'\], \['creditPence', 'refundPence', 'paymentPence', 'balancePence'\]\]/);
  assert.match(providers, /o2: \[\['month', 'amountPence', 'paymentPence'\], \['balancePence', 'paid'\]\]/);
  assert.match(providers, /virgin: \[\['month', 'amountPence', 'paymentPence'\], \['balancePence', 'paid'\]\]/);
  assert.match(css, /\.bill-cards \.row-card \{ gap: 2px; padding: 4px 6px; \}/);
});

test('every phone field is 16px so iOS cannot zoom the app on focus', () => {
  // iOS zooms the page for a focused control under 16px and never zooms back
  // out, which is what made the app look resized with the tab bar off-screen.
  // Class rules (the month picker, the More search, inline bill inputs) beat the
  // old bare `input` rule, so the floor is important and covers those types.
  assert.match(css, /@media \(max-width: 720px\) \{\s*input:not\(\[type='checkbox'\]\)[\s\S]*?font-size: 16px !important;/);
  assert.match(css, /select,\s*textarea,\s*\.input, \.select, \.input\.compact, \.select\.compact/);
  assert.match(css, /html \{ touch-action: manipulation; \}/, 'a double tap cannot zoom the shell');
});

test('the document is the shell so a drag cannot shift the tab bar', () => {
  // With the page zoomed, a `100%` body was wider than the shell and a sideways
  // drag could pull the whole app out of position, tab bar included.
  assert.match(phone, /html, body, #root \{\s*width: var\(--phone-viewport-w, 100%\);\s*height: var\(--phone-viewport-h, 100%\);\s*\}/);
  const web = readFileSync(new URL('../ios/FinanceHub/Sources/FinanceHub/FinanceWebView.swift', import.meta.url), 'utf8');
  assert.match(web, /alwaysBounceHorizontal = false/);
  assert.match(web, /keyboardWillHideNotification/);
  assert.match(web, /setContentOffset\(\.zero, animated: false\)/);
});

test('opening a holiday form brings it into view and saving returns to the trip', () => {
  const holidays = readFileSync(new URL('../app/src/views/holidays.tsx', import.meta.url), 'utf8');
  assert.match(holidays, /const formRef = useRef<HTMLDivElement \| null>\(null\)/);
  assert.match(holidays, /formRef\.current\?\.scrollIntoView\(\{ block: 'start', behavior: 'smooth' \}\)/);
  assert.match(holidays, /\}, \[formOpen, costFor, editing\]\)/);
  assert.match(holidays, /ref=\{trackForm\}/, 'both conditional forms are tracked by the same ref');
  assert.match(holidays, /rowRefs\.current\.get\(reveal\.key\)\?\.scrollIntoView\(\{ block: 'start'/);
  assert.match(holidays, /revealTrip\(costFor\.key\)/);
  assert.match(holidays, /returnKey\.current = savedTripKey\(next, year, editing\)/);
  assert.match(holidays, /const key = returnKey\.current;\s*returnKey\.current = null;/);
});

test('phone overlays fill the shell, not a wider layout viewport', () => {
  assert.match(css, /^\.app \{ position: relative;/m);
  assert.match(phone, /\.palette-backdrop,\s*\.toast,\s*\.tour-backdrop,\s*\.feedback-backdrop,\s*\.update-backdrop \{\s*position: absolute;\s*\}/);
  assert.match(phone, /\.feedback-dialog \{ max-height: calc\(var\(--phone-viewport-h, 100vh\) - 40px\); \}/);
  assert.match(phone, /\.update-card \{ max-height: calc\(var\(--phone-viewport-h, 100vh\) - 48px\); \}/);
});

test('every phone section keeps compact spacing', () => {
  // The cards carry the content; the gaps around them do not need a desktop's
  // worth of space on a screen that shows one card at a time.
  assert.match(phone, /\.view \{ gap: 5px; \}/);
  assert.match(phone, /\.panel-head \{ padding: 6px 8px; gap: 5px; \}/);
  assert.match(phone, /\.panel-head p \{ margin-top: 1px; font-size: 10px; line-height: 1\.25; \}/);
  assert.match(phone, /\.card \{ padding: 6px 7px; \}/);
  assert.match(phone, /\.card-head \{ margin-bottom: 2px; gap: 5px; \}/);
  assert.match(phone, /\.kpi-value \{ font-size: clamp\(15px, 4\.4vw, 19px\); \}/);
  assert.match(phone, /\.kpi-grid \{[^}]*minmax\(clamp\(92px, 27vw, 150px\), 1fr\)\); gap: 4px; \}/);
  assert.match(phone, /\.metric-list \{[^}]*gap: 4px; padding: 5px 6px; \}/);
  assert.match(phone, /\.metric \{ padding: 4px 6px; \}/);
  assert.match(phone, /\.list-row \{ padding: 5px 8px; gap: 5px; \}/);
  assert.match(phone, /\.provider-card > summary \{ padding: 6px 8px; gap: 6px; \}/);
  assert.match(phone, /\.provider-card-body \{ gap: 6px; padding: 7px 8px 8px; \}/);
  assert.match(phone, /\.btn \{ min-height: clamp\(32px, 8\.5vw, 40px\);/);
  assert.match(ledgerCss, /\.table-wrap tr \{\s*display: block;\s*margin: 4px;\s*padding: 5px 8px;/);
});

test('a row wider than the phone pans sideways instead of clipping', () => {
  assert.match(phone, /\.content \{ overflow-x: auto/);
  assert.match(phone, /-webkit-overflow-scrolling: touch/);
  assert.match(phone, /overscroll-behavior-x: contain/);
});

test('long labels wrap rather than end in an ellipsis on a phone', () => {
  assert.match(phone, /white-space: normal;\s*overflow: visible;\s*text-overflow: clip;/);
  // `anywhere` let a name column shrink past the word, breaking "Vanquis" into
  // fragments; `break-word` keeps the word whole and lets the table pan instead.
  assert.match(phone, /th, td \{ overflow-wrap: break-word; \}/);
});

const ledgerCss = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');

test('a phone shows ledger cards and never the wide table', () => {
  assert.match(ledgerCss, /\.tx-cards \{ display: none; \}/);
  assert.match(ledgerCss, /@media \(max-width: 720px\) \{\s*\.tx-table \{ display: none; \}/);
  assert.match(ledgerCss, /\.tx-card-actions \{ display: flex; gap: 4px;/);
  assert.match(ledgerCss, /\.tx-card-foot \{ display: flex;/);
});

test('people, bills, accounts and cards are one compact card per row on a phone', () => {
  assert.match(ledgerCss, /\.bills-table, \.accounts-table, \.cards-table, \.people-table,[\s\S]*?\.monthly-income-table, \.monthly-expense-table, \.monthly-bills-table,\s*\.monthly-accounts-table, \.monthly-people-table \{ display: none; \}/);
  assert.match(ledgerCss, /\.row-cards \{ display: grid; gap: 4px; padding: 4px; \}/);
  assert.match(ledgerCss, /\.row-card \{\s*display: grid;\s*gap: 3px;\s*padding: 6px 7px;/);
  assert.match(ledgerCss, /\.row-card-fields \{ display: grid; grid-template-columns: repeat\(auto-fit, minmax\(100px, 1fr\)\); gap: 3px 5px; \}/);
  assert.match(ledgerCss, /\.tx-cards \{ display: grid; gap: 4px; padding: 4px; \}/);
  assert.match(ledgerCss, /\.tx-card \{[\s\S]*?padding: 6px 7px;/);
  const money = readFileSync(new URL('../app/src/views/money.tsx', import.meta.url), 'utf8');
  assert.match(money, /className="bills-table ledger-table-start"/);
  assert.match(money, /className="accounts-table ledger-table-start"/);
  assert.match(money, /className="cards-table ledger-table-start"/);
  assert.match(money, /className="people-table ledger-table-start"/);
  assert.match(money, /className="bill-changes-table ledger-table-start"/);
  assert.equal((money.match(/className="row-cards/g) ?? []).length, 5, 'bills, accounts, cards, people and bill changes each have a card list');
  assert.match(money, /className="row-cards people-cards"/);
  const overview = readFileSync(new URL('../app/src/views/overview.tsx', import.meta.url), 'utf8');
  assert.match(overview, /className="dash-accounts-table"/);
  assert.match(overview, /className="dash-cards-table"/);
  assert.match(overview, /className="dash-bills-table ledger-table-start"/);
  assert.match(overview, /className="monthly-income-table"/);
  assert.match(overview, /className="monthly-expense-table"/);
  assert.match(overview, /className="monthly-bills-table ledger-table-start"/);
  assert.match(overview, /className="monthly-accounts-table"/);
  assert.match(overview, /className="monthly-people-table"/);
  assert.equal((overview.match(/className="row-cards/g) ?? []).length, 9, 'Dashboard, Monthly and Income keep their compact card lists');
});

test('compact phone cards keep labels beside their values and use tighter spacing', () => {
  assert.match(ledgerCss, /\.account-cards \.row-card-fields > div \{ display: flex; align-items: center; gap: 4px; \}/);
  assert.match(ledgerCss, /\.breakdown-cards \.row-card \{ gap: 3px; padding: 4px 7px; \}/);
  assert.match(ledgerCss, /\.mini-cards \.row-card \{ gap: 3px; padding: 4px 7px; \}/);
  assert.match(ledgerCss, /\.people-owed-item \{ padding: 4px 7px; border-radius: 7px; \}/);
  assert.match(ledgerCss, /\.row-card-fields \.table-input:not\(:focus\) \{ border-color: var\(--line\); \}/);
});

test('compact phone card controls keep a 32px tap height', () => {
  assert.match(ledgerCss, /\.tx-card-actions \.btn \{[^}]*min-height: 32px;/);
  assert.match(ledgerCss, /\.row-card-actions \.btn \{[^}]*min-height: 32px;/);
  assert.match(ledgerCss, /\.row-card-check \{[^}]*min-height: 32px;/);
});

test('the dashboard no longer repeats the duplicate warning, and the menu closes on iOS', () => {
  const overview = readFileSync(new URL('../app/src/views/overview.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(overview, /duplicate groups|Review in Data health/);
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /Back to the previous section/);
  assert.match(app, /pushViewHistory/);
  assert.match(app, /window\.visualViewport/);
  assert.match(app, /palette-head/);
  assert.match(app, /aria-label="Back to the page"/);
  assert.match(app, /aria-label="Close the menu"/);
  const css = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');
  assert.match(css, /\.palette-head \{ display: flex;/);
});
