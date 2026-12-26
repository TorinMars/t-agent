// The VPN log ("The VPN log" in docs/design/vpn-log.md): the writer with a fake clock (days, the 14-day cleanup, the daily cap), the privacy rule, the
// hooks of the twin core, the phone's upload route (validation, gate, limits, rate), the read route and `tcli vpn` on a fixture. No real core, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const express = require('express');
const Database = require('better-sqlite3');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-log-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
const servers = [];
test.after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } fs.rmSync(root, { recursive: true, force: true }); });

const { createVpnLog, createUploadLimiter, parseSince, LIMITS } = require('../services/vpn-log');
const { createVpnCore } = require('../services/vpn-core');
const { createVpnLogUploadRouter, createVpnLogReadRouter, createVpnLogRelayRouter } = require('../routes/vpn-log');
const tcliVpn = require('../scripts/tcli-vpn');
const tcli = require('../scripts/tcli');

const silent = { warn: () => {}, log: () => {}, error: () => {} };
const listen = app => new Promise(resolve => { const server = http.createServer(app); servers.push(server); server.listen(0, '127.0.0.1', () => resolve(server)); });
const urlOf = server => `http://127.0.0.1:${server.address().port}`;
let counter = 0;
const fresh = () => path.join(root, `logs-${counter += 1}`);
// Local midnight is what the files are named by: the fake clock is built from local parts, so the tests hold in any time zone.
const local = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min, 0).getTime();
const lines = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));

test('lines go to one file per local day, mode 0600, with time, source and kind; unknown kinds and fields are not written', () => {
  const clock = { now: local(2026, 12, 19, 23, 59) };
  const dir = fresh();
  const log = createVpnLog({ dir, now: () => clock.now, log: silent });
  assert.equal(log.engine('round', { ms: 800, total: 10, alive: 9, dead: 1, retests: 2, secret: 'x'.repeat(10) }), true);
  clock.now = local(2026, 12, 20, 0, 1);
  assert.equal(log.engine('push', { urgent: true, reason: 'dead', bytes: 120, with_data: true, dead_count: 1 }), true);
  assert.equal(log.engine('nonsense', { a: 1 }), false);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['vpn-2026-12-19.jsonl', 'vpn-2026-12-20.jsonl']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'vpn-2026-12-19.jsonl')).mode & 0o777, 0o600);
  const [round] = lines(path.join(dir, 'vpn-2026-12-19.jsonl'));
  assert.deepEqual(Object.keys(round), ['t', 'src', 'kind', 'ms', 'total', 'alive', 'dead', 'retests'], 'an unknown field is dropped');
  assert.equal(round.src, 'engine');
  assert.equal(Date.parse(round.t), local(2026, 12, 19, 23, 59));
});

test('a string is cut to 200 characters and a number that is not finite is dropped', () => {
  const dir = fresh();
  const log = createVpnLog({ dir, now: () => local(2026, 12, 20), log: silent });
  log.engine('node', { node: 'n'.repeat(500), from: 'alive', to: 'dead', delay: Number.NaN, fails: 2 });
  const [line] = lines(path.join(dir, 'vpn-2026-12-20.jsonl'));
  assert.equal(line.node.length, 200);
  assert.equal(line.delay, undefined);
  assert.equal(line.fails, 2);
});

