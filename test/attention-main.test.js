// T-Attention tasks on the main engine ("Tasks on the main engine" in docs/design/attention-schedules.md): once one engine is marked as the main one, its
// tables are the only store and every other engine's page, command and listener go through it. Real services (the attention service, its routes, the
// transfer, the main engine, the home helper) on engines in this process, joined by real HTTP links: reads and writes through the main, no task stored on
// another engine, the offline outbox with provisional ids, aliases for old ids, the hand-over of tasks from before (only after the main confirms),
// schedules and notifications on the main only, a switch of the main, a company computer, and an older main engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-attention-main-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');

const { createAttentionService } = require('../services/attention');
const { createAttentionRoutes, createEngineAttentionRouter } = require('../routes/attention');
const { createAttentionHomeRouter } = require('../routes/attention-home');
const { createAttentionAssignees } = require('../services/attention-assignees');
const { createAttentionCommands, createItemsPort } = require('../services/attention-commands');
const { createAttentionMain, allowsHomeRequest, ownsRequest, remotePrompts, FEATURE, CAPABILITY, TEMP_BASE } = require('../services/attention-main');
const { createTransfer } = require('../services/attention-transfer');
const { createAttentionScheduler } = require('../services/attention-scheduler');
const { createScriptHost } = require('../services/attention-script-host');
const { createPromptHost } = require('../services/attention-prompt-host');
const { createPromptDelivery } = require('../services/prompt-delivery');
const { createScheduleGrants } = require('../services/schedule-grants');
const { createSettingsSync } = require('../services/settings-sync');
const { createEngineSettingsSyncRouter } = require('../routes/settings-sync');
const mainEngineModule = require('../services/main-engine');
const { createPersonalHome, CAPABILITY: HOME_CAPABILITY } = require('../services/personal-home');
const { createEnginePersonalHomeRouter } = require('../routes/personal-home');
const { createInnerApp, dispatch } = require('../routes/main-settings');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const NOW = Date.UTC(2026, 11, 5, 9, 0, 0);
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
async function until(check, label, ms = 10000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${typeof label === 'function' ? label() : label}`);
    await settle();
  }
}
function folder(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Engines in this process. `capabilities`: what an engine lists in /v1/info (default: the sync, the home and the tasks on the main engine).
// `grants`: the names of the engines that give a script its own authorization (the others stand for an older version without the routes).
async function makeNetwork(t, names, { links: pairs, capabilities = {}, grants = [] } = {}) {
  const sides = {};
  for (const name of names) {
    const dir = folder(t, `t-agent-attention-main-${name}-`);
    const db = new Database(path.join(dir, 'db.sqlite'));
    db.exec(SCHEMA);
    t.after(() => db.close());
    const instanceId = `engine-${name.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`;
    const side = {
      name, db, dir, instanceId, peers: [], issued: new Map(), linkByToken: new Map(), requests: [], logs: [], clock: NOW, prompts: [], scripts: [], removed: [], missingTasks: new Set(),
      // The terminals of this engine for the prompt delivery (`terminals`: id -> 'idle' | 'busy' | 'stopped'; a missing id is a deleted terminal), and `oldPrompts`: an engine of a version before prompt-runs.
      terminals: new Map([['term-5', 'idle']]), opened: [], conversation: true, oldPrompts: false,
      capabilities: capabilities[name] || [HOME_CAPABILITY, mainEngineModule.CAPABILITY, CAPABILITY],
    };
    const identity = () => ({ instance_id: instanceId, name });
    side.links = { peers: () => side.peers, onChange: () => () => {}, noteUnauthorized() {} };
    side.settingsSync = createSettingsSync({
      db, sessionSecret: `${name}-secret-${name}-secret`, serviceLinks: side.links, registry: [], owner: () => 'me', identity,
      issuedTokenHash: peer => { const token = side.issued.get(peer.id); return token ? sha(token) : null; },
      request: null, log: { warn() {}, info() {} }, intervalMs: 0,
    });
    side.request = async (baseUrl, route, token, opts = {}) => {
      const peer = side.peers.find(candidate => candidate.baseUrl === baseUrl);
      if (!peer || !peer.online) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
      side.requests.push(`${opts.method || 'GET'} ${peer.name} ${route.split('?')[0]}`);
      const response = await fetch(baseUrl + route, {
        method: opts.method || 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(opts.timeoutMs || 30000),
      });
      const text = await response.text();
      const body = text ? JSON.parse(text) : null;
      if (!response.ok) throw Object.assign(new Error(body && /^[A-Z0-9_]+$/.test(body.error || '') ? body.error : `REMOTE_HTTP_${response.status}`), { statusCode: response.status, peerBody: body });
      return body;
    };
    side.service = createAttentionService({ db, now: () => new Date(side.clock) });
    side.grants = grants.includes(name) ? createScheduleGrants({ db }) : null;
    if (side.grants) side.service.setGrants({ service: side.grants, instance: () => instanceId });
    side.main = mainEngineModule.createMainEngine({
      db, settingsSync: side.settingsSync, serviceLinks: side.links, request: side.request, identity, isCompany: () => Boolean(side.company),
      readInfo: peer => side.request(peer.baseUrl, '/v1/info', peer.token),
    });
    let routerApp = null;
    side.home = createPersonalHome({
      db, mainEngine: side.main, settingsSync: side.settingsSync, serviceLinks: side.links, request: side.request, identity,
      readInfo: peer => side.request(peer.baseUrl, '/v1/info', peer.token), runLocal: call => dispatch(routerApp, call),
      log: { warn: message => side.logs.push(message), info() {} }, backoffBaseMs: 5,
    });
    side.home.register(FEATURE, { allow: allowsHomeRequest });
    side.transfer = createTransfer({ db, now: () => new Date(side.clock), instance: () => instanceId, dataDir: () => dir });
    side.attention = createAttentionMain({ db, service: side.service, transfer: side.transfer, home: side.home, identity, now: () => new Date(side.clock), log: { warn: message => side.logs.push(message), info() {} }, retryMs: 20, changesWaitS: 1 });
    side.assignees = createAttentionAssignees({ db, identity });
    side.commands = createAttentionCommands({ assignees: side.assignees, messages: {}, items: createItemsPort({ service: side.service, main: () => side.attention, instance: () => instanceId }) });
    side.routes = createAttentionRoutes({ service: side.service, instanceId: () => instanceId, main: () => side.attention, assignees: side.assignees, commands: side.commands });
    routerApp = createInnerApp([['/attention-home', createAttentionHomeRouter({ items: () => side.routes.router, main: side.attention })]], { owner: () => 'me' });
    const app = express();
    app.use('/api/attention', side.routes.bearer);
    app.use('/api/attention', (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, express.json(), side.routes.router);
    const engineAuth = () => (req, res, next) => {
      const token = (req.get('Authorization') || '').replace(/^Bearer /, '');
      if (!side.linkByToken.has(token)) return res.status(401).json({ error: 'UNAUTHORIZED' });
      req.engineAuth = { tokenId: token, role: 'admin', scopes: new Set(['*']) };
      next();
    };
    const linkLookup = () => ({ linkForToken: token => side.linkByToken.get(token) || null });
    app.get('/v1/info', engineAuth(), (req, res) => res.json({ engine_id: instanceId, name, capabilities: side.capabilities }));
    app.use('/v1/settings-sync', express.json(), createEngineSettingsSyncRouter({ service: side.settingsSync, serviceLinks: linkLookup(), requireEngineAuth: engineAuth }));
    app.use('/v1/personal-home', express.json({ limit: '32mb' }), createEnginePersonalHomeRouter({ home: () => side.home, serviceLinks: linkLookup, requireEngineAuth: engineAuth, syncEnabled: () => true }));
    app.use('/v1/attention/prompt-runs', (req, res, next) => (side.oldPrompts ? res.status(404).json({ error: 'NOT_FOUND' }) : next()));
    app.use('/v1/attention', createEngineAttentionRouter({
      service: side.service, authenticate: engineAuth(), instanceId: () => instanceId,
      through: () => (side.attention.mode() === 'through' ? { instance_id: side.attention.status().instance_id, name: side.attention.status().name } : null),
      prompt: ({ task_id: taskId, terminal_id: terminalId, text }) => { side.prompts.push({ taskId, terminalId, text }); return 'sent'; },
      scriptHost: () => side.scriptHost,
      promptHost: () => side.promptHost,
      grants: side.grants,
    }));
    // The terminals of this engine, as the script host and a local run see them: each run is kept in `scripts` with its onEnd, so a test ends it.
    side.sessions = {
      runScript: (taskId, options) => { const run = { taskId, ...options, terminal_id: `${name.toLowerCase()}-run-${side.scripts.length + 1}` }; side.scripts.push(run); return { terminal_id: run.terminal_id }; },
      scriptTaskState: taskId => (side.missingTasks.has(Number(taskId)) ? 'gone' : 'ok'),
      removeTerminal: (taskId, terminalId) => { side.removed.push(`${taskId}:${terminalId}`); return true; },
      check: () => 'idle', send: () => true,
    };
    side.scriptHost = createScriptHost({ sessions: side.sessions, grants: side.grants });
    side.promptHost = createPromptHost({
      delivery: createPromptDelivery({
        pollMs: 10,
        sessions: {
          taskState: () => 'ok',
          inspect: (task, terminal) => ({ state: side.terminals.has(terminal) ? side.terminals.get(terminal) : 'gone', agent: 'claude' }),
          conversationExists: () => side.conversation,
          openSession: (task, options) => { const id = `${name.toLowerCase()}-new-${side.opened.length + 1}`; side.opened.push({ ...options, id }); side.terminals.set(id, 'idle'); return { terminal_id: id, title: options.title, resumed: Boolean(options.resumeId) }; },
          startTerminal: (task, terminal) => { side.terminals.set(terminal, 'idle'); return true; },
          send: (task, terminal, text) => { side.prompts.push({ taskId: task, terminalId: terminal, text }); return true; },
          agentSession: () => ({ agent: 'claude', id: '99999999-aaaa-bbbb-cccc-dddddddddddd' }),
        },
      }),
    });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => { side.attention.stop(); side.home.stop(); server.closeAllConnections(); server.close(resolve); }));
    side.base = `http://127.0.0.1:${server.address().port}`;
    const call = async (headers, method, route, body) => {
      const response = await fetch(`${side.base}/api/attention${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null, queued: response.headers.get('x-tagent-queued') };
    };
    side.page = (method, route = '', body) => call(HEADERS, method, route, body);
    const token = side.service.createToken({ name: `cli-${name}` }).token;
    side.cli = (method, route = '', body) => call({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, method, route, body);
    const terminal = side.service.issueTerminalToken({ taskId: 7, terminalId: 'term-1' }).token;
    side.agent = (method, route = '', body) => call({ 'Content-Type': 'application/json', Authorization: `Bearer ${terminal}` }, method, route, body);
    side.rows = () => db.prepare('SELECT * FROM attention_items ORDER BY id').all();
    side.mark = mainName => mainEngineModule.importFromSync({ db }, 'me', { instance_id: sides[mainName].instanceId, name: mainName });
    sides[name] = side;
  }
  let serial = 0;
  for (const [x, y] of pairs || []) {
    serial += 1;
    const linkId = `link-${serial}-${x}-${y}`;
    const tokenXY = `tae_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenYX = `tae_${crypto.randomBytes(32).toString('base64url')}`;
    const X = sides[x];
    const Y = sides[y];
    X.peers.push({ id: linkId, name: y, online: true, remoteServerId: serial, instanceId: Y.instanceId, baseUrl: Y.base, token: tokenXY });
    Y.peers.push({ id: linkId, name: x, online: true, remoteServerId: serial, instanceId: X.instanceId, baseUrl: X.base, token: tokenYX });
    X.issued.set(linkId, tokenYX);
    Y.issued.set(linkId, tokenXY);
    Y.linkByToken.set(tokenXY, { id: linkId, revoked: false, peer_instance_id: X.instanceId });
    X.linkByToken.set(tokenYX, { id: linkId, revoked: false, peer_instance_id: Y.instanceId });
  }
  for (const side of Object.values(sides)) { side.home.start(); side.attention.start(); }
  return sides;
}
const setOnline = (side, peerName, online) => { side.peers.find(peer => peer.name === peerName).online = online; side.home.changed('link'); };
const markEverywhere = (sides, mainName) => { for (const side of Object.values(sides)) side.mark(mainName); };

test('the requests the main engine runs for another engine: the item routes and nothing else', () => {
  const yes = [['GET', '/attention-home'], ['POST', '/attention-home'], ['GET', '/attention-home?limit=5'], ['GET', '/attention-home/12'], ['PATCH', '/attention-home/12'], ['DELETE', '/attention-home/12?children=lift'],
    ['POST', '/attention-home/12/move'], ['POST', '/attention-home/12/snooze'], ['POST', '/attention-home/engine-a-1f:7/restore'], ['GET', '/attention-home/by-ref/claude:x'], ['PUT', '/attention-home/by-ref/claude:x'],
    ['GET', '/attention-home/12/runs'], ['GET', '/attention-home/12/runs/3/log'], ['GET', '/attention-home/12/grant'], ['POST', '/attention-home/12/grant/revoke'], ['POST', '/attention-home/12/grant/reissue'], ['POST', '/attention-home/schedule/preview'], ['GET', '/attention-home/changes?after=-'], ['POST', '/attention-home/import'], ['POST', '/attention-home/import/commit']];
  const no = [['GET', '/attention'], ['GET', '/attention-home/tokens'], ['POST', '/attention-home/tokens'], ['GET', '/attention-home/settings/summary'], ['GET', '/attention-home/plugins'], ['PUT', '/attention-home'], ['DELETE', '/attention-home'],
    ['POST', '/attention-home/12'], ['GET', '/attention-home/../api/tasks'], ['GET', '/attention-home/market'], ['POST', '/attention-home/pairing'], ['GET', '/attention-home/12/x'], ['POST', '/attention-home/12/grant'], ['GET', '/attention-home/12/grant/revoke'], ['POST', '/attention-home/12/grant/other'], ['GET', undefined]];
  for (const [method, route] of yes) assert.equal(allowsHomeRequest(method, route), true, `${method} ${route}`);
  for (const [method, route] of no) assert.equal(allowsHomeRequest(method, route), false, `${method} ${route}`);
  assert.equal(ownsRequest('GET', '/'), true);
  assert.equal(ownsRequest('POST', '/5/move'), true);
  assert.equal(ownsRequest('GET', '/5/grant'), true);
  assert.equal(ownsRequest('POST', '/5/grant/revoke'), true);
  assert.equal(ownsRequest('GET', '/changes'), false);
  assert.equal(ownsRequest('GET', '/tokens'), false);
  assert.equal(ownsRequest('GET', '/stream'), false);
  assert.equal(ownsRequest('GET', '/copies/x'), false);
});

test('no main marked: every engine keeps its own tasks, as before', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  const made = await B.page('POST', '', { title: 'Own' });
  assert.equal(made.status, 201);
  assert.deepEqual([A.attention.mode(), B.attention.mode()], ['none', 'none']);
  assert.equal(B.rows().length, 1);
  assert.equal(A.rows().length, 0);
  const list = (await B.page('GET')).body;
  assert.equal(list.main, undefined);
  assert.equal(B.attention.firesHere(), true);
});

test('with a main: the page, the command and an agent write through it; the other engine stores no task', async t => {
  const { A, B, C } = await makeNetwork(t, ['A', 'B', 'C'], { links: [['A', 'B'], ['A', 'C']] });
  markEverywhere({ A, B, C }, 'A');
  assert.deepEqual([A.attention.mode(), B.attention.mode(), C.attention.mode()], ['main', 'through', 'through']);

  const page = await B.page('POST', '', { title: 'From the page', notes: 'n' });
  assert.equal(page.status, 201);
  assert.equal(page.queued, null);
  assert.deepEqual(A.rows().map(row => [row.id, row.title, row.source]), [[page.body.id, 'From the page', 'user']]);
  assert.deepEqual(B.rows(), [], 'B stores nothing');

  // The command: its own local token, forwarded; the actor is the token's name.
  const cli = await B.cli('POST', '', { title: 'From the command' });
  assert.equal(cli.status, 201);
  assert.equal(cli.body.source, 'cli');
  assert.equal(A.db.prepare('SELECT actor FROM attention_events WHERE item_id = ? AND type = ?').get(cli.body.id, 'created').actor, 'cli-B', 'the actor is the name of the token');
  // A terminal's token: the task is tied to that terminal, with the engine the terminal is on.
  const agent = await B.agent('PUT', '/by-ref/claude:abc', { title: 'Agent task', status: 'working', context: { host: 'b-host' } });
  assert.equal(agent.status, 201);
  assert.deepEqual(agent.body.context.tagent, { task_id: '7', terminal_id: 'term-1', instance: B.instanceId });
  // The listener's own tagent (from its environment) gets the engine too.
  const listener = await B.cli('PUT', '/by-ref/claude:def', { title: 'Listener task', context: { tagent: { task_id: '3', terminal_id: 'term-9' } } });
  assert.deepEqual(listener.body.context.tagent, { task_id: '3', terminal_id: 'term-9', instance: B.instanceId });
  assert.equal((await B.cli('PUT', '/by-ref/claude:def', { title: 'Listener task', status: 'review' })).status, 200, 'the same ref updates');
  assert.equal(A.rows().length, 4);
  assert.deepEqual(B.rows(), []);

  // C reads the same list, with the main's note; reads, updates, moves and deletes go through.
  const listed = (await C.page('GET', '?include_done=1')).body;
  assert.deepEqual(listed.items.map(item => item.title).sort(), ['Agent task', 'From the command', 'From the page', 'Listener task']);
  assert.deepEqual([listed.main.mode, listed.main.name, listed.main.online, listed.main.pending], ['through', 'A', true, []]);
  assert.equal(listed.instance_id, A.instanceId, 'the tasks are the main\'s: their ids are keyed with its instance id');
  assert.equal((await C.page('PATCH', `/${page.body.id}`, { priority: 'high' })).body.priority, 'high');
  assert.equal((await C.page('GET', `/${page.body.id}`)).body.item.priority, 'high');
  assert.equal((await C.page('POST', `/${cli.body.id}/move`, { position: 'top' })).status, 200);
  assert.equal((await C.page('GET', '/by-ref/claude:abc')).body.item.title, 'Agent task');
  assert.equal((await C.page('GET', '/9999')).status, 404);
  assert.equal((await B.page('PATCH', '/9999', { title: 'x' })).status, 404);
  assert.equal((await B.page('DELETE', `/${cli.body.id}`)).status, 204);
  assert.equal(A.rows().length, 3);
  // A script names a task of the engine whose page set it: it is kept on the main with that engine, where it will run.
  const script = await B.page('POST', '', { title: 'Script', schedule: { kind: 'once', at: '2026-12-06T10:00' }, then_action: { kind: 'script', task_id: '3', script: 'echo 1' } });
  assert.equal(script.status, 201);
  assert.deepEqual(script.body.then_action, { kind: 'script', task_id: '3', script: 'echo 1', timeout_min: 30, instance: B.instanceId });
  assert.deepEqual([B.rows(), C.rows()], [[], []]);
  // The main itself: its own list says it is the main one.
  assert.equal((await A.page('GET')).body.main.mode, 'main');
  // Nothing was logged but codes.
  assert.ok([...A.logs, ...B.logs, ...C.logs].every(line => !line.includes('From the page') && !line.includes('Listener')), 'no task text in the log');
});

test('the main engine is away: reads say so with the page\'s words, writes wait with provisional ids and arrive in order with the ids rewritten', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const first = await B.page('POST', '', { title: 'Before' });
  assert.equal(first.status, 201);
  setOnline(B, 'A', false);

  const read = await B.page('GET');
  assert.equal(read.status, 503);
  assert.deepEqual([read.body.error, read.body.message], ['ATTENTION_MAIN_OFFLINE', 'A, the main engine, is offline. Tasks show again when it is back.']);
  assert.equal(read.body.main.name, 'A');
  assert.equal((await B.cli('GET', `/${first.body.id}`)).status, 503, 'the command gets a server error (exit code 4)');
  assert.equal((await B.page('GET', `/${first.body.id}`)).status, 503);

  // Writes: provisional answers a caller can keep using.
  const parent = await B.cli('POST', '', { title: 'Offline parent' });
  assert.equal(parent.status, 201);
  assert.equal(parent.queued, '1');
  assert.ok(parent.body.id >= TEMP_BASE && parent.body.pending, 'a provisional id');
  const child = await B.cli('POST', '', { title: 'Offline child', parent_id: parent.body.id });
  assert.equal(child.queued, '2');
  const patched = await B.cli('PATCH', `/${parent.body.id}`, { status: 'working', notes: 'later' });
  assert.deepEqual([patched.status, patched.body.id, patched.body.status, patched.queued], [200, parent.body.id, 'working', '3']);
  const byRef = await B.agent('PUT', '/by-ref/claude:off', { title: 'By ref' });
  const again = await B.agent('PUT', '/by-ref/claude:off', { status: 'review' });
  assert.equal(again.body.id, byRef.body.id, 'the same ref keeps the same provisional id');
  assert.equal((await B.page('PATCH', `/${first.body.id}`, { priority: 'low' })).status, 200);
  assert.equal((await B.page('DELETE', `/${child.body.id}`)).status, 204);
  assert.equal((await B.page('GET', `/${parent.body.id}`)).body.pending, true, 'a waiting task can be read back');
  assert.equal((await B.cli('POST', `/${first.body.id}/run-now`)).status, 503, 'what acts now is not queued');
  assert.deepEqual(B.attention.status().pending.map(entry => entry.kind), ['create', 'create', 'update', 'create', 'create', 'update', 'delete']);
  assert.deepEqual(B.rows().map(row => row.title), [], 'still no task stored on B');
  assert.equal(A.rows().length, 1, 'nothing reached the main');

  // Back: delivered in order; the later writes name the real ids.
  setOnline(B, 'A', true);
  await until(() => B.attention.status().pending.length === 0, 'the outbox is empty');
  const rows = A.rows();
  assert.deepEqual(rows.map(row => row.title), ['Before', 'Offline parent', 'By ref'], 'the child was deleted before it was ever sent? no: it is created, then deleted');
});

