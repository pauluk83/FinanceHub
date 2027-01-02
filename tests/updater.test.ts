import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const {
  buildBlockPlan,
  compareVersions,
  reconstructAsar,
  sha256,
  shouldOfferUpdate,
  validateManifest,
} = require('../electron/update-core.cjs');
const {
  buildHelperLauncher,
  buildInstallHelper,
  canWriteDirectory,
} = require('../electron/update-install.cjs');

const BLOCK = 64 * 1024;

function manifestFor(buffer: Buffer, version = '2026.11.15', buildId = 'abcdef123456') {
  const blocks: { offset: number; size: number; sha256: string }[] = [];
  for (let offset = 0; offset < buffer.length; offset += BLOCK) {
    const size = Math.min(BLOCK, buffer.length - offset);
    blocks.push({ offset, size, sha256: sha256(buffer.subarray(offset, offset + size)) });
  }
  return validateManifest({
    schema: 1,
    version,
    buildId,
    blockSize: BLOCK,
    asar: { size: buffer.length, sha256: sha256(buffer) },
    blocks,
    notes: ['Delta updater test note'],
    installer: { name: 'FinanceHub-Setup-2026.11.15.exe', size: 123, sha256: 'a'.repeat(64) },
  });
}

test('a newer version or a new build of the same version is offered', () => {
  const manifest = { version: '2026.11.15', buildId: 'abcdef123456', generatedAt: '2026-11-15T10:00:00.000Z' };
  assert.equal(shouldOfferUpdate({ version: '2026.11.14', buildId: '111111111111' }, manifest), true);
  assert.equal(shouldOfferUpdate({ version: '2026.11.15', buildId: '111111111111', builtAt: '2026-11-15T09:00:00.000Z' }, manifest), true);
  assert.equal(shouldOfferUpdate({ version: '2026.11.15', buildId: 'abcdef123456' }, manifest), false);
  assert.equal(shouldOfferUpdate({ version: '2026.11.16', buildId: '111111111111' }, manifest), false);
  assert.equal(compareVersions('2026.11.15', '2026.11.9'), 6);
  assert.ok(compareVersions('2027.1.1.1', '2027.1.1') > 0, 'a same-day build is newer than the first build');
  assert.ok(compareVersions('2027.1.1.2', '2027.1.1.1') > 0);
  assert.equal(compareVersions('2027.1.1', '2027.1.1.0'), 0, 'a missing fourth part is zero');
  assert.equal(shouldOfferUpdate(
    { version: '2027.1.1', buildId: '111111111111' },
    { version: '2027.1.1.1', buildId: 'abcdef123456', generatedAt: '2027-1-1T10:00:00.000Z' },
  ), true, 'a new fourth part is offered without comparing times');
});

test('a build published before the installed one is never installed', () => {
  // Same day, same version, two builds. The published one is older, so taking it
  // would undo the fixes the installed build carries.
  const published = { version: '2026.12.11', buildId: '6a6f42774226', generatedAt: '2026-12-11T08:00:00.000Z' };
  const installed = { version: '2026.12.11', buildId: 'ce32ab8c5edb', builtAt: '2026-12-11T19:12:00.000Z' };
  assert.equal(shouldOfferUpdate(installed, published), false);
  assert.equal(shouldOfferUpdate({ version: '2026.12.11', buildId: 'ce32ab8c5edb' }, published), false,
    'an unknown build time keeps the installed build');
  assert.equal(shouldOfferUpdate(installed, { ...published, generatedAt: '2026-12-11T20:00:00.000Z' }), true,
    'a later build of the same version is offered');
});

test('the manifest names its own archive, and only as a plain .asar filename', () => {
  const buffer = Buffer.alloc(BLOCK, 3);
  const named = manifestFor(buffer);
  assert.equal(named.asar.name, '', 'a manifest from before the build-id asset has no name');

  const archived = validateManifest({ ...named, asar: { ...named.asar, name: 'FinanceHub-app-abcdef123456.asar' } });
  assert.equal(archived.asar.name, 'FinanceHub-app-abcdef123456.asar');
  assert.throws(() => validateManifest({ ...named, asar: { ...named.asar, name: '../evil.asar' } }), /archive name/);
  assert.throws(() => validateManifest({ ...named, asar: { ...named.asar, name: 'FinanceHub-app.exe' } }), /archive name/);
});