test('files older than 14 days are deleted at the first write and once a day after that', () => {
  const clock = { now: local(2026, 12, 20) };
  const dir = fresh();
  fs.mkdirSync(dir, { recursive: true });
  for (const day of ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-19']) fs.writeFileSync(path.join(dir, `vpn-${day}.jsonl`), '{}\n');
  fs.writeFileSync(path.join(dir, 'other.txt'), 'x');
  const log = createVpnLog({ dir, now: () => clock.now, log: silent });
  log.engine('twin', { event: 'start' });
  // Today is the 20th: the 14 days kept are the 7th to the 20th.
  assert.deepEqual(fs.readdirSync(dir).sort(), ['other.txt', 'vpn-2026-12-07.jsonl', 'vpn-2026-12-19.jsonl', 'vpn-2026-12-20.jsonl']);
  clock.now = local(2026, 12, 21, 0, 5);
  log.engine('twin', { event: 'stop' });
  assert.ok(!fs.existsSync(path.join(dir, 'vpn-2026-12-07.jsonl')), 'a day later the 7th is out');
  assert.ok(fs.existsSync(path.join(dir, 'vpn-2026-12-19.jsonl')));
});

test('the daily cap: past it only a dropped line counts, the first and every 1000th', () => {
  const dir = fresh();
  const log = createVpnLog({ dir, now: () => local(2026, 12, 20), log: silent, limits: { dayBytes: 600, droppedEvery: 3 } });
  let written = 0;
  for (let index = 0; index < 20; index += 1) if (log.engine('round', { ms: index, total: 5, alive: 5, dead: 0, retests: 0 })) written += 1;
  assert.ok(written >= 3 && written < 20);
  const all = lines(path.join(dir, 'vpn-2026-12-20.jsonl'));
  const dropped = all.filter(line => line.kind === 'dropped');
  assert.deepEqual(dropped.map(line => line.count), [1, 3, 6, 9, 12, 15].slice(0, dropped.length));
  assert.equal(all.length, written + dropped.length);
  assert.ok(fs.statSync(path.join(dir, 'vpn-2026-12-20.jsonl')).size < 600 + 100 * dropped.length, 'the file stays near the cap: only the dropped lines go past it');
  // The cap is per day: the next day writes again.
  const next = createVpnLog({ dir, now: () => local(2026, 12, 21), log: silent, limits: { dayBytes: 600 } });
  assert.equal(next.engine('round', { ms: 1, total: 1, alive: 1, dead: 0, retests: 0 }), true);
});

test('the size of the day is read from the file after a restart', () => {
  const dir = fresh();
  const make = () => createVpnLog({ dir, now: () => local(2026, 12, 20), log: silent, limits: { dayBytes: 300 } });
  const first = make();
  while (first.engine('round', { ms: 1, total: 1, alive: 1, dead: 0, retests: 0 })) { /* until the cap */ }
  const size = fs.statSync(path.join(dir, 'vpn-2026-12-20.jsonl')).size;
  assert.equal(make().engine('round', { ms: 1, total: 1, alive: 1, dead: 0, retests: 0 }), false, 'a new process knows the day is full');
  assert.ok(fs.statSync(path.join(dir, 'vpn-2026-12-20.jsonl')).size >= size);
});

test('read: since, source, kind and limit; the newest lines when there are more', () => {
  const clock = { now: local(2026, 12, 19, 10) };
  const dir = fresh();
  const log = createVpnLog({ dir, now: () => clock.now, log: silent });
  log.engine('round', { ms: 1, total: 4, alive: 4, dead: 0, retests: 0 });
  clock.now = local(2026, 12, 20, 10);
  log.engine('push', { urgent: false, reason: 'batch', bytes: 10, with_data: true, dead_count: 0 });
  log.phone([{ t: new Date(local(2026, 12, 20, 9)).toISOString(), kind: 'net', type: 'wifi' }], 'Pixel 8');
  assert.equal(log.read().length, 3);
  assert.deepEqual(log.read().map(line => line.kind), ['round', 'net', 'push'], 'in the order of time');
  assert.deepEqual(log.read({ since: local(2026, 12, 20, 0) }).map(line => line.kind), ['net', 'push']);
  assert.deepEqual(log.read({ since: local(2026, 12, 20, 9, 30) }).map(line => line.kind), ['push']);
  assert.deepEqual(log.read({ src: 'phone' }).map(line => line.kind), ['net']);
  assert.deepEqual(log.read({ kind: 'round' }).map(line => line.src), ['engine']);
  assert.deepEqual(log.read({ limit: 1 }).map(line => line.kind), ['push']);
  assert.deepEqual(createVpnLog({ dir: fresh(), now: () => clock.now, log: silent }).read(), [], 'no folder: nothing');
});

test('phone events are checked one by one: kind, types, strings; the device and the upload time are added', () => {
  const clock = { now: local(2026, 12, 20, 10) };
  const dir = fresh();
  const log = createVpnLog({ dir, now: () => clock.now, log: silent });
  const t = new Date(local(2026, 12, 20, 9, 55)).toISOString();
  const answer = log.phone([
    { t, kind: 'start', mode: 'engine', reason: 'engine-fresh', engine_age_s: 12, test_now: 'fresh', extra: 'dropped' },
    { t, kind: 'start', mode: 'robot', reason: 'x', test_now: 'fresh' }, // not an allowed word
    { t, kind: 'select-switch', group: 'Proxy', from: 'A', to: 'B', why: 'dial-failure' },
    { t, kind: 'dial-fail', node: 'A', targets: Number.NaN, local_test: 'fail' }, // JSON cannot carry NaN, but a non-finite value must still be refused
    { t, kind: 'apply', groups: 2, changed: [{ group: 'Auto', from: 'A', to: 'B', server: 'must not pass' }] },
    { t, kind: 'apply', groups: 2, changed: 'A' },
    { t, kind: 'unknown' },
    { t: 'not a time', kind: 'net', type: 'cell' },
    { t: new Date(local(2027, 1, 1)).toISOString(), kind: 'net', type: 'wifi' }, // in the future: now
    null,
    'text',
  ], 'Pixel 8\u0007');
  assert.deepEqual(answer, { accepted: 5, rejected: 6 });
  const got = lines(path.join(dir, 'vpn-2026-12-20.jsonl'));
  assert.deepEqual(got[0], { t, src: 'phone', dev: 'Pixel 8\u0007', kind: 'start', mode: 'engine', reason: 'engine-fresh', engine_age_s: 12, test_now: 'fresh', up: new Date(clock.now).toISOString() });
  assert.deepEqual(got[2].changed, [{ group: 'Auto', from: 'A', to: 'B' }], 'a field of a change that is not in the list is dropped');
  assert.equal(got[3].t, new Date(clock.now).toISOString(), 'a bad time becomes the upload time');
  assert.equal(got[4].t, new Date(clock.now).toISOString(), 'a time in the future too');
  assert.ok(got.every(line => line.src === 'phone' && typeof line.up === 'string'));
});

test('the profile kinds: the engine\'s quiet mark and reload fields, the phone\'s pickup words; a word that is not listed is refused', () => {
  const clock = { now: local(2026, 12, 20, 10) };
  const dir = fresh();
  const log = createVpnLog({ dir, now: () => clock.now, log: silent });
  assert.equal(log.engine('profile', { quiet: true, sections: 1, server: 'must not pass' }), true);
  assert.equal(log.engine('twin', { event: 'reload', ok: false, fallback: true, profile: 'abcd1234' }), true);
  const t = new Date(local(2026, 12, 20, 9, 55)).toISOString();
  assert.deepEqual(log.phone([
    { t, kind: 'profile', why: 'age', changed: true, applied: 'reload' },
    { t, kind: 'profile', why: 'timer', changed: true, applied: 'reload' },
    { t, kind: 'profile', why: 'start', changed: 'yes', applied: 'none' },
    { t, kind: 'profile', why: 'start', changed: false, applied: 'restart' },
    { t, kind: 'profile', why: 'event', changed: true, applied: 'refused' },
    { t, kind: 'profile', why: 'update', changed: true, applied: 'reload' },
  ], 'Pixel 8'), { accepted: 4, rejected: 2 });
  const got = lines(path.join(dir, 'vpn-2026-12-20.jsonl'));
  assert.deepEqual(got[0], { t: new Date(clock.now).toISOString(), src: 'engine', kind: 'profile', quiet: true, sections: 1 });
  assert.equal(got[1].ok, false);
  assert.equal(got[1].fallback, true);
  const report = tcliVpn.summarize(got, { since: '24h' });
  assert.equal(report.phone.profile_pickups.refused, 1);
  assert.ok(tcliVpn.formatSummary(report).includes('refused (the phone could not read it) 1'));
});

test('the upload limiter allows 30 calls a minute per phone', () => {
  const clock = { now: 1000 };
  const allow = createUploadLimiter({ now: () => clock.now, perMinute: 30 });
  for (let index = 0; index < 30; index += 1) assert.equal(allow('a'), true);
  assert.equal(allow('a'), false);
  assert.equal(allow('b'), true, 'another phone has its own count');
  clock.now += 60_001;
  assert.equal(allow('a'), true);
});

test('parseSince: 30m, 24h, 7d, an ISO date; anything else is NaN', () => {
  assert.equal(parseSince('30m', 10_000_000), 10_000_000 - 30 * 60_000);
  assert.equal(parseSince('24h', 100_000_000), 100_000_000 - 86_400_000);
  assert.equal(parseSince('7d', 1_000_000_000), 1_000_000_000 - 7 * 86_400_000);
  assert.equal(parseSince('2026-12-20T00:00:00Z'), Date.parse('2026-12-20T00:00:00Z'));
  assert.equal(parseSince(undefined), null);
  assert.ok(Number.isNaN(parseSince('yesterday')));
});

// ---- The routes ----

function app({ log, servesApps = () => true, perMinute = 30, now = Date.now } = {}) {
  const authed = (req, res, next) => (req.get('Cookie') === 'ok' ? (req.session = { user: { login: 'me' } }, next()) : res.status(404).json({ error: 'NOT_FOUND' }));
  const origin = (req, res, next) => (req.method !== 'GET' && req.get('X-Requested-With') !== 'XMLHttpRequest' ? res.status(403).json({ error: 'CLIENT_ORIGIN_REQUIRED' }) : next());
  const server = express();
  server.use('/api/android-app/vpn-log', createVpnLogUploadRouter({ log, requireAuth: authed, clientOrigin: origin, perMinute, now }));
  server.use('/api/vpn/log', createVpnLogReadRouter({ log, requireAuth: authed, clientOrigin: origin, servesApps, now }));
  return server;
}
async function call(base, method, route, { body, headers = {}, raw } = {}) {
  const response = await fetch(`${base}${route}`, { method, headers: { Cookie: 'ok', 'X-Requested-With': 'XMLHttpRequest', ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw !== undefined ? raw : (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: response.status, body: json };
}

test('the phone route: login, X-Requested-With, 500 events, 256 KB, the rate; the device label comes from the header', async () => {
  const clock = { now: local(2026, 12, 20, 10) };
  const log = createVpnLog({ dir: fresh(), now: () => clock.now, log: silent });
  const base = urlOf(await listen(app({ log, perMinute: 3, now: () => clock.now })));
  const t = new Date(clock.now - 5000).toISOString();
  const events = [{ t, kind: 'net', type: 'wifi' }, { t, kind: 'bogus' }];
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events }, headers: { Cookie: 'no' } })).status, 404, 'no login: the gate answers');
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events }, headers: { 'X-Requested-With': '' } })).status, 403);
  const ok = await call(base, 'POST', '/api/android-app/vpn-log', { body: { events }, headers: { 'X-T-Agent-Device': 'Pixel 8' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { accepted: 1, rejected: 1 });
  assert.equal(log.read({ src: 'phone' })[0].dev, 'Pixel 8');
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events: 'x' } })).status, 400);
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: {} })).status, 400);
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { raw: '{nope' })).status, 400);
  // The 4th call in the minute is refused (the 400s above count as calls only when they passed the checks: three were refused before the limiter).
  const same = { 'X-T-Agent-Device': 'Pixel 8' };
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events: [] }, headers: same })).status, 200);
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events: [] }, headers: same })).status, 200);
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events: [] }, headers: same })).status, 429);
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events: [] }, headers: { 'X-T-Agent-Device': 'Other phone' } })).status, 200, 'another phone has its own count');
  clock.now += 61_000;
  const big = Array.from({ length: LIMITS.uploadEvents + 1 }, () => ({ t, kind: 'net', type: 'wifi' }));
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: { events: big } })).status, 400, '501 events');
  const fat = { events: [{ t, kind: 'net', type: 'x'.repeat(300 * 1024) }] };
  assert.equal((await call(base, 'POST', '/api/android-app/vpn-log', { body: fat })).status, 413);
});

