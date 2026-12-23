// The person's answer to a waiting request of `tcli settings` given on the page of a linked engine ("Answering from a linked engine" in
// docs/design/agent-settings.md, routes/setting-requests.js): every door of the two routes, the switch, the capability and the record. The first half drives
// the routes with fakes; the second runs two real server.js processes joined by a service link, each with a throwaway data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { totp } = require('../services/client-auth');
const { serverEnv } = require('../test-support/agent-homes');
const { INTERNAL } = require('../lib/internal-request');
const { createEngineSettingRequestsRouter, mountProxyRoutes } = require('../routes/setting-requests');
const { createAgentSettings } = require('../services/agent-settings');
const { CAPABILITY, KEY, isEnabled, setEnabled, exportForSync, importFromSync } = require('../services/linked-answers');

const root = path.resolve(__dirname, '..');
const SCHEMA = fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8');
const LOGIN = '/torin/hide/login';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function listen(t, app) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}
const post = async (url, body, headers = {}) => {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...headers }, body: JSON.stringify(body || {}) });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
};

function memory(t) {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  t.after(() => db.close());
  return db;
}

test('the switch: on by default, off is kept, and the sync carries it', t => {
  const db = memory(t);
  assert.equal(isEnabled(db), true);
  assert.equal(exportForSync({ db }), null);
  assert.equal(setEnabled(db, false), false);
  assert.deepEqual(exportForSync({ db }), { enabled: false });
  importFromSync({ db }, 'local', null);
  assert.equal(isEnabled(db), true);
  importFromSync({ db }, 'local', { enabled: false });
  assert.equal(isEnabled(db), false);
  assert.ok(db.prepare('SELECT 1 FROM system_state WHERE key = ?').get(KEY));
  assert.throws(() => setEnabled(db, 'yes'), error => error.code === 'VALIDATION_FAILED');
  assert.throws(() => importFromSync({ db }, 'local', { enabled: 1 }), /INVALID_SYNC_VALUE/);
});

// The requests of one session of task 7, over an in-memory database.
function holding(t, { ttlMs, clock = { now: 1000 } } = {}) {
  const service = createAgentSettings({ db: memory(t), app: () => null, notify: () => {}, describe: () => ({ name: 'claude-1' }), linkedAnswers: () => true, now: () => clock.now, setTimer: () => 0, clearTimer: () => {}, ...(ttlMs ? { ttlMs } : {}) });
  return { service, applied: [], clock };
}

test('the holding engine: only a live link, only its own visible requests, only while the switch is on; the answer says where it came from', async t => {
  const state = { enabled: true, visible: true, link: { id: 'l1', name: 'K01', peer_instance_id: 'inst-k01' } };
  const app = express();
  app.use('/v1/setting-requests', createEngineSettingRequestsRouter({
    service: () => ({ taskOf: id => (id === 'sr_abc' || id === 'sr_def' ? 7 : null), answer: async (id, given, options) => ({ id, given, ...options }) }),
    serviceLinks: () => ({ linkForToken: () => state.link }),
    requireEngineAuth: () => (req, res, next) => (req.get('authorization') ? (req.engineAuth = { tokenId: 1 }, next()) : res.status(401).json({ error: 'ENGINE_TOKEN_REQUIRED' })),
    visibility: () => ({ visible: (link, items) => (state.visible ? items : []) }),
    enabled: () => state.enabled,
  }));
  const base = await listen(t, app);
  const call = (id = 'sr_abc', headers = { Authorization: 'Bearer x' }) => post(`${base}/v1/setting-requests/${id}/answer`, { answer: 'allow_once', from: { name: 'made up' } }, headers);

  assert.equal((await call('sr_abc', {})).status, 401);
  const answered = await call();
  assert.deepEqual([answered.status, answered.data.given, answered.data.from], [200, 'allow_once', { name: 'K01', instance_id: 'inst-k01' }], 'the name is the link record\'s, never the request\'s');
  assert.deepEqual([(await call('sr_zzz')).status, (await call('sr_zzz')).data.error], [404, 'APPROVAL_NOT_FOUND']);
  state.visible = false;
  assert.equal((await call()).data.error, 'APPROVAL_NOT_FOUND', 'a task hidden from the link');
  state.visible = true;
  state.enabled = false;
  assert.deepEqual([(await call()).status, (await call()).data.error], [403, 'LINKED_ANSWERS_OFF']);
  state.enabled = true;
  state.link = { ...state.link, revoked: true };
  assert.equal((await call()).data.error, 'LINKED_ONLY');
  state.link = null;
  assert.equal((await call()).data.error, 'LINKED_ONLY', 'a token that no link was made with');
});

