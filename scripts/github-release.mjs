/**
 * Publish the Windows installer as a GitHub Release.
 *
 * The `Release` GitHub Actions workflow runs this after building the installer
 * on a `v<version>` tag, with GITHUB_TOKEN available. It can also be run
 * locally with GITHUB_TOKEN set. It never prints the token.
 *
 *   node scripts/github-release.mjs           upload the current version
 *   node scripts/github-release.mjs --notes   print the release notes only
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, buildId, parseChangelog } from './app-changelog.mjs';
import { artifactManifest, updateNotes } from './update-artifacts.mjs';

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Derive the checksum file and the update manifest from the exact bytes that are
 * about to be uploaded. Building them earlier leaves room for a stale copy in
 * release/ to be published next to a different installer, and the download page
 * and updater would then verify against the wrong hash.
 */
export function prepareReleaseAssets({ installerPath, asarPath, manifestPath, checksumsPath, version = pkg.version }) {
  const installerBytes = readFileSync(installerPath);
  const asarBytes = readFileSync(asarPath);
  if (!existsSync(manifestPath)) throw new Error(`${manifestPath} is missing — run npm run dist:win first.`);
  const previous = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const id = buildId(ROOT);
  const manifest = artifactManifest({
    ...previous,
    schema: previous.schema ?? 1,
    version,
    buildId: id,
    generatedAt: new Date().toISOString(),
    notes: updateNotes(ROOT),
  }, {
    asarBytes,
    installerBytes,
    installerName: basename(installerPath),
    // Published beside the stable copy so this manifest always names its own bytes.
    asarName: `FinanceHub-app-${id}.asar`,
  });
  writeFileSync(checksumsPath, `${sha256(installerBytes)}  ${basename(installerPath)}\n`);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  // The build-id copy the manifest names, written beside the stable archive so the
  // uploader can publish both without recomputing anything.
  copyFileSync(asarPath, join(dirname(asarPath), manifest.asar.name));
  return manifest;
}

/** `owner/repo` from package.json, GITHUB_REPOSITORY, or an explicit override. */
export function repoSlug(repository = pkg.repository) {
  const raw = process.env.GITHUB_REPOSITORY
    || (typeof repository === 'string' ? repository : repository?.url)
    || '';
  const text = String(raw).trim();
  // Actions sets GITHUB_REPOSITORY to `owner/repo`; package.json uses a URL.
  const slug = text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (slug) return `${slug[1]}/${slug[2]}`;
  const url = text.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  return url ? `${url[1]}/${url[2]}` : null;
}

export function releaseNotes(version, changelogPath = join(ROOT, 'CHANGELOG.md')) {
  const releases = parseChangelog(readFileSync(changelogPath, 'utf8'));
  const release = releases.find((entry) => entry.version === version);
  if (!release) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const seen = new Set();
  const sections = release.sections
    .map((section) => {
      const items = section.items.filter((item) => {
        if (seen.has(item)) return false;
        seen.add(item);
        return true;
      });
      return `### ${section.title}\n\n${items.map((item) => `- ${item}`).join('\n')}`;
    })
    .join('\n\n');
  return [
    `# FinanceHub ${version}`,
    '',
    sections,
    '',
    '## Windows installer',
    '',
    `- \`FinanceHub-Setup-${version}.exe\` — the installer for this release`,
    '- `SHA256SUMS.txt` — SHA-256 checksum for the installer',
    '',
    '## In-app delta updates',
    '',
    '- `update-manifest.json` — version, build id, release notes and block hashes',
    '- `FinanceHub-app.asar` — the packaged app, fetched by changed byte ranges',
    '- Updates are unsigned; SHA-256 verification detects corruption but is not a substitute for code signing.',
    '',
    'The installer is unsigned, so Windows may show an unknown-publisher warning.',
  ].join('\n');
}

class GitHubError extends Error {
  status;
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function call(path, { token, method = 'GET', body, base = 'https://api.github.com', raw = false } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body && !raw ? { 'Content-Type': 'application/json' } : {}),
      ...(raw ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
    ...(body ? { body } : {}),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new GitHubError(`${method} ${path} → ${response.status} ${detail.slice(0, 200)}`, response.status);
  }
  return response.status === 204 ? null : response.json();
}

