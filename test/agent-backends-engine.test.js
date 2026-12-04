// Agent backends across engines (docs/design/agent-backends.md, section 1.4 and 1.5): the Engine API lists the three capabilities and has the two switch
// routes; the Client's proxy refuses a pair or a switch on an Engine without the capability before anything is sent, forwards `backend` and `force` only,
// and passes the Engine's code, message, reason and state on. The terminal functions are replaced by fakes; the routes are the real ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-backends-engine-')));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'agent-backends-engine-test-secret-agent-backends';
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports(req, res, next) { req.session = { user: { login: 'owner', work_dir: path.join(root, 'tasks') } }; next(); },
};

const express = require('express');
const db = require('../db');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');
const engineTasks = require('../services/engine-tasks');
const terminal = require('../routes/terminal');
const { CAPABILITIES } = require('../lib/agent-backends');

const servers = [];
const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); servers.push(server); });
const ALL = ['tasks:read', 'tasks:write', 'terminal:multiple', ...CAPABILITIES];
const hits = { full: [], old: [], partial: [] };
let engine, proxy, auth, fullId, oldId, partialId, task;
const original = { terminalBackends: terminal.terminalBackends, switchBackend: terminal.switchBackend };
const calls = [];

// A fake Engine: its capabilities, its terminals, and what a create or a switch answers.
function fakeEngine(name, capabilities) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { hits[name].push(`${req.method} ${req.url}`); next(); });
  app.get('/v1/info', (req, res) => res.json({ capabilities }));
  app.get('/v1/tasks/:id/terminals', (req, res) => res.json([{ terminal_id: 'c1', agent: 'claude' }, { terminal_id: 'p1', agent: 'plain' }]));
  app.post('/v1/tasks/:id/terminals', (req, res) => {
    if (req.body.backend === 'glm' && req.body.agent === 'claude' && req.body.title === 'nokey') {
      return res.status(409).json({ error: 'GLM_KEY_MISSING', message: 'No GLM API key is saved. Set it in Settings, Agent backends, then try again.', secret: 'must not pass' });
    }
    return res.status(201).json({ terminal_id: 'new', agent: req.body.agent, backend: req.body.backend, got: req.body });
  });
  app.get('/v1/tasks/:id/terminals/:tid/backends', (req, res) => res.json({ agent: 'claude', current: null, options: [] }));
  app.post('/v1/tasks/:id/terminals/:tid/backend', (req, res) => {
    const { backend } = req.body;
    if (backend === 'glm') return res.status(409).json({ error: 'AGENT_BUSY', state: 'running', message: 'The agent is working. Switching stops the current turn.', extra: 'x' });
    if (backend === 'deepseek') return res.status(409).json({ error: 'BACKEND_UNAVAILABLE', reason: 'NO_BINARY', message: 'The program is missing for DeepSeek.' });
    return res.json({ terminal_id: req.params.tid, agent: 'claude', backend: backend || null, changed: true, resumed: true, got: req.body });
  });
  return listen(app);
}

test.before(async () => {
  const engineApp = express();
  engineApp.use(express.json());
  engineApp.use('/v1', require('../routes/engine-v1'));
  engine = await listen(engineApp);
  const token = createAccessToken(db, { principalId: 'owner' }).token;
  auth = { Authorization: `Bearer ${token}` };
  task = engineTasks.createTask('owner', { title: 'backends engine' });

  const remote = base => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', base, base, encryptToken(token, process.env.SESSION_SECRET)).lastInsertRowid;
  fullId = remote(await fakeEngine('full', ALL));
  // An Engine from before this feature: it has Claude on DeepSeek only (and none of the rest).
  oldId = remote(await fakeEngine('old', ['tasks:read', 'terminal:claude-backend']));
  // An Engine with the pairs but without the switch.
  partialId = remote(await fakeEngine('partial', ALL.filter(name => name !== 'terminal:backend-switch' && name !== 'terminal:backend:claude:glm')));
  const proxyApp = express();
  proxyApp.use(express.json());
  proxyApp.use('/api/remote-servers', require('../routes/remote-servers'));
  proxy = await listen(proxyApp);

  terminal.terminalBackends = (taskId, terminalId) => { calls.push(['backends', taskId, terminalId]); return { agent: 'claude', current: 'glm', options: [] }; };
  terminal.switchBackend = (taskId, terminalId, body) => {
    calls.push(['switch', taskId, terminalId, body]);
    if (body.backend === 'glm') throw Object.assign(new Error('GLM_KEY_MISSING'), { statusCode: 409, detail: 'No GLM API key is saved.' });
    if (body.backend === 'deepseek') throw Object.assign(new Error('BACKEND_UNAVAILABLE'), { statusCode: 409, reason: 'NO_BINARY', detail: 'The program is missing.' });
    if (body.backend === 'official') throw Object.assign(new Error('AGENT_BUSY'), { statusCode: 409, state: 'waiting', detail: 'The agent is working.' });
    if (body.backend === 'bad') throw Object.assign(new Error('not a code: /secret/path'), { statusCode: 500 });
    return { terminal_id: terminalId, agent: 'claude', backend: null, changed: true, resumed: false };
  };
});

