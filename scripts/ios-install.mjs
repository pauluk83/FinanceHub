#!/usr/bin/env node
/**
 * Put the current build on the connected iPhone with one command.
 *
 *   npm run ios:install                 bundle, build, attach, install, launch, screenshot
 *   npm run ios:install -- --skip-bundle
 *   npm run ios:install -- --no-launch --no-shot
 *
 * USB is handled here: if WSL cannot see the phone, this runs
 * scripts/ios-usb-attach.ps1 elevated, which finds the Apple device's bus id,
 * frees it from the Apple Mobile Device Service and attaches it with
 * `usbipd attach --auto-attach`. The first attach raises one UAC prompt; after
 * that Windows re-attaches the phone itself on replug and reboot, so later runs
 * do not prompt. Re-running after an unplug is safe.
 *
 * The phone still has to be awake for iOS to accept the install, so
 * Settings → Display & Brightness → Auto-Lock → Never while installing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BUNDLE_ID = 'uk.financehub.app';
/**
 * Every wait this script controls is capped here (~30s), so a dismissed prompt,
 * a sleeping phone or a dead attach fails quickly instead of hanging. Override
 * with FINANCEHUB_TIMEOUT=<seconds> when a slow machine needs longer.
 */
const TIMEOUT_SECONDS = Number(process.env.FINANCEHUB_TIMEOUT ?? 30);

const flags = new Set(process.argv.slice(2));
const skipBundle = flags.has('--skip-bundle');
const skipBuild = flags.has('--skip-build');
const launch = !flags.has('--no-launch');
const shot = !flags.has('--no-shot');

const root = process.cwd();

