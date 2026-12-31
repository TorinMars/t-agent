// The Android app this engine offers ("Getting the app" in docs/design/android-app.md), from one of two places:
// - build: `npm run build:android` (scripts/android-app/build.js) writes apps/android/dist/t-agent.apk and t-agent.json ({ version, version_code,
//   built_at, size, sha256 }) in the install folder;
// - github: the release assets t-agent-<version>.apk and t-agent-<version>.json that scripts/release-publish.js uploads to the GitHub Release of
//   the version that last built the app, fetched by this engine into its data folder (<data>/android-app/) when it has no app of that version. That version is
//   VERSION.json's `android_version` (else `app_version`; lib/product-version.js), called "this engine's version" of the app below.
// The newer of the two is offered (the page's "Download the app" in Settings › Apps › Android app, and the app's own update check), so an engine
// that cannot build (no JDK or Android SDK, such as K01) still offers the app of its version, and every engine updates the phone after its own
// update. A file whose size differs from its description (one still being written) counts as no app. The fetch checks the size and the SHA-256 of
// the release's description; Android itself refuses an update signed with another key. A fetch that breaks off keeps what it has and the next
// attempt (a minute later) asks for the rest ("Getting the app" in docs/design/android-app.md: resume and verification). With an older app at hand
// the fetch takes the unchanged large entries (the VPN core) from it and fetches only the rest by Range (services/apk-delta.js, "Delta updates" in
// docs/design/android-app-delta.md); anything unexpected falls back to the whole file.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const https = require('node:https');
const { githubRequestOptions } = require('../lib/local-proxy');
const crypto = require('node:crypto');
const apkDelta = require('./apk-delta');
const { androidVersion } = require('../lib/product-version');

const DEFAULT_DIR = path.join(__dirname, '..', 'apps', 'android', 'dist');
const APK = 't-agent.apk';
const META = 't-agent.json';
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_APK_BYTES = 64 * 1024 * 1024;
const MAX_META_BYTES = 64 * 1024;
// After a failed fetch the same version is tried again after this long (a dropped connection, a release without the app yet, no network); the
// engine tries again by itself, each time from where the partial file ends, up to AUTO_RETRIES times in a row without progress. Asking again
// (the page, the app) still starts it once the wait is over.
const RETRY_MS = 60 * 1000;
const AUTO_RETRIES = 30;
const TIMEOUT_MS = 60 * 1000;
const MAX_REDIRECTS = 5;
// GitHub answers a release asset with a redirect to its storage; nothing else is followed.
const ASSET_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// The partial download, and next to it what it belongs to ({ version, size, sha256, validator }): a part is resumed only for the same release file.
const PART = `${APK}.part`;
const PART_INFO = `${APK}.part.json`;
// Failures after which the partial file is worthless (it does not add up to the release's file): it is deleted, the next attempt starts over.
const DISCARD_CODES = new Set(['ANDROID_APP_FETCH_SIZE', 'ANDROID_APP_FETCH_HASH', 'ANDROID_APP_FETCH_RANGE']);

function compareVersions(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

// { version, size, built_at, sha256 } of the app in one folder, or null.
function readFolder(dir) {
  let meta;
  let stat;
  try {
    meta = JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8'));
    stat = fs.statSync(path.join(dir, APK));
  } catch { return null; }
  if (!meta || typeof meta !== 'object' || !VERSION.test(String(meta.version || '')) || !stat.isFile() || stat.size <= 0 || meta.size !== stat.size) {
    return null;
  }
  return {
    version: meta.version,
    size: stat.size,
    built_at: typeof meta.built_at === 'string' && !Number.isNaN(Date.parse(meta.built_at)) ? meta.built_at : null,
    sha256: SHA256.test(String(meta.sha256 || '')) ? meta.sha256 : null,
  };
}

const assetUrl = (repository, version, name) => `https://github.com/${repository}/releases/download/v${version}/${name}`;

// The GitHub Release page of a version, for a person who has to get the app by hand (the app's "Open the release page"); null when no repository
// is configured or the version is not X.Y.Z (the same repository check as the fetch, and no "." or ".." part, which would leave the repository).
const releaseUrl = (repository, version) => (
  REPOSITORY.test(String(repository || '')) && !String(repository).split('/').some(part => /^\.+$/.test(part)) && VERSION.test(String(version || ''))
    ? `https://github.com/${repository}/releases/tag/v${version}` : null
);

function checkedUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !ASSET_HOSTS.has(url.hostname) || url.username || url.password) throw new Error('ANDROID_APP_FETCH_HOST');
  return url;
}