test.after(async () => {
  terminal.terminalBackends = original.terminalBackends;
  terminal.switchBackend = original.switchBackend;
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function call(method, url, body, headers = {}) {
  const response = await fetch(url, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: parsed, headers: response.headers };
}
const viaProxy = (id, suffix) => `${proxy}/api/remote-servers/${id}/tasks/${task.id}${suffix}`;

test('the Engine API lists the three capabilities and none for Codex or OpenCode', async () => {
  const info = await call('GET', `${engine}/v1/info`, undefined, auth);
  for (const name of ['terminal:claude-backend', 'terminal:backend:claude:glm', 'terminal:backend-switch', 'terminal:fork']) {
    assert.ok(info.body.capabilities.includes(name), name);
  }
  assert.equal(info.body.capabilities.length, new Set(info.body.capabilities).size, 'no capability twice');
  assert.deepEqual(info.body.capabilities.filter(name => /codex/i.test(name)), [], 'no Codex capability');
  assert.deepEqual(info.body.capabilities.filter(name => /opencode/i.test(name)), [], 'no OpenCode capability');
});

test('the Engine routes call the terminal functions and answer with the codes of the contract', async () => {
  const base = `${engine}/v1/tasks/${task.id}/terminals/t1`;
  const options = await call('GET', `${base}/backends`, undefined, auth);
  assert.equal(options.status, 200);
  assert.equal(options.headers.get('cache-control'), 'no-store');
  assert.equal(options.body.current, 'glm');
  assert.deepEqual(calls.pop(), ['backends', task.id, 't1']);

  const ok = await call('POST', `${base}/backend`, { backend: null }, auth);
  assert.deepEqual(ok, { ...ok, status: 200, body: { terminal_id: 't1', agent: 'claude', backend: null, changed: true, resumed: false } });
  assert.deepEqual(calls.pop(), ['switch', task.id, 't1', { backend: null }]);

  const missing = await call('POST', `${base}/backend`, { backend: 'glm' }, auth);
  assert.deepEqual([missing.status, missing.body], [409, { error: 'GLM_KEY_MISSING', message: 'No GLM API key is saved.' }]);
  const unavailable = await call('POST', `${base}/backend`, { backend: 'deepseek' }, auth);
  assert.deepEqual([unavailable.status, unavailable.body], [409, { error: 'BACKEND_UNAVAILABLE', reason: 'NO_BINARY', message: 'The program is missing.' }]);
  const busy = await call('POST', `${base}/backend`, { backend: 'official' }, auth);
  assert.deepEqual([busy.status, busy.body], [409, { error: 'AGENT_BUSY', state: 'waiting', message: 'The agent is working.' }]);
  const odd = await call('POST', `${base}/backend`, { backend: 'bad' }, auth);
  assert.deepEqual([odd.status, odd.body], [500, { error: 'BACKEND_SWITCH_FAILED' }], 'a message that is no code is not passed on');

  assert.equal((await call('GET', `${engine}/v1/tasks/nope/terminals/t1/backends`, undefined, auth)).status, 404);
  assert.equal((await call('POST', `${base}/backend`, { backend: null })).status, 401, 'needs the Engine token');
});

test('the proxy refuses each pair on an Engine without its capability, before anything is created', async () => {
  const pairs = [
    [{ agent: 'claude', backend: 'glm' }, 'BACKEND_UNSUPPORTED'],
  ];
  for (const [body, error] of pairs) {
    hits.old.length = 0;
    assert.deepEqual(await call('POST', viaProxy(oldId, '/terminals'), body).then(r => [r.status, r.body]), [501, { error }], JSON.stringify(body));
    assert.deepEqual(hits.old, ['GET /v1/info'], 'only the capability was asked');
  }
  // Claude on DeepSeek keeps its own code; a backend without an agent is a Claude terminal.
  const noCapability = await fakeEngine('old', ['tasks:read']);
  const bare = db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', noCapability, noCapability, encryptToken(auth.Authorization.slice(7), process.env.SESSION_SECRET)).lastInsertRowid;
  assert.deepEqual(await call('POST', viaProxy(bare, '/terminals'), { agent: 'claude', backend: 'deepseek' }).then(r => [r.status, r.body]), [501, { error: 'CLAUDE_BACKEND_UNSUPPORTED' }]);
  assert.deepEqual(await call('POST', viaProxy(bare, '/terminals'), { backend: 'deepseek' }).then(r => [r.status, r.body]), [501, { error: 'CLAUDE_BACKEND_UNSUPPORTED' }]);
  // The partial Engine has Claude on DeepSeek, not Claude on GLM.
  assert.equal((await call('POST', viaProxy(partialId, '/terminals'), { agent: 'claude', backend: 'deepseek' })).status, 201);
  assert.deepEqual(await call('POST', viaProxy(partialId, '/terminals'), { agent: 'claude', backend: 'glm' }).then(r => [r.status, r.body]), [501, { error: 'BACKEND_UNSUPPORTED' }]);
});

test('the proxy forwards a create with a backend to an Engine that has the pair, and passes a refusal with its message', async () => {
  const made = await call('POST', viaProxy(fullId, '/terminals'), { agent: 'claude', backend: 'glm', title: 'x', junk: 1 });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.got, { agent: 'claude', backend: 'glm', title: 'x' });
  // Official and no backend are no backend: no capability is asked.
  hits.old.length = 0;
  assert.equal((await call('POST', viaProxy(oldId, '/terminals'), { title: 'plain' })).status, 201);
  assert.equal((await call('POST', viaProxy(oldId, '/terminals'), { agent: 'claude', backend: 'official' })).status, 201);
  assert.deepEqual(hits.old, ['POST /v1/tasks/' + task.id + '/terminals', 'POST /v1/tasks/' + task.id + '/terminals']);
  const refused = await call('POST', viaProxy(fullId, '/terminals'), { agent: 'claude', backend: 'glm', title: 'nokey' });
  assert.deepEqual([refused.status, refused.body], [409, { error: 'GLM_KEY_MISSING', message: 'No GLM API key is saved. Set it in Settings, Agent backends, then try again.' }]);
});

test('the two switch routes need terminal:backend-switch: 501 before anything is sent', async () => {
  for (const id of [oldId, partialId]) {
    hits.old.length = 0; hits.partial.length = 0;
    const options = await call('GET', viaProxy(id, '/terminals/c1/backends'));
    assert.deepEqual([options.status, options.body], [501, { error: 'BACKEND_SWITCH_UNSUPPORTED' }]);
    const run = await call('POST', viaProxy(id, '/terminals/c1/backend'), { backend: 'glm', force: true });
    assert.deepEqual([run.status, run.body], [501, { error: 'BACKEND_SWITCH_UNSUPPORTED' }]);
    assert.deepEqual([...hits.old, ...hits.partial].filter(line => !line.startsWith('GET /v1/info')), [], 'nothing but the capability read');
  }
});

test('the proxy forwards the options and the switch, with backend and force only', async () => {
  const options = await call('GET', viaProxy(fullId, '/terminals/c1/backends'));
  assert.equal(options.status, 200);
  assert.equal(options.headers.get('cache-control'), 'no-store');
  const official = await call('POST', viaProxy(fullId, '/terminals/c1/backend'), { backend: null, force: true, other: 'x', work_dir: '/etc' });
  assert.equal(official.status, 200);
  assert.deepEqual(official.body.got, { backend: null, force: true });
  const plain = await call('POST', viaProxy(fullId, '/terminals/c1/backend'), { backend: 'official' });
  assert.deepEqual(plain.body.got, { backend: 'official' });
});

test('the proxy passes the Engine code, message, reason and state, and nothing else', async () => {
  const busy = await call('POST', viaProxy(fullId, '/terminals/c1/backend'), { backend: 'glm' });
  assert.deepEqual([busy.status, busy.body], [409, { error: 'AGENT_BUSY', state: 'running', message: 'The agent is working. Switching stops the current turn.' }]);
  const unavailable = await call('POST', viaProxy(fullId, '/terminals/c1/backend'), { backend: 'deepseek' });
  assert.deepEqual([unavailable.status, unavailable.body], [409, { error: 'BACKEND_UNAVAILABLE', reason: 'NO_BINARY', message: 'The program is missing for DeepSeek.' }]);
});

test('a switch to a provider also needs the pair of the terminal; a switch to Official does not', async () => {
  // The partial Engine lacks the switch; build one that has it but not Claude on GLM.
  const url = await fakeEngine('partial', ALL.filter(name => name !== 'terminal:backend:claude:glm'));
  const row = db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', url, url, encryptToken(auth.Authorization.slice(7), process.env.SESSION_SECRET)).lastInsertRowid;
  assert.deepEqual(await call('POST', viaProxy(row, '/terminals/c1/backend'), { backend: 'glm' }).then(r => [r.status, r.body]), [501, { error: 'BACKEND_UNSUPPORTED' }]);
  assert.equal((await call('POST', viaProxy(row, '/terminals/c1/backend'), { backend: 'deepseek' })).status, 409, 'Claude on DeepSeek is there: the Engine answered');
  assert.equal((await call('POST', viaProxy(row, '/terminals/c1/backend'), { backend: null })).status, 200);
});

test('a fork needs terminal:fork: 501 FORK_UNSUPPORTED before anything is made, and only fork_from is forwarded', async () => {
  hits.old.length = 0;
  const refused = await call('POST', viaProxy(oldId, '/terminals'), { agent: 'claude', backend: 'deepseek', fork_from: 'c1' });
  assert.deepEqual([refused.status, refused.body], [501, { error: 'FORK_UNSUPPORTED' }]);
  assert.deepEqual(hits.old.filter(line => !line.startsWith('GET /v1/info')), [], 'nothing but the capability read');
  const forked = await call('POST', viaProxy(fullId, '/terminals'), { agent: 'claude', backend: 'deepseek', fork_from: 'c1', work_dir: '/etc', other: 1 });
  assert.equal(forked.status, 201);
  assert.deepEqual(forked.body.got, { agent: 'claude', backend: 'deepseek', fork_from: 'c1' });
});
