'use strict';

// Loaded by scripts/dist-win.mjs. package.json is temporarily three-part for
// electron-builder's semver check; the full release version is passed here.
const version = process.env.FINANCEHUB_RELEASE_VERSION;
if (!version) throw new Error('FINANCEHUB_RELEASE_VERSION is missing; run npm run dist:win.');

module.exports = {
  extends: './electron-builder.yml',
  extraMetadata: {
    version,
  },
  buildVersion: version,
};
