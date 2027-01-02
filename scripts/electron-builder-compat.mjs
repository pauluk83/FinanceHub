/**
 * electron-builder validates package.json with npm semver, which accepts three
 * parts only. Release versions may have a fourth same-day part, so builds run
 * electron-builder against the three-part base and pass the full version through
 * extraMetadata. The original package.json is always restored.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function builderVersionParts(version) {
  const parts = String(version).split('.').map(Number);
  if ((parts.length !== 3 && parts.length !== 4)
    || parts.some((part) => !Number.isInteger(part) || part < 0)) {
    throw new Error(`Unsupported release version "${version}"`);
  }
  return {
    baseVersion: parts.slice(0, 3).join('.'),
    revision: String(parts[3] ?? 0),
  };
}

export function withBuilderPackageVersion(root, version, run) {
  const parts = builderVersionParts(version);
  if (String(version) === parts.baseVersion) return run(parts);

  const file = join(root, 'package.json');
  const original = readFileSync(file, 'utf8');
  const pkg = JSON.parse(original);
  pkg.version = parts.baseVersion;
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  try {
    return run(parts);
  } finally {
    writeFileSync(file, original);
  }
}
