#!/usr/bin/env node
/**
 * Package the iPhone build and, for local development only, install to a
 * connected phone.
 *
 * The release path is package-only; the owner installs the unsigned IPA with
 * Sideloadly on Windows.
 *
 *   npm run ios:package -- --skip-bundle --skip-build
 *                                       package release/ios/FinanceHub-<version>.ipa only
 *   node scripts/ios-install.mjs         local dev helper: bundle, build, attach, install
 *   node scripts/ios-install.mjs -- --future  package the bridge test interface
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
 * Speed: every wait polls once a second instead of sleeping in fixed blocks, and
 * each install attempt is killed as soon as it stops producing output
 * (FINANCEHUB_STALL, default 20s) rather than sitting on a long timeout.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pruneBuilds } from './prune-builds.mjs';

const BUNDLE_ID = 'uk.financehub.app';
const TIMEOUT_SECONDS = Number(process.env.FINANCEHUB_TIMEOUT ?? 30);
/** Silence that means a transfer has stalled rather than being slow. */
const STALL_SECONDS = Number(process.env.FINANCEHUB_STALL ?? 20);
/** Hard ceiling per install attempt. */
const INSTALL_CAP_SECONDS = Number(process.env.FINANCEHUB_INSTALL_TIMEOUT ?? 90);

const flags = new Set(process.argv.slice(2));
const skipBundle = flags.has('--skip-bundle');
const skipBuild = flags.has('--skip-build');
const packageOnly = flags.has('--package-only');
// --future builds the bridge test interface into the app and packages it under
// a separate IPA name, so the release IPA is never replaced by a test build.
const future = flags.has('--future');
const launch = !flags.has('--no-launch');
const shot = !flags.has('--no-shot');

const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const appPath = join(root, 'ios', 'FinanceHub', 'xtool', 'FinanceHub.app');
const ipaNameFor = (bridge) => `FinanceHub${bridge ? '-Future' : ''}-${pkg.version}.ipa`;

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

function wsl(script, timeoutSeconds = 15) {
  const result = spawnSync('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script], {
    encoding: 'utf8',
    timeout: (timeoutSeconds + 10) * 1000,
  });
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
  return /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}/.test(wsl('idevice_id -l 2>&1', 8));
}

/** Polls `check` once a second until it passes or the budget runs out. */
function waitFor(check, seconds) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    if (check()) return true;
    if (Date.now() >= deadline) return false;
    pause(1);
  }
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
  if (!/RESULT: ATTACHED/i.test(transcript)) {
    console.error(`
The iPhone is not connected: usbipd found no Apple USB device to attach. Plug the
phone in with a data-capable cable, unlock it, and run this again.`);
    return false;
  }

  if (waitFor(attachedInWsl, TIMEOUT_SECONDS)) {
    console.log('The phone is attached.');
    return true;
  }

  console.error(`
Windows attached the phone but WSL still cannot see it. Run:

  wsl --shutdown
  npm run ios:package -- --skip-bundle --skip-build`);
  return false;
}

/**
 * Trust is not the lock screen. iOS returns `InvalidHostID` (`error -8`) until
 * the phone accepts the "Trust This Computer?" dialog, and that dialog only
 * appears when pairing is attempted, so ask for it and wait for the tap.
 */
