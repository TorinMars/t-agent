// The Android app this engine built ("Getting the app" in docs/design/android-app.md): services/android-apk.js reads
// apps/android/dist/t-agent.apk and t-agent.json, and GET /api/system/android-app and /api/system/android-app/apk (routes/system.js) offer them
// behind the login. Everything runs on a temporary folder; nothing builds and the real dist folder is never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-android-apk-'));
process.env.TAGENT_HOME = path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const androidApk = require('../services/android-apk');

function folder(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function build(dir, { bytes = Buffer.from('PK\u0003\u0004 an apk'), meta = {} } = {}) {
  fs.writeFileSync(path.join(dir, androidApk.APK), bytes);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(path.join(dir, androidApk.META), JSON.stringify({ version: '2.214.0', version_code: 2214000, built_at: '2026-12-07T04:00:00.000Z', size: bytes.length, sha256, ...meta }));
  return { bytes, sha256 };
}

test('the default folder is apps/android/dist of the install folder', () => {
  assert.equal(androidApk.DEFAULT_DIR, path.join(__dirname, '..', 'apps', 'android', 'dist'));
});

test('info: the built app with its version, size, time and hash; nothing when a part is missing or does not match', () => {
  const empty = androidApk.createAndroidApk({ dir: folder('none') });
  assert.deepEqual(empty.info(), { available: false, release_url: null });

  const dir = folder('built');
  const { bytes, sha256 } = build(dir);
  assert.deepEqual(androidApk.createAndroidApk({ dir }).info(), {
    available: true, version: '2.214.0', size: bytes.length, built_at: '2026-12-07T04:00:00.000Z', sha256, file_name: 't-agent-2.214.0.apk', source: 'build', release_url: null,
  });

  // A file still being written (the size differs), a broken description, a strange version: no app.
  const half = folder('half');
  build(half, { meta: { size: 3 } });
  assert.deepEqual(androidApk.createAndroidApk({ dir: half }).info(), { available: false, release_url: null });
  const broken = folder('broken');
  build(broken);
  fs.writeFileSync(path.join(broken, androidApk.META), '{not json');
  assert.deepEqual(androidApk.createAndroidApk({ dir: broken }).info(), { available: false, release_url: null });
  for (const version of ['', '2.214', '2.214.0-beta', '../2.1.0', 2214]) {
    const odd = folder(`odd-${String(version).replace(/[^a-z0-9]/gi, '_') || 'empty'}`);
    build(odd, { meta: { version } });
    assert.deepEqual(androidApk.createAndroidApk({ dir: odd }).info(), { available: false, release_url: null }, `version ${JSON.stringify(version)}`);
  }
  const noApk = folder('no-apk');
  build(noApk);
  fs.rmSync(path.join(noApk, androidApk.APK));
  assert.deepEqual(androidApk.createAndroidApk({ dir: noApk }).info(), { available: false, release_url: null });

  // A bad time or hash is left out, the app is still offered.
  const loose = folder('loose');
  build(loose, { meta: { built_at: 'yesterday', sha256: 'abc' } });
  const info = androidApk.createAndroidApk({ dir: loose }).info();
  assert.equal(info.available, true);
  assert.equal(info.built_at, null);
  assert.equal(info.sha256, null);
});

// A fake downloader: records each call and writes the version into the folder when `world.ok`.
function fakeFetch(world) {
  return async ({ repository, version, dir }) => {
    world.calls.push({ repository, version, dir });
    await new Promise(resolve => setImmediate(resolve));
    if (!world.ok) throw new Error(world.code || 'ANDROID_APP_NOT_RELEASED');
    fs.mkdirSync(dir, { recursive: true });
    build(dir, { bytes: Buffer.from(`PK\u0003\u0004 ${version}`), meta: { version } });
  };
}

test('the engine fetches the app of its own version from GitHub when its build is older or missing, and offers the newer one', async () => {
  const world = { calls: [], ok: true };
  let clock = 1000;
  const cacheDir = path.join(root, 'cache-a');
  const apk = androidApk.createAndroidApk({ dir: folder('none-a'), cacheDir, version: () => '2.215.0', repository: 'owner/repo', fetch: fakeFetch(world), now: () => clock });

  // Nothing yet: the fetch starts, and the answer says so.
  assert.deepEqual(apk.info(), { available: false, release_url: 'https://github.com/owner/repo/releases/tag/v2.215.0', fetching: true });
  assert.deepEqual(apk.info(), { available: false, release_url: 'https://github.com/owner/repo/releases/tag/v2.215.0', fetching: true }, 'one fetch at a time');
  await apk.refresh();
  assert.deepEqual(world.calls, [{ repository: 'owner/repo', version: '2.215.0', dir: cacheDir }]);
  const info = apk.info();
  assert.equal(info.available, true);
  assert.equal(info.version, '2.215.0');
  assert.equal(info.source, 'github');
  assert.equal(info.file_name, 't-agent-2.215.0.apk');
  assert.equal(info.release_url, 'https://github.com/owner/repo/releases/tag/v2.215.0');
  assert.equal(apk.current().file, path.join(cacheDir, androidApk.APK));
  assert.equal(world.calls.length, 1, 'the engine has its version: no more fetches');

  // A build of the same version or newer wins over the fetched one; an older build does not.
  const dir = folder('build-b');
  build(dir, { meta: { version: '2.214.0' } });
  const mixed = androidApk.createAndroidApk({ dir, cacheDir, version: () => '2.215.0', fetch: fakeFetch(world) });
  assert.equal(mixed.info().source, 'github');
  build(dir, { meta: { version: '2.215.0' } });
  assert.equal(mixed.info().source, 'build');
  assert.equal(mixed.current().file, path.join(dir, androidApk.APK));
  build(dir, { meta: { version: '2.216.0' } });
  assert.equal(mixed.info().version, '2.216.0');
  assert.equal(world.calls.length, 1);
});

test('the engine wants the app of android_version, and its release page is that version (app_version without the field)', () => {
  const { androidVersion, meshVersion } = require('../lib/product-version');
  assert.equal(androidVersion({ app_version: '2.216.0', android_version: '2.215.0' }), '2.215.0');
  assert.equal(meshVersion({ app_version: '2.216.0', mesh_version: '2.200.0' }), '2.200.0');
  assert.equal(androidVersion({ app_version: '2.216.0' }), '2.216.0');
  assert.equal(meshVersion({ app_version: '2.216.0', mesh_version: 'main' }), '2.216.0');
  const world = {};
  const apk = androidApk.createAndroidApk({ dir: folder('product-none'), cacheDir: path.join(root, 'cache-product'), version: () => androidVersion({ app_version: '2.216.0', android_version: '2.215.0' }), repository: 'owner/repo', fetch: fakeFetch(world), now: () => 0, later: () => () => {} });
  assert.equal(apk.info().release_url, 'https://github.com/owner/repo/releases/tag/v2.215.0');
});

test('release_url: the GitHub Release page of the engine version, null without a valid repository or version', () => {
  assert.equal(androidApk.releaseUrl('owner/repo', '2.215.0'), 'https://github.com/owner/repo/releases/tag/v2.215.0');
  for (const repository of ['', null, undefined, 'owner', 'a/b/c', 'owner/re po', 'https://x/y', '../x']) {
    assert.equal(androidApk.releaseUrl(repository, '2.215.0'), null, `repository ${JSON.stringify(repository)}`);
  }
  for (const version of ['', null, 'main', '2.215', '2.215.0-beta', '../1.2.3']) {
    assert.equal(androidApk.releaseUrl('owner/repo', version), null, `version ${JSON.stringify(version)}`);
  }
  // It is in the answer with an app, without one, and while the engine is behind its own version; the engine's version, not the app's.
  const dir = folder('release-url');
  build(dir, { meta: { version: '2.214.0' } });
  const behind = androidApk.createAndroidApk({ dir, version: () => '2.215.0', repository: 'owner/repo' });
  assert.equal(behind.info().version, '2.214.0');
  assert.equal(behind.info().release_url, 'https://github.com/owner/repo/releases/tag/v2.215.0');
  assert.equal(androidApk.createAndroidApk({ dir: folder('release-url-none'), version: () => '2.215.0', repository: 'owner/repo' }).info().release_url, 'https://github.com/owner/repo/releases/tag/v2.215.0');
  assert.equal(androidApk.createAndroidApk({ dir, version: () => '2.215.0', repository: '' }).info().release_url, null);
  assert.equal(androidApk.createAndroidApk({ dir, version: () => { throw new Error('no manifest'); }, repository: 'owner/repo' }).info().release_url, null);
});

test('a failed fetch is reported with its code and tried again only after the wait; no folder for fetches means no fetch', async () => {
  const world = { calls: [], ok: false, code: 'ANDROID_APP_NOT_RELEASED' };
  let clock = 1000;
  const old = folder('build-c');
  build(old, { meta: { version: '2.214.0' } });
  const apk = androidApk.createAndroidApk({ dir: old, cacheDir: path.join(root, 'cache-c'), version: () => '2.215.0', fetch: fakeFetch(world), now: () => clock, later: () => () => {} });
  assert.equal(androidApk.RETRY_MS, 60 * 1000, 'a failed fetch is tried again after one minute');
  assert.equal(apk.info().fetching, true);
  await apk.refresh();
  // The older build is still offered, with the reason the newer one is not there.
  const info = apk.info();
  assert.equal(info.version, '2.214.0');
  assert.equal(info.fetch_error, 'ANDROID_APP_NOT_RELEASED');
  assert.equal(info.fetching, undefined);
  assert.equal(world.calls.length, 1);
  clock += androidApk.RETRY_MS - 1;
  apk.info();
  assert.equal(world.calls.length, 1, 'not before the wait is over');
  clock += 1;
  world.ok = true;
  assert.equal(apk.info().fetching, true);
  await apk.refresh();
  assert.equal(apk.info().version, '2.215.0');
  assert.equal(apk.info().fetch_error, undefined);

  // An odd error message becomes a plain code.
  const odd = { calls: [], ok: false, code: 'connect ECONNREFUSED 1.2.3.4' };
  const other = androidApk.createAndroidApk({ dir: folder('none-d'), cacheDir: path.join(root, 'cache-d'), version: () => '2.215.0', fetch: fakeFetch(odd), later: () => () => {} });
  other.info();
  await other.refresh();
  assert.equal(other.info().fetch_error, 'ANDROID_APP_FETCH_FAILED');

  // Without a folder for fetches (the update check off, a test process) and with a strange engine version: nothing is fetched.
  const quiet = { calls: [], ok: true };
  assert.deepEqual(androidApk.createAndroidApk({ dir: folder('none-e'), version: () => '2.215.0', fetch: fakeFetch(quiet) }).info(), { available: false, release_url: null });
  assert.deepEqual(androidApk.createAndroidApk({ dir: folder('none-f'), cacheDir: path.join(root, 'cache-f'), version: () => 'main', fetch: fakeFetch(quiet) }).info(), { available: false, release_url: null });
  assert.deepEqual(quiet.calls, []);
});

// fetchRelease against a fake https.get: GitHub's redirect to its storage, the description, then the file checked against it. The storage answers
// like GitHub's: Content-Length, an ETag, and a Range as 206 with Content-Range (unless `ignoreRange`; 416 past the end). `drops`: for the n-th
// request of the APK, the number of bytes it sends before the connection is reset. `requests`: every request with its headers.
function fakeGitHub(t, files) {
  const https = require('node:https');
  const { Readable } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const original = https.get;
  const seen = [];
  const requests = [];
  let apkAsks = 0;
  https.get = (url, options, onResponse) => {
    const href = String(url);
    const headers = { ...((options && options.headers) || {}) };
    seen.push(href);
    requests.push({ href, headers });
    const req = new EventEmitter();
    req.destroy = error => { if (error) req.emit('error', error); };
    setImmediate(() => {
      const parsed = new URL(href);
      let res;
      if (parsed.hostname === 'github.com') {
        res = Readable.from([]);
        res.statusCode = files.redirect || 302;
        res.headers = { location: files.location ? files.location(parsed) : `https://release-assets.githubusercontent.com/x${parsed.pathname}` };
      } else {
        const name = parsed.pathname.split('/').pop();
        let body = files[name];
        const etag = files.etag || '"0x8DD1"';
        const range = /^bytes=(\d+)-(\d*)$/.exec(String(headers.Range || ''));
        const ranged = Boolean(body && range && !files.ignoreRange && (!headers['If-Range'] || headers['If-Range'] === etag));
        const isApk = name.endsWith('.apk');
        const drop = isApk ? (files.drops || [])[apkAsks] : undefined;
        if (isApk) apkAsks += 1;
        if (body === undefined) {
          res = Readable.from([]);
          res.statusCode = 404;
          res.headers = {};
        } else if (ranged && Number(range[1]) >= body.length) {
          res = Readable.from([]);
          res.statusCode = 416;
          res.headers = { 'content-range': `bytes */${body.length}` };
        } else {
          const from = ranged ? Number(range[1]) : 0;
          const total = body.length;
          const last = ranged && range[2] !== '' ? Math.min(Number(range[2]), total - 1) : total - 1;
          body = body.subarray(from, last + 1);
          res = drop === undefined ? Readable.from([body]) : new Readable({ read() {} });
          if (drop !== undefined) {
            res.push(body.subarray(0, drop));
            setTimeout(() => res.destroy(new Error('read ECONNRESET')), 20);
          }
          res.statusCode = ranged ? 206 : 200;
          res.headers = { 'content-length': String(body.length), etag, ...(ranged ? { 'content-range': `bytes ${from}-${last}/${total}` } : {}) };
        }
      }
      onResponse(res);
    });
    return req;
  };
  t.after(() => { https.get = original; });
  seen.requests = requests;
  return seen;
}

test('fetchRelease: the description and the APK from the GitHub Release, checked by size and SHA-256, the description written last', async t => {
  const bytes = Buffer.from('PK\u0003\u0004 the release app');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const meta = { version: '2.215.0', version_code: 2215000, built_at: '2026-12-07T08:00:00.000Z', size: bytes.length, sha256 };
  const seen = fakeGitHub(t, { 't-agent-2.215.0.json': Buffer.from(JSON.stringify(meta)), 't-agent-2.215.0.apk': bytes });
  const dir = path.join(root, 'fetch-ok');
  await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir });
  assert.equal(seen[0], 'https://github.com/owner/repo/releases/download/v2.215.0/t-agent-2.215.0.json');
  assert.ok(seen.includes('https://github.com/owner/repo/releases/download/v2.215.0/t-agent-2.215.0.apk'));
  assert.deepEqual(fs.readFileSync(path.join(dir, androidApk.APK)), bytes);
  const written = JSON.parse(fs.readFileSync(path.join(dir, androidApk.META), 'utf8'));
  assert.equal(written.version, '2.215.0');
  assert.equal(written.sha256, sha256);
  assert.ok(!fs.existsSync(path.join(dir, `${androidApk.APK}.part`)));
  assert.equal(androidApk.createAndroidApk({ dir }).info().version, '2.215.0');
});