// GET over HTTPS with GitHub's redirects; `onBody(res)` reads the answer. `headers` go to every hop (a Range survives the redirect to the storage);
// `statuses`: the answers given to `onBody`, any other is an error. Rejects with an error code.
function get(urlValue, onBody, { headers = {}, statuses = [200] } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = checkedUrl(urlValue); } catch (error) { reject(error); return; }
    const req = https.get(url, { headers: { 'User-Agent': 't-agent-android-app', Accept: 'application/octet-stream', ...headers }, timeout: TIMEOUT_MS, ...githubRequestOptions() }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        if (!res.headers.location || redirects >= MAX_REDIRECTS) { reject(new Error('ANDROID_APP_FETCH_REDIRECT')); return; }
        resolve(get(new URL(res.headers.location, url).toString(), onBody, { headers, statuses }, redirects + 1));
        return;
      }
      if (!statuses.includes(res.statusCode)) {
        res.resume();
        reject(new Error(res.statusCode === 404 ? 'ANDROID_APP_NOT_RELEASED' : `ANDROID_APP_FETCH_HTTP_${res.statusCode}`));
        return;
      }
      onBody(res, req).then(resolve, reject);
    });
    req.on('timeout', () => req.destroy(new Error('ANDROID_APP_FETCH_TIMEOUT')));
    req.on('error', error => reject(/^[A-Z0-9_]+$/.test(String(error && error.message)) ? error : new Error('ANDROID_APP_FETCH_FAILED')));
  });
}

// The release's description of its app: { version, version_code, built_at, size, sha256 }, checked.
function fetchMeta(open, version) {
  return open(`t-agent-${version}.json`, res => new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    res.on('data', chunk => {
      length += chunk.length;
      if (length > MAX_META_BYTES) { res.destroy(); reject(new Error('ANDROID_APP_FETCH_META')); return; }
      chunks.push(chunk);
    });
    res.on('error', () => reject(new Error('ANDROID_APP_FETCH_FAILED')));
    res.on('end', () => {
      let meta;
      try { meta = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { reject(new Error('ANDROID_APP_FETCH_META')); return; }
      if (!meta || meta.version !== version || !Number.isInteger(meta.size) || meta.size <= 0 || meta.size > MAX_APK_BYTES || !SHA256.test(String(meta.sha256 || ''))) {
        reject(new Error('ANDROID_APP_FETCH_META'));
        return;
      }
      resolve(meta);
    });
  }));
}

function dropPart(dir) {
  fs.rmSync(path.join(dir, PART), { force: true });
  fs.rmSync(path.join(dir, PART_INFO), { force: true });
}

// The partial file kept from an earlier attempt: its length and its record, when it belongs to this release file (same version, size and hash)
// and is not longer than it; otherwise it is deleted and the fetch starts from nothing. The record is written before any byte. The part is always a
// prefix of the release file, whether a delta or a whole download wrote it, so either may continue it; `mode: 'full'` records that a delta of this
// file failed its check once, so it is not tried again.
function preparePart(dir, version, meta) {
  let info = null;
  try { info = JSON.parse(fs.readFileSync(path.join(dir, PART_INFO), 'utf8')); } catch { info = null; }
  let have = 0;
  try { have = fs.statSync(path.join(dir, PART)).size; } catch { have = 0; }
  const same = Boolean(info && info.version === version && info.size === meta.size && info.sha256 === meta.sha256);
  if (!same || have > meta.size) {
    dropPart(dir);
    have = 0;
  }
  const record = {
    version, size: meta.size, sha256: meta.sha256,
    validator: same && have > 0 && typeof info.validator === 'string' ? info.validator : null,
    mode: same && info.mode === 'full' ? 'full' : null,
  };
  fs.writeFileSync(path.join(dir, PART_INFO), `${JSON.stringify(record)}\n`);
  return { have, record };
}

