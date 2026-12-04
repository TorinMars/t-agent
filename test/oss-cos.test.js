// Tencent Cloud COS as the storage service of "Image and file upload" ("Tencent Cloud COS" in docs/design/upload-oss.md): the settings, the signed upload
// form, the "Test upload" check and the tcli file operations, against the fake COS of test/helpers/fake-cos.js (a real HTTP server that checks signatures).
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const Database = require('better-sqlite3');
const { createOssImages } = require('../services/oss-images');
const { createOssFiles, OssFilesError } = require('../services/oss-files');
const { createOssTester } = require('../services/oss-test');
const { createCosClient } = require('../services/cos-client');
const { createFakeCos, postSignature, SECRET_ID, SECRET_KEY, BUCKET, REGION } = require('./helpers/fake-cos');

const COS = { enabled: true, provider: 'cos', region: REGION, bucket: BUCKET, accessKeyId: SECRET_ID, accessKeySecret: SECRET_KEY, prefix: 'terminal/' };
const OSS = { enabled: true, region: 'oss-cn-hangzhou', bucket: 'my-images', accessKeyId: 'oss-id', accessKeySecret: 'oss-secret', prefix: 'terminal/' };

async function setup(t) {
  const fake = await createFakeCos();
  t.after(() => fake.close());
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  t.after(() => db.close());
  const images = createOssImages({ db, sessionSecret: 'secret', createCos: options => createCosClient({ ...options, endpoint: fake.endpoint }) });
  return { fake, db, images };
}
const decode = fields => JSON.parse(Buffer.from(fields.policy, 'base64').toString('utf8'));

test('settings: the service is chosen, an old setting is OSS, and the secret of one service is not carried to the other', async t => {
  const { images, db } = await setup(t);
  assert.equal(images.getConfig('a').provider, 'oss');
  images.saveConfig('a', OSS);
  assert.equal(images.getConfig('a').provider, 'oss');
  // A setting stored before COS existed has no provider at all.
  const stored = require('../lib/token-crypto');
  db.prepare('UPDATE system_state SET value = ?').run(stored.encryptToken(JSON.stringify({ ...OSS, publicBaseUrl: '' }), 'secret'));
  assert.equal(images.getConfig('a').provider, 'oss');
  assert.throws(() => images.saveConfig('a', { ...COS, accessKeySecret: '' }), /AccessKey|secret/i, 'the OSS secret is not reused for COS');
  const saved = images.saveConfig('a', COS);
  assert.equal(saved.provider, 'cos');
  assert.equal(saved.accessKeySecret, undefined);
  assert.equal(images.saveConfig('a', { ...COS, accessKeySecret: '' }).hasAccessKeySecret, true, 'blank secret keeps the saved one of the same service');
  assert.ok(!db.prepare('SELECT value FROM system_state').get().value.includes(SECRET_KEY), 'stored encrypted');
  assert.throws(() => images.saveConfig('a', { ...COS, provider: 'minio' }), /storage service/i);
});

test('settings: COS region and bucket have their own formats', async t => {
  const { images } = await setup(t);
  for (const region of ['oss-cn-hangzhou', 'guangzhou', 'https://evil.example', 'AP-Guangzhou']) assert.throws(() => images.saveConfig('a', { ...COS, region }), /region/i);
  for (const bucket of ['images', 'images-abc', 'Images-1250000000', '-x-1250000000']) assert.throws(() => images.saveConfig('a', { ...COS, bucket }), /bucket/i);
  for (const region of ['ap-guangzhou', 'ap-hongkong', 'na-siliconvalley', 'eu-frankfurt']) images.saveConfig('a', { ...COS, region });
  // An OSS bucket and region are still checked the OSS way.
  assert.throws(() => images.saveConfig('a', { ...OSS, region: REGION }), /region/i);
});