test('the manifest rejects unsafe or inconsistent block layouts', () => {
  const buffer = Buffer.alloc(BLOCK * 2 + 50, 1);
  const valid = manifestFor(buffer);
  assert.equal(valid.blocks.length, 3);

  assert.equal(manifestFor(buffer, '2027.1.1.1').version, '2027.1.1.1');
  assert.throws(() => validateManifest({ ...valid, schema: 2 }), /schema/);
  assert.throws(() => validateManifest({ ...valid, asar: { ...valid.asar, size: valid.asar.size + 1 } }), /block count|contiguous/);
  assert.throws(() => validateManifest({
    ...valid,
    blocks: valid.blocks.map((block, index) => index === 0 ? { ...block, offset: 1 } : block),
  }), /contiguous/);
  assert.throws(() => validateManifest({
    ...valid,
    blocks: valid.blocks.map((block, index) => index === 1 ? { ...block, sha256: 'bad' } : block),
  }), /block hash/);
});

test('the patch plan reuses unchanged local blocks and groups changed ranges', async () => {
  const oldAsar = Buffer.alloc(BLOCK * 3, 0);
  for (let offset = 0; offset < oldAsar.length; offset += BLOCK) {
    oldAsar.fill(offset / BLOCK + 1, offset, offset + BLOCK);
  }
  const newAsar = Buffer.from(oldAsar);
  newAsar.fill(99, BLOCK, BLOCK * 2);

  const manifest = manifestFor(newAsar);
  const plan = buildBlockPlan(oldAsar, manifest);
  assert.equal(plan.totalBlocks, 3);
  assert.equal(plan.changedBlocks, 1);
  assert.equal(plan.reusedBytes, BLOCK * 2);
  assert.equal(plan.downloadBytes, BLOCK);
  assert.deepEqual(plan.ranges, [{ start: BLOCK, end: BLOCK * 2 }]);

  const progress: number[] = [];
  const rebuilt = await reconstructAsar({
    oldAsar,
    manifest,
    plan,
    readRemote: async (start: number, end: number) => newAsar.subarray(start, end + 1),
    onProgress: (value: { downloadedBytes: number }) => progress.push(value.downloadedBytes),
  });
  assert.equal(sha256(rebuilt), sha256(newAsar));
  assert.deepEqual(progress, [BLOCK]);
});

test('a missing installed archive produces a full download plan', () => {
  const newAsar = Buffer.alloc(BLOCK + 10, 7);
  const manifest = manifestFor(newAsar);
  const plan = buildBlockPlan(null, manifest);
  assert.equal(plan.changedBlocks, 2);
  assert.equal(plan.reusedBytes, 0);
  assert.equal(plan.downloadBytes, newAsar.length);
});

test('the update helper runs elevated only for a protected install folder', () => {
  const base = {
    appPid: 4321,
    staged: "C:\\Users\\O'Brien\\AppData\\FinanceHub-update.package",
    target: 'C:\\Program Files\\FinanceHub\\resources\\app.asar',
    log: "C:\\Users\\O'Brien\\install.log",
    exe: 'C:\\Program Files\\FinanceHub\\FinanceHub.exe',
    sha256: 'a'.repeat(64),
  };

  const normal = buildInstallHelper(base);
  assert.match(normal, /^\$AppPid = 4321\r\n/);
  assert.match(normal, /\$ExpectedHash = 'a{64}'/);
  assert.match(normal, /Get-FileHash -LiteralPath \$NewAsar -Algorithm SHA256/);
  assert.match(normal, /The staged update failed its checksum/);
  assert.match(normal, /Start-Process -FilePath \$Exe\r\n/);
  assert.doesNotMatch(normal, /explorer\.exe|-Verb RunAs/);
  assert.match(normal, /O''Brien/, 'single quotes in paths are doubled for PowerShell');
  assert.throws(() => buildInstallHelper({ ...base, sha256: 'bad' }), /SHA-256/);

  const elevated = buildInstallHelper({ ...base, elevated: true });
  assert.match(elevated, /Start-Process -FilePath 'explorer\.exe' -ArgumentList \('"' \+ \$Exe \+ '"'\)/);
  assert.doesNotMatch(elevated, /^  Start-Process -FilePath \$Exe$/m, 'the elevated helper never opens the app with admin rights');
});

test('the helper launcher asks Windows for one UAC prompt only when needed', () => {
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const normal = buildHelperLauncher({ powershell, encoded: 'AAAA' });
  assert.match(normal, /Win32_Process/);
  assert.match(normal, /CommandLine/);
  assert.doesNotMatch(normal, /-Verb RunAs/);

  const elevated = buildHelperLauncher({ powershell, encoded: 'AAAA', elevated: true });
  assert.match(elevated, /Start-Process -FilePath 'C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe'/);
  assert.match(elevated, /'-ExecutionPolicy','Bypass','-EncodedCommand','AAAA'/);
  assert.match(elevated, /-Verb RunAs/);
  assert.match(elevated, /-WindowStyle Hidden/);
});

test('the install folder check uses a real write probe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'financehub-update-'));
  try {
    assert.equal(canWriteDirectory(dir), true, 'a writable folder passes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(canWriteDirectory(dir), false, 'a missing folder does not pass');
});
