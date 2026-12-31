'use strict';
// The program of the private network's member, `tagent-mesh` ("Distribution" in docs/design/private-network.md). Installed engines are checkouts that update from GitHub and
// have no Go, so the release carries it: `tagent-mesh-darwin-arm64` and `tagent-mesh-darwin-amd64` with a `.sha256` file each (scripts/release-publish.js, built by
// `npm run build:mesh`). The engine fetches the file of the version that last built it (`mesh_version` of VERSION.json) into <data home>/mesh/, checks the SHA-256 and makes it executable. In a development checkout
// a program built here (apps/mesh/dist/tagent-mesh) is used as it is, and nothing is downloaded. Once the program of the current
// version is in place, older copies go: it and the newest of the others stay.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { httpsRequest } = require('./vpn-core-binary');
const { compareSemver, parseSemver } = require('../lib/version-utils');

const MAX_SIZE = 64 * 1024 * 1024;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
const ARCH = { arm64: 'arm64', x64: 'amd64' };
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const SHA = /^[0-9a-f]{64}$/;
const COPY = /^tagent-mesh-(\d+\.\d+\.\d+)$/;

const assetName = (platform = process.platform, arch = process.arch) => (platform === 'darwin' && ARCH[arch] ? `tagent-mesh-${platform}-${ARCH[arch]}` : null);
const assetUrl = (repository, version, name) => `https://github.com/${repository}/releases/download/v${version}/${name}`;

// Removes the older copies of the program in `dir`, keeping the one of `current` and the newest of the others. Only files with
// exactly the copy's name are looked at (the folder also holds keys, a config and downloads in progress). Best effort: never throws.
function removeOldCopies(dir, current) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  const others = entries.filter(entry => entry.isFile())
    .map(entry => ({ name: entry.name, version: (COPY.exec(entry.name) || [])[1] }))
    .filter(copy => copy.version !== current && parseSemver(copy.version))
    .sort((a, b) => compareSemver(b.version, a.version));
  for (const copy of others.slice(1)) {
    try { fs.rmSync(path.join(dir, copy.name), { force: true }); } catch { /* stays for the next time */ }
  }
}

class MeshBinaryError extends Error {
  constructor(code, message) { super(message); this.name = 'MeshBinaryError'; this.code = code; }
}

function readText(answer, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    answer.body.on('data', chunk => { size += chunk.length; if (size > limit) { answer.body.destroy(); reject(new MeshBinaryError('MESH_FETCH_SIZE', 'The answer is too large')); } else chunks.push(chunk); });
    answer.body.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    answer.body.on('error', () => reject(new MeshBinaryError('MESH_FETCH_FAILED', 'The download broke off')));
  });
}

