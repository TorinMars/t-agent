'use strict';
// Where the pinned T-Agent Browser source lives in the data home ("The app's source from a pinned t-browser release" in
// docs/design/browser-app-updates.md): <data home>/browser-app/archives/<sha256>.tar.gz and <data home>/browser-app/src/<version>-<sha256 prefix>/.
// Shared by services/browser-app-fetch.js (which fills the folders) and routes/update-source.js (which serves a held archive). Nothing runs at load.
const path = require('node:path');

const SHA256 = /^[0-9a-f]{64}$/;
const SHA_PREFIX = 12;

const browserAppDir = root => path.join(root, 'browser-app');
const archivesDir = root => path.join(browserAppDir(root), 'archives');
const sourcesDir = root => path.join(browserAppDir(root), 'src');
const sourceName = ({ version, sha256 }) => `${version}-${sha256.slice(0, SHA_PREFIX)}`;

// The path of the archive with this SHA-256, or null when the text is not one (checked before any path is built).
const archiveFile = (root, sha256) => (typeof sha256 === 'string' && SHA256.test(sha256) ? path.join(archivesDir(root), `${sha256}.tar.gz`) : null);

module.exports = { SHA256, browserAppDir, archivesDir, sourcesDir, sourceName, archiveFile };
