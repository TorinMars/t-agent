// The crash store of the main engine ("The crash store" in docs/design/android-crash-reports.md, services/android-crashes.js): grouping by signature, the counts,
// the limits, the retrace through a mapping (local, cached, downloaded), the T-Attention alert (one task per signature, repeats update only, the daily limit,
// the switch), the VPN log's hook, the relay of `tcli crash` and the summary of `tcli vpn`. A fake attention service and a fake download: no network, no real task list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-android-crashes-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
const servers = [];
test.after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } fs.rmSync(root, { recursive: true, force: true }); });

const { createAndroidCrashes, releaseDownloader, LIMITS } = require('../services/android-crashes');
const { createVpnLog } = require('../services/vpn-log');
const { createCrashRelayRouter } = require('../routes/android-crashes');
const tcliCrash = require('../scripts/tcli-crash');
const tcliVpn = require('../scripts/tcli-vpn');
const tcli = require('../scripts/tcli');

const silent = { warn: () => {}, log: () => {}, error: () => {} };
let counter = 0;
const fresh = () => path.join(root, `case-${counter += 1}`);
const T0 = Date.UTC(2026, 11, 21, 2, 0, 0);
const iso = ms => new Date(ms).toISOString();

const mappingOf = (obfuscated, extra = '') => [
  'local.tagent.android.MusicAdapter -> ' + obfuscated + ':',
  '# {"id":"sourceFile","fileName":"MusicRows.kt"}',
  '    1:9:android.view.View onCreateViewHolder(android.view.ViewGroup,int):80:88 -> onCreateViewHolder',
  extra,
].join('\n');
const gz = text => zlib.gzipSync(Buffer.from(text));

const stackOf = (cls, line = 2) => [
  'android.view.InflateException: Binary XML file line #14: Error inflating class <unknown>',
  'Caused by: android.view.InflateException: inner',
  '  at android.view.LayoutInflater.createView(LayoutInflater.java:1)',
  'Caused by: java.lang.UnsupportedOperationException: Failed to resolve attribute theme=null',
  '  at android.content.res.Resources.x(Resources.java:9)',
  `  at ${cls}.onCreateViewHolder(MusicRows.kt:${line})`,
  '',
].join('\n');
const crashLine = (extra = {}) => ({
  t: iso(T0), src: 'phone', dev: 'Xiaomi 25019PNF3C', kind: 'crash', source: 'handler', thread: 'main', app: '2.275.0', exc: 'android.view.InflateException', root: 'java.lang.UnsupportedOperationException',
  msg: 'Error inflating', stack: stackOf('local.tagent.android.MusicAdapter'), up: iso(T0 + 1000), ...extra,
});

function setup({ now = () => T0 + 60_000, download = async () => null, withAttention = true, installDir = null } = {}) {
  const dir = fresh();
  const tasks = [];
  const updates = [];
  const attention = withAttention ? {
    create: (body, options) => { const item = { id: 100 + tasks.length, ...body }; tasks.push({ ...body, options }); return item; },
    update: (id, body) => { updates.push({ id, ...body }); return { id }; },
  } : null;
  const clock = { now: now() };
  const store = createAndroidCrashes({ dir, installDir, now: () => clock.now, attention: () => attention, download, log: silent });
  return { store, dir, tasks, updates, clock, again: () => createAndroidCrashes({ dir, installDir, now: () => clock.now, attention: () => attention, download, log: silent }) };
}