// `dir`: <data home>/mesh (null: never download). `devPath`: a program built in this checkout, used when it exists.
function createMeshBinary({ dir = null, version, repository, devPath = null, request = httpsRequest, fetchAsset = null, platform = process.platform, arch = process.arch, now = Date.now, later = (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return () => clearTimeout(t); } } = {}) {
  const name = assetName(platform, arch);
  const target = dir && name && VERSION.test(String(version)) ? path.join(dir, `tagent-mesh-${version}`) : null;
  const state = { running: null, failed: null, progress: 0, pauseMs: RETRY_FIRST_MS, retryAt: 0, cancel: null, tidied: false };
  const dev = () => { try { return devPath && fs.statSync(devPath).isFile() ? devPath : null; } catch { return null; } };
  const present = () => { try { return Boolean(target) && fs.statSync(target).isFile(); } catch { return false; } };

  // Once per instance, as soon as the program of this version is there.
  const tidy = () => { if (!state.tidied) { state.tidied = true; removeOldCopies(dir, String(version)); } };

  async function download() {
    if (!REPOSITORY.test(String(repository || '')) || String(repository).split('/').some(part => /^\.+$/.test(part))) throw new MeshBinaryError('MESH_FETCH_REPOSITORY', 'No repository to fetch from');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const get = fetchAsset || (file => request(assetUrl(repository, version, file)));
    const sumAnswer = await get(`${name}.sha256`);
    if (sumAnswer.status !== 200) { sumAnswer.body.resume(); throw new MeshBinaryError(sumAnswer.status === 404 ? 'MESH_NOT_FOUND' : 'MESH_FETCH_HTTP', `The download answered with status ${sumAnswer.status}`); }
    const sum = (await readText(sumAnswer, 512)).trim().split(/\s+/)[0].toLowerCase();
    if (!SHA.test(sum)) throw new MeshBinaryError('MESH_HASH', 'The checksum file is not a SHA-256');
    const answer = await get(name);
    if (answer.status !== 200) { answer.body.resume(); throw new MeshBinaryError(answer.status === 404 ? 'MESH_NOT_FOUND' : 'MESH_FETCH_HTTP', `The download answered with status ${answer.status}`); }
    const temp = `${target}.tmp`;
    fs.rmSync(temp, { force: true });
    const hash = crypto.createHash('sha256');
    let size = 0;
    const tap = new (require('node:stream').Transform)({
      transform(chunk, encoding, done) {
        size += chunk.length;
        state.progress = size;
        if (size > MAX_SIZE) { done(new MeshBinaryError('MESH_FETCH_SIZE', 'The download is too large')); return; }
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try { await pipeline(answer.body, tap, fs.createWriteStream(temp, { mode: 0o600 })); } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error instanceof MeshBinaryError ? error : new MeshBinaryError('MESH_FETCH_FAILED', 'The download broke off');
    }
    if (hash.digest('hex') !== sum) { fs.rmSync(temp, { force: true }); throw new MeshBinaryError('MESH_HASH', 'The program does not match its SHA-256'); }
    fs.chmodSync(temp, 0o755);
    fs.renameSync(temp, target);
    tidy();
  }

  // Starts the download unless the program is there or one runs. Resolves true when the program is ready.
  function ensure({ due = false } = {}) {
    if (present()) { tidy(); return Promise.resolve(true); }
    if (dev()) return Promise.resolve(true);
    if (!target) return Promise.resolve(false);
    if (state.running) return state.running;
    if (!due && state.failed && now() < state.retryAt) return Promise.resolve(false);
    if (state.cancel) { state.cancel(); state.cancel = null; }
    state.running = download().then(() => { state.failed = null; state.pauseMs = RETRY_FIRST_MS; return true; }, error => {
      state.failed = { code: error.code || 'MESH_FETCH_FAILED', message: error instanceof MeshBinaryError ? error.message : 'The download failed' };
      state.retryAt = now() + state.pauseMs;
      const wait = state.pauseMs;
      state.pauseMs = Math.min(state.pauseMs * 2, RETRY_MAX_MS);
      state.cancel = later(() => { state.cancel = null; void ensure({ due: true }); }, wait);
      return false;
    }).finally(() => { state.running = null; });
    return state.running;
  }

  // The path of the program to run, or null while there is none.
  const path_ = () => {
    const built = dev();
    if (built) return built;
    if (!present()) return null;
    tidy(); // the service asks for the path, not for ensure(), when the program is there already
    return target;
  };
  // { state: 'unsupported' | 'missing' | 'downloading' | 'ready' | 'failed', source: 'dev' | 'release', error? }
  function status() {
    if (dev()) return { state: 'ready', source: 'dev', version };
    if (!name) return { state: 'unsupported', version };
    if (present()) return { state: 'ready', source: 'release', version };
    if (state.running) return { state: 'downloading', version, bytes: state.progress };
    if (state.failed) return { state: 'failed', version, error: state.failed.message, code: state.failed.code };
    return { state: 'missing', version };
  }
  const stop = () => { if (state.cancel) { state.cancel(); state.cancel = null; } };
  return { ensure, status, stop, path: path_, supported: Boolean(name), assetName: name };
}

module.exports = { createMeshBinary, assetName, assetUrl, MeshBinaryError };