test('a COS upload form pins one key, one type and the exact size, and is signed as the COS document says', async t => {
  const { images, fake } = await setup(t);
  images.saveConfig('a', COS);
  const before = Math.floor(Date.now() / 1000);
  const signed = await images.signUpload('a', { type: 'image/png', size: 70 });
  assert.equal(signed.service, 'COS');
  assert.equal(signed.host, `https://${BUCKET}.cos.${REGION}.myqcloud.com`);
  assert.match(signed.fields.key, /^terminal\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.png$/);
  assert.equal(JSON.stringify(signed).includes(SECRET_KEY), false, 'the secret never reaches the browser');
  const policy = decode(signed.fields);
  assert.deepEqual(policy.conditions.filter(Array.isArray), [
    ['eq', '$key', signed.fields.key], ['eq', '$Content-Type', 'image/png'], ['eq', '$Content-Disposition', 'inline'],
    ['eq', '$success_action_status', '200'], ['content-length-range', 70, 70],
  ]);
  const [start, end] = signed.fields['q-key-time'].split(';').map(Number);
  assert.deepEqual(policy.conditions.filter(item => !Array.isArray(item)), [{ bucket: BUCKET }, { 'q-sign-algorithm': 'sha1' }, { 'q-ak': SECRET_ID }, { 'q-sign-time': `${start};${end}` }]);
  assert.ok(start <= before && end >= before + 5 * 60, 'the window covers the five minutes of the policy and a skewed clock');
  assert.ok(Date.parse(policy.expiration) <= Date.now() + 5 * 60 * 1000 + 1000);
  assert.equal(signed.fields['q-signature'], postSignature(SECRET_KEY, signed.fields['q-key-time'], Buffer.from(signed.fields.policy, 'base64').toString('utf8')));
  assert.equal(signed.fields['q-ak'], SECRET_ID);
  const fieldNames = Object.keys(signed.fields);
  assert.ok(fieldNames.indexOf('policy') >= 0 && !fieldNames.includes('file'));
  // The download link is a signed COS address the service accepts.
  const link = new URL(signed.url);
  assert.equal(link.host, `${BUCKET}.cos.${REGION}.myqcloud.com`);
  assert.ok(link.searchParams.get('q-signature'));
  assert.ok(Date.parse(signed.expiresAt) > Date.now() + 23 * 3600 * 1000);
  assert.equal(fake.calls.length, 0, 'making a link calls nobody');
  // A file: always a download under its own name.
  const file = await images.signUpload('a', { kind: 'file', type: 'text/html', size: 12, name: '\u62a5\u544a final.html' });
  assert.equal(decode(file.fields).conditions.find(item => Array.isArray(item) && item[1] === '$Content-Type')[2], 'application/octet-stream');
  assert.match(file.fields['Content-Disposition'], /^attachment; filename="/);
  // A public address is used as it is.
  images.saveConfig('a', { ...COS, publicBaseUrl: 'https://cdn.example.com/files' });
  const open = await images.signUpload('a', { type: 'image/png', size: 70 });
  assert.equal(open.url, `https://cdn.example.com/files/${open.fields.key}`);
  assert.equal(open.expiresAt, null);
});

test('an OSS upload form is unchanged by the second service and says it is OSS', async t => {
  const { images } = await setup(t);
  images.saveConfig('a', OSS);
  // The OSS client here is the real SDK: it builds the link locally, without a request.
  const signed = await images.signUpload('a', { type: 'image/png', size: 70 });
  assert.equal(signed.service, 'OSS');
  assert.equal(signed.host, 'https://my-images.oss-cn-hangzhou.aliyuncs.com');
  assert.ok(signed.fields['x-oss-signature']);
  assert.equal(signed.fields['q-signature'], undefined);
});

test('tcli file operations work on a COS bucket: list, stat, put, get, copy, move, remove, sign', async t => {
  const { images, fake } = await setup(t);
  images.saveConfig('a', COS);
  const files = createOssFiles({ images });
  const put = await files.put('a', 'agent/2026-12-04/report.txt', Readable.from([Buffer.from('hello '), Buffer.from('cos')]), { size: 9, contentType: 'text/plain' });
  assert.equal(put.size, 9);
  assert.equal(put.content_type, 'text/plain');
  assert.match(put.url, new RegExp(`^https://${BUCKET}\\.cos\\.${REGION}\\.myqcloud\\.com/agent/2026-12-04/report\\.txt\\?q-sign-algorithm=sha1`));
  assert.equal(fake.objects.get('agent/2026-12-04/report.txt').body.toString(), 'hello cos');
  const listed = await files.list('a', { prefix: 'agent/' });
  assert.deepEqual(listed.prefixes, ['agent/2026-12-04/']);
  const deep = await files.list('a', { prefix: 'agent/', delimiter: '' });
  assert.deepEqual(deep.objects.map(object => [object.key, object.size]), [['agent/2026-12-04/report.txt', 9]]);
  const stat = await files.stat('a', 'agent/2026-12-04/report.txt');
  assert.equal(stat.size, 9);
  assert.equal(stat.content_type, 'text/plain');
  assert.equal(stat.last_modified, '2026-11-12T08:30:00.000Z');
  const got = await files.get('a', 'agent/2026-12-04/report.txt');
  const chunks = [];
  for await (const chunk of got.stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), 'hello cos');
  // An active type is stored as plain bytes, and a copy of an old active object is made plain too.
  await files.put('a', 'page.html', Readable.from([Buffer.from('<b>x</b>')]), { size: 8, contentType: 'text/html' });
  assert.equal(fake.objects.get('page.html').type, 'application/octet-stream');
  fake.store('old.html', Buffer.from('<i>y</i>'), { type: 'text/html' });
  await files.copy('a', 'old.html', 'copy.html');
  assert.equal(fake.objects.get('copy.html').type, 'application/octet-stream');
  await files.move('a', 'copy.html', 'moved/copy.html');
  assert.ok(!fake.objects.has('copy.html') && fake.objects.has('moved/copy.html'));
  const removed = await files.remove('a', ['moved/copy.html', 'page.html']);
  assert.deepEqual(removed.deleted, ['moved/copy.html', 'page.html']);
  const signed = await files.sign('a', 'old.html', { expires: 600 });
  assert.match(signed.url, /^https:\/\/.+\.myqcloud\.com\/old\.html\?q-sign-algorithm=sha1/);
  await assert.rejects(files.stat('a', 'nope.txt'), error => error instanceof OssFilesError && error.code === 'NOT_FOUND');
  fake.failNext(403, 'AccessDenied');
  await assert.rejects(files.list('a'), error => error.code === 'OSS_REQUEST_FAILED' && error.ossCode === 'AccessDenied' && !error.message.includes(SECRET_KEY));
});