test('fetchRelease refuses a wrong hash, a wrong size, a description of another version, a missing release and a redirect elsewhere', async t => {
  const bytes = Buffer.from('PK\u0003\u0004 the release app');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const meta = (extra = {}) => Buffer.from(JSON.stringify({ version: '2.215.0', size: bytes.length, sha256, ...extra }));
  const cases = [
    ['ANDROID_APP_FETCH_HASH', { 't-agent-2.215.0.json': meta({ sha256: 'a'.repeat(64) }), 't-agent-2.215.0.apk': bytes }],
    ['ANDROID_APP_FETCH_SIZE', { 't-agent-2.215.0.json': meta({ size: bytes.length + 1 }), 't-agent-2.215.0.apk': bytes }],
    ['ANDROID_APP_FETCH_SIZE', { 't-agent-2.215.0.json': meta({ size: bytes.length - 1 }), 't-agent-2.215.0.apk': bytes }],
    ['ANDROID_APP_FETCH_META', { 't-agent-2.215.0.json': meta({ version: '2.216.0' }), 't-agent-2.215.0.apk': bytes }],
    ['ANDROID_APP_FETCH_META', { 't-agent-2.215.0.json': Buffer.from('{not json'), 't-agent-2.215.0.apk': bytes }],
    ['ANDROID_APP_NOT_RELEASED', {}],
    ['ANDROID_APP_FETCH_HOST', { location: () => 'https://evil.example.com/t-agent.apk' }],
    ['ANDROID_APP_FETCH_HOST', { location: () => 'http://objects.githubusercontent.com/t-agent.apk' }],
  ];
  for (const [index, [code, files]] of cases.entries()) {
    await t.test(`${code} (${index})`, async t2 => {
      fakeGitHub(t2, files);
      const dir = path.join(root, `fetch-bad-${index}`);
      await assert.rejects(androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir }), new RegExp(`^Error: ${code}$`));
      assert.ok(!fs.existsSync(path.join(dir, androidApk.META)), 'no description is written');
      assert.ok(!fs.existsSync(path.join(dir, androidApk.PART)), 'no part is left');
      assert.ok(!fs.existsSync(path.join(dir, androidApk.PART_INFO)), 'nor its record');
    });
  }
  await assert.rejects(androidApk.fetchRelease({ repository: 'not a repo', version: '2.215.0', dir: path.join(root, 'x') }), /ANDROID_APP_FETCH_REPOSITORY/);
  assert.throws(() => androidApk.checkedUrl('https://user:pw@github.com/x'), /ANDROID_APP_FETCH_HOST/);
});

