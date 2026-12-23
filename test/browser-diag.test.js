// The diagnostics of T-Agent Browser without Electron ("Diagnostics" in docs/design/browser-app-diagnostics.md): what is scrubbed, the count of a
// repeated event, the waiting file and its limit, delivery once, the switch, the store's checks and its 14 days, who may send and read, the way
// to the main engine, and the tcli output. All values are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { cleanEvent, scrubText } = require('../apps/browser/main/diag-scrub');
const { createRecorder, createUploader } = require('../apps/browser/main/diag-recorder');
const { sourceOfUrl, shapeOfCall, lifeEvents, createDiagnostics } = require('../apps/browser/main/diag-host');
const { createBrowserDiagStore, createBrowserDiagService, register, allowsHomeRequest, LIMITS } = require('../services/browser-diag');
const { createBrowserDiagHomeRouter, createBrowserDiagRelayRouter } = require('../routes/browser-diag');
const { dispatch } = require('../routes/main-settings');
const tcli = require('../scripts/tcli');

const EXT = 'abcdefghijklmnopabcdefghijklmnop';
const T0 = Date.parse('2026-12-20T10:00:00Z');
const DAY = 86_400_000;
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-diag-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
// A string with the shape of a credential, put together at run time so that no file holds one.
const sample = (prefix, length, filler = 'aB3dE5fG7h') => prefix + filler.repeat(Math.ceil(length / filler.length)).slice(0, length);
let seq = 0;
const event = (patch = {}) => {
  seq += 1;
  return { id: seq.toString(16).padStart(16, '0'), t: new Date(T0).toISOString(), kind: 'ext-console', source: `extension:${EXT}`, level: 'warning', message: `warning ${'abcdefghij'[seq % 10]}${seq}`, ext: { name: 'Test', version: '1.0.0' }, versions: { app: '0.1.0', electron: '45.0.0', chrome: '150.0.0.0' }, ...patch };
};

test('a web address keeps only the scheme and the host; an extension page keeps its path without the query', () => {
  assert.equal(scrubText('GET https://user:pw@bank.example.com:8443/accounts/7?token=abc#x failed.'), 'GET https://bank.example.com failed.');
  assert.equal(scrubText('at chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup/index.html?uilocation=popout#/login:3:9'), 'at chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup/index.html');
  assert.equal(scrubText('wss://push.example.org/v1/socket/abc?x=1'), 'wss://push.example.org');
  assert.equal(scrubText('file:///Users/somebody/Documents/tax.pdf'), 'file://');
  assert.equal(scrubText('file:///Applications/T.app/Contents/Resources/app.asar/main/tabs.js:12:3'), 'file://<app>/main/tabs.js:12:3');
  assert.equal(scrubText('data:text/html;base64,PGgxPnNlY3JldDwvaDE+ broke'), 'data:<data> broke');
  assert.equal(scrubText('request /api/items?user=ann&k=1 failed'), 'request /api/items?<query> failed');
  assert.equal(scrubText('at /Users/somebody/code/x.js:1'), 'at ~/code/x.js:1');
});

