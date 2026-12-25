#!/usr/bin/env node
/**
 * Sign the release iPhone IPA for AppsOnAir OTA, or re-sign it when the 7-day
 * development profile expires.
 *
 *   npm run ios:sign
 *   npm run ios:sign -- --udid 00008140-001A742C0E98801C
 *
 * It runs scripts/ios-sign.py inside WSL, where the xtool login, signing
 * identity and anisette server live. The target UDID comes from --udid,
 * FINANCEHUB_IOS_UDID, the connected iPhone, or the saved target in
 * release/ios/signing-target.json. The unsigned release IPA and its provenance
 * are not changed; the signed file is release/ios/FinanceHub-<version>-signed.ipa.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const flags = process.argv.slice(2);

/** `D:\finance` → `/mnt/d/finance`, so WSL sees the same checkout. */
function wslPath(winPath) {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(winPath);
  if (!match) return winPath.replace(/\\/g, '/');
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

/** The first installed distribution, or FINANCEHUB_WSL. */
function detectDistro() {
  if (process.env.FINANCEHUB_WSL) return process.env.FINANCEHUB_WSL;
  const out = spawnSync('wsl.exe', ['-l', '-q'], { encoding: 'utf8' }).stdout ?? '';
  // `wsl -l -q` is UTF-16LE; stripping the NULs leaves the names.
  const names = out.replace(/\0/g, '').split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
  return names[0] ?? 'Ubuntu-24.04';
}

const DISTRO = detectDistro();
const helper = wslPath(join(ROOT, 'scripts', 'ios-sign.py'));
const root = wslPath(ROOT);

// Windows environment variables do not cross into WSL on their own; share the
// optional signing inputs through WSLENV so they work from the Windows shell.
const env = { ...process.env };
const forwarded = [];
if (process.env.FINANCEHUB_ZSIGN) env.FINANCEHUB_ZSIGN = wslPath(process.env.FINANCEHUB_ZSIGN);
for (const name of ['FINANCEHUB_IOS_UDID', 'FINANCEHUB_ZSIGN', 'XTL_ANISETTE_URL']) {
  if (env[name]) forwarded.push(`${name}/u`);
}
if (forwarded.length) {
  env.WSLENV = [process.env.WSLENV, ...forwarded].filter(Boolean).join(':');
}

const result = spawnSync(
  'wsl.exe',
  ['-d', DISTRO, '--', 'python3', helper, '--root', root, ...flags],
  { stdio: 'inherit', env },
);

if (result.error) {
  console.error(`ios:sign — could not start WSL (${result.error.message}).`);
  console.error('This step needs WSL with xtool, the signing identity and the anisette server.');
  process.exit(1);
}
process.exit(result.status ?? 1);