/** Create the release if needed, then upload/replace its installer assets. */
export async function publishInstaller({ version, files, token, repo = repoSlug(), notes = releaseNotes(version) }) {
  if (!repo) throw new Error('Set package.json repository or GITHUB_REPOSITORY to owner/repo.');
  if (!token) throw new Error('GITHUB_TOKEN is required to publish a GitHub release.');
  const tag = `v${version}`;
  let release;
  try {
    release = await call(`/repos/${repo}/releases/tags/${tag}`, { token });
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 404) throw error;
    release = await call(`/repos/${repo}/releases`, {
      token,
      method: 'POST',
      body: JSON.stringify({
        tag_name: tag,
        name: `FinanceHub ${version}`,
        body: notes,
        draft: false,
        prerelease: false,
      }),
    });
  }

  // A same-day rebuild reuses the tag and replaces its assets. Refresh the
  // release page too, or it keeps describing the first build's changes.
  if (release.body !== notes || release.name !== `FinanceHub ${version}`) {
    release = await call(`/repos/${repo}/releases/${release.id}`, {
      token,
      method: 'PATCH',
      body: JSON.stringify({ name: `FinanceHub ${version}`, body: notes }),
    });
  }

  const assets = await call(`/repos/${repo}/releases/${release.id}/assets?per_page=100`, { token });
  // Retired: earlier releases also carried a stable-name copy. Remove it so each
  // release has only its dated installer (and the checksum file).
  const stable = assets.find((asset) => asset.name === 'FinanceHub-Setup.exe');
  if (stable) await call(`/repos/${repo}/releases/assets/${stable.id}`, { token, method: 'DELETE' });
  const uploaded = [];
  for (const file of files) {
    const name = basename(file);
    const existing = assets.find((asset) => asset.name === name);
    if (existing) await call(`/repos/${repo}/releases/assets/${existing.id}`, { token, method: 'DELETE' });
    const buffer = readFileSync(file);
    const upload = new URL(release.upload_url.replace('{?name,label}', ''));
    upload.searchParams.set('name', name);
    await call(`${upload.pathname}${upload.search}`, {
      token,
      method: 'POST',
      base: upload.origin,
      body: buffer,
      raw: true,
    });
    uploaded.push({ name, bytes: buffer.length });
  }
  return { tag, releaseId: release.id, uploaded };
}

async function main() {
  const version = pkg.version;
  const tag = `v${version}`;
  const ref = process.env.GITHUB_REF_NAME;
  if (ref && ref.startsWith('v') && ref !== tag) {
    throw new Error(`Tag ${ref} does not match package version ${version}`);
  }

  if (process.argv.includes('--notes')) {
    console.log(releaseNotes(version));
    return;
  }

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.log(`GITHUB_TOKEN is not set — the installer was not uploaded.`);
    console.log(`Push the tag ${tag} to let the Release workflow build and publish it.`);
    return;
  }

  const installer = join(ROOT, 'release', `FinanceHub-Setup-${version}.exe`);
  const checksums = join(ROOT, 'release', 'SHA256SUMS.txt');
  if (!existsSync(installer)) throw new Error(`${installer} is missing — run npm run dist:win first.`);

  const updateManifest = join(ROOT, 'release', 'update', 'update-manifest.json');
  const updateAsar = join(ROOT, 'release', 'update', 'FinanceHub-app.asar');
  if (!existsSync(updateManifest)) throw new Error(`${updateManifest} is missing — run npm run dist:win first.`);
  if (!existsSync(updateAsar)) throw new Error(`${updateAsar} is missing — run npm run dist:win first.`);

  // Derive the checksum and the delta manifest from the uploaded files themselves.
  const manifest = prepareReleaseAssets({ installerPath: installer, asarPath: updateAsar, manifestPath: updateManifest, checksumsPath: checksums, version });

  // SBOM and claims travel with the installer so a download can be audited.
  const evidence = [join(ROOT, 'release', 'SBOM.json'), join(ROOT, 'release', 'RELEASE_CLAIMS.md')]
    .filter((file) => existsSync(file));
  // A build-id copy next to the stable `FinanceHub-app.asar`: the updater asks for
  // the name its manifest carries, so a same-version rebuild can never hand a
  // client a manifest and an archive from different builds.
  const namedAsar = join(ROOT, 'release', 'update', manifest.asar.name);
  if (!existsSync(namedAsar)) throw new Error(`${namedAsar} was not written by prepareReleaseAssets.`);

  const result = await publishInstaller({
    version,
    // The archives go up before the manifest that names them, so a client reading
    // the new manifest can always fetch the archive it describes.
    files: [installer, checksums, updateAsar, namedAsar, updateManifest, ...evidence],
    token,
  });
  console.log(`github release ${result.tag}: ${result.uploaded.map((asset) => `${asset.name} (${(asset.bytes / 1024 / 1024).toFixed(1)} MB)`).join(', ')}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
