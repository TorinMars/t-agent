// Alibaba Cloud OSS and Tencent Cloud COS kept side by side ("Two services side by side" in docs/design/upload-oss.md): both settings are stored, one
// service (or none) is used for upload, an old single-service value is migrated, and a value of an older engine never wipes the other service here.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { createOssImages, exportForSync, importFromSync } = require('../services/oss-images');
const { encryptToken, decryptToken } = require('../lib/token-crypto');
const { createOssRouter } = require('../routes/oss');

const SECRET = 'session-secret';
const OSS = { region: 'oss-cn-hangzhou', bucket: 'oss-images', accessKeyId: 'oss-id', accessKeySecret: 'OSS-SECRET-1', prefix: 'o/', publicBaseUrl: '' };
const COS = { provider: 'cos', region: 'ap-guangzhou', bucket: 'cos-images-1250000000', accessKeyId: 'cos-id', accessKeySecret: 'COS-SECRET-2', prefix: 'c/', publicBaseUrl: 'https://cos.example' };

function setup(t) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  t.after(() => db.close());
  const made = [];
  const images = createOssImages({
    db, sessionSecret: SECRET,
    createClient: options => { made.push({ service: 'oss', ...options }); return { signatureUrlV4: async () => 'https://oss-images.oss-cn-hangzhou.aliyuncs.com/x?y=1' }; },
    createCos: options => { made.push({ service: 'cos', ...options }); return { signatureUrlV4: async () => 'https://cos-images-1250000000.cos.ap-guangzhou.myqcloud.com/x?y=1' }; },
  });
  const stored = () => { const row = db.prepare('SELECT value FROM system_state').get(); return row ? JSON.parse(decryptToken(row.value, SECRET)) : null; };
  const write = value => db.prepare('INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)').run('oss-images:a', encryptToken(JSON.stringify(value), SECRET));
  return { db, images, made, stored, write };
}
const deps = db => ({ db, sessionSecret: SECRET });

test('both services are kept, each with its own fields, and the secrets are never returned', t => {
  const { images, stored } = setup(t);
  images.saveConfig('a', { ...OSS, enabled: true });
  const saved = images.saveConfig('a', COS); // no `enabled`: the upload choice is not touched
  assert.equal(saved.uploadProvider, 'oss');
  assert.equal(saved.providers.oss.bucket, 'oss-images');
  assert.equal(saved.providers.cos.bucket, 'cos-images-1250000000');
  assert.equal(saved.providers.cos.publicBaseUrl, 'https://cos.example');
  assert.equal(saved.providers.oss.hasAccessKeySecret, true);
  assert.equal(saved.providers.cos.hasAccessKeySecret, true);
  assert.equal(JSON.stringify(images.getConfig('a')).includes('SECRET'), false, 'no secret in what the page gets');
  assert.equal(stored().providers.cos.accessKeySecret, 'COS-SECRET-2', 'stored in full (encrypted)');
  assert.equal(images.getConfig('a').providers.oss.accessKeySecret, undefined);
  // A blank secret keeps the saved one of the same service only.
  assert.equal(images.saveConfig('a', { ...COS, accessKeySecret: '' }).providers.cos.hasAccessKeySecret, true);
  assert.equal(stored().providers.cos.accessKeySecret, 'COS-SECRET-2');
  assert.equal(stored().providers.oss.accessKeySecret, 'OSS-SECRET-1', 'the other service is untouched');
  assert.throws(() => images.saveConfig('a', { provider: 'cos', ...COS, accessKeySecret: '', accessKeyId: '' }), /AccessKey/);
});

