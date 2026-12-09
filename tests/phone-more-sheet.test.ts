import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
const more = readFileSync(new URL('../app/src/phoneMore.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/src/theme.css', import.meta.url), 'utf8');
const phone = css.slice(css.indexOf('phone shell (R1)'));

test('a swipe up on the tab bar opens the More sheet', () => {
  assert.match(app, /onTouchStart=\{\(event\) => \{ tabSwipeY\.current = event\.touches\[0\]\?\.clientY \?\? null; \}\}/);
  assert.match(app, /if \(from - to > 24\) setMoreOpen\(true\);/);
  assert.match(app, /const tabSwipeY = useRef<number \| null>\(null\);/);
  // Tapping More still opens it: the swipe is an addition, not a replacement.
  assert.match(app, /onClick=\{\(\) => setMoreOpen\(true\)\}/);
  assert.match(app, /aria-expanded=\{moreOpen\}/);
});

test('the bar is built from the saved layout, not a fixed list', () => {
  assert.doesNotMatch(app, /const PHONE_TABS =/);
  assert.match(app, /const phoneTabs = phoneTabItems\(state\.dataset/);
  assert.match(app, /\{phoneTabs\.map\(\(tab\) => \(/);
  assert.match(app, /items: group\.items\.filter\(\(item\) => !phoneTabIds\.includes\(item\.id\)\)/);
});

test('the sheet lists every section the bar does not hold', () => {
  assert.match(app, /const phoneMoreSections = visibleNav/);
  assert.match(app, /\{phoneShell && moreOpen && \(\s*<PhoneMore/s);
  // The bar's four tabs stay off the sheet, and search is one row inside it.
  assert.match(more, /className=\{`more-item \$\{current === item\.id \? 'active' : ''\}`\}/);
  assert.match(more, /className="more-item more-search" onClick=\{onOpenSearch\}/);
  assert.match(more, /role="dialog"\s*\n\s*aria-modal="true"\s*\n\s*aria-label="More sections"/);
});

test('it closes on a downward drag, the backdrop, Escape and a section change', () => {
  assert.match(more, /const closeAfter = useRef\(90\);/);
  assert.match(more, /if \(drag > closeAfter\.current\) onClose\(\);/);
  assert.match(more, /<div className="more-backdrop" onPointerDown=\{onClose\}>/);
  assert.match(more, /event\.key === 'Escape'/);
  assert.match(app, /useEffect\(\(\) => \{ setMoreOpen\(false\); \}, \[view\]\);/);
  assert.match(app, /onNavigate=\{\(id\) => \{ setMoreOpen\(false\); navigate\(id\); \}\}/);
});

test('the sheet stays inside the phone shell and clears the home indicator', () => {
  assert.match(phone, /\.more-backdrop \{\s*position: absolute; inset: 0;/);
  assert.match(phone, /\.more-sheet \{[\s\S]*?max-height: calc\(var\(--phone-viewport-h, 100%\) \* 0\.78\);[\s\S]*?padding-bottom: max\(env\(safe-area-inset-bottom\), 8px\);/);
  assert.match(phone, /\.more-body \{[\s\S]*?overflow-y: auto; overscroll-behavior: contain;/);
});
