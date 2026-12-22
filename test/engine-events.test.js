// The events of the main engine for the Android app ("Events" in docs/design/android-app.md): the queue keeps one event per topic and owner beside the
// notices (services/android-notices.js), the long poll gives them only to an app that asks with `events=1` (routes/android-notices.js), events made close
// together go out in one answer, and each of the four places that save what the app keeps a copy of makes its event after the save, and only when
// what the app fetches really changed (services/vpn.js, services/android-skip-rules.js, services/android-apk.js). Fixtures and temporary folders only.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-engine-events-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const queueLib = require('../services/android-notices');
const events = require('../services/engine-events');
const { createAndroidNoticesRouter } = require('../routes/android-notices');
const { createVpn } = require('../services/vpn');
const { createAndroidSkipRules } = require('../services/android-skip-rules');
const rules = require('../lib/skip-rules');
const androidApk = require('../services/android-apk');

const APP = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) T-AgentAndroid/2.235.0', 'X-T-Agent-Device': 'Pixel 8' };
const OLD_APP = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) T-AgentAndroid/2.234.0', 'X-T-Agent-Device': 'Pixel 8' };
const clock = (start = Date.parse('2026-12-10T10:00:00Z')) => { const value = { now: start }; value.fn = () => value.now; return value; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, ms = 4000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await sleep(10);
  }
}
// Timers the test fires by hand: [{ fn, ms }].
function manualTimers() {
  const pending = new Set();
  return {
    pending,
    setTimeout: (fn, ms) => { const handle = { fn, ms }; pending.add(handle); return handle; },
    clearTimeout: handle => pending.delete(handle),
    fire(ms) { for (const handle of [...pending]) if (handle.ms === ms) { pending.delete(handle); handle.fn(); } },
  };
}
const topicsOf = answer => (answer.events || []).map(event => [event.seq, event.topic]);

// ---- The queue ----

test('the topics: one list with a scope each, and the queue refuses any other topic or a topic of the other scope', () => {
  assert.deepEqual(events.TOPICS, { 'vpn-profile': 'person', 'vpn-apps': 'person', 'skip-rules': 'engine', 'app-update': 'engine', 'vpn-nodes': 'person', 'vpn-files': 'person', 'mesh-wake': 'engine', clipboard: 'engine' });
  const queue = queueLib.createAndroidNotices();
  assert.throws(() => queue.event('me', 'nope'), TypeError);
  assert.throws(() => queue.event('me', 'skip-rules'), TypeError, 'an engine topic is not made for one person');
  assert.throws(() => queue.engineEvent('vpn-apps'), TypeError, 'a person topic is not made for the engine');
  // emit never throws into a save: a wrong topic or a missing owner is logged.
  const warn = console.warn;
  const warned = [];
  console.warn = message => warned.push(message);
  try {
    assert.equal(events.emit('nope', { notices: queue }), null);
    assert.equal(events.emit('vpn-apps', { notices: queue }), null);
  } finally { console.warn = warn; }
  assert.equal(warned.length, 2);
  assert.equal(events.emit('vpn-apps', { owner: 'me', notices: queue }).topic, 'vpn-apps');
});

test('events: the latest per topic and owner, sharing the notices\' seq; `after`, reset and the first poll follow the notices\' rules', () => {
  const time = clock();
  const queue = queueLib.createAndroidNotices({ now: time.fn });
  const read = { events: true };
  assert.deepEqual(queue.list('me', 0, read), { seq: 0, notices: [], events: [] });
  queue.push('me', { kind: 'direct', text: 'one' });
  const first = queue.event('me', 'vpn-profile');
  assert.deepEqual(first, { seq: 2, at: '2026-12-10T10:00:00.000Z', topic: 'vpn-profile' });
  queue.event('me', 'vpn-apps');
  time.now += 1000;
  queue.event('me', 'vpn-profile');
  // vpn-profile 4 replaced 2: an event says "this changed", never a history.
  assert.deepEqual(topicsOf(queue.list('me', 0, read)), [[3, 'vpn-apps'], [4, 'vpn-profile']]);
  assert.deepEqual(queue.list('me', 0, read).notices.map(notice => notice.text), ['one'], 'the notices are unchanged');
  assert.deepEqual(topicsOf(queue.list('me', 3, read)), [[4, 'vpn-profile']]);
  assert.deepEqual(queue.list('me', 4, read), { seq: 4, notices: [], events: [] });
  // Per owner: another owner has none, and its seq is its own.
  assert.deepEqual(queue.list('other', 0, read), { seq: 0, notices: [], events: [] });
  // A first poll joins at the present: no old events. A seq ahead is a reset, as for the notices.
  assert.deepEqual(queue.list('me', undefined, read), { seq: 4, notices: [], events: [] });
  assert.deepEqual(queue.list('me', 9, read), { reset: true, seq: 4 });
  // A poll that does not read events gets exactly the old answer (the seq moves on, which an older app handles like any seq).
  assert.deepEqual(queue.list('me', 1), { seq: 4, notices: [] });
  assert.deepEqual(Object.keys(queue.list('me', 0)), ['seq', 'notices']);
});

