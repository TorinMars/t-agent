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
  const apk = androidApk.createAndroidApk({ dir: old, cacheDir: path.join(root, 'cache-c'), version: () => '2.215.0', fetch: fakeFetch(world), now: () => clock });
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
  const other = androidApk.createAndroidApk({ dir: folder('none-d'), cacheDir: path.join(root, 'cache-d'), version: () => '2.215.0', fetch: fakeFetch(odd) });
  other.info();
  await other.refresh();
  assert.equal(other.info().fetch_error, 'ANDROID_APP_FETCH_FAILED');

  // Without a folder for fetches (the update check off, a test process) and with a strange engine version: nothing is fetched.
  const quiet = { calls: [], ok: true };
  assert.deepEqual(androidApk.createAndroidApk({ dir: folder('none-e'), version: () => '2.215.0', fetch: fakeFetch(quiet) }).info(), { available: false, release_url: null });
  assert.deepEqual(androidApk.createAndroidApk({ dir: folder('none-f'), cacheDir: path.join(root, 'cache-f'), version: () => 'main', fetch: fakeFetch(quiet) }).info(), { available: false, release_url: null });
  assert.deepEqual(quiet.calls, []);
});

// fetchRelease against a fake https.get: GitHub's redirect to its storage, the description, then the file checked against it.
function fakeGitHub(t, files) {
  const https = require('node:https');
  const { Readable } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const original = https.get;
  const seen = [];
  https.get = (url, options, onResponse) => {
    const href = String(url);
    seen.push(href);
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
        const body = files[name];
        res = Readable.from(body === undefined ? [] : [body]);
        res.statusCode = body === undefined ? 404 : 200;
        res.headers = {};
      }
      onResponse(res);
    });
    return req;
  };
  t.after(() => { https.get = original; });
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
      assert.ok(!fs.existsSync(path.join(dir, `${androidApk.APK}.part`)), 'no part is left');
    });
  }
  await assert.rejects(androidApk.fetchRelease({ repository: 'not a repo', version: '2.215.0', dir: path.join(root, 'x') }), /ANDROID_APP_FETCH_REPOSITORY/);
  assert.throws(() => androidApk.checkedUrl('https://user:pw@github.com/x'), /ANDROID_APP_FETCH_HOST/);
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