test('the read route: filters, errors, and 409 on an engine that does not serve the phone apps', async () => {
  const clock = { now: local(2026, 12, 20, 10) };
  const log = createVpnLog({ dir: fresh(), now: () => clock.now, log: silent });
  log.engine('round', { ms: 5, total: 3, alive: 3, dead: 0, retests: 0 });
  log.phone([{ t: new Date(clock.now).toISOString(), kind: 'net', type: 'cell' }], 'Pixel 8');
  const base = urlOf(await listen(app({ log, now: () => clock.now })));
  const all = await call(base, 'GET', '/api/vpn/log?since=24h');
  assert.equal(all.status, 200);
  assert.equal(all.body.count, 2);
  assert.equal(all.body.since, new Date(clock.now - 86_400_000).toISOString());
  assert.deepEqual((await call(base, 'GET', '/api/vpn/log?src=phone')).body.lines.map(line => line.kind), ['net']);
  assert.deepEqual((await call(base, 'GET', '/api/vpn/log?kind=round')).body.lines.map(line => line.kind), ['round']);
  assert.equal((await call(base, 'GET', '/api/vpn/log?limit=1')).body.count, 1);
  for (const bad of ['since=yesterday', 'src=cloud', 'kind=nope', 'limit=0', 'limit=abc']) assert.equal((await call(base, 'GET', `/api/vpn/log?${bad}`)).status, 400, bad);
  assert.equal((await call(base, 'GET', '/api/vpn/log', { headers: { Cookie: 'no' } })).status, 404);
  const other = urlOf(await listen(app({ log, servesApps: () => false })));
  const refused = await call(other, 'GET', '/api/vpn/log');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'APP_MAIN_ENGINE_ONLY');
});