test('writes keep their order: while earlier ones wait, a new one waits behind them even when the main answers', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  setOnline(B, 'A', false);
  const one = await B.cli('POST', '', { title: 'One' });
  const two = await B.cli('PATCH', `/${one.body.id}`, { title: 'One renamed' });
  assert.equal(two.queued, '2');
  // The link is back, but the flush has not run yet when the next write arrives: it joins the queue.
  B.peers[0].online = true;
  const three = await B.cli('PATCH', `/${one.body.id}`, { notes: 'third' });
  assert.ok(three.status === 200);
  await until(() => B.attention.status().pending.length === 0, 'the outbox is empty');
  const row = A.rows()[0];
  assert.deepEqual([row.title, row.notes], ['One renamed', 'third']);
  assert.equal(A.rows().length, 1);
  // After delivery the provisional id still works for a caller that kept it.
  assert.equal((await B.cli('GET', `/${one.body.id}`)).body.item.title, 'One renamed');
  assert.equal((await B.cli('PATCH', `/${one.body.id}`, { status: 'done' })).body.status, 'done');
});

test('a write that the main refuses for good is dropped and does not block the ones behind it', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const made = await B.page('POST', '', { title: 'Gone soon' });
  setOnline(B, 'A', false);
  await B.page('PATCH', `/${made.body.id}`, { title: 'Late rename' });
  await B.page('POST', '', { title: 'Survivor' });
  A.service.remove(made.body.id, { actor: 'user' });
  setOnline(B, 'A', true);
  await until(() => B.attention.status().pending.length === 0, 'the outbox is empty');
  assert.deepEqual(A.rows().map(row => row.title), ['Survivor']);
  assert.ok(B.logs.some(line => line.includes('refused for good')), 'logged as a code');
});

