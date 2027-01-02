#!/usr/bin/env node
/** Build the Windows NSIS installer and delta app archive. */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBuilderPackageVersion } from './electron-builder-compat.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const result = withBuilderPackageVersion(ROOT, pkg.version, ({ revision }) => spawnSync(
  process.execPath,
  [
    join(ROOT, 'node_modules', 'electron-builder', 'cli.js'),
    '--config', 'electron-builder.win.cjs',
    '--win', 'nsis',
    '--x64',
    '--publish', 'never',
  ],
  {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      FINANCEHUB_RELEASE_VERSION: pkg.version,
      BUILD_NUMBER: revision,
    },
  },
));
if (result.error) throw result.error;
process.exit(result.status ?? 1);