function pairPhone() {
  step('pairing with the phone');
  const validate = () => wsl('idevicepair validate 2>&1', 10);
  const trusted = () => /SUCCESS/i.test(validate());
  const visible = () => /[0-9A-Fa-f]{8}-/.test(wsl('idevice_id -l 2>&1', 8));

  if (trusted()) {
    console.log('This computer is already trusted.');
    return true;
  }

  if (!visible()) {
    console.error(`
WSL cannot see the phone, so there is nothing to pair with. Check the cable and the
usbipd attachment (the local dev helper does this for you) and try again.`);
    return false;
  }

  // A stale USB session reports InvalidHostID even with a valid pairing record.
  // Detaching and re-attaching the device clears it (verified on this setup),
  // so heal that here instead of asking for a WSL usbmuxd restart.
  console.log('The host session is stale; re-attaching the phone to reset it.');
  const reset = attachElevated();
  if (reset.status === 0 && waitFor(trusted, 8)) {
    console.log('Trusted again after the USB reset.');
    return true;
  }

  const pair = wsl('idevicepair pair 2>&1', 20);
  if (/trust dialog/i.test(pair)) {
    console.log('The iPhone is asking whether to trust this computer — tap Trust and enter the passcode.');
  } else if (/SUCCESS/i.test(pair)) {
    console.log('Paired.');
  } else {
    console.log('Asking the iPhone to trust this computer…');
  }

  // Poll once a second so the moment the tap lands we carry on.
  const deadline = Date.now() + TIMEOUT_SECONDS * 1000;
  let askedAgain = 0;
  let reply = pair;
  const trustedNow = () => {
    reply = validate();
    return /SUCCESS/i.test(reply);
  };
  for (;;) {
    if (waitFor(trustedNow, 1)) {
      console.log('Trusted — continuing.');
      return true;
    }
    if (Date.now() >= deadline) break;
    // Re-ask every few seconds while the dialog is up, without spamming it.
    if (Date.now() - askedAgain > 5000) {
      askedAgain = Date.now();
      reply = wsl('idevicepair pair 2>&1', 10);
    }
    process.stdout.write('.');
  }
  process.stdout.write('\n');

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
  return wsl('ideviceinstaller -l 2>&1', 12).includes(BUNDLE_ID);
}

/** The first web/index.html inside the built app, if xtool has packed one. */
function findBundledWebIndex(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'web' && existsSync(join(child, 'index.html'))) return join(child, 'index.html');
      const found = findBundledWebIndex(child);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Package the built app as release/ios/FinanceHub-<version>.ipa, verifying first
 * that it carries the version and web asset from the release. A stale app must
 * fail here rather than be published as the current build.
 */