/** `D:\finance` → `/mnt/d/finance`, so WSL sees the same checkout. */
function wslPath(winPath) {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(winPath);
  if (!match) return winPath.replace(/\\/g, '/');
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

const appDir = wslPath(join(root, 'ios', 'FinanceHub'));
const tempDir = wslPath(tmpdir());

function step(message) {
  console.log(`\n▸ ${message}`);
}

function pause(seconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', shell: true, ...options });
  if (result.error) throw result.error;
  return result.status ?? 1;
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

function wsl(script) {
  return spawnSync('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script], { encoding: 'utf8' });
}

function usbipdList() {
  return spawnSync('usbipd', ['list'], { encoding: 'utf8' }).stdout ?? '';
}

function appleDevice() {
  return usbipdList().split(/\r?\n/).find((line) => line.includes('05ac:12a8')) ?? '';
}

/** WSL keeps a distribution alive for a while after a command; keep it up
 *  through the attach, because usbipd refuses to attach to a stopped one. */
function startWslKeepAlive() {
  spawnSync('wsl.exe', ['-d', DISTRO, '--', 'true'], { encoding: 'utf8' });
  const keepAlive = spawn('wsl.exe', ['-d', DISTRO, '--', 'sleep', '3600'], {
    detached: true,
    stdio: 'ignore',
  });
  keepAlive.unref();
}

function attachedInWsl() {
  // usbmuxd keeps a detached phone in its list until it reconnects, so trust
  // the Windows side first and then require a real UDID from WSL.
  if (!/attached/i.test(appleDevice())) return false;
  const out = wsl('idevice_id -l 2>&1').stdout ?? '';
  return /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}/.test(out);
}

/** Runs the elevated helper and returns its transcript. */
function attachElevated() {
  const script = join(root, 'scripts', 'ios-usb-attach.ps1');
  const logFile = join(tmpdir(), 'financehub-usb-attach.log');
  try {
    if (existsSync(logFile)) unlinkSync(logFile);
  } catch {
    /* a stale log only costs a little output */
  }

  const argumentList = `'-NoProfile','-ExecutionPolicy','Bypass','-File','${script}'`
    + `,'-LogFile','${logFile}','-Distro','${DISTRO}'`;
  // WaitForExit with a cap, not -Wait: a prompt nobody answers must not block.
  const command = `$p = Start-Process -FilePath powershell.exe -Verb RunAs -PassThru`
    + ` -ArgumentList ${argumentList};`
    + ` if (-not $p.WaitForExit(${TIMEOUT_SECONDS * 1000})) { Write-Output 'RESULT: TIMEOUT'; exit 3 };`
    + ' exit $p.ExitCode';

  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
    { encoding: 'utf8', timeout: (TIMEOUT_SECONDS + 15) * 1000 },
  );
  const transcript = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  return {
    status: result.status ?? 1,
    transcript: transcript || `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

function connectPhone() {
  step('connecting the phone over USB');
  startWslKeepAlive();

  if (attachedInWsl()) {
    console.log('The phone is already attached to WSL.');
    return true;
  }

  const device = appleDevice();
  if (device) {
    const busid = device.trim().split(/\s+/)[0];
    console.log(`iPhone found on bus ${busid}; attaching it (approve the Windows prompt).`);
  } else {
    console.log('No Apple USB device is listed yet; rescanning (approve the Windows prompt).');
  }

  const { status, transcript } = attachElevated();
  for (const line of transcript.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^(==|RESULT)|usbipd: error|^WSL .*(attach|success)/i.test(trimmed)) {
      console.log(`  ${trimmed}`);
    }
  }
  if (status !== 0) {
    console.error(`
The elevated attach did not finish. If you dismissed the prompt, run it again and
choose Yes; otherwise check the cable and that the phone is unlocked.`);
    return false;
  }

  for (let waited = 0; waited < TIMEOUT_SECONDS; waited += 2) {
    if (attachedInWsl()) {
      console.log('The phone is attached.');
      return true;
    }
    pause(2);
  }

  console.error(`
Windows attached the phone but WSL still cannot see it. Run:

  wsl --shutdown
  npm run ios:install -- --skip-bundle --skip-build`);
  return false;
}

if (!skipBundle) {
  step('bundling the hosted web build into the app');
  if (run('npm', ['run', 'bundle:ios']) !== 0) process.exit(1);
}

if (!skipBuild) {
  step('building the iPhone app');
  const build = spawnSync(
    'wsl.exe',
    ['-d', DISTRO, '--', 'bash', '-lc', `cd ${appDir} && xtool dev build`],
    { stdio: 'inherit' },
  );
  if ((build.status ?? 1) !== 0) process.exit(build.status ?? 1);
}

if (!connectPhone()) process.exit(1);

step('checking the phone is awake');
const check = wsl(`timeout ${Math.min(15, TIMEOUT_SECONDS)} idevicepair validate 2>&1`);
const pairing = `${check.stdout ?? ''}${check.stderr ?? ''}`.trim();
if (!/SUCCESS/i.test(pairing)) {
  console.error(`
The iPhone did not answer: ${pairing || 'no reply from lockdownd'}

iOS cannot install while the screen is locked. Unlock the phone, set
Settings → Display & Brightness → Auto-Lock to Never, then run this again.`);
  process.exit(1);
}

step(`installing ${BUNDLE_ID}`);
const install = spawnSync(
  'wsl.exe',
  ['-d', DISTRO, '--', 'bash', '-lc', `cd ${appDir} && ideviceinstaller -i xtool/FinanceHub.app`],
  { stdio: 'inherit', timeout: Math.max(120, TIMEOUT_SECONDS * 4) * 1000 },
);
if ((install.status ?? 1) !== 0) {
  console.error('The install failed — check that the phone is unlocked and still attached.');
  process.exit(install.status ?? 1);
}

if (launch) {
  step('launching');
  const launched = spawnSync(
    'wsl.exe',
    ['-d', DISTRO, '--', 'bash', '-lc', `idevicedebug run ${BUNDLE_ID}`],
    { stdio: 'inherit' },
  );
  if ((launched.status ?? 1) !== 0) {
    console.log('Could not launch automatically — open FinanceHub from the Home Screen.');
  }
}

if (shot) {
  step('screenshot');
  const localShot = join(tmpdir(), 'financehub-ios.png');
  const capture = spawnSync(
    'wsl.exe',
    ['-d', DISTRO, '--', 'bash', '-lc', `idevicescreenshot ${tempDir}/financehub-ios.png`],
    { stdio: 'inherit' },
  );
  if ((capture.status ?? 1) === 0 && existsSync(localShot)) {
    console.log(`Saved ${localShot}`);
  } else {
    console.log('The screenshot could not be taken (the phone may have locked again).');
  }
}

console.log('\nInstalled. Keep the phone awake if you are checking the screen.');