test('a crash is one entry with a signature; repeats count, with their versions and devices; the newest record is kept whole', async () => {
  const { store } = setup();
  const first = await store.ingest(crashLine());
  assert.match(first.id, /^[0-9a-f]{8}$/);
  assert.equal(first.root, 'java.lang.UnsupportedOperationException', 'the root cause is the last "Caused by"');
  assert.equal(first.frame, 'local.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:2)');
  const again = await store.ingest(crashLine({ t: iso(T0 + 5000), app: '2.276.0', dev: 'Pixel 8', msg: 'newer' }));
  assert.equal(again.id, first.id, 'the same root cause and frame is the same signature in another version');
  const [entry] = store.list();
  assert.equal(entry.count, 2);
  assert.deepEqual(entry.versions, { '2.275.0': 1, '2.276.0': 1 });
  assert.deepEqual(entry.devices, { 'Xiaomi 25019PNF3C': 1, 'Pixel 8': 1 });
  assert.equal(entry.first, iso(T0));
  assert.equal(entry.last, iso(T0 + 5000));
  const shown = await store.show(first.id);
  assert.equal(shown.latest.msg, 'newer');
  assert.equal(shown.latest.app, '2.276.0');
  assert.equal(shown.retrace.state, 'no-mapping', 'no mapping anywhere: the raw stack is shown and says so');
  assert.equal(shown.latest.stack, shown.latest.stack_raw);
  assert.equal(await store.show('00000000'), null);
  // A different root cause or frame is another signature.
  const other = await store.ingest(crashLine({ t: iso(T0 + 9000), stack: stackOf('local.tagent.android.Other') }));
  assert.notEqual(other.id, first.id);
  assert.equal(store.list().length, 2);
});

test('the same upload twice is counted once; the store survives a restart', async () => {
  const { store, again } = setup();
  await store.ingest(crashLine());
  assert.equal(await store.ingest(crashLine()), null);
  assert.equal(store.list()[0].count, 1);
  const reopened = again();
  assert.equal(reopened.list()[0].count, 1);
  assert.equal(await reopened.ingest(crashLine()), null, 'the dedupe list is kept too');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(store.dir, 'crashes.json')).mode & 0o777, 0o600);
});

test('exits: one the handler already recorded is not counted twice; one without a record is a signature of its own', async () => {
  const { store } = setup();
  const exit = (extra = {}) => ({ t: iso(T0 + 400), src: 'phone', dev: 'Xiaomi 25019PNF3C', kind: 'crash', source: 'exit', app: '2.275.0', reason: 'crash', description: 'crash', ...extra });
  await store.ingest(crashLine());
  assert.equal(await store.ingest(exit()), null, 'an old app does not say: the time of the handler record tells');
  assert.equal(await store.ingest(exit({ t: iso(T0 + 400), bare: false, dev: 'Other' })), null, 'bare false: the handler saw it');
  const bare = await store.ingest(exit({ t: iso(T0 + 3_600_000), bare: true }));
  assert.equal(bare.root, 'exit (crash)');
  assert.match(bare.title, /no record from the crash handler/);
  const anr = await store.ingest(exit({ t: iso(T0 + 7_200_000), reason: 'anr', trace: 'main prio=5 tid=1 Blocked' }));
  assert.equal(anr.root, 'exit (anr)');
  assert.equal(store.list().length, 3);
  const shown = await store.show(anr.id);
  assert.match(shown.latest.stack, /Blocked/);
});

test('the limits: 200 entries, the oldest go first; entries older than 30 days go', async () => {
  const { store, clock } = setup();
  for (let index = 0; index < LIMITS.signatures + 5; index += 1) {
    await store.ingest(crashLine({ t: iso(T0 + index * 1000), stack: stackOf(`local.tagent.android.C${index}`) }));
  }
  const list = store.list();
  assert.equal(list.length, LIMITS.signatures);
  assert.equal(list[0].frame.includes(`C${LIMITS.signatures + 4}`), true, 'the newest is kept');
  assert.equal(list.some(entry => entry.frame.includes('.C0.')), false, 'the oldest is dropped');
  clock.now = T0 + 31 * 86_400_000;
  await store.ingest(crashLine({ t: iso(clock.now - 1000), stack: stackOf('local.tagent.android.Fresh') }));
  assert.equal(store.list().length, 1, 'everything older than 30 days is gone');
  assert.equal(store.list({ sinceMs: clock.now - 60_000 }).length, 1);
  assert.equal(store.list({ sinceMs: clock.now + 1 }).length, 0);
});