test('switching the upload service keeps the other service, and turning one on turns the other off', async t => {
  const { images, made, stored } = setup(t);
  images.saveConfig('a', { ...OSS, enabled: true });
  images.saveConfig('a', COS);
  assert.equal(images.isConfigured('a'), true);
  assert.equal((await images.signUpload('a', { type: 'image/png', size: 10 })).service, 'OSS');
  assert.equal(images.setUploadProvider('a', 'cos').uploadProvider, 'cos');
  assert.equal(images.getConfig('a').enabled, true);
  assert.equal(images.getConfig('a').provider, 'cos', 'the old flat fields follow the upload service');
  const policy = await images.signUpload('a', { type: 'image/png', size: 10 });
  assert.equal(policy.service, 'COS');
  assert.match(policy.host, /^https:\/\/cos-images-1250000000\.cos\.ap-guangzhou\.myqcloud\.com$/);
  assert.equal(policy.url, 'https://cos.example/' + policy.fields.key, 'the public address of the chosen service');
  assert.match(policy.fields.key, /^c\//, 'the prefix of the chosen service');
  const opened = images.openClient('a');
  assert.deepEqual([opened.provider, opened.bucket, opened.prefix], ['cos', 'cos-images-1250000000', 'c/']);
  assert.equal(made.at(-1).service, 'cos');
  assert.equal(images.getConfig('a').providers.oss.bucket, 'oss-images', 'the OSS settings are still there');
  assert.equal(stored().providers.oss.accessKeySecret, 'OSS-SECRET-1');
  // Both off: upload is off, both settings stay.
  const off = images.setUploadProvider('a', '');
  assert.equal(off.uploadProvider, '');
  assert.equal(off.enabled, false);
  assert.equal(images.isConfigured('a'), false);
  assert.equal(images.openClient('a'), null);
  await assert.rejects(() => images.signUpload('a', { type: 'image/png', size: 10 }), /not enabled/);
  assert.equal(images.getConfig('a').providers.cos.hasAccessKeySecret, true);
  assert.equal(images.getConfig('a').providers.oss.hasAccessKeySecret, true);
  // Saving the upload service with `enabled: false` turns upload off; saving the other one with it leaves the choice alone.
  images.setUploadProvider('a', 'oss');
  assert.equal(images.saveConfig('a', { provider: 'oss', ...OSS, accessKeySecret: '', enabled: false }).uploadProvider, '');
  images.setUploadProvider('a', 'oss');
  assert.equal(images.saveConfig('a', { ...COS, enabled: false }).uploadProvider, 'oss');
  assert.equal(images.saveConfig('a', { ...COS, enabled: true }).uploadProvider, 'cos', 'enabled: true makes it the one (the old request shape)');
});

test('a service can be chosen only with complete saved settings, and a bad name is refused', t => {
  const { images } = setup(t);
  assert.throws(() => images.setUploadProvider('a', 'cos'), /Save the settings of this storage service first/);
  images.saveConfig('a', OSS);
  assert.throws(() => images.setUploadProvider('a', 'cos'), /Save the settings/);
  assert.throws(() => images.setUploadProvider('a', 'azure'), /Invalid storage service/);
  assert.throws(() => images.saveConfig('a', { ...OSS, provider: ['cos'] }), /Invalid storage service/);
  assert.equal(images.setUploadProvider('a', 'oss').uploadProvider, 'oss');
});

test('deleting one service keeps the other; deleting both removes the value', t => {
  const { images, db, stored } = setup(t);
  images.saveConfig('a', { ...OSS, enabled: true });
  images.saveConfig('a', COS);
  const afterCos = images.clearConfig('a', 'cos');
  assert.equal(afterCos.providers.cos.bucket, '');
  assert.equal(afterCos.providers.cos.hasAccessKeySecret, false);
  assert.equal(afterCos.uploadProvider, 'oss', 'the upload service was not the deleted one');
  const afterOss = images.clearConfig('a', 'oss');
  assert.equal(afterOss.uploadProvider, '', 'deleting the upload service turns upload off');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 0, 'nothing left: the row is removed');
  images.saveConfig('a', { ...OSS, enabled: true });
  images.saveConfig('a', COS);
  images.clearConfig('a', 'oss');
  assert.equal(stored().uploadProvider, '');
  assert.equal(stored().provider, 'cos', 'the old flat fields show the service that is left');
  assert.equal(stored().bucket, 'cos-images-1250000000');
  images.clearConfig('a');
  assert.equal(stored(), null);
  assert.throws(() => images.clearConfig('a', 'nope'), /Invalid storage service/);
});

