// The notifications of the Android app, engine side: the in-memory queue (services/android-notices.js: seq, the limits, cleaning, after and reset), the long
// poll (routes/android-notices.js: at once, waiting and waking on a push, the timeout, a closed request frees its waiter, the login), the android notifier
// (plugins/notifiers/android: ready only with a connected app, the notice of an item, a direct message and a test, the channels' inputs) and the relay of
// `android` to a linked engine that has an app (services/attention-relay.js with services/attention-notify.js: in-process devices with real HTTP on
// loopback, like test/attention-notify-relay.test.js; one delivery, this engine first, the main engine case).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const notify = require('../services/attention-notify');
const queueLib = require('../services/android-notices');
const { createAndroidNotifier, compareVersions, CALL_MIN_APP, NO_RING, OLDER_APP } = require('../plugins/notifiers/android');
const { createAndroidNoticesRouter, createAndroidItemsRouter } = require('../routes/android-notices');
const { AttentionError } = require('../services/attention');
const { createAttentionRelay, createEngineRouter, CAPABILITY } = require('../services/attention-relay');
const { request: realRequest } = require('../services/remote-client');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-android-notices-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || dataDir;
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const ROOT = path.resolve(__dirname, '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'notifiers', 'android', 'manifest.json'), 'utf8'));
const SECRET = 'android-notices-test-secret-0123456789';
const ID = { A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222', C: '33333333-3333-4333-8333-333333333333' };
const APP = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) T-AgentAndroid/2.216.0', 'X-T-Agent-Device': 'Pixel 8' };
const KEYS = ['seq', 'at', 'kind', 'title', 'text', 'from', 'status', 'key', 'target', 'scheduled', 'mode', 'level', 'quiet', 'ask'];
const clock = (start = Date.parse('2026-12-07T10:00:00Z')) => { const value = { now: start }; value.fn = () => value.now; return value; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, ms = 4000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await sleep(15);
  }
}

// ---- The queue ----

test('the queue: seq goes up by one, every notice has exactly the contract fields, oldest first after `after`', () => {
  const time = clock();
  const queue = queueLib.createAndroidNotices({ now: time.fn });
  assert.deepEqual(queue.list('me', 0), { seq: 0, notices: [] });
  const first = queue.push('me', { kind: 'direct', title: 'Build', text: 'Done', from: 'Fix CI', target: 'https://t.example.com/x' });
  assert.deepEqual(first, { seq: 1, at: '2026-12-07T10:00:00.000Z', kind: 'direct', title: 'Build', text: 'Done', from: 'Fix CI', status: null, key: null, target: 'https://t.example.com/x', scheduled: false, mode: 'message', level: null, quiet: false, ask: null });
  const second = queue.push('me', { kind: 'item', title: 'Fix login', text: 'Approve', status: 'waiting_user', key: 'local:12', target: '/?openAttention=local:12', scheduled: true });
  assert.deepEqual(Object.keys(second), KEYS);
  assert.deepEqual([second.seq, second.status, second.key, second.target, second.scheduled], [2, 'waiting_user', 'local:12', '/?openAttention=local:12', true]);
  assert.deepEqual(queue.list('me', 0).notices.map(notice => notice.seq), [1, 2]);
  assert.deepEqual(queue.list('me', 1), { seq: 2, notices: [second] });
  assert.deepEqual(queue.list('me', 2), { seq: 2, notices: [] });
  // What the reader gets is a copy.
  queue.list('me', 0).notices[0].title = 'changed';
  assert.equal(queue.list('me', 0).notices[0].title, 'Build');
  // status, key and scheduled only for items; an unknown kind or an empty notice is refused.
  const test = queue.push('me', { kind: 'test', title: 'T', status: 'done', key: 'local:1', scheduled: true });
  assert.deepEqual([test.status, test.key, test.scheduled], [null, null, false]);
  // The mode: a message unless it is a call; a direct message is never a call; a bad mode is a message.
  const mode = input => queue.push('me', { kind: 'item', title: 'x', ...input }).mode;
  assert.deepEqual([mode({}), mode({ mode: 'call' }), mode({ mode: 'message' }), mode({ mode: 'CALL' }), mode({ mode: 1 })], ['message', 'call', 'message', 'message', 'message']);
  assert.equal(queue.push('me', { kind: 'test', title: 'x', mode: 'call' }).mode, 'call');
  assert.equal(queue.push('me', { kind: 'direct', title: 'x', mode: 'call' }).mode, 'message');
  assert.throws(() => queue.push('me', { kind: 'other', title: 'x' }), /kind/);
  assert.throws(() => queue.push('me', { kind: 'direct', title: ' ', text: '\n' }), /title or a text/);
  assert.equal(queue.latestSeq('me'), 10);
  // Each owner has a queue of their own.
  assert.deepEqual(queue.list('someone else', 0), { seq: 0, notices: [] });
});

test('the queue: `after` ahead of the latest seq is a reset, a first poll (no `after`) joins at the present', () => {
  const queue = queueLib.createAndroidNotices({ now: clock().fn });
  queue.push('me', { kind: 'direct', text: 'one' });
  queue.push('me', { kind: 'direct', text: 'two' });
  assert.deepEqual(queue.list('me', 99), { reset: true, seq: 2 });
  assert.deepEqual(queue.list('me', 2), { seq: 2, notices: [] }, 'equal is not ahead');
  assert.deepEqual(queue.list('me', undefined), { seq: 2, notices: [] }, 'a first poll gets nothing old');
  assert.deepEqual(queue.list('me', null), { seq: 2, notices: [] });
});

test('the queue keeps 200 notices and none older than 24 hours', () => {
  const time = clock();
  const queue = queueLib.createAndroidNotices({ now: time.fn });
  assert.deepEqual([queueLib.NOTICES_MAX, queueLib.NOTICE_MAX_AGE_MS], [200, 24 * 60 * 60 * 1000]);
  queue.begin('me', { name: 'Pixel 8', version: '' }); // connected: nothing is held, so only the queue's own limits apply
  for (let index = 1; index <= 230; index += 1) queue.push('me', { kind: 'direct', text: `n${index}` });
  const all = queue.list('me', 0);
  assert.equal(all.seq, 230);
  assert.equal(all.notices.length, 200);
  assert.equal(all.notices[0].seq, 31, 'the 200 newest');
  time.now += 23 * 60 * 60 * 1000;
  queue.push('me', { kind: 'direct', text: 'late' });
  assert.equal(queue.size('me'), 200);
  time.now += 2 * 60 * 60 * 1000; // the first 200 are now 25 hours old, the last one 2 hours
  assert.deepEqual(queue.list('me', 0).notices.map(notice => notice.text), ['late']);
  assert.equal(queue.list('me', 0).seq, 231, 'the seq goes on');
});

test('notice text is cleaned and cut like the desktop window notices do', () => {
  const queue = queueLib.createAndroidNotices({ now: clock().fn });
  const notice = queue.push('me', {
    kind: 'item', title: `  Fix\u0007 the\n\tlogin ${'x'.repeat(400)}`, text: `line one\r\n\r\n\r\n\r\nline​ two ${'y'.repeat(900)}`, from: `Linked ‮${'z'.repeat(200)}`, status: 'waiting_user',
    key: 'k'.repeat(100), target: 'https://t.example.com/' + 'p'.repeat(2100),
  });
  assert.equal(notice.title.length, 200);
  assert.match(notice.title, /^Fix the login x+…$/);
  assert.equal(notice.text.length, 500);
  assert.match(notice.text, /^line one\n\nline two y+…$/);
  assert.equal(notice.from.length, 80);
  assert.equal(notice.key.length, 64);
  assert.equal(notice.target, null, 'a target over 2000 characters is dropped');
  // A title missing: the first line of the text.
  assert.equal(queue.push('me', { kind: 'direct', text: 'First line\nsecond' }).title, 'First line');
  // Targets: a page path or an http(s) address without a user name, nothing else.
  const target = value => queue.push('me', { kind: 'direct', text: 't', target: value }).target;
  assert.equal(target('/?openAttention=local:3'), '/?openAttention=local:3');
  assert.equal(target('/h5?task=2'), '/h5?task=2');
  assert.equal(target('https://t.example.com/a?b=1'), 'https://t.example.com/a?b=1');
  for (const bad of ['//evil.example.com/', '/a\\b', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'http://user:pass@t.example.com/', 'ftp://x/', 'intent://x#Intent;end', 'relative/path', '', '/a\u0000b']) assert.equal(target(bad), null, bad);
});

// ---- The connected apps ----

test('an app is connected while a poll is open and for two minutes after the last one; a browser never counts', () => {
  const time = clock();
  const queue = queueLib.createAndroidNotices({ now: time.fn });
  assert.equal(queue.connected(), false);
  const app = queueLib.appFromHeaders(APP['User-Agent'], 'Pixel 8');
  assert.deepEqual(app, { name: 'Pixel 8', version: '2.216.0' });
  assert.equal(queueLib.appFromHeaders('Mozilla/5.0 Chrome/120', 'Pixel 8'), null);
  assert.equal(queueLib.appFromHeaders(undefined, undefined), null);
  assert.deepEqual(queueLib.appFromHeaders('T-AgentAndroid/not-a-version', '  Pixel\n8 \u0007 '), { name: 'Pixel 8', version: '' }, 'the device name is cleaned, a bad version is dropped');
  assert.equal(queueLib.appFromHeaders('T-AgentAndroid/1.0.0', 'D'.repeat(300)).name.length, queueLib.LIMITS.device, 'the device name is capped');
  assert.deepEqual(queueLib.appFromHeaders('T-AgentAndroid/1.0.0', '').name, 'Android phone');
  queue.begin('me', null)(); // a browser: nothing noted
  assert.equal(queue.connected(), false);
  const end = queue.begin('me', app);
  assert.equal(queue.connected(), true);
  time.now += 10 * 60 * 1000;
  assert.equal(queue.connected(), true, 'a poll that is open counts, however long');
  assert.deepEqual(queue.devices('me'), [{ name: 'Pixel 8', app_version: '2.216.0', connected: true, last_seen: '2026-12-07T10:00:00.000Z' }]);
  end();
  end(); // twice does nothing
  time.now += 119 * 1000;
  assert.equal(queue.connected(), true, 'one ended less than two minutes ago');
  time.now += 2 * 1000;
  assert.equal(queue.connected(), false);
  assert.equal(queue.devices('me')[0].connected, false);
  assert.equal(queue.devices('me')[0].last_seen, '2026-12-07T10:10:00.000Z');
  // Two phones, the connected one first; at most 20 are kept.
  queue.begin('me', { name: 'Tablet', version: '2.215.0' });
  assert.deepEqual(queue.devices('me').map(device => [device.name, device.connected]), [['Tablet', true], ['Pixel 8', false]]);
  assert.deepEqual(queue.devices().map(device => device.name), ['Tablet', 'Pixel 8'], 'without an owner: all of them');
  for (let index = 0; index < 30; index += 1) queue.begin('me', { name: `Phone ${index}`, version: '' })();
  assert.equal(queue.devices('me').length, 20);
});

