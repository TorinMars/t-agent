// Claude backends across engines (docs/design/claude-backends.md): the Engine API advertises `terminal:claude-backend`, makes a Claude terminal on DeepSeek,
// answers 409 DEEPSEEK_KEY_MISSING with a message and 400 INVALID_BACKEND, and names the backend in the listings; the Client's remote proxy refuses
// a backend terminal on an older Engine (501 CLAUDE_BACKEND_UNSUPPORTED) before anything is created, so Anthropic's Claude is never started by mistake.
// The routes are the real ones; no shell is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-backend-engine-')));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'claude-backend-engine-test-secret-claude-backend';
process.env.HOME = path.join(root, 'home');
delete process.env.CLAUDE_CONFIG_DIR; // the managed Claude home is <home>/.config/t-agent/claude here
const workRoot = path.join(root, 'tasks');
fs.mkdirSync(workRoot, { recursive: true });

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports(req, res, next) { req.session = { user: { login: 'owner', work_dir: workRoot } }; next(); },
};

const express = require('express');
const db = require('../db');
const config = require('../config');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');
const engineTasks = require('../services/engine-tasks');
const { sessionFiles } = require('../lib/agent-sessions');
const { createClaudeBackends } = require('../services/claude-backends');

const KEY = 'sk-test-deepseek-ENGINE-KEY-55aa';
// The settings service of the agent backends (package A) is not on this branch: a stand-in over the older DeepSeek store, read through the terminal's lazy getter.
require('../services/agent-backends').createAgentBackends = () => ({
  resolve(owner, backend) {
    const found = createClaudeBackends({ db: require('../db'), sessionSecret: require('../config').sessionSecret }).resolve(owner, backend);
    return found && { apiKey: found.apiKey, keySource: found.keySource, region: '', claudeModel: found.model, claudeSmallModel: found.smallModel, codexModel: '' };
  },
});
const servers = [];
const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); servers.push(server); });
let local, engine, proxy, auth, remoteId, oldRemoteId;
const oldEngineHits = [];
const claudeRows = () => db.prepare("SELECT COUNT(*) AS n FROM task_terminals WHERE agent = 'claude'").get().n;

test.before(async () => {
  const localApp = express();
  localApp.use(express.json());
  localApp.use('/api/tasks', require('../routes/tasks'));
  local = await listen(localApp);

  const engineApp = express();
  engineApp.use(express.json());
  engineApp.use('/v1', require('../routes/engine-v1'));
  engine = await listen(engineApp);
  const token = createAccessToken(db, { principalId: 'owner' }).token;
  auth = { Authorization: `Bearer ${token}` };

  // An Engine from before Claude backends: no capability, and it would ignore `backend` and start Anthropic's Claude.
  const oldApp = express();
  oldApp.use(express.json());
  oldApp.use((req, res, next) => { oldEngineHits.push(`${req.method} ${req.url}`); next(); });
  oldApp.get('/v1/info', (req, res) => res.json({ capabilities: ['tasks:read', 'tasks:write', 'terminal:multiple', 'terminal:opencode'] }));
  oldApp.post('/v1/tasks/:id/terminals', (req, res) => res.status(201).json({ terminal_id: 'x', title: 'Claude 2', agent: 'claude' }));
  const old = await listen(oldApp);

  const remote = base => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', base, base, encryptToken(token, process.env.SESSION_SECRET)).lastInsertRowid;
  remoteId = remote(engine);
  oldRemoteId = remote(old);
  const proxyApp = express();
  proxyApp.use(express.json());
  proxyApp.use('/api/remote-servers', require('../routes/remote-servers'));
  proxy = await listen(proxyApp);
});

test.after(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function call(method, url, body, headers = {}) {
  const response = await fetch(url, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: parsed };
}

test('the Engine API advertises terminal:claude-backend and answers the create with the codes of the contract', async () => {
  const info = await call('GET', `${engine}/v1/info`, undefined, auth);
  assert.ok(info.body.capabilities.includes('terminal:claude-backend'));
  const task = engineTasks.createTask('owner', { title: 'engine backend' });
  const before = claudeRows();
  const missing = await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'claude', backend: 'deepseek' }, auth);
  assert.equal(missing.status, 409);
  assert.equal(missing.body.error, 'DEEPSEEK_KEY_MISSING');
  assert.match(missing.body.message, /Settings, Claude backends/);
  assert.deepEqual(await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'claude', backend: 'gpt' }, auth), { status: 400, body: { error: 'INVALID_BACKEND' } });
  assert.deepEqual(await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'opencode', backend: 'deepseek' }, auth), { status: 400, body: { error: 'INVALID_BACKEND' } });
  assert.equal(claudeRows(), before, 'nothing was made');

  createClaudeBackends({ db, sessionSecret: config.sessionSecret }).save('owner', { api_key: KEY });
  const made = await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'claude', backend: 'deepseek' }, auth);
  assert.equal(made.status, 201);
  assert.equal(made.body.backend, 'deepseek');
  assert.equal(JSON.stringify(made.body).includes(KEY), false);
  const listed = (await call('GET', `${engine}/v1/tasks/${task.id}/terminals`, undefined, auth)).body.find(row => row.terminal_id === made.body.terminal_id);
  assert.equal(listed.backend, 'deepseek');
  const viaLocal = (await call('GET', `${local}/api/tasks/${task.id}/terminals`)).body.find(row => row.terminal_id === made.body.terminal_id);
  assert.equal(viaLocal.backend, 'deepseek', 'the page of this machine lists it the same');
  const plain = await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'claude' }, auth);
  assert.equal(plain.body.backend, undefined, 'the default stays Anthropic');
});