// ---- The hooks of the twin core ----

const SECRET_PROFILE = [
  'proxies:',
  '  - { name: Alpha, type: ss, server: secret-host-1.example, port: 8443, cipher: aes-128-gcm, password: hunter2-password }',
  '  - { name: Beta, type: vmess, server: secret-host-2.example, port: 9443, uuid: 11111111-2222-3333-4444-555555555555, cipher: auto }',
  '  - { name: Gamma, type: ss, server: secret-host-3.example, port: 7443, cipher: aes-128-gcm, password: another-password }',
  'proxy-groups:',
  '  - { name: Auto, type: url-test, proxies: [Alpha, Beta], url: "http://test.example/204", interval: 60 }',
  '  - { name: Proxy, type: select, proxies: [Auto, Gamma] }',
  'rules:',
  '  - MATCH,Proxy',
  '',
].join('\n');
const LIST = {
  DIRECT: { type: 'Direct' }, Alpha: { type: 'Shadowsocks' }, Beta: { type: 'Vmess' }, Gamma: { type: 'Shadowsocks' },
  Auto: { type: 'URLTest', all: ['Alpha', 'Beta'] }, Proxy: { type: 'Selector', all: ['Auto', 'Gamma'] },
};

function harness() {
  const dir = fs.mkdtempSync(path.join(root, 'core-'));
  const logDir = path.join(dir, 'logs');
  const clock = { now: local(2026, 12, 20, 10) };
  const log = createVpnLog({ dir: logDir, now: () => clock.now, log: silent });
  const world = { delay: { Alpha: 100, Beta: 200, Gamma: 300 }, now: 'Alpha', alive: { Alpha: 100, Beta: 200 } };
  const laters = [];
  const emitted = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.pid = 51000;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = signal => { setImmediate(() => child.emit('exit', null, signal)); return true; };
    return child;
  };
  const controller = async (run, method, urlPath) => {
    if (urlPath === '/version') return { status: 200, json: { version: 'v1' } };
    if (urlPath === '/proxies') return { status: 200, json: { proxies: LIST } };
    const delay = /^\/proxies\/([^/?]+)\/delay\?/.exec(urlPath);
    if (delay) { const value = world.delay[decodeURIComponent(delay[1])]; return value ? { status: 200, json: { delay: value } } : { status: 504, json: null }; }
    if (/^\/group\/[^/?]+\/delay\?/.test(urlPath)) return { status: 200, json: world.alive };
    if (/^\/proxies\/[^/?]+$/.test(urlPath)) return { status: 200, json: { now: world.now } };
    return { status: 404, json: null };
  };
  const binary = { supported: true, path: path.join(dir, 'mihomo-1.19.34'), ready: async () => true, ensure: () => null, status: () => ({ state: 'ready' }) };
  const core = createVpnCore({
    dir, binary, profile: () => ({ text: SECRET_PROFILE, sha256: 'abcdef0123456789', content_key: 'key-0123456789abcdef' }), owner: () => 'me', enabled: () => true, servesApps: () => true,
    emit: (topic, options) => emitted.push({ topic, ...options }), now: () => clock.now, timers: { setInterval: () => ({}), clearInterval: () => {} },
    spawn, controller, freePort: async () => 45679, commandOf: () => null, kill: () => {}, log: silent, kick: () => {},
    later: (fn, ms) => { const timer = { fn, ms }; laters.push(timer); return timer; }, vpnLog: log,
  });
  const round = async () => { await core.tick(); await core.nodesIdle(); };
  return { core, clock, world, log, round, emitted, advance: ms => { clock.now += ms; } };
}
const kindsOf = h => h.log.read().map(line => line.kind);