test('tokens, mail addresses, UUIDs, passwords and cookie headers become placeholders; names of code stay', () => {
  assert.equal(scrubText('for ann.lee+x@mail.example.co.uk and 3f2b8c1a-9d4e-4f6a-8b2c-1a2b3c4d5e6f'), 'for <email> and <uuid>');
  const jwt = [{ alg: 'none' }, { sub: '1' }].map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).concat(sample('', 12)).join('.');
  assert.equal(scrubText(`jwt ${jwt} end`), 'jwt <token> end');
  for (const [prefix, length, filler] of [
    ['sk_' + 'live_', 24], ['sk_' + 'test_', 24], ['rk_' + 'live_', 24], ['gh' + 'p_', 36], ['gh' + 'o_', 36], ['github_' + 'pat_', 60],
    ['AK' + 'IA', 16, 'QW3RT5YU7P'], ['AK' + 'IA', 16, 'QWERTYUPLK'], ['AI' + 'za', 35], ['sk' + '-', 40], ['sk' + '-ant-api03-', 40],
  ]) assert.equal(scrubText(`key ${sample(prefix, length, filler)} end`), 'key <token> end', prefix);
  assert.doesNotMatch(scrubText(`key ${sample('xox' + 'b-123456789012-', 24)}`), /aB3d/);
  assert.equal(scrubText('hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b'), 'hash <token>');
  assert.equal(scrubText('{"password":"hunter2 two","username": "ann"}'), '{"password":<redacted>,"username": <redacted>}');
  assert.equal(scrubText('Cookie: sid=topsecret; theme=dark'), 'Cookie: <redacted>');
  assert.equal(scrubText('Authorization: Bearer abcdefgh'), 'Authorization: <redacted>');
  assert.equal(scrubText('card 4111 1111 1111 1111 refused'), 'card <number> refused');
  const code = 'TypeError: Cannot read properties of undefined (reading \'addListener\') in electron-chrome-extensions createDocumentWithReasons net::ERR_BLOCKED_BY_CLIENT';
  assert.equal(scrubText(code), code);
});

test('an event keeps only the listed fields, each scrubbed and cut; anything else is not an event', () => {
  const made = cleanEvent(event({ message: 'x '.repeat(2000), detail: 'd '.repeat(4000), cookies: 'sid=1', headers: { a: 1 }, clipboard: 'y', shape: { type: 'popup', url: 'own page', value: 'secret', state: 'https://example.com/a?b=1' } }));
  assert.equal(made.message.length, 500);
  assert.equal(made.detail.length, 1500);
  assert.deepEqual(Object.keys(made).sort(), ['count', 'detail', 'engine', 'ext', 'id', 'kind', 'last', 'level', 'message', 'shape', 'sig', 'source', 't', 'versions']);
  assert.deepEqual(made.shape, { type: 'popup', url: 'own page' });
  assert.equal(cleanEvent(event({ kind: 'form' })), null);
  assert.equal(cleanEvent(event({ source: 'https://example.com' })), null);
  assert.equal(cleanEvent(event({ id: 'x' })), null);
});

test('where a line comes from, the facts of a call, and what changed about the extensions', () => {
  const ui = path.join(os.tmpdir(), 'app', 'ui');
  assert.equal(sourceOfUrl('https://example.com/', ui), null, 'the lines of web pages are not collected');
  assert.equal(sourceOfUrl('tagent-browser://settings/', ui), 'ui');
  assert.equal(sourceOfUrl(require('node:url').pathToFileURL(path.join(ui, 'dist', 'index.html')).href, ui), 'ui');
  assert.equal(sourceOfUrl('file:///etc/hosts', ui), null);
  assert.equal(sourceOfUrl(`chrome-extension://${EXT}/popup.html`, ui), `extension:${EXT}`);
  assert.deepEqual(shapeOfCall(EXT, { type: 'popup', url: `chrome-extension://${EXT}/a.html?x=1`, width: 400 }), { type: 'popup', url: 'own page' });
  assert.deepEqual(shapeOfCall(EXT, { url: 'https://example.com/p?q=1' }), { url: 'web' });
  assert.deepEqual(shapeOfCall(EXT, { url: [], focused: true }), { focused: true, url: 'none' });
  const entry = { key: 'k', id: EXT, name: 'A', version: '1', enabled: true, error: null };
  const first = lifeEvents(null, [entry]);
  assert.deepEqual(first.events, []);
  assert.deepEqual(lifeEvents(first.next, [{ ...entry, version: '2' }]).events.map(item => item.message), ['updated from 1']);
  assert.deepEqual(lifeEvents(first.next, [{ ...entry, enabled: false }]).events.map(item => item.message), ['disabled']);
  assert.deepEqual(lifeEvents(first.next, [{ ...entry, error: 'bad manifest' }]).events.map(item => item.message), ['failed to load: bad manifest']);
  assert.deepEqual(lifeEvents(first.next, []).events.map(item => item.message), ['removed']);
  assert.deepEqual(lifeEvents({}, [entry]).events.map(item => item.message), ['installed']);
});