// ---- The long poll ----

async function startRoute(t, { login = true, notices = queueLib.createAndroidNotices(), pageLanguage = () => undefined } = {}) {
  const app = express();
  const sessions = { requireAuth: (req, res, next) => { if (req.get('cookie') !== 'sid=ok') return res.status(401).json({ error: 'AUTH_REQUIRED' }); req.session = { user: { login: 'owner' } }; return next(); } };
  app.use('/api/android-notices', createAndroidNoticesRouter({ notices, pageLanguage, clientOrigin: (req, res, next) => next(), requireAuth: login ? sessions.requireAuth : (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/api/android-notices`;
  const get = async (query = '', headers = {}) => {
    const response = await fetch(`${url}${query}`, { headers: { cookie: 'sid=ok', ...headers } });
    return { status: response.status, body: await response.json() };
  };
  return { notices, url, get };
}

test('the long poll answers at once with the notices after `after`, a first poll joins at the present, and a seq ahead is a reset', async t => {
  const { notices, get } = await startRoute(t);
  notices.push('owner', { kind: 'direct', text: 'one' });
  notices.push('owner', { kind: 'direct', text: 'two' });
  const started = Date.now();
  const some = await get('?after=0&wait=25', APP);
  assert.equal(some.status, 200);
  assert.deepEqual(some.body.notices.map(notice => notice.text), ['one', 'two']);
  assert.equal(some.body.seq, 2);
  assert.ok(Date.now() - started < 2000, 'it did not wait');
  assert.deepEqual((await get('?after=1', APP)).body.notices.map(notice => notice.text), ['two'], 'wait defaults to 0');
  assert.deepEqual((await get('', APP)).body, { seq: 2, notices: [] }, 'a first poll: nothing old');
  assert.deepEqual((await get('?after=50&wait=25', APP)).body, { reset: true, seq: 2 });
  assert.deepEqual((await get('?after=2', APP)).body, { seq: 2, notices: [] }, 'wait 0: answers empty at once');
  for (const bad of ['?after=-1', '?after=x', '?after=1.5', '?after=', '?wait=-3', '?wait=abc', '?after=1&wait=1e3']) assert.equal((await get(bad, APP)).status, 400, bad);
});

test('every answer carries the person\'s page language (`lang`) when there is a choice; none, an odd value or a failing read leave it out', async t => {
  let language = 'zh';
  const owners = [];
  const { notices, get } = await startRoute(t, { pageLanguage: owner => { owners.push(owner); if (language === 'throw') throw new Error('no db'); return language; } });
  notices.push('owner', { kind: 'direct', text: 'one' });
  assert.deepEqual((await get('', APP)).body, { seq: 1, notices: [], lang: 'zh' }, 'a first poll');
  assert.equal((await get('?after=0', APP)).body.lang, 'zh', 'an answer with notices');
  assert.deepEqual((await get('?after=50', APP)).body, { reset: true, seq: 1, lang: 'zh' }, 'a reset');
  language = 'en';
  assert.equal((await get('?after=1', APP)).body.lang, 'en', 'a change on any device shows in the next answer');
  for (const odd of [undefined, null, '', 'fr', 'zh-CN', 'throw', { zh: true }]) {
    language = odd;
    assert.deepEqual((await get('?after=1', APP)).body, { seq: 1, notices: [] }, String(odd));
  }
  assert.ok(owners.every(owner => owner === 'owner'), 'the language of the signed-in owner');
});

test('the long poll waits, wakes on a push, and answers empty when the time is over', async t => {
  const { notices, get } = await startRoute(t);
  notices.push('owner', { kind: 'direct', text: 'old' });
  const waiting = get('?after=1&wait=20', APP);
  await until(() => notices.waiters('owner') === 1, 'the poll waits');
  assert.equal(notices.connected(), true, 'an open poll is a connected app');
  notices.push('owner', { kind: 'item', title: 'Needs you', text: 'Approve', status: 'waiting_user', key: 'local:5' });
  const answer = await waiting;
  assert.deepEqual(answer.body.notices.map(notice => [notice.seq, notice.title]), [[2, 'Needs you']]);
  assert.equal(notices.waiters('owner'), 0, 'the waiter is gone');
  // Time over: { notices: [], seq }. `wait=1` is one second.
  const started = Date.now();
  const empty = await get('?after=2&wait=1', APP);
  assert.deepEqual(empty.body, { seq: 2, notices: [] });
  assert.ok(Date.now() - started >= 900, 'it waited about a second');
  assert.equal(notices.waiters('owner'), 0);
  // The wait is capped at 600 s (the app asks up to 300 s: "The adaptive wait" in docs/design/android-app.md).
  assert.equal(queueLib.WAIT_MAX_SECONDS, 600);
  const hold = get('?after=2&wait=9999', APP);
  await until(() => notices.waiters('owner') === 1, 'a long wait');
  notices.push('owner', { kind: 'direct', text: 'wake' });
  assert.equal((await hold).body.notices[0].text, 'wake');
});

test('a long wait: held up to 600 s, a larger wait is cut to 600, a notice during it answers at once, and a closed request frees it', async t => {
  // The queue's timer, faked: which delay each waiting poll was given.
  const delays = [];
  const pending = new Set();
  const timers = {
    setTimeout: (fn, ms) => { const handle = { fn, ms }; delays.push(ms); pending.add(handle); return handle; },
    clearTimeout: handle => pending.delete(handle),
  };
  const notices = queueLib.createAndroidNotices({ timers });
  const { url, get } = await startRoute(t, { notices });
  const long = get('?after=0&wait=300', APP);
  await until(() => notices.waiters('owner') === 1, 'the poll of 300 s waits');
  const longer = get('?after=0&wait=600', APP);
  await until(() => notices.waiters('owner') === 2, 'the poll of 600 s waits');
  const longest = get('?after=0&wait=86400', APP);
  await until(() => notices.waiters('owner') === 3, 'the poll of a day waits');
  assert.deepEqual(delays, [300_000, 600_000, 600_000], 'each wait as asked, at most 600 s');
  // A notice made in the middle of the waits answers every one of them at once, and their timers are cleared.
  const started = Date.now();
  notices.push('owner', { kind: 'item', title: 'Call', text: 'Needs you now', mode: 'call', key: 'local:9', status: 'waiting_user' });
  for (const answer of await Promise.all([long, longer, longest])) {
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.notices.map(notice => [notice.seq, notice.mode]), [[1, 'call']]);
  }
  assert.ok(Date.now() - started < 2000, 'answered at once');
  assert.equal(pending.size, 0, 'no timer is left');
  assert.equal(notices.waiters('owner'), 0);
  // The deadline: the timer fires and the poll answers empty.
  const timed = get('?after=1&wait=600', APP);
  await until(() => notices.waiters('owner') === 1, 'waits again');
  const [handle] = [...pending];
  assert.equal(handle.ms, 600_000);
  handle.fn();
  assert.deepEqual((await timed).body, { seq: 1, notices: [] });
  // A request closed in the middle of a long wait frees its waiter and its timer.
  const controller = new AbortController();
  const aborted = fetch(`${url}?after=1&wait=600`, { headers: { cookie: 'sid=ok', ...APP }, signal: controller.signal }).catch(error => error.name);
  await until(() => notices.waiters('owner') === 1, 'the long poll waits');
  controller.abort();
  assert.equal(await aborted, 'AbortError');
  await until(() => notices.waiters('owner') === 0, 'the waiter was freed');
  await until(() => [...pending].every(entry => entry === handle), 'its timer was cleared');
  for (const bad of ['?wait=-1', '?wait=6e2', '?wait=600.5', '?wait=1234567890123456']) assert.equal((await get(bad, APP)).status, 400, bad);
});

test('a closed request frees its waiter, and a poll that ended counts as a connected app for two minutes', async t => {
  const time = clock();
  const notices = queueLib.createAndroidNotices({ now: time.fn });
  const { url } = await startRoute(t, { notices });
  const controller = new AbortController();
  const pending = fetch(`${url}?after=0&wait=25`, { headers: { cookie: 'sid=ok', ...APP }, signal: controller.signal }).catch(error => error.name);
  await until(() => notices.waiters('owner') === 1, 'the poll waits');
  assert.equal(notices.devices('owner')[0].connected, true);
  controller.abort();
  assert.equal(await pending, 'AbortError');
  await until(() => notices.waiters('owner') === 0, 'the waiter was freed');
  assert.equal(notices.connected(), true, 'it ended just now');
  assert.deepEqual(notices.devices('owner').map(device => [device.name, device.app_version]), [['Pixel 8', '2.216.0']]);
  time.now += 121 * 1000;
  assert.equal(notices.connected(), false);
  // A push after the abort has no waiter to wake and breaks nothing.
  notices.push('owner', { kind: 'direct', text: 'after the abort' });
  assert.equal(notices.latestSeq('owner'), 1);
});

test('the long poll needs the login, and server.js mounts it behind the /api gate', async t => {
  const { url, notices } = await startRoute(t);
  notices.push('owner', { kind: 'direct', text: 'secret' });
  const refused = await fetch(`${url}?after=0`, { headers: APP });
  assert.equal(refused.status, 401);
  assert.equal((await refused.json()).error, 'AUTH_REQUIRED');
  assert.equal(notices.connected(), false, 'a request without the login notes no app');
  assert.equal((await fetch(`${url}/devices`)).status, 401);
  const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const gate = source.indexOf("app.use('/api', (req, res, next) => {\n  if (req.path === '/remote/v1'");
  const mount = source.indexOf("app.use('/api/android-notices'");
  assert.ok(gate > 0 && mount > gate, 'mounted after the login gate of /api');
  // The real middleware of the route: the same-origin rule of the other /api routes.
  const real = createAndroidNoticesRouter({ notices });
  assert.ok(real.stack.length >= 3);
});

test('a browser that reads the notices is not an app, and /devices lists the phones', async t => {
  const { get, notices } = await startRoute(t);
  assert.deepEqual((await get('?after=0', { 'User-Agent': 'Mozilla/5.0 Chrome/120' })).body, { seq: 0, notices: [] });
  assert.equal(notices.connected(), false);
  assert.deepEqual((await get('/devices')).body, { devices: [] });
  await get('?after=0', APP);
  const devices = (await get('/devices')).body.devices;
  assert.equal(devices.length, 1);
  assert.deepEqual([devices[0].name, devices[0].app_version, devices[0].connected], ['Pixel 8', '2.216.0', true]);
  assert.match(devices[0].last_seen, /^\d{4}-\d\d-\d\dT/);
});

// ---- Quiet notices and apps of two ages ----

test('a poll without quiet=1 is never handed a quiet notice, sleeps through it and moves past it; a poll with it gets every notice', async t => {
  const { get, notices } = await startRoute(t);
  const oldApp = { ...APP, 'X-T-Agent-Device': 'Old phone' };
  await get('?after=0', oldApp);
  await get('?after=0&quiet=1', APP);
  const older = get('?after=0&wait=25', oldApp);
  const newer = get('?after=0&wait=25&quiet=1', APP);
  await until(() => notices.waiters('owner') === 2, 'both phones wait');
  notices.push('owner', { kind: 'direct', text: 'quiet one', level: 'update', quiet: true });
  assert.deepEqual((await newer).body.notices.map(notice => [notice.text, notice.quiet]), [['quiet one', true]]);
  assert.equal(notices.waiters('owner'), 1, 'the older app sleeps on');
  notices.push('owner', { kind: 'direct', text: 'loud one', level: 'urgent' });
  const got = (await older).body;
  assert.deepEqual([got.seq, got.notices.map(notice => notice.text)], [2, ['loud one']]);
  assert.deepEqual((await get('?after=0&quiet=1', APP)).body.notices.map(notice => notice.text), ['quiet one', 'loud one']);
  notices.push('owner', { kind: 'direct', text: 'quiet two', quiet: true });
  assert.deepEqual((await get('?after=2', oldApp)).body, { seq: 3, notices: [] }, 'the seq moves on');
  assert.deepEqual((await get('?after=3', oldApp)).body, { seq: 3, notices: [] });
  assert.equal(notices.connected(), true);
  assert.equal((await get('?quiet=2', APP)).status, 400);
});

test('the notifier says so when a quiet message reaches no app that knows quiet notices', async () => {
  const notices = queueLib.createAndroidNotices();
  const plugin = createAndroidNotifier({ notices });
  const send = quiet => plugin.notify({ reason: 'direct', mode: 'message', item: null, message: { text: `m${Math.random()}`, quiet }, owner: 'owner' });
  notices.begin('owner', { name: 'Old phone', version: '2.357.0', quiet: false });
  assert.deepEqual(await send(true), { outcome: 'skipped', detail: OLDER_APP });
  assert.deepEqual(await send(false), { outcome: 'sent' });
  notices.begin('owner', { name: 'Pixel 8', version: '2.358.0', quiet: true });
  assert.deepEqual(await send(true), { outcome: 'sent' });
  assert.equal(notices.list('owner', 0).notices.length, 3);
});

// ---- The buttons of a notification ----

async function startItems(t, { items = [], rows = [], copies = null, remoteCall = null } = {}) {
  const store = new Map(items.map(item => [item.id, { ...item }]));
  const updates = [];
  const service = {
    get: id => { if (!store.has(id)) throw new AttentionError('NOT_FOUND', 'Task not found', 404); return store.get(id); },
    update: (id, body, options) => { updates.push([id, body, options]); Object.assign(store.get(id), { status: body.status }); return store.get(id); },
  };
  const db = { prepare: () => ({ get: (id, owner) => rows.find(row => row.id === id && owner === 'owner') }) };
  const remote = { call: remoteCall || (async () => { throw new Error('no remote'); }) };
  const app = express();
  app.use('/act', createAndroidItemsRouter({ db, service, remote, copies: () => copies, clientOrigin: (req, res, next) => next(), requireAuth: (req, res, next) => { if (req.get('cookie') !== 'sid=ok') return res.status(401).json({ error: 'AUTH_REQUIRED' }); req.session = { user: { login: 'owner' } }; return next(); } }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const act = async (key, action, cookie = 'sid=ok') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/act/items/${key}/act`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
    return { status: response.status, body: await response.json() };
  };
  return { act, updates };
}

test('confirm, handled and done change the item as the window does, each only from its states', async t => {
  const { act, updates } = await startItems(t, { items: [{ id: 1, status: 'review' }, { id: 2, status: 'waiting_user' }, { id: 3, status: 'todo', schedule_state: 'due' }, { id: 4, status: 'waiting_user' }, { id: 5, status: 'todo', schedule_state: 'waiting' }] });
  const confirmed = await act('local:1', 'confirm');
  assert.deepEqual([confirmed.status, confirmed.body.id, confirmed.body.status], [200, 1, 'done']);
  assert.equal((await act('local:2', 'handled')).body.status, 'working');
  assert.equal((await act('local:3', 'done')).body.status, 'done');
  assert.equal((await act('local:4', 'done')).body.status, 'done');
  assert.deepEqual(updates.map(([id, body, options]) => [id, body, options.actor]), [
    [1, { status: 'done' }, 'user'],
    [2, { status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Handled' } }, 'user'],
    [3, { status: 'done' }, 'user'],
    [4, { status: 'done' }, 'user'],
  ]);
  for (const [key, action] of [['local:1', 'confirm'], ['local:2', 'handled'], ['local:5', 'done'], ['local:4', 'confirm']]) {
    const refused = await act(key, action);
    assert.deepEqual([refused.status, refused.body.error, typeof refused.body.message], [409, 'WRONG_STATUS', 'string'], `${key} ${action}`);
  }
  for (const action of ['send_back', 'later', 'constructor', '', 5]) assert.equal((await act('local:1', action)).status, 400, String(action));
  for (const key of ['local:99', 'remote:9:1', 'K01:7', 'local:x']) assert.deepEqual([(await act(key, 'confirm')).status], [404], key);
  assert.equal((await act('local:1', 'confirm', 'sid=no')).status, 401);
  assert.equal(updates.length, 4);
});

test('an item of a connected service is changed on its own engine; a copy of an offline one answers as for the window', async t => {
  const calls = [];
  const remoteCall = async (row, { method, path: pathname, body }) => {
    calls.push([row.id, method, pathname, body]);
    return method === 'GET' ? { item: { id: 5, status: 'review' } } : { id: 5, status: 'done' };
  };
  const rows = [{ id: 3 }];
  const live = await startItems(t, { rows, remoteCall });
  assert.deepEqual((await live.act('remote:3:5', 'confirm')).body, { id: 5, status: 'done' });
  assert.deepEqual(calls, [[3, 'GET', '/5', undefined], [3, 'PATCH', '/5', { status: 'done' }]]);
  const copies = { covers: () => true, peerOnline: () => false, nudge() {}, offline: ({ method }) => (method === 'GET' ? { status: 200, body: { item: { id: 5, status: 'review' } } } : { status: 409, body: { error: 'OWNER_OFFLINE' } }) };
  const offline = await startItems(t, { rows, copies });
  const refused = await offline.act('remote:3:5', 'confirm');
  assert.deepEqual([refused.status, refused.body.error, typeof refused.body.message], [409, 'OWNER_OFFLINE', 'string']);
});

test('server.js mounts the buttons of a notification behind the /api gate and before the T-Attention routes', () => {
  const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const gate = source.indexOf("app.use('/api', (req, res, next) => {\n  if (req.path === '/remote/v1'");
  const mount = source.indexOf("app.use('/api/attention/plugins/android'");
  const attention = source.indexOf("app.use('/api/attention', attentionRoutes.router)");
  assert.ok(gate > 0 && mount > gate && attention > mount);
});

test('the key of a relayed notice is accepted by the buttons and changes the item on the engine that owns it', async t => {
  const notices = queueLib.createAndroidNotices();
  const plugin = createAndroidNotifier({ notices });
  notices.begin('owner', { name: 'Pixel 8', version: '2.216.0' });
  const item = { id: 5, title: 'On K01', status: 'waiting_user' };
  await plugin.notify({ reason: 'status', mode: 'message', owner: 'owner', item, origin: { name: 'K01', key: 'remote:3:5' } });
  await plugin.notify({ reason: 'status', mode: 'message', owner: 'owner', item: { ...item, id: 6 }, origin: { name: 'K01', key: null } });
  await plugin.notify({ reason: 'status', mode: 'message', owner: 'owner', item });
  const [relayed, unnamed, own] = notices.list('owner', 0).notices;
  assert.deepEqual([relayed.key, relayed.act_key, relayed.target], ['K01:5', 'remote:3:5', '/']);
  assert.deepEqual([Object.keys(unnamed), Object.keys(own), own.key], [KEYS, KEYS, 'local:5']);
  const calls = [];
  const items = await startItems(t, { rows: [{ id: 3 }], remoteCall: async (row, { method, path: pathname, body }) => { calls.push([row.id, method, pathname, body]); return method === 'GET' ? { item: { id: 5, status: 'waiting_user' } } : { id: 5, status: 'working' }; } });
  assert.equal((await items.act(relayed.act_key, 'handled')).body.status, 'working');
  assert.deepEqual(calls.map(call => call.slice(0, 3)), [[3, 'GET', '/5'], [3, 'PATCH', '/5']]);
  assert.equal(items.updates.length, 0, 'nothing of this engine changed');
});

// ---- The notifier ----

test('the manifest and the notifier: direct, message / call / off, ready only with a connected app', async () => {
  assert.deepEqual([MANIFEST.name, MANIFEST.kind, MANIFEST.modes, MANIFEST.test, MANIFEST.customUi], ['android', 'notifier', ['message', 'call', 'off'], true, 'android']);
  const checked = notify.checkManifest(MANIFEST);
  assert.deepEqual(checked.modes, ['message', 'call', 'off']);
  const notices = queueLib.createAndroidNotices();
  const plugin = createAndroidNotifier({ notices });
  assert.deepEqual([plugin.name, plugin.label, plugin.direct], ['android', 'Android app', true]);
  assert.equal(plugin.ready(), false);
  assert.equal(plugin.whyNotReady(), 'No Android app is connected');
  assert.deepEqual(plugin.status(), { configured: false, summary: 'No Android app is connected' });
  await assert.rejects(plugin.notify({ item: { id: 1, title: 'x', status: 'failed' }, reason: 'status', mode: 'message', owner: 'owner' }), error => error.statusCode === 409 && /No Android app is connected/.test(error.message));
  assert.deepEqual(await plugin.test({}, { owner: 'owner' }), { ok: false, message: 'No Android app is connected' });
  assert.equal(notices.latestSeq('owner'), 0);
  const end = notices.begin('owner', { name: 'Pixel 8', version: '2.216.0' });
  assert.equal(plugin.ready(), true);
  assert.deepEqual(plugin.status(), { configured: true, summary: 'Pixel 8 is connected' });
  notices.begin('owner', { name: 'Tablet', version: '' });
  assert.equal(plugin.status().summary, '2 phones are connected');
  end();
});

test('a call: a notice of the mode call and the outcome call_sent for an app that can ring; a message instead for one that cannot', async () => {
  const notices = queueLib.createAndroidNotices();
  const plugin = createAndroidNotifier({ notices });
  const args = { item: { id: 1, title: 'Deploy', status: 'waiting_user', context: { pending: { text: 'Approve' } } }, reason: 'status', mode: 'call', owner: 'owner' };
  // Not connected: the usual refusal (the caller skips the notifier like any that is not set up).
  await assert.rejects(plugin.notify(args), error => error.statusCode === 409 && /No Android app is connected/.test(error.message));
  // An app of a version before calls: nothing is pushed here, the caller sends a message.
  const old = notices.begin('owner', { name: 'Old phone', version: '2.227.0' });
  assert.equal(compareVersions('2.227.0', CALL_MIN_APP), -1);
  assert.deepEqual(await plugin.notify(args), { fallback: 'message', error: NO_RING });
  assert.equal(notices.latestSeq('owner'), 0, 'no notice for a call that cannot ring');
  assert.deepEqual(await plugin.test({}, { owner: 'owner', kind: 'call' }), { ok: false, message: NO_RING });
  // An app that can ring.
  notices.begin('owner', { name: 'Pixel 8', version: CALL_MIN_APP });
  assert.deepEqual(await plugin.notify(args), { outcome: 'call_sent' });
  const [notice] = notices.list('owner', 0).notices;
  assert.deepEqual([notice.kind, notice.title, notice.text, notice.status, notice.key, notice.target, notice.mode],
    ['item', 'Deploy', 'Approve', 'waiting_user', 'local:1', '/?openAttention=local:1', 'call']);
  // A message mode stays a message, and a direct message is never a call.
  assert.deepEqual(await plugin.notify({ ...args, mode: 'message' }), { outcome: 'sent' });
  assert.deepEqual(await plugin.notify({ reason: 'direct', mode: 'call', message: { text: 'Hello' }, owner: 'owner' }), { outcome: 'sent' });
  assert.deepEqual(notices.list('owner', 1).notices.map(entry => entry.mode), ['message', 'message']);
  // The test call.
  assert.deepEqual(await plugin.test({}, { owner: 'owner', kind: 'call' }), { ok: true, outcome: 'call_sent', message: 'Test call sent to the Android app' });
  const last = notices.list('owner', 3).notices[0];
  assert.deepEqual([last.kind, last.title, last.mode, last.key, last.status], ['test', 'Test call', 'call', null, null]);
  assert.deepEqual(await plugin.test({}, { owner: 'owner', kind: 'message' }), { ok: true, outcome: 'sent', message: 'Test notification sent to the Android app' });
  assert.equal(notices.list('owner', 4).notices[0].mode, 'message');
  old();
});

test('version compare: X.Y.Z, an empty or odd version is older than any', () => {
  const compare = compareVersions;
  assert.deepEqual([compare('2.228.0', '2.228.0'), compare('2.227.9', '2.228.0'), compare('2.228.1', '2.228.0'), compare('3.0.0', '2.999.9'), compare('', '2.228.0'), compare('x', '2.228.0'), compare('2.228.0', ''), compare('', '')], [0, -1, 1, 1, -1, -1, 1, 0]);
});

test('an item becomes a notice with its title, what it waits for, its status, key and the page of its details', async () => {
  const notices = queueLib.createAndroidNotices();
  const plugin = createAndroidNotifier({ notices });
  notices.begin('owner', { name: 'Pixel 8', version: '2.216.0' });
  const push = async args => { await plugin.notify({ reason: 'status', mode: 'message', owner: 'owner', ...args }); return notices.list('owner', notices.latestSeq('owner') - 1).notices[0]; };
  const waiting = await push({ item: { id: 12, title: 'Fix login', status: 'waiting_user', attention_reason: 'because', context: { pending: { text: 'Approve the command' } } } });
  assert.deepEqual(Object.keys(waiting), KEYS);
  assert.deepEqual([waiting.kind, waiting.title, waiting.text, waiting.status, waiting.key, waiting.target, waiting.from, waiting.scheduled],
    ['item', 'Fix login', 'Approve the command', 'waiting_user', 'local:12', '/?openAttention=local:12', null, false]);
  assert.equal((await push({ item: { id: 3, title: 'T', status: 'review', attention_reason: 'Check it' } })).text, 'Check it');
  assert.equal((await push({ item: { id: 3, title: 'T', status: 'failed', result: 'exit 2' } })).text, 'exit 2');
  assert.equal((await push({ item: { id: 3, title: '', status: 'failed' } })).title, 'Failed', 'no title: the status label');
  assert.equal((await push({ item: { id: 3, title: 'T', status: 'review', context: JSON.stringify({ pending: { text: 'from a string' } }) } })).text, 'from a string');
  // The task's own link: a page path or an http(s) address as it is; a bad one falls back to the details page.
  assert.equal((await push({ item: { id: 4, title: 'T', status: 'review', link_url: '/h5?task=9' } })).target, '/h5?task=9');
  assert.equal((await push({ item: { id: 4, title: 'T', status: 'review', link_url: 'https://pr.example.com/1' } })).target, 'https://pr.example.com/1');
  assert.equal((await push({ item: { id: 4, title: 'T', status: 'review', link_url: 'javascript:alert(1)' } })).target, '/?openAttention=local:4');
  // The public page link of the rules is never the target: the app opens its own address.
  assert.equal((await push({ item: { id: 4, title: 'T', status: 'review' }, link: 'https://public.example.com/' })).target, '/?openAttention=local:4');
  // A reminder that came due.
  const reminder = await push({ item: { id: 5, title: 'Pay rent', status: 'todo', schedule_state: 'due' } });
  assert.deepEqual([reminder.status, reminder.scheduled], ['todo', true]);
  assert.equal((await push({ item: { id: 5, title: 'Pay rent', status: 'todo', schedule_state: 'waiting' } })).scheduled, false);
  // An item of another engine (relayed): the origin is "from", its key holds the origin, a page path of its own is not used here.
  const relayed = await push({ item: { id: 7, title: 'On K01', status: 'waiting_user', link_url: '/h5?task=1' }, origin: { name: 'K01' } });
  assert.deepEqual([relayed.from, relayed.key, relayed.target], ['K01', 'K01:7', '/']);
  assert.equal((await push({ item: { id: 7, title: 'On K01', status: 'waiting_user', link_url: 'https://pr.example.com/2' }, origin: { name: 'K01' } })).target, 'https://pr.example.com/2');
});

test('a direct message and the Settings test become notices', async () => {
  const notices = queueLib.createAndroidNotices();
  const plugin = createAndroidNotifier({ notices });
  notices.begin('owner', { name: 'Pixel 8', version: '2.216.0' });
  await plugin.notify({ reason: 'direct', mode: 'message', item: null, message: { title: 'Build', text: 'The long build finished', from: 'Fix CI · Claude 1' }, link: 'https://t.example.com/', owner: 'owner' });
  await plugin.notify({ reason: 'direct', mode: 'message', item: null, message: { text: 'No title' }, link: '', owner: 'owner' });
  const [build, plain] = notices.list('owner', 0).notices;
  assert.deepEqual([build.kind, build.title, build.text, build.from, build.status, build.key, build.target], ['direct', 'Build', 'The long build finished', 'Fix CI · Claude 1', null, null, 'https://t.example.com/']);
  assert.deepEqual([plain.title, plain.target], ['Message from an agent', '/']);
  await assert.rejects(plugin.notify({ reason: 'direct', mode: 'message', message: { text: '  ' }, owner: 'owner' }), /no text/);
  const result = await plugin.test({}, { owner: 'owner', kind: 'message', link: 'https://x.example.com/' });
  assert.deepEqual(result, { ok: true, outcome: 'sent', message: 'Test notification sent to the Android app' });
  const last = notices.list('owner', 2).notices[0];
  assert.deepEqual([last.kind, last.title, last.target, last.key, last.status], ['test', 'Test message', '/', null, null]);
});

test('the notifier loads through services/attention-notify.js and a test through the Settings goes to the queue', async t => {
  const real = notify.scanNotifiers().loaded.find(entry => entry.plugin.name === 'android');
  assert.ok(real, 'the bundled plugin loads');
  assert.equal(real.plugin.label, 'Android app');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const notices = queueLib.createAndroidNotices();
  const service = notify.createAttentionNotify({ db, sessionSecret: SECRET, getOwner: () => 'owner', notifiers: [createAndroidNotifier({ notices })], manifests: { android: MANIFEST }, log: () => {} });
  t.after(() => service.stop());
  assert.deepEqual(await service.testPlugin('android', 'owner'), { ok: false, message: 'No Android app is connected' });
  notices.begin('owner', { name: 'Pixel 8', version: '2.216.0' });
  const answer = await service.testPlugin('android', 'owner');
  assert.deepEqual(answer, { ok: true, message: 'Test notification sent to the Android app' });
  assert.deepEqual(notices.list('owner', 0).notices.map(notice => [notice.kind, notice.title]), [['test', 'Test message']], 'the owner reached the plugin');
  const row = service.overview('owner').find(entry => entry.name === 'android');
  assert.deepEqual([row.configured, row.summary, row.customUi, row.test], [true, 'Pixel 8 is connected', 'android', true]);
  // The rules can set Call, Message or Off per status for the Android app.
  const saved = service.saveRules('owner', { modes: { android: { waiting_user: 'call', failed: 'off' } } });
  assert.deepEqual([saved.modes.android.waiting_user, saved.modes.android.failed], ['call', 'off']);
  // The Settings test of the call goes to the queue as a call.
  assert.deepEqual(await real.plugin.test({}, { kind: 'call' }), { ok: false, message: 'No Android app is connected' });
});

// ---- Linked engines ----

const settle = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const fakeTimers = () => ({ setTimeout: () => 0, clearTimeout: () => {}, fire() {} });
const fakeBus = () => {
  const listeners = new Set();
  return { onChange: fn => { listeners.add(fn); return () => listeners.delete(fn); }, emit: change => { for (const fn of listeners) fn(change); } };
};
const item = (id, status, extra = {}) => ({ id, title: `Item ${id}`, status, source: 'claude', attention_reason: null, link_url: null, ...extra });
const change = (next, previous = null, actor = 'claude') => ({ kind: previous ? 'updated' : 'created', item: next, previous, event: { actor } });

// One engine: its database, the notify service with the real android notifier over its own queue, the relay, the Engine router and a small HTTP server.
// `phone`: an app is connected to this engine. older: a version before the Android relay (it reports no `android` in its status).
// version: the version of its app; older: an engine of a version before calls (its notifier pushes the notice as a message and answers a call with
// "fallback"); refuseCalls: its relay endpoint answers 400 INVALID_MODE to the mode call (seen from the engines linked to it).
// These tests are about the delivery: the line of the updates list (and the level of the answer) is left out of an answer (test/attention-notify.test.js).
function notifierLinesOnly(service) {
  const send = service.sendDirect;
  service.sendDirect = async input => ({ results: (await send(input)).results.filter(result => result.notifier !== 'updates') });
}
async function makeDevice(t, name, { phone = false, version = '2.216.0', older = false, clock = { now: Date.parse('2026-12-07T12:00:00Z') } } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const bus = fakeBus();
  const logs = [];
  const notices = queueLib.createAndroidNotices({ now: () => clock.now });
  const device = { name, instanceId: ID[name], notices, bus, logs, clock, links: [], received: [], peersOf: [], db };
  const base = createAndroidNotifier({ notices });
  const notifier = older ? { ...base, async notify(args) { await base.notify({ ...args, mode: 'message' }); return args.mode === 'call' ? { fallback: 'message', error: 'The Android app cannot make calls' } : { outcome: 'sent' }; } } : base;
  device.service = notify.createAttentionNotify({
    db, sessionSecret: SECRET, onChange: bus.onChange, getOwner: () => 'owner', notifiers: [notifier], manifests: { android: MANIFEST },
    log: (level, message) => logs.push(`${level} ${message}`), now: () => clock.now, timers: fakeTimers(),
  });
  device.service.saveRules('owner', { messageDelayMinutes: 0, callDelayMinutes: 0, updates: 'bubble' });
  notifierLinesOnly(device.service);
  const listeners = new Set();
  device.serviceLinks = {
    peers: () => device.peersOf.map(peer => ({ ...peer })),
    linkForToken: token => device.links.find(link => link.token === token) || null,
    onChange: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    emit: id => { for (const fn of listeners) fn(id); },
    noteUnauthorized() {},
  };
  const request = async (url, route, token, options) => {
    if (device.refuseCalls && options && options.body && options.body.mode === 'call') throw Object.assign(new Error('INVALID_MODE'), { statusCode: 400, code: 'INVALID_MODE' });
    return realRequest(url, route, token, options);
  };
  device.relay = createAttentionRelay({ db, notify: device.service, serviceLinks: device.serviceLinks, request, identity: () => ({ instance_id: device.instanceId, name }), now: () => clock.now, log: () => {} });
  device.service.setRelay(device.relay);
  device.relay.start();
  const app = express();
  app.use((req, res, next) => { const entry = { method: req.method, path: req.path, raw: '' }; device.received.push(entry); req.on('data', chunk => { entry.raw += chunk; }); next(); });
  app.get('/v1/info', (req, res) => res.json({ engine_version: 'test', capabilities: [CAPABILITY] }));
  const fakeEngineAuth = () => (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/.exec(req.get('authorization') || '');
    if (!match) return res.status(401).json({ error: 'ENGINE_TOKEN_REQUIRED' });
    req.engineAuth = { tokenId: match[1] };
    return next();
  };
  app.use('/v1/attention/notify-relay', createEngineRouter({ getRelay: () => device.relay, serviceLinks: device.serviceLinks, requireEngineAuth: fakeEngineAuth }));
  app.use('/api/attention-notify', device.service.createRouter({ clientOrigin: (req, res, next) => next(), requireAuth: (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  device.url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { device.service.stop(); device.relay.stop(); return new Promise(resolve => server.close(resolve)); });
  device.connect = () => notices.begin('owner', { name: `${name} phone`, version });
  if (phone) device.phoneEnd = device.connect();
  return device;
}
function link(a, b, { online = true } = {}) {
  for (const [from, to] of [[a, b], [b, a]]) {
    const token = `tae_${from.name}-to-${to.name}-link-token`;
    from.peersOf.push({ id: `link-${from.name}-${to.name}`, name: to.name, online, remoteServerId: from.peersOf.length + 1, instanceId: to.instanceId, baseUrl: to.url, token });
    to.links.push({ id: `link-${to.name}-${from.name}`, token, peer_instance_id: from.instanceId, name: from.name, revoked: false });
  }
  for (const device of [a, b]) for (const record of device.links) record.remote_server_id = device.peersOf.find(peer => peer.name === record.name).remoteServerId;
}
const setOnline = (device, peerName, online) => { device.peersOf.find(peer => peer.name === peerName).online = online; device.serviceLinks.emit(`link-${device.name}-${peerName}`); };
const relayPosts = device => device.received.filter(entry => entry.method === 'POST' && entry.path === '/v1/attention/notify-relay');
const noticesOf = device => device.notices.list('owner', 0).notices;
const recentAndroid = device => device.service.recent().filter(entry => entry.notifier === 'android');

test('an item decided on an engine without an app is relayed to the linked engine that has one, and shown there once', async t => {
  const main = await makeDevice(t, 'A'); // the main engine: it holds the tasks and decides; no phone is paired with it
  const other = await makeDevice(t, 'B', { phone: true }); // the phone is paired with B
  link(main, other);
  main.bus.emit(change(item(7, 'waiting_user', { link_url: '/h5?task=3', context: { pending: { text: 'Approve the command' }, excerpt: 'never sent' } }), item(7, 'working')));
  await until(() => noticesOf(other).length === 1 && recentAndroid(main).some(entry => entry.outcome === 'relayed'), 'B shows it');
  const [notice] = noticesOf(other);
  assert.deepEqual([notice.kind, notice.title, notice.text, notice.status, notice.from, notice.key, notice.target, notice.scheduled],
    ['item', 'Item 7', 'Approve the command', 'waiting_user', 'A', 'A:7', '/', false]);
  // The key B's own window gives the item: the buttons of the notification act by it.
  assert.equal(notice.act_key, `remote:${other.links[0].remote_server_id}:7`);
  assert.equal(noticesOf(main).length, 0, 'A made no notice itself');
  assert.equal(relayPosts(other).length, 1, 'one delivery');
  assert.equal(JSON.parse(relayPosts(other)[0].raw).notifier, 'android');
  assert.equal(JSON.parse(relayPosts(other)[0].raw).item.context.excerpt, undefined, 'the excerpt never travels');
  const relayed = recentAndroid(main).find(entry => entry.outcome === 'relayed');
  assert.deepEqual([relayed.via, relayed.detail], ['B', 'sent']);
  const onB = recentAndroid(other)[0];
  assert.deepEqual([onB.outcome, onB.origin], ['sent', 'A']);
  // The same status again within ten minutes is a duplicate on A: nothing more reaches B.
  main.bus.emit(change(item(7, 'waiting_user'), item(7, 'working')));
  await settle();
  assert.equal(recentAndroid(main)[0].outcome, 'duplicate');
  assert.equal(noticesOf(other).length, 1);
  // The plugin row of A says where it is sent; the page of A is told through B.
  const row = main.service.overview('owner').find(entry => entry.name === 'android');
  assert.deepEqual([row.configured, row.summary], [true, 'Sent through B']);
  assert.deepEqual(main.relay.view('android').sender, { name: 'B', self: false, online: true });
  assert.deepEqual(other.relay.view('android').sender, { name: 'B', self: true, online: true });
});

// ---- Calls ----

const callRules = device => device.service.saveRules('owner', { modes: { android: { waiting_user: 'call' } } });

test('a call on the engine with the phone: a call notice, the outcome call_sent; an app that cannot ring gets one message; no app, nothing', async t => {
  const a = await makeDevice(t, 'A', { phone: true, version: CALL_MIN_APP });
  callRules(a);
  a.bus.emit(change(item(7, 'waiting_user', { context: { pending: { text: 'Approve the command' } } }), item(7, 'working')));
  await until(() => recentAndroid(a).length >= 1, 'the call');
  assert.deepEqual(recentAndroid(a).map(entry => [entry.mode, entry.outcome]), [['call', 'call_sent']]);
  const [notice] = noticesOf(a);
  assert.deepEqual([notice.mode, notice.key, notice.status, notice.text], ['call', 'local:7', 'waiting_user', 'Approve the command']);
  // The same item and status again is a duplicate (the dedupe window of every notifier).
  a.bus.emit(change(item(7, 'waiting_user'), item(7, 'working')));
  await settle();
  assert.equal(recentAndroid(a)[0].outcome, 'duplicate');
  assert.equal(noticesOf(a).length, 1);
  // Over the hourly limit of calls: a message instead.
  a.service.saveRules('owner', { rateLimit: { message: 20, call: 1 } });
  a.bus.emit(change(item(8, 'waiting_user'), item(8, 'working')));
  await until(() => noticesOf(a).length === 2, 'the message');
  assert.deepEqual(noticesOf(a)[1].mode, 'message');
  assert.deepEqual(recentAndroid(a).slice(0, 2).map(entry => entry.outcome), ['fallback_sent', 'rate_limited']);

  // An app of a version that cannot ring: the call becomes one message.
  const old = await makeDevice(t, 'B', { phone: true, version: '2.227.0' });
  callRules(old);
  old.bus.emit(change(item(3, 'waiting_user'), item(3, 'working')));
  await until(() => recentAndroid(old).some(entry => entry.outcome === 'fallback_sent'), 'the message');
  assert.deepEqual(recentAndroid(old).map(entry => entry.outcome).reverse(), ['call_failed', 'fallback_sent']);
  assert.equal(recentAndroid(old).find(entry => entry.outcome === 'call_failed').detail, NO_RING);
  assert.deepEqual(noticesOf(old).map(notice => notice.mode), ['message'], 'one notice, as a message');

  // No app connected and no engine to relay to: skipped quietly like any notifier that is not set up.
  const none = await makeDevice(t, 'C');
  callRules(none);
  none.bus.emit(change(item(4, 'waiting_user'), item(4, 'working')));
  await settle();
  assert.deepEqual(recentAndroid(none).map(entry => entry.outcome).filter(outcome => outcome !== 'skipped'), []);
  assert.equal(noticesOf(none).length, 0);
});

test('a call relayed to the linked engine that has the app: the mode travels, the call rings there', async t => {
  const main = await makeDevice(t, 'A');
  const other = await makeDevice(t, 'B', { phone: true, version: CALL_MIN_APP });
  link(main, other);
  callRules(main);
  main.bus.emit(change(item(7, 'waiting_user', { context: { pending: { text: 'Approve' } } }), item(7, 'working')));
  await until(() => noticesOf(other).length === 1 && recentAndroid(main).some(entry => entry.outcome === 'relayed'), 'B rings');
  assert.equal(JSON.parse(relayPosts(other)[0].raw).mode, 'call');
  const [notice] = noticesOf(other);
  assert.deepEqual([notice.mode, notice.key, notice.from, notice.title], ['call', 'A:7', 'A', 'Item 7']);
  const relayed = recentAndroid(main).find(entry => entry.outcome === 'relayed');
  assert.deepEqual([relayed.mode, relayed.via, relayed.detail], ['call', 'B', 'call_sent']);
  assert.deepEqual([recentAndroid(other)[0].mode, recentAndroid(other)[0].outcome], ['call', 'call_sent']);
});

test('a call relayed to an engine of a version before calls: it answers with a message, and the recent list says so', async t => {
  const main = await makeDevice(t, 'A');
  const other = await makeDevice(t, 'B', { phone: true, older: true });
  link(main, other);
  callRules(main);
  main.bus.emit(change(item(7, 'waiting_user'), item(7, 'working')));
  await until(() => recentAndroid(main).some(entry => entry.outcome === 'relayed'), 'B answers');
  assert.equal(JSON.parse(relayPosts(other)[0].raw).mode, 'call', 'the mode was sent');
  assert.deepEqual(noticesOf(other).map(notice => notice.mode), ['message'], 'the older engine shows messages only (its own fallback sends the notice again, with the same key: the newer one replaces it)');
  const relayed = recentAndroid(main).find(entry => entry.outcome === 'relayed');
  assert.deepEqual([relayed.mode, relayed.via, relayed.detail], ['call', 'B', 'fallback_sent']);
});

test('a sender that refuses the mode call (400 INVALID_MODE) is sent a message instead, and the recent list says it', async t => {
  const main = await makeDevice(t, 'A');
  const other = await makeDevice(t, 'B', { phone: true, version: CALL_MIN_APP });
  main.refuseCalls = true;
  link(main, other);
  callRules(main);
  main.bus.emit(change(item(7, 'waiting_user'), item(7, 'working')));
  await until(() => noticesOf(other).length === 1 && recentAndroid(main).some(entry => entry.outcome === 'relayed'), 'B shows a message');
  assert.deepEqual(noticesOf(other).map(notice => notice.mode), ['message']);
  assert.deepEqual(relayPosts(other).map(entry => JSON.parse(entry.raw).mode), ['message'], 'only the message reached B');
  const lines = recentAndroid(main).map(entry => [entry.mode, entry.outcome]).reverse();
  assert.deepEqual(lines, [['call', 'call_failed'], ['message', 'relayed']]);
  assert.equal(recentAndroid(main).find(entry => entry.outcome === 'call_failed').detail, 'The sender device needs a T-Agent update');
});

test('the Settings test call: here, and through the engine that has the app', async t => {
  const a = await makeDevice(t, 'A');
  const b = await makeDevice(t, 'B', { phone: true, version: CALL_MIN_APP });
  link(a, b);
  const router = (device, body) => new Promise((resolve, reject) => {
    const request = http.request(`${device.url}/api/attention-notify/android/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, response => {
      let raw = '';
      response.on('data', chunk => { raw += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(raw) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
  const through = await router(a, { kind: 'call' });
  assert.deepEqual([through.status, through.body.ok, through.body.outcome, through.body.via], [200, true, 'call_sent', 'B']);
  assert.deepEqual(noticesOf(b).map(notice => [notice.kind, notice.title, notice.mode]), [['test', 'Test call', 'call']]);
  const here = await router(b, { kind: 'call' });
  assert.deepEqual([here.status, here.body.ok, here.body.outcome, here.body.message], [200, true, 'call_sent', 'Test call sent to the Android app']);
  const message = await router(b, { kind: 'message' });
  assert.deepEqual([message.body.outcome, noticesOf(b).at(-1).mode], ['sent', 'message']);
});

test('with an app on both engines each engine shows its own deliveries: nothing is relayed, so nothing shows twice', async t => {
  const a = await makeDevice(t, 'A', { phone: true });
  const b = await makeDevice(t, 'B', { phone: true });
  link(a, b);
  await a.relay.refreshStale();
  await b.relay.refreshStale();
  a.bus.emit(change(item(1, 'waiting_user'), item(1, 'working')));
  b.bus.emit(change(item(2, 'failed'), item(2, 'working')));
  await until(() => noticesOf(a).length === 1 && noticesOf(b).length === 1, 'each shows its own');
  assert.deepEqual([noticesOf(a)[0].key, noticesOf(b)[0].key], ['local:1', 'local:2']);
  assert.equal(relayPosts(a).length + relayPosts(b).length, 0, 'no relay at all');
  // A direct message too.
  const answer = await a.service.sendDirect({ title: 'Build', text: 'The long build finished', via: ['android'] });
  assert.deepEqual(answer, { results: [{ notifier: 'android', outcome: 'sent' }] });
  assert.equal(noticesOf(a).length, 2);
  assert.equal(noticesOf(b).length, 1);
  assert.equal(relayPosts(b).length, 0);
});

test('a delivery goes to one linked engine only when several have an app, the same one from every engine', async t => {
  const a = await makeDevice(t, 'A');
  const b = await makeDevice(t, 'B', { phone: true });
  const c = await makeDevice(t, 'C', { phone: true });
  link(a, b);
  link(a, c);
  await a.relay.refreshStale();
  a.bus.emit(change(item(3, 'review'), item(3, 'working')));
  await until(() => noticesOf(b).length + noticesOf(c).length >= 1, 'a phone shows it');
  await settle();
  assert.deepEqual([noticesOf(b).length, noticesOf(c).length], [1, 0], 'the smallest instance id');
  assert.equal(relayPosts(c).length, 0);
  // B's phone goes away: the next delivery goes to C.
  b.phoneEnd(); // B's app stops polling
  b.clock.now += 5 * 60 * 1000; // every engine has a clock of its own: B's app has not polled for five minutes, and A asks again
  a.clock.now += 5 * 60 * 1000;
  await a.relay.refreshStale();
  a.bus.emit(change(item(4, 'review'), item(4, 'working')));
  await until(() => noticesOf(c).length === 1, 'C shows it after B lost its phone', 6000);
  assert.equal(noticesOf(b).length, 1);
});

test('a direct message (tcli notify --via android) is relayed to the engine with an app', async t => {
  const a = await makeDevice(t, 'A');
  const b = await makeDevice(t, 'B', { phone: true });
  link(a, b);
  const status = await a.service.directStatus('owner');
  assert.deepEqual(status.notifiers, [{ name: 'android', label: 'Android app', enabled: true, ready: true, via: 'B' }]);
  const answer = await a.service.sendDirect({ title: 'Build', text: 'The long build finished', from: 'Fix CI · Claude 1', link: 'https://a.example.com/x', via: 'android' });
  assert.deepEqual(answer, { results: [{ notifier: 'android', outcome: 'relayed', detail: 'sent', via: 'B' }] });
  const [notice] = noticesOf(b);
  assert.deepEqual([notice.kind, notice.title, notice.text, notice.from, notice.target], ['direct', 'Build', 'The long build finished', 'Fix CI · Claude 1', 'https://a.example.com/x']);
  const posted = JSON.parse(relayPosts(b).at(-1).raw);
  assert.deepEqual(Object.keys(posted).sort(), ['link', 'message', 'mode', 'notifier', 'reason']);
  assert.equal(posted.reason, 'direct');
  assert.equal(noticesOf(a).length, 0);
  // The second one inside a minute is a duplicate, decided on A.
  assert.equal((await a.service.sendDirect({ title: 'Build', text: 'The long build finished', via: 'android' })).results[0].outcome, 'duplicate');
  assert.equal(relayPosts(b).length, 1);
});

test('the Settings test on an engine without an app goes through the engine that has one', async t => {
  const a = await makeDevice(t, 'A');
  const b = await makeDevice(t, 'B', { phone: true });
  link(a, b);
  const answer = await a.service.testPlugin('android', 'owner');
  assert.deepEqual(answer, { ok: true, message: 'Test notification sent to the Android app' });
  const [notice] = noticesOf(b);
  assert.deepEqual([notice.kind, notice.title], ['test', 'Test message']);
  assert.equal(noticesOf(a).length, 0);
});

test('no app anywhere: nothing is recorded for a status change; an engine that lost its app answers NOT_SENDER', async t => {
  const a = await makeDevice(t, 'A');
  const b = await makeDevice(t, 'B');
  link(a, b);
  await a.relay.refreshStale(); // B reports no app: fresh
  a.bus.emit(change(item(1, 'waiting_user'), item(1, 'working')));
  await settle();
  assert.deepEqual(recentAndroid(a), [], 'not even a skipped line in the recent list');
  assert.equal(relayPosts(b).length, 0);
  assert.equal(a.relay.canReach('android'), false);
  assert.equal(a.relay.canReach('widget'), false);
  assert.equal(a.relay.canReach('telegram'), true);
  assert.deepEqual((await a.service.sendDirect({ text: 'x' })).results, [{ notifier: 'android', outcome: 'skipped', detail: 'not set up' }], 'kept, and no phone to show it');
  // A relayed delivery to an engine whose app is gone is refused, so the origin asks again before the next one.
  const linkA = b.links.find(entry => entry.name === 'A');
  await assert.rejects(b.relay.accept(linkA, { notifier: 'android', mode: 'message', reason: 'status', item: item(2, 'failed'), link: '' }), error => error.statusCode === 409 && error.message === 'NOT_SENDER');
  await assert.rejects(b.relay.accept(linkA, { notifier: 'android', mode: 'message', reason: 'direct', message: { text: 'hi' }, link: '' }), error => error.statusCode === 409);
  await assert.rejects(b.relay.acceptTest(linkA, { notifier: 'android', kind: 'message' }), error => error.statusCode === 409);
  assert.equal(noticesOf(b).length, 0);
  // With an app it is accepted.
  b.connect();
  const ok = await b.relay.accept(linkA, { notifier: 'android', mode: 'message', reason: 'status', item: { ...item(2, 'failed'), schedule_state: 'due' }, link: '' });
  assert.equal(ok.outcome, 'sent');
  assert.equal(noticesOf(b)[0].from, 'A');
  // The relay refuses a bad notifier or reason as before.
  await assert.rejects(b.relay.accept(linkA, { notifier: 'email', mode: 'message', reason: 'direct', message: { text: 'x' } }), error => error.statusCode === 400);
});

test('an engine that may have an app (not asked yet, or asked a while ago) is tried; one that said it has none is not', async t => {
  const clock = { now: Date.parse('2026-12-07T12:00:00Z') };
  const a = await makeDevice(t, 'A', { clock });
  const b = await makeDevice(t, 'B', { clock });
  link(a, b);
  assert.equal(a.relay.canReach('android'), true, 'B was not asked yet');
  await a.relay.refreshStale();
  assert.equal(a.relay.canReach('android'), false, 'B said it has none');
  clock.now += 61 * 1000;
  assert.equal(a.relay.canReach('android'), true, 'a minute later it is asked again');
  b.connect();
  clock.now += 61 * 1000;
  await a.relay.refreshStale();
  assert.equal(a.relay.canReach('android'), true, 'B reported an app');
  setOnline(a, 'B', false);
  assert.equal(a.relay.canReach('android'), false, 'an offline engine does not count');
  assert.equal(a.relay.androidSender().none, true);
});

test('the status of an engine tells whether its app is connected', async t => {
  const b = await makeDevice(t, 'B');
  const a = await makeDevice(t, 'A');
  link(a, b);
  const status = () => fetch(`${b.url}/v1/attention/notify-relay/status`, { headers: { authorization: `Bearer ${b.links[0].token}` } }).then(response => response.json());
  assert.deepEqual((await status()).notifiers, { telegram: { ready: false }, android: { ready: false, holds: false, seen_at: null }, widget: { ready: false } });
  b.connect();
  assert.deepEqual((await status()).notifiers.android, { ready: true, holds: false, seen_at: b.clock.now });
  // Switched off in the plugin settings: not ready.
  b.service.savePluginConfig('android', 'owner', { enabled: false });
  assert.deepEqual((await status()).notifiers.android, { ready: false, holds: false, seen_at: b.clock.now });
});

test('the phone paired with the main engine: items of the main engine are shown on it with no relay at all', async t => {
  // "With a main engine" in docs/design/attention-notifiers.md: the notifiers run on the main engine only, so its change bus carries every task, also those
  // changed through another engine. The common case is the phone paired with the main: it is ready there, and nothing travels over the link.
  const main = await makeDevice(t, 'A', { phone: true });
  const other = await makeDevice(t, 'B');
  link(main, other);
  main.bus.emit(change(item(10, 'waiting_user', { context: { pending: { text: 'Pick one' } } }), item(10, 'working'), 'user'));
  main.bus.emit(change(item(11, 'todo', { schedule_state: 'due' }), item(11, 'todo', { schedule_state: 'waiting' })));
  await until(() => noticesOf(main).length === 1, 'shown on the main engine');
  assert.deepEqual([noticesOf(main)[0].key, noticesOf(main)[0].text], ['local:10', 'Pick one']);
  main.bus.emit({ ...change(item(12, 'todo', { schedule_state: 'due', title: 'Pay rent', last_fired_at: '2026-12-07T08:00:00Z' }), item(12, 'todo')), scheduled_due: true });
  await until(() => noticesOf(main).length === 2, 'a reminder');
  const reminder = noticesOf(main)[1];
  assert.deepEqual([reminder.title, reminder.scheduled, reminder.status], ['Pay rent', true, 'todo']);
  assert.equal(relayPosts(main).length + relayPosts(other).length, 0);
  // A tcli notify in a terminal of the other engine reaches the phone of the main.
  const answer = await other.service.sendDirect({ text: 'From a terminal of B', via: 'android' });
  assert.deepEqual(answer.results, [{ notifier: 'android', outcome: 'relayed', detail: 'sent', via: 'A' }]);
  assert.equal(noticesOf(main).at(-1).text, 'From a terminal of B');
});

// ---- The page card ----

test('the phones of the notifier card: connected now, last seen with its time, and bad input is no phones', async () => {
  const { lastSeenText, phoneRows } = await import('../scripts/h5-shell/android-phones-model.mjs');
  const now = Date.parse('2026-12-07T12:00:00Z');
  const ago = ms => new Date(now - ms).toISOString();
  assert.equal(lastSeenText(ago(20 * 1000), now), 'last seen just now');
  assert.equal(lastSeenText(ago(5 * 60 * 1000), now), 'last seen 5 min ago');
  assert.equal(lastSeenText(ago(3 * 3600 * 1000), now), 'last seen 3 h ago');
  assert.equal(lastSeenText(ago(30 * 3600 * 1000), now), 'last seen yesterday');
  assert.equal(lastSeenText(ago(4 * 86400 * 1000), now), 'last seen 4 days ago');
  assert.equal(lastSeenText('nope', now), 'last seen a while ago');
  assert.deepEqual(phoneRows({ devices: [
    { name: 'Pixel 8', app_version: '2.216.0', connected: true, last_seen: ago(0) },
    { name: 'Tablet', app_version: null, connected: false, last_seen: ago(7 * 60 * 1000) },
    { name: '', connected: true }, null, { connected: true },
  ] }, now), [
    { name: 'Pixel 8', version: '2.216.0', connected: true, state: 'connected now' },
    { name: 'Tablet', version: '', connected: false, state: 'last seen 7 min ago' },
  ]);
  assert.deepEqual(phoneRows(null, now), []);
  assert.deepEqual(phoneRows({ devices: 'x' }, now), []);
  // Every word the card shows has a Chinese text (public/js/i18n-zh-*.js).
  const ui = fs.readFileSync(path.join(ROOT, 'public', 'js', 'i18n-zh-ui.js'), 'utf8');
  const extra = fs.readFileSync(path.join(ROOT, 'public', 'js', 'i18n-zh-extra.js'), 'utf8');
  for (const word of ['Phones', 'App version', 'connected now', 'last seen just now', 'last seen yesterday']) assert.ok(ui.includes(`"${word}":`), word);
  for (const word of ['last seen {1} min ago', 'last seen {1} h ago', 'last seen {1} days ago']) assert.ok(extra.includes(`'${word}':`), word);
});

// ---- Kept notices ("Kept notices" in docs/design/attention-notifiers.md) ----

const stateDb = () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
};
const PHONE = { name: 'Pixel 8', version: '2.300.0', quiet: true };
// A queue over a saved state; a new one over the same db is the server after a restart.
const keptQueue = (db, time, options = {}) => queueLib.createAndroidNotices({ now: time.fn, store: queueLib.createNoticesStore({ db, sessionSecret: SECRET }), ...options });
// A phone that polled once and left: known, not connected.
const leave = (queue, time, app = PHONE) => { queue.begin('owner', app)(); time.now += 3 * 60 * 1000; };
const texts = answer => answer.notices.map(notice => notice.text);

test('notices survive a restart: the old `after` gets them once, and not again after a second restart', () => {
  const db = stateDb();
  const time = clock();
  const first = keptQueue(db, time);
  first.begin('owner', PHONE)();
  const seen = first.push('owner', { kind: 'direct', text: 'already shown' });
  assert.ok(seen.seq > time.now && !('held' in seen), 'the numbers start at the time, and held is never shown');
  time.now += 3 * 60 * 1000;
  first.push('owner', { kind: 'direct', text: 'while away' });
  first.push('owner', { kind: 'item', mode: 'call', title: 'a call', key: 'local:1' });
  first.push('owner', { kind: 'test', title: 'a test' });

  time.now += 1000;
  const second = keptQueue(db, time);
  assert.equal(second.connected(), false, 'a known phone is not connected until it polls, however short the restart');
  assert.equal(second.holds(), true);
  second.begin('owner', PHONE)();
  const answer = second.list('owner', seen.seq);
  assert.deepEqual(texts(answer), ['while away'], 'calls and tests are not saved');
  assert.deepEqual(Object.keys(answer.notices[0]), KEYS);
  assert.equal(answer.seq >= time.now - 1000, true);

  time.now += 1000;
  const third = keptQueue(db, time);
  assert.deepEqual(texts(third.list('owner', answer.seq)), [], 'and not again');
  assert.equal(third.list('owner', answer.seq).reset, undefined);
  assert.ok(third.push('owner', { kind: 'direct', text: 'next' }).seq > answer.seq);
  const raw = db.prepare("SELECT value FROM system_state WHERE key = 'android-notices:owner'").get().value;
  assert.doesNotMatch(raw, /while away|Pixel/, 'encrypted');
});

test('a phone is known for 7 days, its saved time is written at most every 10 minutes, and a failing save breaks nothing', () => {
  const time = clock();
  const saves = [];
  const queue = queueLib.createAndroidNotices({ now: time.fn, store: { load: () => null, save: (owner, value) => saves.push(value) } });
  assert.equal(queue.holds(), false, 'no phone is known');
  for (let minute = 0; minute < 25; minute += 1) { queue.begin('owner', PHONE)(); time.now += 60 * 1000; }
  assert.equal(saves.length, 3, 'new, then after 10 and 20 minutes');
  queue.begin('owner', { ...PHONE, version: '2.301.0' })();
  assert.equal(saves.length, 4, 'a change is saved at once');
  time.now += queueLib.KNOWN_PHONE_MS - 60 * 1000;
  assert.equal(queue.holds(), true);
  time.now += 2 * 60 * 1000;
  assert.equal(queue.holds(), false);
  const broken = queueLib.createAndroidNotices({ now: time.fn, store: { load: () => { throw new Error('broken'); }, save: () => { throw new Error('full'); } } });
  broken.begin('owner', PHONE)();
  assert.equal(broken.push('owner', { kind: 'direct', text: 'still pushed' }).text, 'still pushed');
});

test('held notices: the latest per key, at most 20 loud and 20 quiet, none older than 24 hours', () => {
  const time = clock();
  const queue = keptQueue(stateDb(), time);
  leave(queue, time);
  queue.push('owner', { kind: 'item', title: 'x', text: 'old state', status: 'waiting_user', key: 'local:1' });
  queue.push('owner', { kind: 'item', title: 'x', text: 'new state', status: 'review', key: 'local:1' });
  assert.deepEqual(texts(queue.list('owner', 0)), ['new state']);
  for (let index = 1; index <= 25; index += 1) {
    queue.push('owner', { kind: 'direct', text: `loud ${index}` });
    queue.push('owner', { kind: 'direct', text: `quiet ${index}`, quiet: true });
  }
  const answer = queue.list('owner', 0);
  assert.equal(queueLib.HELD_MAX, 20);
  assert.deepEqual([answer.notices.filter(notice => !notice.quiet).length, answer.notices.filter(notice => notice.quiet).length], [20, 20]);
  assert.equal(texts(answer)[0], 'loud 6');
  time.now += 25 * 60 * 60 * 1000;
  assert.deepEqual(texts(queue.list('owner', 0)), []);
});

test('a held notice of an item is left out once the item moved on, is gone or cannot be read; another engine\'s item is not checked', () => {
  const time = clock();
  const items = new Map([[1, { status: 'waiting_user' }], [2, { status: 'done' }], [4, { status: 'todo', schedule_state: 'due' }], [5, { status: 'todo', schedule_state: 'waiting' }]]);
  const queue = keptQueue(stateDb(), time, { getItem: id => { if (id === 6) throw new Error('unreadable'); return items.get(id); } });
  leave(queue, time);
  const push = (id, status, extra = {}) => queue.push('owner', { kind: 'item', title: 'x', text: `item ${id}`, status, key: `local:${id}`, ...extra });
  push(1, 'waiting_user');
  push(2, 'waiting_user');
  push(3, 'review');
  push(4, 'todo', { scheduled: true });
  push(5, 'todo', { scheduled: true });
  push(6, 'failed');
  queue.push('owner', { kind: 'item', title: 'x', text: 'linked', status: 'review', key: 'K01:2', from: 'K01' });
  assert.deepEqual(texts(queue.list('owner', 0)), ['item 1', 'item 4', 'linked']);
});

test('the notifier holds for a known phone: held, a quiet update too, a call becomes a message, the test does not change', async () => {
  const time = clock();
  const queue = keptQueue(stateDb(), time);
  const plugin = createAndroidNotifier({ notices: queue });
  const direct = extra => plugin.notify({ reason: 'direct', owner: 'owner', message: { text: 'hi', ...extra } });
  await assert.rejects(direct(), /No Android app is connected/);
  assert.equal(plugin.holds(), false);
  leave(queue, time);
  assert.equal(plugin.ready(), false, 'ready still means connected');
  assert.equal(plugin.holds(), true);
  assert.deepEqual(plugin.status(), { configured: true, summary: 'Not connected; notices are kept' });
  assert.deepEqual(await direct(), { outcome: 'held', detail: 'The phone is not connected' });
  assert.deepEqual(await direct({ quiet: true }), { outcome: 'held', detail: 'The phone is not connected' }, 'not "the app is older"');
  assert.deepEqual(await plugin.notify({ mode: 'call', reason: 'status', owner: 'owner', item: { id: 1, title: 'x', status: 'waiting_user' } }), { fallback: 'message', error: 'The phone is not connected' });
  assert.deepEqual(await plugin.test({}, { owner: 'owner' }), { ok: false, message: 'No Android app is connected' });
  // A phone whose app does not take quiet notices: skipped as before.
  const older = keptQueue(stateDb(), time);
  leave(older, time, { name: 'Old', version: '2.200.0' });
  assert.deepEqual(await createAndroidNotifier({ notices: older }).notify({ reason: 'direct', owner: 'owner', message: { text: 'q', quiet: true } }), { outcome: 'skipped', detail: OLDER_APP });
});

test('an engine that does not serve the phone app never holds', async () => {
  const time = clock();
  const queue = keptQueue(stateDb(), time, { mayHold: () => false });
  leave(queue, time);
  const plugin = createAndroidNotifier({ notices: queue });
  assert.equal(plugin.holds(), false);
  await assert.rejects(plugin.notify({ reason: 'direct', owner: 'owner', message: { text: 'hi' } }), /No Android app is connected/);
  assert.deepEqual(plugin.status(), { configured: false, summary: 'No Android app is connected' });
});

// A device whose phone left three minutes ago (`ago`: further back).
const awayDevice = async (t, name, time, ago = 0) => {
  const device = await makeDevice(t, name, { clock: time });
  device.connect()();
  time.now += 3 * 60 * 1000 + ago;
  return device;
};

test('an item and a direct message for a phone that is away are recorded as held, once', async t => {
  const time = clock();
  const a = await awayDevice(t, 'A', time);
  a.bus.emit(change(item(7, 'waiting_user'), item(7, 'working')));
  await until(() => recentAndroid(a).length >= 1, 'held');
  assert.deepEqual(recentAndroid(a).map(entry => [entry.mode, entry.outcome]), [['message', 'held']]);
  const send = () => a.service.sendDirect({ owner: 'owner', title: 't', text: 'build done' });
  assert.deepEqual((await send()).results.map(result => result.outcome), ['held']);
  assert.deepEqual((await send()).results.map(result => result.outcome), ['duplicate']);
  const status = await a.service.directStatus('owner');
  assert.deepEqual(status.notifiers.map(row => [row.ready, row.holds]), [[false, true]]);
  callRules(a);
  a.bus.emit(change(item(8, 'waiting_user'), item(8, 'working')));
  await until(() => recentAndroid(a).some(entry => entry.item_id === 8 && entry.outcome === 'held'), 'the call is kept as a message');
  assert.deepEqual(noticesOf(a).map(notice => notice.mode), ['message', 'message', 'message']);
});

test('relay: a connected app comes before a holder, the holder seen last wins, and a test never goes to a holder', async t => {
  const time = clock();
  const main = await makeDevice(t, 'A', { clock: time });
  const early = await awayDevice(t, 'B', time);
  const late = await awayDevice(t, 'C', time);
  link(main, early);
  link(main, late);
  main.bus.emit(change(item(7, 'waiting_user'), item(7, 'working')));
  await until(() => recentAndroid(main).some(entry => entry.outcome === 'held'), 'held by C');
  assert.equal(recentAndroid(main)[0].via, 'C');
  assert.deepEqual([noticesOf(early).length, noticesOf(late).length], [0, 1]);
  assert.equal(await main.relay.target('android'), null, 'a test chooses no holder');
  await assert.rejects(main.relay.sendTest(main.peersOf[1], { notifier: 'android', kind: 'message' }), /NOT_SENDER/);
  const direct = await main.service.sendDirect({ owner: 'owner', title: 't', text: 'hello' });
  assert.deepEqual(direct.results.map(result => [result.outcome, result.via]), [['held', 'C']]);
  // A connected app, even one that is not the newest phone, comes first.
  early.connect();
  time.now += 61 * 1000;
  main.bus.emit(change(item(9, 'waiting_user'), item(9, 'working')));
  await until(() => noticesOf(early).length === 1, 'shown by B');
  assert.equal(noticesOf(late).length, 2);
});

test('relay: this engine holds itself when its phone was seen last; an engine that reports no holds is never a holder', async t => {
  const time = clock();
  const other = await awayDevice(t, 'B', time);
  const main = await awayDevice(t, 'A', time);
  link(main, other);
  main.bus.emit(change(item(7, 'waiting_user'), item(7, 'working')));
  await until(() => recentAndroid(main).some(entry => entry.outcome === 'held'), 'held here');
  assert.deepEqual([noticesOf(main).length, noticesOf(other).length, relayPosts(other).length], [1, 0, 0]);

  const lone = await makeDevice(t, 'C', { clock: time });
  const old = await awayDevice(t, 'B', time);
  old.service.localHolds = undefined; // the status of an older engine has no `holds`
  link(lone, old);
  await lone.relay.refreshStale();
  assert.equal(await lone.relay.target('android', { holders: true }), null);
});
