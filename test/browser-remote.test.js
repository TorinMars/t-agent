// Another computer's browser ("Another computer's browser" in docs/design/browser-app-remote.md) with two stand-in computers in one process: K01 has
// the T-Agent Browser (a fake app on the real bridge, the real /v1/browser-remote router and approvals), TM1 runs the session (the real tcli relay,
// page routes, client and approvals), and they talk over HTTP with a link token. Checks the switch, a command's round trip, the held wait, an answer
// from the session computer and from the browser first, no other browser when it cannot be reached, what does not cross computers, the guard of
// the switch, and the tab keys of two computers.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { bridgeServer, fakeExtension, memoryDb, waitFor, ORIGIN, SILENT } = require('./helpers/fake-browser-ext');
const { APP_ORIGIN } = require('../services/browser-bridge');
const { createBrowserApprovals } = require('../services/browser-approvals');
const { createBrowserRemoteAccess } = require('../services/browser-remote-access');
const { createBrowserRemoteClient } = require('../services/browser-remote-client');
const { createBrowserSessions } = require('../services/browser-sessions');
const { createTabCare } = require('../services/browser-tab-care');
const { createBrowserRemoteEngineRouter } = require('../routes/browser-remote');
const { createBrowserPageRouter, createBrowserRelayRouter } = require('../routes/browser-ext');
const { allowedRoute } = require('../routes/device-settings');
const { request } = require('../services/remote-client');
const { INTERNAL } = require('../lib/internal-request');
const { CAPABILITY } = require('../lib/browser-remote-rules');

