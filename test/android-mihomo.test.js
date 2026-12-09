// The fetch of the VPN core (scripts/android-app/fetch-mihomo.js, "The core" in docs/design/android-vpn.md): the pinned official mihomo executable is downloaded,
// both SHA-256 values are checked, a mismatch refuses and leaves nothing in place, the cache is reused, and what is in place is not fetched again. The download is a
// stub here: no network, no real executable.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { readManifest, fetchMihomo, inPlace, sha256, MANIFEST } = require('../scripts/android-app/fetch-mihomo.js');

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function scene() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-mihomo-'));
  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), crypto.randomBytes(4096)]);
  const gz = zlib.gzipSync(elf);
  const license = Buffer.from('GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n');
  const manifest = {
    name: 'mihomo', version: 'v9.9.9', license: 'GPL-3.0', url: 'https://example.test/m.gz', gz_sha256: sha(gz), binary_sha256: sha(elf),
    source_url: 'https://example.test/src', source_archive_url: 'https://example.test/src.tar.gz', license_url: 'https://example.test/LICENSE', license_sha256: sha(license),
  };
  const places = { lib: path.join(dir, 'jni', 'arm64-v8a', 'libmihomo.so'), licenses: path.join(dir, 'assets', 'licenses'), cache: path.join(dir, 'cache') };
  const calls = [];
  const answers = { [manifest.url]: gz, [manifest.license_url]: license };
  const fetcher = async address => { calls.push(address); if (!answers[address]) throw new Error('no such address'); return answers[address]; };
  return { dir, elf, gz, license, manifest, places, calls, answers, fetcher, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the repository manifest is complete and points at the official release', () => {
  const manifest = readManifest(MANIFEST);
  assert.ok(manifest.url.startsWith('https://github.com/MetaCubeX/mihomo/releases/download/'));
  assert.ok(manifest.license_url.startsWith('https://raw.githubusercontent.com/MetaCubeX/mihomo/'));
  assert.throws(() => readManifest(path.join(__dirname, 'android-mihomo.test.js')), /./, 'not JSON');
});

test('a good download is verified, unpacked, and written with its notice', async () => {
  const s = scene();
  try {
    const result = await fetchMihomo({ manifest: s.manifest, fetcher: s.fetcher, places: s.places });
    assert.equal(result.fetched, true);
    assert.deepEqual(fs.readFileSync(s.places.lib), s.elf, 'the executable is the unpacked bytes, unchanged');
    assert.equal(fs.statSync(s.places.lib).mode & 0o111, 0o111, 'executable');
    assert.deepEqual(fs.readFileSync(path.join(s.places.licenses, 'mihomo-GPL-3.0.txt')), s.license);
    const notice = JSON.parse(fs.readFileSync(path.join(s.places.licenses, 'mihomo.json'), 'utf8'));
    assert.deepEqual(notice, { name: 'mihomo', version: 'v9.9.9', license: 'GPL-3.0', source_url: 'https://example.test/src', source_archive_url: 'https://example.test/src.tar.gz', modified: false });
    assert.equal(inPlace(s.manifest, s.places), true);
    // In place: nothing is fetched again.
    s.calls.length = 0;
    assert.equal((await fetchMihomo({ manifest: s.manifest, fetcher: s.fetcher, places: s.places })).fetched, false);
    assert.deepEqual(s.calls, []);
  } finally { s.done(); }
});

test('the cache is used, and a damaged cache is dropped and fetched again', async () => {
  const s = scene();
  try {
    await fetchMihomo({ manifest: s.manifest, fetcher: s.fetcher, places: s.places });
    fs.rmSync(s.places.lib);
    s.calls.length = 0;
    await fetchMihomo({ manifest: s.manifest, fetcher: s.fetcher, places: s.places });
    assert.deepEqual(s.calls, [], 'both files came from the cache');
    fs.rmSync(s.places.lib);
    fs.writeFileSync(path.join(s.places.cache, 'mihomo-v9.9.9.gz'), 'damaged');
    await fetchMihomo({ manifest: s.manifest, fetcher: s.fetcher, places: s.places });
    assert.deepEqual(s.calls, [s.manifest.url]);
    assert.equal(sha256(fs.readFileSync(s.places.lib)), s.manifest.binary_sha256);
  } finally { s.done(); }
});