function makeIpa() {
  const IPA_NAME = ipaNameFor(future);
  const ipaPath = join(root, 'release', 'ios', IPA_NAME);
  const stampPath = `${ipaPath}.json`;
  // Never let a previous package for this version stand in for the current build.
  for (const file of [ipaPath, stampPath]) {
    try { if (existsSync(file)) unlinkSync(file); } catch { /* the copy below will fail if it cannot be replaced */ }
  }

  const plistPath = join(appPath, 'Info.plist');
  if (!existsSync(appPath) || !existsSync(plistPath)) {
    console.error(`The built app is missing at ${appPath}; run xtool dev build in WSL first.`);
    return false;
  }
  const appVersion = readFileSync(plistPath, 'utf8')
    .match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/)?.[1] ?? '';
  if (appVersion !== pkg.version) {
    console.error(`The built app is ${appVersion || 'unversioned'}, not ${pkg.version}; rebuild it with xtool dev build.`);
    return false;
  }
  const webIndex = findBundledWebIndex(appPath);
  if (!webIndex) {
    console.error('The built app has no web/index.html; rebuild it with xtool dev build.');
    return false;
  }
  const hostedIndex = join(root, 'dist-web', 'index.html');
  if (!existsSync(hostedIndex)) {
    console.error('dist-web/index.html is missing; run npm run bundle:ios first.');
    return false;
  }
  const hostedHtml = readFileSync(hostedIndex, 'utf8');
  const hostedAsset = (hostedHtml.match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [''])[0];
  if (!hostedAsset || !readFileSync(webIndex, 'utf8').includes(hostedAsset)) {
    console.error(`The built app does not contain ${hostedAsset || 'the hosted web asset'}; run bundle:ios and rebuild it.`);
    return false;
  }

  const releaseDir = wslPath(join(root, 'release', 'ios'));
  const script = [
    `cd ${appDir}/xtool`,
    'rm -rf /tmp/financehub-ipa /tmp/FinanceHub.ipa',
    'mkdir -p /tmp/financehub-ipa/Payload',
    'cp -a FinanceHub.app /tmp/financehub-ipa/Payload/',
    'cd /tmp/financehub-ipa',
    'zip -qry /tmp/FinanceHub.ipa Payload',
    `mkdir -p ${releaseDir}`,
    `cp /tmp/FinanceHub.ipa ${releaseDir}/${IPA_NAME}`,
  ].join(' && ');
  const result = spawnSync('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script], { encoding: 'utf8' });
  if ((result.status ?? 1) !== 0) {
    console.error(`Could not package the IPA: ${(result.stderr ?? '').trim() || 'zip failed'}`);
    return false;
  }

  const bytes = readFileSync(ipaPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const stamp = {
    version: pkg.version,
    webAsset: hostedAsset,
    sha256,
    bytes: bytes.length,
    packagedAt: new Date().toISOString(),
  };
  writeFileSync(stampPath, `${JSON.stringify(stamp, null, 2)}\n`);
  try {
    pruneBuilds();
  } catch (error) {
    console.warn(`Could not remove old builds: ${error.message}`);
  }
  console.log(`\nIPA: ${ipaPath}`);
  console.log(`SHA-256: ${sha256}`);
  console.log(`Provenance: ${stampPath}`);
  return true;
}

/**
 * Runs a WSL command while watching its output, and kills it the moment it goes
 * quiet for longer than STALL_SECONDS — a stalled AFC write would otherwise
 * block for minutes. Dots show it is still alive.
 */
function runWatched(script) {
  return new Promise((resolve) => {
    const child = spawn('wsl.exe', ['-d', DISTRO, '--', 'bash', '-lc', script]);
    const started = Date.now();
    let output = '';
    let lastOutput = started;
    let settled = false;

    const finish = (reason) => {
      if (settled) return;
      settled = true;
      clearInterval(ticker);
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      process.stdout.write('\n');
      resolve({ output: output.trim(), reason, seconds: (Date.now() - started) / 1000 });
    };

    const ticker = setInterval(() => {
      const now = Date.now();
      if (now - lastOutput > STALL_SECONDS * 1000) finish('stalled');
      else if (now - started > INSTALL_CAP_SECONDS * 1000) finish('timed out');
      else process.stdout.write('.');
    }, 1000);

    const collect = (chunk) => {
      output += chunk;
      lastOutput = Date.now();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('close', () => finish('finished'));
    child.on('error', (error) => {
      output += String(error);
      finish('failed');
    });
  });
}

/** Tries the .ipa first, then xtool's CoreDevice installer, then the raw .app. */
async function installApp() {
  const cap = `timeout ${INSTALL_CAP_SECONDS}s`;
  const attempts = [];
  if (makeIpa()) {
    attempts.push(['ipa', `${cap} ideviceinstaller -i /tmp/FinanceHub.ipa 2>&1`]);
  } else {
    console.log('Could not package the .ipa (zip missing?); trying the other paths.');
  }
  attempts.push(['xtool', `cd ${appDir} && ${cap} xtool dev run --usb 2>&1`]);
  attempts.push(['app', `cd ${appDir} && ${cap} ideviceinstaller -i xtool/FinanceHub.app 2>&1`]);

  for (const [name, script] of attempts) {
    step(`installing (${name})`);
    const result = await runWatched(script);
    const tail = result.output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-6);
    for (const line of tail) console.log(`  ${line}`);
    if (result.reason !== 'finished') {
      console.log(`  ${name} ${result.reason} after ${result.seconds.toFixed(0)}s; moving on.`);
      // A killed wsl.exe can leave the WSL-side installer holding the device.
      wsl("pkill -f 'ideviceinstaller' ; pkill -f 'xtool dev run' ; true", 8);
      pause(1);
    }
    if (isInstalled()) {
      console.log(`Installed with ${name}.`);
      return name;
    }
    console.log(`  ${name} did not install the app.`);
  }
  return null;
}

async function main() {
  if (!skipBundle) {
    step(future ? 'building the bridge test bundle into the app' : 'bundling the hosted web build into the app');
    const bundled = future
      ? run('npx', ['vite', 'build', '--config', 'app/vite.config.ts', '--mode', 'future']) === 0
        && run('node', ['scripts/ios-bundle.mjs', '--skip-build']) === 0
      : run('npm', ['run', 'bundle:ios']) === 0;
    if (!bundled) process.exit(1);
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

  if (packageOnly) {
    step('packaging the iPhone app');
    if (!makeIpa()) process.exit(1);
    console.log('\nPackaged without installing (--package-only).');
    return;
  }

  if (!connectPhone()) process.exit(1);
  if (!pairPhone()) process.exit(1);

  const method = await installApp();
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
}

await main();
