// The files a computer keeps ("Files on a computer" in docs/design/upload-local.md): the store, the signed links, who may open them and with
// which headers, the upload over another engine's link, and the settings choice with engines of an older version.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const express = require('express');
const Database = require('better-sqlite3');
const { createFileStore, isKey } = require('../services/file-store');
const { createUploads } = require('../services/uploads');
const { createOssImages, exportForSync, importFromSync, aheadFromSync, fromStored, toStored } = require('../services/oss-images');
const { createFileServeRouter, createFilesApiRouter, createFilesEngineRouter } = require('../routes/files');
const { createOssRouter } = require('../routes/oss');

const SECRET = 'session-secret';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
const temporary = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-uploads-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const listen = (t, app) => new Promise(resolve => {
  const server = app.listen(0, '127.0.0.1', () => { t.after(() => { server.closeAllConnections(); server.close(); }); resolve(`http://127.0.0.1:${server.address().port}`); });
});
function settings(t, id, name) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  t.after(() => db.close());
  return { db, images: createOssImages({ db, sessionSecret: SECRET, identity: () => ({ engine_id: id, name }) }) };
}
// One engine as server.js mounts it: the public file route, the page's API and the linked engines' routes. A request with `x-signed-in` is logged in.
async function engine(t, { id, name, secret = SECRET, peers = () => [], images, clock = () => Date.now() }) {
  const own = images || settings(t, id, name).images;
  const store = createFileStore({ root: temporary(t) });
  const backup = { status: () => ({ available: false, pending: 0, lastError: '' }) };
  const uploads = createUploads({ store, images: own, owner: () => 'a', sessionSecret: secret, backup, identity: () => ({ engine_id: id, name }), peers, now: clock });
  const app = express();
  app.use((req, res, next) => { req.session = { signedIn: req.get('x-signed-in') === '1' }; next(); });
  app.use('/files', createFileServeRouter({ uploads: () => uploads, isAuthenticated: session => session.signedIn }));
  app.use('/api/files', createFilesApiRouter({ uploads: () => uploads, requireAuth: (req, res, next) => (req.session.signedIn ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' })) }));
  app.use('/v1/uploaded-files', createFilesEngineRouter({
    uploads: () => uploads,
    requireEngineAuth: () => (req, res, next) => { req.engineAuth = { tokenId: req.get('authorization') === 'Bearer link' ? 1 : 2 }; next(); },
    serviceLinks: () => ({ linkForToken: tokenId => (tokenId === 1 ? { id: 'l' } : null) }),
  }));
  const base = await listen(t, app);
  return { base, store, uploads, images: own };
}
const signedIn = { 'x-signed-in': '1' };
async function upload(on, body, { name = 'a.png', type = '' } = {}) {
  const answer = await fetch(`${on.base}/api/files/upload?${new URLSearchParams({ name, type })}`, {
    method: 'POST', headers: { ...signedIn, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/octet-stream' }, body,
  });
  return { status: answer.status, body: await answer.json() };
}
const keyOfUrl = url => new URL(url).pathname.replace('/files/', '');

test('the store keeps private files under exact keys, with the limits of the cloud upload', async t => {
  const store = createFileStore({ root: temporary(t) });
  const image = await store.save(Readable.from([PNG]), { name: 'shot.PNG', type: 'text/html' });
  assert.ok(isKey(image.key) && image.key.endsWith('.png'), image.key);
  assert.equal(image.type, 'image/png', 'the type of the bytes, not the declared one');
  const file = store.get(image.key);
  assert.equal(fs.statSync(file.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file.file)).mode & 0o777, 0o700);
  const fake = await store.save(Readable.from([Buffer.from('<script>1</script>')]), { name: 'x.png', type: 'image/png' });
  assert.equal(fake.type, 'application/octet-stream', 'an image type the bytes do not show is not kept');
  await assert.rejects(store.save(Readable.from([Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)])]), { name: 'big.png' }), { message: 'The image cannot exceed 10 MiB', statusCode: 413 });
  const chunk = Buffer.alloc(1024 * 1024, 1);
  await assert.rejects(store.save(Readable.from(Array.from({ length: 101 }, () => chunk)), { name: 'big.bin' }), { message: 'The file cannot exceed 100 MiB', statusCode: 413 });
  await assert.rejects(store.save(Readable.from([]), { name: 'none' }), { message: 'The file is empty' });
  assert.equal(store.list().length, 2, 'a refused upload leaves nothing');
  assert.equal(fs.readdirSync(store.root()).filter(name => name.startsWith('.tmp-')).length, 0);
  for (const bad of ['../secret', '2026-01-01/../x', `2026-01-01/.${'a'.repeat(8)}`, '2026-01-01', '', `${image.key}/`, image.key.toUpperCase()]) assert.equal(store.get(bad), null, bad);
  assert.equal(await store.add(image.key, Readable.from([PNG]), { name: 'b', type: 'image/png', size: PNG.length }), 'exists');
});

test('upload needs the login and the page\'s own origin, and answers a signed link', async t => {
  const a = await engine(t, { id: 'aaa', name: 'TM1' });
  const none = await fetch(`${a.base}/api/files/upload`, { method: 'POST', body: PNG, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
  assert.equal(none.status, 401);
  const cross = await fetch(`${a.base}/api/files/upload`, { method: 'POST', body: PNG, headers: { ...signedIn, Origin: 'https://other.example' } });
  assert.equal(cross.status, 403);
  const answer = await upload(a, PNG, { name: '\u622a\u56fe.png', type: 'image/png' });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.image, true);
  assert.match(answer.body.url, new RegExp(`^${a.base}/files/\\d{4}-\\d\\d-\\d\\d/[0-9a-f-]{36}\\.png\\?e=\\d+&s=[\\w-]+$`));
  assert.ok(Date.parse(answer.body.expiresAt) - Date.now() > 23 * 3600e3);
  const refused = await upload(a, Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]));
  assert.deepEqual([refused.status, refused.body.error], [413, 'The image cannot exceed 10 MiB']);
});

