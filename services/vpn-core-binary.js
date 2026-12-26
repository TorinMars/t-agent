'use strict';
// The mihomo program of the engine's core, the engine proxy ("The program" in docs/design/vpn-engine-core.md): the official release asset of the same version as the
// phone's core, pinned in scripts/vpn-core.json (file, size and SHA-256 of the asset, size and SHA-256 of the program inside it), fetched on demand from
// GitHub into <data home>/vpn-core/. It is a separate GPL-3.0 program run as its own process; nothing of it is in this repository.
//
// The download: the .gz asset into `<file>.part` (a later attempt resumes it with Range / If-Range, like services/android-apk.js), checked by size and
// SHA-256 as a whole, then unpacked into `mihomo-<version>.tmp` while its SHA-256 is computed; only a program whose size and hash match the pin is made
// executable (0755) and renamed into place. A failure is kept in the status (a code and a sentence) and tried again after a growing pause (1 min,
// doubling, at most 6 h), or at once when the caller asks and the pause is over. A system without an asset (Windows, 32-bit) is "unsupported".
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { githubRequestOptions } = require('../lib/local-proxy');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const PIN_FILE = path.join(__dirname, '..', 'scripts', 'vpn-core.json');
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
// GitHub answers a release asset with a redirect to its storage; nothing else is followed.
const ASSET_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const HASH = /^[0-9a-f]{64}$/;

const readPin = (file = PIN_FILE) => JSON.parse(fs.readFileSync(file, 'utf8'));

// The pinned asset of this system ('darwin-arm64', 'linux-x64', ...), or null when mihomo has none we pin.
function assetFor(pin, platform = process.platform, arch = process.arch) {
  const asset = pin && pin.assets ? pin.assets[`${platform}-${arch}`] : null;
  if (!asset || !HASH.test(String(asset.sha256)) || !HASH.test(String(asset.binary_sha256)) || !Number.isInteger(asset.size) || !Number.isInteger(asset.binary_size)) return null;
  return asset;
}

class CoreDownloadError extends Error {
  constructor(code, message) { super(message); this.name = 'CoreDownloadError'; this.code = code; }
}

// GET over HTTPS with GitHub's redirects. Resolves { status, headers, body } (body: the response stream) for any final status.
function httpsRequest(urlValue, { headers = {} } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlValue); } catch { reject(new CoreDownloadError('VPN_CORE_FETCH_FAILED', 'The download address is not valid')); return; }
    if (url.protocol !== 'https:' || !ASSET_HOSTS.has(url.hostname) || url.username || url.password) {
      reject(new CoreDownloadError('VPN_CORE_FETCH_HOST', 'The download was sent to an unexpected address'));
      return;
    }
    const req = https.get(url, { headers: { 'User-Agent': 't-agent-vpn-core', Accept: 'application/octet-stream', ...headers }, timeout: TIMEOUT_MS, ...githubRequestOptions() }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        if (!res.headers.location || redirects >= MAX_REDIRECTS) { reject(new CoreDownloadError('VPN_CORE_FETCH_FAILED', 'GitHub redirected too many times')); return; }
        resolve(httpsRequest(new URL(res.headers.location, url).toString(), { headers }, redirects + 1));
        return;
      }
      resolve({ status: res.statusCode, headers: res.headers, body: res });
    });
    req.on('timeout', () => req.destroy(new CoreDownloadError('VPN_CORE_FETCH_TIMEOUT', 'GitHub did not answer in time')));
    req.on('error', error => reject(error instanceof CoreDownloadError ? error : new CoreDownloadError('VPN_CORE_FETCH_FAILED', 'GitHub could not be reached')));
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