// A release of the app for the resume tests: 4000 bytes, its description and the files the fake GitHub serves.
function release(extra = {}) {
  const bytes = crypto.randomBytes(4000);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const meta = { version: '2.215.0', version_code: 2215000, built_at: '2026-12-07T08:00:00.000Z', size: bytes.length, sha256 };
  return { bytes, sha256, files: { 't-agent-2.215.0.json': Buffer.from(JSON.stringify(meta)), 't-agent-2.215.0.apk': bytes, ...extra } };
}
const apkRequests = seen => seen.requests.filter(request => request.href.endsWith('.apk'));
const fetched = (dir, bytes) => {
  assert.deepEqual(fs.readFileSync(path.join(dir, androidApk.APK)), bytes);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, androidApk.META), 'utf8')).size, bytes.length);
  assert.ok(!fs.existsSync(path.join(dir, androidApk.PART)), 'the part became the app');
  assert.ok(!fs.existsSync(path.join(dir, androidApk.PART_INFO)), 'its record is gone');
};

test('fetchRelease resumes a fetch that broke off: the next attempt asks for the rest (Range and If-Range, past the redirect) and checks the whole file', async t => {
  const { bytes, files } = release({ drops: [1500] });
  const seen = fakeGitHub(t, files);
  const dir = path.join(root, 'resume-ok');
  const progress = [];
  await assert.rejects(androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, onProgress: (received, total) => progress.push([received, total]) }), /^Error: ANDROID_APP_FETCH_FAILED$/);
  // What came is kept, with the record of the release file it belongs to; nothing is offered yet.
  assert.equal(fs.statSync(path.join(dir, androidApk.PART)).size, 1500);
  assert.deepEqual(fs.readFileSync(path.join(dir, androidApk.PART)), bytes.subarray(0, 1500));
  const record = JSON.parse(fs.readFileSync(path.join(dir, androidApk.PART_INFO), 'utf8'));
  assert.equal(record.version, '2.215.0');
  assert.equal(record.size, 4000);
  assert.equal(record.validator, '"0x8DD1"');
  assert.ok(!fs.existsSync(path.join(dir, androidApk.META)));
  assert.ok(!fs.existsSync(path.join(dir, androidApk.APK)));
  assert.deepEqual(progress[0], [0, 4000]);
  assert.deepEqual(progress.at(-1), [1500, 4000]);

  progress.length = 0;
  await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, onProgress: (received, total) => progress.push([received, total]) });
  fetched(dir, bytes);
  const [first, github, storage] = [apkRequests(seen)[0], ...apkRequests(seen).slice(-2)];
  assert.equal(first.headers.Range, undefined, 'the first attempt asks for the whole file');
  assert.ok(github.href.startsWith('https://github.com/'));
  assert.equal(github.headers.Range, 'bytes=1500-');
  assert.equal(storage.headers.Range, 'bytes=1500-', 'the Range survives the redirect to the storage');
  assert.equal(storage.headers['If-Range'], '"0x8DD1"');
  assert.deepEqual(progress[0], [1500, 4000], 'the progress starts where the part ended');
  assert.deepEqual(progress.at(-1), [4000, 4000]);
});