test('the twin core writes its rounds, pushes, choice changes, node changes, in-use changes, reports and test-now', async () => {
  const h = harness();
  await h.core.tick(); // the twin starts
  await h.round(); // the first round: all alive, the first push
  let all = h.log.read();
  const twin = all.find(line => line.kind === 'twin');
  assert.deepEqual([twin.event, twin.profile, twin.proxy], ['start', 'key-0123', false], 'the content key prefix only');
  const round = all.find(line => line.kind === 'round');
  assert.deepEqual([round.total, round.alive, round.dead, round.retests], [3, 3, 0, 0]);
  assert.ok(Number.isFinite(round.ms));
  const push = all.find(line => line.kind === 'push');
  assert.deepEqual([push.urgent, push.reason, push.with_data, push.dead_count], [false, 'first', true, 0]);
  assert.ok(push.bytes > 0 && push.bytes < 3500);
  assert.equal(all.some(line => line.kind === 'node'), false, 'a node that answers the first time is not news');

  // A phone says it uses Alpha: in-use. Then Alpha dies (two failed tests) and the group moves to Beta: node, choice, an urgent push.
  assert.equal(h.core.setInUse('me\u0000Pixel 8', ['Alpha']), true);
  assert.equal(h.core.setInUse('me\u0000Pixel 8', ['Alpha']), true, 'the same list again is no change');
  h.world.delay.Alpha = 0;
  h.world.alive = { Beta: 200 };
  h.world.now = 'Beta';
  h.advance(61_000); await h.round(); // the first failure keeps the old state
  h.advance(11_000); await h.round(); // the second makes it dead
  all = h.log.read();
  assert.deepEqual(all.filter(line => line.kind === 'in-use').map(line => [line.count, line.added, line.removed]), [[1, ['Alpha'], []]]);
  const node = all.find(line => line.kind === 'node');
  assert.deepEqual([node.node, node.from, node.to, node.fails], ['Alpha', 'alive', 'dead', 2]);
  const choice = all.find(line => line.kind === 'choice');
  assert.deepEqual([choice.group, choice.from, choice.to, choice.reason], ['Auto', 'Alpha', 'Beta', 'dead']);
  const urgent = all.filter(line => line.kind === 'push' && line.urgent);
  assert.deepEqual(urgent.map(line => [line.reason, line.dead_count]), [['dead', 1]], 'the node died and the choice left it in the same round: one urgent push with the dead list');
  assert.equal(all.filter(line => line.kind === 'round').length >= 3, true);
  assert.ok(all.some(line => line.kind === 'round' && line.retests >= 1), 'the retest of the failed node is counted');
  assert.deepEqual(all.find(line => line.kind === 'round').stability, { stable: 0, flapping: 0 }, 'the round line has the stability counts (nothing is stable after one round)');
  assert.ok(all.filter(line => line.kind === 'round').every(line => line.stability && Number.isFinite(line.stability.stable)));

  // A phone's report: the engine tests the node at once and agrees (dead) or not (alive).
  const failedDead = await h.core.nodeFailed('Alpha');
  assert.equal(failedDead.alive, false);
  h.world.delay.Beta = 200;
  const failedAlive = await h.core.nodeFailed('Beta');
  assert.equal(failedAlive.alive, true);
  const unknown = await h.core.nodeFailed('Nope');
  assert.equal(unknown.known, false);
  const reports = h.log.read({ kind: 'node-failed' });
  assert.deepEqual(reports.map(line => [line.node, line.retest]), [['Alpha', 'dead'], ['Beta', 'alive'], ['Nope', 'error']]);

  // Recovery: three good tests in a row bring it back (node line), the push waits for the batch (a push-held line, once).
  h.world.delay.Alpha = 100;
  for (let index = 0; index < 3; index += 1) { h.advance(61_000); await h.round(); }
  assert.ok(h.log.read({ kind: 'node' }).some(line => line.node === 'Alpha' && line.from === 'dead' && line.to === 'alive'));
  assert.ok(h.log.read({ kind: 'push-held' }).length >= 1);

  // Test now: a forced round, then one inside the 30 s that is answered at once.
  h.advance(31_000);
  const forced = await h.core.testNow();
  assert.equal(forced.fresh, true);
  const quick = await h.core.testNow();
  assert.equal(quick.fresh, false);
  const tests = h.log.read({ kind: 'test-now' });
  assert.deepEqual(tests.map(line => [line.fresh, line.joined]), [[true, false], [false, false]]);
});

test('the twin core writes its switch and stop; the log never holds a server, a port, a password, a uuid or profile text', async () => {
  const h = harness();
  await h.core.tick();
  await h.round();
  h.world.delay.Beta = 0;
  for (let index = 0; index < 3; index += 1) { h.advance(61_000); await h.round(); }
  h.core.setInUse('k', ['Alpha', 'Beta']);
  await h.core.nodeFailed('Beta');
  await h.core.testNow();
  h.core.stop();
  const files = fs.readdirSync(h.log.dir).map(name => fs.readFileSync(path.join(h.log.dir, name), 'utf8')).join('\n');
  assert.ok(files.includes('"kind":"twin"') && files.includes('"event":"stop"'));
  for (const secret of ['secret-host', 'hunter2', 'another-password', '8443', '9443', '7443', '11111111-2222', 'aes-128-gcm', 'proxy-groups', 'http://test.example', 'abcdef0123456789', 'key-0123456789abcdef']) {
    assert.ok(!files.includes(secret), `the log does not hold "${secret}"`);
  }
  for (const line of files.split('\n').filter(Boolean)) {
    const parsed = JSON.parse(line);
    assert.ok(['engine', 'phone'].includes(parsed.src));
    assert.ok(Number.isFinite(Date.parse(parsed.t)));
  }
});

test('a core with no log (null) works as before', async () => {
  const h = harness();
  const quiet = createVpnCore({ dir: fs.mkdtempSync(path.join(root, 'core-')), binary: { supported: true, path: '/x/mihomo-1.19.34', ready: async () => true, status: () => ({}) }, profile: () => null, owner: () => 'me', log: silent, vpnLog: null });
  assert.equal(typeof quiet.status().twin, 'string');
  assert.deepEqual(kindsOf(h), []);
});

// ---- tcli vpn ----

