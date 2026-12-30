'use strict';
// T-Input's synced words on T-Agent ("Word sync" in docs/design/input-t-agent.md). The words here are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
// The router module loads the database of a data folder of its own.
process.env.TAGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-words-home-'));
test.after(() => fs.rmSync(process.env.TAGENT_HOME, { recursive: true, force: true }));
const { createInputWordsStore, HEADER, MAX_SNAPSHOT_BYTES, MAX_DEVICES } = require('../services/input-words');
const { createInputWordsRouter, createHomeWordsHandler, securedTransport, allowsHomeRequest } = require('../routes/input-words');
const { createInputRouter, HEADER: TOKEN_HEADER } = require('../routes/input');
const { FILE_NAME, publishInputAccess } = require('../services/input-local');

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const snapshot = `${HEADER}ce shi\tmadeupword\t2\t10\t0\n`;

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-words-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

async function serve(t, mount) {
  const app = express();
  mount(app);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

const code = (status, name) => error => error.statusCode === status && error.code === name;

test('snapshots are stored encrypted, readable by their owner only', t => {
  const dir = path.join(temp(t), 'input-words');
  const store = createInputWordsStore({ dir, secret: 's', now: () => 0 });
  assert.deepEqual(store.register(A, { name: 'Phone', platform: 'android' }), { epoch: 0 });
  store.put(A, { epoch: 0, words: snapshot });
  assert.equal(store.get(A).words, snapshot);
  const [device] = store.view().devices;
  assert.equal(device.words, 1);
  assert.equal(device.updated_at, '1970-01-01T00:00:00.000Z');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  for (const file of fs.readdirSync(dir)) {
    assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600, file);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, file), 'utf8'), /madeupword|Phone/);
  }
  // Another secret cannot read it: the devices send their words again.
  assert.deepEqual(createInputWordsStore({ dir, secret: 'other' }).view().devices, []);
});

test('removing a device deletes its snapshot and refuses it until it is registered again; delete-all raises the epoch', t => {
  const dir = path.join(temp(t), 'input-words');
  const store = createInputWordsStore({ dir, secret: 's' });
  for (const id of [A, B]) { store.register(id, {}); store.put(id, { epoch: 0, words: snapshot }); }
  store.remove(A);
  assert.deepEqual(store.view().removed, [A]);
  assert.ok(!fs.existsSync(path.join(dir, `${A}.enc`)));
  assert.throws(() => store.get(A), code(404, 'INPUT_WORDS_NOT_FOUND'));
  assert.throws(() => store.put(A, { epoch: 0, words: snapshot }), code(410, 'INPUT_WORDS_DEVICE_REMOVED'));
  store.register(A, {});
  assert.deepEqual(store.view().removed, []);
  store.removeAll();
  assert.deepEqual(store.view(), { epoch: 1, devices: [], removed: [] });
  assert.ok(!fs.existsSync(path.join(dir, `${B}.enc`)));
  store.register(B, {});
  assert.throws(() => store.put(B, { epoch: 0, words: snapshot }), code(409, 'INPUT_WORDS_DELETED'));
});

test('bad ids, other formats, large snapshots and too many devices are refused', t => {
  const store = createInputWordsStore({ dir: path.join(temp(t), 'w'), secret: 's' });
  assert.throws(() => store.register('../etc', {}), code(400, 'INPUT_WORDS_INVALID'));
  store.register(A, {});
  assert.throws(() => store.put(A, { epoch: 0, words: 'ce shi\tx\t1\t1\t0\n' }), code(400, 'INPUT_WORDS_INVALID'));
  assert.throws(() => store.put(A, { epoch: 0, words: HEADER + 'x'.repeat(MAX_SNAPSHOT_BYTES) }), code(413, 'INPUT_WORDS_TOO_LARGE'));
  for (let i = 1; i < MAX_DEVICES; i++) store.register(i.toString(16).padStart(32, '0'), {});
  assert.throws(() => store.register(B, {}), code(409, 'INPUT_WORDS_TOO_MANY_DEVICES'));
  assert.deepEqual(store.register(A, { name: 'again' }), { epoch: 0 });
});