test('the mapping of the version: the install folder, a cached download, a download once; signatures agree across versions', async () => {
  const installDir = fresh();
  fs.mkdirSync(path.join(installDir, 'mapping'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'mapping', 't-agent-2.275.0-mapping.txt.gz'), gz(mappingOf('a.b')));
  const downloads = [];
  const { store, again, dir } = setup({ installDir, download: async version => { downloads.push(version); return version === '2.276.0' ? gz(mappingOf('x.y')) : null; } });
  // 2.275.0 (local mapping): the class is a.b in the stack; 2.276.0 (downloaded): the class is x.y: both are MusicAdapter.onCreateViewHolder.
  const a = await store.ingest(crashLine({ stack: stackOf('a.b', 3) }));
  const b = await store.ingest(crashLine({ t: iso(T0 + 1000), app: '2.276.0', stack: stackOf('x.y', 3) }));
  assert.equal(a.id, b.id);
  assert.equal(a.frame, 'local.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:82)');
  assert.deepEqual(downloads, ['2.276.0']);
  assert.ok(fs.existsSync(path.join(dir, 'mappings', 't-agent-2.276.0-mapping.txt.gz')), 'the download is cached');
  const shown = await store.show(a.id);
  assert.equal(shown.retrace.state, 'mapped');
  assert.equal(shown.retrace.mapping, 'release', 'the mapping just downloaded');
  assert.match(shown.latest.stack, /at local\.tagent\.android\.MusicAdapter\.onCreateViewHolder\(MusicRows\.kt:82\)/);
  assert.match(shown.latest.stack_raw, /at x\.y\.onCreateViewHolder\(MusicRows\.kt:3\)/);
  // A restart reads the cache: no second download. A version with no mapping is asked once in ten minutes.
  const reopened = again();
  assert.equal((await reopened.mappingFor('2.276.0')).source, 'cache', 'after a restart it comes from the cache');
  assert.equal(await reopened.mappingFor('2.277.0'), null);
  assert.equal(await reopened.mappingFor('2.277.0'), null);
  assert.deepEqual(downloads, ['2.276.0', '2.277.0']);
  assert.equal(await reopened.mappingFor('not-a-version'), null);
  assert.equal(await reopened.mappingFor('../../etc'), null);
});

test('a download that is not a mapping is ignored and not cached', async () => {
  const { store, dir } = setup({ download: async () => Buffer.from('not gzip at all') });
  assert.equal(await store.mappingFor('2.280.0'), null);
  assert.equal(fs.existsSync(path.join(dir, 'mappings')), false);
});

test('the alert: one waiting task for a new signature, repeats only update its notes, a regression after "fixed" makes a new one', async () => {
  const { store, tasks, updates } = setup();
  const entry = await store.ingest(crashLine());
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].status, 'waiting_user');
  assert.equal(tasks[0].source, 'android-crash');
  assert.equal(tasks[0].parent_id, undefined, 'a top-level task');
  assert.equal(tasks[0].title, 'Android crash: UnsupportedOperationException in MusicAdapter.onCreateViewHolder');
  assert.match(tasks[0].notes, /2\.275\.0/);
  assert.match(tasks[0].notes, /Xiaomi 25019PNF3C/);
  assert.match(tasks[0].notes, new RegExp(`tcli crash show ${entry.id}`));
  assert.equal(store.list()[0].task, 100);
  await store.ingest(crashLine({ t: iso(T0 + 1000) }));
  await store.ingest(crashLine({ t: iso(T0 + 2000), app: '2.276.0' }));
  assert.equal(tasks.length, 1, 'no new task for a repeat');
  assert.equal(updates.length, 2);
  assert.equal(updates[1].id, 100);
  assert.match(updates[1].notes, /Seen 3 times/);
  assert.deepEqual(Object.keys(updates[1]).sort(), ['id', 'notes'], 'a repeat changes only the notes: no status, no new notice');
  // Marked fixed in 2.276.0: seen in 2.276.0 again is no regression, in 2.277.0 it is.
  assert.equal(store.markFixed(entry.id, '2.276.0').fixed_in, '2.276.0');
  await store.ingest(crashLine({ t: iso(T0 + 3000), app: '2.276.0' }));
  assert.equal(tasks.length, 1);
  await store.ingest(crashLine({ t: iso(T0 + 4000), app: '2.277.0' }));
  assert.equal(tasks.length, 2);
  assert.match(tasks[1].notes, /came back after it was marked fixed/);
  assert.equal(store.list()[0].fixed_in, null);
  assert.equal(store.list()[0].regressions, 1);
  assert.equal(store.markFixed('ffffffff'), null);
  assert.throws(() => store.markFixed(entry.id, 'soon'), /version must be like/);
});