const T0 = Date.parse('2026-12-20T00:00:00Z');
const at = (minutes, seconds = 0) => new Date(T0 + minutes * 60_000 + seconds * 1000).toISOString();
const FIXTURE = [
  { t: at(0), src: 'engine', kind: 'twin', event: 'start', proxy: false },
  { t: at(1), src: 'engine', kind: 'round', ms: 800, total: 10, alive: 9, dead: 1, retests: 1 },
  { t: at(2), src: 'engine', kind: 'round', ms: 1200, total: 10, alive: 10, dead: 0, retests: 0 },
  { t: at(3), src: 'engine', kind: 'node', node: 'HK-1', from: 'alive', to: 'dead', fails: 2 },
  { t: at(5), src: 'engine', kind: 'node', node: 'HK-1', from: 'dead', to: 'alive', delay: 90, oks: 3 },
  { t: at(6), src: 'engine', kind: 'node', node: 'HK-1', from: 'alive', to: 'dead', fails: 2 },
  { t: at(7), src: 'engine', kind: 'node', node: 'US-2', from: 'alive', to: 'dead', fails: 2 },
  { t: at(4), src: 'engine', kind: 'choice', group: 'Auto', from: 'HK-1', to: 'JP-1', reason: 'dead' },
  { t: at(8), src: 'engine', kind: 'choice', group: 'Auto', from: 'JP-1', to: 'HK-2', reason: 'faster' },
  { t: at(3, 5), src: 'engine', kind: 'push', urgent: true, reason: 'dead', bytes: 300, with_data: true, dead_count: 1 },
  { t: at(70), src: 'engine', kind: 'push', urgent: false, reason: 'batch', bytes: 5000, with_data: false, dead_count: 2 },
  { t: at(71), src: 'engine', kind: 'push-held', reason: 'too soon' },
  { t: at(9), src: 'engine', kind: 'in-use', count: 2, added: ['HK-1'], removed: [] },
  { t: at(10), src: 'engine', kind: 'node-failed', node: 'HK-1', retest: 'dead', ms: 300 },
  { t: at(11), src: 'engine', kind: 'node-failed', node: 'JP-1', retest: 'alive', ms: 250 },
  { t: at(12), src: 'engine', kind: 'test-now', fresh: true, ms: 4000, joined: false },
  { t: at(20), src: 'phone', dev: 'Pixel 8', kind: 'start', mode: 'engine', reason: 'engine-fresh', engine_age_s: 20, test_now: 'fresh', up: at(20, 30) },
  { t: at(21), src: 'phone', dev: 'Pixel 8', kind: 'start', mode: 'self', reason: 'unreachable', test_now: 'timeout', up: at(21, 10) },
  { t: at(22), src: 'phone', dev: 'Pixel 8', kind: 'stop', reason: 'off', run_s: 600, up: at(30) },
  { t: at(23), src: 'phone', dev: 'Pixel 8', kind: 'select-switch', group: 'Proxy', from: 'HK-1', to: 'JP-1', why: 'dial-failure', up: at(30) },
  { t: at(24), src: 'phone', dev: 'Pixel 8', kind: 'dial-fail', node: 'HK-1', targets: 3, local_test: 'fail', ms: 5000, up: at(30) },
  { t: at(25), src: 'phone', dev: 'Pixel 8', kind: 'dial-fail', node: 'HK-1', targets: 2, local_test: 'ok', ms: 120, up: at(30) },
  { t: at(26), src: 'phone', dev: 'Pixel 8', kind: 'bad-expire', node: 'HK-1', retest: 'ok', up: at(30) },
  { t: at(27), src: 'phone', dev: 'Pixel 8', kind: 'hint', shown: true, reason: 'unreachable', up: at(30) },
  { t: at(37), src: 'phone', dev: 'Pixel 8', kind: 'hint', shown: false, reason: 'unreachable', for_s: 600, up: at(37, 5) },
  { t: at(28), src: 'phone', dev: 'Pixel 8', kind: 'mode-switch', to: 'self', up: at(30) },
  { t: at(29), src: 'phone', dev: 'Pixel 8', kind: 'net', type: 'cell', up: at(30) },
  { t: at(60), src: 'phone', dev: 'Pixel 8', kind: 'poll', polls: 12, events: 5, wait_s: 3000, cuts: 1, up: at(60, 2) },
  { t: at(40), src: 'engine', kind: 'profile', quiet: true, sections: 1 },
  { t: at(41), src: 'engine', kind: 'profile', quiet: true, sections: 1 },
  { t: at(42), src: 'engine', kind: 'profile', quiet: false, sections: 2 },
  { t: at(43), src: 'engine', kind: 'twin', event: 'reload', ok: true, profile: 'abcd1234' },
  { t: at(44), src: 'engine', kind: 'twin', event: 'reload', ok: false, fallback: true, profile: 'abcd1235' },
  { t: at(45), src: 'phone', dev: 'Pixel 8', kind: 'profile', why: 'start', changed: true, applied: 'none', up: at(50) },
  { t: at(46), src: 'phone', dev: 'Pixel 8', kind: 'profile', why: 'age', changed: true, applied: 'reload', up: at(50) },
  { t: at(47), src: 'phone', dev: 'Pixel 8', kind: 'profile', why: 'dial-failure', changed: false, applied: 'none', up: at(50) },
];