test('the routes of the phone store and give back a snapshot, and refuse an insecure address', async t => {
  const store = createInputWordsStore({ dir: path.join(temp(t), 'w'), secret: 's' });
  let secure = true;
  const base = await serve(t, app => app.use('/w', createInputWordsRouter({ store: () => store, allowed: () => secure })));
  const call = async (method, route, body) => {
    const response = await fetch(base + '/w' + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return [response.status, await response.json()];
  };
  assert.deepEqual(await call('PUT', `/devices/${A}`, { name: 'Phone' }), [200, { epoch: 0 }]);
  assert.equal((await call('PUT', `/devices/${A}/snapshot`, { epoch: 0, words: snapshot }))[0], 200);
  assert.equal((await call('GET', `/devices/${A}/snapshot`))[1].words, snapshot);
  assert.equal((await call('GET', '/'))[1].devices.length, 1);
  secure = false;
  assert.deepEqual(await call('GET', '/'), [403, { error: 'INPUT_WORDS_INSECURE' }]);
  secure = true;
  assert.equal((await call('DELETE', '/'))[1].ok, true);
});

test('words travel over TLS, loopback or the private network only', () => {
  const req = (remoteAddress, extra = {}) => ({ socket: { remoteAddress, ...extra }, headers: {} });
  assert.ok(securedTransport(req('127.0.0.1')));
  assert.ok(securedTransport(req('192.168.1.20', { encrypted: true })));
  assert.ok(securedTransport(req('10.8.8.20')));
  assert.ok(!securedTransport(req('192.168.1.20')));
  assert.ok(!securedTransport(req('203.0.113.9')));
});

test('this computer input method reaches the store only with the token of this run', async t => {
  const root = temp(t);
  publishInputAccess({ root, port: 1 });
  const { token } = JSON.parse(fs.readFileSync(path.join(root, FILE_NAME), 'utf8'));
  const store = createInputWordsStore({ dir: path.join(root, 'w'), secret: 's' });
  const base = await serve(t, app => app.use('/api/input', createInputRouter({ wordStore: () => store, home: () => ({ home: () => ({ mode: 'none' }) }) })));
  const ask = (headers = {}) => fetch(`${base}/api/input/words`, { headers });
  assert.equal((await ask({ [TOKEN_HEADER]: token })).status, 200);
  assert.equal((await ask()).status, 404);
  assert.equal((await ask({ [TOKEN_HEADER]: token, 'X-Forwarded-For': '203.0.113.9' })).status, 404);
});

test('another engine hands the request to the main engine, and says when it cannot', async t => {
  const calls = [];
  let answer = () => ({ status: 200, body: { epoch: 0 } });
  const home = () => ({ home: () => ({ mode: 'other' }), call: async (feature, request) => { calls.push([feature, request]); return answer(); } });
  const base = await serve(t, app => {
    app.use(express.json());
    app.use('/w', createHomeWordsHandler({ local: () => assert.fail('the store of this engine'), home }));
  });
  assert.deepEqual(await (await fetch(`${base}/w/devices/${A}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"name":"Mac"}' })).json(), { epoch: 0 });
  await fetch(`${base}/w`);
  assert.deepEqual(calls.map(([feature, request]) => [feature, request.method, request.path, request.body]), [['input-words', 'PUT', `/input-words/devices/${A}`, { name: 'Mac' }], ['input-words', 'GET', '/input-words', undefined]]);
  for (const [, request] of calls) assert.ok(allowsHomeRequest(request.method, request.path), request.path);
  answer = () => { throw new Error('REMOTE_OFFLINE'); };
  assert.deepEqual(await (await fetch(`${base}/w`)).json(), { error: 'INPUT_WORDS_MAIN_OFFLINE' });
  answer = () => ({ status: 404, body: { error: 'PERSONAL_HOME_NOT_ALLOWED' } });
  assert.deepEqual(await (await fetch(`${base}/w`)).json(), { error: 'INPUT_WORDS_MAIN_OLD' });
  assert.ok(!allowsHomeRequest('GET', '/input-words/../x'));
  assert.ok(!allowsHomeRequest('POST', '/input-words'));
});

test('server.js mounts the phone route behind the gates and the main engine takes the feature', () => {
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.ok(source.indexOf("app.use('/api/android-app/words'") > source.indexOf('createPhoneAppsMainOnly()'));
  assert.match(source, /'\/api\/android-app\/words', inputWords\.createInputWordsRouter\(\{ allowed: inputWords\.securedTransport \}\)/);
  assert.match(source, /register\(require\('\.\/routes\/input-words'\)\.FEATURE/);
});