// The storage's validator of the file for If-Range: a strong ETag, else Last-Modified, else null.
function validatorOf(headers) {
  const etag = String(headers.etag || '');
  if (etag && !etag.startsWith('W/')) return etag;
  return headers['last-modified'] ? String(headers['last-modified']) : null;
}

// One request for the APK into the part: from byte `have` on (Range, with If-Range when the validator is known) or the whole file. Resolves
// 'done' when the part holds `meta.size` bytes, 'restart' when the answer does not continue the part (416, a range that starts elsewhere).
// A broken-off answer rejects and leaves what was written for the next attempt.
function fetchApkPart({ getApk, dir, meta, have, record, onProgress }) {
  const headers = {};
  if (have > 0) {
    headers.Range = `bytes=${have}-`;
    if (record.validator) headers['If-Range'] = record.validator;
  }
  return getApk(res => new Promise((resolve, reject) => {
    if (res.statusCode === 416) { res.resume(); resolve('restart'); return; }
    let start = 0;
    if (res.statusCode === 206) {
      const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(String(res.headers['content-range'] || ''));
      if (!range || Number(range[1]) !== have) { res.resume(); resolve('restart'); return; }
      if (range[3] !== '*' && Number(range[3]) !== meta.size) { res.resume(); reject(new Error('ANDROID_APP_FETCH_SIZE')); return; }
      start = have;
    } else if (res.headers['content-length'] !== undefined && Number(res.headers['content-length']) !== meta.size) {
      res.resume();
      reject(new Error('ANDROID_APP_FETCH_SIZE'));
      return;
    }
    // A 200 is the whole file again (a server that ignores Range, a file that changed): the part starts over, with the new validator.
    const validator = validatorOf(res.headers);
    if (start === 0 || validator) {
      record.validator = validator;
      fs.writeFileSync(path.join(dir, PART_INFO), `${JSON.stringify(record)}\n`);
    }
    const out = fs.createWriteStream(path.join(dir, PART), { flags: start ? 'a' : 'w', mode: 0o644 });
    const closed = new Promise(done => out.once('close', done));
    let received = start;
    let ended = false;
    let failed = false;
    onProgress(received, meta.size, meta.size);
    // Ends the write (what came is kept) and rejects once the file is closed, so the next attempt sees every byte.
    const fail = code => {
      if (failed) return;
      failed = true;
      res.unpipe(out);
      res.destroy();
      out.end();
      closed.then(() => reject(new Error(code)));
    };
    res.on('data', chunk => {
      received += chunk.length;
      if (received > meta.size) { fail('ANDROID_APP_FETCH_SIZE'); return; }
      onProgress(received, meta.size, meta.size);
    });
    res.on('end', () => { ended = true; });
    res.on('error', () => fail('ANDROID_APP_FETCH_FAILED'));
    res.on('close', () => { if (!ended) fail('ANDROID_APP_FETCH_FAILED'); });
    out.on('error', () => fail('ANDROID_APP_FETCH_WRITE'));
    out.on('finish', () => {
      if (failed) return;
      // An answer that ended early without an error (no length to check against) is a break too: the next attempt asks for the rest.
      if (received !== meta.size) { fail('ANDROID_APP_FETCH_FAILED'); return; }
      closed.then(() => resolve('done'));
    });
    res.pipe(out);
  }), { headers, statuses: [200, 206, 416] });
}

