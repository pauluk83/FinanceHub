import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const appSource = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');

test('a month step at December or January moves the year', () => {
  assert.match(appSource, /if \(next < 1\) \{ setMonth\(12\); setActiveYear\(yearRef\.current - 1\); \}/);
  assert.match(appSource, /else if \(next > 12\) \{ setMonth\(1\); setActiveYear\(yearRef\.current \+ 1\); \}/);
  assert.match(appSource, /if \(e\.key === '\['\) stepMonth\(-1\);/);
});

test('shortcuts wait for an open dialog and the palette closed', () => {
  assert.match(appSource, /document\.querySelector\('\[role="dialog"\]'\)/);
  assert.match(appSource, /setViewHistory\(\[\]\);[\s\S]{0,60}setView\(nav\[0\]/);
});

// The menu lists every section of the current budget and has no search box;
// the shell shows which build is running and when it last synced.
test('the menu has no search box and the sidebar shows the build and last sync', () => {
  assert.doesNotMatch(appSource, /palette-input/);
  assert.doesNotMatch(appSource, /Search sections and this budget/);
  assert.match(appSource, /\{allItems\.map\(\(item, index\) => \(/);
  assert.doesNotMatch(appSource, /FH CONSOLE/);
  assert.match(appSource, /build \{APP_BUILD\.buildId\}/);
  assert.match(appSource, /APP_BUILD\.builtAt\.slice\(0, 10\)/);
  assert.match(appSource, /Last sync \$\{sync\.lastSyncedAt/);
  // The bottom of the sidebar no longer carries the version number or the link.
  assert.doesNotMatch(appSource, /v\{APP_VERSION\}<\/span>/);
  assert.doesNotMatch(appSource, /GITHUB_REPO_URL/);
});