test('tasks from before move to the main only after it confirms; old ids reach the right task; a backup stays', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  // B had tasks before: a parent, a child, a ref, a timeline, a scheduled one and a session of its own.
  const parent = B.service.create({ title: 'Parent', status: 'working', context: { tagent: { task_id: '5', terminal_id: 'term-5' } } }, { actor: 'user', defaultSource: 'user' });
  const child = B.service.create({ title: 'Child', parent_id: parent.id }, { actor: 'user', defaultSource: 'user' });
  const ref = B.service.upsertByRef('claude:keep', { title: 'Ref task', activity: { kind: 'note', text: 'hello' } }, { actor: 'claude', defaultSource: 'claude' }).item;
  const scheduled = B.service.create({ title: 'Reminder', schedule: { kind: 'once', at: '2026-12-08T10:00' }, then_action: { kind: 'prompt', task_id: '5', terminal_id: 'term-5', text: 'go' } }, { actor: 'user', defaultSource: 'user' });
  A.service.create({ title: 'Main own' }, { actor: 'user', defaultSource: 'user' });
  const ids = [parent.id, child.id, ref.id, scheduled.id];
  assert.deepEqual(ids, [1, 2, 3, 4]);

  // The main is away at first: the tasks stay where they are.
  setOnline(B, 'A', false);
  markEverywhere({ A, B }, 'A');
  await B.attention.migrate();
  assert.equal(B.rows().length, 4, 'unconfirmed tasks stay');
  assert.equal(A.rows().length, 1);
  assert.equal(B.attention.firesHere(), false, 'and they do not fire here');
  assert.equal(fs.existsSync(path.join(B.dir, 'backups')), false);

  setOnline(B, 'A', true);
  await until(() => B.rows().length === 0, () => `the tasks moved: ${B.logs.join(' | ')}`);
  const moved = A.rows();
  assert.equal(moved.length, 5);
  const find = title => moved.find(row => row.title === title);
  assert.equal(find('Child').parent_id, find('Parent').id, 'the parent link follows');
  assert.equal(find('Ref task').external_ref, 'claude:keep');
  assert.equal(A.db.prepare('SELECT COUNT(*) AS n FROM attention_events WHERE item_id = ?').get(find('Ref task').id).n, 2, 'the timeline came along');
  assert.deepEqual(JSON.parse(find('Parent').context).tagent, { task_id: '5', terminal_id: 'term-5', instance: B.instanceId });
  const reminder = find('Reminder');
  assert.equal(JSON.parse(reminder.then_action).instance, B.instanceId, 'a prompt keeps pointing at its session on B');
  assert.deepEqual([reminder.schedule_state, reminder.next_at !== null], ['waiting', true]);
  // The order of the tasks (sort_order) is kept.
  assert.deepEqual([find('Parent').sort_order, find('Child').sort_order, find('Ref task').sort_order], [1, 2, 3]);
  // A backup file with every task; nothing was deleted outright.
  const backups = fs.readdirSync(path.join(B.dir, 'backups'));
  assert.equal(backups.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(B.dir, 'backups', backups[0]), 'utf8')).items.length, 4);

  // Old ids: through B, and by alias on the main.
  const oldChild = (await B.cli('GET', `/${child.id}`)).body.item;
  assert.equal(oldChild.title, 'Child');
  assert.equal((await B.cli('PATCH', `/${parent.id}`, { notes: 'edited by old id' })).body.title, 'Parent');
  assert.equal(find('Parent') && A.service.get(find('Parent').id).notes, 'edited by old id');
  const viaAlias = await fetch(`${A.base}/api/attention/${B.instanceId}:${ref.id}`, { headers: HEADERS });
  assert.equal(viaAlias.status, 404, 'an alias is for the inner routes only');
  const inner = await dispatch(createInnerApp([['/attention-home', createAttentionHomeRouter({ items: () => A.routes.router, main: A.attention })]], { owner: () => 'me' }), { method: 'GET', path: `/attention-home/${B.instanceId}:${ref.id}` });
  assert.equal(inner.body.item.external_ref, 'claude:keep');
  assert.equal((await B.cli('PATCH', `/${child.id}`, { parent_id: parent.id })).status, 200, 'an old id in the body is mapped as well');
  assert.equal((await B.cli('GET', '/by-ref/claude:keep')).body.item.title, 'Ref task', 'ref lookups keep working');
  // Sending the same batch again does nothing (idempotent).
  const again = A.attention.importBatch({ origin: B.instanceId, keep: false, items: B.transfer.batches([], B.instanceId).flatMap(batch => batch.items) });
  assert.deepEqual(again.map, {});
  assert.equal(A.rows().length, 5);
  assert.ok([...A.logs, ...B.logs].every(line => !line.includes('Parent') && !line.includes('Reminder')), 'codes only');
});

