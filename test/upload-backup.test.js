// The backup of the files a computer keeps, its restore and the copy of earlier uploads ("Backup" and "Old links" in docs/design/upload-local.md),
// against the fake COS and, for OSS, the real ali-oss client on a local server. Nothing talks to a real service.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const Database = require('better-sqlite3');
const OSS = require('ali-oss');
const { createCosClient } = require('../services/cos-client');
const { createFileStore } = require('../services/file-store');
const { createOssImages } = require('../services/oss-images');
const { createUploadBackup, isDue, lastBoundary, dispositionName } = require('../services/upload-backup');
const { createFakeCos, BUCKET, REGION, SECRET_ID, SECRET_KEY } = require('./helpers/fake-cos');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50, 3)]);
const temporary = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-backup-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
function database(t) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  t.after(() => db.close());
  return db;
}
const identity = () => ({ engine_id: 'aaa', name: 'TM1' });
const COS = { provider: 'cos', region: REGION, bucket: BUCKET, accessKeyId: SECRET_ID, accessKeySecret: SECRET_KEY, prefix: 'terminal-images/' };

async function setup(t) {
  const cos = await createFakeCos();
  t.after(() => cos.close());
  const headers = [];
  cos.server.prependListener('request', request => headers.push({ method: request.method, url: request.url, ...request.headers }));
  const db = database(t);
  const images = createOssImages({ db, sessionSecret: 's', identity, createCos: () => createCosClient(cos.options()) });
  images.saveConfig('a', COS);
  images.setUploadProvider('a', 'engine');
  const store = createFileStore({ root: temporary(t) });
  const lines = [];
  let now = Date.now();
  const backup = createUploadBackup({ db, store, images, owner: () => 'a', holder: () => ({ active: true, enabled: images.getEngineChoice('a').backup }), now: () => now, log: { warn: line => lines.push(line) } });
  return { cos, db, images, store, backup, headers, lines, advance: ms => { now += ms; } };
}

test('the backup copies only what is missing, each object private, and never deletes', async t => {
  const { cos, store, backup, headers, lines } = await setup(t);
  const first = await store.save(Readable.from([PNG]), { name: '\u56fe.png' });
  const second = await store.save(Readable.from([Buffer.from('hello')]), { name: 'note.txt', type: 'text/plain' });
  assert.equal(backup.status().pending, 2);
  await backup.run();
  assert.equal(backup.status().pending, 0);
  assert.equal(backup.status().lastError, '');
  assert.ok(backup.status().lastSuccessAt);
  assert.deepEqual(cos.objects.get(`backup/uploads/${first.key}`).body, PNG);
  assert.match(cos.objects.get(`backup/uploads/${second.key}`).disposition, /note\.txt/);
  const puts = headers.filter(item => item.method === 'PUT');
  assert.equal(puts.length, 2);
  assert.ok(puts.every(item => item['x-cos-acl'] === 'private'), 'a private ACL on every object');
  await backup.run();
  assert.equal(headers.filter(item => item.method === 'PUT').length, 2, 'nothing uploaded twice');
  fs.rmSync(store.get(first.key).file);
  await backup.run();
  assert.ok(cos.objects.has(`backup/uploads/${first.key}`), 'a file gone here stays in the backup');
  assert.equal(headers.filter(item => item.method === 'DELETE' || (item.method === 'POST' && item.url.includes('delete'))).length, 0);
  // Restore brings it back with its name and type, and leaves what is here alone.
  const counts = await backup.restore();
  assert.deepEqual(counts, { restored: 1, present: 1, skipped: 0, failed: 0 });
  assert.equal(store.get(first.key).name, '\u56fe.png');
  assert.equal(store.get(first.key).type, 'image/png');
  assert.deepEqual(lines, []);
});

test('a failed run keeps what it did, shows a code only, and the next run finishes', async t => {
  const { cos, store, backup, lines } = await setup(t);
  await store.save(Readable.from([Buffer.from('one')]), { name: 'a.txt' });
  await store.save(Readable.from([Buffer.from('two')]), { name: 'b.txt' });
  await backup.run();
  await store.save(Readable.from([Buffer.from('three')]), { name: 'c.txt' });
  cos.failNext(403, 'AccessDenied');
  await backup.run();
  assert.equal(backup.status().lastError, 'AccessDenied');
  assert.equal(backup.status().pending, 1);
  assert.equal(JSON.stringify([backup.status(), lines]).includes(SECRET_KEY), false);
  assert.equal(lines.join().includes('http'), false);
  await backup.run();
  assert.equal(backup.status().lastError, '');
  assert.equal(backup.status().pending, 0);
});