test('tcli vpn summary report on the fixture: every part of the report', () => {
  const report = tcliVpn.summarize(FIXTURE, { sinceMs: T0, endMs: T0 + 2 * 3_600_000 });
  assert.equal(report.lines.total, FIXTURE.length);
  assert.deepEqual([report.lines.engine, report.lines.phone], [21, 15]);
  assert.deepEqual([report.pushes.total, report.pushes.urgent, report.pushes.batched, report.pushes.held, report.pushes.with_data], [2, 1, 1, 1, 1]);
  assert.equal(report.period.hours, 1.2, 'the rates divide by the span the lines cover (minute 0 to minute 71), not by the 2 hours asked for');
  assert.equal(report.pushes.per_hour, 1.7, '2 pushes in 71 minutes');
  assert.deepEqual(report.pushes.reasons, { 'urgent:dead': 1, 'batch:batch': 1 });
  assert.deepEqual(report.pushes.busiest_hour.pushes, 1);
  assert.deepEqual(report.rounds, { total: 2, avg_ms: 1000, avg_alive: 9.5, avg_dead: 0.5, retests: 1 });
  assert.deepEqual(report.flapping_nodes[0], { node: 'HK-1', changes: 3, dead_s: (2 + 114) * 60, still_dead: true }, 'dead from minute 3 to 5, then from minute 6 to the end of the period (120)');
  assert.deepEqual(report.flapping_nodes[1], { node: 'US-2', changes: 1, dead_s: 113 * 60, still_dead: true });
  assert.deepEqual(report.choices, { Auto: { changes: 2, reasons: { dead: 1, faster: 1 } } });
  assert.equal(report.in_use_changes, 1);
  assert.deepEqual(report.node_failed, { total: 2, engine_agreed: 1, engine_disagreed: 1, error: 0 });
  assert.deepEqual(report.test_now, { total: 1, fresh: 1, joined: 0, avg_ms: 4000 });
  assert.deepEqual(report.twin, { start: 1, reload: 2 });
  assert.deepEqual(report.profile_changes, { total: 3, quiet: 2, normal: 1 }, 'the engine\'s profile lines only');
  assert.deepEqual(report.twin_reloads, { total: 2, ok: 1, fell_back_to_restart: 1 });
  assert.deepEqual(report.phone.profile_pickups, { total: 3, by_why: { start: 1, age: 1, 'dial-failure': 1 }, changed: 2, by_applied: { none: 2, reload: 1 }, refused: 0 });
  assert.deepEqual(report.phone.starts, { total: 2, by_mode: { engine: 1, self: 1 }, by_reason: { 'engine-fresh': 1, unreachable: 1 }, test_now: { fresh: 1, timeout: 1 } });
  assert.deepEqual(report.phone.stops, { total: 1, by_reason: { off: 1 }, avg_run_s: 600 });
  assert.deepEqual(report.phone.select_switches, { total: 1, by_why: { 'dial-failure': 1 }, by_node: { 'JP-1': 1 } });
  assert.deepEqual(report.phone.dial_failures, { total: 2, by_node: { 'HK-1': 2 }, local_test: { fail: 1, ok: 1 }, bad_expired: { ok: 1 } });
  assert.deepEqual(report.phone.hint, { shown: 1, seconds: 600 });
  assert.deepEqual(report.phone.mode_switches, { self: 1 });
  assert.deepEqual(report.phone.net, { cell: 1 });
  assert.deepEqual(report.phone.poll, { reports: 1, polls: 12, events: 5, wait_s: 3000, cuts: 1 });
  assert.deepEqual(report.phone.devices, { 'Pixel 8': 15 });
  assert.equal(report.upload_gap_s.events, 15);
  assert.equal(report.upload_gap_s.max, 8 * 60);
  const text = tcliVpn.formatSummary(report);
  for (const part of ['Pushes of vpn-nodes', '2 in all: 1 urgent, 1 batched', 'Node rounds', 'HK-1: 3 changes, dead for 1h56m (still dead)', 'Auto: 2 changes (dead 1, faster 1)', 'the engine agreed 1 times', 'starts 2: by mode engine 1, self 1',
    'dial failures 2', 'profile changes 3: 2 quiet (servers only, no event), 1 normal', 'twin reloads in place 2: 1 ok, 1 fell back to a restart', 'profile pickups 3: by reason', 'hint shown 1 times, 10m00s in all', 'Upload delay']) assert.ok(text.includes(part), `the text has "${part}":\n${text}`);
  console.log(`\n--- sample of tcli vpn summary on the fixture ---\n${text}\n---`);
});

test('tcli vpn summary: pushes per hour use the span of the lines, also for a log shorter than the asked window', () => {
  const lines = [0, 10, 20, 30].map(minute => ({ t: at(minute), src: 'engine', kind: 'push', urgent: false, reason: 'batch', bytes: 100, with_data: true, dead_count: 0 }));
  lines.push({ t: at(60), src: 'engine', kind: 'round', ms: 900, total: 5, alive: 5, dead: 0, retests: 0 });
  const week = tcliVpn.summarize(lines, { sinceMs: T0 - 7 * 86_400_000, endMs: T0 + 3_600_000 });
  assert.equal(week.period.hours, 1);
  assert.equal(week.pushes.per_hour, 4, '4 pushes in the hour the log covers, not in 8 days');
});

test('tcli vpn summary counts the `steadier` reason and the log keeps it', () => {
  const lines = [
    { t: at(1), src: 'engine', kind: 'choice', group: 'Auto', from: 'A', to: 'B', reason: 'steadier' },
    { t: at(40), src: 'engine', kind: 'choice', group: 'Auto', from: 'B', to: 'C', reason: 'faster' },
    { t: at(80), src: 'engine', kind: 'choice', group: 'Auto', from: 'C', to: 'D', reason: 'steadier' },
  ];
  const report = tcliVpn.summarize(lines, { sinceMs: T0, endMs: T0 + 2 * 3_600_000 });
  assert.deepEqual(report.choices, { Auto: { changes: 3, reasons: { steadier: 2, faster: 1 } } });
  assert.ok(tcliVpn.formatSummary(report).includes('Auto: 3 changes (steadier 2, faster 1)'));
});

test('tcli vpn summary on an empty log is a short report, not an error', () => {
  const text = tcliVpn.formatSummary(tcliVpn.summarize([], { sinceMs: T0, endMs: T0 + 3_600_000 }));
  assert.ok(text.includes('lines 0 (engine 0, phone 0)'));
  assert.ok(text.includes('flapping') || text.includes('Nodes that change state most\n  none'));
});

