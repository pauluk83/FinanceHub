#!/usr/bin/env node
/**
 * Copy the hosted web build into the iPhone app so the shell serves it from the
 * phone instead of fetching financehub-uk.pages.dev.
 *
 * It is the same bundle the site serves, which is deliberate: sign-in, sync, the
 * vault and the AI section keep working, and a release only has to be copied in
 * with `npm run bundle:ios` before the app is rebuilt.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = join(ROOT, 'dist-web');
// SwiftPM resource paths are relative to the target directory, not the package.
const TARGET = join(ROOT, 'ios', 'FinanceHub', 'Sources', 'FinanceHub', 'Resources', 'web');

function fail(message) {
  console.error(`bundle:ios — ${message}`);
  process.exit(1);
}

// One command string, so Windows and POSIX both run the project's own script.
try {
  execSync('npm run build:web:hosted', { cwd: ROOT, stdio: 'inherit' });
} catch (error) {
  fail(`the hosted web build failed (${error.message}); the app keeps its previous bundle`);
}

if (!existsSync(join(SITE, 'index.html'))) fail('dist-web/index.html is missing after the build');

rmSync(TARGET, { recursive: true, force: true });
mkdirSync(TARGET, { recursive: true });
cpSync(SITE, TARGET, {
  recursive: true,
  // `_headers` is a Cloudflare Pages file and means nothing inside the app.
  filter: (source) => !source.split(/[\\/]/).pop().startsWith('_headers'),
});

let bytes = 0;
function measure(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) measure(child);
    else bytes += statSync(child).size;
  }
}
measure(TARGET);

console.log(`bundle:ios — web build copied into Sources/FinanceHub/Resources/web (${(bytes / 1024 / 1024).toFixed(2)} MiB)`);