test('the alert: at most five new tasks a day, the next day starts again, and the switch turns it off (and stays off after a restart)', async () => {
  const { store, tasks, clock, again } = setup();
  for (let index = 0; index < 8; index += 1) await store.ingest(crashLine({ t: iso(T0 + index * 1000), stack: stackOf(`local.tagent.android.D${index}`) }));
  assert.equal(tasks.length, LIMITS.newTasksPerDay);
  assert.equal(store.list().length, 8, 'every crash is stored, also those without a task');
  assert.equal(store.list().filter(entry => entry.task === null).length, 3);
  clock.now += 86_400_000 + 1000;
  await store.ingest(crashLine({ t: iso(clock.now), stack: stackOf('local.tagent.android.Next') }));
  assert.equal(tasks.length, LIMITS.newTasksPerDay + 1);

  assert.equal(store.alertsEnabled(), true);
  assert.equal(store.setAlerts(false), false);
  await store.ingest(crashLine({ t: iso(clock.now + 1000), stack: stackOf('local.tagent.android.Quiet') }));
  assert.equal(tasks.length, LIMITS.newTasksPerDay + 1, 'off: no task');
  assert.equal(again().alertsEnabled(), false);
  assert.throws(() => store.setAlerts('yes'), /true or false/);
  store.setAlerts(true);
  await store.ingest(crashLine({ t: iso(clock.now + 2000), stack: stackOf('local.tagent.android.Loud') }));
  assert.equal(tasks.length, LIMITS.newTasksPerDay + 2);
});

test('the alert failing never fails the store, and a task that is gone is not made again by a repeat', async () => {
  const dir = fresh();
  let fail = true;
  const attention = { create: () => { if (fail) throw new Error('boom'); return { id: 7 }; }, update: () => { throw new Error('gone'); } };
  const store = createAndroidCrashes({ dir, now: () => T0, attention: () => attention, log: silent });
  const entry = await store.ingest(crashLine());
  assert.equal(entry.count, 1);
  assert.equal(entry.task, null);
  fail = false;
  const second = await store.ingest(crashLine({ t: iso(T0 + 1000) }));
  assert.equal(second.count, 2);
  assert.equal(second.task, null, 'a repeat is never a new task');
  const none = createAndroidCrashes({ dir: fresh(), now: () => T0, attention: () => null, log: silent });
  assert.equal((await none.ingest(crashLine())).task, null);
});

test('only crash lines of a phone are taken; a line with a bad time is not', async () => {
  const { store } = setup();
  assert.equal(await store.ingest(null), null);
  assert.equal(await store.ingest({ kind: 'start', t: iso(T0) }), null);
  assert.equal(await store.ingest(crashLine({ t: 'yesterday' })), null);
  assert.equal(store.list().length, 0);
});

test('the VPN log hands every accepted crash line, and only those, to the store', () => {
  const lines = [];
  const log = createVpnLog({ dir: fresh(), now: () => T0 + 5000, log: silent, onCrash: line => lines.push(line) });
  const t = iso(T0);
  const answer = log.phone([
    { t, kind: 'crash', source: 'handler', app: '2.276.0', code: 2276000, os: '14 (34)', exc: 'java.lang.IllegalStateException', root: 'java.lang.IllegalStateException', stack: 'x', thread: 'main' },
    { t, kind: 'crash', source: 'exit', reason: 'crash', bare: true },
    { t, kind: 'crash', source: 'nonsense' },
    { t, kind: 'start', mode: 'engine', reason: 'x', test_now: 'none' },
  ], 'Pixel 8');
  assert.deepEqual(answer, { accepted: 3, rejected: 1 });
  assert.equal(lines.length, 2);
  assert.equal(lines[0].code, 2276000);
  assert.equal(lines[0].os, '14 (34)');
  assert.equal(lines[0].root, 'java.lang.IllegalStateException');
  assert.equal(lines[1].bare, true);
  assert.equal(lines[0].dev, 'Pixel 8');
  // A hook that throws does not fail the upload.
  const bad = createVpnLog({ dir: fresh(), now: () => T0 + 5000, log: silent, onCrash: () => { throw new Error('x'); } });
  assert.deepEqual(bad.phone([{ t, kind: 'crash', source: 'exit', reason: 'anr' }], 'P'), { accepted: 1, rejected: 0 });
});