test('tcli vpn log and summary talk to /api/tcli/vpn/log with the terminal credential and print what they get', async () => {
  const clock = { now: local(2026, 12, 20, 10) };
  const log = createVpnLog({ dir: fresh(), now: () => clock.now, log: silent });
  log.engine('push', { urgent: true, reason: 'dead', bytes: 99, with_data: true, dead_count: 1 });
  log.engine('node', { node: 'HK-1', from: 'alive', to: 'dead', fails: 2 });
  log.phone([{ t: new Date(clock.now - 1000).toISOString(), kind: 'start', mode: 'engine', reason: 'engine-fresh', test_now: 'none' }], 'Pixel 8');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
  const TOKEN = 'e'.repeat(64);
  const relay = express();
  relay.use('/api/tcli', createVpnLogRelayRouter({ db, verifyToken: (task, terminal, token) => task === 12 && terminal === 'term-a' && token === TOKEN, log, now: () => clock.now }));
  relay.use((req, res) => res.status(418).json({ passed_on: true }));
  const base = urlOf(await listen(relay));
  const env = { TA_HOOK_URL: `${base}/hook?task=12&terminal=term-a`, TA_HOOK_TOKEN: TOKEN };
  const run = async argv => {
    let out = '';
    let err = '';
    const code = await tcli.main(['vpn', ...argv], { env, stdout: { write: text => { out += text; } }, stderr: { write: text => { err += text; } } });
    return { code, out, err };
  };
  const raw = await run(['log', '--since', '24h', '--src', 'engine']);
  assert.equal(raw.code, 0, raw.err);
  const printed = raw.out.split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.deepEqual(printed.map(line => line.kind), ['push', 'node']);
  const kind = await run(['log', '--kind', 'start']);
  assert.deepEqual(kind.out.split('\n').filter(Boolean).map(line => JSON.parse(line).src), ['phone']);
  const summary = await run(['summary']);
  assert.equal(summary.code, 0, summary.err);
  assert.ok(summary.out.includes('1 in all: 1 urgent, 0 batched'));
  assert.ok(summary.out.includes('starts 1: by mode engine 1'));
  const json = await run(['summary', '--json']);
  assert.equal(JSON.parse(json.out).pushes.urgent, 1);
  assert.equal((await run(['log', '--since', 'soon'])).code, 1, 'a bad --since is a usage error');
  assert.equal((await run(['log', '--src', 'cloud'])).code, 1);
  assert.equal((await run(['nope'])).code, 1);
  const help = await tcli.main(['vpn', 'help'], { env, stdout: { write: text => { out2 += text; } }, stderr: { write: () => {} } });
  assert.equal(help, 0);
  // A request with no terminal headers is passed on untouched (it meets the login gate like any route).
  const bare = await fetch(`${base}/api/tcli/vpn/log`);
  assert.equal(bare.status, 418);
  const wrong = await fetch(`${base}/api/tcli/vpn/log`, { headers: { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': 'f'.repeat(64) } });
  assert.equal(wrong.status, 403);
});
let out2 = '';

test('the crash kind: long fields keep their own cut, a wrong source or type is refused, other strings stay at 200', () => {
  const clock = { now: local(2026, 12, 20, 10) };
  const dir = fresh();
  const log = createVpnLog({ dir, now: () => clock.now, log: silent });
  const t = new Date(local(2026, 12, 20, 9, 55)).toISOString();
  const stack = `java.lang.IllegalStateException: x\n${'  at local.tagent.android.Foo.bar(Foo.kt:1)\n'.repeat(300)}`;
  assert.deepEqual(log.phone([
    { t, kind: 'crash', source: 'handler', thread: 'main', app: '2.274.0', exc: 'java.lang.IllegalStateException', msg: 'm'.repeat(500), stack, extra: 'dropped' },
    { t, kind: 'crash', source: 'exit', reason: 'anr', description: 'd'.repeat(500), trace: 't'.repeat(9000) },
    { t, kind: 'crash', source: 'other' },
    { t, kind: 'crash', source: 'handler', stack: 5 },
  ], 'Pixel 8'), { accepted: 2, rejected: 2 });
  const got = lines(path.join(dir, 'vpn-2026-12-20.jsonl'));
  assert.equal(got[0].msg.length, 300);
  assert.equal(got[0].stack.length, 8000);
  assert.equal(got[0].exc, 'java.lang.IllegalStateException');
  assert.equal(got[0].extra, undefined);
  assert.equal(got[1].description.length, 300);
  assert.equal(got[1].trace.length, 4096);
  const long = createVpnLog({ dir: fresh(), now: () => clock.now, log: silent });
  assert.deepEqual(long.phone([{ t, kind: 'crash', source: 'handler', exc: 'e'.repeat(500) }], 'P'), { accepted: 1, rejected: 0 });
  assert.equal(long.read({ kind: 'crash' })[0].exc.length, 200);
});

test('tcli vpn summary: the Crashes section counts, shows the last exception and the first app frame', () => {
  const t0 = Date.UTC(2026, 11, 20, 8);
  const row = (minute, extra) => ({ t: new Date(t0 + minute * 60_000).toISOString(), src: 'phone', dev: 'Pixel 8', up: new Date(t0 + minute * 60_000 + 1000).toISOString(), kind: 'crash', ...extra });
  const lines = [
    row(1, { source: 'exit', reason: 'crash', description: 'crash' }),
    row(2, { source: 'handler', app: '2.274.0', exc: 'java.lang.NullPointerException', msg: 'boom', stack: 'java.lang.NullPointerException: boom\n  at android.webkit.CookieManager.getInstance(CookieManager.java:1)\n  at local.tagent.android.VpnSync.fetchProfileNow(VpnSync.kt:36)\n' }),
  ];
  const report = tcliVpn.summarize(lines, { sinceMs: t0, endMs: t0 + 3_600_000 });
  assert.equal(report.crashes.total, 2);
  assert.deepEqual(report.crashes.by_source, { exit: 1, handler: 1 });
  assert.equal(report.crashes.last.exc, 'java.lang.NullPointerException');
  assert.equal(report.crashes.last.app_frame, 'at local.tagent.android.VpnSync.fetchProfileNow(VpnSync.kt:36)');
  const text = tcliVpn.formatSummary(report);
  assert.match(text, /Crashes\n {2}2 \(/);
  assert.match(text, /first app frame: at local\.tagent\.android\.VpnSync/);
  assert.match(tcliVpn.formatSummary(tcliVpn.summarize([], { sinceMs: t0, endMs: t0 + 1 })), /Crashes\n {2}none/);
});
