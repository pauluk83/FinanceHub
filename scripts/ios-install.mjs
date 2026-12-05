#!/usr/bin/env node
/**
 * Put the current build on the connected iPhone with one command.
 *
 *   npm run ios:install                 bundle, build, install, launch, screenshot
 *   npm run ios:install -- --skip-bundle
 *   npm run ios:install -- --no-launch --no-shot
 *
 * The phone has to be attached to WSL first (`usbipd attach --wsl --busid …`,
 * which needs administrator rights) and it has to be awake. iOS refuses every
 * install while the screen is locked, and xtool's own installer then hangs at
 * "Connecting" forever instead of saying why. Set Settings → Display &
 * Brightness → Auto-Lock to **Never** while installing, and leave the phone on
 * the Home Screen.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const BUNDLE_ID = 'uk.financehub.app';
const WSL_DISTRO = process.env.FINANCEHUB_WSL ?? 'Ubuntu-24.04';
const PAIRING_TIMEOUT = 15;

const args = new Set(process.argv.slice(2));
const skipBundle = args.has('--skip-bundle');
const skipBuild = args.has('--skip-build');
const launch = !args.has('--no-launch');
const shot = !args.has('--no-shot');

/** `D:\finance` → `/mnt/d/finance`, so WSL sees the same checkout. */
function wslPath(winPath) {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(winPath);
  if (!match) return winPath.replace(/\\/g, '/');
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

const root = process.cwd();
const appDir = wslPath(join(root, 'ios', 'FinanceHub'));
const tempDir = wslPath(process.env.TEMP ?? process.env.TMP ?? '/tmp');

function step(message) {
  console.log(`\n▸ ${message}`);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function wsl(script) {
  return spawnSync('wsl.exe', ['-d', WSL_DISTRO, '--', 'bash', '-lc', script], {
    encoding: 'utf8',
  });
}

if (!skipBundle) {
  step('bundling the hosted web build into the app');
  if (run('npm', ['run', 'bundle:ios'], { shell: true }) !== 0) process.exit(1);
}

if (!skipBuild) {
  step('building the iPhone app');
  const build = spawnSync(
    'wsl.exe',
    ['-d', WSL_DISTRO, '--', 'bash', '-lc', `cd ${appDir} && xtool dev build`],
    { stdio: 'inherit' },
  );
  if ((build.status ?? 1) !== 0) process.exit(build.status ?? 1);
}

step('checking the phone');
const attached = wsl('idevice_id -l 2>&1');
const udid = (attached.stdout ?? '').split('\n').map((line) => line.trim()).find(Boolean);
if (!udid) {
  console.error(`
No iPhone is visible to WSL. Attach it first, in an administrator PowerShell:

  usbipd list
  Stop-Service "Apple Mobile Device Service"
  usbipd attach --wsl --busid <busid>

The busid changes when the cable is moved or the phone restarts.`);
  process.exit(1);
}

// A locked phone makes every lockdownd call block, so ask once and report
// instead of waiting: the fix is on the phone, not a retry.
const check = wsl(`timeout ${PAIRING_TIMEOUT} idevicepair validate 2>&1`);
const pairing = `${check.stdout ?? ''}${check.stderr ?? ''}`.trim();

if (!/SUCCESS/i.test(pairing)) {
  console.error(`
iPhone ${udid} did not answer: ${pairing || 'no reply from lockdownd'}

iOS cannot install while the screen is locked. Unlock the phone, set
Settings → Display & Brightness → Auto-Lock to Never, then run this again.`);
  process.exit(1);
}

step(`installing ${BUNDLE_ID}`);
const install = spawnSync(
  'wsl.exe',
  ['-d', WSL_DISTRO, '--', 'bash', '-lc', `cd ${appDir} && ideviceinstaller -i xtool/FinanceHub.app`],
  { stdio: 'inherit' },
);
if ((install.status ?? 1) !== 0) {
  console.error('The install failed — check that the phone is unlocked and still attached.');
  process.exit(install.status ?? 1);
}

if (launch) {
  step('launching');
  const launchResult = spawnSync(
    'wsl.exe',
    ['-d', WSL_DISTRO, '--', 'bash', '-lc', `idevicedebug run ${BUNDLE_ID}`],
    { stdio: 'inherit' },
  );
  if ((launchResult.status ?? 1) !== 0) {
    console.log('Could not launch automatically — open FinanceHub from the Home Screen.');
  }
}

if (shot) {
  step('screenshot');
  const target = `${tempDir}/financehub-ios.png`;
  const capture = spawnSync(
    'wsl.exe',
    ['-d', WSL_DISTRO, '--', 'bash', '-lc', `idevicescreenshot ${target}`],
    { stdio: 'inherit' },
  );
  if ((capture.status ?? 0) === 0 && existsSync(join(process.env.TEMP ?? '/tmp', 'financehub-ios.png'))) {
    console.log(`Saved ${join(process.env.TEMP ?? '/tmp', 'financehub-ios.png')}`);
  } else {
    console.log('The screenshot could not be taken (the phone may have locked again).');
  }
}

console.log('\nInstalled. Keep the phone awake if you are checking the screen.');