test('the same event is counted, the waiting file has a limit, and an event leaves it only when it was taken', t => {
  const dir = temp(t);
  let now = T0;
  const make = limits => createRecorder({ fs, dir, now: () => now, versions: { app: '0.1.0' }, limits });
  const recorder = make({ maxEvents: 3 });
  const raw = message => ({ kind: 'console', source: 'ui', level: 'error', message });
  recorder.record(raw('loop at line 1'));
  recorder.record(raw('loop at line 2'));
  assert.equal(recorder.waiting().length, 1);
  assert.equal(recorder.waiting()[0].count, 2);
  for (const name of ['second', 'third', 'fourth']) recorder.record(raw(name));
  assert.deepEqual(recorder.waiting().map(item => item.message), ['second', 'third', 'fourth'], 'the oldest goes first');
  const batch = recorder.take();
  assert.equal(batch.length, 3);
  recorder.record(raw('second'));
  assert.equal(recorder.waiting().length, 3, 'still at the limit');
  assert.equal(recorder.waiting().find(item => item.message === 'second' && !item.sent).count, 1, 'a sent event is not counted on');

  // A restart before the answer sends the same ids again.
  const again = make({});
  const resent = again.take();
  for (const id of batch.map(item => item.id).filter(id => again.waiting().some(item => item.id === id))) assert.ok(resent.some(item => item.id === id));
  again.done(resent.map(item => item.id));
  assert.equal(again.waiting().length, 0);
  assert.equal(make({}).waiting().length, 0);

  // After a delivery the same event waits five minutes before the next send.
  again.record(raw('third'));
  assert.equal(again.take().length, 0);
  now += 5 * 60_000 + 1;
  assert.equal(again.take().length, 1);

  const small = createRecorder({ fs, dir: temp(t), limits: { maxBytes: 1000 } });
  for (let n = 0; n < 20; n += 1) small.record(raw(`different ${'abcdefghijklmnopqrst'[n]}`));
  assert.ok(Buffer.byteLength(JSON.stringify(small.waiting())) < 1400 && small.waiting().length >= 1);
});

test('the switch off records nothing, removes the waiting file and sends nothing', async t => {
  const dir = temp(t);
  const recorder = createRecorder({ fs, dir });
  recorder.record({ kind: 'console', source: 'ui', message: 'one' });
  recorder.save();
  assert.ok(fs.existsSync(recorder.file));
  recorder.setEnabled(false);
  assert.equal(fs.existsSync(recorder.file), false);
  assert.equal(recorder.record({ kind: 'console', source: 'ui', message: 'two' }), null);
  let sent = 0;
  const uploader = createUploader({ recorder, send: async () => { sent += 1; return {}; } });
  assert.equal(await uploader.tick(), false);
  assert.equal(sent, 0);
  assert.equal(fs.existsSync(recorder.file), false);
  const off = createRecorder({ fs, dir, enabled: false });
  assert.equal(off.record({ kind: 'console', source: 'ui', message: 'x' }), null);
  recorder.setEnabled(true);
  assert.ok(recorder.record({ kind: 'console', source: 'ui', message: 'three' }));
});

test('a failed send keeps the events and waits; the next one delivers each once', async t => {
  let now = T0;
  const recorder = createRecorder({ fs, dir: temp(t), now: () => now });
  recorder.record({ kind: 'console', source: 'ui', message: 'kept' });
  const stored = new Set();
  let down = true;
  const uploader = createUploader({
    recorder, now: () => now, tickMs: 1000,
    send: async events => {
      for (const item of events) stored.add(item.id);
      if (down) throw new Error('the answer was lost');
      return { accepted: events.map(item => item.id), rejected: [] };
    },
  });
  assert.equal(await uploader.tick(), false);
  down = false;
  assert.equal(await uploader.tick(), false, 'it waits after a failure');
  now += 10_000;
  assert.equal(await uploader.tick(), true);
  assert.equal(stored.size, 1);
  assert.equal(recorder.waiting().length, 0);
});