test('the record of an answer from a linked engine, a second answer and an expired request', async t => {
  const { service, applied, clock } = holding(t, { ttlMs: 5000 });
  const terminals = require('../lib/terminal-relay-auth');
  const exists = terminals.terminalExists;
  terminals.terminalExists = () => true;
  t.after(() => { terminals.terminalExists = exists; });
  const from = { name: 'K01', instance_id: 'inst-k01' };
  const caller = { task_id: 7, terminal_id: 't1' };
  const request = () => service.ask(caller, { what: 'operation', title: 'x', run: async extra => { applied.push(extra); return {}; }, refused: (result, extra) => applied.push({ result, ...extra }) });
  const first = request();
  assert.deepEqual(await service.answer(first.id, 'allow_once', { from }), { id: first.id, outcome: 'allowed', scope: 'once', by: 'page', state: 'applied', won: true });
  assert.deepEqual(applied.at(-1), { answered_on: from });
  assert.equal((await service.answer(first.id, 'deny', { from })).won, false);
  const second = request();
  await service.answer(second.id, 'deny', { from });
  assert.deepEqual(applied.at(-1), { result: 'denied', answered_on: from });
  const third = request();
  clock.now += 6000;
  assert.deepEqual([(await service.answer(third.id, 'allow_once', { from })).state, applied.at(-1).result, applied.at(-1).answered_on], ['expired', 'expired', undefined]);
  await assert.rejects(service.answer('sr_nothing', 'allow_once', { from }), error => error.code === 'APPROVAL_NOT_FOUND');
  assert.equal(service.pending([7]).length, 0);
  assert.equal(request() && service.pending([7])[0].linked_answer, true, 'the snapshot says whether a linked page may answer');
});

test('the answering engine: the signed-in person only, on the engine that offers it', async t => {
  const sent = [];
  const state = { supported: true, internal: false };
  const router = express.Router();
  mountProxyRoutes(router, {
    remoteTarget: () => ({ row: { base_url: 'http://holder.test' }, token: 'tae_link' }),
    remoteHas: async (target, res, capability) => { assert.equal(capability, CAPABILITY); return state.supported; },
    request: async (...args) => { sent.push(args); return { won: true }; },
    safeError: error => error.message,
    requireAuth: (req, res, next) => (req.get('cookie') === 'person' ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' })),
  });
  const app = express();
  app.use((req, res, next) => { if (state.internal) req[INTERNAL] = true; next(); });
  app.use('/api/remote-servers', router);
  const base = await listen(t, app);
  const url = `${base}/api/remote-servers/3/setting-requests/sr_ab12/answer`;
  const person = { Cookie: 'person' };

  assert.deepEqual(await post(url, { answer: 'deny', from: 'x' }, person), { status: 200, data: { won: true } });
  assert.deepEqual(sent[0].slice(0, 3), ['http://holder.test', '/v1/setting-requests/sr_ab12/answer', 'tae_link']);
  assert.deepEqual(sent[0][3].body, { answer: 'deny' });
  assert.equal((await post(url, {})).status, 401);
  assert.equal((await post(url, {}, { ...person, Origin: 'https://elsewhere.test' })).data.error, 'CLIENT_ORIGIN_REQUIRED');
  state.internal = true; // a page route run in this process for an agent session
  assert.deepEqual([(await post(url, {}, person)).status, (await post(url, {}, person)).data.error], [403, 'PERSON_ONLY']);
  state.internal = false;
  assert.equal((await post(`${base}/api/remote-servers/3/setting-requests/..%2Fx/answer`, {}, person)).status, 404);
  state.supported = false;
  assert.deepEqual([(await post(url, {}, person)).status, (await post(url, {}, person)).data.error], [501, 'SETTING_REQUESTS_UNSUPPORTED']);
  assert.equal(sent.length, 1);
});

test('no path that runs page routes for an agent session or a linked engine reaches the forwarding route', () => {
  assert.ok(!require('../lib/main-settings-routes').find('POST', '/remote-servers/1/setting-requests/sr_1/answer'));
  for (const file of ['routes/device-settings.js', 'routes/main-settings.js', 'routes/engine-v1.js', 'routes/tcli.js', 'routes/remote-api.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /remote-servers[^\n]*setting-requests|require\('\.\/remote-servers'\)/, file);
  }
});

// ---- Two real engines ----
const ownEnv = temp => serverEnv({ HOME: temp, CLAUDE_CONFIG_DIR: path.join(temp, 'claude'), CODEX_HOME: path.join(temp, 'codex') },
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC_|CLAUDE|CODEX|TA_|T_AGENT_)/.test(name))));