test('migration: a value of the old shape becomes the settings of its service, and is the upload service when it was enabled', t => {
  const old = setup(t);
  old.write({ enabled: true, ...OSS }); // before COS existed: no provider
  assert.equal(old.images.getConfig('a').uploadProvider, 'oss');
  assert.equal(old.images.getConfig('a').providers.oss.bucket, 'oss-images');
  assert.equal(old.images.getConfig('a').providers.cos.bucket, '');
  assert.equal(old.images.isConfigured('a'), true);
  assert.equal(old.images.openClient('a').provider, 'oss');
  // Saving the other service next to it keeps it.
  old.images.saveConfig('a', COS);
  assert.equal(old.stored().providers.oss.bucket, 'oss-images');
  assert.equal(old.stored().uploadProvider, 'oss');

  const cos = setup(t);
  cos.write({ enabled: false, provider: 'cos', ...COS });
  const config = cos.images.getConfig('a');
  assert.equal(config.uploadProvider, '');
  assert.equal(config.providers.cos.bucket, 'cos-images-1250000000');
  assert.equal(config.provider, 'cos');
  assert.equal(config.providers.oss.hasAccessKeySecret, false);
  assert.equal(cos.images.isConfigured('a'), false);
  cos.images.setUploadProvider('a', 'cos');
  assert.equal(cos.images.openClient('a').provider, 'cos');
  // An enabled value without complete settings cannot upload.
  const broken = setup(t);
  broken.write({ enabled: true, provider: 'oss', bucket: 'only-a-bucket' });
  assert.equal(broken.images.getConfig('a').uploadProvider, '');
});

test('what an older engine reads: the old flat fields mirror the upload service, and the new key rides along', t => {
  const { images, db, stored } = setup(t);
  images.saveConfig('a', { ...OSS, enabled: true });
  images.saveConfig('a', COS);
  let value = exportForSync(deps(db), 'a');
  assert.equal(value.enabled, true);
  assert.equal(value.provider, 'oss');
  assert.equal(value.bucket, 'oss-images');
  assert.equal(value.accessKeySecret, 'OSS-SECRET-1');
  assert.equal(value.uploadProvider, 'oss');
  assert.equal(value.providers.cos.accessKeySecret, 'COS-SECRET-2');
  images.setUploadProvider('a', 'cos');
  value = exportForSync(deps(db), 'a');
  assert.deepEqual([value.enabled, value.provider, value.bucket, value.prefix, value.publicBaseUrl], [true, 'cos', 'cos-images-1250000000', 'c/', 'https://cos.example']);
  images.setUploadProvider('a', '');
  value = exportForSync(deps(db), 'a');
  assert.deepEqual([value.enabled, value.provider, value.uploadProvider], [false, 'cos', ''], 'upload off: the mirror stays on the last service');
  assert.equal(stored().providers.oss.bucket, 'oss-images');
});

test('sync: an old-shape value from an older engine is the setting of its service only; the other service here stays', t => {
  const { images, db, write, stored } = setup(t);
  images.saveConfig('a', { ...OSS, enabled: true });
  images.saveConfig('a', COS);
  // An older engine switched to COS (its single setting) and enabled it.
  importFromSync(deps(db), 'a', { enabled: true, provider: 'cos', ...COS, bucket: 'cos-new-1250000000', accessKeySecret: 'COS-SECRET-3' });
  let config = images.getConfig('a');
  assert.equal(config.uploadProvider, 'cos');
  assert.equal(config.providers.cos.bucket, 'cos-new-1250000000');
  assert.equal(config.providers.oss.bucket, 'oss-images', 'the OSS settings survive');
  assert.equal(stored().providers.oss.accessKeySecret, 'OSS-SECRET-1');
  assert.equal(stored().providers.cos.accessKeySecret, 'COS-SECRET-3');
  // The older engine turned upload off (its value is disabled): upload is off here too, nothing is deleted.
  importFromSync(deps(db), 'a', { enabled: false, provider: 'cos', ...COS, bucket: 'cos-new-1250000000', accessKeySecret: 'COS-SECRET-3' });
  config = images.getConfig('a');
  assert.equal(config.uploadProvider, '');
  assert.equal(config.providers.oss.hasAccessKeySecret, true);
  // The older engine went back to OSS.
  importFromSync(deps(db), 'a', { enabled: true, ...OSS, bucket: 'oss-other' });
  config = images.getConfig('a');
  assert.deepEqual([config.uploadProvider, config.providers.oss.bucket, config.providers.cos.bucket], ['oss', 'oss-other', 'cos-new-1250000000']);
  // The value we exported comes back unchanged from an older engine (its own mirror): nothing changes.
  const mirror = exportForSync(deps(db), 'a');
  const { providers, uploadProvider, ...flat } = mirror;
  importFromSync(deps(db), 'a', flat);
  assert.deepEqual(exportForSync(deps(db), 'a'), mirror);
  // Into an empty device an old-shape value is simply its service's setting.
  const fresh = setup(t);
  importFromSync(deps(fresh.db), 'a', { enabled: true, provider: 'cos', ...COS });
  assert.equal(fresh.images.getConfig('a').uploadProvider, 'cos');
  assert.equal(fresh.images.getConfig('a').providers.oss.bucket, '');
  void write;
});