test('the main process errors are recorded without changing what the process does', t => {
  const { EventEmitter } = require('node:events');
  const app = new EventEmitter();
  app.getVersion = () => '0.1.0';
  const processRef = Object.assign(new EventEmitter(), { versions: { electron: '45.0.0', chrome: '150.0.0.0' } });
  const diagnostics = createDiagnostics({ app, userData: temp(t), processRef, log: { warn() {} } });
  processRef.emit('uncaughtExceptionMonitor', new TypeError('bad at https://example.com/a?b=1'), 'uncaughtException');
  processRef.emit('unhandledRejection', new Error('nobody waited'));
  assert.equal(processRef.listenerCount('uncaughtException'), 0, 'the handler of Electron stays the only one');
  const contents = Object.assign(new EventEmitter(), { getURL: () => 'https://example.com/' });
  app.emit('web-contents-created', {}, contents);
  contents.emit('console-message', { level: 'error', message: 'a web page line with a password' });
  contents.emit('preload-error', {}, '/x/offscreen-preload.js', new Error('cannot load'));
  app.emit('render-process-gone', {}, contents, { reason: 'crashed', exitCode: 5 });
  app.emit('render-process-gone', {}, contents, { reason: 'clean-exit', exitCode: 0 });
  assert.deepEqual(diagnostics.recorder.waiting().map(item => [item.kind, item.source, item.message]), [
    ['main-error', 'main', 'TypeError: bad at https://example.com'],
    ['main-error', 'main', 'Error: nobody waited'],
    ['preload-error', 'main', 'Unable to load preload script offscreen-preload.js: cannot load'],
    ['render-gone', 'main', 'The process of a web page ended: crashed (exit code 5)'],
  ]);
  assert.equal(diagnostics.recorder.waiting()[0].versions.electron, '45.0.0');
});

test('a call the extension library refuses is recorded with its name and fixed facts, and the error reaches the extension', async t => {
  const { EventEmitter } = require('node:events');
  const app = Object.assign(new EventEmitter(), { getVersion: () => '0.1.0' });
  const diagnostics = createDiagnostics({ app, userData: temp(t), processRef: Object.assign(new EventEmitter(), { versions: {} }) });
  const router = { onExtensionMessage: async (_event, _id, name) => { if (name === 'windows.create') throw new Error('windows.create is not a registered handler'); return 7; } };
  diagnostics.watchRouter(router);
  assert.equal(await router.onExtensionMessage({}, EXT, 'tabs.query'), 7);
  await assert.rejects(router.onExtensionMessage({}, EXT, 'windows.create', { type: 'popup', url: 'popup.html?token=abc' }), /not a registered handler/);
  const [recorded] = diagnostics.recorder.waiting();
  assert.equal(recorded.api, 'chrome.windows.create');
  assert.deepEqual(recorded.shape, { type: 'popup', url: 'own page' });
  assert.equal(recorded.source, `extension:${EXT}`);
  assert.doesNotMatch(JSON.stringify(recorded), /abc&|token=/);
});