test('schedules fire once, on the main, and a prompt for a session of another engine goes there', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId }));
  const remind = await B.page('POST', '', { title: 'Remind me', schedule: { kind: 'once', at: '2026-12-05T09:30' } });
  const prompt = await B.page('POST', '', { title: 'Prompt', schedule: { kind: 'once', at: '2026-12-05T09:30' }, then_action: { kind: 'prompt', task_id: '5', terminal_id: 'term-5', text: 'continue' } });
  assert.equal(JSON.parse(A.db.prepare('SELECT then_action FROM attention_items WHERE id = ?').get(prompt.body.id).then_action).instance, B.instanceId);
  assert.equal(B.rows().length, 0);
  A.clock = NOW + 31 * 60 * 1000;
  B.clock = A.clock;
  const fired = { A: [], B: [] };
  for (const side of [A, B]) {
    side.service.onChange(change => { if (change.event && change.event.type === 'scheduled') fired[side.name].push(change.item.id); });
    createAttentionScheduler({ service: side.service, active: () => side.attention.firesHere(), now: () => side.clock, log: () => {} }).start();
  }
  await settle(60);
  const runs = A.db.prepare('SELECT item_id, outcome FROM attention_runs ORDER BY item_id').all();
  assert.deepEqual(runs.map(run => run.item_id), [remind.body.id, prompt.body.id], 'each fired once, on the main');
  assert.deepEqual([fired.B, B.db.prepare('SELECT COUNT(*) AS n FROM attention_runs').get().n], [[], 0], 'nothing fired on B');
  await until(() => B.prompts.length === 1, 'the prompt reached B');
  assert.deepEqual(B.prompts[0], { taskId: 5, terminalId: 'term-5', text: 'continue' });
  assert.ok(A.requests.some(line => line === 'POST B /v1/attention/prompt-runs'));
  assert.ok(!A.requests.some(line => line === 'POST B /v1/attention/session-prompt'), 'an engine with prompt-runs does not get the old route');
});

// "Another engine" in docs/design/attention-prompt-schedules.md: the main asks the engine that holds the session to wait for it and send; the main follows the run
// and records its progress and end.
test('a prompt for a busy session of another engine waits there: Working with its deadline, then sent; Run now is 409; Stop waiting cancels it there', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  B.terminals.set('term-5', 'busy');
  const made = await B.page('POST', '', { title: 'Nightly', then_action: { kind: 'prompt', task_id: '5', terminal_id: 'term-5', text: 'continue', busy_wait_min: 30 } });
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.equal((await A.page('POST', `/${id}/run-now`)).status, 200);
  const waiting = await until(() => { const item = A.service.get(id); return item.wait_until ? item : null; }, 'the main shows the wait');
  assert.equal(waiting.status, 'working');
  assert.equal(A.db.prepare('SELECT outcome FROM attention_runs WHERE item_id = ?').get(id).outcome, 'waiting');
  assert.equal(B.prompts.length, 0, 'nothing typed into a busy session');
  assert.equal((await A.page('POST', `/${id}/run-now`)).status, 409, 'run now while it waits');
  assert.equal((await B.page('POST', `/${id}/run-now`)).status, 409, 'also through another engine\'s page');
  B.terminals.set('term-5', 'idle');
  await until(() => B.prompts.length === 1, 'sent on B');
  await until(() => A.service.get(id).wait_until === null && A.db.prepare('SELECT outcome FROM attention_runs WHERE item_id = ?').get(id).outcome === 'ok', 'the main records the end');
  assert.equal(A.service.get(id).then_action.agent_session.id, '99999999-aaaa-bbbb-cccc-dddddddddddd', 'the conversation id of B is kept on the main');

  // A second run: stop the wait (through B\'s page): the run on B is cancelled.
  B.terminals.set('term-5', 'busy');
  await A.page('POST', `/${id}/run-now`);
  await until(() => A.service.get(id).wait_until, 'waiting again');
  const stopped = await B.page('POST', `/${id}/stop-waiting`);
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.status, 'waiting_user');
  B.terminals.set('term-5', 'idle');
  await settle(80);
  assert.equal(B.prompts.length, 1, 'nothing more was typed');
  assert.ok(A.requests.some(line => line.startsWith('DELETE B /v1/attention/prompt-runs/')), 'the engine was told to stop');
});

test('a prompt for a session of another engine that was deleted: a new terminal there continues the conversation, and the main rebinds the schedule', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  const made = await B.page('POST', '', { title: 'Nightly', then_action: { kind: 'prompt', task_id: '5', terminal_id: 'term-5', text: 'continue', agent_session: { agent: 'claude', id: '11111111-2222-3333-4444-555555555555' } } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  B.terminals.delete('term-5');
  await A.page('POST', `/${id}/run-now`);
  await until(() => B.prompts.length === 1, 'sent in the new terminal on B');
  assert.deepEqual([B.opened[0].resumeId, B.opened[0].replaces, B.prompts[0].terminalId], ['11111111-2222-3333-4444-555555555555', 'term-5', 'b-new-1']);
  const item = await until(() => { const row = A.service.get(id); return row.then_action.terminal_id === 'b-new-1' && row.wait_until === null ? row : null; }, 'the main rebinds');
  assert.equal(item.then_action.instance, B.instanceId, 'still B\'s session');
  const event = A.service.events(id).find(entry => entry.type === 'prompt_rebound');
  assert.deepEqual(event.data, { from_terminal: 'term-5', to_terminal: 'b-new-1', resumed: true });
  const run = await until(() => { const row = A.db.prepare('SELECT outcome, summary FROM attention_runs WHERE item_id = ?').get(id); return row.outcome === 'ok' ? row : null; }, 'the record');
  assert.match(run.summary, /^Prompt sent to .* \u00b7 rebound from a deleted session$/);
});

test('a prompt for a busy session of another engine with no wait fails at once with the reason, and nothing is typed', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  B.terminals.set('term-5', 'busy');
  const made = await B.page('POST', '', { title: 'Nightly', then_action: { kind: 'prompt', task_id: '5', terminal_id: 'term-5', text: 'continue', busy_wait_min: 0 } });
  await A.page('POST', `/${made.body.id}/run-now`);
  const item = await until(() => { const row = A.service.get(made.body.id); return row.status === 'waiting_user' ? row : null; }, 'needs you');
  assert.match(item.attention_reason, /^The session was busy at \d\d:\d\d; the prompt was not sent$/);
  assert.equal(B.prompts.length, 0);
});

test('an engine without prompt-runs (an older version) gets the prompt at once, and the record says it needs an update to wait', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  B.oldPrompts = true;
  const made = await B.page('POST', '', { title: 'Nightly', then_action: { kind: 'prompt', task_id: '5', terminal_id: 'term-5', text: 'continue' } });
  await A.page('POST', `/${made.body.id}/run-now`);
  await until(() => B.prompts.length === 1, 'the prompt reached B the old way');
  assert.ok(A.requests.includes('POST B /v1/attention/session-prompt'));
  const run = await until(() => { const row = A.db.prepare('SELECT outcome, summary FROM attention_runs WHERE item_id = ?').get(made.body.id); return row && row.outcome === 'ok' ? row : null; }, 'the record');
  assert.equal(run.summary, 'Prompt sent to task 5 on B \u00b7 term-5 \u00b7 B needs an update to wait for a busy session');
});

test('the engine API of prompt runs: engine:admin only, a bad body is 400, an unknown run is 404, and the main\'s pause, resume and bound go through', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const token = [...A.linkByToken.keys()][0];
  const call = (method, route, body) => fetch(`${A.base}/v1/attention${route}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await fetch(`${A.base}/v1/attention/prompt-runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await call('POST', '/prompt-runs', { task_id: 'x', terminal_id: 't', text: 'hi' })).status, 400);
  assert.equal((await call('POST', '/prompt-runs', { task_id: 5, terminal_id: 'term-5', text: 'hi', busy_wait_min: 999 })).status, 400);
  assert.equal((await call('GET', '/prompt-runs/pr_0000000000000000?wait=0')).status, 404);
  assert.equal((await call('DELETE', '/prompt-runs/pr_0000000000000000')).status, 404);
  const started = await (await call('POST', '/prompt-runs', { task_id: 5, terminal_id: 'term-5', text: 'hi' })).json();
  assert.match(started.run_id, /^pr_[0-9a-f]{16}$/);
  const state = await (await call('GET', `/prompt-runs/${started.run_id}?wait=2`)).json();
  assert.equal(state.state, 'sent');
  assert.equal(A.prompts.length, 1);
});

