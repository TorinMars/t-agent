const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { createOssImages } = require('../services/oss-images');
const { createOssTester, stepOf } = require('../services/oss-test');
const { createOssRouter } = require('../routes/oss');

const SECRET = 'sekret-value-123';
const typed = (extra = {}) => ({ enabled: false, region: 'oss-cn-hangzhou', bucket: 'team-uploads', accessKeyId: 'AKID', accessKeySecret: SECRET, prefix: 'up', ...extra });

function setup({ fail = {}, now } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  const calls = [];
  const store = new Map();
  const fake = {
    async put(key, body) { calls.push(['put', key]); if (fail.put) throw Object.assign(new Error('x'), fail.put); store.set(key, Buffer.from(body)); },
    async get(key) { calls.push(['get', key]); if (fail.get) throw Object.assign(new Error('x'), fail.get); if (fail.wrong) return { content: Buffer.from('other') }; return { content: store.get(key) }; },
    async delete(key) { calls.push(['delete', key]); if (fail.delete) throw Object.assign(new Error('x'), fail.delete); store.delete(key); },
  };
  const images = createOssImages({ db, sessionSecret: 'test', createClient: () => fake });
  const timers = [];
  const tester = createOssTester({ images, createClient: () => fake, now, setTimer: fn => { timers.push(fn); return { unref() {} }; } });
  return { db, calls, store, images, tester, timers };
}

test('a good bucket: write, read back, delete, and a signed form for the browser CORS check', async () => {
  const { tester, calls, store, db } = setup();
  const answer = await tester.test('a', typed());
  assert.equal(answer.ok, true);
  assert.deepEqual(calls.map(call => call[0]), ['put', 'get', 'delete']);
  assert.match(calls[0][1], /^up\/t-agent-test\/[0-9a-f-]{36}\.txt$/);
  assert.equal(store.size, 0);
  assert.equal(answer.cors.host, 'https://team-uploads.oss-cn-hangzhou.aliyuncs.com');
  assert.match(answer.cors.fields.key, /^up\/t-agent-test\//);
  assert.equal(JSON.stringify(answer).includes(SECRET), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 0, 'nothing is stored');
});

test('each failing step is named and what was written is removed', async () => {
  for (const [fail, step] of [
    [{ put: { code: 'InvalidAccessKeyId' } }, 'credentials'],
    [{ put: { code: 'SignatureDoesNotMatch' } }, 'credentials'],
    [{ put: { code: 'NoSuchBucket' } }, 'bucket'],
    [{ put: { code: 'ENOTFOUND' } }, 'bucket'],
    [{ put: { code: 'AccessDenied' } }, 'object'],
    [{ get: { code: 'AccessDenied' } }, 'object'],
    [{ wrong: true }, 'object'],
  ]) {
    const { tester, store, calls } = setup({ fail });
    const answer = await tester.test('a', typed());
    assert.deepEqual(answer, { ok: false, step }, JSON.stringify(fail));
    assert.equal(store.size, 0, 'the test object is deleted after a failure');
    if (!fail.put) assert.equal(calls.at(-1)[0], 'delete');
  }
  const failed = setup({ fail: { delete: { code: 'AccessDenied' } } });
  assert.deepEqual(await failed.tester.test('a', typed()), { ok: false, step: 'object' });
  assert.equal(stepOf(null), 'object');
});

test('fields Save would refuse are a 400 before anything is sent, the saved secret is used when the field is empty', async () => {
  const { tester, calls, images } = setup();
  await assert.rejects(() => tester.test('a', typed({ region: 'x' })), /Invalid region/);
  await assert.rejects(() => tester.test('a', typed({ accessKeySecret: '' })), /AccessKey/);
  assert.equal(calls.length, 0);
  images.saveConfig('a', typed({ enabled: true }));
  assert.equal((await tester.test('a', typed({ accessKeySecret: '', bucket: 'other-bucket' }))).ok, true);
});

test('the test is rate limited per person, the browser check object is removed by finish or by the timer', async () => {
  let time = 1000;
  const { tester, calls, timers } = setup({ now: () => time });
  const first = await tester.test('a', typed());
  for (let index = 0; index < 5; index++) assert.equal((await tester.test('a', typed())).ok, true);
  await assert.rejects(() => tester.test('a', typed()), error => error.statusCode === 429);
  assert.equal((await tester.test('b', typed())).ok, true, 'another person has their own allowance');
  time += 61000;
  assert.equal((await tester.test('a', typed())).ok, true);
  const before = calls.length;
  await tester.finish('b', first.cors.token); // not theirs
  assert.equal(calls.length, before);
  await tester.finish('a', first.cors.token);
  assert.equal(calls.at(-1)[0], 'delete');
  assert.match(calls.at(-1)[1], /t-agent-test/);
  const count = calls.length;
  await tester.finish('a', first.cors.token); // once only
  assert.equal(calls.length, count);
  const last = await tester.test('b', typed());
  assert.ok(timers.length > 0);
  await timers.at(-1)();
  assert.ok(last.cors.token);
});

test('the route needs the login, never returns or logs the secret', async t => {
  const logged = [];
  const originals = ['log', 'error', 'warn', 'info'].map(name => [name, console[name]]);
  for (const [name] of originals) console[name] = (...args) => logged.push(args.map(String).join(' '));
  t.after(() => { for (const [name, fn] of originals) console[name] = fn; });
  const { db, images, tester } = setup({ fail: { put: { code: 'InvalidAccessKeyId', message: SECRET } } });
  const app = express();
  app.use('/api/oss', createOssRouter({ service: images, tester, requireAuth(req, res, next) {
    if (req.get('Authorization') !== 'ok') return res.status(401).json({ error: 'AUTH_REQUIRED' });
    req.session = { user: { login: 'a' } }; next();
  } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/oss`;
  const post = (path, body, auth = true) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...(auth ? { Authorization: 'ok' } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post('/test', typed(), false)).status, 401);
  assert.equal((await post('/test/finish', { token: 'x' }, false)).status, 401);
  const answer = await post('/test', typed());
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  const text = await answer.text();
  assert.deepEqual(JSON.parse(text), { ok: false, step: 'credentials' });
  assert.equal(text.includes(SECRET), false);
  assert.equal((await post('/test', typed({ bucket: '!' }))).status, 400);
  for (let index = 0; index < 6; index++) await post('/test', typed());
  const limited = await post('/test', typed());
  assert.equal(limited.status, 429);
  assert.equal((await limited.text()).includes(SECRET), false);
  assert.equal(logged.some(line => line.includes(SECRET)), false);
});