test('tcli vpn summary shows the last crash with a trace and its first app frame, also when an exit record came after it', () => {
  const row = (minute, extra) => ({ t: iso(T0 + minute * 60_000), src: 'phone', dev: 'Xiaomi', up: iso(T0 + minute * 60_000 + 1000), kind: 'crash', ...extra });
  const lines = [
    row(1, { source: 'handler', app: '2.275.0', exc: 'android.view.InflateException', root: 'java.lang.UnsupportedOperationException', msg: 'x', stack: stackOf('local.tagent.android.MusicAdapter') }),
    row(2, { source: 'exit', reason: 'crash', description: 'crash' }),
  ];
  const report = tcliVpn.summarize(lines, { sinceMs: T0, endMs: T0 + 3_600_000 });
  assert.equal(report.crashes.total, 2);
  assert.equal(report.crashes.last.exc, 'android.view.InflateException');
  assert.equal(report.crashes.last.app_frame, 'at local.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:2)');
  const text = tcliVpn.formatSummary(report);
  assert.match(text, /root cause: java\.lang\.UnsupportedOperationException; first app frame: at local\.tagent\.android\.MusicAdapter/);
  assert.match(text, /tcli crash list/);
  // A frame without "at" (as in the first report of this) is found too.
  const plain = tcliVpn.summarize([row(1, { source: 'handler', exc: 'E', stack: 'E: x\nandroid.a.B.c(B.java:1)\nlocal.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:2)\n' })], { sinceMs: T0, endMs: T0 + 1 });
  assert.equal(plain.crashes.last.app_frame, 'at local.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:2)');
});

// ---- tcli crash through the relay ----
const listen = app => new Promise(resolve => { const server = http.createServer(app); servers.push(server); server.listen(0, '127.0.0.1', () => resolve(server)); });