// "A script on another engine" in docs/design/attention-schedule-runs.md: the main fires the item, the engine that holds the task runs it, and the main
// records its end and log; nothing runs on the main.
test('a script for a task of another engine that has no background runs yet runs in its terminal: started over the link, its end and log read back, the earlier terminal removed there, and the record says the engine needs an update', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  A.service.setSessions(A.sessions);
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  const made = await B.page('POST', '', { title: 'Nightly', schedule: { kind: 'repeat', rule: { freq: 'daily', time: '09:30' } }, then_action: { kind: 'script', task_id: '8', script: 'echo hi', timeout_min: 5 } });
  assert.equal(made.status, 201);
  const id = made.body.id;
  A.clock = Date.parse(A.service.get(id).next_at) + 1000; // 09:30 in this machine's zone
  createAttentionScheduler({ service: A.service, active: () => A.attention.firesHere(), now: () => A.clock, log: () => {} }).start();
  createAttentionScheduler({ service: B.service, active: () => B.attention.firesHere(), now: () => A.clock, log: () => {} }).start();
  await until(() => B.scripts.length === 1, 'B runs the script');
  assert.deepEqual(A.scripts, [], 'nothing ran on the main');
  assert.deepEqual([B.scripts[0].taskId, B.scripts[0].script, B.scripts[0].timeoutMs], [8, 'echo hi', 5 * 60 * 1000]);
  assert.match(B.scripts[0].title, /^Nightly · \d\d:\d\d$/);
  const started = await until(() => { const item = A.service.get(id); return item.script_runs.length ? item : null; }, 'the run is recorded on the main');
  assert.deepEqual(started.context.tagent, { task_id: '8', terminal_id: 'b-run-1', instance: B.instanceId }, '"Open terminal" opens B\'s terminal');
  assert.equal(started.script_runs[0].instance, B.instanceId);
  assert.equal(A.db.prepare('SELECT outcome, terminal_id FROM attention_runs WHERE item_id = ?').get(id).outcome, 'running');
  // Run now while it runs: refused, as for a local run.
  assert.equal((await A.page('POST', `/${id}/run-now`)).status, 409);

  // It ends on B: the main records the exit and the log.
  B.scripts[0].onEnd({ outcome: 'exit', exit: 0, duration_ms: 1200, terminal_id: 'b-run-1', log: { log: 'hi\n', truncated: false, bytes: 3 } });
  const ended = await until(() => { const run = A.db.prepare('SELECT * FROM attention_runs WHERE item_id = ?').get(id); return run.outcome !== 'running' ? run : null; }, 'the end reaches the main');
  assert.deepEqual([ended.outcome, ended.exit_code, ended.summary, ended.log, ended.duration_ms], ['ok', 0, `Script exited 0 · B needs an update to run scripts without a terminal`, 'hi\n', 1200]);
  assert.equal(A.service.get(id).status, 'todo', 'a repeating task waits for its next time');

  // Run again: the earlier terminal goes on B, the new run starts there.
  const again = await A.page('POST', `/${id}/run-now`);
  assert.equal(again.status, 200);
  await until(() => B.scripts.length === 2, 'the second run starts on B');
  assert.deepEqual(B.removed, ['8:b-run-1']);
  B.scripts[1].onEnd({ outcome: 'exit', exit: 2, duration_ms: 50, terminal_id: 'b-run-2', log: { log: 'boom\n', truncated: false, bytes: 5 } });
  const failed = await until(() => { const item = A.service.get(id); return item.status === 'waiting_user' ? item : null; }, 'a failed run needs the person');
  assert.match(failed.attention_reason, /^Script failed \(exit 2\) at \d\d:\d\d$/);
  assert.deepEqual(failed.context.tagent, { task_id: '8', terminal_id: 'b-run-2', instance: B.instanceId });

  // The text of the script edited on the main's page (its form sends no engine): it still runs on B.
  const edited = await A.page('PATCH', `/${id}`, { then_action: { kind: 'script', task_id: '8', script: 'echo bye', timeout_min: 5 } });
  assert.equal(edited.body.then_action.instance, B.instanceId);
  assert.deepEqual(A.scripts, []);
});

test('a script for a task of an engine with background runs: the engine answers a run id, the main records it with no terminal, polls by it and reads its end; the earlier terminals of an older version go once', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  // B is a new engine: it can run in the background (the fake of routes/terminal.js runBackgroundScript).
  B.sessions.runBackground = (taskId, options) => { const run = { taskId, ...options, run_id: `run_b${B.scripts.length + 1}` }; B.scripts.push(run); return { run_id: run.run_id }; };
  A.service.setSessions(A.sessions);
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  const made = await B.page('POST', '', { title: 'Every ten minutes', schedule: { kind: 'repeat', rule: { freq: 'minutes', interval: 10 } }, then_action: { kind: 'script', task_id: '8', script: 'echo hi', timeout_min: 5 } });
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.equal((await A.page('POST', `/${id}/run-now`)).status, 200);
  await until(() => B.scripts.length === 1, 'B runs the script');
  assert.deepEqual(A.scripts, [], 'nothing ran on the main');
  const started = await until(() => { const item = A.service.get(id); return item.script_runs.length ? item : null; }, 'the run is recorded on the main');
  assert.deepEqual(started.script_runs.map(entry => [entry.run_id, entry.terminal_id, entry.instance]), [['run_b1', undefined, B.instanceId]]);
  assert.equal((started.context || {}).tagent, undefined, 'no terminal to open');
  const open = A.db.prepare('SELECT outcome, terminal_id, run_id FROM attention_runs WHERE item_id = ?').get(id);
  assert.deepEqual(open, { outcome: 'running', terminal_id: null, run_id: 'run_b1' });
  assert.equal((await A.page('POST', `/${id}/run-now`)).status, 409, 'run now while it runs is refused');

  // It ends on B: the main polls by the run id (the poll of an id that B does not know would end it as lost).
  B.scripts[0].onEnd({ outcome: 'exit', exit: 0, duration_ms: 1200, run_id: 'run_b1', log: { log: 'hi\n', truncated: false, bytes: 3 } });
  const ended = await until(() => { const run = A.db.prepare('SELECT * FROM attention_runs WHERE item_id = ?').get(id); return run.outcome !== 'running' ? run : null; }, 'the end reaches the main');
  assert.deepEqual([ended.outcome, ended.exit_code, ended.summary, ended.log, ended.terminal_id, ended.run_id], ['ok', 0, 'Script exited 0', 'hi\n', null, 'run_b1']);
  assert.equal(A.service.get(id).status, 'todo');

  // A time limit: the record says it had no terminal; a signal names itself.
  await A.page('POST', `/${id}/run-now`);
  await until(() => B.scripts.length === 2, 'the second run starts on B');
  assert.deepEqual(B.removed, [], 'no terminal to remove');
  B.scripts[1].onEnd({ outcome: 'timeout', exit: null, duration_ms: 300000, run_id: 'run_b2', log: { log: 'waiting\n', truncated: false, bytes: 8 } });
  const stopped = await until(() => A.service.get(id).status === 'waiting_user' && A.db.prepare('SELECT * FROM attention_runs WHERE item_id = ? ORDER BY id DESC').get(id), 'the limit reaches the main');
  assert.equal(stopped.summary, 'Script stopped after 5 min \u00b7 it had no terminal; a script that waits for typed input ends at its time limit');
  assert.equal(stopped.outcome, 'stopped');
  assert.match(A.service.get(id).attention_reason, /^Script stopped after 5 min at \d\d:\d\d$/);
  assert.equal((A.service.get(id).context || {}).tagent, undefined);
  await A.page('POST', `/${id}/run-now`);
  await until(() => B.scripts.length === 3, 'the third run starts on B');
  B.scripts[2].onEnd({ outcome: 'ended', exit: null, signal: 'SIGKILL', duration_ms: 5, run_id: 'run_b3', log: null });
  const killed = await until(() => { const run = A.db.prepare('SELECT * FROM attention_runs WHERE item_id = ? ORDER BY id DESC').get(id); return run.outcome !== 'running' ? run : null; }, 'the signal reaches the main');
  assert.deepEqual([killed.outcome, killed.summary], ['stopped', 'Script stopped by SIGKILL']);
});

test('a script on another engine that cannot run says why: the engine is offline, the task is gone, the engine forgot the run, the main restarted', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  A.service.setSessions(A.sessions);
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  const make = async (title, taskId) => (await B.page('POST', '', { title, then_action: { kind: 'script', task_id: String(taskId), script: 'true' } })).body.id;
  const summaryOf = id => until(() => { const run = A.db.prepare('SELECT summary, outcome FROM attention_runs WHERE item_id = ? ORDER BY id DESC').get(id); return run && run.outcome !== 'running' ? run : null; }, `the run of ${id} ends`);

  setOnline(A, 'B', false);
  const offline = await make('Offline', 8);
  assert.equal((await A.page('POST', `/${offline}/run-now`)).status, 200);
  assert.deepEqual(await summaryOf(offline), { summary: 'Script did not start: B could not be reached', outcome: 'failed' });
  assert.match(A.service.get(offline).attention_reason, /^Script could not start at \d\d:\d\d$/);
  setOnline(A, 'B', true);

  B.missingTasks.add(9);
  const gone = await make('Gone', 9);
  await A.page('POST', `/${gone}/run-now`);
  assert.deepEqual(await summaryOf(gone), { summary: 'Script did not start: its task is not on B', outcome: 'failed' });

  // B restarts while the script runs: it no longer knows the run, which ends as stopped.
  const lost = await make('Lost', 8);
  await A.page('POST', `/${lost}/run-now`);
  await until(() => B.scripts.length === 1, 'B runs it');
  B.scriptHost = createScriptHost({ sessions: B.sessions });
  assert.deepEqual(await summaryOf(lost), { summary: `Script stopped: B no longer knows the run · B needs an update to run scripts without a terminal`, outcome: 'stopped' });
  assert.equal(A.service.get(lost).status, 'waiting_user');

  // The main restarts while a script runs on B: the run stays open and its end is read again.
  const kept = await make('Kept', 8);
  await A.page('POST', `/${kept}/run-now`);
  await until(() => B.scripts.length === 2 && A.service.get(kept).script_runs.length === 1, 'B runs the second one');
  const restarted = createAttentionService({ db: A.db, now: () => new Date(A.clock) });
  restarted.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  restarted.recoverScripts();
  assert.equal(A.db.prepare('SELECT outcome FROM attention_runs WHERE item_id = ?').get(kept).outcome, 'running', 'not ended by the restart');
  B.scripts[1].onEnd({ outcome: 'exit', exit: 0, duration_ms: 10, terminal_id: B.scripts[1].terminal_id, log: null });
  assert.deepEqual(await summaryOf(kept), { summary: `Script exited 0 · B needs an update to run scripts without a terminal`, outcome: 'ok' });
  assert.deepEqual(A.scripts, [], 'nothing ran on the main');
  assert.ok(A.logs.every(line => !line.includes('true')), 'no script text in the log');
});

