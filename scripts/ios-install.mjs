#!/usr/bin/env node
/**
 * Put the current build on the connected iPhone with one command.
 *
 *   npm run ios:install                 bundle, build, attach, pair, install, launch, screenshot
 *   npm run ios:install -- --skip-bundle
 *   npm run ios:install -- --no-launch --no-shot
 *
 * USB is handled here: if WSL cannot see the phone, this runs
 * scripts/ios-usb-attach.ps1 elevated, which finds the Apple device's bus id,
 * frees it from the Apple Mobile Device Service and attaches it to WSL. The
 * attach raises one UAC prompt; no usbipd commands are needed by hand.
 *
 * Pairing is separate from the screen lock. iOS answers `InvalidHostID`
 * (`error -8`) when this computer is not trusted, and asks the phone to show a
 * "Trust This Computer?" dialog — so this script re-pairs and waits for that tap
 * instead of blaming the lock screen.
 *
 * Waits the script controls are capped at 30 seconds (FINANCEHUB_TIMEOUT
 * overrides); the install transfers themselves are allowed longer.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BUNDLE_ID = 'uk.financehub.app';
const TIMEOUT_SECONDS = Number(process.env.FINANCEHUB_TIMEOUT ?? 30);
const INSTALL_TIMEOUT = 150;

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
  const result = spawnSync('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script], { encoding: 'utf8' });
  return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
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
  return /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}/.test(wsl('timeout 10 idevice_id -l 2>&1'));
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
    if (/^(==|RESULT)|usbipd: error/i.test(trimmed)) console.log(`  ${trimmed}`);
  }
  if (status !== 0) {
    console.error(`
The elevated attach did not finish. If you dismissed the prompt, run it again and
choose Yes; otherwise check the cable.`);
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

/**
 * Trust is not the lock screen. iOS returns `InvalidHostID` (`error -8`) until
 * the phone accepts the "Trust This Computer?" dialog, and that dialog only
 * appears when pairing is attempted, so ask for it and wait for the tap.
 */
function pairPhone() {
  step('pairing with the phone');
  const validate = () => wsl(`timeout ${Math.min(15, TIMEOUT_SECONDS)} idevicepair validate 2>&1`);

  let reply = validate();
  if (/SUCCESS/i.test(reply)) {
    console.log('This computer is already trusted.');
    return true;
  }

  // A stale USB session reports InvalidHostID even with a valid pairing record.
  // Detaching and re-attaching the device clears it (verified on this setup),
  // so heal that here instead of asking for a WSL usbmuxd restart.
  console.log('The host session is stale; re-attaching the phone to reset it.');
  const reset = attachElevated();
  if (reset.status === 0) {
    pause(3);
    reply = validate();
    if (/SUCCESS/i.test(reply)) {
      console.log('Trusted again after the USB reset.');
      return true;
    }
  }

  const pair = wsl(`timeout ${Math.min(20, TIMEOUT_SECONDS)} idevicepair pair 2>&1`);
  if (/trust dialog/i.test(pair)) {
    console.log('The iPhone is asking whether to trust this computer — tap Trust and enter the passcode.');
  } else if (/SUCCESS/i.test(pair)) {
    console.log('Paired.');
  } else {
    console.log('Asking the iPhone to trust this computer…');
  }

  for (let waited = 0; waited < TIMEOUT_SECONDS; waited += 3) {
    pause(3);
    reply = validate();
    if (/SUCCESS/i.test(reply)) {
      console.log('Trusted — continuing.');
      return true;
    }
    // Keep asking while the dialog is up; the tap can take a moment.
    if (/trust dialog/i.test(reply)) wsl(`timeout 10 idevicepair pair 2>&1`);
  }

  console.error(`
The iPhone did not accept this computer's pairing. Its last reply was:

  ${reply || '(no reply)'}

That is a trust problem, not the screen lock: iOS shows the same error when the
device is locked, so confirm the Home Screen (not the Lock Screen) is showing,
then tap Trust when the dialog appears.
- If no dialog appears, lock and unlock the phone and run this again.
- Settings → General → Transfer or Reset iPhone → Reset → Reset Location & Privacy
  forces a fresh Trust prompt on the next connection.`);
  return false;
}

function isInstalled() {
  return wsl(`timeout 15 ideviceinstaller -l 2>&1`).includes(BUNDLE_ID);
}

function makeIpa() {
  const script = [
    `cd ${appDir}/xtool`,
    'rm -rf /tmp/financehub-ipa /tmp/FinanceHub.ipa',
    'mkdir -p /tmp/financehub-ipa/Payload',
    'cp -a FinanceHub.app /tmp/financehub-ipa/Payload/',
    'cd /tmp/financehub-ipa',
    'zip -qry /tmp/FinanceHub.ipa Payload',
  ].join(' && ');
  const result = spawnSync('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script], { encoding: 'utf8' });
  return (result.status ?? 1) === 0;
}

/** Tries the .ipa first, then xtool's CoreDevice installer, then the raw .app. */
function installApp() {
  const hasIpa = makeIpa();
  const attempts = [];
  if (hasIpa) {
    attempts.push(['ipa', `timeout ${INSTALL_TIMEOUT} ideviceinstaller -i /tmp/FinanceHub.ipa 2>&1 | tail -6`]);
  } else {
    console.log('Could not package the .ipa (zip missing?); trying the other paths.');
  }
  attempts.push(['xtool', `cd ${appDir} && timeout ${INSTALL_TIMEOUT} xtool dev run --usb 2>&1 | tail -8`]);
  attempts.push(['app', `cd ${appDir} && timeout ${INSTALL_TIMEOUT} ideviceinstaller -i xtool/FinanceHub.app 2>&1 | tail -6`]);

  for (const [name, script] of attempts) {
    step(`installing (${name})`);
    const result = spawnSync('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script], { encoding: 'utf8' });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    if (output) console.log(output.split(/\r?\n/).map((line) => `  ${line}`).join('\n'));
    if (isInstalled()) {
      console.log(`Installed with ${name}.`);
      return name;
    }
    console.log(`  ${name} did not install the app.`);
  }
  return null;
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
if (!pairPhone()) process.exit(1);

const method = installApp();
if (!method) {
  console.error(`
None of the install paths completed. The phone stayed trusted for pairing, so the
transfer itself is failing — check free storage on the iPhone and try again.`);
  process.exit(1);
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

console.log(`\nInstalled with ${method}.`);
