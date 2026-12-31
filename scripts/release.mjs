/**
 * Release driver for FinanceHub.
 *
 *   npm run release -- "What changed"              dated version, note, rebuild, deploy
 *   npm run release -- "What changed" --no-deploy  build only
 *   npm run release -- "What changed" --version 2026.11.20  explicit version (owner choice)
 *   npm run release -- "What changed" --allow-tag-move       allow an explicit version to reuse a tag
 *   npm run release:bump -- minor "What changed"   deliberate milestone bump only
 *   npm run release:check                          verify coherence, live parity when possible
 *
 * A normal release takes its version from the release date (`YYYY.M.D`): the first
 * release of a day moves the version forward, later releases that day share it and
 * append notes. The generated build id stays a content hash, so two builds of the
 * same day are still distinguishable and live parity keeps comparing like with like.
 */
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAppChangelog, parseChangelog } from './app-changelog.mjs';
import { repoSlug } from './github-release.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = join(ROOT, 'dist-web');
const PACKAGE = join(ROOT, 'package.json');
const CHANGELOG = join(ROOT, 'CHANGELOG.md');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const PAGES_PROJECT = process.env.PAGES_PROJECT ?? 'financehub-uk';
const HOSTED_ORIGIN = process.env.HOSTED_ORIGIN ?? `https://${PAGES_PROJECT}.pages.dev`;

let deployReady;
/**
 * Deploying needs either the token pair or a `wrangler login` session. The check
 * runs once, only when a deploy is actually requested.
 */
function canDeploy() {
  if (deployReady !== undefined) return deployReady;
  if (process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID) {
    deployReady = true;
    return deployReady;
  }
  try {
    const output = execFileSync(
      process.execPath,
      [join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'whoami'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    deployReady = !/not authenticated/i.test(output);
  } catch {
    deployReady = false;
  }
  return deployReady;
}

/** The commit a local tag points at, or null when that tag is not present. */
function taggedCommit(version) {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function headCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * The version is the release date, so a rebuild on the same day keeps it even
 * though the published tag still points at the earlier commit: the owner moves
 * the tag after committing (see sameDayTagNotice). A version from an earlier
 * day may not reuse its published tag, because that would put new code behind an
 * old installer link with no tag update at all.
 */
export function versionTagProblem(version, taggedSha, headSha, today = new Date()) {
  if (!taggedSha) return null;
  if (!headSha) return `v${version} exists but HEAD could not be read; refusing to build or deploy.`;
  if (taggedSha === headSha) return null;
  if (version === releaseVersion(today)) return null;
  return `v${version} already tags ${taggedSha.slice(0, 7)}, but HEAD is ${headSha.slice(0, 7)}. `
    + `Release versions are dates, so use ${releaseVersion(today)} or run npm run release:bump for a new version.`;
}

/** Why a same-day rebuild still has to move its tag after committing, or null. */
export function sameDayTagNotice(version, taggedSha, headSha, today = new Date()) {
  if (!taggedSha || taggedSha === headSha) return null;
  if (version !== releaseVersion(today)) return null;
  return `v${version} already tags ${taggedSha.slice(0, 7)}; this same-day rebuild keeps ${version}. `
    + `After committing, move the tag: git tag -f v${version} && git push --force origin refs/tags/v${version}`;
}

function assertVersionTagFree(version) {
  const problem = versionTagProblem(version, taggedCommit(version), headCommit());
  if (problem) throw new Error(problem);
}

export function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function bumpVersion(version, kind) {
  const parts = version.split('.').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part) || part < 0)) {
    throw new Error(`Unsupported version "${version}"`);
  }
  const [major, minor, patch] = parts;
  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error('Use patch, minor or major');
}

export function releaseDate(date = new Date()) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** The dated version: `2026.11.8`. No padding, so it reads as the release day. */
export function releaseVersion(date = new Date()) {
  return `${date.getFullYear()}.${date.getMonth() + 1}.${date.getDate()}`;
}

/**
 * Append a note to an existing version's `### Changed` list without touching the
 * version. Creates the release section (and the heading) only if it is absent.
 */