const K01 = { instance_id: 'inst-k01', name: 'K01' };
const TM1 = { instance_id: 'inst-tm1', name: 'TM1' };
const HOOK = { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': 'h'.repeat(64) };
const APP_FEATURES = ['session.bind', 'approval', 'close.auto'];
const LABELS = { name: 'Invoices', task_title: 'Bookkeeping', agent: 'claude' };

const auth = () => (req, res, next) => {
  const token = req.get('authorization');
  if (token !== 'Bearer link-token' && token !== 'Bearer plain-token') return res.status(401).json({ error: 'UNAUTHORIZED' });
  req.engineAuth = { tokenId: token === 'Bearer link-token' ? 1 : 2 };
  return next();
};

async function setup({ allowed = true, capable = true } = {}) {
  const logs = [];
  const log = line => logs.push(line);
  const flags = { online: true };

  // ── K01, the browser computer ──
  const k = {};
  const kApp = express();
  kApp.get('/v1/info', (req, res) => res.json({ capabilities: capable ? [CAPABILITY] : [] }));
  kApp.use('/v1/browser-remote', (req, res, next) => k.router(req, res, next));
  const kDb = memoryDb();
  const kEnv = await bridgeServer({ app: kApp, db: kDb, bridgeOptions: { engine: () => K01, rulesFor: key => k.approvals.rulesFor(key), log } });
  k.bridge = kEnv.bridge;
  k.approvals = createBrowserApprovals({ db: kDb, liveSessions: () => [], notify: () => {} });
  k.approvals.attach(k.bridge);
  k.access = createBrowserRemoteAccess({ db: kDb });
  k.access.setEnabled(allowed);
  k.router = createBrowserRemoteEngineRouter({
    bridge: () => k.bridge, access: () => k.access, approvals: () => k.approvals, client: () => ({ usedBy: () => false }), terminal: () => ({}),
    serviceLinks: () => ({ linkForToken: id => (id === 1 ? { peer_instance_id: TM1.instance_id, name: 'TM1' } : null) }), requireEngineAuth: auth, log,
  });
  k.sessions = createBrowserSessions({ bridge: k.bridge, terminal: () => ({ liveAgentSessions: () => [] }), remote: () => k.client });
  k.sessions.register(k.bridge);
  k.client = createBrowserRemoteClient({
    serviceLinks: { peers: () => [{ id: 'l2', name: 'TM1', online: true, instanceId: TM1.instance_id, remoteServerId: 2, baseUrl: t.base, token: 'link-token' }] },
    request, access: k.access, approvals: () => k.approvals, log,
  });
  const code = k.bridge.createPairCode().code;
  const paired = k.bridge.pair({ code, name: 'T-Agent Browser', version: '0.9.4', kind: 'app' });
  const app = { handler: () => ({}) };
  const browser = await fakeExtension(kEnv.wsUrl, paired.token, { origin: APP_ORIGIN, features: APP_FEATURES, handler: (method, params, cmd) => app.handler(method, params, cmd) });

  // ── TM1, the session computer ──
  const t = {};
  const tDb = memoryDb();
  tDb.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
  const tApp = express();
  tApp.use('/api/tcli/browser', (req, res, next) => t.relay(req, res, next));
  tApp.use('/v1/browser-remote', (req, res, next) => t.router(req, res, next));
  tApp.use(express.json());
  tApp.use((req, res, next) => { if (req.get('x-test-internal')) req[INTERNAL] = true; next(); });
  tApp.use('/api/browser-ext', (req, res, next) => t.page(req, res, next));
  const tEnv = await bridgeServer({ app: tApp, db: tDb, bridgeOptions: { engine: () => TM1, log } });
  t.base = tEnv.base;
  t.bridge = tEnv.bridge;
  t.approvals = createBrowserApprovals({ db: tDb, liveSessions: () => [], notify: () => {} });
  t.approvals.attach(t.bridge);
  t.access = createBrowserRemoteAccess({ db: tDb });
  t.client = createBrowserRemoteClient({
    serviceLinks: { peers: () => [{ id: 'l1', name: 'K01', online: flags.online, instanceId: K01.instance_id, remoteServerId: 1, baseUrl: kEnv.base, token: 'link-token' }] },
    request, readInfo: ({ baseUrl, token }) => request(baseUrl, '/v1/info', token), access: t.access, approvals: () => t.approvals,
    describeSession: () => LABELS, log,
  });
  t.relay = createBrowserRelayRouter({ bridge: () => t.bridge, recordings: () => null, db: tDb, verifyToken: () => true, isLocal: () => true, remote: () => t.client });
  t.page = createBrowserPageRouter({ bridge: () => t.bridge, access: () => t.access, remote: () => t.client, isLocal: () => true });
  t.interrupted = [];
  t.router = createBrowserRemoteEngineRouter({
    bridge: () => t.bridge, access: () => t.access, approvals: () => t.approvals, client: () => t.client,
    terminal: () => ({ interruptTerminal: (task, terminal) => { t.interrupted.push([task, terminal]); return true; } }),
    serviceLinks: () => ({ linkForToken: id => (id === 1 ? { peer_instance_id: K01.instance_id, name: 'K01' } : null) }), requireEngineAuth: auth, log,
  });

  const call = async (method, route, { body, headers = HOOK } = {}) => {
    const response = await fetch(`${t.base}${route}`, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const cmd = (method, params = {}, extra = {}) => call('POST', '/api/tcli/browser/cmd', { body: { method, params, accept_pending: true, ...extra } });
  const choose = () => call('PUT', '/api/browser-ext/default', { body: { default: 'linked', computer: K01.instance_id }, headers: {} });
  const close = async () => { browser.close(); await tEnv.close(); await kEnv.close(); };
  return { k, t, kEnv, tEnv, browser, app, browserId: paired.browser_id, flags, logs, call, cmd, choose, close };
}

// The app holds a click and asks the person; `finish(outcome, by)` answers as the app does.
function holding(env) {
  const held = {};
  env.app.handler = (method, params, command) => {
    if (method !== 'input.click') return {};
    held.command = command;
    env.browser.event('approval.requested', {
      id: 'ap_abcdefghij', kind: 'action', session_key: command.session.key, risk: 'send', action: { verb: 'click', name: 'Send invoice' },
      site: { key: 'https://acme.example', label: 'acme.example' }, can_always: true, created_at: Date.now(), expires_at: Date.now() + 60_000,
    });
    env.browser.event('cmd.held', { id: command.id, approval_id: 'ap_abcdefghij', expires_at: Date.now() + 60_000, brief: { verb: 'click', name: 'Send invoice', site: 'acme.example' } });
    return SILENT;
  };
  held.finish = (outcome, scope, by) => {
    env.browser.event('approval.resolved', { id: 'ap_abcdefghij', outcome, scope, by });
    env.browser.send({ type: 'result', id: held.command.id, ok: true, result: { clicked: { ref: 'e1' } } });
  };
  return held;
}
const poll = (env, waitId) => env.call('GET', `/api/tcli/browser/cmd/${waitId}?wait_ms=10000`);

test('the switch off: the other computer learns only that there is a browser and is not allowed, and every command is refused', async () => {
  const env = await setup({ allowed: false });
  try {
    assert.deepEqual(await request(env.kEnv.base, '/v1/browser-remote/info', 'link-token'), { exists: true, allowed: false });
    const status = await env.call('GET', '/api/tcli/browser/status');
    assert.deepEqual(status.body.linked, [{ instance_id: K01.instance_id, computer: 'K01', browsers: [], state: 'not_allowed' }]);
    await env.choose();
    const refused = await env.cmd('tabs.list');
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error, 'REMOTE_NOT_ALLOWED');
    assert.match(refused.body.message, /does not let other computers use its browser/);
    assert.equal(env.browser.commands.length, 0);
    await assert.rejects(request(env.kEnv.base, '/v1/browser-remote/cmd', 'plain-token', { method: 'POST', body: {} }), { statusCode: 403, message: 'LINKED_ONLY' });
  } finally { await env.close(); }
});

test('a command crosses to the linked browser: the session is the calling computer’s, the use is noted on both, no content is logged', async () => {
  const env = await setup();
  try {
    env.app.handler = () => ({ tabs: [], tab: { tab_id: 5 } });
    const byId = await env.cmd('tabs.list', { browser_id: env.browserId });
    assert.deepEqual(byId.body.tabs, []);
    const [command] = env.browser.commands;
    assert.equal(command.session.key, 'inst-tm1|12|term-a');
    assert.equal(command.session.engine, 'TM1');
    assert.equal(command.session.name, 'Invoices');
    assert.equal(command.session.task_title, 'Bookkeeping');
    assert.deepEqual([env.k.access.read().last_use.computer, env.k.access.read().last_use.session], ['TM1', 'Invoices']);
    await env.choose();
    await env.cmd('input.type', { target: { ref: 'e1' }, text: 'a private line' });
    assert.equal(env.browser.commands.length, 2);
    assert.ok(env.logs.some(line => line.includes('tabs.list') && line.includes('TM1')), 'noted on K01');
    assert.ok(env.logs.some(line => line.includes('tabs.list') && line.includes('sent to K01')), 'noted on TM1');
    assert.ok(!env.logs.some(line => line.includes('a private line')));
    const status = await env.call('GET', '/api/tcli/browser/status');
    assert.equal(status.body.connected, true);
    assert.deepEqual(status.body.default_computer, { instance_id: K01.instance_id, name: 'K01' });
    assert.equal(status.body.linked[0].browsers[0].browser_id, env.browserId);
    // The end of the session's turn reaches the browser computer's tab care.
    await env.t.client.turnEnded({ task_id: 12, terminal_id: 'term-a' });
    assert.deepEqual(env.k.bridge.tabCare().tabs.map(tab => [tab.terminal, tab.turn_ended]), [['inst-tm1/12:term-a', true]]);
  } finally { await env.close(); }
});

test('chosen but unreachable, or too old: a clear error and never another browser', async () => {
  const env = await setup();
  const code = env.t.bridge.createPairCode().code;
  const local = env.t.bridge.pair({ code, name: 'Chrome', version: '1.6.0' });
  const chrome = await fakeExtension(env.tEnv.wsUrl, local.token, { origin: ORIGIN });
  try {
    await env.choose();
    env.flags.online = false;
    const offline = await env.cmd('tabs.list');
    assert.equal(offline.body.error, 'REMOTE_UNREACHABLE');
    assert.equal(offline.body.message, 'T-Agent Browser on K01 cannot be reached (K01 is offline). Nothing was sent to another browser.');
    env.flags.online = true;
    await env.kEnv.close();
    const gone = await env.cmd('tabs.list');
    assert.match(gone.body.error, /^REMOTE_(UNREACHABLE|LOST)$/);
    assert.equal(chrome.commands.length, 0);
    // A named browser of this computer still works.
    await env.cmd('tabs.list', { browser_id: local.browser_id });
    assert.equal(chrome.commands.length, 1);
  } finally { chrome.close(); await env.close().catch(() => {}); }

  const old = await setup({ capable: false });
  try {
    await old.choose();
    old.t.bridge.setDefaultKind('linked', { instance_id: K01.instance_id, name: 'K01' });
    const answer = await old.cmd('tabs.list');
    assert.equal(answer.body.error, 'REMOTE_OLDER');
    assert.equal(old.browser.commands.length, 0);
  } finally { await old.close(); }
});

test('the link drops while a command runs: the message says it may still have run', async () => {
  const env = await setup();
  try {
    await env.choose();
    env.app.handler = () => { setTimeout(() => env.kEnv.server.closeAllConnections(), 20); return SILENT; };
    const answer = await env.cmd('input.click', { target: { ref: 'e1' } });
    assert.equal(answer.body.error, 'REMOTE_LOST');
    assert.match(answer.body.message, /may still have run/);
  } finally { await env.close(); }
});

test('what does not cross computers is refused with its own words', async () => {
  const env = await setup();
  try {
    await env.choose();
    for (const [method, params, word] of [
      ['input.upload', { target: { ref: 'e1' }, files: ['/tmp/a'] }, 'Uploading files'], ['downloads.list', {}, 'Downloads'],
      ['record.start', {}, 'Recording'], ['tabs.open', { url: 'https://acme.example', record: {} }, 'Recording (open --record)'],
    ]) {
      const answer = await env.cmd(method, params);
      assert.equal(answer.body.error, 'REMOTE_UNSUPPORTED', method);
      assert.ok(answer.body.message.startsWith(`${word} is not available with another computer’s browser yet`), answer.body.message);
    }
    const workflow = await env.cmd('page.snapshot', {}, { workflow: true });
    assert.match(workflow.body.message, /^Running a workflow is not available/);
    const file = await env.call('GET', '/api/tcli/browser/downloads/d_1/file');
    assert.equal(file.body.error, 'REMOTE_UNSUPPORTED');
    assert.equal(env.browser.commands.length, 0);
    // The browser computer refuses them too, whoever asks.
    await assert.rejects(request(env.kEnv.base, '/v1/browser-remote/cmd', 'link-token', { method: 'POST', body: { method: 'downloads.list', params: {}, session: { task_id: '12', terminal_id: 'term-a' } } }),
      { statusCode: 400, message: 'REMOTE_UNSUPPORTED' });
  } finally { await env.close(); }
});

test('a held command: the question is on the session computer with its ids, an answer there runs it, a later one does not win', async () => {
  const env = await setup();
  try {
    await env.choose();
    const held = holding(env);
    const first = await env.cmd('input.click', { target: { ref: 'e1' } });
    assert.equal(first.status, 202);
    assert.equal(first.body.pending.approval.name, 'Send invoice');
    const [question] = await waitFor(() => (env.t.approvals.list([12]).length ? env.t.approvals.list([12]) : null));
    assert.deepEqual([question.task_id, question.terminal_id, question.engine_id, question.session.name, question.session.task_title], ['12', 'term-a', 'inst-tm1', 'Invoices', 'Bookkeeping']);
    assert.deepEqual(env.k.approvals.list([12]), [], 'not on a task of the browser computer with the same id');

    const answering = env.t.approvals.answer(question.id, 'allow_always');
    const sent = await waitFor(() => env.browser.messages.find(message => message.type === 'approval.answer'));
    assert.equal(sent.answer, 'allow_always');
    held.finish('allowed', 'always', 'page');
    const won = await answering;
    assert.deepEqual([won.outcome, won.scope, won.won], ['allowed', 'always', true]);
    const done = await poll(env, first.body.pending.wait_id);
    assert.deepEqual(done.body, { clicked: { ref: 'e1' } });
    assert.equal((await env.t.approvals.answer(question.id, 'deny')).won, false);
    assert.deepEqual(env.t.approvals.list([12]), []);
    // "Always allow" is saved on the browser computer, for the other computer's session.
    assert.deepEqual(env.k.approvals.rulesFor('inst-tm1|12|term-a'), [{ site: 'https://acme.example', kinds: ['send'] }]);
    assert.deepEqual(env.t.approvals.rulesFor('inst-tm1|12|term-a'), []);
  } finally { await env.close(); }
});

test('answered in the browser first: the question leaves the session computer, and a late answer gets that outcome', async () => {
  const env = await setup();
  try {
    await env.choose();
    const held = holding(env);
    const first = await env.cmd('input.click', { target: { ref: 'e1' } });
    await waitFor(() => env.t.approvals.list([12]).length);
    held.finish('denied', null, 'panel');
    await poll(env, first.body.pending.wait_id);
    await waitFor(() => !env.t.approvals.list([12]).length);
    const late = await env.t.approvals.answer('ap_abcdefghij', 'allow_once');
    assert.deepEqual([late.outcome, late.won], ['denied', false]);
  } finally { await env.close(); }
});

test('"Interrupt the session" in the other browser presses Escape on the session computer, only for a session that used it', async () => {
  const env = await setup();
  try {
    await env.choose();
    await env.cmd('tabs.list');
    env.browser.send({ type: 'req', id: 'q_1', method: 'session.interrupt', params: { session_key: 'inst-tm1|12|term-a' } });
    const answer = await waitFor(() => env.browser.messages.find(message => message.type === 'res' && message.id === 'q_1'));
    assert.deepEqual(answer.result, { interrupted: true });
    assert.deepEqual(env.t.interrupted, [[12, 'term-a']]);
    await assert.rejects(request(env.tEnv.base, '/v1/browser-remote/interrupt', 'link-token', { method: 'POST', body: { task_id: '12', terminal_id: 'other' } }), { statusCode: 404 });
  } finally { await env.close(); }
});

test('the switch is changed only by the person on this computer’s own page', async () => {
  const env = await setup();
  try {
    const put = headers => env.call('PUT', '/api/browser-ext/remote-access', { body: { enabled: true }, headers });
    assert.equal((await put(HOOK)).body.error, 'PERSON_ONLY', 'a terminal');
    assert.equal((await put({ 'x-test-internal': '1' })).body.error, 'PERSON_ONLY', 'a route run for tcli settings');
    assert.equal(env.t.access.read().enabled, false);
    assert.deepEqual((await put({})).body, { enabled: true });
    assert.equal((await env.call('GET', '/api/browser-ext', { headers: {} })).body.remote_access.enabled, true);
    assert.equal(allowedRoute('PUT', '/browser-ext/remote-access'), null, 'no linked engine has a way to it');
    const setting = require('../lib/settings-registry').findSetting('browser.remote-access');
    assert.equal(setting.level, 'page');
  } finally { await env.close(); }
});

test('the tab care keeps the tabs of two computers with the same task and terminal ids apart', () => {
  const closed = [];
  const care = createTabCare({ close: async (browserId, tabId) => { closed.push(tabId); }, setTimer: () => 1, clearTimer: () => {} });
  const mine = { task_id: '12', terminal_id: 'term-a' };
  const theirs = { ...mine, remote: { instance_id: 'inst-tm1' } };
  care.noteTab('br_1', 1, { context: mine });
  care.noteTab('br_1', 2, { context: theirs });
  assert.equal(care.lastTabOf('br_1', mine), 1);
  assert.equal(care.lastTabOf('br_1', theirs), 2);
  assert.deepEqual(care.snapshot().tabs.map(tab => tab.terminal), ['12:term-a', 'inst-tm1/12:term-a']);
  care.terminalEnded(mine);
  assert.equal(care.lastTabOf('br_1', theirs), 2);
  care.stop();
});