test('actions saved before they named their engine get it at start: a handed-over task keeps its engine, any other one is this engine\'s', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  const insert = action => A.db.prepare("INSERT INTO attention_items (title, status, source, sort_order, then_action, created_at, updated_at) VALUES ('x', 'todo', 'manual', 1, ?, '2026-12-01', '2026-12-01')").run(JSON.stringify(action)).lastInsertRowid;
  const handed = insert({ kind: 'script', task_id: '8', script: 'x', timeout_min: 30 });
  const own = insert({ kind: 'script', task_id: '2', script: 'y', timeout_min: 30 });
  const prompt = insert({ kind: 'prompt', task_id: '2', terminal_id: 't', text: 'go' });
  const named = insert({ kind: 'script', task_id: '4', script: 'z', timeout_min: 30, instance: 'engine-other' });
  A.db.prepare('INSERT INTO attention_aliases (origin, old_id, item_id, at) VALUES (?, ?, ?, ?)').run(B.instanceId, 49, handed, '2026-12-04T00:00:00Z');
  assert.equal(A.transfer.tagActions(A.instanceId), 3);
  const instanceOf = id => JSON.parse(A.db.prepare('SELECT then_action FROM attention_items WHERE id = ?').get(id).then_action).instance;
  assert.deepEqual([instanceOf(handed), instanceOf(own), instanceOf(prompt), instanceOf(named)], [B.instanceId, A.instanceId, A.instanceId, 'engine-other']);
  assert.equal(A.transfer.tagActions(A.instanceId), 0, 'once');
  // A hand-over names the engine the script runs on.
  const own2 = B.db.prepare("INSERT INTO attention_items (title, status, source, sort_order, then_action, created_at, updated_at) VALUES ('s', 'todo', 'manual', 1, ?, '2026-12-01', '2026-12-01')").run(JSON.stringify({ kind: 'script', task_id: '8', script: 'x', timeout_min: 30 })).lastInsertRowid;
  const packed = B.transfer.batches([own2], B.instanceId).flatMap(batch => batch.items).find(item => item.title === 's');
  assert.equal(JSON.parse(packed.then_action).instance, B.instanceId);
});

test('a notifier hears a change once: on the main, never on the engine that sent it', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const heard = { A: [], B: [] };
  A.service.onChange(change => heard.A.push(change.kind));
  B.service.onChange(change => heard.B.push(change.kind));
  const made = await B.cli('POST', '', { title: 'Needs you', status: 'waiting_user' });
  await B.cli('PATCH', `/${made.body.id}`, { status: 'review' });
  assert.deepEqual(heard.A, ['created', 'updated']);
  assert.deepEqual(heard.B, [], 'B\'s own notifiers hear nothing');
});

test('the change feed: the engine that goes through the main sees its changes on its own stream', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const seen = [];
  const stop = B.attention.onChange(change => seen.push(change));
  await until(() => seen.some(change => change.kind === 'owners'), 'connected: the page reads again');
  A.service.create({ title: 'Made on the main' }, { actor: 'user', defaultSource: 'user' });
  await until(() => seen.some(change => change.kind === 'created' && change.item.title === 'Made on the main'), 'the change arrived');
  // The link goes away and comes back: the page is told to read again, both times.
  seen.length = 0;
  setOnline(B, 'A', false);
  await until(() => seen.some(change => change.kind === 'owners'), 'told the main is away');
  seen.length = 0;
  setOnline(B, 'A', true);
  await until(() => seen.some(change => change.kind === 'owners'), 'told it is back', 15000);
  stop();
});

test('while another engine is the main one, /v1/attention of this engine has no tasks and refuses changes', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  await B.page('POST', '', { title: 'On the main' });
  const token = [...B.linkByToken.keys()][0];
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const list = await (await fetch(`${B.base}/v1/attention`, { headers })).json();
  assert.deepEqual([list.items, list.main.name], [[], 'A']);
  const write = await fetch(`${B.base}/v1/attention`, { method: 'POST', headers, body: JSON.stringify({ title: 'x' }) });
  assert.deepEqual([write.status, (await write.json()).error], [409, 'ATTENTION_ON_MAIN']);
  const main = await (await fetch(`${A.base}/v1/attention`, { headers: { Authorization: `Bearer ${[...A.linkByToken.keys()][0]}` } })).json();
  assert.equal(main.items.length, 1);
});

test('switching the main: the old main hands its tasks to the new one with the same ids, and the old aliases follow', async t => {
  const { A, B, C } = await makeNetwork(t, ['A', 'B', 'C'], { links: [['A', 'B'], ['A', 'C'], ['B', 'C']] });
  // C had a task before; A is the main and takes it (new id on A).
  const cOld = C.service.create({ title: 'C before' }, { actor: 'user', defaultSource: 'user' });
  markEverywhere({ A, B, C }, 'A');
  await until(() => C.rows().length === 0, 'C moved its task to A');
  const a1 = A.service.create({ title: 'A one' }, { actor: 'user', defaultSource: 'user' });
  const ids = A.rows().map(row => [row.id, row.title]);
  assert.equal(ids.length, 2);

  // B becomes the main: A (now through) hands everything over, keeping the ids (B is empty), and aliases move too.
  markEverywhere({ A, B, C }, 'B');
  assert.deepEqual([A.attention.mode(), B.attention.mode(), C.attention.mode()], ['through', 'main', 'through']);
  await until(() => A.rows().length === 0, 'A handed its tasks over');
  assert.deepEqual(B.rows().map(row => [row.id, row.title]), ids, 'the ids are the same');
  // The old id of C's task still works through C: first to the alias on B.
  const viaC = await C.cli('GET', `/${cOld.id}`);
  assert.equal(viaC.body.item.title, 'C before');
  assert.equal((await A.page('GET', `/${a1.id}`)).body.item.title, 'A one');
  assert.equal(A.attention.firesHere(), false);
});

test('a company computer goes through the main like any other engine', async t => {
  const { A, W } = await makeNetwork(t, ['A', 'W'], { links: [['A', 'W']] });
  W.company = true;
  markEverywhere({ A, W }, 'A');
  assert.equal(W.attention.mode(), 'through');
  const made = await W.page('POST', '', { title: 'Office' });
  assert.deepEqual([A.rows().length, W.rows().length], [1, 0]);
  setOnline(W, 'A', false);
  assert.equal((await W.page('GET')).status, 503);
  assert.equal((await W.page('PATCH', `/${made.body.id}`, { notes: 'later' })).queued, '1');
  setOnline(W, 'A', true);
  await until(() => W.attention.status().pending.length === 0, 'delivered');
  assert.equal(A.rows()[0].notes, 'later');
});

test('an older main engine (no tasks on the main): no change, every engine keeps its own tasks', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], capabilities: { A: [HOME_CAPABILITY, mainEngineModule.CAPABILITY] } });
  B.service.create({ title: 'Mine' }, { actor: 'user', defaultSource: 'user' });
  markEverywhere({ A, B }, 'A');
  await B.home.reach({ needs: [CAPABILITY] });
  assert.equal(B.attention.mode(), 'none');
  assert.equal((await B.page('POST', '', { title: 'Still local' })).status, 201);
  assert.equal(B.rows().length, 2);
  assert.equal(B.attention.firesHere(), true);
  await B.attention.migrate();
  assert.equal(B.rows().length, 2, 'nothing moves to an older engine');
});

test('in-process writers (an access alert) go through the outbox while another engine is the main one', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const writer = B.attention.writer(B.service);
  const item = writer.create({ title: 'Check this sign-in', status: 'waiting_user' }, { actor: 'access', defaultSource: 'access' });
  assert.ok(item.id);
  await until(() => A.rows().length === 1 && B.attention.status().pending.length === 0, 'delivered');
  assert.equal(A.rows()[0].source, 'access');
  assert.deepEqual(B.rows(), []);
  writer.update(item.id, { status: 'done', result: 'It was me' }, { actor: 'access' });
  await until(() => A.rows()[0].status === 'done', 'updated through the provisional id');
});

