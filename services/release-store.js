'use strict';
// The release store of an engine: the release assets (the Android app, its R8 mapping, the private network helper) as files in <data home>/release-store/<version>/<name>.
// `scripts/release-publish.js` puts the assets of a release here (routes/release-store.js), and a linked engine gets them from the main engine's store
// (routes/update-source.js). "The release store" in docs/design/update-check-and-versions.md.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { compareSemver } = require('../lib/version-utils');

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const KEEP_VERSIONS = 3;
const BINARY_BYTES = 64 * 1024 * 1024;
const TEXT_BYTES = 64 * 1024;

// The largest size of an asset of a version, or 0 when the name is not one this engine keeps. The names of an app name its version.
function assetLimit(version, name) {
  if (!VERSION.test(String(version || ''))) return 0;
  if (name === `t-agent-${version}.apk`) return BINARY_BYTES;
  if (name === `t-agent-${version}.json`) return TEXT_BYTES;
  if (name === `t-agent-${version}-mapping.txt.gz`) return BINARY_BYTES;
  if (name === 'tagent-mesh-darwin-arm64' || name === 'tagent-mesh-darwin-amd64') return BINARY_BYTES;
  if (name === 'tagent-mesh-darwin-arm64.sha256' || name === 'tagent-mesh-darwin-amd64.sha256') return TEXT_BYTES;
  return 0;
}

const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode });

function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

function createReleaseStore({ dir, keep = KEEP_VERSIONS } = {}) {
  // The path of a stored asset, or null.
  function file(version, name) {
    if (!dir || !assetLimit(version, name)) return null;
    const full = path.join(dir, version, name);
    try { return fs.statSync(full).isFile() ? full : null; } catch { return null; }
  }

  async function info(version, name) {
    const full = file(version, name);
    if (!full) return null;
    return { version, name, file: full, size: fs.statSync(full).size, sha256: await fileSha256(full) };
  }

  function prune() {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && VERSION.test(entry.name)).map(entry => entry.name); } catch { return; }
    // The newest `keep` folders with app assets and the newest `keep` with helper assets (one folder may hold both): a helper that stays at one version for many
    // releases is not removed by newer apps. A folder with neither (a refused asset left it) stays only while it is among the newest.
    const versions = names.sort((a, b) => compareSemver(b, a));
    const holds = (version, prefix) => { try { return fs.readdirSync(path.join(dir, version)).some(name => name.startsWith(prefix)); } catch { return false; } };
    const apps = versions.filter(version => holds(version, 't-agent-'));
    const helpers = versions.filter(version => holds(version, 'tagent-mesh-'));
    const empty = versions.slice(0, keep).filter(version => !apps.includes(version) && !helpers.includes(version));
    const kept = new Set([...apps.slice(0, keep), ...helpers.slice(0, keep), ...empty]);
    for (const version of versions.filter(version => !kept.has(version))) fs.rmSync(path.join(dir, version), { recursive: true, force: true });
  }

  // Writes the bytes of `stream` as one asset: a temporary file first, renamed once all of it is there.
  async function put(version, name, stream) {
    const limit = assetLimit(version, name);
    if (!dir || !limit) throw fault('INVALID_RELEASE_ASSET', 400);
    const folder = path.join(dir, version);
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = path.join(folder, `.${name}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    const count = new Transform({
      transform(chunk, encoding, done) {
        size += chunk.length;
        if (size > limit) { done(fault('RELEASE_ASSET_TOO_LARGE', 413)); return; }
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(stream, count, fs.createWriteStream(temporary, { mode: 0o600 }));
      if (!size) throw fault('INVALID_RELEASE_ASSET', 400);
      await fsp.rename(temporary, path.join(folder, name));
    } finally { await fsp.rm(temporary, { force: true }); }
    prune();
    return { version, name, size, sha256: hash.digest('hex') };
  }

  return { dir, file, info, put, prune };
}

let shared = null;
function sharedReleaseStore() {
  if (!shared) shared = createReleaseStore({ dir: path.join(require('../lib/data-home').paths().root, 'release-store') });
  return shared;
}

module.exports = { createReleaseStore, sharedReleaseStore, assetLimit, fileSha256, KEEP_VERSIONS, VERSION };