test('the copy of earlier uploads keeps key, name and type, is safe to repeat and deletes nothing', async t => {
  const { cos, store, backup } = await setup(t);
  const key = '2026-10-26/11111111-2222-3333-4444-555555555555.png';
  const file = '2026-10-27/aaaaaaaa-2222-3333-4444-555555555555.pdf';
  cos.store(`terminal-images/${key}`, PNG, { type: 'image/png', disposition: 'inline' });
  cos.store(`terminal-images/${file}`, Buffer.from('%PDF-1'), { type: 'application/pdf', disposition: 'attachment; filename="_.pdf"; filename*=UTF-8\'\'%E5%90%88%E5%90%8C.pdf' });
  cos.store('terminal-images/t-agent-test/x.txt', Buffer.from('x'));
  cos.store('terminal-images/../2026-10-27/aaaaaaaa-2222-3333-4444-555555555555.pdf', Buffer.from('x'));
  cos.store('other/2026-10-27/aaaaaaaa-2222-3333-4444-555555555555.pdf', Buffer.from('x'));
  const before = cos.objects.size;
  assert.deepEqual(await backup.copyFromBucket(), { copied: 2, present: 0, skipped: 2, failed: 0 });
  assert.equal(store.get(file).name, '\u5408\u540c.pdf');
  assert.equal(store.get(file).type, 'application/pdf');
  assert.deepEqual(fs.readFileSync(store.get(key).file), PNG);
  assert.deepEqual(await backup.copyFromBucket(), { copied: 0, present: 2, skipped: 2, failed: 0 });
  assert.equal(cos.objects.size, before, 'nothing deleted');
});

test('due once a day after 03:00, at once after a start when the last good run is older than a day', () => {
  const at = text => new Date(`${text}+08:00`).getTime();
  process.env.TZ = 'Asia/Shanghai';
  assert.equal(lastBoundary(at('2026-12-31T02:00:00')), at('2026-12-30T03:00:00'));
  const ran = { lastAttemptAt: at('2026-12-30T03:01:00'), lastSuccessAt: at('2026-12-30T03:01:00') };
  assert.equal(isDue(ran, at('2026-12-30T23:00:00'), false), false);
  assert.equal(isDue(ran, at('2026-12-31T03:05:00'), false), true);
  const failed = { lastAttemptAt: at('2026-12-31T03:05:00'), lastSuccessAt: at('2026-12-29T03:00:00') };
  assert.equal(isDue(failed, at('2026-12-31T10:00:00'), false), false, 'the next run is tomorrow');
  assert.equal(isDue(failed, at('2026-12-31T10:00:00'), true), true, 'or after a start');
  assert.equal(isDue({}, at('2026-12-31T10:00:00'), false), true);
  assert.equal(dispositionName('attachment; filename="a.txt"'), 'a.txt');
});

test('switched off, not this computer, or no cloud service: no run', async t => {
  const { store, images, backup, headers } = await setup(t);
  await store.save(Readable.from([PNG]), { name: 'a.png' });
  images.setEngineBackup('a', false);
  backup.check(true);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(headers.length, 0);
});

test('OSS: the real ali-oss client sends a private ACL with every backup object', async t => {
  const seen = [];
  const objects = new Map();
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const name = decodeURIComponent(new URL(request.url, 'http://x').pathname.slice(1));
      seen.push({ method: request.method, name, acl: request.headers['x-oss-object-acl'] });
      if (request.method === 'PUT') { objects.set(name, Buffer.concat(chunks).length); response.writeHead(200, { etag: '"e"' }); return response.end(); }
      if (request.method === 'HEAD') { response.writeHead(200, { 'content-length': String(objects.get(name)), etag: '"e"' }); return response.end(); }
      response.writeHead(200, { 'Content-Type': 'application/xml' });
      response.end('<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const db = database(t);
  const images = createOssImages({
    db, sessionSecret: 's', identity,
    createClient: () => new OSS({ region: 'oss-cn-hangzhou', bucket: 'images', accessKeyId: 'id', accessKeySecret: 'secret', endpoint: `http://127.0.0.1:${server.address().port}`, secure: false, authorizationV4: true }),
  });
  images.saveConfig('a', { region: 'oss-cn-hangzhou', bucket: 'images', accessKeyId: 'id', accessKeySecret: 'secret', prefix: 'terminal-images/' });
  images.setUploadProvider('a', 'engine');
  const store = createFileStore({ root: temporary(t) });
  await store.save(Readable.from([PNG]), { name: 'a.png' });
  const backup = createUploadBackup({ db, store, images, owner: () => 'a', holder: () => ({ active: true, enabled: true }), log: { warn() {} } });
  await backup.run();
  assert.equal(backup.status().lastError, '');
  const put = seen.filter(item => item.method === 'PUT');
  assert.equal(put.length, 1);
  assert.equal(put[0].acl, 'private');
  assert.match(put[0].name, /backup\/uploads\//);
});