test('fetchRelease: a server that ignores the Range (200) or refuses it (416) starts the part over cleanly', async t => {
  const { bytes, files } = release({ drops: [1000] });
  fakeGitHub(t, files);
  const dir = path.join(root, 'resume-200');
  await assert.rejects(androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir }), /ANDROID_APP_FETCH_FAILED/);
  assert.equal(fs.statSync(path.join(dir, androidApk.PART)).size, 1000);
  files.ignoreRange = true;
  await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir });
  fetched(dir, bytes);

  // A part longer than what the storage holds (a file that changed under the same description) gets a 416: the part starts over.
  await t.test('416', async t2 => {
    const other = release();
    const whole = other.bytes;
    const seen = fakeGitHub(t2, other.files);
    const dir416 = path.join(root, 'resume-416');
    fs.mkdirSync(dir416, { recursive: true });
    fs.writeFileSync(path.join(dir416, androidApk.PART), whole.subarray(0, 3000));
    fs.writeFileSync(path.join(dir416, androidApk.PART_INFO), JSON.stringify({ version: '2.215.0', size: 4000, sha256: crypto.createHash('sha256').update(whole).digest('hex'), validator: '"0x8DD1"' }));
    // The storage holds 2000 bytes for the first request of the APK (416 to bytes=3000-), the whole file after.
    const https = require('node:https');
    const fake = https.get;
    let asked = 0;
    const wrapper = (url, options, onResponse) => {
      if (String(url).includes('release-assets') && String(url).endsWith('.apk')) {
        asked += 1;
        other.files['t-agent-2.215.0.apk'] = asked === 1 ? whole.subarray(0, 2000) : whole;
      }
      return fake(url, options, onResponse);
    };
    https.get = wrapper;
    t2.after(() => { if (https.get === wrapper) https.get = fake; });
    await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir: dir416 });
    fetched(dir416, whole);
    const storage = apkRequests(seen).filter(request => request.href.includes('release-assets'));
    assert.equal(storage[0].headers.Range, 'bytes=3000-');
    assert.equal(storage[1].headers.Range, undefined, 'after the 416 the whole file');
  });
});

