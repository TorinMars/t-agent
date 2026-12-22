// Item 2.2 of T-Agent Browser, the bridge client (apps/browser/main/pairing.js, bridge.js, bridge-commands.js, bridge-page.js): pure logic on temporary
// folders with a fake WebSocket and a fake tab model, and an integration part that pairs a bridge client against a real T-Agent bridge server
// (services/browser-bridge.js behind a loopback HTTP server, as test/browser-ext-routes.test.js builds it) with kind `app`.
// "Built: the bridge client (item 2.2)" in docs/design/browser-app-engine-connection.md. No Electron.
const test = require('node:test');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const express = require('express');
const pairing = require('../apps/browser/main/pairing');
const { createBridge, BACKOFF, CLOSE, PING_MS, SILENT_MS } = require('../apps/browser/main/bridge');
const { createCommands, loadShared, SUPPORTED, UNSUPPORTED, METHODS: APP_METHODS, WIRE_FEATURES } = require('../apps/browser/main/bridge-commands');
const { call: pageCall } = require('../apps/browser/main/bridge-page');
const { createDownloadsBridge } = require('../apps/browser/main/downloads-bridge');
const { METHODS, APP_ORIGIN, APP_PAIRING_FILE } = require('../services/browser-bridge');
const { createBrowserPairRouter, createBrowserPageRouter } = require('../routes/browser-ext');
const { bridgeServer, memoryDb, waitFor } = require('./helpers/fake-browser-ext');

const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const TOKEN = `tab_${'A1b2C3d4'.repeat(5)}`;
const modeOf = file => fs.statSync(file).mode & 0o777;

// ---- pairing.js ----

test('codes: any case, spaces and dashes are accepted, anything else is not', () => {
  assert.equal(pairing.normalizeCode('abcd-2345'), 'ABCD2345');
  assert.equal(pairing.normalizeCode(' AbCd 2345 '), 'ABCD2345');
  for (const bad of ['', 'ABCD234', 'ABCD23456', 'ABCD0123', 'ABCDIO12', null, undefined, 12345678]) assert.equal(pairing.normalizeCode(bad), null, String(bad));
});

test('the data home: the preference first, then TAGENT_HOME, T_AGENT_DATA_DIR, then ~/.tagent', () => {
  const homedir = () => '/Users/p';
  assert.equal(pairing.resolveDataHome({ env: {}, homedir }), '/Users/p/.tagent');
  assert.equal(pairing.resolveDataHome({ env: { T_AGENT_DATA_DIR: '/old' }, homedir }), '/old');
  assert.equal(pairing.resolveDataHome({ env: { T_AGENT_DATA_DIR: '/old', TAGENT_HOME: '/new' }, homedir }), '/new');
  assert.equal(pairing.resolveDataHome({ env: { TAGENT_HOME: '/new' }, homedir, preference: '/pref' }), '/pref');
  assert.equal(pairing.resolveDataHome({ env: { TAGENT_HOME: '~/data' }, homedir }), '/Users/p/data');
  assert.equal(pairing.readDataHomePreference((file, args) => { assert.deepEqual([file, args], ['defaults', ['read', 'local.t-agent.browser', 'DataHome']]); return '/pref\n'; }), '/pref');
  assert.equal(pairing.readDataHomePreference(() => { throw new Error('does not exist'); }), null);
});

test('the engine address comes from app.json and must be a loopback address without credentials', () => {
  const dataHome = tmp('ta-bridge-home-');
  const write = value => fs.writeFileSync(path.join(dataHome, 'app.json'), typeof value === 'string' ? value : JSON.stringify(value));
  assert.equal(pairing.readServerUrl({ fs, dataHome }), null, 'no file');
  write('{ not json');
  assert.equal(pairing.readServerUrl({ fs, dataHome }), null);
  write({ url: 'http://127.0.0.1:3000/' });
  assert.equal(pairing.readServerUrl({ fs, dataHome }), 'http://127.0.0.1:3000');
  write({ url: 'http://localhost:3100' });
  assert.equal(pairing.readServerUrl({ fs, dataHome }), 'http://localhost:3100');
  for (const url of ['http://192.168.1.5:3000', 'http://example.com', 'ftp://127.0.0.1', 'http://user:pw@127.0.0.1:3000', 42, null]) { write({ url }); assert.equal(pairing.readServerUrl({ fs, dataHome }), null, String(url)); }
  assert.equal(pairing.socketUrl('http://127.0.0.1:3000'), 'ws://127.0.0.1:3000/api/browser-ext/ws');
  assert.equal(pairing.socketUrl('https://127.0.0.1:3443'), 'wss://127.0.0.1:3443/api/browser-ext/ws');
});

test('the pairing file: a valid one is read, an expired or damaged one is removed, removing twice is fine', () => {
  const dataHome = tmp('ta-bridge-home-');
  const file = path.join(dataHome, pairing.PAIRING_FILE);
  const now = () => Date.parse('2026-12-21T10:00:00Z');
  assert.equal(pairing.readPairingFile({ fs, dataHome, now }), null);
  fs.writeFileSync(file, JSON.stringify({ code: 'abcd2345', expires_at: '2026-12-21T10:05:00Z', kind: 'app' }));
  assert.deepEqual(pairing.readPairingFile({ fs, dataHome, now }), { code: 'ABCD2345', expiresAt: Date.parse('2026-12-21T10:05:00Z') });
  assert.ok(fs.existsSync(file), 'reading does not remove a valid file: that happens after the trade');
  fs.writeFileSync(file, JSON.stringify({ code: 'ABCD2345', expires_at: '2026-12-21T09:59:00Z' }));
  assert.equal(pairing.readPairingFile({ fs, dataHome, now }), null);
  assert.ok(!fs.existsSync(file), 'an expired file is removed');
  fs.writeFileSync(file, 'garbage');
  assert.equal(pairing.readPairingFile({ fs, dataHome, now }), null);
  pairing.removePairingFile({ fs, dataHome });
  pairing.removePairingFile({ fs, dataHome });
});

test('the token store: mode 0600, a loose file is repaired, a damaged one is ignored, the token never appears in an error', () => {
  const dir = path.join(tmp('ta-bridge-profile-'), 'profile');
  const store = pairing.createTokenStore({ fs, dir });
  assert.equal(store.load(), null);
  store.save({ token: TOKEN, browserId: 'br_1', serverName: 'T01' }, () => Date.parse('2026-12-21T10:00:00Z'));
  assert.equal(modeOf(store.file), 0o600);
  assert.equal(modeOf(dir), 0o700);
  assert.deepEqual(store.load(), { token: TOKEN, browserId: 'br_1', serverName: 'T01', pairedAt: '2026-12-21T10:00:00.000Z' });
  fs.chmodSync(store.file, 0o644);
  assert.equal(store.load().token, TOKEN);
  assert.equal(modeOf(store.file), 0o600, 'a file open to others is repaired when it is read');
  assert.deepEqual(fs.readdirSync(dir), ['bridge-pairing.json'], 'no temporary file is left');
  assert.throws(() => store.save({ token: 'tab_short' }), error => error.code === 'PAIRING_FAILED' && !error.message.includes('tab_short'));
  fs.writeFileSync(store.file, '{"token":"nope"}');
  assert.equal(store.load(), null);
  store.clear();
  store.clear();
  assert.equal(store.load(), null);
});

test('trading a code: the body, errors and an unreachable engine', async () => {
  const seen = [];
  const answer = (status, body) => async (url, init) => { seen.push({ url: String(url), init }); return { ok: status < 400, status, json: async () => body }; };
  const done = await pairing.pairWithCode({ fetchImpl: answer(200, { token: TOKEN, browser_id: 'br_9', server_name: 'T01' }), serverUrl: 'http://127.0.0.1:3000', code: 'abcd-2345', version: '0.0.1', userAgent: 'UA' });
  assert.deepEqual(done, { token: TOKEN, browserId: 'br_9', serverName: 'T01' });
  assert.equal(seen[0].url, 'http://127.0.0.1:3000/api/browser-ext/pair');
  assert.deepEqual(JSON.parse(seen[0].init.body), { code: 'ABCD2345', name: 'T-Agent Browser', version: '0.0.1', user_agent: 'UA', kind: 'app' });
  assert.equal(seen[0].init.headers.Origin, undefined, 'a Node program sends no Origin to the pairing route');
  await assert.rejects(pairing.pairWithCode({ fetchImpl: answer(400, { error: 'PAIR_CODE_INVALID', message: 'No' }), serverUrl: 'http://127.0.0.1:3000', code: 'ABCD2345' }), { code: 'PAIR_CODE_INVALID' });
  await assert.rejects(pairing.pairWithCode({ fetchImpl: answer(200, { token: 'tab_x' }), serverUrl: 'http://127.0.0.1:3000', code: 'ABCD2345' }), { code: 'PAIRING_FAILED' });
  await assert.rejects(pairing.pairWithCode({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, serverUrl: 'http://127.0.0.1:3000', code: 'ABCD2345' }), { code: 'PAIRING_UNREACHABLE' });
  await assert.rejects(pairing.pairWithCode({ fetchImpl: answer(200, {}), serverUrl: 'http://127.0.0.1:3000', code: 'short' }), { code: 'PAIR_CODE_INVALID' });
});