// One request for the bytes [start, end) of the release file: a 206 with exactly that Content-Range of a file of `meta.size` bytes. A server that
// answers anything else (a 200 that ignores Range, a file that changed under If-Range, another range or total) refuses the delta. `onChunk(chunk)`
// receives the body (and may return a promise); the body must be exactly end - start bytes, else the fetch broke off (ANDROID_APP_FETCH_FAILED).
function fetchRange({ getApk, meta, record, start, end, onChunk }) {
  const headers = { Range: `bytes=${start}-${end - 1}` };
  if (record.validator) headers['If-Range'] = record.validator;
  return getApk(async res => {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(res.headers['content-range'] || ''));
    if (res.statusCode !== 206 || !range || Number(range[1]) !== start || Number(range[2]) !== end - 1 || Number(range[3]) !== meta.size) {
      res.resume();
      throw new apkDelta.DeltaRefused(`range answer ${res.statusCode}`);
    }
    const validator = validatorOf(res.headers);
    if (!record.validator && validator) record.validator = validator;
    let received = 0;
    try {
      for await (const chunk of res) {
        received += chunk.length;
        if (received > end - start) throw new Error('ANDROID_APP_FETCH_SIZE');
        await onChunk(chunk);
      }
    } catch (error) {
      res.destroy();
      throw /^[A-Z0-9_]+$/.test(String(error && error.message)) ? error : new Error('ANDROID_APP_FETCH_FAILED');
    }
    if (received !== end - start) throw new Error('ANDROID_APP_FETCH_FAILED');
  }, { headers, statuses: [200, 206, 416] });
}

// The bytes [start, end) of the release file as a Buffer (the end record, the central directory, a local header: small, capped by apk-delta).
async function rangeBuffer(args) {
  const chunks = [];
  await fetchRange({ ...args, onChunk: chunk => { chunks.push(chunk); } });
  return Buffer.concat(chunks);
}

// The delta fetch ("Delta updates" in docs/design/android-app-delta.md): plans the release file against `base` (an older APK this engine holds), then
// writes the part from byte `have` on, in file order: the reused spans copied from `base`, the rest fetched by Range. Resolves 'done' when the part
// holds the whole file (the caller checks its hash), 'refused' when the delta cannot be used (the part, a valid prefix, stays for the whole download).
// A fetch that breaks off rejects and keeps the part. `onProgress(received, total, size)` counts the bytes fetched of those to fetch.
async function fetchDelta({ getApk, dir, meta, have, record, base, onProgress }) {
  let plan;
  try {
    plan = await apkDelta.planRemote({ size: meta.size, oldFile: base, range: (start, end) => rangeBuffer({ getApk, meta, record, start, end }) });
  } catch (error) {
    // A failure of the fetch itself (a break, a timeout, an HTTP error) is tried again later; anything else (the older app cannot be read, a layout
    // the delta does not take) means the whole file.
    if (!(error instanceof apkDelta.DeltaRefused) && /^ANDROID_APP_(FETCH|NOT)_/.test(String(error && error.message))) throw error;
    return 'refused';
  }
  fs.writeFileSync(path.join(dir, PART_INFO), `${JSON.stringify(record)}\n`);
  const total = plan.fetch;
  let received = total - apkDelta.remoteBytes(plan.segments, have);
  onProgress(received, total, meta.size);
  const out = await fsp.open(path.join(dir, PART), 'a');
  let source = null;
  try {
    const write = async chunk => {
      try { await out.write(chunk); } catch { throw new Error('ANDROID_APP_FETCH_WRITE'); }
    };
    for (const segment of plan.segments) {
      if (segment.end <= have) continue;
      const start = Math.max(segment.start, have);
      if (segment.from === undefined) {
        try {
          await fetchRange({ getApk, meta, record, start, end: segment.end, onChunk: async chunk => {
            await write(chunk);
            received += chunk.length;
            onProgress(received, total, meta.size);
          } });
        } catch (error) {
          if (error instanceof apkDelta.DeltaRefused) return 'refused';
          throw error;
        }
      } else {
        source ||= await fsp.open(base, 'r');
        const buffer = Buffer.alloc(1024 * 1024);
        for (let at = start; at < segment.end;) {
          const length = Math.min(buffer.length, segment.end - at);
          const { bytesRead } = await source.read(buffer, 0, length, segment.from + (at - segment.start));
          if (bytesRead !== length) return 'refused';
          await write(buffer.subarray(0, length));
          at += length;
        }
      }
      have = segment.end;
    }
  } finally {
    await out.close();
    if (source) await source.close();
  }
  return 'done';
}

