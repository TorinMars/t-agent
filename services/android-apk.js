// The Android app this engine built ("Getting the app" in docs/design/android-app.md). `npm run build:android` (scripts/android-app/build.js)
// writes apps/android/dist/t-agent.apk and t-agent.json ({ version, version_code, built_at, size, sha256 }) in the install folder; the page offers
// the file for download in Settings › Info › Android app, so a phone gets the app from its own engine, without a store or a cable. Read only:
// nothing here builds. A file whose size differs from its description (a build that is still being written) counts as no app.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DIR = path.join(__dirname, '..', 'apps', 'android', 'dist');
const APK = 't-agent.apk';
const META = 't-agent.json';
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const SHA256 = /^[0-9a-f]{64}$/;

function createAndroidApk({ dir = DEFAULT_DIR } = {}) {
  const apkPath = path.join(dir, APK);
  // { available: true, version, size, built_at, sha256, file_name } or { available: false }.
  function info() {
    let meta;
    let stat;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8'));
      stat = fs.statSync(apkPath);
    } catch { return { available: false }; }
    if (!meta || typeof meta !== 'object' || !VERSION.test(String(meta.version || '')) || !stat.isFile() || stat.size <= 0 || meta.size !== stat.size) {
      return { available: false };
    }
    const builtAt = typeof meta.built_at === 'string' && !Number.isNaN(Date.parse(meta.built_at)) ? meta.built_at : null;
    return {
      available: true,
      version: meta.version,
      size: stat.size,
      built_at: builtAt,
      sha256: SHA256.test(String(meta.sha256 || '')) ? meta.sha256 : null,
      file_name: `t-agent-${meta.version}.apk`,
    };
  }
  return { info, apkPath, dir };
}

let shared = null;
const sharedAndroidApk = () => (shared ||= createAndroidApk());
// Tests point the shared instance at their own folder.
const setSharedAndroidApk = value => { shared = value; };

module.exports = { createAndroidApk, sharedAndroidApk, setSharedAndroidApk, APK, META, DEFAULT_DIR };