test('the store scrubs again, stores an id once, keeps 14 days, holds a day limit and filters', t => {
  const dir = temp(t);
  let now = T0;
  const store = createBrowserDiagStore({ dir, now: () => now, log: { warn() {} } });
  const dirty = event({ message: 'sent raw: ann@example.com https://example.com/private?k=1', password: 'hunter2' });
  assert.deepEqual(store.add([dirty], { engine: { id: 'eng-1', name: 'K01' } }), { accepted: [dirty.id], rejected: [] });
  const bad = { id: 'f'.repeat(16), kind: 'form' };
  assert.deepEqual(store.add([dirty, bad], { engine: { id: 'eng-1', name: 'K01' } }), { accepted: [dirty.id], rejected: [bad.id] });
  const reopened = createBrowserDiagStore({ dir, now: () => now });
  assert.deepEqual(reopened.add([dirty]).accepted, [dirty.id]);
  const all = reopened.list();
  assert.equal(all.total, 1, 'stored once');
  assert.equal(all.events[0].message, 'sent raw: <email> https://example.com');
  assert.equal(all.events[0].engine_name, 'K01');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'), /hunter2|ann@|private/);
  assert.equal(fs.statSync(path.join(dir, fs.readdirSync(dir)[0])).mode & 0o777, 0o600);

  assert.throws(() => store.add(Array.from({ length: LIMITS.uploadEvents + 1 }, () => event())), /at most 100/);
  assert.throws(() => store.add([event({ message: 'x'.repeat(70_000) })]), /larger than 64 KB/);
  assert.throws(() => store.add('no'), /must be a list/);

  store.add([event({ source: 'ui', kind: 'console', ext: undefined })], { engine: { id: 'eng-2', name: 'TM1' } });
  assert.equal(store.list({ engine: 'k01' }).total, 1);
  assert.equal(store.list({ source: 'ui' }).total, 1);
  assert.equal(store.list({ source: 'extension' }).total, 1);
  assert.equal(store.list({ source: EXT }).total, 1);
  assert.equal(store.list({ kind: 'console' }).total, 1);
  assert.equal(store.list({ since: T0 + 1 }).total, 0);

  const small = createBrowserDiagStore({ dir: temp(t), now: () => now, log: { warn() {} }, limits: { dayBytes: 100 } });
  const over = event();
  assert.deepEqual(small.add([over]).accepted, [over.id], 'a full day is answered as taken');
  assert.equal(small.list().total, 0);

  now = T0 + 13 * DAY;
  assert.equal(store.list().total, 2);
  now = T0 + 14 * DAY;
  assert.equal(store.list().total, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('the summary counts by signature, the most frequent first', t => {
  const store = createBrowserDiagStore({ dir: temp(t), now: () => T0 });
  store.add([event({ message: 'rare' }), event({ message: 'often 1', count: 5 }), event({ message: 'often 2', count: 4 })], { engine: { id: 'e', name: 'K01' } });
  const summary = store.summary();
  assert.deepEqual(summary.groups.map(group => group.count), [9, 1]);
  assert.match(summary.groups[0].message, /^often/);
  assert.equal(summary.events, 10);
  assert.equal(summary.total, 2);
  assert.equal(store.show(summary.groups[0].sig).same, 9);
});

test('another engine hands events to the main one and reads from it; nothing is taken when it cannot be reached', async t => {
  const mainStore = createBrowserDiagStore({ dir: temp(t), now: () => T0 });
  const localStore = createBrowserDiagStore({ dir: temp(t), now: () => T0 });
  const main = createBrowserDiagService({ store: mainStore, identity: () => ({ id: 'eng-main', name: 'TM1' }), now: () => T0 });
  const inner = express();
  inner.use('/browser-diag', createBrowserDiagHomeRouter({ service: () => main }));
  const call = request => dispatch(inner, request);
  let reachable = true;
  const home = {
    mode: () => 'other',
    call: async (feature, request) => {
      assert.equal(feature, 'browser-diag');
      if (!reachable) throw new Error('REMOTE_OFFLINE');
      assert.ok(allowsHomeRequest(request.method, request.path));
      return call(request);
    },
  };
  const other = createBrowserDiagService({ store: localStore, home: () => home, identity: () => ({ id: 'eng-k01', name: 'K01' }) });
  const sent = event({ message: 'from k01 ann@example.com' });
  reachable = false;
  await assert.rejects(other.upload([sent]), error => error.code === 'DIAG_MAIN_UNREACHABLE');
  reachable = true;
  assert.deepEqual(await other.upload([sent]), { accepted: [sent.id], rejected: [] });
  assert.equal(localStore.list().total, 0, 'nothing is kept on the engine that hands over');
  const read = await other.read('list', {});
  assert.equal(read.events[0].engine_name, 'K01');
  assert.equal(read.events[0].message, 'from k01 <email>');
  await assert.rejects(other.read('show', { id: '00000000' }), error => error.code === 'DIAG_NOT_FOUND');
  assert.equal(allowsHomeRequest('GET', '/browser-diag/events'), false);
  assert.equal(allowsHomeRequest('POST', '/browser-diag/other'), false);
});

test('only a paired T-Agent Browser sends over the bridge', async t => {
  class BridgeError extends Error { constructor(code, message) { super(message); this.code = code; } }
  let handler = null;
  const bridge = { onRequest: (name, fn) => { assert.equal(name, 'diag.upload'); handler = fn; }, list: () => [{ browser_id: 'a', kind: 'app' }, { browser_id: 'e', kind: 'extension' }] };
  const service = createBrowserDiagService({ store: createBrowserDiagStore({ dir: temp(t), now: () => T0 }), identity: () => ({ id: 'eng', name: 'TM1' }) });
  register(bridge, { service: () => service, BridgeError });
  const sent = event();
  await assert.rejects(handler({ events: [sent] }, { browserId: 'e' }), error => error.code === 'DIAG_NOT_ALLOWED');
  await assert.rejects(handler({ events: [sent] }, { browserId: 'unknown' }), error => error.code === 'DIAG_NOT_ALLOWED');
  assert.deepEqual(await handler({ events: [sent] }, { browserId: 'a' }), { accepted: [sent.id], rejected: [] });
  await assert.rejects(handler({ events: {} }, { browserId: 'a' }), error => error.code === 'DIAG_INVALID');
});

test('tcli browser diag reads through the terminal relay; no HTTP client can add events', async t => {
  const store = createBrowserDiagStore({ dir: temp(t), now: () => T0 });
  const service = createBrowserDiagService({ store, identity: () => ({ id: 'eng', name: 'TM1' }), now: () => T0 + 60_000 });
  store.add([event({ message: 'A long message of an extension that does not fit on the line of a phone at all', count: 3, api: 'chrome.windows.create', kind: 'ext-api', level: 'error', shape: { type: 'popup' } })], { engine: { id: 'eng', name: 'TM1' } });
  const token = 'a'.repeat(64);
  const web = express();
  const db = { prepare: () => ({ get: () => ({ id: 12, status: 'open' }), all: () => [], run: () => ({}) }) };
  web.use('/api/tcli', createBrowserDiagRelayRouter({ service: () => service, db, verifyToken: (task, terminal, given) => task === 12 && terminal === 'term-a' && given === token }));
  const server = await new Promise(resolve => { const s = web.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { TA_HOOK_URL: `${base}/hook?task=12&terminal=term-a`, TA_HOOK_TOKEN: token };
  const run = async (...argv) => {
    let out = '';
    let err = '';
    const code = await tcli.main(['browser', 'diag', ...argv], { env, stdout: { write: text => { out += text; } }, stderr: { write: text => { err += text; } } });
    return { code, out, err };
  };

  const list = await run('list');
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, /x3\n {2}TM1 · Test 1\.0\.0\n {2}ext-api chrome\.windows\.create: A long/);
  for (const line of list.out.split('\n')) assert.ok(line.length <= 60, line);
  const summary = await run('summary', '--source', 'extension', '--since', '12h');
  assert.match(summary.out, /3 events, 1 kind\n\n3x {2}[0-9a-f]{8} {2}last 12-20 10:00 UTC/);
  const sig = /3x {2}([0-9a-f]{8})/.exec(summary.out)[1];
  const shown = await run('show', sig);
  assert.match(shown.out, /Arguments: type=popup/);
  assert.match(shown.out, /Browser: 0\.1\.0, Electron 45\.0\.0, Chromium 150\.0\.0\.0/);
  assert.equal(JSON.parse((await run('list', '--json', '--engine', 'TM1')).out).total, 1);
  assert.equal((await run('list', '--kind', 'console')).out, 'No event in this time.\n');
  assert.notEqual((await run('list', '--kind', 'nothing')).code, 0);
  assert.notEqual((await run('list', '--since', 'yesterday')).code, 0);
  assert.notEqual((await run('show', 'zz')).code, 0);
  assert.match((await run('help')).out, /tcli browser diag/);

  const headers = { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': 'f'.repeat(64) };
  assert.equal((await fetch(`${base}/api/tcli/browser/diag/list`, { headers })).status, 403);
  assert.equal((await fetch(`${base}/api/tcli/browser/diag/events`, { method: 'POST', headers: { ...headers, 'X-T-Agent-Token': token } })).status, 404);
});
