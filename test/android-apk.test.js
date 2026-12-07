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
  assert.deepEqual(empty.info(), { available: false });

  const dir = folder('built');
  const { bytes, sha256 } = build(dir);
  assert.deepEqual(androidApk.createAndroidApk({ dir }).info(), {
    available: true, version: '2.214.0', size: bytes.length, built_at: '2026-12-07T04:00:00.000Z', sha256, file_name: 't-agent-2.214.0.apk',
  });

  // A file still being written (the size differs), a broken description, a strange version: no app.
  const half = folder('half');
  build(half, { meta: { size: 3 } });
  assert.deepEqual(androidApk.createAndroidApk({ dir: half }).info(), { available: false });
  const broken = folder('broken');
  build(broken);
  fs.writeFileSync(path.join(broken, androidApk.META), '{not json');
  assert.deepEqual(androidApk.createAndroidApk({ dir: broken }).info(), { available: false });
  for (const version of ['', '2.214', '2.214.0-beta', '../2.1.0', 2214]) {
    const odd = folder(`odd-${String(version).replace(/[^a-z0-9]/gi, '_') || 'empty'}`);
    build(odd, { meta: { version } });
    assert.deepEqual(androidApk.createAndroidApk({ dir: odd }).info(), { available: false }, `version ${JSON.stringify(version)}`);
  }
  const noApk = folder('no-apk');
  build(noApk);
  fs.rmSync(path.join(noApk, androidApk.APK));
  assert.deepEqual(androidApk.createAndroidApk({ dir: noApk }).info(), { available: false });

  // A bad time or hash is left out, the app is still offered.
  const loose = folder('loose');
  build(loose, { meta: { built_at: 'yesterday', sha256: 'abc' } });
  const info = androidApk.createAndroidApk({ dir: loose }).info();
  assert.equal(info.available, true);
  assert.equal(info.built_at, null);
  assert.equal(info.sha256, null);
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
  assert.deepEqual(await response.json(), { available: false });
  response = await fetch(`${base}/apk`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'ANDROID_APP_NOT_BUILT' });

  const { bytes, sha256 } = build(dir);
  response = await fetch(base);
  const info = await response.json();
  assert.equal(info.available, true);
  assert.equal(info.version, '2.214.0');
  assert.equal(info.sha256, sha256);

  response = await fetch(`${base}/apk`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="t-agent-2.214.0.apk"');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);

  world.loggedIn = false;
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await fetch(`${base}/apk`)).status, 401);
});