test('tcli crash list, show, fixed and alerts talk to /api/tcli/crash/* with the terminal credential; another engine says "main engine only"', async () => {
  const { store } = setup();
  const entry = await store.ingest(crashLine());
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
  const TOKEN = 'c'.repeat(64);
  const verifyToken = (task, terminal, token) => task === 12 && terminal === 'term-a' && token === TOKEN;
  let main = true;
  const relay = express();
  relay.use('/api/tcli', createCrashRelayRouter({ db, verifyToken, store, servesApps: () => main, now: () => T0 + 60_000 }));
  relay.use((req, res) => res.status(418).json({ passed_on: true }));
  const base = `http://127.0.0.1:${(await listen(relay)).address().port}`;
  const env = { TA_HOOK_URL: `${base}/hook?task=12&terminal=term-a`, TA_HOOK_TOKEN: TOKEN };
  const run = async argv => {
    let out = '';
    let err = '';
    const code = await tcli.main(['crash', ...argv], { env, stdout: { write: text => { out += text; } }, stderr: { write: text => { err += text; } } });
    return { code, out, err };
  };

  const list = await run(['list']);
  assert.equal(list.code, 0, list.err);
  assert.ok(list.out.includes(entry.id));
  assert.match(list.out, /UnsupportedOperationException in MusicAdapter\.onCreateViewHolder/);
  assert.match(list.out, /2\.275\.0/);
  const listJson = JSON.parse((await run(['list', '--since', '24h', '--json'])).out);
  assert.equal(listJson.count, 1);
  assert.equal(listJson.crashes[0].id, entry.id);
  assert.equal(JSON.parse((await run(['list', '--since', '2026-12-22T00:00:00Z', '--json'])).out).count, 0);
  assert.match((await run(['list', '--since', '2026-12-22T00:00:00Z'])).out, /No crash since/);

  const show = await run(['show', entry.id]);
  assert.equal(show.code, 0, show.err);
  assert.match(show.out, /Crash [0-9a-f]{8}: UnsupportedOperationException in MusicAdapter/);
  assert.match(show.out, /Root cause: java\.lang\.UnsupportedOperationException/);
  assert.match(show.out, /not retraced: no mapping of version 2\.275\.0/);
  assert.match(show.out, /Caused by: java\.lang\.UnsupportedOperationException: Failed to resolve attribute/);
  const showJson = JSON.parse((await run(['show', entry.id, '--json'])).out);
  assert.equal(showJson.retrace.state, 'no-mapping');
  assert.ok((await run(['show', entry.id, '--raw'])).out.includes('as the phone sent it'));
  assert.equal((await run(['show', 'ffffffff'])).code, 3, 'not found');
  assert.equal((await run(['show', 'nope'])).code, 1, 'a bad id is a usage error');
  assert.equal((await run(['show'])).code, 1);

  assert.match((await run(['fixed', entry.id, '--version', '2.276.0'])).out, /marked fixed in 2\.276\.0/);
  assert.equal(store.list()[0].fixed_in, '2.276.0');
  assert.equal((await run(['fixed', entry.id, '--version', 'x'])).code, 1);
  assert.equal((await run(['fixed', 'ffffffff'])).code, 3);

  assert.match((await run(['alerts'])).out, /is on/);
  assert.match((await run(['alerts', 'off'])).out, /is off/);
  assert.equal(store.alertsEnabled(), false);
  assert.match((await run(['list'])).out, /alert is off/);
  assert.equal((await run(['alerts', 'maybe'])).code, 1);
  assert.equal((await run(['list', '--since', 'soon'])).code, 1);
  assert.equal((await run(['nope'])).code, 1);
  const help = await run(['help']);
  assert.equal(help.code, 0);
  assert.ok(help.out.includes('tcli crash'));

  main = false;
  const other = await run(['list']);
  assert.equal(other.code, 1, 'the answer is 409');
  assert.match(other.err, /main engine/);
  main = true;
  assert.equal((await fetch(`${base}/api/tcli/crash/list`)).status, 418, 'no terminal headers: passed on to the login gate');
  assert.equal((await fetch(`${base}/api/tcli/crash/list`, { headers: { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': 'f'.repeat(64) } })).status, 403);
});

test('tcli crash formats a list and a show without a server', () => {
  assert.match(tcliCrash.formatList({ crashes: [], since: null, alerts: true }), /No crash since ever/);
  const text = tcliCrash.formatShow({ id: 'abcd1234', title: 't', count: 1, first: iso(T0), last: iso(T0), versions: { '2.0.0': 1 }, devices: { P: 1 }, task: null, root: 'r.R', latest: { t: iso(T0), source: 'exit', app: '2.0.0', reason: 'crash', bare: true, stack: '' } });
  assert.match(text, /handler left no record/);
  assert.match(text, /No stack in this record/);
});

test('the mapping of an app older than the engine comes from the release of the app version: a release that left the app alone holds none', async () => {
  const asked = [];
  const download = releaseDownloader({
    repository: 'o/r', open: version => async (name, onBody) => { asked.push([version, name]); const res = require('node:stream').Readable.from([gz(mappingOf('x.y'))]); return onBody(res); },
  });
  const { store } = setup({ download });
  // The engine is 2.300.0, its phones run the app of 2.275.0 (android_version).
  const entry = await store.ingest(crashLine({ app: '2.275.0', stack: stackOf('x.y', 3) }));
  assert.equal(entry.frame, 'local.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:82)');
  assert.deepEqual(asked, [['2.275.0', 't-agent-2.275.0-mapping.txt.gz']]);
});