test('sync: a value in the new shape replaces ours, is checked, and a null removes the setting', t => {
  const a = setup(t);
  const b = setup(t);
  a.images.saveConfig('a', { ...OSS, enabled: true });
  a.images.saveConfig('a', COS);
  b.images.saveConfig('a', { ...COS, enabled: true });
  importFromSync(deps(b.db), 'a', exportForSync(deps(a.db), 'a'));
  assert.deepEqual(b.images.getConfig('a'), a.images.getConfig('a'));
  assert.equal(b.images.getConfig('a').uploadProvider, 'oss');
  // Junk inside is dropped, not stored.
  importFromSync(deps(b.db), 'a', { ...exportForSync(deps(a.db), 'a'), providers: { oss: { ...OSS, bucket: 7, evil: 'x' }, cos: 'no' }, uploadProvider: 'azure' });
  assert.equal(JSON.stringify(b.stored()).includes('evil'), false);
  assert.equal(b.images.getConfig('a').uploadProvider, '');
  assert.equal(b.images.getConfig('a').providers.cos.bucket, '');
  assert.throws(() => importFromSync(deps(b.db), 'a', 'text'), /INVALID_SYNC_VALUE/);
  importFromSync(deps(b.db), 'a', null);
  assert.equal(b.stored(), null);
  assert.equal(exportForSync(deps(b.db), 'a'), null);
});

test('routes: GET shows both services without secrets, PUT upload-provider switches at once, DELETE ?provider removes one', async t => {
  const { images, db } = setup(t);
  const app = express();
  app.use(express.json());
  app.use('/api/oss', createOssRouter({ service: images, requireAuth(req, res, next) { req.session = { user: { login: 'a' } }; next(); } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/oss`;
  const headers = { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' };
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
  assert.equal((await call('PUT', '/config', { ...OSS })).status, 200);
  assert.equal((await call('PUT', '/config', { ...COS })).status, 200);
  assert.equal((await call('PUT', '/upload-provider', { uploadProvider: 'cos' })).body.uploadProvider, 'cos');
  const config = await call('GET', '/config');
  assert.equal(config.body.uploadProvider, 'cos');
  assert.equal(config.body.providers.oss.hasAccessKeySecret, true);
  assert.equal(JSON.stringify(config.body).includes('SECRET'), false);
  assert.equal((await call('PUT', '/upload-provider', { uploadProvider: 'oss' })).body.uploadProvider, 'oss', 'turning one on turns the other off');
  assert.equal((await call('PUT', '/upload-provider', { uploadProvider: '' })).body.enabled, false);
  assert.equal((await call('PUT', '/upload-provider', { uploadProvider: 'azure' })).status, 400);
  assert.equal((await call('PUT', '/upload-provider', {})).status, 400);
  const removed = await call('DELETE', '/config?provider=oss');
  assert.equal(removed.body.providers.oss.bucket, '');
  assert.equal(removed.body.providers.cos.bucket, 'cos-images-1250000000');
  assert.equal((await call('DELETE', '/config?provider=nope')).status, 400);
  assert.equal((await call('PUT', '/upload-provider', { uploadProvider: 'oss' })).status, 400, 'no saved settings for OSS any more');
  assert.equal((await call('DELETE', '/config')).body.providers.cos.bucket, '');
});