// Downloads `asset` from `url` into `dir`, resuming a part of an earlier attempt, and installs the checked program at `target`. `onProgress(received, total)`.
async function downloadCore({ url, asset, dir, target, request = httpsRequest, onProgress = () => {} }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const part = path.join(dir, `${asset.file}.part`);
  const partInfo = `${part}.json`;
  const dropPart = () => { fs.rmSync(part, { force: true }); fs.rmSync(partInfo, { force: true }); };
  let info = null;
  try { info = JSON.parse(fs.readFileSync(partInfo, 'utf8')); } catch { info = null; }
  let have = 0;
  try { have = fs.statSync(part).size; } catch { have = 0; }
  if (!info || info.sha256 !== asset.sha256 || have > asset.size) { dropPart(); have = 0; info = { sha256: asset.sha256, validator: null }; }
  fs.writeFileSync(partInfo, `${JSON.stringify(info)}\n`, { mode: 0o600 });

  if (have < asset.size) {
    const headers = {};
    if (have > 0) {
      headers.Range = `bytes=${have}-`;
      if (info.validator) headers['If-Range'] = info.validator;
    }
    const answer = await request(url, { headers });
    let start = 0;
    if (answer.status === 206 && have > 0) {
      const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(String(answer.headers['content-range'] || ''));
      if (!range || Number(range[1]) !== have) { answer.body.resume(); dropPart(); throw new CoreDownloadError('VPN_CORE_FETCH_RANGE', 'The download could not be resumed; it starts again'); }
      start = have;
    } else if (answer.status !== 200) {
      if (answer.body && answer.body.resume) answer.body.resume();
      if (answer.status === 416) dropPart();
      throw new CoreDownloadError(answer.status === 404 ? 'VPN_CORE_NOT_FOUND' : 'VPN_CORE_FETCH_HTTP', `GitHub answered with status ${answer.status}`);
    }
    // A 200 is the whole file (a server that ignored Range, a file that changed): the part starts over, with the new validator.
    const etag = String(answer.headers.etag || '');
    const validator = etag && !etag.startsWith('W/') ? etag : (answer.headers['last-modified'] ? String(answer.headers['last-modified']) : null);
    if (start === 0 || validator) fs.writeFileSync(partInfo, `${JSON.stringify({ sha256: asset.sha256, validator })}\n`, { mode: 0o600 });
    let received = start;
    onProgress(received, asset.size);
    const counter = new (require('node:stream').Transform)({
      transform(chunk, encoding, done) {
        received += chunk.length;
        if (received > asset.size) { done(new CoreDownloadError('VPN_CORE_FETCH_SIZE', 'The download is larger than the pinned file')); return; }
        onProgress(received, asset.size);
        done(null, chunk);
      },
    });
    try {
      await pipeline(answer.body, counter, fs.createWriteStream(part, { flags: start ? 'a' : 'w', mode: 0o600 }));
    } catch (error) {
      if (error instanceof CoreDownloadError && error.code === 'VPN_CORE_FETCH_SIZE') dropPart();
      throw error instanceof CoreDownloadError ? error : new CoreDownloadError('VPN_CORE_FETCH_FAILED', 'The download broke off; the next attempt goes on from where it stopped');
    }
    if (received !== asset.size) throw new CoreDownloadError('VPN_CORE_FETCH_FAILED', 'The download broke off; the next attempt goes on from where it stopped');
  }

  if (fs.statSync(part).size !== asset.size) { dropPart(); throw new CoreDownloadError('VPN_CORE_FETCH_SIZE', 'The downloaded file has the wrong size'); }
  if (await sha256File(part) !== asset.sha256) { dropPart(); throw new CoreDownloadError('VPN_CORE_HASH', 'The downloaded file does not match its pinned SHA-256'); }

  // Unpacked next to the target, hashed on the way; made executable and renamed only when it is the pinned program.
  const temp = `${target}.tmp`;
  fs.rmSync(temp, { force: true });
  const hash = crypto.createHash('sha256');
  let size = 0;
  const tap = new (require('node:stream').Transform)({
    transform(chunk, encoding, done) {
      size += chunk.length;
      if (size > asset.binary_size) { done(new CoreDownloadError('VPN_CORE_HASH', 'The program in the download is larger than the pinned one')); return; }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(fs.createReadStream(part), zlib.createGunzip(), tap, fs.createWriteStream(temp, { mode: 0o600 }));
  } catch (error) {
    fs.rmSync(temp, { force: true });
    dropPart();
    throw error instanceof CoreDownloadError ? error : new CoreDownloadError('VPN_CORE_UNPACK', 'The download could not be unpacked');
  }
  if (size !== asset.binary_size || hash.digest('hex') !== asset.binary_sha256) {
    fs.rmSync(temp, { force: true });
    dropPart();
    throw new CoreDownloadError('VPN_CORE_HASH', 'The program in the download does not match its pinned SHA-256');
  }
  fs.chmodSync(temp, 0o755);
  fs.renameSync(temp, target);
  dropPart();
}

const laterTimer = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  if (timer.unref) timer.unref();
  return () => clearTimeout(timer);
};

// `dir`: <data home>/vpn-core (null: never download, the status says so). `pin`: scripts/vpn-core.json. `request`: the HTTP GET (tests pass their own).
// `now`, `later(fn, ms) -> cancel`: the clock and the timer of the automatic retry.
function createCoreBinary({ dir = null, pin = readPin(), platform = process.platform, arch = process.arch, request = httpsRequest, now = Date.now, later = laterTimer } = {}) {
  const asset = assetFor(pin, platform, arch);
  const target = dir && asset ? path.join(dir, `mihomo-${pin.version}`) : null;
  // failed: { code, message, at }; progress: { received, total }; pauseMs: the wait before the next automatic attempt; verified: the program was checked
  // in this process (its hash is read once per process, not at every start of the core).
  const state = { running: null, failed: null, progress: null, pauseMs: RETRY_FIRST_MS, retryAt: 0, cancelRetry: null, verified: false };

  // Whether the program is in place: its size, and once per process its SHA-256 (a file that differs is deleted and downloaded again).
  async function ready() {
    if (!target) return false;
    let stat;
    try { stat = fs.statSync(target); } catch { return false; }
    if (!stat.isFile() || stat.size !== asset.binary_size) return false;
    if (state.verified) return true;
    if (await sha256File(target) !== asset.binary_sha256) { fs.rmSync(target, { force: true }); return false; }
    state.verified = true;
    return true;
  }

  // The program's size matches (the status; a start of the core checks its hash through ready() first).
  function readySync() {
    if (!target) return false;
    try { const stat = fs.statSync(target); return stat.isFile() && stat.size === asset.binary_size; } catch { return false; }
  }

  // Starts the download unless the program is there or one runs; `due`: the automatic retry (the pause is over by definition). Returns the running promise
  // (resolves true when the program is ready) or null.
  function ensure({ due = false } = {}) {
    if (!target) return null;
    if (state.running) return state.running;
    if (!due && state.failed && now() < state.retryAt) return null;
    if (state.cancelRetry) { state.cancelRetry(); state.cancelRetry = null; }
    state.running = (async () => {
      if (await ready()) return true;
      try {
        await downloadCore({ url: `${pin.download}${asset.file}`, asset, dir, target, request, onProgress: (received, total) => { state.progress = { received, total }; } });
        state.verified = true;
        state.failed = null;
        state.pauseMs = RETRY_FIRST_MS;
        return true;
      } catch (error) {
        const code = error instanceof CoreDownloadError ? error.code : 'VPN_CORE_FETCH_FAILED';
        const message = error instanceof CoreDownloadError ? error.message : 'The download failed';
        state.failed = { code, message, at: now() };
        state.retryAt = now() + state.pauseMs;
        const wait = state.pauseMs;
        state.pauseMs = Math.min(state.pauseMs * 2, RETRY_MAX_MS);
        state.cancelRetry = later(() => { state.cancelRetry = null; ensure({ due: true }); }, wait);
        return false;
      }
    })().finally(() => { state.running = null; state.progress = null; });
    return state.running;
  }

  // { state: 'unsupported' | 'missing' | 'downloading' | 'ready' | 'failed', version, percent?, error?, retry_at? }
  function status() {
    const base = { version: pin.version };
    if (!asset) return { ...base, state: 'unsupported' };
    if (!dir) return { ...base, state: 'missing' };
    if (state.running) {
      const percent = state.progress && state.progress.total > 0 ? Math.floor((state.progress.received / state.progress.total) * 100) : 0;
      return { ...base, state: 'downloading', percent };
    }
    if (readySync()) return { ...base, state: 'ready' };
    if (state.failed) return { ...base, state: 'failed', error: state.failed.message, code: state.failed.code, retry_at: state.retryAt };
    return { ...base, state: 'missing' };
  }

  function stop() { if (state.cancelRetry) { state.cancelRetry(); state.cancelRetry = null; } }

  return { ensure, ready, status, stop, supported: Boolean(asset), canDownload: Boolean(asset && dir), get path() { return target; }, asset, version: pin.version };
}

module.exports = { createCoreBinary, downloadCore, assetFor, readPin, httpsRequest, CoreDownloadError, ASSET_HOSTS, PIN_FILE, RETRY_FIRST_MS, RETRY_MAX_MS };