function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('error', () => reject(new Error('ANDROID_APP_FETCH_WRITE')))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

// Downloads one version into `dir`: the description first (kept in memory), then the APK into a part that a later attempt resumes, checked by
// size and SHA-256 as a whole; only then is the APK renamed into place and the description written last, so a half-written fetch is never offered.
// `base`: an older APK this engine holds (the one it offers now); with it the unchanged large entries are copied from it and only the rest is
// fetched (a delta); a delta that is refused continues as a whole download, and one that fails its check is fetched again whole, once.
// `onProgress(received, total, size)` follows the bytes fetched of those to fetch (`size`: the whole APK).
// `open(name, onBody, { headers, statuses })`: the GET of one asset of the version (default: GitHub's download address).
async function fetchRelease({ repository, version, dir, base = null, onProgress = () => {}, open = null }) {
  if (!REPOSITORY.test(String(repository || ''))) throw new Error('ANDROID_APP_FETCH_REPOSITORY');
  const asset = open || ((name, onBody, options) => get(assetUrl(repository, version, name), onBody, options));
  const meta = await fetchMeta(asset, version);
  fs.mkdirSync(dir, { recursive: true });
  const part = path.join(dir, PART);
  const getApk = (onBody, options) => asset(`t-agent-${version}.apk`, onBody, options);
  try {
    let { have, record } = preparePart(dir, version, meta);
    if (base && record.mode !== 'full' && have < meta.size) {
      const outcome = await fetchDelta({ getApk, dir, meta, have, record, base, onProgress });
      try { have = fs.statSync(part).size; } catch { have = 0; }
      if (outcome === 'done') {
        if (have === meta.size && await fileSha256(part) === meta.sha256) return finishRelease(dir, version, meta);
        // The rebuilt file is not the release's: fetched whole, once (the record says so if this attempt breaks off).
        dropPart(dir);
        ({ have, record } = preparePart(dir, version, meta));
      }
      record.mode = 'full';
      fs.writeFileSync(path.join(dir, PART_INFO), `${JSON.stringify(record)}\n`);
    }
    onProgress(have, meta.size, meta.size);
    for (let round = 0; have < meta.size; round += 1) {
      if (await fetchApkPart({ getApk, dir, meta, have, record, onProgress }) === 'done') break;
      // The answer did not continue the part: once more from nothing.
      if (round > 0) throw new Error('ANDROID_APP_FETCH_RANGE');
      dropPart(dir);
      ({ have, record } = preparePart(dir, version, meta));
      record.mode = 'full';
      fs.writeFileSync(path.join(dir, PART_INFO), `${JSON.stringify(record)}\n`);
    }
    if (fs.statSync(part).size !== meta.size) throw new Error('ANDROID_APP_FETCH_SIZE');
    if (await fileSha256(part) !== meta.sha256) throw new Error('ANDROID_APP_FETCH_HASH');
  } catch (error) {
    if (DISCARD_CODES.has(String(error && error.message))) dropPart(dir);
    throw error;
  }
  return finishRelease(dir, version, meta);
}

// The checked part becomes the offered app: renamed into place (replacing the older app only now), the record removed, the description written last.
function finishRelease(dir, version, meta) {
  fs.renameSync(path.join(dir, PART), path.join(dir, APK));
  fs.rmSync(path.join(dir, PART_INFO), { force: true });
  const description = { version, version_code: meta.version_code, built_at: meta.built_at, size: meta.size, sha256: meta.sha256, fetched_at: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, META), `${JSON.stringify(description, null, 2)}\n`);
}

