import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareReleaseAssets, publishInstaller, repoSlug, releaseNotes } from '../scripts/github-release.mjs';
import {
  GITHUB_REPO,
  GITHUB_REPO_URL,
  installerChecksumsUrl,
  installerDownloadUrl,
  installerFileName,
} from '../app/src/installer.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
  repository?: { url?: string };
};

test('the app links to this repository’s GitHub Releases', () => {
  assert.equal(GITHUB_REPO, 'pauluk83/FinanceHub');
  assert.equal(GITHUB_REPO_URL, 'https://github.com/pauluk83/FinanceHub');
  assert.equal(installerFileName('2026.11.9'), 'FinanceHub-Setup-2026.11.9.exe');
  assert.equal(installerDownloadUrl('2026.11.9'), 'https://github.com/pauluk83/FinanceHub/releases/download/v2026.11.9/FinanceHub-Setup-2026.11.9.exe');
  assert.equal(installerChecksumsUrl('2026.11.9'), 'https://github.com/pauluk83/FinanceHub/releases/download/v2026.11.9/SHA256SUMS.txt');
});

test('the repository slug comes from package.json', () => {
  assert.equal(repoSlug(pkg.repository), 'pauluk83/FinanceHub');
  assert.equal(repoSlug('git+https://github.com/owner/repo.git'), 'owner/repo');
  assert.equal(repoSlug('pauluk83/FinanceHub'), 'pauluk83/FinanceHub');
  assert.equal(repoSlug('owner/repo.git'), 'owner/repo');
  assert.equal(repoSlug(''), null);
});

test('the published checksum and delta manifest describe the uploaded files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'financehub-release-'));
  try {
    const asarBytes = Buffer.alloc(700 * 1024, 7);
    const installerBytes = Buffer.from('installer bytes for the release test');
    const installerPath = join(dir, 'FinanceHub-Setup-2026.11.28.exe');
    const asarPath = join(dir, 'FinanceHub-app.asar');
    const manifestPath = join(dir, 'update-manifest.json');
    const checksumsPath = join(dir, 'SHA256SUMS.txt');
    writeFileSync(installerPath, installerBytes);
    writeFileSync(asarPath, asarBytes);
    // A manifest left behind by an earlier build: its hashes are all wrong.
    writeFileSync(manifestPath, JSON.stringify({
      schema: 1,
      version: '2026.11.28',
      buildId: 'stale',
      asar: { name: 'FinanceHub-app.asar', size: 1, sha256: 'stale' },
      installer: { name: 'old.exe', size: 1, sha256: 'stale' },
      blocks: [{ offset: 0, size: 1, sha256: 'stale' }],
    }));

    const manifest = prepareReleaseAssets({ installerPath, asarPath, manifestPath, checksumsPath, version: '2026.11.28' });
    const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

    assert.equal(
      readFileSync(checksumsPath, 'utf8'),
      `${sha256(installerBytes)}  FinanceHub-Setup-2026.11.28.exe\n`,
      'the checksum file is derived from the installer being uploaded',
    );
    assert.deepEqual(manifest.asar, {
      // The manifest names a build-id copy, so a same-version rebuild can never
      // describe another build's bytes.
      name: `FinanceHub-app-${manifest.buildId}.asar`,
      size: asarBytes.length,
      sha256: sha256(asarBytes),
    });
    assert.deepEqual(manifest.installer, { name: 'FinanceHub-Setup-2026.11.28.exe', size: installerBytes.length, sha256: sha256(installerBytes) });
    assert.equal(manifest.blocks.length, 3, 'the block list covers the uploaded archive');
    assert.equal(manifest.blocks[0].sha256, sha256(asarBytes.subarray(0, 256 * 1024)));
    assert.notEqual(manifest.buildId, 'stale', 'the manifest carries this build, not the previous one');
    assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')).asar, manifest.asar, 'the manifest on disk matches the upload');
    // The archive the manifest names is written beside the stable copy, so a
    // same-version rebuild publishes bytes no other build can replace.
    assert.deepEqual(
      readFileSync(join(dir, manifest.asar.name)),
      asarBytes,
      'the build-id archive is published with this manifest',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release notes are taken from the changelog section for the version', () => {
  const notes = releaseNotes(pkg.version);
  assert.match(notes, new RegExp(`^# FinanceHub ${pkg.version.replaceAll('.', '\\.')}`));
  assert.match(notes, /## Windows installer/);
  assert.ok(notes.includes(installerFileName(pkg.version)));
  assert.match(notes, /SHA256SUMS\.txt/);
  assert.doesNotMatch(notes, /stable download name/);
});

test('an existing release gets the current notes and name', async () => {
  const originalFetch = globalThis.fetch;
  const notes = '# FinanceHub 2026.12.5\n\n- the current note';
  const requests: { method: string; path: string; body?: unknown }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    const method = (init?.method ?? 'GET').toUpperCase();
    requests.push({
      method,
      path: `${url.pathname}${url.search}`,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (method === 'GET' && url.pathname.endsWith('/releases/tags/v2026.12.5')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 7,
          name: 'FinanceHub 2026.12.5',
          body: 'the first build’s notes',
          upload_url: 'https://uploads.github.com/repos/owner/repo/releases/7/assets{?name,label}',
        }),
      };
    }
    if (method === 'PATCH' && url.pathname.endsWith('/releases/7')) {
      return { ok: true, status: 200, json: async () => ({ id: 7, name: 'FinanceHub 2026.12.5', body: notes }) };
    }
    if (method === 'GET' && url.pathname.endsWith('/releases/7/assets')) {
      return { ok: true, status: 200, json: async () => [] };
    }
    throw new Error(`unexpected ${method} ${url.pathname}`);
  }) as unknown as typeof fetch;
  try {
    const result = await publishInstaller({ version: '2026.12.5', files: [], token: 'test-token', repo: 'owner/repo', notes });
    assert.equal(result.releaseId, 7);
    const patch = requests.find((request) => request.method === 'PATCH');
    assert.ok(patch, 'the existing release is updated, not just its assets');
    assert.deepEqual(patch.body, { name: 'FinanceHub 2026.12.5', body: notes });
    assert.ok(requests.some((request) => request.path.endsWith('/assets?per_page=100')), 'the assets are still fetched after the update');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('release notes keep one copy of a repeated changelog bullet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'financehub-notes-'));
  try {
    const changelog = join(dir, 'CHANGELOG.md');
    writeFileSync(changelog, [
      '# FinanceHub application changelog',
      '',
      '## [2026.12.5] — 5 December 2026',
      '',
      '### Changed',
      '',
      '- a repeated line',
      '- a repeated line',
      '- a unique line',
      '',
    ].join('\n'));
    const notes = releaseNotes('2026.12.5', changelog);
    assert.equal(notes.match(/- a repeated line/g)?.length, 1);
    assert.match(notes, /- a unique line/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