test('"Test upload" on COS: write, read back, delete, and a signed form for the browser check; each failing step is named', async t => {
  const { images, fake } = await setup(t);
  const tester = createOssTester({ images, setTimer: () => ({ unref() {} }) });
  const answer = await tester.test('a', COS);
  assert.equal(answer.ok, true);
  assert.equal(answer.service, 'COS');
  assert.equal(fake.objects.size, 0, 'the test object is removed');
  assert.deepEqual(fake.calls.map(call => call[0]), ['PUT', 'GET', 'DELETE']);
  assert.equal(answer.cors.host, `https://${BUCKET}.cos.${REGION}.myqcloud.com`);
  assert.match(answer.cors.fields.key, /^terminal\/t-agent-test\//);
  assert.equal(JSON.stringify(answer).includes(SECRET_KEY), false);
  assert.deepEqual(await tester.finish('a', answer.cors.token), { ok: true });
  assert.deepEqual(await createOssTester({ images }).test('a', { ...COS, accessKeySecret: 'wrong-secret' }), { ok: false, step: 'credentials' });
  assert.deepEqual(await createOssTester({ images }).test('a', { ...COS, accessKeyId: 'AKIDsomeone-else' }), { ok: false, step: 'credentials' });
  fake.failNext(403, 'AccessDenied');
  assert.deepEqual(await createOssTester({ images }).test('a', COS), { ok: false, step: 'object' });
  fake.failNext(404, 'NoSuchBucket');
  assert.deepEqual(await createOssTester({ images }).test('a', COS), { ok: false, step: 'bucket' });
});