const laterTimer = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  if (timer.unref) timer.unref();
  return () => clearTimeout(timer);
};

// The `open` of fetchRelease through services/release-asset.js (own release store, main engine, GitHub), with the error codes of `get`.
function assetOpener(assets, repository, version) {
  return async (name, onBody, { headers = {}, statuses = [200] } = {}) => {
    let res;
    try { res = await assets.open({ repository, version, name, headers }); }
    catch (error) { throw new Error(error && error.message === 'REMOTE_TIMEOUT' ? 'ANDROID_APP_FETCH_TIMEOUT' : 'ANDROID_APP_FETCH_FAILED'); }
    if (!statuses.includes(res.statusCode)) {
      res.resume();
      throw new Error(res.statusCode === 404 ? 'ANDROID_APP_NOT_RELEASED' : `ANDROID_APP_FETCH_HTTP_${res.statusCode}`);
    }
    return onBody(res);
  };
}

// `dir`: the build folder. `cacheDir`: where fetched apps are kept (null: never fetch). `version()`: this engine's version. `fetch`: the downloader
// (a test passes its own). `now()`: the clock of the retry wait. `later(fn, ms)`: runs the automatic retry, answers a cancel function.
// `ready(version)`: told once per version that a newer app is ready for the phones (the event `app-update`, services/engine-events.js).
function createAndroidApk({ dir = DEFAULT_DIR, cacheDir = null, version = () => null, repository = '', fetch = fetchRelease, now = Date.now, later = laterTimer, ready = () => {} } = {}) {
  // failed: { version, at, code }; progress: { received, total } of the running fetch; stalls: failed attempts in a row that added no byte;
  // announced: the version `ready` was last told about.
  const state = { running: null, failed: null, progress: null, cancelRetry: null, stalls: 0, announced: null };

  // Tells `ready` about the offered app, once per version (and never an older one than told before).
  function announce(app) {
    if (!app || !VERSION.test(String(app.version))) return false;
    if (state.announced && compareVersions(app.version, state.announced) <= 0) return false;
    state.announced = app.version;
    try { ready(app.version); } catch { /* an event that cannot be made does not stop the offer */ }
    return true;
  }

  // Starts fetching this engine's version when no folder has it (one at a time; a failed version waits RETRY_MS, unless `due`: the automatic
  // retry). Returns the running promise.
  function refresh(best, due = false) {
    if (!cacheDir) return null;
    let wanted;
    try { wanted = version(); } catch { wanted = null; }
    if (!VERSION.test(String(wanted || ''))) return null;
    if (best && compareVersions(best.version, wanted) >= 0) return null;
    if (state.running) return state.running;
    if (!due && state.failed && state.failed.version === wanted && now() - state.failed.at < RETRY_MS) return null;
    if (state.cancelRetry) { state.cancelRetry(); state.cancelRetry = null; }
    let first = null;
    const onProgress = (received, total, size = total) => {
      if (first === null) first = received;
      state.progress = { received, total, size };
    };
    state.running = Promise.resolve()
      .then(() => fetch({ repository, version: wanted, dir: cacheDir, base: best && best.file ? best.file : null, onProgress }))
      .then(() => { state.failed = null; state.stalls = 0; announce(current()); }, error => {
        const code = String(error && error.message || '');
        state.failed = { version: wanted, at: now(), code: /^[A-Z0-9_]+$/.test(code) ? code : 'ANDROID_APP_FETCH_FAILED' };
        state.stalls = state.progress && first !== null && state.progress.received > first ? 0 : state.stalls + 1;
        if (state.stalls <= AUTO_RETRIES) {
          state.cancelRetry = later(() => { state.cancelRetry = null; refresh(current(), true); }, RETRY_MS);
        }
      })
      .finally(() => { state.running = null; state.progress = null; });
    return state.running;
  }

  // The app to offer: { version, size, built_at, sha256, source, file } or null.
  function current() {
    const built = readFolder(dir);
    const fetched = cacheDir ? readFolder(cacheDir) : null;
    if (built && (!fetched || compareVersions(built.version, fetched.version) >= 0)) return { ...built, source: 'build', file: path.join(dir, APK) };
    if (fetched) return { ...fetched, source: 'github', file: path.join(cacheDir, APK) };
    return null;
  }

  // { available: true, version, size, built_at, sha256, file_name, source, release_url } or { available: false, release_url }; `fetching` while this
  // engine's version is being fetched (with `fetch_received` and `fetch_total`, the bytes fetched of those to fetch, once known, and `fetch_size`, the
  // whole APK, when a delta fetches less than that), `fetch_error` (a code) after
  // it failed. `release_url`: the GitHub Release page of this engine's version, or null. Asking starts the fetch when the offered app is older
  // than the engine.
  function info() {
    const app = current();
    refresh(app);
    let engineVersion;
    try { engineVersion = version(); } catch { engineVersion = null; }
    const release_url = releaseUrl(repository, engineVersion);
    const answer = app
      ? { available: true, version: app.version, size: app.size, built_at: app.built_at, sha256: app.sha256, file_name: `t-agent-${app.version}.apk`, source: app.source, release_url }
      : { available: false, release_url };
    if (state.running) {
      answer.fetching = true;
      if (state.progress && state.progress.total > 0) {
        answer.fetch_received = state.progress.received;
        answer.fetch_total = state.progress.total;
        // A delta fetches only the changed parts: the whole app's size beside the bytes to fetch.
        if (state.progress.size > state.progress.total) answer.fetch_size = state.progress.size;
      }
    } else if (state.failed) answer.fetch_error = state.failed.code;
    return answer;
  }

  // A poll of the Android app (routes/android-notices.js) with the app's version: an app older than the offered one gets the event `app-update` (once
  // per version and engine process: the app checks, and finds it); an app older than this engine starts the fetch of the engine's version (as asking
  // does), whose success makes the event. An app that is current costs one read of the two small descriptions.
  function appPolled(appVersion) {
    if (!VERSION.test(String(appVersion || ''))) return;
    const app = current();
    if (app && compareVersions(app.version, appVersion) > 0) announce(app);
    let wanted;
    try { wanted = version(); } catch { wanted = null; }
    if (VERSION.test(String(wanted || '')) && compareVersions(wanted, appVersion) > 0) refresh(app);
  }

  return { info, current, appPolled, refresh: () => refresh(current()), dir, cacheDir, get apkPath() { return path.join(dir, APK); } };
}