test('a file opens for a signed-in person or with a valid unexpired signature, and for nobody else', async t => {
  let now = Date.now();
  const a = await engine(t, { id: 'aaa', name: 'TM1', clock: () => now });
  const { url } = (await upload(a, PNG)).body;
  const plain = url.split('?')[0];
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(plain)).status, 404, 'no signature, no login');
  assert.equal((await fetch(`${url}x`)).status, 404, 'a changed signature');
  assert.equal((await fetch(url.replace(/e=\d+/, 'e=9999999999'))).status, 404, 'a changed expiry');
  assert.equal((await fetch(plain, { headers: signedIn })).status, 200);
  assert.equal((await fetch(url, { method: 'POST', headers: signedIn })).status, 404);
  for (const bad of ['/files/', '/files/2026-01-01/', `/files/${keyOfUrl(url)}/`, '/files/2026-01-01/%2e%2e%2fsecret']) assert.equal((await fetch(`${a.base}${bad}`, { headers: signedIn })).status, 404, bad);
  now += 25 * 3600e3;
  assert.equal((await fetch(url)).status, 404, 'expired');
  assert.equal((await fetch(url, { headers: signedIn })).status, 200, 'expired, but signed in');
});

test('pictures, PDF, audio and video show inline; everything else is a download with a sandbox; HEAD and Range work', async t => {
  const a = await engine(t, { id: 'aaa', name: 'TM1' });
  const get = async (body, name, type) => {
    const { url } = (await upload(a, body, { name, type })).body;
    return { url, answer: await fetch(url) };
  };
  const image = await get(PNG, '\u622a\u56fe.png', 'image/png');
  assert.equal(image.answer.headers.get('content-type'), 'image/png');
  assert.match(image.answer.headers.get('content-disposition'), /^inline; filename="__.png"; filename\*=UTF-8''%E6%88%AA/);
  assert.equal(image.answer.headers.get('x-content-type-options'), 'nosniff');
  assert.match(image.answer.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
  for (const [name, type] of [['a.pdf', 'application/pdf'], ['a.mp4', 'video/mp4'], ['a.mp3', 'audio/mpeg']]) {
    const file = await get(Buffer.from('%PDF-1.4 x'), name, type);
    assert.match(file.answer.headers.get('content-disposition'), /^inline/, name);
  }
  for (const [name, type] of [['a.html', 'text/html'], ['a.svg', 'image/svg+xml'], ['a.xml', 'text/xml'], ['a.js', 'application/javascript'], ['a.txt', 'text/plain'], ['a.xhtml', 'application/xhtml+xml']]) {
    const file = await get(Buffer.from('<svg onload=alert(1)><script>x</script>'), name, type);
    assert.match(file.answer.headers.get('content-disposition'), /^attachment; filename="a\./, name);
    assert.doesNotMatch(file.answer.headers.get('content-type'), /html|svg|xml|javascript/, name);
    assert.match(file.answer.headers.get('content-security-policy'), /sandbox/, name);
    assert.equal(file.answer.headers.get('x-content-type-options'), 'nosniff');
  }
  const head = await fetch(image.url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(PNG.length));
  const range = await fetch(image.url, { headers: { Range: 'bytes=0-7' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 0-7/${PNG.length}`);
  assert.equal((await range.arrayBuffer()).byteLength, 8);
});

test('an upload and a download through another engine go to the engine that keeps the files', async t => {
  const holder = await engine(t, { id: 'aaa', name: 'TM1' });
  holder.images.setUploadProvider('a', 'engine');
  // The other engine holds the synced setting, and its link to the holder.
  const other = settings(t, 'bbb', 'K01');
  other.images = createOssImages({ db: other.db, sessionSecret: SECRET, identity: () => ({ engine_id: 'bbb', name: 'K01' }) });
  importFromSync({ db: other.db, sessionSecret: SECRET }, 'a', toStored(fromStored({ providers: {}, uploadProvider: 'engine', engine: { instanceId: 'aaa', name: 'TM1' } })));
  let online = true;
  const k = await engine(t, { id: 'bbb', name: 'K01', secret: 'another-secret', images: other.images, peers: () => [{ instanceId: 'aaa', name: 'TM1', baseUrl: holder.base, token: 'link', online }] });
  const answer = await upload(k, PNG);
  assert.equal(answer.status, 200);
  assert.ok(answer.body.url.startsWith(`${k.base}/files/`), 'the address the upload came in on');
  assert.equal(holder.store.list().length, 1);
  assert.equal(k.store.list().length, 0);
  const signed = await fetch(answer.body.url);
  assert.equal(signed.status, 200);
  assert.match(signed.headers.get('content-security-policy'), /sandbox/);
  assert.equal(signed.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(answer.body.url.split('?')[0], { headers: signedIn })).status, 200);
  assert.equal((await fetch(answer.body.url.split('?')[0])).status, 404);
  assert.equal((await fetch(answer.body.url.replace(/s=.*/, 's=wrong'))).status, 404);
  const range = await fetch(answer.body.url, { headers: { Range: 'bytes=8-15' } });
  assert.equal(range.status, 206);
  const big = await upload(k, Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]));
  assert.deepEqual([big.status, big.body.error], [413, 'The image cannot exceed 10 MiB']);
  const links = await k.uploads.links();
  assert.equal(links.files.length, 1, 'the index of the holder');
  assert.equal((await fetch(`${k.base}/files/${links.files[0][0]}?${links.files[0][1]}`)).status, 200);
  online = false;
  const offline = await upload(k, PNG);
  assert.equal(offline.status, 502);
  assert.match(offline.body.error, /^Could not reach TM1, the computer that keeps the uploaded files/);
  assert.equal((await k.uploads.status()).unreachable, true);
  const link = await fetch(`${holder.base}/v1/uploaded-files/index`, { headers: { Authorization: 'Bearer other' } });
  assert.equal(link.status, 403, 'link tokens only');
});

test('the computer choice: the bucket stays usable, older engines see upload off and cannot drop it', t => {
  const { db, images } = settings(t, 'aaa', 'TM1');
  const OSS = { region: 'oss-cn-hangzhou', bucket: 'images', accessKeyId: 'id', accessKeySecret: 'SECRET', prefix: 'terminal-images/' };
  images.saveConfig('a', { ...OSS, enabled: true });
  const answer = images.setUploadProvider('a', 'engine');
  assert.equal(answer.uploadProvider, 'engine');
  assert.equal(answer.enabled, false);
  assert.deepEqual(answer.engine, { instanceId: 'aaa', name: 'TM1', backup: true });
  assert.equal(images.isConfigured('a'), true);
  assert.equal(images.canSign('a'), false);
  assert.equal(images.hasBucket('a'), true, 'tcli oss keeps working');
  assert.equal(images.openClient('a').bucket, 'images');
  assert.deepEqual(images.linkBases('a'), ['https://images.oss-cn-hangzhou.aliyuncs.com/terminal-images/']);
  return assert.rejects(images.signUpload('a', { type: 'image/png', size: 4 }), /not enabled/).then(() => {
    const deps = { db, sessionSecret: SECRET };
    // An older engine stores what it got without the computer choice and saves a change: the choice stays and goes back.
    const sent = exportForSync(deps, 'a');
    assert.equal(sent.enabled, false, 'an older engine sees upload off');
    const { engine: _engine, ...older } = sent;
    older.uploadProvider = '';
    assert.equal(aheadFromSync(deps, 'a', older), true);
    importFromSync(deps, 'a', older);
    assert.equal(images.getConfig('a').uploadProvider, 'engine');
    assert.equal(images.getConfig('a').engine.instanceId, 'aaa');
    // Turning a cloud service on there is followed; the computer is remembered for its files.
    importFromSync(deps, 'a', { ...older, uploadProvider: 'oss', enabled: true });
    assert.equal(images.getConfig('a').uploadProvider, 'oss');
    assert.equal(images.getConfig('a').engine.instanceId, 'aaa');
    importFromSync(deps, 'a', null);
    assert.equal(images.getConfig('a').engine.instanceId, 'aaa', 'deleting the cloud settings keeps the computer');
  });
});

test('routes: the computer can be chosen and its backup switched; the upload policy sends the page to T-Agent', async t => {
  const { images } = settings(t, 'aaa', 'TM1');
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { user: { login: 'a' } }; next(); });
  app.use('/api/oss', createOssRouter({ service: images, requireAuth: (req, res, next) => next(), linked: null }));
  const base = await listen(t, app);
  const call = async (method, route, body) => {
    const answer = await fetch(`${base}/api/oss${route}`, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: answer.status, body: await answer.json() };
  };
  assert.equal((await call('PUT', '/upload-backup', { enabled: false })).status, 400);
  assert.equal((await call('PUT', '/upload-provider', { uploadProvider: 'engine' })).body.uploadProvider, 'engine');
  assert.deepEqual((await call('POST', '/upload-policy', { type: 'image/png', size: 10 })).body, { service: 'ENGINE' });
  assert.equal((await call('GET', '/upload-backup')).body.enabled, true);
  await call('PUT', '/upload-backup', { enabled: false });
  assert.equal(images.getEngineChoice('a').backup, false);
});
