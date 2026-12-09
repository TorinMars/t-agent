#!/usr/bin/env node
// Fetches the VPN core of the Android app: the official prebuilt mihomo executable for android arm64 (apps/android/mihomo.json pins its version, address and
// SHA-256), checks it and puts it where the Gradle build packs it:
//   apps/android/app/src/main/jniLibs/arm64-v8a/libmihomo.so       the executable, unmodified (named lib*.so so Android installs it into nativeLibraryDir, executable)
//   apps/android/app/src/main/assets/licenses/mihomo-GPL-3.0.txt    the licence text of that tag, shown in the app (Open source notices)
//   apps/android/app/src/main/assets/licenses/mihomo.json           what is bundled: name, version, licence, the source address and its archive
// Neither is committed (apps/android/.gitignore). The download is cached in apps/android/.cache/ and checked twice (the .gz and the executable); a mismatch
// refuses and deletes the cached file. Run by Gradle before the native libraries are merged (apps/android/app/build.gradle.kts) and usable by hand:
//   node scripts/android-app/fetch-mihomo.js [--check]     --check only says whether the files are in place
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const zlib = require('node:zlib');

const APP_DIR = path.join(__dirname, '..', '..', 'apps', 'android');
const MANIFEST = path.join(APP_DIR, 'mihomo.json');
const LIB = path.join(APP_DIR, 'app', 'src', 'main', 'jniLibs', 'arm64-v8a', 'libmihomo.so');
const LICENSES = path.join(APP_DIR, 'app', 'src', 'main', 'assets', 'licenses');
const CACHE = path.join(APP_DIR, '.cache');
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 120_000;
const MAX_BYTES = 200 * 1024 * 1024;

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function readManifest(file = MANIFEST) {
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const key of ['version', 'url', 'gz_sha256', 'binary_sha256', 'source_url', 'source_archive_url', 'license_url', 'license_sha256']) {
    if (typeof manifest[key] !== 'string' || !manifest[key]) throw new Error(`mihomo.json has no ${key}`);
  }
  for (const key of ['gz_sha256', 'binary_sha256', 'license_sha256']) if (!/^[0-9a-f]{64}$/.test(manifest[key])) throw new Error(`mihomo.json: ${key} is not a SHA-256`);
  for (const key of ['url', 'license_url']) if (!manifest[key].startsWith('https://')) throw new Error(`mihomo.json: ${key} must be https`);
  return manifest;
}

// GET over https with redirects; resolves the body. Only https is followed.
function download(address, { redirects = MAX_REDIRECTS, get = https.get } = {}) {
  return new Promise((resolve, reject) => {
    const request = get(address, { headers: { 'User-Agent': 'tagent-android-build' } }, response => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        if (redirects <= 0) return reject(new Error('too many redirects'));
        const next = new URL(response.headers.location, address).toString();
        if (!next.startsWith('https://')) return reject(new Error('redirect to a non-https address'));
        return resolve(download(next, { redirects: redirects - 1, get }));
      }
      if (status !== 200) { response.resume(); return reject(new Error(`${address} answered ${status}`)); }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size > MAX_BYTES) { request.destroy(new Error('too large')); } else chunks.push(chunk); });
      response.on('end', () => resolve(Buffer.concat(chunks)));
      response.on('error', reject);
      return undefined;
    });
    request.setTimeout(TIMEOUT_MS, () => request.destroy(new Error('timed out')));
    request.on('error', reject);
  });
}

const PLACES = { lib: LIB, licenses: LICENSES, cache: CACHE };

// The files are in place and match the manifest.
function inPlace(manifest, places = PLACES) {
  try {
    if (sha256(fs.readFileSync(places.lib)) !== manifest.binary_sha256) return false;
    if (sha256(fs.readFileSync(path.join(places.licenses, 'mihomo-GPL-3.0.txt'))) !== manifest.license_sha256) return false;
    const info = JSON.parse(fs.readFileSync(path.join(places.licenses, 'mihomo.json'), 'utf8'));
    return info.version === manifest.version;
  } catch { return false; }
}

// Fetches a pinned file (from the cache when it matches), or throws with the mismatch named.
async function pinned(address, expected, cacheName, fetcher, cache) {
  const cached = path.join(cache, cacheName);
  try {
    const bytes = fs.readFileSync(cached);
    if (sha256(bytes) === expected) return bytes;
    fs.rmSync(cached, { force: true });
  } catch { /* not cached */ }
  const bytes = await fetcher(address);
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`SHA-256 mismatch for ${address}: expected ${expected}, got ${actual}. Refusing to use it.`);
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(cached, bytes);
  return bytes;
}

async function fetchMihomo({ manifest = readManifest(), fetcher = download, places = PLACES } = {}) {
  if (inPlace(manifest, places)) return { fetched: false, manifest };
  const gz = await pinned(manifest.url, manifest.gz_sha256, `mihomo-${manifest.version}.gz`, fetcher, places.cache);
  const binary = zlib.gunzipSync(gz, { maxOutputLength: MAX_BYTES });
  if (sha256(binary) !== manifest.binary_sha256) throw new Error('SHA-256 mismatch for the unpacked mihomo executable. Refusing to use it.');
  if (binary.length < 1024 || binary.readUInt32BE(0) !== 0x7f454c46) throw new Error('the unpacked mihomo file is not an ELF executable');
  const license = await pinned(manifest.license_url, manifest.license_sha256, `mihomo-${manifest.version}-LICENSE.txt`, fetcher, places.cache);
  fs.mkdirSync(path.dirname(places.lib), { recursive: true });
  fs.mkdirSync(places.licenses, { recursive: true });
  fs.writeFileSync(places.lib, binary, { mode: 0o755 });
  fs.writeFileSync(path.join(places.licenses, 'mihomo-GPL-3.0.txt'), license);
  fs.writeFileSync(path.join(places.licenses, 'mihomo.json'), `${JSON.stringify({
    name: manifest.name, version: manifest.version, license: manifest.license, source_url: manifest.source_url, source_archive_url: manifest.source_archive_url, modified: false,
  }, null, 2)}\n`);
  return { fetched: true, manifest };
}

async function main(argv = process.argv.slice(2)) {
  const manifest = readManifest();
  if (argv.includes('--check')) {
    console.log(inPlace(manifest) ? `mihomo ${manifest.version} is in place` : `mihomo ${manifest.version} is not in place`);
    process.exit(inPlace(manifest) ? 0 : 1);
  }
  const result = await fetchMihomo({ manifest });
  console.log(result.fetched ? `fetch-mihomo: mihomo ${manifest.version} fetched, verified and unpacked` : `fetch-mihomo: mihomo ${manifest.version} is in place`);
}

module.exports = { readManifest, download, fetchMihomo, inPlace, sha256, PLACES, LIB, LICENSES, MANIFEST };

if (require.main === module) main().catch(error => { console.error(`fetch-mihomo: ${error.message}`); process.exit(1); });