test('fetchRelease discards a part of another version, of another release file, or without its record', async t => {
  const { bytes, sha256, files } = release();
  const seen = fakeGitHub(t, files);
  const leftovers = [
    { version: '2.214.0', size: 4000, sha256, validator: '"0x8DD1"' },
    { version: '2.215.0', size: 4000, sha256: 'b'.repeat(64), validator: '"0x8DD1"' },
    { version: '2.215.0', size: 3999, sha256, validator: '"0x8DD1"' },
    null,
  ];
  for (const [index, record] of leftovers.entries()) {
    const dir = path.join(root, `leftover-${index}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, androidApk.PART), Buffer.alloc(1234, 7));
    if (record) fs.writeFileSync(path.join(dir, androidApk.PART_INFO), JSON.stringify(record));
    const before = seen.requests.length;
    await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir });
    fetched(dir, bytes);
    assert.ok(seen.requests.slice(before).every(request => request.headers.Range === undefined), `leftover ${index}: no Range`);
  }
});

test('fetchRelease: a resumed file whose SHA-256 does not match fails and deletes the part; the next attempt starts over', async t => {
  const { bytes, sha256, files } = release();
  const seen = fakeGitHub(t, files);
  const dir = path.join(root, 'resume-hash');
  fs.mkdirSync(dir, { recursive: true });
  // A part of the right release whose bytes were spoiled (a disk error, another writer).
  fs.writeFileSync(path.join(dir, androidApk.PART), Buffer.alloc(1000, 9));
  fs.writeFileSync(path.join(dir, androidApk.PART_INFO), JSON.stringify({ version: '2.215.0', size: 4000, sha256, validator: '"0x8DD1"' }));
  await assert.rejects(androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir }), /^Error: ANDROID_APP_FETCH_HASH$/);
  assert.equal(apkRequests(seen).at(-1).headers.Range, 'bytes=1000-', 'it was resumed');
  assert.ok(!fs.existsSync(path.join(dir, androidApk.PART)));
  assert.ok(!fs.existsSync(path.join(dir, androidApk.PART_INFO)));
  assert.ok(!fs.existsSync(path.join(dir, androidApk.META)));
  await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir });
  assert.equal(apkRequests(seen).at(-1).headers.Range, undefined);
  fetched(dir, bytes);
});

// Delta fetches ("Delta updates" in docs/design/android-app-delta.md): an older app the engine holds gives the unchanged large entries, the rest comes
// by Range from the fake GitHub. The releases are small zip files shaped like the app (test/helpers/zip-fixture.js).
const { makeZip, noise } = require('./helpers/zip-fixture');
const DELTA_CORE = noise(600 * 1024, 21);
function deltaRelease({ coreOld = DELTA_CORE } = {}) {
  const old = makeZip([
    { name: 'AndroidManifest.xml', data: Buffer.from('<manifest 2.214.0/>') },
    { name: 'classes.dex', data: noise(40 * 1024, 1) },
    { name: 'lib/arm64-v8a/libtagentcore.so', data: coreOld, align: 4096 },
  ], { signingBlock: noise(4096, 2) });
  const bytes = makeZip([
    { name: 'AndroidManifest.xml', data: Buffer.from('<manifest 2.215.0/>') },
    { name: 'classes.dex', data: noise(48 * 1024, 3) },
    { name: 'lib/arm64-v8a/libtagentcore.so', data: DELTA_CORE, align: 4096, extraPad: 8 },
  ], { signingBlock: noise(4096, 4) });
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const meta = { version: '2.215.0', version_code: 2215000, built_at: '2026-12-07T08:00:00.000Z', size: bytes.length, sha256 };
  return { old, bytes, sha256, files: { 't-agent-2.215.0.json': Buffer.from(JSON.stringify(meta)), 't-agent-2.215.0.apk': bytes } };
}
const storageApk = seen => apkRequests(seen).filter(request => request.href.includes('release-assets'));
const servedBytes = seen => storageApk(seen).reduce((sum, request) => {
  const range = /^bytes=(\d+)-(\d+)$/.exec(String(request.headers.Range || ''));
  return sum + (range ? Number(range[2]) - Number(range[1]) + 1 : Infinity);
}, 0);

test('fetchRelease with an older app: the unchanged core comes from it, only the rest by Range, and the result is the release file', async t => {
  const { old, bytes, files } = deltaRelease();
  const seen = fakeGitHub(t, files);
  const dir = path.join(root, 'delta-ok');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, androidApk.APK);
  fs.writeFileSync(base, old);
  const progress = [];
  await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, base, onProgress: (...args) => progress.push(args) });
  fetched(dir, bytes);
  // Every request of the APK was a closed range (the end record, the core's local header, the spans around the core), and far less than the file.
  assert.ok(storageApk(seen).every(request => /^bytes=\d+-\d+$/.test(request.headers.Range)), 'only ranges');
  // (The first range is the last 64 KB of the file, where the end record is looked for.)
  assert.ok(servedBytes(seen) < bytes.length - DELTA_CORE.length * 0.75, `fetched ${servedBytes(seen)} of ${bytes.length}`);
  const [received, total, size] = progress.at(-1);
  assert.equal(size, bytes.length);
  assert.equal(received, total);
  assert.ok(total < bytes.length / 2, 'the progress counts the bytes to fetch');
});

test('fetchRelease falls back to the whole file: a server without Range, an older app that is gone, a rebuilt file with the wrong hash', async t => {
  await t.test('no Range', async t2 => {
    const { old, bytes, files } = deltaRelease();
    files.ignoreRange = true;
    const seen = fakeGitHub(t2, files);
    const dir = path.join(root, 'delta-no-range');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'old.apk'), old);
    await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, base: path.join(dir, 'old.apk') });
    fetched(dir, bytes);
    assert.equal(storageApk(seen).at(-1).headers.Range, undefined, 'the last request is the whole file');
  });
  await t.test('no older app', async t2 => {
    const { bytes, files } = deltaRelease();
    fakeGitHub(t2, files);
    const dir = path.join(root, 'delta-no-base');
    await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, base: path.join(dir, 'missing.apk') });
    fetched(dir, bytes);
  });
  await t.test('wrong hash', async t2 => {
    // The old core's bytes are spoiled but its central directory still names the same CRC and sizes: the rebuilt file fails its check, and the
    // whole file is fetched in the same attempt.
    const { old, bytes, files } = deltaRelease();
    const spoiled = Buffer.from(old);
    const at = spoiled.indexOf(Buffer.from('lib/arm64-v8a/libtagentcore.so')) + 6000;
    spoiled.fill(0x55, at, at + 1000);
    const seen = fakeGitHub(t2, files);
    const dir = path.join(root, 'delta-hash');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'old.apk'), spoiled);
    await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, base: path.join(dir, 'old.apk') });
    fetched(dir, bytes);
    assert.equal(storageApk(seen).at(-1).headers.Range, undefined, 'fetched whole after the failed check');
  });
});

test('fetchRelease: a delta that breaks off keeps its part, and the next attempt continues it in the middle of a range', async t => {
  const { old, bytes, files } = deltaRelease();
  // Storage requests of the APK: 0 the tail, 1 the core's local header, 2 the span before the core (broken after 3000 bytes).
  files.drops = [undefined, undefined, 3000];
  const seen = fakeGitHub(t, files);
  const dir = path.join(root, 'delta-resume');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'old.apk'), old);
  const base = path.join(dir, 'old.apk');
  await assert.rejects(androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, base }), /ANDROID_APP_FETCH_FAILED/);
  assert.equal(fs.statSync(path.join(dir, androidApk.PART)).size, 3000);
  assert.deepEqual(fs.readFileSync(path.join(dir, androidApk.PART)), bytes.subarray(0, 3000), 'the part is a prefix of the release file');
  const before = storageApk(seen).length;
  await androidApk.fetchRelease({ repository: 'owner/repo', version: '2.215.0', dir, base });
  fetched(dir, bytes);
  const again = storageApk(seen).slice(before);
  assert.ok(again.some(request => /^bytes=3000-\d+$/.test(request.headers.Range)), 'continued at byte 3000');
  assert.ok(again.every(request => request.headers.Range), 'never the whole file');
});

test('the engine passes the app it offers as the base of a delta, and reports the bytes to fetch beside the whole size', async () => {
  const dir = folder('delta-engine-build');
  build(dir, { meta: { version: '2.214.0' } });
  const calls = [];
  let finish;
  const fetch = ({ base, onProgress }) => {
    calls.push(base);
    onProgress(1000, 4000, 28000);
    return new Promise(resolve => { finish = resolve; });
  };
  const apk = androidApk.createAndroidApk({ dir, cacheDir: path.join(root, 'delta-engine-cache'), version: () => '2.215.0', fetch, later: () => () => {} });
  const answer = apk.info();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0], path.join(dir, androidApk.APK));
  const progress = apk.info();
  assert.equal(progress.fetching, true);
  assert.equal(progress.fetch_received, 1000);
  assert.equal(progress.fetch_total, 4000);
  assert.equal(progress.fetch_size, 28000);
  assert.equal(answer.version, '2.214.0');
  finish();
});

test('the engine tries a failed fetch again by itself after one minute, resuming, with the progress in the answer; it stops after the stalls', async () => {
  const retries = [];
  const later = (fn, ms) => { const entry = { fn, ms, cancelled: false }; retries.push(entry); return () => { entry.cancelled = true; }; };
  let clock = 1000;
  const world = { attempts: 0, gate: null, advance: 0, fail: true };
  const cacheDir = path.join(root, 'cache-auto');
  const fetch = async ({ version, dir, onProgress }) => {
    world.attempts += 1;
    const start = world.attempts * 1000 - 1000;
    onProgress(start, 29_000);
    onProgress(start + world.advance, 29_000);
    if (world.gate) await world.gate;
    if (world.fail) throw new Error('ANDROID_APP_FETCH_TIMEOUT');
    fs.mkdirSync(dir, { recursive: true });
    build(dir, { bytes: Buffer.from(`PK\u0003\u0004 ${version}`), meta: { version } });
  };
  const apk = androidApk.createAndroidApk({ dir: folder('none-auto'), cacheDir, version: () => '2.215.0', repository: 'owner/repo', fetch, now: () => clock, later });

  // While it runs, the answer has the bytes so far.
  let open;
  world.gate = new Promise(resolve => { open = resolve; });
  world.advance = 1000;
  apk.info();
  await new Promise(resolve => setImmediate(resolve));
  const running = apk.info();
  assert.equal(running.fetching, true);
  assert.equal(running.fetch_received, 1000);
  assert.equal(running.fetch_total, 29_000);
  open();
  world.gate = null;
  await apk.refresh();
  assert.equal(apk.info().fetch_error, 'ANDROID_APP_FETCH_TIMEOUT');
  assert.equal(apk.info().fetch_received, undefined);
  assert.equal(retries.length, 1);
  assert.equal(retries[0].ms, 60 * 1000);
  assert.equal(world.attempts, 1, 'asking within the minute does not start it');

  // The timer starts it again (no ask needed) and it resumes.
  retries[0].fn();
  assert.equal(apk.info().fetching, true);
  await apk.refresh();
  assert.equal(world.attempts, 2);

  // Attempts that add nothing are retried AUTO_RETRIES times in a row, then the engine waits for someone to ask.
  world.advance = 0;
  while (retries.length < 2 + androidApk.AUTO_RETRIES + 5) {
    const last = retries.at(-1);
    const count = retries.length;
    last.fn();
    await apk.refresh();
    if (retries.length === count) break;
  }
  assert.equal(world.attempts, 2 + androidApk.AUTO_RETRIES + 1, 'the attempts without progress stop after the limit');
  const scheduled = retries.length;
  // An ask after the minute still starts it, and a success ends the failures.
  clock += androidApk.RETRY_MS;
  world.fail = false;
  apk.info();
  await apk.refresh();
  assert.equal(apk.info().version, '2.215.0');
  assert.equal(apk.info().fetch_error, undefined);
  assert.equal(retries.length, scheduled, 'nothing scheduled after a success');

  // An ask that starts a fetch cancels the waiting timer (one fetch at a time, never two).
  const again = [];
  const later2 = (fn, ms) => { const entry = { fn, ms, cancelled: false }; again.push(entry); return () => { entry.cancelled = true; }; };
  const failing = androidApk.createAndroidApk({ dir: folder('none-auto-2'), cacheDir: path.join(root, 'cache-auto-2'), version: () => '2.215.0', fetch: async () => { throw new Error('ANDROID_APP_NOT_RELEASED'); }, now: () => clock, later: later2 });
  failing.info();
  await failing.refresh();
  clock += androidApk.RETRY_MS;
  failing.info();
  assert.equal(again[0].cancelled, true);
  await failing.refresh();
});

function stub(name, exports) {
  const resolved = require.resolve(name);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

test('GET /api/system/android-app and /apk: the description and the file, behind the login; 404 without a build', async t => {
  const world = { loggedIn: true };
  stub('../services/update-manager', { readLocalManifest: () => ({ app_version: '2.214.0' }) });
  stub('../middleware/auth', (req, res, next) => (world.loggedIn ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' })));
  stub('../db', { prepare: () => ({ get: () => null }) });
  stub('../services/engine-name', { engineNameState: () => ({ name: 'test' }) });
  const router = require('../routes/system');
  const app = express();
  app.use('/api', require('../middleware/client-origin'));
  app.use('/api/system', router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}/api/system/android-app`;

  const dir = folder('served');
  androidApk.setSharedAndroidApk(androidApk.createAndroidApk({ dir }));
  t.after(() => androidApk.setSharedAndroidApk(null));

  let response = await fetch(base);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { available: false, release_url: null });
  response = await fetch(`${base}/apk`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'ANDROID_APP_NOT_BUILT' });

  const { bytes, sha256 } = build(dir);
  response = await fetch(base);
  const info = await response.json();
  assert.equal(info.available, true);
  assert.equal(info.version, '2.214.0');
  assert.equal(info.sha256, sha256);
  assert.equal(info.release_url, null, 'no repository configured on this test engine');

  response = await fetch(`${base}/apk`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="t-agent-2.214.0.apk"');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  // The phone's delta and resume read the file by Range (with If-Range on its validator): a 206 with Content-Range, and the whole file when the
  // validator is not the file's.
  const etag = response.headers.get('etag');
  assert.ok(etag, 'the file has a validator');
  response = await fetch(`${base}/apk`, { headers: { Range: 'bytes=2-5', 'If-Range': etag } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), `bytes 2-5/${bytes.length}`);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(2, 6));
  response = await fetch(`${base}/apk`, { headers: { Range: 'bytes=2-5', 'If-Range': '"another"' } });
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);

  // The file of the fetched app when it is the newer one.
  const cacheDir = folder('served-cache');
  const fetched = build(cacheDir, { bytes: Buffer.from('PK\u0003\u0004 fetched'), meta: { version: '2.215.0' } });
  androidApk.setSharedAndroidApk(androidApk.createAndroidApk({ dir, cacheDir }));
  response = await fetch(`${base}/apk`);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="t-agent-2.215.0.apk"');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), fetched.bytes);

  world.loggedIn = false;
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await fetch(`${base}/apk`)).status, 401);
});