test('the listing of Claude sessions names the backend a session ran on, so a resume asks for the same one', async () => {
  const task = engineTasks.createTask('owner', { title: 'session backends' });
  const made = await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'claude', backend: 'deepseek' }, auth);
  assert.equal(made.status, 201);
  const sessionId = db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(made.body.terminal_id).agent_session_id;
  const folder = path.join(process.env.HOME, '.config', 't-agent', 'claude', 'projects', task.work_dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\n`);
  const other = 'bbbbbbbb-1111-2222-3333-444444444444';
  fs.writeFileSync(path.join(folder, `${other}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'by hand' } })}\n`);
  sessionFiles.clear();
  const listed = (await call('GET', `${engine}/v1/tasks/${task.id}/agent-sessions?agent=claude`, undefined, auth)).body;
  assert.equal(listed.find(entry => entry.id === sessionId).backend, 'deepseek');
  assert.equal(listed.find(entry => entry.id === other).backend, undefined);
  // A resume on another backend (here Official) is accepted: moving a session is allowed now ("Resuming an earlier session" in docs/design/agent-backends.md).
  assert.equal((await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'claude', session_id: sessionId }, auth)).status, 201);
  assert.equal((await call('POST', `${engine}/v1/tasks/${task.id}/terminals`, { agent: 'claude', session_id: sessionId, backend: 'deepseek' }, auth)).status, 201);

  // A session whose terminal row is gone still says deepseek when its answers name a DeepSeek model (the transcript is all that is left); a row that
  // recorded Anthropic for the session decides over the transcript.
  const answer = model => `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', model, content: [] } })}\n`;
  const orphan = 'cccccccc-1111-2222-3333-444444444444';
  const anthropic = 'dddddddd-1111-2222-3333-444444444444';
  fs.writeFileSync(path.join(folder, `${orphan}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'ran on deepseek' } })}\n${answer('deepseek-flash')}`);
  fs.writeFileSync(path.join(folder, `${anthropic}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'row says anthropic' } })}\n${answer('deepseek-flash')}`);
  db.prepare("INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, backend) VALUES (?, 'row-anthropic', 'Claude', 'claude', ?, NULL)").run(task.id, anthropic);
  sessionFiles.clear();
  const again = (await call('GET', `${engine}/v1/tasks/${task.id}/agent-sessions?agent=claude`, undefined, auth)).body;
  assert.equal(again.find(entry => entry.id === orphan).backend, 'deepseek', 'no terminal row: the transcript says where it ran');
  assert.equal(again.find(entry => entry.id === anthropic).backend, undefined, 'a row that recorded Anthropic decides over the transcript');
});

test('the proxy forwards the backend to an Engine that has it and refuses an older one without making anything', async () => {
  const task = engineTasks.createTask('owner', { title: 'proxy backend' });
  const made = await call('POST', `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals`, { agent: 'claude', backend: 'deepseek' });
  assert.equal(made.status, 201);
  assert.equal(made.body.backend, 'deepseek');

  oldEngineHits.length = 0;
  assert.deepEqual(await call('POST', `${proxy}/api/remote-servers/${oldRemoteId}/tasks/1/terminals`, { agent: 'claude', backend: 'deepseek' }), { status: 501, body: { error: 'CLAUDE_BACKEND_UNSUPPORTED' } });
  assert.deepEqual(oldEngineHits, ['GET /v1/info'], 'only the capability was asked');
  const anthropic = await call('POST', `${proxy}/api/remote-servers/${oldRemoteId}/tasks/1/terminals`, { agent: 'claude' });
  assert.equal(anthropic.status, 201, 'a Claude terminal without a backend goes through as before');
  assert.deepEqual(oldEngineHits, ['GET /v1/info', 'POST /v1/tasks/1/terminals'], 'without a capability check');
});
