// The Android app this engine offers ("Getting the app" in docs/design/android-app.md), from one of two places:
// - build: `npm run build:android` (scripts/android-app/build.js) writes apps/android/dist/t-agent.apk and t-agent.json ({ version, version_code,
//   built_at, size, sha256 }) in the install folder;
// - github: the release assets t-agent-<version>.apk and t-agent-<version>.json that scripts/release-publish.js uploads to the GitHub Release of
//   each version, fetched by this engine into its data folder (<data>/android-app/) when it has no app of its own version.
// The newer of the two is offered (the page's "Download the app" in Settings › Apps › Android app, and the app's own update check), so an engine
// that cannot build (no JDK or Android SDK, such as K01) still offers the app of its version, and every engine updates the phone after its own
// update. A file whose size differs from its description (one still being written) counts as no app. The fetch checks the size and the SHA-256 of
// the release's description; Android itself refuses an update signed with another key.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');

const DEFAULT_DIR = path.join(__dirname, '..', 'apps', 'android', 'dist');
const APK = 't-agent.apk';
const META = 't-agent.json';
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_APK_BYTES = 64 * 1024 * 1024;
const MAX_META_BYTES = 64 * 1024;
// After a failed fetch the same version is tried again only after this long (a release without the app, no network).
const RETRY_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 60 * 1000;
const MAX_REDIRECTS = 5;
// GitHub answers a release asset with a redirect to its storage; nothing else is followed.
const ASSET_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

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

// GET over HTTPS with GitHub's redirects; `onBody(res)` reads the answer. Rejects with an error code.
function get(urlValue, onBody, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = checkedUrl(urlValue); } catch (error) { reject(error); return; }
    const req = https.get(url, { headers: { 'User-Agent': 't-agent-android-app', Accept: 'application/octet-stream' }, timeout: TIMEOUT_MS }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        if (!res.headers.location || redirects >= MAX_REDIRECTS) { reject(new Error('ANDROID_APP_FETCH_REDIRECT')); return; }
        resolve(get(new URL(res.headers.location, url).toString(), onBody, redirects + 1));
        return;
      }
      if (res.statusCode !== 200) {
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
function fetchMeta(repository, version) {
  return get(assetUrl(repository, version, `t-agent-${version}.json`), res => new Promise((resolve, reject) => {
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

// Streams the APK to `file`, checking its size and hash against the description.
function fetchApk(repository, version, meta, file) {
  return get(assetUrl(repository, version, `t-agent-${version}.apk`), res => new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(file, { mode: 0o644 });
    let length = 0;
    let failed = false;
    const fail = code => {
      if (failed) return;
      failed = true;
      res.destroy();
      out.destroy();
      reject(new Error(code));
    };
    res.on('data', chunk => {
      length += chunk.length;
      if (length > meta.size) { fail('ANDROID_APP_FETCH_SIZE'); return; }
      hash.update(chunk);
    });
    res.on('error', () => fail('ANDROID_APP_FETCH_FAILED'));
    out.on('error', () => fail('ANDROID_APP_FETCH_WRITE'));
    out.on('finish', () => {
      if (failed) return;
      if (length !== meta.size) { fail('ANDROID_APP_FETCH_SIZE'); return; }
      if (hash.digest('hex') !== meta.sha256) { fail('ANDROID_APP_FETCH_HASH'); return; }
      resolve();
    });
    res.pipe(out);
  }));
}

// Downloads one version into `dir` (the APK first, its description last, so a half-written fetch is never offered).
async function fetchRelease({ repository, version, dir }) {
  if (!REPOSITORY.test(String(repository || ''))) throw new Error('ANDROID_APP_FETCH_REPOSITORY');
  const meta = await fetchMeta(repository, version);
  fs.mkdirSync(dir, { recursive: true });
  const part = path.join(dir, `${APK}.part`);
  try {
    await fetchApk(repository, version, meta, part);
    fs.renameSync(part, path.join(dir, APK));
  } finally {
    fs.rmSync(part, { force: true });
  }
  const description = { version, version_code: meta.version_code, built_at: meta.built_at, size: meta.size, sha256: meta.sha256, fetched_at: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, META), `${JSON.stringify(description, null, 2)}\n`);
}

// `dir`: the build folder. `cacheDir`: where fetched apps are kept (null: never fetch). `version()`: this engine's version. `fetch`: the downloader
// (a test passes its own). `now()`: the clock of the retry wait.
function createAndroidApk({ dir = DEFAULT_DIR, cacheDir = null, version = () => null, repository = '', fetch = fetchRelease, now = Date.now } = {}) {
  const state = { running: null, failed: null }; // failed: { version, at, code }

  // Starts fetching this engine's version when no folder has it (one at a time; a failed version waits RETRY_MS). Returns the running promise.
  function refresh(best) {
    if (!cacheDir) return null;
    let wanted;
    try { wanted = version(); } catch { wanted = null; }
    if (!VERSION.test(String(wanted || ''))) return null;
    if (best && compareVersions(best.version, wanted) >= 0) return null;
    if (state.running) return state.running;
    if (state.failed && state.failed.version === wanted && now() - state.failed.at < RETRY_MS) return null;
    state.running = Promise.resolve()
      .then(() => fetch({ repository, version: wanted, dir: cacheDir }))
      .then(() => { state.failed = null; }, error => {
        const code = String(error && error.message || '');
        state.failed = { version: wanted, at: now(), code: /^[A-Z0-9_]+$/.test(code) ? code : 'ANDROID_APP_FETCH_FAILED' };
      })
      .finally(() => { state.running = null; });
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
  // engine's version is being fetched, `fetch_error` (a code) after it failed. `release_url`: the GitHub Release page of this engine's version, or
  // null. Asking starts the fetch when the offered app is older than the engine.
  function info() {
    const app = current();
    refresh(app);
    let engineVersion;
    try { engineVersion = version(); } catch { engineVersion = null; }
    const release_url = releaseUrl(repository, engineVersion);
    const answer = app
      ? { available: true, version: app.version, size: app.size, built_at: app.built_at, sha256: app.sha256, file_name: `t-agent-${app.version}.apk`, source: app.source, release_url }
      : { available: false, release_url };
    if (state.running) answer.fetching = true;
    else if (state.failed) answer.fetch_error = state.failed.code;
    return answer;
  }

  return { info, current, refresh: () => refresh(current()), dir, cacheDir, get apkPath() { return path.join(dir, APK); } };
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
    version: () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'VERSION.json'), 'utf8')).app_version,
  });
}

let shared = null;
const sharedAndroidApk = () => (shared ||= defaultAndroidApk());
// Tests point the shared instance at their own folder.
const setSharedAndroidApk = value => { shared = value; };

module.exports = {
  createAndroidApk, sharedAndroidApk, setSharedAndroidApk, fetchRelease, compareVersions, assetUrl, releaseUrl, checkedUrl,
  APK, META, DEFAULT_DIR, RETRY_MS, ASSET_HOSTS,
};