test('the data of an event is optional small JSON, at most 4 KB; a copy is handed out', () => {
  const queue = queueLib.createAndroidNotices();
  assert.equal(queueLib.EVENT_DATA_MAX_BYTES, 4096);
  const made = queue.engineEvent('app-update', { version: '2.236.0' });
  assert.deepEqual(made.data, { version: '2.236.0' });
  queue.event('me', 'vpn-apps', { note: 'x'.repeat(4000) });
  assert.throws(() => queue.event('me', 'vpn-apps', { note: 'x'.repeat(4100) }), /larger than 4096 bytes/);
  for (const bad of [[1, 2], 'text', 5, true]) assert.throws(() => queue.event('me', 'vpn-apps', bad), TypeError, JSON.stringify(bad));
  assert.throws(() => queue.event('me', 'vpn-apps', { loop: 1n }), TypeError, 'not JSON');
  const note = () => queue.list('me', 0, { events: true }).events.find(event => event.topic === 'vpn-apps');
  note().data.note = 'changed';
  assert.equal(note().data.note.length, 4000);
});

test('an engine event goes to every owner, and an owner seen later gets the latest of each engine topic', () => {
  const queue = queueLib.createAndroidNotices();
  queue.list('a', 0);
  queue.list('b', 0);
  queue.engineEvent('skip-rules');
  queue.engineEvent('app-update', { version: '2.236.0' });
  queue.engineEvent('skip-rules');
  for (const owner of ['a', 'b']) assert.deepEqual(topicsOf(queue.list(owner, 0, { events: true })), [[2, 'app-update'], [3, 'skip-rules']], owner);
  // A new owner (a phone back after the engine restarted: its reset, then after=0) finds them, oldest first.
  const later = queue.list('c', 0, { events: true });
  assert.deepEqual(later.events.map(event => event.topic), ['app-update', 'skip-rules']);
  assert.deepEqual(later.events[0].data, { version: '2.236.0' });
  // Its first poll still joins at the present.
  assert.deepEqual(queue.list('d', undefined, { events: true }).events, []);
});

test('a held poll that reads events is answered about 2 s after the first event of a burst; one that does not is never woken by an event', async () => {
  const timers = manualTimers();
  const queue = queueLib.createAndroidNotices({ timers });
  queue.list('me', 0);
  const reader = queue.wait('me', 0, 300_000, { events: true });
  const older = queue.wait('me', 0, 300_000);
  assert.equal(queue.waiters('me'), 2);
  queue.event('me', 'vpn-profile');
  queue.event('me', 'vpn-apps');
  queue.engineEvent('skip-rules');
  assert.equal(queue.waiters('me'), 2, 'nothing is answered before the group time');
  assert.equal([...timers.pending].filter(handle => handle.ms === queueLib.EVENT_GROUP_MS).length, 1, 'one grouping timer for the burst');
  timers.fire(queueLib.EVENT_GROUP_MS);
  const answer = await reader.promise;
  assert.deepEqual(topicsOf(answer), [[1, 'vpn-profile'], [2, 'vpn-apps'], [3, 'skip-rules']], 'the three events in one answer');
  assert.equal(queue.waiters('me'), 1, 'the older app still waits');
  // A notice wakes every poll at once; the reader of events gets the events made so far with it.
  const again = queue.wait('me', 3, 300_000, { events: true });
  queue.event('me', 'vpn-apps');
  queue.push('me', { kind: 'direct', text: 'now' });
  const [both, old] = await Promise.all([again.promise, older.promise]);
  assert.deepEqual(both.notices.map(notice => notice.text), ['now']);
  assert.deepEqual(topicsOf(both), [[4, 'vpn-apps']]);
  assert.deepEqual(Object.keys(old), ['seq', 'notices']);
  assert.deepEqual(old.notices.map(notice => notice.text), ['now']);
  // The group's timer fires with nobody waiting: nothing breaks; a poll that arrives after events answers at once.
  timers.fire(queueLib.EVENT_GROUP_MS);
  const quick = queue.wait('me', 3, 300_000, { events: true });
  assert.deepEqual(topicsOf(await quick.promise), [[4, 'vpn-apps']]);
});