async function engine(t, label) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), `t-agent-setting-requests-${label}-`));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...ownEnv(temp), HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', SESSION_SECRET: `setting-requests-${label}-secret-`.repeat(3), T_AGENT_DATA_DIR: temp, T_AGENT_DB_PATH: path.join(temp, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`startup timed out: ${output}`)), 20000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => { output += chunk; const m = output.match(/Server running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
  });
  const base = `http://127.0.0.1:${port}`;
  const request = async (route, { method, body, headers = {} } = {}) => {
    const response = await fetch(base + route, { method: method || (body === undefined ? 'GET' : 'POST'), redirect: 'manual', headers: { 'X-Requested-With': 'XMLHttpRequest', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, cookie: (/(?:^|[,\s])(connect\.sid=[^;]+)/.exec(response.headers.get('set-cookie') || '') || [])[1] };
  };
  const start = await request(`${LOGIN}/setup/start`, { body: {} });
  const confirm = await request(`${LOGIN}/setup/confirm`, { body: { code: totp(start.data.secret, Math.floor(Date.now() / 30000)) }, headers: { Cookie: start.cookie } });
  const page = (route, options = {}) => request(route, { ...options, headers: { Cookie: confirm.cookie, ...options.headers } });
  // A task with a session, and the headers of `tcli` in it.
  const session = async () => {
    const taskId = (await page('/api/tasks', { body: { title: `Task of ${label}` } })).data.id;
    let terminals = (await page(`/api/tasks/${taskId}/terminals`)).data;
    terminals = Array.isArray(terminals) ? terminals : terminals.terminals;
    if (!terminals.length) terminals = [(await page(`/api/tasks/${taskId}/terminals`, { body: { agent: 'claude' } })).data];
    const terminalId = terminals[0].terminal_id;
    const db = new Database(path.join(temp, 'db.sqlite'), { readonly: true });
    const secret = Buffer.from(db.prepare("SELECT value FROM engine_identity WHERE key = 'terminal_hook_secret_v1'").get().value, 'hex');
    db.close();
    const headers = { 'X-T-Agent-Task': String(taskId), 'X-T-Agent-Terminal': terminalId, 'X-T-Agent-Token': crypto.createHmac('sha256', secret).update(`${taskId}:${terminalId}`).digest('hex') };
    const agent = (route, options = {}) => request(`/api/tcli/agent${route}`, { ...options, headers });
    // A change that needs the person: turning on what sessions of linked engines can read.
    const ask = async () => {
      const value = (await agent('/settings/engines.commands')).data.value;
      const asked = (await agent('/settings/engines.commands', { body: { value: value ? 'off' : 'on' } })).data.request;
      assert.ok(asked, 'a request waits');
      return asked;
    };
    return { taskId, headers, agent, ask };
  };
  return { base, request, page, session, cookie: confirm.cookie };
}

const eventually = async (read, what) => {
  for (let i = 0; i < 100; i += 1) {
    const found = await read();
    if (found) return found;
    await sleep(100);
  }
  throw new Error(`never: ${what}`);
};

test('two linked engines: the answer travels both ways, every other door is closed, the record says where it came from', { timeout: 120000 }, async t => {
  const [a, b] = await Promise.all([engine(t, 'a'), engine(t, 'b')]);
  const code = (await a.page('/api/service-links/code', { body: {} })).data.code;
  const joined = await b.page('/api/service-links/join', { body: { url: a.base, code, confirm: true } });
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  const onB = (await b.page('/api/remote-servers')).data.find(server => server.status !== 'unauthorized');
  const onA = await eventually(async () => (await a.page('/api/remote-servers')).data.find(server => server.status === 'online'), 'the tunnel is up');

  const info = (await b.page(`/api/remote-servers/${onB.id}/info`)).data;
  assert.ok(info.capabilities.includes(CAPABILITY));
  const plain = (await a.page('/api/remote-tokens', { body: { name: 'plain connection' } })).data;
  const plainToken = plain.access_token || plain.token;
  assert.ok(plainToken, JSON.stringify(plain));
  const bearer = { Authorization: `Bearer ${plainToken}` };
  assert.equal((await a.request('/v1/info', { headers: bearer })).data.capabilities.includes(CAPABILITY), false, 'listed for a link only');

  const session = await a.session();
  const request = await session.ask();
  const seen = await eventually(async () => ((await b.page(`/api/remote-servers/${onB.id}/terminal-activity?kinds=1`)).data.setting_requests || [])[0], 'the linked page sees it');
  assert.deepEqual([seen.id, seen.linked_answer], [request.id, true]);
  const forward = `/api/remote-servers/${onB.id}/setting-requests/${request.id}/answer`;
  const body = { answer: 'allow_once' };

  // Doors of the answering engine: a session's terminal token, an engine token (a CLI token and a connection's are of this kind), no sign-in, another origin.
  const own = await b.session();
  for (const [name, headers] of [['nothing', {}], ['its terminal token', own.headers], ['the holder\'s terminal token', session.headers], ['an engine token', bearer], ['a bearer of its own kind', { Authorization: `Bearer ${session.headers['X-T-Agent-Token']}` }]]) {
    const refused = await b.request(forward, { body, headers });
    assert.ok([401, 403, 404].includes(refused.status), `${name}: ${refused.status}`);
  }
  assert.equal((await b.page(forward, { body, headers: { Origin: 'https://elsewhere.test' } })).status, 403);
  for (const route of [forward.replace('/api/', '/v1/'), `/v1/setting-requests/${request.id}/answer`]) {
    assert.ok([401, 403, 404].includes((await b.request(route, { body, headers: bearer })).status), route);
  }
  // Doors of the holding engine: no token, a terminal token, a token that is not a link's; its page route stays behind its own sign-in.
  assert.equal((await a.request(`/v1/setting-requests/${request.id}/answer`, { body })).status, 401);
  assert.equal((await a.request(`/v1/setting-requests/${request.id}/answer`, { body, headers: session.headers })).status, 401);
  assert.deepEqual((await a.request(`/v1/setting-requests/${request.id}/answer`, { body, headers: bearer })).data, { error: 'LINKED_ONLY' });
  assert.equal((await a.request(`/api/agent-changes/requests/${request.id}/answer`, { body, headers: bearer })).status, 404);
  assert.equal((await session.agent(`/requests/${request.id}`)).data.state, 'waiting', 'nothing answered it');

  // The switch off on the holding engine: no buttons and refused. A session may not turn it on again without the person.
  assert.equal((await a.page('/api/linked-answers', { method: 'PUT', body: { enabled: false } })).data.enabled, false);
  assert.equal((await b.page(forward, { body })).data.error, 'LINKED_ANSWERS_OFF');
  assert.equal((await b.page(`/api/remote-servers/${onB.id}/terminal-activity?kinds=1`)).data.setting_requests[0].linked_answer, false);
  const widen = (await session.agent('/settings/security.linked-answers', { body: { value: 'on' } })).data.request;
  assert.ok(widen, 'turning it on asks the person');
  assert.equal((await b.page(forward.replace(request.id, widen.id), { body })).data.error, 'LINKED_ANSWERS_OFF');
  assert.equal((await a.page('/api/linked-answers', { method: 'PUT', body: { enabled: true } })).data.enabled, true);
  assert.equal((await session.agent(`/requests/${widen.id}`, { method: 'DELETE' })).status, 200);

  // A task hidden from the link is not there.
  const link = (await a.page('/api/service-links')).data.links[0];
  await a.page(`/api/tasks/${session.taskId}/visibility`, { method: 'PUT', body: { denied: [link.id] } });
  assert.equal((await b.page(forward, { body })).data.error, 'APPROVAL_NOT_FOUND');
  await a.page(`/api/tasks/${session.taskId}/visibility`, { method: 'PUT', body: { denied: [] } });

  // The person on B's page allows it: it is applied on A, once, and the record names B.
  const answered = await b.page(forward, { body });
  assert.deepEqual([answered.status, answered.data.won, answered.data.outcome], [200, true, 'allowed'], JSON.stringify(answered.data));
  assert.equal((await session.agent(`/requests/${request.id}`)).data.state, 'applied');
  assert.equal((await b.page(forward, { body })).data.won, false);
  const bIdentity = (await a.page('/api/remote-servers')).data.find(server => server.id === onA.id);
  const change = (await a.page('/api/agent-changes')).data.changes[0];
  assert.deepEqual([change.setting, change.result, change.answered_on.instance_id], ['engines.commands', 'applied', bIdentity.instance_id]);
  assert.ok(change.answered_on.name);

  // The other way, through the tunnel: a request on B, denied on A's page.
  const there = await b.session();
  const second = await there.ask();
  const denied = await a.page(`/api/remote-servers/${onA.id}/setting-requests/${second.id}/answer`, { body: { answer: 'deny' } });
  assert.deepEqual([denied.status, denied.data.outcome], [200, 'denied'], JSON.stringify(denied.data));
  const record = (await b.page('/api/agent-changes')).data.changes[0];
  assert.equal(record.result, 'denied');
  assert.ok(record.answered_on.instance_id);
});