export function addNote(text, version, note, date = releaseDate()) {
  const bullet = `- ${note.trim()}`;
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));

  if (start < 0) {
    const firstRelease = lines.findIndex((line) => /^## \[/.test(line));
    const at = firstRelease < 0 ? lines.length : firstRelease;
    const entry = [`## [${version}] — ${date}`, '', '### Changed', '', bullet, ''];
    const prefix = lines.slice(0, at);
    const suffix = lines.slice(at);
    return [...prefix, ...entry, ...suffix].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  }

  let end = lines.findIndex((line, index) => index > start && /^## \[/.test(line));
  if (end < 0) end = lines.length;
  const changed = lines.findIndex((line, index) => index > start && index < end && /^###\s+Changed\s*$/.test(line));

  if (changed < 0) {
    return [...lines.slice(0, end), '', '### Changed', '', bullet, '', ...lines.slice(end)]
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd() + '\n';
  }

  let next = lines.findIndex((line, index) => index > changed && index < end && /^###\s/.test(line));
  if (next < 0) next = end;
  while (next > changed + 1 && lines[next - 1].trim() === '') next -= 1;
  return [...lines.slice(0, next), bullet, ...lines.slice(next)].join('\n');
}

/** Create a new release section (used by the explicit bump command). */
export function addRelease(text, version, note, date = releaseDate()) {
  const entry = `## [${version}] — ${date}\n\n### Changed\n\n- ${note.trim()}\n`;
  const marker = text.indexOf('\n## [');
  if (marker < 0) return `${text.trimEnd()}\n\n${entry}`;
  return `${text.slice(0, marker + 1)}${entry}\n${text.slice(marker + 1)}`;
}

/** An empty section, ready for `addNote` to fill in. */
export function addReleaseSection(text, version, date = releaseDate()) {
  const entry = `## [${version}] — ${date}\n\n### Changed\n`;
  const marker = text.indexOf('\n## [');
  if (marker < 0) return `${text.trimEnd()}\n\n${entry}\n`;
  return `${text.slice(0, marker + 1)}${entry}\n${text.slice(marker + 1)}`;
}

/**
 * Make room for a dated release without touching history. An existing section for
 * this version is reused (same-day releases append to it); otherwise a new dated
 * section is added above the others. Earlier sections are never renamed, merged
 * or dropped — the application changelog is an append-only history.
 */
export function prepareRelease(text, version, date = releaseDate()) {
  if (parseChangelog(text).some((release) => release.version === version)) return text;
  return addReleaseSection(text, version, date);
}

/** Why an IPA provenance sidecar does not describe this release, or null. */
export function ipaProvenanceProblem(stamp, expected) {
  if (!stamp || typeof stamp !== 'object') return 'iPhone IPA provenance is missing or unreadable — repackage it';
  if (stamp.version !== expected.version) return `iPhone IPA provenance is for ${stamp.version}, not ${expected.version} — repackage it`;
  if (!expected.webAsset || stamp.webAsset !== expected.webAsset) {
    return `iPhone IPA contains ${stamp.webAsset || '(unknown)'}, not ${expected.webAsset || '(no hosted build)'} — run npm run ios:package -- --skip-bundle --skip-build`;
  }
  if (stamp.sha256 !== expected.sha256) return 'iPhone IPA hash does not match its provenance — repackage it';
  if (stamp.bytes !== expected.bytes) return 'iPhone IPA size does not match its provenance — repackage it';
  return null;
}

/** Keep the plain-Node fallback in app/src/version.ts in step with the package. */
export function syncVersionConstant(version, root = ROOT) {
  const file = join(root, 'app', 'src', 'version.ts');
  const source = readFileSync(file, 'utf8');
  const next = source.replace(/__APP_VERSION__ : '[^']*'/, `__APP_VERSION__ : '${version}'`);
  if (next !== source) writeFileSync(file, next);
  return next !== source;
}

async function httpsRead(pathname) {
  const response = await fetch(`${HOSTED_ORIGIN}${pathname}?cb=${Date.now()}`, {
    cache: 'no-store',
    headers: { 'cache-control': 'no-cache' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${HOSTED_ORIGIN}${pathname}`);
  return response.text();
}

async function localChecks({ requireUpdateAssets = false, allowTagMismatch = false, requireIpa = false } = {}) {
  let failures = 0;
  const pass = (message) => console.log(`PASS  ${message}`);
  const fail = (message) => {
    console.error(`FAIL  ${message}`);
    failures += 1;
  };

  const pkg = JSON.parse(read('package.json'));
  if (!/^\d{4}\.\d{1,2}\.\d{1,2}$/.test(pkg.version)) {
    fail(`package version ${pkg.version} is not a release date (YYYY.M.D)`);
  }
  const releases = parseChangelog(read('CHANGELOG.md'));
  if (!releases.length) fail('CHANGELOG.md has no release sections');
  if (releases[0]?.version !== pkg.version) {
    fail(`newest changelog release ${releases[0]?.version ?? '(none)'} does not match package ${pkg.version}`);
  } else {
    pass(`newest release is ${pkg.version}`);
  }
  const tagSha = taggedCommit(pkg.version);
  const tagIssue = versionTagProblem(pkg.version, tagSha, headCommit());
  const sameDayNotice = sameDayTagNotice(pkg.version, tagSha, headCommit());
  if (sameDayNotice) console.log(`WARN  ${sameDayNotice}`);
  if (tagIssue && allowTagMismatch) {
    console.log(`WARN  ${tagIssue}`);
    console.log(`WARN  continuing because --allow-tag-move was requested; move and push v${pkg.version} after committing`);
  } else if (tagIssue) fail(tagIssue);
  else if (tagSha) pass(`tag v${pkg.version} matches HEAD`);
  else console.log(`SKIP  tag v${pkg.version} — not created yet`);

  const versions = releases.map((release) => release.version);
  if (new Set(versions).size !== versions.length) fail('release versions are not unique');
  for (let index = 1; index < versions.length; index += 1) {
    if (compareVersions(versions[index - 1], versions[index]) <= 0) {
      fail(`release order is wrong: ${versions[index - 1]} then ${versions[index]}`);
    }
  }
  for (const release of releases) {
    if (!release.sections.some((section) => section.items.length > 0)) fail(`${release.version} has no notes`);
  }
  if (failures === 0) pass(`${releases.length} release(s) have notes and are ordered`);

  const generated = join(ROOT, 'app', 'src', 'appChangelog.generated.ts');
  if (!existsSync(generated)) {
    fail('appChangelog.generated.ts is missing — run node scripts/app-changelog.mjs');
  } else {
    const { APP_CHANGELOG } = await import(`${pathToFileURL(generated).href}?v=${Date.now()}`);
    const expected = buildAppChangelog({ root: ROOT });
    if (APP_CHANGELOG.version !== expected.version) fail('generated changelog version is stale');
    else if (APP_CHANGELOG.buildId !== expected.buildId) fail('generated changelog build id is stale');
    else if (JSON.stringify(APP_CHANGELOG.releases) !== JSON.stringify(expected.releases)) fail('generated changelog notes are stale');
    else pass(`generated changelog matches source (build ${expected.buildId})`);
  }

  const indexPath = join(SITE, 'index.html');
  let html = '';
  let hostedBundle = '';
  if (!existsSync(indexPath)) {
    fail('dist-web/index.html is missing — run npm run build:web:hosted');
  } else {
    html = readFileSync(indexPath, 'utf8');
    hostedBundle = (html.match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [''])[0];
    if (!hostedBundle || !existsSync(join(SITE, hostedBundle))) fail('dist-web/index.html references a missing bundle');
    else pass(`hosted bundle present (${hostedBundle.split('/').pop()})`);
  }

  let installerSha = '';
  const installer = join(ROOT, 'release', `FinanceHub-Setup-${pkg.version}.exe`);
  if (!existsSync(installer)) {
    console.log('SKIP  installer — run npm run dist:win before releasing');
  } else {
    const bytes = readFileSync(installer);
    installerSha = createHash('sha256').update(bytes).digest('hex');
    pass(`installer ${installer.split(/[\\/]/).pop()} built (${(bytes.length / 1024 / 1024).toFixed(1)} MB, ${installerSha.slice(0, 12)})`);
  }

  const updateManifestPath = join(ROOT, 'release', 'update', 'update-manifest.json');
  const updateAsarPath = join(ROOT, 'release', 'update', 'FinanceHub-app.asar');
  if (!existsSync(updateManifestPath) || !existsSync(updateAsarPath)) {
    console.log('SKIP  update manifest — run npm run dist:win to build the delta assets');
  } else {
    try {
      const manifest = JSON.parse(readFileSync(updateManifestPath, 'utf8'));
      const asar = readFileSync(updateAsarPath);
      const asarSha = createHash('sha256').update(asar).digest('hex');
      if (manifest.version !== pkg.version) fail(`update manifest version ${manifest.version} does not match package ${pkg.version}`);
      else if (manifest.asar?.size !== asar.length || manifest.asar?.sha256 !== asarSha) {
        fail('update manifest does not match the packaged app.asar asset');
      } else pass(`update manifest matches FinanceHub-app.asar (${(asar.length / 1024 / 1024).toFixed(1)} MB, ${asarSha.slice(0, 12)})`);
    } catch (error) {
      fail(`update manifest check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // The installer is published by the Release workflow on a `v<version>` tag.
  // Before the tag exists this is a warning, not a failure: building and deploying
  // the web bundle is a normal part of a release commit.
  const iosIndex = join(ROOT, 'ios', 'FinanceHub', 'Sources', 'FinanceHub', 'Resources', 'web', 'index.html');
  if (!existsSync(iosIndex)) {
    const message = 'iPhone web bundle is missing — run npm run bundle:ios -- --skip-build';
    if (requireIpa) fail(message); else console.log(`WARN  ${message}`);
  } else if (hostedBundle && !readFileSync(iosIndex, 'utf8').includes(hostedBundle)) {
    const message = 'iPhone web bundle does not match dist-web — run npm run bundle:ios -- --skip-build';
    if (requireIpa) fail(message); else console.log(`WARN  ${message}`);
  } else if (hostedBundle) {
    pass('iPhone web bundle matches the hosted build');
  }

  const ipa = join(ROOT, 'release', 'ios', `FinanceHub-${pkg.version}.ipa`);
  const ipaStamp = `${ipa}.json`;
  // The release command runs before the iPhone is packaged, so it warns; the
  // explicit release:check (and release:push) fails so a stale IPA cannot ship.
  const reportIpa = (message) => {
    if (requireIpa) fail(message); else console.log(`WARN  ${message}`);
  };
  if (!existsSync(ipa) || !existsSync(ipaStamp)) {
    reportIpa(`iPhone IPA release/ios/FinanceHub-${pkg.version}.ipa is missing or has no provenance — run npm run ios:package -- --skip-bundle --skip-build`);
  } else {
    try {
      const stamp = JSON.parse(readFileSync(ipaStamp, 'utf8'));
      const bytes = readFileSync(ipa);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const problem = ipaProvenanceProblem(stamp, {
        version: pkg.version,
        webAsset: hostedBundle,
        sha256: sha,
        bytes: bytes.length,
      });
      if (problem) reportIpa(problem);
      else pass(`iPhone IPA matches ${stamp.webAsset} and its recorded SHA-256`);
    } catch (error) {
      reportIpa(`iPhone IPA provenance could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const repo = repoSlug(pkg.repository);
  if (!installerSha) {
    // Nothing local to report; the GitHub release is still checked below so a
    // checkout without a built installer can validate a published release.
  }
  if (!repo) {
    fail('package.json has no GitHub repository to check the installer release against');
  } else {
    try {
      const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'financehub-release-check',
        ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
      };
      const response = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${pkg.version}`, { headers });
      if (response.status === 404) {
        console.log(`SKIP  GitHub release v${pkg.version} — push the tag to publish the installer`);
      } else if (response.status === 403 || response.status === 401) {
        // The public API allows only 60 unauthenticated requests an hour. This is an
        // optional check; the website and download link never call the API.
        console.log('SKIP  GitHub release check — API rate limited; set GITHUB_TOKEN to verify it');
      } else if (!response.ok) {
        fail(`GitHub release check answered ${response.status}`);
      } else {
        const release = await response.json();
        const assets = release.assets ?? [];
        const versioned = assets.find((entry) => entry.name === `FinanceHub-Setup-${pkg.version}.exe`);
        const checksums = assets.find((entry) => entry.name === 'SHA256SUMS.txt');
        const updateManifest = assets.find((entry) => entry.name === 'update-manifest.json');
        const updateAsar = assets.find((entry) => entry.name === 'FinanceHub-app.asar');
        if (!versioned || !checksums) {
          fail(`GitHub release v${pkg.version} is missing the dated installer or the checksum file`);
        } else if (!updateManifest || !updateAsar) {
          if (requireUpdateAssets) {
            fail(`GitHub release v${pkg.version} is missing the update manifest or app archive`);
          } else {
            console.log(`SKIP  delta update assets — push tag v${pkg.version} to publish them`);
          }
        } else if (versioned.digest?.startsWith('sha256:') && checksums.browser_download_url) {
          // CI builds on a different machine, so compare the release's own checksum
          // file with its installer digest rather than with this local build.
          // Replaced assets keep the same URL, so bypass a stale CDN copy.
          const cacheBust = `?cb=${Date.now()}`;
          const text = await (await fetch(`${checksums.browser_download_url}${cacheBust}`, { cache: 'no-store' })).text();
          const published = text.match(/\b([0-9a-f]{64})\b/i)?.[1]?.toLowerCase();
          if (!published || published !== versioned.digest.slice(7)) {
            fail('the GitHub checksum file does not match the published installer');
          } else {
            const manifestText = await (await fetch(`${updateManifest.browser_download_url}${cacheBust}`, { cache: 'no-store' })).text();
            const publishedManifest = JSON.parse(manifestText);
            const namedArchive = typeof publishedManifest.asar?.name === 'string'
              && publishedManifest.asar.name !== 'FinanceHub-app.asar'
              ? assets.find((entry) => entry.name === publishedManifest.asar.name)
              : null;
            if (publishedManifest.asar?.name && publishedManifest.asar.name !== 'FinanceHub-app.asar' && !namedArchive) {
              fail(`the GitHub release is missing the build-id archive ${publishedManifest.asar.name} its manifest names`);
            } else if (namedArchive?.digest && namedArchive.digest.slice(7) !== publishedManifest.asar.sha256) {
              fail('the build-id archive does not match the update manifest');
            } else if (publishedManifest.asar?.sha256 !== updateAsar.digest?.slice(7)) {
              fail('the GitHub update manifest does not match the published app.asar');
            } else {
              pass(`GitHub release v${pkg.version} installer and delta assets match their hashes`);
            }
          }
        } else {
          pass(`GitHub release v${pkg.version} carries ${versioned.name}`);
        }
      }
    } catch (error) {
      fail(`GitHub release check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (!html) return failures;

  try {
    const remoteHtml = await httpsRead('/index.html');
    const localBundle = (html.match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [''])[0];
    const remoteBundle = (remoteHtml.match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [''])[0];
    if (!remoteBundle || remoteBundle !== localBundle) {
      fail(`live bundle ${remoteBundle || '(none)'} does not match local ${localBundle}`);
    } else {
      pass(`live site matches this build (${localBundle.split('/').pop()})`);
    }
  } catch (error) {
    fail(`live check failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return failures;
}

function buildAndDeploy(deploy) {
  const run = (command) => execSync(command, { cwd: ROOT, stdio: 'inherit' });
  run('node scripts/app-changelog.mjs');
  console.log('building Windows app and installer…');
  run('npm run dist:win');
  console.log('building hosted web bundle…');
  run('npm run build:web:hosted');
  console.log('copying the hosted build into the iPhone app…');
  run('node scripts/ios-bundle.mjs --skip-build');
  if (deploy) {
    console.log('deploying to Cloudflare Pages…');
    run('node scripts/deploy-pages.mjs');
  } else {
    console.log('skip deploy (--no-deploy)');
  }
  console.log('generating release evidence (SBOM, claims, hashes)…');
  run('node scripts/release-evidence.mjs');
  console.log(`Windows installer: release/FinanceHub-Setup-${appVersion()}.exe`);
  console.log(`iPhone web bundle updated; next: cd ios/FinanceHub && xtool dev build`);
  console.log('Then package: npm run ios:package -- --skip-bundle --skip-build');
  console.log(`Publish it with: git tag v${appVersion()} && git push origin v${appVersion()} (GitHub Actions builds and attaches it)`);
}

function appVersion() {
  return JSON.parse(read('package.json')).version;
}

function requireNote(note) {
  if (!note || !note.trim()) {
    throw new Error('Add a release note, e.g. npm run release -- "Fixed the vault unlock hint"');
  }
  return note.trim();
}

/** Normal release: version from the release date, note added, artefacts rebuilt. */
function release(note, deploy, options = {}) {
  const text = requireNote(note);
  if (deploy && !canDeploy()) {
    throw new Error('Not signed in to Cloudflare. Run `npx wrangler login` once, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for this command only. Use --no-deploy to build without publishing.');
  }
  const pkg = JSON.parse(read('package.json'));
  const version = options.version ?? releaseVersion();
  if (!/^\d{4}\.\d{1,2}\.\d{1,2}$/.test(version)) {
    throw new Error(`Explicit version ${version} is not a release date (YYYY.M.D)`);
  }
  if (options.allowTagMove) {
    const problem = versionTagProblem(version, taggedCommit(version), headCommit());
    if (problem) {
      console.warn(`WARNING  ${problem}`);
      console.warn(`WARNING  --allow-tag-move is overriding the guard for v${version}; the published installer will be replaced.`);
    }
  } else {
    assertVersionTagFree(version);
  }
  const tagNotice = sameDayTagNotice(version, taggedCommit(version), headCommit());
  if (tagNotice) console.log(`NOTE  ${tagNotice}`);
  const previous = pkg.version;
  writeFileSync(CHANGELOG, addNote(prepareRelease(read('CHANGELOG.md'), version), version, text));
  if (pkg.version !== version) {
    pkg.version = version;
    writeFileSync(PACKAGE, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  syncVersionConstant(version);
  console.log(
    previous === version
      ? `release ${version}: note added, same-day version kept`
      : `release ${version}: dated version set (was ${previous})`,
  );
  buildAndDeploy(deploy);
  return version;
}

/** Explicit bump: only on the owner's request. */
function bump(kind, note, deploy) {
  const text = requireNote(note);
  if (deploy && !canDeploy()) {
    throw new Error('Not signed in to Cloudflare. Run `npx wrangler login` once, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for this command only. Use --no-deploy to build without publishing.');
  }
  const pkg = JSON.parse(read('package.json'));
  const next = bumpVersion(pkg.version, kind);
  assertVersionTagFree(next);
  const changelog = read('CHANGELOG.md');
  if (parseChangelog(changelog).some((entry) => entry.version === next)) throw new Error(`${next} already has a release section`);
  writeFileSync(CHANGELOG, addRelease(changelog, next, text));
  pkg.version = next;
  writeFileSync(PACKAGE, `${JSON.stringify(pkg, null, 2)}\n`);
  syncVersionConstant(next);
  console.log(`bump ${next}: version and changelog updated`);
  buildAndDeploy(deploy);
  return next;
}

async function main(args) {
  const deploy = !args.includes('--no-deploy');
  const allowTagMove = args.includes('--allow-tag-move');
  const versionIndex = args.indexOf('--version');
  const explicitVersion = versionIndex >= 0 ? args[versionIndex + 1] : undefined;
  const clean = args.filter((value, index) => value !== '--no-deploy'
    && value !== '--allow-tag-move'
    && value !== '--version'
    && !(versionIndex >= 0 && index === versionIndex + 1));
  if (clean[0] === 'check') {
    const failures = await localChecks({ requireUpdateAssets: true, requireIpa: true });
    process.exit(failures ? 1 : 0);
  }
  if (clean[0] === 'bump') {
    const version = bump(clean[1], clean.slice(2).join(' '), deploy);
    const failures = await localChecks();
    console.log(failures ? `release ${version} built but coherence checks failed` : `release ${version} web/Windows build complete; finish the iPhone target`);
    process.exit(failures ? 1 : 0);
  }
  const version = release(clean.join(' '), deploy, { version: explicitVersion, allowTagMove });
  const failures = await localChecks({ allowTagMismatch: allowTagMove });
  console.log(failures ? `release ${version} built but coherence checks failed` : `release ${version} web/Windows build complete; finish the iPhone target`);
  process.exit(failures ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main(process.argv.slice(2));
}