test('the page\'s feed: the engines that take part are not read, and an offline main engine shows its line and the changes that wait', async t => {
  const { startAttentionFeed } = await import(path.join('file://', __dirname, '..', 'scripts', 'h5-shell', 'attention-feed.mjs'));
  globalThis.document = { addEventListener() {}, activeElement: null, visibilityState: 'visible' };
  t.after(() => { delete globalThis.document; });
  let state = { sources: [
    { key: 'local', label: 'This machine', name: 'B', listed: true, instanceId: 'engine-b', capabilities: null },
    { key: 'remote:1', label: 'A', name: 'A', listed: true, instanceId: 'engine-a', capabilities: ['attention:remote', 'attention:main'] },
    { key: 'remote:2', label: 'Old', name: 'Old', listed: true, instanceId: 'engine-old', capabilities: ['attention:remote'] },
  ] };
  const reads = [];
  let offline = false;
  const api = async (method, url) => {
    reads.push(url.split('?')[0]);
    if (url.includes('remote-servers')) return { items: [], host: 'old-host' };
    if (url.startsWith('/api/attention') && offline) throw Object.assign(new Error('offline'), { status: 503, data: { error: 'ATTENTION_MAIN_OFFLINE', message: 'A, the main engine, is offline. Tasks show again when it is back.', main: { name: 'A' }, pending: [{ at: 'x', kind: 'create', title: 'Waiting task' }] } });
    return { items: [{ id: 5, title: 'On the main', status: 'todo' }], host: 'b-host', instance_id: 'engine-a', main: { mode: 'through', name: 'A', online: true, pending: [] } };
  };
  const ui = { get: () => state, set: next => { state = { ...state, ...(typeof next === 'function' ? next(state) : next) }; }, subscribe() {}, actions: {}, notify() {}, notifyEvent() {} };
  class FakeEventSource { addEventListener() {} close() {} }
  const feed = startAttentionFeed(ui, { api, EventSourceImpl: FakeEventSource });
  t.after(() => feed.stop());
  await settle(60);
  assert.deepEqual(state.attention.engines.map(engine => engine.key), ['local', 'remote:2'], 'the engine that takes part is not read: its tasks are the main engine\'s');
  assert.ok(!reads.some(url => url.includes('remote-servers/1')), reads.join(', '));
  assert.deepEqual(state.attention.items.map(item => item.title), ['On the main']);
  assert.equal(state.attention.mainOffline, null);
  // The main engine goes away: the list fails with its words and the waiting changes are in the state.
  offline = true;
  await ui.actions.attentionReload();
  await settle(60);
  assert.equal(state.attention.mainOffline.message, 'A, the main engine, is offline. Tasks show again when it is back.');
  assert.deepEqual(state.attention.mainOffline.pending.map(entry => entry.title), ['Waiting task']);
  assert.equal(state.attention.items.length, 0);
  offline = false;
  await ui.actions.attentionReload();
  await settle(60);
  assert.equal(state.attention.mainOffline, null);
  assert.equal(state.attention.status, 'ready');
});

test('the page\'s feed in the Android app closes its streams a minute after the page is hidden, and connects again when it is shown', async t => {
  const { startAttentionFeed } = await import(path.join('file://', __dirname, '..', 'scripts', 'h5-shell', 'attention-feed.mjs'));
  const listeners = [];
  globalThis.document = { addEventListener(name, fn) { if (name === 'visibilitychange') listeners.push(fn); }, activeElement: null, visibilityState: 'visible' };
  t.after(() => { delete globalThis.document; });
  const show = state => { globalThis.document.visibilityState = state; for (const fn of listeners) fn(); };
  const run = async androidApp => {
    let state = { sources: [{ key: 'local', label: 'This machine', name: 'B', listed: true, instanceId: 'engine-b', capabilities: null }] };
    const api = async () => ({ items: [], host: 'b-host', instance_id: 'engine-b' });
    const ui = { get: () => state, set: next => { state = { ...state, ...(typeof next === 'function' ? next(state) : next) }; }, subscribe() {}, actions: {}, notify() {}, notifyEvent() {} };
    const opened = [];
    class FakeEventSource { constructor(url) { this.url = url; this.closed = false; opened.push(this); } addEventListener() {} close() { this.closed = true; } }
    listeners.length = 0;
    const feed = startAttentionFeed(ui, { api, EventSourceImpl: FakeEventSource, hiddenCloseMs: 40, androidApp });
    t.after(() => feed.stop());
    await settle(60);
    return opened;
  };
  // The app: hidden for less than the grace keeps the stream; hidden longer closes it; shown again opens a new one at once.
  const app = await run(true);
  assert.equal(app.length, 1);
  show('hidden');
  await settle(10);
  show('visible');
  await settle(80);
  assert.equal(app[0].closed, false, 'a short time hidden keeps the stream');
  assert.equal(app.length, 1);
  show('hidden');
  await settle(100);
  assert.equal(app[0].closed, true, 'closed after the grace');
  assert.equal(app.length, 1, 'nothing reconnects while hidden');
  show('visible');
  await settle(30);
  assert.equal(app.length, 2, 'connected again when shown');
  assert.equal(app[1].closed, false);
  // A browser keeps its stream however long the page is hidden (a hidden tab still plays a reminder's sound).
  globalThis.document.visibilityState = 'visible';
  const browser = await run(false);
  show('hidden');
  await settle(100);
  assert.equal(browser[0].closed, false);
  show('visible');
});

test('the macOS window\'s service: this machine\'s own while there is no main, the main engine\'s tasks while another engine is the main one', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  const none = B.attention.reader(B.service);
  const own = await none.create({ title: 'Own', status: 'todo' }, { actor: 'user', defaultSource: 'user' });
  assert.equal(B.rows().length, 1);
  assert.deepEqual((await none.list({ limit: 100, recentFinished: 5 })).map(item => item.title), ['Own']);
  B.service.remove(own.id, { actor: 'user' });
  markEverywhere({ A, B }, 'A');
  const window = B.attention.reader(B.service);
  const made = await window.create({ title: 'From the window', status: 'todo' }, { actor: 'user', defaultSource: 'user' });
  assert.deepEqual(B.rows(), [], 'stored on the main engine only');
  assert.equal(A.rows().length, 1);
  assert.deepEqual((await window.list({ limit: 100, recentFinished: 5 })).map(item => item.title), ['From the window']);
  await window.update(made.id, { status: 'done' }, { actor: 'user' });
  assert.equal(A.rows()[0].status, 'done');
  assert.equal((await window.get(made.id)).title, 'From the window');
  const seen = [];
  const stop = window.onChange(change => seen.push(change));
  await until(() => seen.some(change => change.kind === 'owners'), 'the feed connected');
  await window.remove(made.id, { actor: 'user' });
  assert.deepEqual(A.rows(), []);
  stop();
  setOnline(B, 'A', false);
  await assert.rejects(() => window.list({ limit: 10 }), error => error.statusCode === 503 && error.body.error === 'ATTENTION_MAIN_OFFLINE');
});

// "Schedule grants" in docs/design/attention-schedule-runs.md: the item is on the main engine, the script runs on another engine, and the grant is made on the
// engine that runs it. The page reads and changes it through the main, and a tcli refusal of the run comes back with the end of the run.
async function scriptNetwork(t, { grants = ['A', 'B'] } = {}) {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], grants });
  markEverywhere({ A, B }, 'A');
  A.service.setSessions(A.sessions);
  A.service.setRemotePrompts(remotePrompts({ serviceLinks: A.links, request: A.request, instance: () => A.instanceId, waitS: 1, retryMs: 20, now: () => A.clock }));
  return { A, B };
}
const scriptBody = (extra = {}) => ({ title: 'Nightly', schedule: { kind: 'repeat', rule: { freq: 'daily', time: '09:30' } }, then_action: { kind: 'script', task_id: '8', script: 'echo hi', timeout_min: 5, ...extra } });