// The engine's own instance: the build folder of the install, and fetches from the update repository into the data folder, unless the update
// check is turned off (UPDATE_CHECK_ENABLED=false, as the test servers run) or this is a test process.
function defaultAndroidApk() {
  const config = require('../config');
  const dataHome = require('../lib/data-home');
  let cacheDir = null;
  if (config.updateCheckEnabled && !dataHome.runningTests()) {
    try { cacheDir = path.join(dataHome.paths().root, 'android-app'); } catch { cacheDir = null; }
  }
  return createAndroidApk({
    cacheDir,
    repository: config.updateRepository,
    fetch: args => fetchRelease({ ...args, open: assetOpener(require('./release-asset').sharedReleaseAssets(), args.repository, args.version) }),
    version: () => androidVersion(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'VERSION.json'), 'utf8'))),
    ready: appVersion => require('./engine-events').emit('app-update', { data: { version: appVersion } }),
  });
}

let shared = null;
const sharedAndroidApk = () => (shared ||= defaultAndroidApk());
// Tests point the shared instance at their own folder.
const setSharedAndroidApk = value => { shared = value; };

module.exports = {
  createAndroidApk, sharedAndroidApk, setSharedAndroidApk, fetchRelease, assetOpener, compareVersions, assetUrl, releaseUrl, checkedUrl, get,
  APK, META, PART, PART_INFO, DEFAULT_DIR, RETRY_MS, AUTO_RETRIES, ASSET_HOSTS,
};