// ---- The long poll ----

async function startRoute(t, { notices = queueLib.createAndroidNotices(), appPolled = () => {} } = {}) {
  const app = express();
  app.use('/api/android-notices', createAndroidNoticesRouter({ notices, appPolled, clientOrigin: (req, res, next) => next(), requireAuth: (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/api/android-notices`;
  const get = async (query = '', headers = APP) => {
    const response = await fetch(`${url}${query}`, { headers });
    return { status: response.status, body: await response.json() };
  };
  return { notices, get };
}

test('the long poll: `events=1` gets { notices, events, seq } and is woken by an event; without it the answer is the old one', async t => {
  const notices = queueLib.createAndroidNotices();
  const { get } = await startRoute(t, { notices });
  assert.deepEqual((await get('?events=1')).body, { seq: 0, notices: [], events: [] }, 'a first poll');
  notices.event('owner', 'vpn-apps');
  assert.deepEqual((await get('?after=0&events=1')).body.events.map(event => event.topic), ['vpn-apps']);
  assert.deepEqual((await get('?after=0')).body, { seq: 1, notices: [] }, 'no events for a poll that does not ask');
  assert.deepEqual((await get('?after=0&events=0')).body, { seq: 1, notices: [] });
  for (const bad of ['?events=yes', '?events=2', '?events=']) assert.equal((await get(bad)).status, 400, bad);
  // Held: an event answers the reader within about two seconds, and not the older app.
  const started = Date.now();
  const reader = get('?after=1&wait=30&events=1');
  const older = get('?after=1&wait=3');
  await until(() => notices.waiters('owner') === 2, 'both wait');
  notices.event('owner', 'vpn-profile');
  const answer = await reader;
  assert.deepEqual(answer.body.events.map(event => [event.seq, event.topic]), [[2, 'vpn-profile']]);
  const took = Date.now() - started;
  assert.ok(took >= 1500 && took < 5000, `answered after the group time (${took} ms)`);
  assert.equal(notices.waiters('owner'), 1, 'the older app still waits');
  assert.deepEqual((await older).body, { seq: 2, notices: [] }, 'and ends at its own time, without events');
});

test('a poll tells services/android-apk.js the app\'s version; a browser does not', async t => {
  const versions = [];
  const { get } = await startRoute(t, { appPolled: version => versions.push(version) });
  await get('?after=0', APP);
  await get('?after=0&events=1', OLD_APP);
  await get('?after=0', { 'User-Agent': 'Mozilla/5.0 Chrome' });
  assert.deepEqual(versions, ['2.235.0', '2.234.0']);
  // A hook that throws does not fail the poll.
  const broken = await startRoute(t, { appPolled: () => { throw new Error('boom'); } });
  const warn = console.warn;
  console.warn = () => {};
  try { assert.equal((await broken.get('?after=0')).status, 200); } finally { console.warn = warn; }
});

// ---- Where the events are made ----

const OWNER = 'me';
const PROFILE = 'proxies:\n  - { name: "A", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: "made-up" }\nproxy-groups:\n  - { name: P, type: select, proxies: [A] }\n';
function memoryDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
}
function makeVpn(body) {
  const told = [];
  const time = { now: 1_000_000 };
  const answer = { body };
  const service = createVpn({
    db: memoryDb(), sessionSecret: 'events-secret', now: () => time.now, settingChanged: () => {}, owner: () => OWNER, log: { warn() {} },
    fetchProfile: async () => ({ status: 200, body: answer.body }), event: (owner, topic) => told.push([owner, topic]),
  });
  return { service, told, time, answer };
}

test('vpn-profile: made when the profile the engine serves changes (set, fetched with another hash, removed), not for the same profile again', async () => {
  const { service, told, time, answer } = makeVpn(PROFILE);
  await service.save(OWNER, { subscription_url: 'https://sub.example.test/made-up' });
  assert.deepEqual(told, [[OWNER, 'vpn-profile']], 'a new subscription brings a profile');
  // The scheduled fetch that finds the same profile tells nobody.
  time.now += 25 * 3600_000;
  assert.equal(await service.refreshDue(), true);
  assert.deepEqual(told, [[OWNER, 'vpn-profile']], 'the same profile: no event');
  // Only a comment changes (some servers do that on every request): the copy is renewed, nobody is told.
  answer.body = `${PROFILE}# changed\n`;
  time.now += 25 * 3600_000;
  assert.equal(await service.refreshDue(), true);
  assert.equal(told.length, 1, 'a comment is no change of the profile');
  assert.equal((await service.profile(OWNER)).text, answer.body, 'but the newest text is served');
  // A changed profile on the timer, and on the app's Update.
  answer.body = PROFILE.replace('A', 'A2');
  time.now += 25 * 3600_000;
  await service.refreshDue();
  assert.deepEqual(told.length, 2);
  answer.body = `${answer.body.replace('P,', 'P2,')}`;
  time.now += 60_000;
  await service.refresh(OWNER);
  assert.equal(told.length, 3);
  // Only the update hours: nothing the app fetches changed.
  await service.save(OWNER, { update_hours: 12 });
  assert.equal(told.length, 3);
  // A failed fetch keeps the copy: no event.
  answer.body = 'not a clash profile';
  time.now += 60_000;
  await service.refresh(OWNER);
  assert.equal(told.length, 3);
  // Removed: the app is told (its fetch then finds no subscription).
  await service.save(OWNER, { subscription_url: '' });
  assert.deepEqual(told.at(-1), [OWNER, 'vpn-profile']);
  assert.equal(told.length, 4);
});

test('vpn-apps: made when the apps or their mode change, here or by the settings sync; not for the same choice', async () => {
  const { service, told } = makeVpn(PROFILE);
  service.saveApps(OWNER, { mode: 'allow', packages: ['com.example.a'] });
  service.saveApps(OWNER, { mode: 'allow', packages: ['com.example.a'] });
  assert.deepEqual(told, [[OWNER, 'vpn-apps']]);
  service.saveApps(OWNER, { mode: 'deny', packages: ['com.example.a'] });
  assert.equal(told.length, 2, 'the mode changed');
  // By the sync: the same apps tell nobody, other apps do; a clear tells both when both were set.
  service.importFromSync(OWNER, { subscription_url: '', update_hours: 24, apps: { mode: 'deny', packages: ['com.example.a'] } });
  assert.equal(told.length, 2);
  service.importFromSync(OWNER, { subscription_url: '', update_hours: 24, apps: { mode: 'all', packages: [] } });
  assert.deepEqual(told.at(-1), [OWNER, 'vpn-apps']);
  await service.save(OWNER, { subscription_url: 'https://sub.example.test/made-up' });
  service.saveApps(OWNER, { mode: 'allow', packages: ['com.example.b'] });
  const before = told.length;
  service.importFromSync(OWNER, null);
  assert.deepEqual(told.slice(before), [[OWNER, 'vpn-profile'], [OWNER, 'vpn-apps']]);
});

test('vpn: the default event goes to the queue of the person, and an event never carries the address', async () => {
  const queue = queueLib.defaultNotices();
  const service = createVpn({
    db: memoryDb(), sessionSecret: 'events-secret', settingChanged: () => {}, owner: () => 'events-owner', log: { warn() {} },
    fetchProfile: async () => ({ status: 200, body: PROFILE }),
  });
  queue.list('events-owner', 0);
  await service.save('events-owner', { subscription_url: 'https://sub.example.test/made-up-token-1234' });
  const answer = queue.list('events-owner', 0, { events: true });
  assert.deepEqual(answer.events.map(event => event.topic), ['vpn-profile']);
  assert.doesNotMatch(JSON.stringify(answer), /made-up-token|sub\.example|password/);
});

test('skip-rules: made after every write that changes the rules the phone fetches, a local change or a sync; not for one that does not', () => {
  const db = memoryDb();
  const told = [];
  const time = { now: 1_000_000 };
  const service = createAndroidSkipRules({ db, now: () => (time.now += 1), deviceName: () => 'DevA', instanceId: () => 'inst-a', settingChanged: () => {}, event: topic => told.push(topic) });
  const file = JSON.stringify({ format: rules.FORMAT, version: 1, name: 'Mine', rules: [{ id: 'r1', app: 'com.example.app', text: ['Skip'] }] });
  const set = service.importFile(file, { fileName: 'mine.json' });
  assert.deepEqual(told, ['skip-rules'], 'an import');
  service.patch(set.id, { name: 'Renamed' });
  assert.equal(told.length, 1, 'a new name does not change what the phone gets');
  service.patch(set.id, { enabled: false });
  assert.equal(told.length, 2, 'a set switched off');
  service.patchBuiltin({ enabled: false });
  assert.equal(told.length, 3, 'the built-in switch');
  service.patchOffApps({ add: ['com.example.other'] });
  assert.equal(told.length, 4, 'an app turned off');
  service.patchOffApps({ add: ['com.example.other'] });
  assert.equal(told.length, 4, 'the same app again');
  // A sync from a peer that changes the rules tells the app too; one that brings nothing new does not.
  const peer = createAndroidSkipRules({ db: memoryDb(), now: () => (time.now += 1), deviceName: () => 'DevB', instanceId: () => 'inst-b', settingChanged: () => {}, event: () => {} });
  peer.importFile(JSON.stringify({ format: rules.FORMAT, version: 1, name: 'Theirs', rules: [{ id: 'q1', app: 'com.example.app', text: ['Close'] }] }), { fileName: 'theirs.json' });
  assert.equal(service.importFromSync(peer.exportForSync()), true);
  assert.equal(told.length, 5);
  assert.equal(service.importFromSync(peer.exportForSync()), false);
  assert.equal(told.length, 5);
  service.remove(set.id);
  assert.equal(told.length, 5, 'removing a set that was off changes nothing the phone gets');
});

function buildApk(dir, version) {
  fs.mkdirSync(dir, { recursive: true });
  const bytes = Buffer.from(`PK\u0003\u0004 ${version}`);
  fs.writeFileSync(path.join(dir, androidApk.APK), bytes);
  fs.writeFileSync(path.join(dir, androidApk.META), JSON.stringify({ version, version_code: 1, built_at: '2026-12-10T04:00:00.000Z', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
}

test('app-update: made once per version when the engine finished fetching a newer app, or when an older app polls and the app is here already', async () => {
  const ready = [];
  const calls = [];
  const cacheDir = path.join(root, 'apk-cache');
  const apk = androidApk.createAndroidApk({
    dir: path.join(root, 'apk-none'), cacheDir, version: () => '2.236.0', later: () => () => {}, ready: version => ready.push(version),
    fetch: async ({ version, dir }) => { calls.push(version); await new Promise(resolve => setImmediate(resolve)); buildApk(dir, version); },
  });
  // An app of the engine's version polls: nothing to fetch, nothing to tell.
  apk.appPolled('2.236.0');
  assert.deepEqual([calls, ready], [[], []]);
  // An older app polls: the fetch of the engine's version starts, and its success makes the event.
  apk.appPolled('2.235.0');
  await until(() => calls.length === 1, 'the fetch started');
  assert.deepEqual(calls, ['2.236.0']);
  await until(() => ready.length === 1, 'the fetch finished');
  assert.deepEqual(ready, ['2.236.0']);
  // The same version is told once per engine process, whoever polls.
  apk.appPolled('2.235.0');
  apk.appPolled('not a version');
  assert.deepEqual(ready, ['2.236.0']);
  assert.deepEqual(calls, ['2.236.0'], 'nothing is fetched again');
  // An engine whose app is here already (its own build) tells the first older app that polls, once.
  const built = path.join(root, 'apk-built');
  buildApk(built, '2.237.0');
  const told = [];
  const own = androidApk.createAndroidApk({ dir: built, version: () => '2.237.0', ready: version => told.push(version) });
  own.appPolled('2.237.0');
  assert.deepEqual(told, []);
  own.appPolled('2.236.0');
  own.appPolled('2.236.0');
  assert.deepEqual(told, ['2.237.0']);
  // A failed fetch makes no event.
  const failing = androidApk.createAndroidApk({ dir: path.join(root, 'apk-none-2'), cacheDir: path.join(root, 'apk-cache-2'), version: () => '2.238.0', later: () => () => {}, ready: version => told.push(version), fetch: async () => { throw new Error('ANDROID_APP_NOT_RELEASED'); } });
  failing.appPolled('2.237.0');
  await sleep(20);
  assert.deepEqual(told, ['2.237.0']);
});