test('a script on another engine gets its own grant there: made at save, read and changed through the main, refused calls come back with the end of the run', async t => {
  const { A, B } = await scriptNetwork(t);
  const made = await B.page('POST', '', scriptBody({ grant_scopes: ['oss'] }));
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.deepEqual(made.body.then_action.grant_scopes, ['oss']);
  const first = await until(() => B.grants.forItem(A.instanceId, id), 'the grant is made on B at save');
  assert.deepEqual([first.scopes, first.item_title, first.task_id, first.revoked_at], [['oss'], 'Nightly', 8, null]);
  assert.equal(A.grants.forItem(A.instanceId, id), null, 'nothing is made on the main');

  // The page of either engine reads it through the main; no token in it.
  for (const side of [A, B]) {
    const info = await side.page('GET', `/${id}/grant`);
    assert.equal(info.status, 200, JSON.stringify(info.body));
    assert.deepEqual([info.body.state, info.body.action, info.body.engine.local, info.body.engine.instance, info.body.grant.id, info.body.scopes], ['active', 'script', false, B.instanceId, first.id, ['oss']]);
    assert.equal(JSON.stringify(info.body).includes('tsg_'), false);
  }
  assert.equal((await A.cli('GET', `/${id}/grant`)).status, 200);

  // The run on B carries the grant, and the main hears the refusals with its end.
  const run = await A.page('POST', `/${id}/run-now`);
  assert.equal(run.status, 200);
  await until(() => B.scripts.length === 1, 'B runs the script');
  assert.equal(B.scripts[0].grantId, first.id);
  B.scripts[0].onEnd({
    outcome: 'exit', exit: 0, duration_ms: 20, terminal_id: 'b-run-1', log: { log: 'ok\n', truncated: false, bytes: 3 },
    refusals: [{ at: '2026-12-05T09:30:01.000Z', code: 'TCLI_GRANT_SCOPE', scope: 'browser', message: 'The scheduled task “Nightly” is not allowed to use browser' }],
  });
  const refused = await until(() => { const item = A.service.get(id); return item.status === 'waiting_user' ? item : null; }, 'a refused run needs the person');
  assert.match(refused.attention_reason, /^tcli was refused at \d\d:\d\d: The scheduled task “Nightly” is not allowed to use browser$/);
  const record = A.db.prepare('SELECT outcome, summary FROM attention_runs WHERE item_id = ? ORDER BY id DESC').get(id);
  assert.equal(record.outcome, 'failed');
  assert.match(record.summary, /tcli was refused at \d\d:\d\d/);

  // Revoke by the person (from B's page, through the main), then a new one.
  const revoked = await B.page('POST', `/${id}/grant/revoke`, {});
  assert.deepEqual([revoked.status, revoked.body.state, revoked.body.grant.revoked_reason], [200, 'revoked', 'Revoked by you']);
  assert.equal(B.grants.verify(B.grants.tokenFor(first.id)).error, 'GRANT_REVOKED');
  assert.ok(A.service.get(id) && (await A.page('GET', `/${id}`)).body.events.some(event => event.type === 'grant_revoked'));
  const second = await A.page('POST', `/${id}/grant/reissue`, {});
  assert.deepEqual([second.status, second.body.state, second.body.grant.id === first.id], [200, 'active', false]);

  // The script text changes: a new grant, the old one revoked.
  const edited = await A.page('PATCH', `/${id}`, { then_action: { kind: 'script', task_id: '8', script: 'echo bye', timeout_min: 5, grant_scopes: ['oss'] } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const third = await until(() => { const grant = B.grants.forItem(A.instanceId, id); return grant && grant.id !== second.body.grant.id && !grant.revoked_at ? grant : null; }, 'a new grant for the new text');
  assert.equal(B.grants.get(second.body.grant.id).revoked_reason, 'The script changed');

  // The script moves to a task of the main itself: B's grant ends ("moved"), the main makes its own.
  const moved = await A.page('PATCH', `/${id}`, { then_action: { kind: 'script', task_id: '3', script: 'echo bye', timeout_min: 5, instance: A.instanceId } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  await until(() => B.grants.get(third.id).revoked_at, 'B revokes its grant');
  assert.equal(B.grants.get(third.id).revoked_reason, 'The script moved to another engine');
  assert.ok(A.grants.forItem(A.instanceId, id) && !A.grants.forItem(A.instanceId, id).revoked_at, 'the main holds the grant now');

  // The action becomes a prompt: the script's grant ends ("changed"), and a prompt has none.
  const back = await A.page('PATCH', `/${id}`, { then_action: { kind: 'prompt', task_id: '7', terminal_id: 'term-1', text: 'hi' } });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(A.grants.forItem(A.instanceId, id).revoked_reason, 'The action changed');
  const info = await A.page('GET', `/${id}/grant`);
  assert.deepEqual([info.body.state, info.body.uses_session], ['none', true]);
  assert.equal((await A.page('POST', `/${id}/grant/revoke`, {})).status, 409);
});

test('deleting the task or removing the script revokes the grant on the engine that runs it; a prompt has no grant', async t => {
  const { A, B } = await scriptNetwork(t);
  const one = (await B.page('POST', '', scriptBody())).body.id;
  const two = (await B.page('POST', '', { ...scriptBody(), title: 'Second' })).body.id;
  const g1 = await until(() => B.grants.forItem(A.instanceId, one), 'grant one');
  const g2 = await until(() => B.grants.forItem(A.instanceId, two), 'grant two');
  assert.deepEqual(g1.scopes, ['browser', 'oss', 'notify', 'mindmap']);
  assert.equal((await B.page('DELETE', `/${one}`)).status, 204);
  await until(() => B.grants.get(g1.id).revoked_at, 'the delete reaches B');
  assert.equal(B.grants.get(g1.id).revoked_reason, 'The scheduled task was deleted');
  assert.equal((await B.page('PATCH', `/${two}`, { then_action: null, schedule: null })).status, 200);
  await until(() => B.grants.get(g2.id).revoked_at, 'the removal reaches B');
  assert.equal(B.grants.get(g2.id).revoked_reason, 'The script was removed');
  const prompt = (await A.page('POST', '', { title: 'Ask', schedule: { kind: 'once', at: '2026-12-06T10:00' }, then_action: { kind: 'prompt', task_id: '7', terminal_id: 'term-1', text: 'hi' } })).body.id;
  const info = await A.page('GET', `/${prompt}/grant`);
  assert.deepEqual([info.status, info.body.state, info.body.action, info.body.uses_session], [200, 'none', 'prompt', true]);
  assert.equal((await A.page('POST', `/${prompt}/grant/revoke`, {})).status, 409);
});

test('an agent of the main engine may set a script of its own engine; not one of another engine, and a linked engine\'s terminal may not at all', async t => {
  const { A, B } = await scriptNetwork(t);
  const own = await A.agent('POST', '', scriptBody());
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(own.body.then_action.instance, A.instanceId);
  const forwarded = await B.agent('POST', '', { ...scriptBody(), title: 'From B' });
  assert.deepEqual([forwarded.status, forwarded.body.error], [403, 'SCRIPT_NEEDS_PERSON']);
  const theirs = (await B.page('POST', '', { ...scriptBody(), title: 'Runs on B' })).body.id;
  for (const [method, route, body] of [['POST', `/${theirs}/run-now`, {}], ['PATCH', `/${theirs}`, { then_action: { kind: 'script', task_id: '8', script: 'echo no' } }]]) {
    const refused = await A.agent(method, route, body);
    assert.deepEqual([refused.status, refused.body.error], [403, 'SCRIPT_NEEDS_PERSON'], route);
  }
});

test('an agent token cannot revoke or reissue a grant; the engine API of grants needs the link', async t => {
  const { A, B } = await scriptNetwork(t);
  const id = (await B.page('POST', '', scriptBody())).body.id;
  await until(() => B.grants.forItem(A.instanceId, id), 'the grant');
  for (const verb of ['revoke', 'reissue']) {
    const refused = await A.agent('POST', `/${id}/grant/${verb}`, {});
    assert.deepEqual([refused.status, refused.body.error], [403, 'SCRIPT_NEEDS_PERSON'], verb);
  }
  assert.equal(B.grants.forItem(A.instanceId, id).revoked_at, null);
  const bare = await fetch(`${B.base}/v1/attention/schedule-grants?owner=${A.instanceId}&item=${id}`);
  assert.equal(bare.status, 401);
});

test('an engine without the grant routes runs the script without a grant and says so on the page', async t => {
  const { A, B } = await scriptNetwork(t, { grants: ['A'] });
  const made = await B.page('POST', '', scriptBody());
  const id = made.body.id;
  assert.equal(made.status, 201);
  const run = await A.page('POST', `/${id}/run-now`);
  assert.equal(run.status, 200);
  await until(() => B.scripts.length === 1, 'B runs the script without a grant');
  assert.equal(B.scripts[0].grantId, undefined);
  const info = await A.page('GET', `/${id}/grant`);
  assert.deepEqual([info.status, info.body.state, info.body.engine.name], [200, 'unsupported', 'B']);
  const revoke = await A.page('POST', `/${id}/grant/revoke`, {});
  assert.deepEqual([revoke.status, revoke.body.error], [409, 'GRANT_ENGINE_OLD']);
  assert.match(revoke.body.message, /needs an update to give this script its own permissions/);
});

test('an engine that is offline: the grant of its script cannot be read or changed, and a script started before is not lost', async t => {
  const { A, B } = await scriptNetwork(t);
  const id = (await B.page('POST', '', scriptBody())).body.id;
  const grant = await until(() => B.grants.forItem(A.instanceId, id), 'the grant');
  setOnline(A, 'B', false);
  const info = await A.page('GET', `/${id}/grant`);
  assert.deepEqual([info.status, info.body.state], [200, 'offline']);
  const revoke = await A.page('POST', `/${id}/grant/revoke`, {});
  assert.deepEqual([revoke.status, revoke.body.error], [409, 'GRANT_ENGINE_OFFLINE']);
  assert.equal(B.grants.get(grant.id).revoked_at, null);
  setOnline(A, 'B', true);
  assert.equal((await A.page('GET', `/${id}/grant`)).body.state, 'active');
});

test('commands through the main: the task, its instructions, join and split live on the main engine', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const port = createItemsPort({ service: B.service, main: () => B.attention, instance: () => B.instanceId });
  const command = { tag: null, via: 'text', auto: true, sent_at: null, text: 'One' };
  const context = { assignee: 'as_00000001', tagent: { task_id: '7', terminal_id: 'term-1', instance: B.instanceId }, command };
  const first = await port.create({ title: 'First', status: 'working', context });
  const second = await port.create({ title: 'Second', status: 'done', context });
  assert.deepEqual(B.rows(), [], 'B stores nothing');

  const added = await port.addInstruction(second.id, { text: 'More', via: 'text', assignee: 'as_00000001' });
  assert.equal(added.item.status, 'working');
  await port.setInstructionSent(second.id, added.event, '2026-12-05T09:00:00.000Z');
  assert.equal(A.service.events(second.id).find(event => event.id === added.event).data.sent_at, '2026-12-05T09:00:00.000Z');
  await port.removeInstruction(second.id, added.event, added.undo);
  assert.equal(A.service.get(second.id).status, 'done');

  const joined = await port.join(first.id, second.id, 'user');
  assert.equal(joined.item.id, second.id);
  assert.equal(A.service.get(first.id), null);
  const split = await port.split(second.id, joined.event, 'user');
  assert.equal(split.item.context.command.auto, false);
  await assert.rejects(port.join(split.item.id, 999999, 'user'), { code: 'ITEM_NOT_FOUND', statusCode: 404 });

  // The page's own join on B goes through too.
  const page = await B.page('POST', `/${split.item.id}/join`, { into: second.id });
  assert.equal(page.status, 200);
  assert.equal(A.service.get(split.item.id), null);
  assert.deepEqual(B.rows(), []);
  for (const [method, route] of [['POST', '/attention-home/5/join'], ['POST', '/attention-home/5/split'], ['POST', '/attention-home/5/instructions'], ['POST', '/attention-home/5/instructions/3'], ['POST', '/attention-home/5/instructions/3/remove']]) {
    assert.equal(allowsHomeRequest(method, route), true, route);
  }
});