// ---- bridge.js with a fake socket and fake timers ----

class FakeSocket {
  static all = [];
  constructor(url, options) { this.url = url; this.options = options; this.readyState = 0; this.sent = []; this.closed = null; FakeSocket.all.push(this); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close(code, reason) { this.closed = { code, reason }; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen(); }
  receive(message) { this.onmessage({ data: typeof message === 'string' ? message : JSON.stringify(message) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose({ code }); }
}

function fakeClock() {
  let time = 1_000_000;
  const timers = new Map();
  let nextId = 1;
  const add = (fn, ms, every) => { const id = nextId++; timers.set(id, { fn, at: time + ms, every }); return id; };
  return {
    now: () => time,
    timers: { setTimeout: (fn, ms) => add(fn, ms, null), clearTimeout: id => timers.delete(id), setInterval: (fn, ms) => add(fn, ms, ms), clearInterval: id => timers.delete(id) },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        time = timer.at;
        if (timer.every) timer.at += timer.every; else timers.delete(id);
        timer.fn();
      }
      time = end;
    },
    count: () => timers.size,
  };
}

function bridgeFixture({ stored = true, app = { url: 'http://127.0.0.1:3777' }, dispatch = async () => ({}), fetchImpl, more = {} } = {}) {
  FakeSocket.all = [];
  const dataHome = tmp('ta-bridge-home-');
  if (app) fs.writeFileSync(path.join(dataHome, 'app.json'), JSON.stringify(app));
  const profile = tmp('ta-bridge-profile-');
  const tokenStore = pairing.createTokenStore({ fs, dir: profile });
  if (stored) tokenStore.save({ token: TOKEN, browserId: 'br_1', serverName: 'T01' });
  const clock = fakeClock();
  const states = [];
  const bridge = createBridge({
    WebSocketImpl: FakeSocket, fs, fetchImpl, dataHome: () => dataHome, tokenStore, dispatch, methods: ['tabs.list'], features: ['session.bind'], version: '0.0.1', userAgent: 'UA',
    onState: state => states.push(state.status), timers: clock.timers, now: clock.now, random: () => 1, ...more,
  });
  return { bridge, clock, dataHome, tokenStore, states, socket: () => FakeSocket.all[FakeSocket.all.length - 1] };
}

test('a stored token connects with the app Origin and says hello; the welcome makes it online', () => {
  const f = bridgeFixture();
  f.bridge.start();
  const socket = f.socket();
  assert.equal(socket.url, 'ws://127.0.0.1:3777/api/browser-ext/ws');
  assert.equal(socket.options.headers.Origin, APP_ORIGIN);
  assert.equal(f.bridge.state().status, 'connecting');
  socket.open();
  assert.deepEqual(socket.sent[0], { type: 'hello', token: TOKEN, version: '0.0.1', protocol: 1, browser: { name: 'T-Agent Browser', user_agent: 'UA' }, methods: ['tabs.list'], features: ['session.bind'] });
  socket.receive({ type: 'welcome', protocol: 1, server_name: 'T01', browser_id: 'br_1', features: ['session.bind'] });
  assert.equal(f.bridge.state().status, 'online');
  assert.equal(f.bridge.state().serverName, 'T01');
  assert.deepEqual(f.bridge.welcome().features, ['session.bind']);
  assert.equal(JSON.stringify(f.states).includes(TOKEN), false, 'the token is not part of the state');
  f.bridge.stop();
});

test('commands are answered: a result, an error code, a bad code becomes INTERNAL, and a slow command times out', async () => {
  const seen = [];
  const f = bridgeFixture({ dispatch: async command => {
    seen.push(command);
    if (command.method === 'tabs.list') return { tabs: [] };
    if (command.method === 'tabs.close') throw Object.assign(new Error('There is no such tab'), { code: 'TAB_NOT_FOUND' });
    if (command.method === 'tabs.open') throw new Error('boom');
    return new Promise(() => {});
  } });
  f.bridge.start();
  const socket = f.socket();
  socket.open();
  socket.receive({ type: 'welcome', features: [] });
  socket.receive({ type: 'cmd', id: 'c_1', method: 'tabs.list', params: { a: 1 }, session: { key: 'e|1|t' }, timeout_ms: 5000 });
  socket.receive({ type: 'cmd', id: 'c_2', method: 'tabs.close', params: {} });
  socket.receive({ type: 'cmd', id: 'c_3', method: 'tabs.open', params: {} });
  socket.receive({ type: 'cmd', id: 'c_4', method: 'page.snapshot', params: {}, timeout_ms: 2000 });
  await new Promise(resolve => setImmediate(resolve));
  f.clock.advance(2500);
  await new Promise(resolve => setImmediate(resolve));
  const results = Object.fromEntries(socket.sent.filter(message => message.type === 'result').map(message => [message.id, message]));
  assert.deepEqual(results.c_1, { type: 'result', id: 'c_1', ok: true, result: { tabs: [] } });
  assert.deepEqual(results.c_2.error, { code: 'TAB_NOT_FOUND', message: 'There is no such tab' });
  assert.deepEqual(results.c_3.error, { code: 'INTERNAL', message: 'boom' });
  assert.equal(results.c_4.error.code, 'TIMEOUT');
  const { hold, unhold, onExpire, ...command } = seen[0];
  assert.deepEqual(command, { id: 'c_1', method: 'tabs.list', params: { a: 1 }, session: { key: 'e|1|t' }, timeoutMs: 5000, cmdId: 'c_1', rules: undefined });
  for (const fn of [hold, unhold, onExpire]) assert.equal(typeof fn, 'function'); // item 2.5: a question to the person pauses the timer
  assert.equal(seen[1].session, null);
  f.bridge.stop();
});

test('item 2.5 on the wire: handovers in the hello, approval.answer, rules.changed, a paused command timer, req and res', async () => {
  const seen = [];
  let command;
  const f = bridgeFixture({
    dispatch: received => { command = received; return new Promise(() => {}); },
    more: {
      features: ['approval'], getHandovers: () => [{ tab_id: 3, session_key: 'e|1|t', site: 'https://acme.example', mode: 'ask' }],
      onApprovalAnswer: message => seen.push(message), onRulesChanged: () => seen.push('rules'), onDisconnect: () => seen.push('gone'),
    },
  });
  f.bridge.start();
  const socket = f.socket();
  socket.open();
  assert.equal(socket.sent[0].handovers[0].tab_id, 3);
  socket.receive({ type: 'welcome', features: ['ext.req', 'approval'] });
  socket.receive({ type: 'approval.answer', id: 'ap_abc123', answer: 'deny', by: 'page' });
  socket.receive({ type: 'rules.changed' });
  assert.deepEqual(seen, [{ id: 'ap_abc123', answer: 'deny' }, 'rules']);
  socket.receive({ type: 'cmd', id: 'c_9', method: 'input.click', params: {}, rules: [{ site: 'https://acme.example', kinds: ['send'] }], timeout_ms: 2000 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(command.rules[0].site, 'https://acme.example');
  command.hold();
  f.clock.advance(10000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(socket.sent.filter(message => message.type === 'result').length, 0, 'held: no timeout');
  command.unhold();
  f.clock.advance(2001);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(socket.sent.find(message => message.type === 'result').error.code, 'TIMEOUT');
  const listed = f.bridge.request('sessions.list');
  const req = socket.sent.find(message => message.type === 'req');
  socket.receive({ type: 'res', id: req.id, ok: true, result: { sessions: [{ key: 'e|1|t' }] } });
  assert.equal((await listed).sessions[0].key, 'e|1|t');
  f.bridge.stop();
  assert.equal(seen.at(-1), 'gone');
});

test('it pings every 20 s and closes a connection that went silent', () => {
  const f = bridgeFixture();
  f.bridge.start();
  const socket = f.socket();
  socket.open();
  socket.receive({ type: 'welcome' });
  f.clock.advance(PING_MS);
  assert.deepEqual(socket.sent.filter(message => message.type === 'ping').length, 1);
  socket.receive({ type: 'pong' });
  f.clock.advance(PING_MS * 2);
  assert.equal(socket.sent.filter(message => message.type === 'ping').length, 3);
  assert.equal(socket.closed, null);
  f.clock.advance(SILENT_MS + PING_MS);
  assert.ok(socket.closed, 'a minute without any message: the socket is closed');
  f.bridge.stop();
});

test('reconnecting: the delay grows to the limit, resets after a welcome, and a missing engine waits', () => {
  const f = bridgeFixture();
  f.bridge.start();
  const delays = [];
  for (let i = 0; i < 7; i += 1) {
    const socket = f.socket();
    const before = FakeSocket.all.length;
    socket.open();
    socket.drop(1006);
    let waited = 0;
    while (FakeSocket.all.length === before && waited < 40_000) { f.clock.advance(250); waited += 250; }
    delays.push(waited);
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.ok(BACKOFF.max === 30000);
  const socket = f.socket();
  socket.open();
  socket.receive({ type: 'welcome' });
  socket.drop(1006);
  const before = FakeSocket.all.length;
  f.clock.advance(1000);
  assert.equal(FakeSocket.all.length, before + 1, 'the delay is back to the first step after a welcome');
  f.bridge.stop();
  // No engine: no socket, the state says so, and it tries again.
  const g = bridgeFixture({ app: null });
  g.bridge.start();
  assert.equal(g.bridge.state().status, 'no-engine');
  assert.equal(FakeSocket.all.length, 0);
  fs.writeFileSync(path.join(g.dataHome, 'app.json'), JSON.stringify({ url: 'http://127.0.0.1:3999' }));
  g.clock.advance(1000);
  assert.equal(FakeSocket.all.length, 1);
  g.bridge.stop();
});

test('close codes: 4401 forgets the token, 4426 stops, 4409 waits longer, stop() ends everything', () => {
  const f = bridgeFixture();
  f.bridge.start();
  f.socket().open();
  f.socket().drop(CLOSE.UNAUTHORIZED);
  assert.equal(f.bridge.state().status, 'not-paired');
  assert.equal(f.tokenStore.load(), null, 'the revoked token is removed from the profile folder');
  f.clock.advance(60_000);
  assert.equal(FakeSocket.all.length, 1, 'no new connection without a token');
  f.bridge.stop();

  const g = bridgeFixture();
  g.bridge.start();
  g.socket().open();
  g.socket().drop(CLOSE.PROTOCOL);
  assert.equal(g.bridge.state().status, 'unsupported');
  g.clock.advance(60_000);
  assert.equal(FakeSocket.all.length, 1);
  g.bridge.stop();

  const h = bridgeFixture();
  h.bridge.start();
  h.socket().open();
  h.socket().receive({ type: 'welcome' });
  h.socket().drop(CLOSE.REPLACED);
  h.clock.advance(4000);
  assert.equal(FakeSocket.all.length, 1);
  h.clock.advance(1500);
  assert.equal(FakeSocket.all.length, 2);
  h.bridge.stop();
  assert.equal(h.clock.count(), 0, 'no timer is left after stop()');
});

test('without a token it waits for the pairing file, trades it, stores the token (0600) and connects', async () => {
  const calls = [];
  const f = bridgeFixture({ stored: false, fetchImpl: async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ token: TOKEN, browser_id: 'br_7', server_name: 'T01' }) }; } });
  f.bridge.start();
  assert.equal(f.bridge.state().status, 'not-paired');
  assert.equal(FakeSocket.all.length, 0);
  const file = path.join(f.dataHome, pairing.PAIRING_FILE);
  fs.writeFileSync(file, JSON.stringify({ code: 'ABCD2345', expires_at: new Date(f.clock.now() + 300_000).toISOString(), kind: 'app' }));
  f.clock.advance(2000);
  await waitFor(() => FakeSocket.all.length === 1);
  assert.equal(calls[0].body.code, 'ABCD2345');
  assert.equal(calls[0].body.kind, 'app');
  assert.ok(!fs.existsSync(file), 'the pairing file is removed after the trade');
  assert.equal(modeOf(f.tokenStore.file), 0o600);
  assert.equal(f.tokenStore.load().token, TOKEN);
  assert.equal(f.bridge.state().paired, true);
  f.socket().open();
  assert.equal(f.socket().sent[0].token, TOKEN);
  f.bridge.stop();
});

test('a refused code removes the pairing file, an unreachable engine keeps it, a typed code works and Forget unpairs', async () => {
  let mode = 'refuse';
  const f = bridgeFixture({ stored: false, fetchImpl: async () => {
    if (mode === 'down') throw new Error('ECONNREFUSED');
    if (mode === 'refuse') return { ok: false, status: 400, json: async () => ({ error: 'PAIR_CODE_INVALID', message: 'No' }) };
    return { ok: true, status: 200, json: async () => ({ token: TOKEN, browser_id: 'br_7', server_name: 'T01' }) };
  } });
  f.bridge.start();
  const file = path.join(f.dataHome, pairing.PAIRING_FILE);
  const put = () => fs.writeFileSync(file, JSON.stringify({ code: 'ABCD2345', expires_at: new Date(f.clock.now() + 300_000).toISOString() }));
  mode = 'refuse';
  put();
  assert.equal(await f.bridge.tryPairingFile(), false);
  assert.ok(!fs.existsSync(file));
  mode = 'down';
  put();
  assert.equal(await f.bridge.tryPairingFile(), false);
  assert.ok(fs.existsSync(file), 'a network failure keeps the file for the next look');
  fs.unlinkSync(file);
  mode = 'refuse';
  await assert.rejects(f.bridge.pair('ABCD2345'), { code: 'PAIR_CODE_INVALID' });
  await assert.rejects(f.bridge.pair('nope'), { code: 'PAIR_CODE_INVALID' });
  assert.equal(f.bridge.state().paired, false);
  mode = 'ok';
  assert.deepEqual(await f.bridge.pair('abcd-2345'), { serverName: 'T01' });
  assert.equal(f.bridge.state().paired, true);
  f.bridge.unpair();
  assert.equal(f.bridge.state().status, 'not-paired');
  assert.equal(f.tokenStore.load(), null);
  f.bridge.stop();
});

// ---- bridge-commands.js with a fake tab model ----

function fakeHost() {
  let nextId = 10;
  const store = new Map([[1, { id: 1, windowId: 1, url: 'https://person.example/mail', title: 'Mail', active: true }]]);
  const log = [];
  const host = {
    log, store,
    tabs: () => [...store.values()],
    tab: id => store.get(id) || null,
    async open(url, { active }) { const tab = { id: nextId++, windowId: 1, url, title: 'Opened', active }; store.set(tab.id, tab); log.push(['open', url, active]); return tab; },
    close(id) { log.push(['close', id]); return store.delete(id); },
    activate(id) { log.push(['activate', id]); },
    async navigate(id, options) { log.push(['navigate', id, options]); const tab = store.get(id); if (options.url) tab.url = options.url; return tab; },
    async page(id, name, args) { log.push(['page', id, name, args]); return host.pageAnswers[name] ? host.pageAnswers[name](args) : {}; },
    pageAnswers: {},
    async evaluate(id, expression) { log.push(['evaluate', id, expression]); return { value: { token: 'abc', n: 1 }, type: 'object' }; },
    async screenshot(id) { log.push(['screenshot', id]); return { data_base64: 'AAAA', width: 2, height: 2, format: 'png' }; },
    async mouse(id, event) { log.push(['mouse', id, event]); },
    async keys(id, event) { log.push(['keys', id, event]); },
    reveal(origin) { log.push(['reveal', origin]); return { focused: false }; },
    // Item 2.3.
    dialog: null,
    console: [],
    network: { traffic: new Map(), startedAt: 0 },
    watched: [],
    async watch(id) { host.watched.push(id); },
    detach(id) { log.push(['detach', id]); return true; },
    async show(id) { log.push(['show', id]); },
    async send(id, method, params) { log.push(['send', id, method, params]); return host.sendAnswers[method] ? host.sendAnswers[method](params) : {}; },
    sendAnswers: {},
    zoomOf: () => 1,
    consoleOf: async () => host.console,
    trafficOf: async () => host.network,
    dialogOf: () => host.dialog,
    answerDialog(id, accept, text) { log.push(['dialog', id, accept, text]); const open = host.dialog; host.dialog = null; return open; },
  };
  return host;
}

async function commandsFixture({ approve } = {}) {
  const host = fakeHost();
  const activity = [];
  const shared = await loadShared();
  const commands = createCommands({ host, shared, approve, onActivity: (id, status) => activity.push([id, status]) });
  const A = { key: 'eng|1|term-a' };
  const B = { key: 'eng|2|term-b' };
  commands.setWelcome({ features: ['session.bind'], ownOrigins: ['http://127.0.0.1:3000'] });
  const run = (method, params, session = A) => commands.dispatch({ method, params, session });
  return { host, commands, run, A, B, activity };
}

test('the command lists: every v1 method of the server is either answered or answers NOT_SUPPORTED_BY_APP', () => {
  assert.deepEqual([...APP_METHODS].sort(), [...METHODS].sort());
  for (const method of SUPPORTED) assert.ok(!UNSUPPORTED.includes(method), method);
});

test('tabs: a session lists its own tabs and sees the person\'s as unmanaged; open, activate, navigate, close', async () => {
  const f = await commandsFixture();
  const listed = await f.run('tabs.list', {});
  assert.deepEqual(listed.tabs, []);
  assert.deepEqual(listed.unmanaged, [{ tab_id: 1, url: 'https://person.example/mail', title: 'Mail', window_id: 1 }]);
  const opened = await f.run('tabs.open', { url: 'https://example.com/a' });
  assert.equal(opened.tab.tab_id, 10);
  assert.equal(opened.tab.url, 'https://example.com/a');
  assert.deepEqual(f.host.log.at(-1), ['open', 'https://example.com/a', false]);
  assert.deepEqual((await f.run('tabs.list', {})).tabs.map(tab => tab.tab_id), [10]);
  assert.deepEqual((await f.run('tabs.list', {}, f.B)).tabs, [], 'another session sees none of them');
  assert.equal((await f.run('tabs.activate', {})).tab.tab_id, 10, 'with no tab_id, the session\'s last tab');
  const moved = await f.run('tabs.navigate', { url: 'https://example.com/b' });
  assert.equal(moved.tab.url, 'https://example.com/b');
  assert.deepEqual(f.host.log.at(-1), ['navigate', 10, { url: 'https://example.com/b', action: 'go', wait: 'load' }]);
  await f.run('tabs.navigate', { action: 'reload', tab_id: 10 });
  assert.deepEqual(await f.run('tabs.close', { tab_id: 10 }), { closed: true });
  await assert.rejects(f.run('tabs.close', { tab_id: 10 }), { code: 'TAB_NOT_FOUND' });
  assert.deepEqual(f.activity.filter(([id]) => id === 10).at(-1), [10, 'idle']);
});

test('the rules: other sessions and the person\'s tabs are off limits, only http(s) is driven, a command needs a session', async () => {
  const f = await commandsFixture();
  await f.run('tabs.open', { url: 'https://example.com/a' });
  await assert.rejects(f.run('page.snapshot', { tab_id: 10 }, f.B), { code: 'TAB_HANDED_TO_OTHER' });
  await assert.rejects(f.run('page.snapshot', { tab_id: 1 }), { code: 'TAB_NOT_ALLOWED' });
  await assert.rejects(f.run('tabs.close', { tab_id: 1 }), { code: 'TAB_NOT_ALLOWED' });
  await assert.rejects(f.run('page.snapshot', { tab_id: 99 }), { code: 'TAB_NOT_FOUND' });
  await assert.rejects(f.run('page.snapshot', {}, f.B), { code: 'TAB_NOT_FOUND' });
  await assert.rejects(f.run('page.snapshot', { tab_id: 'x' }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('tabs.open', { url: 'file:///etc/hosts' }), { code: 'TAB_NOT_SCRIPTABLE' });
  await assert.rejects(f.run('tabs.open', { url: 'tagent-browser://history' }), { code: 'TAB_NOT_SCRIPTABLE' });
  await assert.rejects(f.run('tabs.navigate', { url: 'javascript:alert(1)' }), { code: 'TAB_NOT_SCRIPTABLE' });
  f.host.store.get(10).url = 'tagent-browser://downloads';
  await assert.rejects(f.run('page.snapshot', { tab_id: 10 }), { code: 'TAB_NOT_SCRIPTABLE' });
  await assert.rejects(f.run('tabs.open', { url: 'https://x.test', active: 'yes' }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.commands.dispatch({ method: 'page.snapshot', params: {}, session: null }), { code: 'TAB_NOT_ALLOWED' });
  assert.deepEqual((await f.commands.dispatch({ method: 'tabs.list', params: {}, session: null })).tabs, [], 'a listing needs no session');
  await f.run('tabs.open', { url: 'https://example.com/second' });
  await f.run('tabs.open', { url: 'https://example.com/third' });
  await f.run('tabs.close', {});
  await assert.rejects(f.run('page.snapshot', {}), { code: 'TAB_AMBIGUOUS' }, 'several tabs, none used last, and no name');
});

test('what the app cannot do yet answers NOT_SUPPORTED_BY_APP, and an unknown method UNKNOWN_METHOD', async () => {
  const f = await commandsFixture();
  for (const method of UNSUPPORTED) await assert.rejects(f.run(method, {}), error => error.code === 'NOT_SUPPORTED_BY_APP' && error.message.includes(method), method);
  await f.run('tabs.open', { url: 'https://example.com/a' });
  await assert.rejects(f.run('tabs.open', { url: 'https://example.com/a', record: { frames: true } }), { code: 'NOT_SUPPORTED_BY_APP' });
  await assert.rejects(f.run('nope.nope', {}), { code: 'UNKNOWN_METHOD' });
  await assert.rejects(f.commands.dispatch({ method: 'tabs.list', params: [] }), { code: 'BAD_PARAMS' });
});

test('reading and acting on an opened tab: snapshot, query, screenshot, click, type, press, scroll, select', async () => {
  const f = await commandsFixture();
  await f.run('tabs.open', { url: 'https://example.com/a' });
  f.host.pageAnswers.snapshot = args => ({ url: 'https://example.com/a', title: 'A', elements: [], echo: args });
  f.host.pageAnswers.query = () => ({ elements: [] });
  f.host.pageAnswers.locate = target => (target && target.ref === 'e9' ? { error: { code: 'REF_NOT_FOUND', message: 'gone' } } : { x: 40, y: 50, tag: 'a', name: 'Docs' });
  f.host.pageAnswers.inspect = () => ({ found: true, tag: 'a', role: 'link', name: 'Docs', link_plain: true, href: 'https://example.com/docs' });
  f.host.pageAnswers.focus = () => ({ focused: {} });
  f.host.pageAnswers.select = () => ({ selected: 1 });
  assert.deepEqual((await f.run('page.snapshot', { mode: 'text', selector: 'main', max_bytes: 500 })).echo, { mode: 'text', selector: 'main', filter: null, maxBytes: 500 });
  await assert.rejects(f.run('page.snapshot', { mode: 'xml' }), { code: 'BAD_PARAMS' });
  assert.deepEqual(await f.run('page.query', { selector: 'a', all: true }), { elements: [] });
  await assert.rejects(f.run('page.query', {}), { code: 'BAD_PARAMS' });
  const shot = await f.run('page.screenshot', {});
  assert.equal(shot.format, 'png');
  assert.deepEqual(await f.run('input.click', { target: { ref: 'e1' }, count: 2, modifiers: ['Shift'] }), { clicked: { ref: 'e1', tag: 'a', name: 'Docs' } });
  assert.deepEqual(f.host.log.filter(entry => entry[0] === 'mouse').at(-1)[2], { type: 'click', x: 40, y: 50, button: 'left', count: 2, modifiers: ['Shift'] });
  await assert.rejects(f.run('input.click', { target: { ref: 'e9' } }), { code: 'REF_NOT_FOUND' });
  await assert.rejects(f.run('input.click', { target: { ref: 'e1' }, button: 'back' }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('input.click', { target: { ref: 'e1' }, modifiers: ['Hyper'] }), { code: 'BAD_PARAMS' });
  await f.run('input.type', { target: { selector: 'input' }, text: 'hello', submit: false, clear: true });
  assert.deepEqual(f.host.log.filter(entry => entry[0] === 'keys').at(-1)[2], { text: 'hello' });
  await assert.rejects(f.run('input.type', { text: 5 }), { code: 'BAD_PARAMS' });
  await f.run('input.press', { key: 'Tab' });
  assert.deepEqual(f.host.log.filter(entry => entry[0] === 'keys').at(-1)[2], { key: 'Tab', modifiers: [] });
  await f.run('input.scroll', { dy: 300 });
  assert.deepEqual(f.host.log.filter(entry => entry[0] === 'mouse').at(-1)[2], { type: 'wheel', x: 200, y: 200, dx: 0, dy: 300 });
  await f.run('input.hover', { target: { x: 5, y: 6 } });
  assert.deepEqual(await f.run('input.select', { target: { selector: 'select' }, values: ['a'] }), { selected: 1 });
  await assert.rejects(f.run('input.select', { target: { selector: 'select' } }), { code: 'BAD_PARAMS' });
});

test('risky actions are refused with ACTION_DENIED until the app can ask (item 2.5); an approval hook can allow them', async () => {
  const f = await commandsFixture();
  await f.run('tabs.open', { url: 'https://example.com/a' });
  f.host.pageAnswers.locate = () => ({ x: 1, y: 2, tag: 'button', name: 'Pay now' });
  f.host.pageAnswers.inspect = () => ({ found: true, tag: 'button', role: 'button', name: 'Pay now', button_like: true });
  await assert.rejects(f.run('input.click', { target: { ref: 'e1' } }), error => error.code === 'ACTION_DENIED' && /pay/.test(error.message));
  assert.equal(f.host.log.filter(entry => entry[0] === 'mouse').length, 0, 'nothing was clicked');
  f.host.pageAnswers.inspect = () => ({ found: true, tag: 'input', role: 'textbox', name: 'Password', secret: true });
  await assert.rejects(f.run('input.type', { target: { selector: '#p' }, text: 'x' }), { code: 'ACTION_DENIED' });
  await assert.rejects(f.run('page.eval', { expression: '1+1' }), { code: 'ACTION_DENIED' }, 'a script asks every time');
  assert.equal(f.host.log.filter(entry => entry[0] === 'evaluate').length, 0);
  const asked = [];
  const allowing = await commandsFixture({ approve: async question => { asked.push(question.risk.kind); return { allowed: true }; } });
  await allowing.run('tabs.open', { url: 'https://example.com/a' });
  const evaluated = await allowing.run('page.eval', { expression: '({token:"abc"})' });
  assert.deepEqual(asked, ['script']);
  assert.equal(evaluated.type, 'object');
  assert.equal(JSON.stringify(evaluated).includes('"abc"'), false, 'values that look like secrets are redacted before they leave');
});

test('page scripts: one call is a plain expression of a known function', () => {
  assert.match(pageCall('snapshot', { mode: 'text' }), /\.snapshot\(\{"mode":"text"\}\)$/);
  assert.match(pageCall('locate', undefined), /\.locate\(\{\}\)$/);
  assert.throws(() => pageCall('x.y', {}), /Unknown page function/);
  assert.throws(() => pageCall('a(); evil', {}), /Unknown page function/);
  // The injected arguments are data: a selector with quotes stays one JSON string.
  assert.ok(pageCall('query', { selector: '"); alert(1); ("' }).includes(JSON.stringify('"); alert(1); ("')));
  new Function(`return ${pageCall('snapshot', {})}`); // parses
});

// ---- Item 2.4: net, recordings and downloads ----

// A webContents with a fake debugger: sendCommand is logged and answered, and emit() plays CDP events.
function fakeContents() {
  const contents = new EventEmitter();
  const dbg = new EventEmitter();
  const sent = [];
  let attached = false;
  dbg.isAttached = () => attached;
  dbg.attach = () => { attached = true; };
  const answers = {
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
    'Page.addScriptToEvaluateOnNewDocument': () => ({ identifier: '1' }),
    'Network.getResponseBody': () => ({ body: '{"access_token":"abc123","name":"Ada"}', base64Encoded: false }),
    'Runtime.evaluate': params => ({ result: { value: /\.info\(/.test(params.expression) ? { tag: 'button', selector: '#go', name: 'Go' } : true } }),
  };
  dbg.sendCommand = async (method, params) => { sent.push([method, params]); return answers[method] ? answers[method](params) : {}; };
  Object.assign(contents, { debugger: dbg, sent, getURL: () => 'https://example.com/a', isDestroyed: () => false });
  contents.cdp = async (method, params) => { dbg.emit('message', {}, method, params, ''); await new Promise(resolve => setImmediate(resolve)); };
  return contents;
}

async function captureFixture() {
  const host = fakeHost();
  const contents = new Map();
  host.contents = id => { if (!contents.has(id)) contents.set(id, fakeContents()); return contents.get(id); };
  const events = [];
  const commands = createCommands({ host, shared: await loadShared(), emit: (event, data) => events.push([event, data]) });
  const A = { key: 'eng|1|term-a' };
  commands.setWelcome({ features: ['session.bind'], ownOrigins: [] });
  const run = (method, params, session = A) => commands.dispatch({ method, params, session });
  return { host, commands, run, events, contents, A };
}

async function playRequest(contents, id = 'r1') {
  await contents.cdp('Network.requestWillBeSent', { requestId: id, type: 'Fetch', request: { url: 'https://example.com/api?token=s3cretvalue', method: 'POST', headers: { Authorization: 'Bearer abcdefghij', 'X-Ok': '1' }, postData: '{"password":"hunter2"}' } });
  await contents.cdp('Network.responseReceived', { requestId: id, response: { status: 200, mimeType: 'application/json', headers: { 'Set-Cookie': 'sid=zzz' } } });
  await contents.cdp('Network.loadingFinished', { requestId: id, encodedDataLength: 40 });
}

test('net: capture, list and get with redaction, raw on request, limits and the errors', async () => {
  const f = await captureFixture();
  await f.run('tabs.open', { url: 'https://example.com/a' });
  await assert.rejects(f.run('net.list', {}), { code: 'NOT_CAPTURING' });
  await assert.rejects(f.run('net.stop', {}), { code: 'NOT_CAPTURING' });
  await assert.rejects(f.run('net.start', { max_body_bytes: -1 }), { code: 'BAD_PARAMS' });
  assert.deepEqual(await f.run('net.start', {}), { capturing: true });
  const contents = f.contents.get(10);
  await playRequest(contents);
  const listed = await f.run('net.list', {});
  assert.equal(listed.requests.length, 1);
  assert.equal(listed.requests[0].status, 200);
  assert.equal(listed.requests[0].mime, 'application/json');
  assert.equal(JSON.stringify(listed).includes('s3cretvalue'), false);
  const got = await f.run('net.get', { req_id: 'r1' });
  for (const secret of ['abcdefghij', 'hunter2', 'abc123', 'sid=zzz']) assert.equal(JSON.stringify(got).includes(secret), false, secret);
  assert.equal(got.request.headers['X-Ok'], '1');
  const raw = await f.run('net.get', { req_id: 'r1', raw: true });
  assert.ok(JSON.stringify(raw).includes('abc123') && raw.request.headers.Authorization === 'Bearer abcdefghij');
  assert.equal((await f.run('net.get', { req_id: 'r1', body: false })).response.body, undefined);
  await assert.rejects(f.run('net.get', { req_id: 'nope' }), { code: 'REQUEST_NOT_FOUND' });
  assert.equal((await f.run('net.list', { types: ['Document'] })).requests.length, 0);
  assert.deepEqual(await f.run('net.stop', {}), { count: 1 });
  await assert.rejects(f.run('net.list', {}), { code: 'NOT_CAPTURING' });
  assert.equal(contents.debugger.listenerCount('message'), 0);
  assert.equal(contents.debugger.isAttached(), true, 'the debugger stays for whoever else uses it');
  await assert.rejects(f.run('net.start', {}, { key: 'eng|2|term-b' }), { code: 'TAB_NOT_FOUND' });
});

test('record: items of the extension shape, agent actions, marks, navigation, filters and the stop event', async () => {
  const f = await captureFixture();
  await f.run('tabs.open', { url: 'https://example.com/a' });
  await assert.rejects(f.run('record.mark', { text: 'x' }), { code: 'NOT_CAPTURING' });
  await assert.rejects(f.run('record.start', { frames: true }), { code: 'NOT_SUPPORTED_BY_APP' });
  await assert.rejects(f.run('record.start', { types: ['a b'] }), { code: 'BAD_PARAMS' });
  const started = await f.run('record.start', { types: ['Fetch'], drop_other_types: true });
  assert.match(started.recording_id, /^rec_[A-Za-z0-9]+_[A-Za-z0-9]+$/);
  assert.equal(started.tab_id, 10);
  assert.deepEqual(started.options.types, ['fetch']);
  await assert.rejects(f.run('record.start', {}), { code: 'BAD_PARAMS' });
  const contents = f.contents.get(10);
  const script = contents.sent.find(([method]) => method === 'Page.addScriptToEvaluateOnNewDocument')[1];
  assert.equal(script.worldName, 'ta_record');
  new Function(script.source); // parses
  assert.match(script.source, /window !== window\.top/);
  await contents.cdp('Runtime.executionContextCreated', { context: { id: 7, name: 'ta_record', auxData: { frameId: 'main' } } });
  const bound = item => contents.cdp('Runtime.bindingCalled', { name: '__taRecord', payload: JSON.stringify({ type: 'record.item', recording_id: started.recording_id, item }), executionContextId: 7 });
  await bound({ seq: 1, at: 5, kind: 'click', url: 'https://example.com/a', source: 'user', target: { tag: 'a', selector: '#x' } });
  await bound({ seq: 2, at: 6, kind: 'nav', url: 'https://example.com/a' });
  await playRequest(contents);
  await contents.cdp('Network.requestWillBeSent', { requestId: 'img', type: 'Image', request: { url: 'https://example.com/i.png', method: 'GET', headers: {} } });
  f.host.pageAnswers.locate = () => ({ x: 4, y: 5, tag: 'button', name: 'Go' });
  f.host.pageAnswers.inspect = () => ({ found: true, tag: 'a', role: 'link', name: 'Go', link_plain: true, href: 'https://example.com/go' });
  await f.run('input.click', { target: { ref: 'e1' } });
  contents.emit('did-navigate', {}, 'https://example.com/next');
  const marked = await f.run('record.mark', { text: '  Checked   the list ' });
  assert.equal(marked.text, 'Checked the list');
  const stopped = await f.run('record.stop', { recording_id: started.recording_id });
  assert.equal(stopped.recording_id, started.recording_id);
  assert.equal(stopped.items, marked.seq);
  const items = f.events.filter(([event]) => event === 'record.items').flatMap(([, data]) => data.items);
  assert.deepEqual(items.map(item => `${item.kind}:${item.source || ''}`), ['click:user', 'request:', 'response:', 'click:agent', 'nav:', 'mark:agent']);
  assert.deepEqual(items.map(item => item.seq), [1, 2, 3, 4, 5, 6]);
  assert.ok(items.every(item => item.tab === 10 && item.tab_id === 10 && Number.isFinite(item.at) && item.url));
  assert.equal(items[3].target.selector, '#go');
  assert.deepEqual([items[4].from, items[4].to], ['https://example.com/a', 'https://example.com/next']);
  assert.equal(JSON.stringify(items).includes('hunter2'), false);
  assert.deepEqual(f.events.at(-1), ['record.stopped', { recording_id: started.recording_id, reason: 'stopped' }]);
  await assert.rejects(f.run('record.stop', {}), { code: 'NOT_CAPTURING' });
  assert.equal(contents.debugger.listenerCount('message'), 0);
});

test('debug.detach ends the recording and the net capture of the tab before it detaches', async () => {
  const f = await captureFixture();
  await f.run('tabs.open', { url: 'https://example.com/a' });
  await f.run('net.start', {});
  const { recording_id: id } = await f.run('record.start', {});
  assert.deepEqual(await f.run('debug.detach', {}), { detached: true });
  assert.ok(f.events.some(([event, data]) => event === 'record.stopped' && data.recording_id === id && data.reason === 'detached'));
  await assert.rejects(f.run('net.list', {}), { code: 'NOT_CAPTURING' });
  await assert.rejects(f.run('record.stop', {}), { code: 'NOT_CAPTURING' });
  assert.equal(f.contents.get(10).debugger.listenerCount('message'), 0);
});

test('downloads: tracked after an acting command, attributed, waited for once, and private to the session', async () => {
  let time = 1000;
  const item = (url, name) => {
    const it = new EventEmitter();
    let state = { received: 0, path: `/tmp/dl/${name}` };
    Object.assign(it, { getURL: () => url, getFilename: () => name, getSavePath: () => state.path, getMimeType: () => 'text/plain', getReceivedBytes: () => state.received, getTotalBytes: () => 4, set: received => { state.received = received; } });
    return it;
  };
  const contentsOf = url => ({ url, getURL: () => url, isDestroyed: () => false });
  const shared = await loadShared();
  const person = contentsOf('https://person.example/');
  const agent = contentsOf('https://example.com/a');
  const bridge = createDownloadsBridge({ now: () => time, siteOf: shared.siteOf, tabOfContents: contents => (contents === person ? { id: 1, owned: false } : contents === agent ? { id: 10, owned: true } : null) });
  const A = { key: 'eng|1|a' };
  const B = { key: 'eng|2|b' };
  const handlers = bridge.handlers();
  assert.equal(bridge.started(item('https://example.com/f', 'f.txt'), agent), null, 'no command explains it');
  bridge.noteCommand(10, 'page.snapshot', A, agent.url);
  assert.equal(bridge.started(item('https://example.com/f', 'f.txt'), agent), null, 'a read does not count');
  bridge.noteCommand(10, 'input.click', A, agent.url);
  assert.equal(bridge.started(item('https://person.example/f', 'mine.txt'), person), null, "the person's own download");
  const first = item('https://example.com/f?x=1', 'f.txt');
  const entry = bridge.started(first, agent);
  assert.deepEqual(Object.keys(entry).sort(), ['bytes_received', 'bytes_total', 'danger', 'download_id', 'ended_at', 'error', 'filename', 'mime', 'path', 'session_key', 'started_at', 'state', 'tab_id', 'url']);
  assert.deepEqual([entry.download_id, entry.tab_id, entry.session_key, entry.state, entry.path, entry.bytes_total], ['d_1', 10, A.key, 'in_progress', '/tmp/dl/f.txt', 4]);
  assert.deepEqual((await handlers['downloads.list']({}, B)).downloads, []);
  await assert.rejects(handlers['downloads.wait']({ download_id: 'd_1', timeout_ms: 0 }, B), { code: 'DOWNLOAD_NOT_FOUND' });
  await assert.rejects(handlers['downloads.list']({ download_id: 'x' }, A), { code: 'BAD_PARAMS' });
  assert.equal((await handlers['downloads.wait']({ timeout_ms: 0 }, A)).done, false);
  const waiting = handlers['downloads.wait']({ tab_id: 10, timeout_ms: 5000 }, A);
  first.set(4);
  first.emit('done', {}, 'completed');
  const done = await waiting;
  assert.deepEqual([done.done, done.download.state, done.download.bytes_received, done.download.error], [true, 'complete', 4, null]);
  time += 1;
  await assert.rejects(handlers['downloads.wait']({ timeout_ms: 0 }, A), { code: 'TIMEOUT' }, 'a finished one is returned once');
  const second = item('https://cdn.example.com/z.bin', 'z.bin');
  assert.equal(bridge.started(second, null).tab_id, 10, 'with no tab of its own, by site');
  second.emit('done', {}, 'interrupted');
  assert.equal((await handlers['downloads.wait']({ timeout_ms: 0 }, A)).download.error, 'NETWORK_FAILED');
  time += 11_000;
  assert.equal(bridge.started(item('https://example.com/late', 'late'), agent), null, 'the command is too old');
});

test('open --record: the recording starts on a blank tab, then the page loads; window is front or back', async () => {
  const f = await captureFixture();
  await assert.rejects(f.run('tabs.open', { url: 'https://example.com/a', window: 'side' }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('tabs.open', { url: 'https://example.com/a', record: {}, window: 'side' }), { code: 'BAD_PARAMS' });
  const opened = await f.run('tabs.open', { url: 'https://example.com/a', record: {}, window: 'back' });
  assert.equal(opened.tab.recording_id, opened.recording_id);
  assert.deepEqual(opened.window, { window_id: 1, focused: false, own: true });
  assert.equal(opened.recorder.ready, false);
  assert.deepEqual(f.host.log.filter(entry => entry[0] === 'open').at(-1), ['open', 'about:blank', false]);
  assert.equal(f.host.log.filter(entry => entry[0] === 'navigate').at(-1)[2].url, 'https://example.com/a');
  await f.run('record.stop', {});
  const items = f.events.filter(([event]) => event === 'record.items').flatMap(([, data]) => data.items);
  assert.deepEqual([items[0].kind, items[0].action, items[0].to], ['nav', 'open', 'https://example.com/a']);
});

// ---- Against a real T-Agent bridge server ----

async function realServer() {
  const dir = tmp('ta-bridge-real-');
  const db = memoryDb();
  const holder = {};
  const app = express();
  app.use('/api/browser-ext/pair', createBrowserPairRouter({ bridge: () => holder.bridge, isLocal: () => true }));
  app.use(express.json());
  app.use('/api/browser-ext', createBrowserPageRouter({ bridge: () => holder.bridge, localUrl: () => 'http://127.0.0.1:3000', isLocal: () => true }));
  const env = await bridgeServer({ app, db, bridgeOptions: { pairingDir: dir, engine: () => ({ instance_id: 'eng-test', name: 'T-Test' }), describeSession: () => ({ name: 'Claude', task_title: 'Job', agent: 'claude' }), ownOrigins: () => ['http://127.0.0.1:3000'] } });
  holder.bridge = env.bridge;
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ url: env.base }));
  return { ...env, dir };
}

test('against the real bridge: the pairing file pairs as kind app, the socket connects with the app Origin, commands run, a revoked token ends it', async () => {
  const server = await realServer();
  const profile = tmp('ta-bridge-profile-');
  const host = fakeHost();
  const shared = await loadShared();
  const commands = createCommands({ host, shared });
  const tokenStore = pairing.createTokenStore({ fs, dir: profile });
  const bridge = createBridge({
    WebSocketImpl: WebSocket, fs, dataHome: () => server.dir, tokenStore, dispatch: command => commands.dispatch(command), methods: APP_METHODS, features: WIRE_FEATURES,
    version: '0.0.1', userAgent: 'T-Agent Browser/0.0.1', onWelcome: welcome => commands.setWelcome(welcome),
  });
  try {
    // The engine writes the file (what Settings does when it shows "not paired yet"); the app finds it by itself.
    const written = server.bridge.createAppPairingFile();
    assert.equal(written.written, true);
    assert.equal(modeOf(path.join(server.dir, APP_PAIRING_FILE)), 0o600);
    bridge.start();
    await waitFor(() => bridge.state().status === 'online', { timeoutMs: 8000 });
    assert.ok(!fs.existsSync(path.join(server.dir, APP_PAIRING_FILE)), 'the file is gone after the trade');
    assert.equal(modeOf(tokenStore.file), 0o600);
    const listed = server.bridge.list();
    const entries = Array.isArray(listed) ? listed : listed.browsers;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'app');
    assert.equal(entries[0].name, 'T-Agent Browser');
    assert.equal(JSON.stringify(server.bridge.status()).includes(tokenStore.load().token), false);
    assert.deepEqual(bridge.welcome().features.includes('session.bind'), true);

    const context = { task_id: 12, terminal_id: 'term-a' };
    const opened = await server.bridge.command('tabs.open', { url: 'https://example.com/real' }, { context });
    assert.equal(opened.tab.url, 'https://example.com/real');
    const mine = await server.bridge.command('tabs.list', {}, { context });
    assert.equal(mine.tabs.length, 1);
    const other = await server.bridge.command('tabs.list', {}, { context: { task_id: 13, terminal_id: 'term-b' } });
    assert.equal(other.tabs.length, 0);
    assert.deepEqual((await server.bridge.command('tabs.list', {})).tabs, [], 'a command with no session lists none of the session tabs');
    await assert.rejects(server.bridge.command('record.start', { frames: true }, { context }), error => error.code === 'NOT_SUPPORTED_BY_APP');
    await assert.rejects(server.bridge.command('page.snapshot', { tab_id: 1 }, { context }), error => error.code === 'TAB_NOT_ALLOWED');
    assert.deepEqual(await server.bridge.command('tabs.close', { tab_id: opened.tab.tab_id }, { context }), { closed: true });

    // A typed code works too, once, with its own row.
    bridge.unpair();
    assert.equal(bridge.state().status, 'not-paired');
    const typed = server.bridge.createPairCode();
    await assert.rejects(bridge.pair('AAAA2222'), { code: 'PAIR_CODE_INVALID' });
    await bridge.pair(typed.code);
    await waitFor(() => bridge.state().status === 'online', { timeoutMs: 8000 });
    await assert.rejects(bridge.pair(typed.code), { code: 'PAIR_CODE_INVALID' }, 'a code is single use');

    // The person removes the browser in Settings: the engine closes the socket with 4401 and the app is not paired any more.
    server.bridge.remove(bridge.state().browserId);
    await waitFor(() => bridge.state().status === 'not-paired', { timeoutMs: 8000 });
    assert.equal(tokenStore.load(), null);
  } finally {
    bridge.stop();
    await server.close();
  }
});

test('against the real bridge: a token of the app is refused on an extension Origin, and the app never sends another Origin', async () => {
  const server = await realServer();
  try {
    const { code } = server.bridge.createPairCode();
    const paired = await pairing.pairWithCode({ serverUrl: server.base, code });
    const ws = new WebSocket(server.wsUrl, { headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' } });
    const closed = await new Promise(resolve => { ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', token: paired.token, protocol: 1, methods: [] }))); ws.on('close', code2 => resolve(code2)); });
    assert.equal(closed, 4401);
  } finally { await server.close(); }
});

// ---- item 2.3: the CDP methods ----

async function openedFixture(options) {
  const f = await commandsFixture(options);
  await f.run('tabs.open', { url: 'https://example.com/a' });
  f.sent = method => f.host.log.filter(entry => entry[0] === 'send' && entry[2] === method).map(entry => entry[3]);
  f.paged = name => f.host.log.filter(entry => entry[0] === 'page' && entry[2] === name).map(entry => entry[3]);
  return f;
}

test('page.wait: matched by the page check, by an idle network with the ignored requests counted, or a TIMEOUT', async () => {
  const f = await openedFixture();
  f.host.pageAnswers.waitcheck = args => ({ matched: args.text === 'Done' ? 'text' : null });
  assert.deepEqual(await f.run('page.wait', { text: 'Done' }), { matched: 'text' });
  assert.deepEqual(f.host.watched, [10], 'the console is collected from tabs.open on');
  await assert.rejects(f.run('page.wait', { text: 'Never', timeout_ms: 1 }), { code: 'TIMEOUT' });
  await assert.rejects(f.run('page.wait', {}), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('page.wait', { text: 'x', timeout_ms: -1 }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('page.wait', { text: 'x', idle_ignore: '(' }), { code: 'BAD_PARAMS' });
  const now = Date.now();
  f.host.network = { startedAt: now - 5000, traffic: new Map([['a', { url: 'https://example.com/poll', type: 'XHR', start: now - 1000 }], ['b', { url: 'https://example.com/s', type: 'WebSocket', start: now - 1000 }]]) };
  assert.deepEqual(await f.run('page.wait', { network_idle_ms: 10, idle_ignore: 'poll' }), { matched: 'network_idle', left_out: { long: 0, ignored: 2 } });
  await assert.rejects(f.run('page.wait', { network_idle_ms: 10, timeout_ms: 1 }), error => error.code === 'TIMEOUT' && error.message.includes('https://example.com/poll'));
});

test('page.console filters by level, pattern, since and limit, after redaction', async () => {
  const f = await openedFixture();
  f.host.console = [{ at: 1, level: 'log', text: 'first' }, { at: 2, level: 'warning', text: 'careful Authorization: Bearer abcdefghijklmnop123456' }, { at: 3, level: 'error', text: 'broken' }];
  assert.equal((await f.run('page.console', {})).entries.length, 3);
  const warned = (await f.run('page.console', { levels: ['warn'] })).entries;
  assert.equal(warned.length, 1);
  assert.ok(!warned[0].text.includes('abcdefghijklmnop123456'), warned[0].text);
  assert.deepEqual((await f.run('page.console', { pattern: 'abcdefghijklmnop' })).entries, [], 'a pattern cannot probe what is redacted');
  assert.deepEqual((await f.run('page.console', { since: 3 })).entries.map(entry => entry.text), ['broken']);
  assert.deepEqual((await f.run('page.console', { limit: 1 })).entries.map(entry => entry.text), ['broken']);
  await assert.rejects(f.run('page.console', { levels: ['loud'] }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('page.console', { pattern: '(' }), { code: 'BAD_PARAMS' });
});

test('page.fetch: a GET runs in the page, another method asks first, a failure is EVAL_FAILED', async () => {
  const f = await openedFixture();
  f.host.sendAnswers['Runtime.evaluate'] = () => ({ result: { value: { ok: true, value: { status: 200, headers: {}, body: 'hi', truncated: false } } } });
  assert.equal((await f.run('page.fetch', { url: '/api' })).body, 'hi');
  await assert.rejects(f.run('page.fetch', { url: '/api', method: 'DELETE' }), { code: 'ACTION_DENIED' });
  assert.equal(f.sent('Runtime.evaluate').length, 1, 'the refused request was not sent');
  await assert.rejects(f.run('page.fetch', {}), { code: 'BAD_PARAMS' });
  f.host.sendAnswers['Runtime.evaluate'] = () => ({ result: { value: { ok: false, error: 'offline' } } });
  await assert.rejects(f.run('page.fetch', { url: '/api' }), { code: 'EVAL_FAILED', message: 'offline' });
});

test('page.dialog: status, dismiss, accept of an alert; accepting a confirm asks; NO_DIALOG; an open dialog blocks page commands', async () => {
  const f = await openedFixture();
  assert.deepEqual(await f.run('page.dialog', {}), { open: false });
  await assert.rejects(f.run('page.dialog', { action: 'dismiss' }), { code: 'NO_DIALOG' });
  f.host.dialog = { type: 'confirm', message: 'Sure?', url: 'https://example.com/a' };
  assert.deepEqual(await f.run('page.dialog', {}), { open: true, known: true, type: 'confirm', message: 'Sure?', url: 'https://example.com/a' });
  await assert.rejects(f.run('page.snapshot', {}), { code: 'ELEMENT_NOT_INTERACTABLE' });
  await assert.rejects(f.run('page.dialog', { action: 'accept' }), { code: 'ACTION_DENIED' });
  assert.equal((await f.run('page.dialog', { action: 'dismiss' })).handled, 'dismissed');
  f.host.dialog = { type: 'alert', message: 'Hi', url: 'https://example.com/a' };
  assert.equal((await f.run('page.dialog', { action: 'accept' })).handled, 'accepted');
  await assert.rejects(f.run('page.dialog', { action: 'maybe' }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('page.dialog', { action: 'dismiss', text: 'x' }), { code: 'BAD_PARAMS' });
});

test('input.drag sends real mouse events or HTML5 drag events; fill, check and paste run in the page; upload asks first', async () => {
  const f = await openedFixture({ approve: async ({ method }) => ({ allowed: method === 'input.upload' }) });
  f.host.pageAnswers.dragpoints = () => ({ from: { x: 0, y: 0 }, to: { x: 10, y: 20 }, html5: false, source: { ref: 'e1' }, target: null });
  const drag = await f.run('input.drag', { target: { ref: 'e1' }, to: { x: 10, y: 20 }, steps: 2 });
  assert.deepEqual(drag, { dragged: { from: { ref: 'e1' }, to: { x: 10, y: 20 } }, how: 'mouse' });
  assert.deepEqual(f.sent('Input.dispatchMouseEvent').map(p => [p.type, p.x, p.y, p.buttons]), [['mouseMoved', 0, 0, 0], ['mousePressed', 0, 0, 1], ['mouseMoved', 5, 10, 1], ['mouseMoved', 10, 20, 1], ['mouseReleased', 10, 20, 0]]);
  f.host.pageAnswers.draghtml = () => ({ dropped: true });
  assert.equal((await f.run('input.drag', { target: { ref: 'e1' }, to: { x: 1, y: 1 }, mode: 'html5' })).how, 'html5');
  await assert.rejects(f.run('input.drag', { target: { ref: 'e1' } }), { code: 'BAD_PARAMS' });

  f.host.pageAnswers.fill = args => ({ fields: args.fields.map(field => ({ target: field.label, ok: true })), filled: args.fields.length });
  assert.equal((await f.run('input.fill', { fields: [{ target: { ref: 'e1' }, value: 'a' }, { target: { ref: 'e2' }, value: true, label: 'Agree' }] })).filled, 2);
  assert.deepEqual(f.paged('fill')[0].fields.map(field => field.label), ['field 1', 'Agree']);
  await assert.rejects(f.run('input.fill', { fields: [] }), { code: 'BAD_PARAMS' });
  f.host.pageAnswers.check = () => ({ checked: true });
  await f.run('input.check', { target: { ref: 'e3' } });
  assert.deepEqual(f.paged('check')[0], { target: { ref: 'e3' }, checked: true });
  f.host.pageAnswers.paste = () => ({ handled: true });
  assert.deepEqual(await f.run('input.paste', { text: 'x' }), { handled: true });
  await assert.rejects(f.run('input.paste', {}), { code: 'BAD_PARAMS' });

  f.host.pageAnswers.uploadmark = () => ({ ref: 'e4', tag: 'input' });
  f.host.sendAnswers['Runtime.evaluate'] = () => ({ result: { objectId: 'obj1' } });
  assert.deepEqual(await f.run('input.upload', { target: { ref: 'e4' }, files: ['/tmp/a.txt'] }), { uploaded: { ref: 'e4', tag: 'input' }, files: ['a.txt'] });
  assert.deepEqual(f.sent('DOM.setFileInputFiles'), [{ objectId: 'obj1', files: ['/tmp/a.txt'] }]);
  assert.equal(f.paged('uploadunmark').length, 1);
  await assert.rejects(f.run('input.upload', { target: { ref: 'e4' }, files: ['a.txt'] }), { code: 'BAD_PARAMS' });
  const refused = await openedFixture();
  await assert.rejects(refused.run('input.upload', { target: { ref: 'e4' }, files: ['/tmp/a.txt'] }), { code: 'ACTION_DENIED' });
  assert.equal(refused.paged('uploadmark').length, 0);
});

test('type --keys, click --expect-text, snapshot --diff, open --window and debug.detach', async () => {
  const f = await openedFixture();
  await f.run('input.type', { text: 'ab', keys: true });
  assert.deepEqual(f.sent('Input.dispatchKeyEvent').map(p => p.key), ['a', 'a', 'b', 'b']);
  f.host.pageAnswers.locate = target => ({ x: target.x, y: target.y });
  f.host.pageAnswers.hit = args => (args.expect && args.expect !== 'Docs' ? { error: { code: 'EXPECT_MISMATCH', message: 'other' } } : { ref: 'e1', tag: 'a', name: 'Docs', text: 'Docs' });
  assert.deepEqual(await f.run('input.click', { target: { x: 1, y: 2 }, expect_text: 'Docs' }), { clicked: { ref: 'e1', tag: 'a', name: 'Docs', text: 'Docs' } });
  const clicks = f.host.log.filter(entry => entry[0] === 'mouse').length;
  await assert.rejects(f.run('input.click', { target: { x: 1, y: 2 }, expect_text: 'Buy' }), { code: 'EXPECT_MISMATCH' });
  assert.equal(f.host.log.filter(entry => entry[0] === 'mouse').length, clicks, 'nothing was clicked');
  await assert.rejects(f.run('input.click', { target: { ref: 'e1' }, expect_text: 'Docs' }), { code: 'BAD_PARAMS' });
  await f.run('page.snapshot', { diff: true });
  assert.equal(f.paged('snapshot')[0].diff, true);
  await f.run('tabs.open', { url: 'https://example.com/w', window: 'back' });
  await assert.rejects(f.run('tabs.open', { url: 'https://example.com/w', window: 'side' }), { code: 'BAD_PARAMS' });
  assert.deepEqual(await f.run('debug.detach', { tab_id: 10 }), { detached: true });
  await assert.rejects(f.run('debug.detach', { tab_id: 10 }, f.B), { code: 'TAB_HANDED_TO_OTHER' });
  assert.deepEqual(await f.run('debug.detach', {}, f.B), { detached: false });
});

test('pictures: the plain viewport needs no CDP; a region, the whole page and marked refs go through Page.captureScreenshot', async () => {
  const f = await openedFixture();
  assert.equal((await f.run('page.screenshot', {})).mime, 'image/png');
  assert.equal(f.sent('Page.captureScreenshot').length, 0);
  f.host.pageAnswers.viewport = () => ({ width: 800, height: 600, device_scale_factor: 2 });
  f.host.pageAnswers.annotate = () => ({ annotated: 3 });
  f.host.zoomOf = () => 1;
  f.host.sendAnswers['Page.getLayoutMetrics'] = () => ({ cssLayoutViewport: { pageX: 0, pageY: 100 }, cssContentSize: { x: 0, y: 0, width: 800, height: 3000 } });
  f.host.sendAnswers['Page.captureScreenshot'] = () => ({ data_base64: '', data: '' });
  const zoomed = await f.run('page.screenshot', { zoom: { x: 10, y: 20, w: 100, h: 50 } });
  assert.deepEqual(f.sent('Page.captureScreenshot')[0].clip, { x: 10, y: 120, width: 100, height: 50, scale: 1 });
  assert.deepEqual([zoomed.width, zoomed.height, zoomed.scale, zoomed.region], [200, 100, 2, { x: 10, y: 20, w: 100, h: 50 }]);
  const full = await f.run('page.screenshot', { full_page: true, annotate: true });
  assert.deepEqual([full.width, full.height, full.annotated, full.region], [800, 3000, 3, undefined]);
  assert.equal(f.paged('unannotate').length, 1);
  await assert.rejects(f.run('page.screenshot', { zoom: { x: 0, y: 0, w: 900, h: 10 } }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('page.screenshot', { full_page: true, zoom: { x: 0, y: 0, w: 9, h: 9 } }), { code: 'BAD_PARAMS' });
  await assert.rejects(f.run('page.screenshot', { format: 'gif' }), { code: 'BAD_PARAMS' });
});