test('a hash that does not match refuses and leaves nothing in place', async () => {
  for (const [name, change] of [
    ['the download', s => { s.answers[s.manifest.url] = zlib.gzipSync(Buffer.from('another file')); }],
    ['the unpacked executable', s => { s.manifest.binary_sha256 = '0'.repeat(64); }],
    ['the licence text', s => { s.answers[s.manifest.license_url] = Buffer.from('not the licence'); }],
  ]) {
    const s = scene();
    try {
      change(s);
      await assert.rejects(fetchMihomo({ manifest: s.manifest, fetcher: s.fetcher, places: s.places }), /SHA-256 mismatch|Refusing/, name);
      assert.equal(fs.existsSync(s.places.lib), false, `${name}: no executable`);
      assert.equal(fs.existsSync(path.join(s.places.licenses, 'mihomo-GPL-3.0.txt')), false, `${name}: no licence text`);
    } finally { s.done(); }
  }
});

test('a file that is not an executable is refused even when its hashes match', async () => {
  const s = scene();
  try {
    const text = Buffer.from('#!/bin/sh\n'.repeat(200));
    s.manifest.gz_sha256 = sha(zlib.gzipSync(text));
    s.manifest.binary_sha256 = sha(text);
    s.answers[s.manifest.url] = zlib.gzipSync(text);
    await assert.rejects(fetchMihomo({ manifest: s.manifest, fetcher: s.fetcher, places: s.places }), /not an ELF/);
    assert.equal(fs.existsSync(s.places.lib), false);
  } finally { s.done(); }
});

test('the core in a built APK must be byte for byte the pinned executable (scripts/android-app/build.js checkCoreInApk)', { skip: process.platform === 'win32' && 'zip and unzip are on macOS and Linux' }, () => {
  const { checkCoreInApk } = require('../scripts/android-app/build.js');
  const repoManifest = readManifest(MANIFEST);
  assert.match(repoManifest.url, /mihomo-linux-arm64-/, 'the linux build: the android build cannot start its tun in an app (docs/design/android-vpn.md "The core")');
  const s = scene();
  try {
    const elf = s.elf;
    const manifestFile = path.join(s.dir, 'mihomo.json');
    fs.writeFileSync(manifestFile, JSON.stringify({ ...s.manifest, abi: 'arm64-v8a' }));
    const tree = path.join(s.dir, 'apk');
    const apk = path.join(s.dir, 'app.apk');
    const pack = bytes => {
      fs.rmSync(tree, { recursive: true, force: true });
      fs.rmSync(apk, { force: true });
      fs.mkdirSync(path.join(tree, 'lib', 'arm64-v8a'), { recursive: true });
      if (bytes) fs.writeFileSync(path.join(tree, 'lib', 'arm64-v8a', 'libmihomo.so'), bytes);
      fs.writeFileSync(path.join(tree, 'classes.dex'), 'dex');
      const zip = require('node:child_process').spawnSync('zip', ['-qr', apk, '.'], { cwd: tree });
      assert.equal(zip.status, 0, 'zip is needed for this test');
    };
    pack(elf);
    assert.equal(checkCoreInApk(apk, { manifestFile }), null);
    pack(elf.subarray(0, elf.length - 8)); // what the build's strip step did to it
    assert.match(checkCoreInApk(apk, { manifestFile }), /is not the pinned mihomo v9\.9\.9/);
    pack(null);
    assert.match(checkCoreInApk(apk, { manifestFile }), /has no lib\/arm64-v8a\/libmihomo\.so/);
  } finally { s.done(); }
});
