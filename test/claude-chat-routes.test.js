// The HTTP API of Claude chat sessions with the real routes and the real server behind the host (routes/terminal.js chatAdapter): making a chat row,
// what refuses it as a terminal, the start of its process with the environment of a terminal session, the events stream, the Engine's /v1 routes and
// the Client's forwarding. The Agent SDK is a scripted stand-in: no program is started. Temporary data folder, HOME and agent homes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-routes-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'claude-chat-routes-test-secret-claude-chat-routes-test-secret';
process.env.HOME = path.join(root, 'home');
process.env.ZDOTDIR = process.env.HOME;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.HOME, '.zshrc'), '');
fs.writeFileSync(path.join(process.env.HOME, '.bash_profile'), '');
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_SESSION_NAME', 'TA_PEER_URL', 'TA_TCLI', 'TA_CLAUDE_BIN']) delete process.env[name];
require('../test-support/agent-homes').useTemporaryAgentHomes();
const workRoot = path.join(root, 'tasks');
fs.mkdirSync(workRoot, { recursive: true });

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports(req, res, next) { req.session = { user: { login: 'owner', work_dir: workRoot } }; next(); },
};

const express = require('express');
const db = require('../db');
const terminal = require('../routes/terminal');
const engineTasks = require('../services/engine-tasks');
const { createClaudeChatHost } = require('../services/claude-chat');
const { createFakeSdk } = require('../test-support/fake-claude-sdk');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');

const sdk = createFakeSdk();
const host = createClaudeChatHost({ adapter: terminal.chatAdapter, loadSdk: sdk.loadSdk, log: { warn() {} } });
terminal.setChatHost(host);
terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');

const servers = [];
const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); servers.push(server); });
let local, engine, proxy, auth, remoteId, oldRemoteId;

test.before(async () => {
  const localApp = express();
  localApp.use('/api/tasks/:id/terminals/:tid/chat', require('../routes/claude-chat').createClaudeChatRouter());
  localApp.use(express.json({ limit: '32mb' }));
  localApp.use('/api/claude-chat-settings', require('../routes/claude-chat-settings').createClaudeChatSettingsRouter({ clientOrigin: (req, res, next) => next() }));
  localApp.use('/api/tasks', require('../routes/tasks'));
  local = await listen(localApp);

  const engineApp = express();
  engineApp.use((req, res, next) => (/\/chat(\/|$)/.test(req.path) ? next() : express.json()(req, res, next)));
  engineApp.use('/v1', require('../routes/engine-v1'));
  engine = await listen(engineApp);
  const token = createAccessToken(db, { principalId: 'owner' }).token;
  auth = { Authorization: `Bearer ${token}` };

  const oldApp = express();
  oldApp.get('/v1/info', (req, res) => res.json({ capabilities: ['tasks:read', 'terminal:execute'] }));
  const old = await listen(oldApp);
  const remote = base => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', base, base, encryptToken(token, process.env.SESSION_SECRET)).lastInsertRowid;
  remoteId = remote(engine);
  oldRemoteId = remote(old);
  const proxyApp = express();
  proxyApp.use((req, res, next) => (/\/chat(\/|$)/.test(req.path) ? next() : express.json()(req, res, next)));
  proxyApp.use('/api/remote-servers', require('../routes/remote-servers'));
  proxy = await listen(proxyApp);
});

test.after(async () => {
  terminal.shutdownTerminals();
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  db.close();
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still in use */ }
});

async function call(method, url, body, headers = {}) {
  const response = await fetch(url, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: parsed };
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, what, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}
async function follow(url, headers = {}) {
  const controller = new AbortController();
  const response = await fetch(url, { headers, signal: controller.signal });
  const stream = { status: response.status, type: response.headers.get('content-type'), list: [], close: () => controller.abort() };
  if (response.status !== 200) { stream.body = await response.json(); return stream; }
  (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let at;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          if (block.startsWith('data: ')) stream.list.push(JSON.parse(block.slice(6)));
        }
      }
    } catch { /* closed */ }
    stream.ended = true;
  })();
  return stream;
}

const newTask = (title, owner = 'owner') => engineTasks.createTask(owner, { title });
const api = taskId => `${local}/api/tasks/${taskId}`;
async function newChat(taskId, extra = {}) {
  const created = await call('POST', `${api(taskId)}/terminals`, { agent: 'claude', ui: 'chat', ...extra });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body;
}
const chatUrl = (taskId, id) => `${api(taskId)}/terminals/${id}/chat`;
async function started(count) {
  await waitFor(() => sdk.queries.length > count && sdk.last().received.length, 'the process');
  return sdk.last();
}

class Socket extends EventEmitter {
  readyState = 1;
  send() {}
  ping() {}
  terminate() { this.close(1006); }
  close(code, reason) { this.readyState = 3; this.code = code; this.reason = reason; this.emit('close'); }
}

test('a chat session is a Claude row with ui chat: made with its conversation id, listed, never a terminal', async () => {
  const task = newTask('Chat rows');
  for (const body of [{ ui: 'chat' }, { agent: 'codex', ui: 'chat' }, { agent: 'claude', ui: 'page' }, { agent: 'claude', ui: 'chat', command: 'x' }]) {
    const refused = await call('POST', `${api(task.id)}/terminals`, body);
    assert.equal(refused.status, 400, JSON.stringify(body));
  }
  const chat = await newChat(task.id);
  assert.deepEqual([chat.agent, chat.ui, chat.has_start_command], ['claude', 'chat', false]);
  const row = db.prepare('SELECT ui, agent_session_id, start_command FROM task_terminals WHERE terminal_id = ?').get(chat.terminal_id);
  assert.match(row.agent_session_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([row.ui, row.start_command], ['chat', '']);
  const listed = (await call('GET', `${api(task.id)}/terminals`)).body.find(item => item.terminal_id === chat.terminal_id);
  assert.deepEqual([listed.agent, listed.ui], ['claude', 'chat']);
  const plain = (await call('POST', `${api(task.id)}/terminals`, { agent: 'claude' })).body;
  assert.equal((await call('GET', `${api(task.id)}/terminals`)).body.find(item => item.terminal_id === plain.terminal_id).ui, undefined);
  assert.equal((await call('GET', chatUrl(task.id, plain.terminal_id))).body.error, 'CHAT_NOT_CHAT');

  const known = '12345678-1234-4234-8234-123456789012';
  const opened = await newChat(task.id, { session_id: known, title: 'Old talk' });
  assert.equal((await call('GET', chatUrl(task.id, opened.terminal_id))).body.session_id, known);
  assert.equal((await newChat(task.id, { session_id: known })).terminal_id, opened.terminal_id, 'one chat per conversation');

  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${task.id}&terminalId=${chat.terminal_id}&clientId=test` }, { login: 'owner' }, task.id, chat.terminal_id);
  assert.deepEqual([ws.code, ws.reason], [1008, 'CHAT_NOT_TERMINAL']);
  assert.deepEqual(terminal.liveTerminalIds(task.id), [], 'no shell runs for it');
  assert.equal(terminal.promptState(task.id, chat.terminal_id), 'idle');
  const backends = await call('GET', `${api(task.id)}/terminals/${chat.terminal_id}/backends`);
  assert.equal(backends.body.error, 'CHAT_NOT_TERMINAL');
  assert.equal((await call('GET', `${api(task.id)}/terminals/${chat.terminal_id}/cwd`)).status, 200);
});

test('the first message starts Claude as a terminal would: its folder, environment, hooks, settings; events reach two pages', async () => {
  const task = newTask('Start');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  const snapshot = (await call('GET', base)).body;
  assert.deepEqual([snapshot.ui, snapshot.state, snapshot.live, snapshot.pending, snapshot.queue], ['chat', 'none', false, [], []]);
  const one = await follow(`${base}/events?after=${snapshot.last_seq}`);
  const two = await follow(`${base}/events?after=${snapshot.last_seq}`);
  assert.equal(one.type, 'text/event-stream');

  const count = sdk.queries.length;
  const sent = await call('POST', `${base}/messages`, { id: 'first', text: 'hello' });
  assert.deepEqual([sent.status, sent.body.id], [202, 'first']);
  const query = await started(count);
  const { options } = query;
  assert.equal(options.sessionId, snapshot.session_id);
  assert.equal(options.cwd, task.work_dir);
  assert.ok(options.env.CLAUDE_CONFIG_DIR.startsWith(fs.realpathSync(os.tmpdir())) || options.env.CLAUDE_CONFIG_DIR.startsWith(os.tmpdir()));
  assert.match(options.env.TA_HOOK_URL, /\/hooks\/terminal-activity\?task=\d+&terminal=/);
  assert.ok(options.env.TA_HOOK_TOKEN);
  assert.equal(options.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1');
  assert.ok(options.settings && typeof options.settings === 'object');
  // The preset is kept, with the chat view's paragraph about files appended ("Files shown in the chat" in docs/design/claude-chat.md).
  const { append, ...preset } = options.systemPrompt;
  assert.deepEqual(preset, { type: 'preset', preset: 'claude_code' });
  assert.ok(typeof append === 'string' && append.includes('![short caption](/absolute/path/to/picture.png)') && append.includes('[name](/absolute/path/to/file.mp4)'), 'the files text names both forms');
  assert.equal(options.permissionMode, 'default');

  query.init();
  query.state('running');
  const promise = query.ask('Bash', { command: 'ls' });
  await waitFor(() => one.list.some(event => event.type === 'request') && two.list.some(event => event.type === 'request'), 'the request on both pages');
  // As a terminal that asks: 'done' with a waiting kind.
  assert.equal(terminal.activitySnapshot([task.id])[task.id][chat.terminal_id], 'done');
  assert.equal(terminal.waitingKindSnapshot([task.id])[task.id][chat.terminal_id], 'accept');
  assert.equal(terminal.promptState(task.id, chat.terminal_id), 'busy');
  assert.ok(terminal.liveTerminalActivity().some(item => item.terminal_id === chat.terminal_id && item.state === 'waiting'));
  assert.ok(terminal.liveAgentSessions().some(item => item.terminal_id === chat.terminal_id));
  assert.ok(terminal.updateIdleTerminals().some(item => item.awaiting), 'a waiting chat holds "Update all"');
  const request = one.list.find(event => event.type === 'request').request;
  assert.equal((await call('POST', `${base}/requests/${request.id}`, { decision: 'allow' })).status, 200);
  assert.equal((await promise).behavior, 'allow');
  await waitFor(() => two.list.some(event => event.type === 'request_resolved' && event.outcome === 'allowed'), 'the resolution on the other page');
  const gone = await call('POST', `${base}/requests/${request.id}`, { decision: 'allow' });
  assert.deepEqual([gone.status, gone.body.error], [409, 'REQUEST_GONE']);
  assert.deepEqual((await call('POST', `${base}/interrupt`)).body, { ok: true });
  assert.deepEqual((await call('POST', `${base}/settings`, { model: 'sonnet' })).body.info.model, 'sonnet');
  query.result();
  query.state('idle');
  await waitFor(() => terminal.activitySnapshot([task.id])[task.id]?.[chat.terminal_id] === 'done', 'done, unread');
  terminal.acknowledgeActivity(task.id, chat.terminal_id);
  assert.equal(terminal.activitySnapshot([task.id])[task.id], undefined);

  // The hooks of the process report through the same route as a terminal's.
  assert.equal(terminal.reportHook(task.id, chat.terminal_id, options.env.TA_HOOK_TOKEN, 'start', {}), 204);
  assert.equal(terminal.activitySnapshot([task.id])[task.id][chat.terminal_id], 'running');
  assert.equal(terminal.reportHook(task.id, chat.terminal_id, options.env.TA_HOOK_TOKEN, 'stop', {}), 204);
  // The host and the Stop hook both report the stop: the second one, after the person has seen the result, leaves it seen.
  terminal.acknowledgeActivity(task.id, chat.terminal_id);
  assert.equal(terminal.reportHook(task.id, chat.terminal_id, options.env.TA_HOOK_TOKEN, 'stop', {}), 204);
  assert.equal(terminal.activitySnapshot([task.id])[task.id], undefined);

  // A whole turn right after the seen mark, inside the stream's window: the page still hears that there was a change.
  const hook = event => terminal.reportHook(task.id, chat.terminal_id, options.env.TA_HOOK_TOKEN, event, {});
  const stream = { req: new (require('node:events'))(), res: new (require('node:events'))(), seen: [] };
  Object.assign(stream.res, { setHeader() {}, flushHeaders() {}, write: chunk => { if (chunk.startsWith('event: activity')) stream.seen.push(JSON.parse(chunk.split('\n')[1].slice(6)).activity[task.id]?.[chat.terminal_id] || 'idle'); return true; } });
  terminal.serveActivityStream(stream.req, stream.res, () => [task.id]);
  hook('start');
  hook('stop');
  await waitFor(() => stream.seen.at(-1) === 'done', 'the result on the stream');
  const before = stream.seen.length;
  terminal.acknowledgeActivity(task.id, chat.terminal_id);
  hook('start');
  hook('stop');
  await waitFor(() => stream.seen.slice(before).join() === 'idle,done', `seen, then a new result (got ${stream.seen.slice(before)})`);
  stream.req.emit('close');

  assert.equal(terminal.reportHook(task.id, chat.terminal_id, options.env.TA_HOOK_TOKEN, 'session', { session_id: '00000000-0000-4000-8000-000000000000', source: 'clear' }), 204);
  assert.equal((await call('GET', base)).body.session_id, snapshot.session_id, 'the host keeps the conversation id, not the session hook');

  // Presence, as a terminal socket gives it.
  assert.equal((await call('POST', `${base}/presence`, { visible: true, client: 'p1' })).status, 200);
  assert.equal(terminal.isTerminalForeground(task.id, chat.terminal_id), true);
  await call('POST', `${base}/presence`, { visible: false, client: 'p1' });
  assert.equal(terminal.isTerminalForeground(task.id, chat.terminal_id), false);
  assert.equal((await call('POST', `${base}/presence`, {})).status, 400);

  // Reconnecting with the cursor replays what came after it; a cursor of another run resets.
  const last = one.list.at(-1).seq;
  const first = one.list.find(event => event.seq).seq;
  const again = await follow(`${base}/events?after=${first}`);
  await waitFor(() => again.list.some(event => event.seq === last), 'the replay');
  assert.ok(again.list.filter(event => event.type !== 'caught-up').every(event => event.seq > first));
  const reset = await follow(`${base}/events?after=5`);
  await waitFor(() => reset.list.length, 'the reset');
  assert.deepEqual([reset.list[0].type, reset.list[0].reason], ['reset', 'restarted']);
  assert.deepEqual((await call('GET', `${base}/history`)).body, { messages: [], next: null });
  for (const stream of [one, two, again, reset]) stream.close();
});

test('history is read from the transcript, and a later start resumes the conversation', async () => {
  const task = newTask('History');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  const id = (await call('GET', base)).body.session_id;
  const count = sdk.queries.length;
  await call('POST', `${base}/messages`, { id: 'a', text: 'hi' });
  const query = await started(count);
  const project = path.join(query.options.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(task.work_dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, `${id}.jsonl`), `${JSON.stringify({ uuid: 'u1', parentUuid: null, type: 'user', message: { role: 'user', content: 'hi' }, timestamp: '2026-01-01T00:00:00Z', cwd: task.work_dir, sessionId: id })}\n`);
  const history = (await call('GET', `${base}/history`)).body;
  assert.deepEqual(history.messages.map(message => message.uuid), ['u1']);
  query.init();
  await waitFor(async () => (await call('GET', base)).body.info.claude_code_version, 'init');
  query.crash();
  await waitFor(async () => (await call('GET', base)).body.state === 'stopped', 'stopped');
  await call('POST', `${base}/messages`, { id: 'b', text: 'again' });
  await waitFor(() => sdk.last() !== query, 'a new process');
  assert.equal(sdk.last().options.resume, id);
});

test('close, delete and undo, task close and the archived task', async () => {
  const task = newTask('Controls');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  let count = sdk.queries.length;
  await call('POST', `${base}/messages`, { id: 'a', text: 'hi' });
  let query = await started(count);
  const control = action => call('POST', `${api(task.id)}/terminal/control`, { action, terminal_id: chat.terminal_id });
  assert.deepEqual((await control('close')).body, { success: true, action: 'close', had_session: true });
  assert.equal(query.closed, true);
  assert.equal((await control('restart-workdir')).status, 200);
  assert.ok((await call('GET', `${api(task.id)}/terminals`)).body.some(row => row.terminal_id === chat.terminal_id), 'the row stays');

  count = sdk.queries.length;
  await call('POST', `${base}/messages`, { id: 'b', text: 'more' });
  query = await started(count);
  const stream = await follow(`${base}/events`);
  assert.equal((await control('delete')).status, 200);
  assert.equal(query.closed, true);
  await waitFor(() => stream.ended, 'the stream to end');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM system_state WHERE key = ?').get(`claude_chat_v1:${task.id}:${chat.terminal_id}`).n, 0);
  assert.equal((await call('GET', base)).status, 404);

  const other = await newChat(task.id);
  count = sdk.queries.length;
  await call('POST', `${chatUrl(task.id, other.terminal_id)}/messages`, { id: 'c', text: 'hi' });
  query = await started(count);
  assert.equal((await call('POST', `${api(task.id)}/archive`)).status, 200);
  await waitFor(() => query.closed, 'the process of an archived task to end');
  const refused = await call('POST', `${chatUrl(task.id, other.terminal_id)}/messages`, { id: 'd', text: 'x' });
  assert.deepEqual([refused.status, refused.body.error], [409, 'TASK_ARCHIVED']);
});

test('one writer of a conversation: a terminal does not continue one while its chat works', async () => {
  const task = newTask('Writers');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  const id = (await call('GET', base)).body.session_id;
  const count = sdk.queries.length;
  await call('POST', `${base}/messages`, { id: 'a', text: 'work' });
  const query = await started(count);
  query.init();
  query.state('running');
  const refused = await call('POST', `${api(task.id)}/terminals`, { agent: 'claude', session_id: id });
  assert.deepEqual([refused.status, refused.body.error], [409, 'CHAT_SESSION_BUSY']);
  assert.match(refused.body.message, /chat session/);
  // A terminal row that already has the conversation gets no shell either (reopen).
  const other = (await call('POST', `${api(task.id)}/terminals`, { agent: 'claude' })).body.terminal_id;
  db.prepare('UPDATE task_terminals SET agent_session_id = ? WHERE terminal_id = ?').run(id, other);
  const ws = new Socket();
  const sent = [];
  ws.send = data => sent.push(data);
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${task.id}&terminalId=${other}&clientId=test` }, { login: 'owner' }, task.id, other);
  assert.match(sent.join(''), /working in a chat session/);
  assert.deepEqual(terminal.liveTerminalIds(task.id).filter(item => item === other), []);
  query.result();
  query.state('idle');
  await waitFor(async () => (await call('GET', base)).body.state === 'idle', 'idle');
  assert.equal((await call('POST', `${api(task.id)}/terminals`, { agent: 'claude', session_id: id })).status, 201, 'an idle chat gives the conversation up');
});

test('a message to a deleted chat fails, and no terminal takes its place; Undo brings the chat back', async () => {
  const task = newTask('Deleted');
  const chat = await newChat(task.id, { title: 'Chat one' });
  const id = chat.terminal_id;
  const control = action => call('POST', `${api(task.id)}/terminal/control`, { action, terminal_id: id });
  const rows = () => db.prepare('SELECT terminal_id, ui FROM task_terminals WHERE task_id = ?').all(task.id);
  const session = { agent: 'claude', id: db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(id).agent_session_id };

  assert.equal((await control('delete-later')).status, 200);
  assert.equal(terminal.promptState(task.id, id), 'gone');
  assert.equal(terminal.sendPrompt(task.id, id, 'x'), false);
  assert.equal(terminal.sendToTerminal(task.id, id, 'x'), false);
  assert.equal(terminal.deliverySessions.inspect(task.id, id).closed, true);
  assert.equal((await control('undo-delete')).status, 200);
  assert.deepEqual(rows(), [{ terminal_id: id, ui: 'chat' }]);
  assert.equal(terminal.promptState(task.id, id), 'idle');

  const told = [];
  terminal.onTerminalDeleted(info => told.push(info));
  assert.equal((await control('delete')).status, 200);
  assert.deepEqual([told.at(-1).agent, told.at(-1).agent_session], [null, null], 'tcli session keeps nothing to continue it with');
  assert.equal(terminal.promptState(task.id, id), 'gone');
  assert.equal(terminal.sendPrompt(task.id, id, 'x'), false);
  assert.equal(terminal.sendToTerminal(task.id, id, 'x'), false);
  const { createPromptDelivery } = require('../services/prompt-delivery');
  const delivery = createPromptDelivery({ sessions: terminal.deliverySessions });
  const result = await new Promise(resolve => delivery.start({ task_id: task.id, terminal_id: id, text: 'go', agent_session: session }, { onEnd: resolve }));
  assert.deepEqual([result.state, result.reason], ['failed', 'not_found']);
  assert.deepEqual(rows(), [], 'no row was made or brought back');
});

test('the state kept of a chat goes with its task', async () => {
  const task = newTask('Purged');
  const chat = await newChat(task.id);
  const key = `claude_chat_v1:${task.id}:${chat.terminal_id}`;
  const count = () => db.prepare('SELECT COUNT(*) n FROM system_state WHERE key = ?').get(key).n;
  assert.equal(count(), 1);
  assert.equal((await call('DELETE', api(task.id))).status, 200);
  assert.equal(count(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM claude_chats_gone WHERE task_id = ?').get(task.id).n, 0);
});

test('a rename names the conversation through the SDK, running or not', async () => {
  const task = newTask('Rename');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  const id = (await call('GET', base)).body.session_id;
  const project = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(task.work_dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(project, { recursive: true });
  const file = path.join(project, `${id}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({ uuid: 'u1', parentUuid: null, type: 'user', message: { role: 'user', content: 'hi' }, cwd: task.work_dir })}
`);
  const names = () => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'custom-title').map(row => row.customTitle);
  const rename = title => call('PATCH', `${api(task.id)}/terminals/${chat.terminal_id}`, { title });
  assert.equal((await rename('Offline name')).status, 200);
  await waitFor(() => names().length === 1, 'the name');
  const count = sdk.queries.length;
  await call('POST', `${base}/messages`, { id: 'a', text: 'hi' });
  const query = await started(count);
  assert.deepEqual(query.options.extraArgs, { name: 'Offline name' });
  await rename('Live name');
  await waitFor(() => names().length === 2, 'the second name');
  assert.deepEqual(names(), ['Offline name', 'Live name']);
  assert.equal(query.received.length, 1, 'nothing is typed into the conversation');
});

test('/clear in a chat asks for a name in the activity feed; a name, Skip, close, restart and delete end it', async () => {
  const task = newTask('Cleared');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  const count = sdk.queries.length;
  await call('POST', `${base}/messages`, { id: 'a', text: '/clear' });
  const query = await started(count);
  query.init();
  const asked = () => terminal.activityExtra([task.id]).naming_requests?.[task.id]?.[chat.terminal_id]?.session_id;
  const clear = async id => {
    query.emit({ type: 'conversation_reset', new_conversation_id: id, trigger: 'clear' });
    await waitFor(() => asked() === id, 'the naming request');
  };
  const patch = body => call('PATCH', `${api(task.id)}/terminals/${chat.terminal_id}`, body);
  const next = n => `${n}${n}${n}${n}${n}${n}${n}${n}-2222-4333-8444-555555555555`;
  assert.equal(asked(), undefined);
  await clear(next(1));
  assert.deepEqual((await patch({ dismiss_naming: true })).body, { terminal_id: chat.terminal_id, dismissed: true });
  assert.equal(asked(), undefined, 'Skip');
  await clear(next(2));
  await clear(next(3));
  assert.equal((await patch({ title: 'Named' })).status, 200);
  assert.equal(asked(), undefined, 'a name');
  const control = action => call('POST', `${api(task.id)}/terminal/control`, { action, terminal_id: chat.terminal_id });
  for (const [action, id] of [['close', next(4)], ['restart-workdir', next(5)], ['delete', next(6)]]) {
    if (action !== 'close') {
      const again = sdk.queries.length;
      await call('POST', `${base}/messages`, { id: action, text: 'hi' });
      const running = await started(again);
      running.init();
      running.emit({ type: 'conversation_reset', new_conversation_id: id, trigger: 'clear' });
    } else query.emit({ type: 'conversation_reset', new_conversation_id: id, trigger: 'clear' });
    await waitFor(() => asked() === id, 'the naming request');
    assert.equal((await control(action)).status, 200);
    assert.equal(asked(), undefined, action);
  }
});

test('/rename sent to a chat renames the row, from the page and from T-Agent itself; nothing goes to Claude', async () => {
  const task = newTask('Slash rename');
  const chat = await newChat(task.id);
  const listed = async () => (await call('GET', `${api(task.id)}/terminals`)).body.find(row => row.terminal_id === chat.terminal_id).title;
  const count = sdk.queries.length;
  const answered = await call('POST', `${chatUrl(task.id, chat.terminal_id)}/messages`, { id: 'r1', text: '/rename Release notes' });
  assert.deepEqual([answered.status, answered.body], [202, { id: 'r1', queued: false, renamed: 'Release notes' }]);
  assert.equal(await listed(), 'Release notes');
  host.submit(task.id, chat.terminal_id, { id: 'r2', text: '/name From a schedule' }, 'schedule');
  assert.equal(await listed(), 'From a schedule');
  assert.equal(sdk.queries.length, count, 'no process was started');
});

test('reading the plan usage does not touch a live chat query', async () => {
  const task = newTask('Usage');
  const chat = await newChat(task.id);
  const count = sdk.queries.length;
  await call('POST', `${chatUrl(task.id, chat.terminal_id)}/messages`, { id: 'a', text: 'hi' });
  const query = await started(count);
  const calls = [...query.calls];
  let closed = false;
  const usage = { loadSdk: async () => ({ query: () => ({ close() { closed = true; }, usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({ rate_limits_available: true, rate_limits: {} }) }) }), executable: '/nothing' };
  await require('../lib/claude-sdk').loadLimits({ deps: usage });
  assert.equal(closed, true);
  assert.deepEqual([query.closed, query.calls, query.received.length], [false, calls, 1]);
});

test('the limit of processes is a setting of this computer', async () => {
  assert.deepEqual((await call('GET', `${local}/api/claude-chat-settings`)).body, { max_live: 8 });
  assert.equal((await call('PUT', `${local}/api/claude-chat-settings`, { max_live: 0 })).status, 400);
  assert.deepEqual((await call('PUT', `${local}/api/claude-chat-settings`, { max_live: 3 })).body, { max_live: 3 });
  assert.deepEqual((await call('GET', `${local}/api/claude-chat-settings`)).body, { max_live: 3 });
});

test('the Engine API and the forwarding of the Client; an Engine without the capability is not asked', async () => {
  const task = newTask('Remote');
  const info = (await call('GET', `${engine}/v1/info`, undefined, auth)).body;
  assert.ok(info.capabilities.includes('terminal:claude-chat'));
  const created = await call('POST', `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals`, { agent: 'claude', ui: 'chat' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.ui, 'chat');
  const id = created.body.terminal_id;
  const engineBase = `${engine}/v1/tasks/${task.id}/terminals/${id}/chat`;
  const proxyBase = `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals/${id}/chat`;
  assert.equal((await call('GET', engineBase)).status, 401);
  assert.equal((await call('GET', engineBase, undefined, auth)).body.ui, 'chat');
  const theirs = newTask('Theirs', 'someone-else');
  assert.equal((await call('GET', `${engine}/v1/tasks/${theirs.id}/terminals/${id}/chat`, undefined, auth)).status, 404);
  assert.equal((await call('GET', proxyBase)).body.state, 'none');
  const stream = await follow(`${proxyBase}/events?after=0`);
  const count = sdk.queries.length;
  const sent = await call('POST', `${proxyBase}/messages`, { id: 'r1', text: 'far away' });
  assert.equal(sent.status, 202);
  const query = await started(count);
  assert.equal(query.received[0].message.content, 'far away');
  await waitFor(() => stream.list.some(event => event.type === 'user'), 'the event through the proxy');
  stream.close();
  assert.equal((await call('POST', `${proxyBase}/presence`, { visible: true })).status, 200);
  assert.deepEqual((await call('POST', `${proxyBase}/interrupt`, {})).body, { ok: true });
  assert.equal((await call('POST', `${proxyBase}/settings`, { effort: 'low' })).body.info.effort, 'low');
  assert.equal((await call('GET', `${proxyBase}/history`)).status, 200);
  const gone = await call('POST', `${proxyBase}/requests/nothing`, { decision: 'allow' });
  assert.deepEqual([gone.status, gone.body.error], [409, 'REQUEST_GONE']);
  assert.equal((await call('DELETE', `${proxyBase}/queue/nothing`)).body.error, 'MESSAGE_NOT_QUEUED');
  for (const base of [chatUrl(task.id, id), proxyBase]) {
    const refused = await call('POST', `${base}/queue/nothing/now`, {});
    assert.deepEqual([refused.status, refused.body.error], [409, 'MESSAGE_NOT_QUEUED']);
  }
  // A message that waits while there is no call to move: the sentence comes through the proxy too.
  query.state('running');
  await waitFor(async () => (await call('GET', proxyBase)).body.state === 'running', 'running');
  assert.equal((await call('POST', `${proxyBase}/messages`, { id: 'r2', text: 'soon' })).body.queued, true);
  for (const base of [chatUrl(task.id, id), proxyBase]) {
    const refused = await call('POST', `${base}/queue/r2/now`, {});
    assert.deepEqual([refused.status, refused.body.error, refused.body.message], [409, 'CHAT_NOTHING_TO_MOVE', 'No running step can go to the background. The message stays queued.']);
  }
  assert.deepEqual((await call('DELETE', `${proxyBase}/queue/r2`)).body, { ok: true });
  query.state('idle');

  // The close button of the suggestion line, on each mount; a linked engine says it has it.
  assert.ok(info.capabilities.includes('terminal:claude-chat-suggestion'));
  for (const base of [chatUrl(task.id, id), engineBase, proxyBase]) {
    const answer = await call('POST', `${base}/suggestion/dismiss`, { text: 'Run the tests' }, base === engineBase ? auth : undefined);
    assert.deepEqual([answer.status, answer.body], [200, { ok: true }], base);
  }

  // Phase 2, the same way on the three mounts.
  for (const capability of ['switch', 'commands', 'search', 'export', 'files', 'progress', 'stop-task']) assert.ok(info.capabilities.includes(`terminal:claude-chat-${capability}`), capability);
  for (const base of [chatUrl(task.id, id), proxyBase]) {
    assert.equal((await call('GET', `${base}/commands`)).status, 200);
    assert.deepEqual((await call('GET', `${base}/search?q=zzz`)).body, { matches: [], next: null });
    assert.equal((await call('GET', `${base}/search`)).body.error, 'CHAT_SEARCH_INVALID');
    assert.equal((await call('GET', `${base}/tasks/none/output`)).body.error, 'CHAT_TASK_NOT_FOUND');
    assert.equal((await call('POST', `${base}/tasks/none/stop`, {})).body.error, 'CHAT_TASK_NOT_FOUND');
    const file = await fetch(`${base}/export?format=md`);
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-disposition'), /^attachment; filename="[^"]+\.md"; filename\*=UTF-8''/);
    assert.match(await file.text(), /^# Claude/);
    assert.equal((await call('POST', `${base}/switch`, { ui: 'sideways' })).body.error, 'INVALID_SESSION_UI');
    assert.equal((await call('POST', `${base}/switch`, { ui: 'chat' })).body.changed, false);
  }
  assert.equal((await call('GET', `${engine}/v1/tasks/${theirs.id}/terminals/${id}/chat/export`, undefined, auth)).status, 404);

  const old = `${proxy}/api/remote-servers/${oldRemoteId}/tasks/${task.id}/terminals`;
  for (const [method, url, body] of [['POST', old, { agent: 'claude', ui: 'chat' }], ['GET', `${old}/${id}/chat`], ['POST', `${old}/${id}/chat/messages`, { id: 'x', text: 'y' }], ['POST', `${old}/${id}/chat/suggestion/dismiss`, {}], ['GET', `${old}/${id}/chat/events`]]) {
    const answer = await call(method, url, body);
    assert.deepEqual([answer.status, answer.body.error], [501, 'CHAT_UNSUPPORTED'], `${method} ${url}`);
  }
});

test('a switch of a busy session through a linked engine is refused with what the question shows', async () => {
  const task = newTask('Remote busy');
  const id = (await newChat(task.id)).terminal_id;
  const proxyBase = `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals/${id}/chat`;
  assert.ok((await call('GET', `${engine}/v1/info`, undefined, auth)).body.capabilities.includes('terminal:claude-chat-switch-gate'));
  const count = sdk.queries.length;
  await call('POST', `${proxyBase}/messages`, { id: 'b1', text: 'work' });
  const query = await started(count);
  query.init();
  query.state('running');
  await call('POST', `${proxyBase}/messages`, { id: 'b2', text: 'then this', priority: 'later' });
  const refused = await call('POST', `${proxyBase}/switch`, { ui: 'terminal' });
  assert.equal(refused.status, 409);
  assert.deepEqual([refused.body.error, refused.body.state, refused.body.queued], ['CHAT_SESSION_BUSY', 'running', 1]);
  // The turn ends, a sub-agent goes on.
  query.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a1', task_type: 'local_agent' }] });
  query.result();
  query.state('idle');
  // The message that waited is taken by the next turn: end that one too.
  await waitFor(() => query.received.length === 2, 'the waiting message');
  query.state('running');
  query.result();
  query.state('idle');
  const background = await waitFor(async () => { const answer = await call('POST', `${proxyBase}/switch`, { ui: 'terminal' }); return answer.body.state === 'background' && answer; }, 'the background work alone');
  assert.deepEqual([background.status, background.body.state, background.body.subagents, background.body.background], [409, 'background', 1, 1]);
  assert.equal(query.closed, false, 'nothing was ended');
});

test("a reply typed in the desktop window reaches the chat of its item as a message of source widget", async () => {
  const { createAttentionWidgetRoutes } = require('../routes/attention-widget');
  const { createWidgetSettings } = require('../services/attention-widget');
  const service = require('../services/attention').defaultService();
  const task = newTask('Widget reply');
  const chat = await newChat(task.id);
  const item = service.create({ title: 'Answer me', context: { tagent: { task_id: String(task.id), terminal_id: chat.terminal_id, agent: 'claude' } } });
  const routes = createAttentionWidgetRoutes({ service, launcher: { verifyToken: value => value === 'window', setEnabled: async () => {}, status: async () => ({}) }, settings: createWidgetSettings({ db }), db, copies: () => null, owner: () => 'owner' });
  const app = express();
  app.use('/api/attention/widget', routes.bearer);
  const widget = `${await listen(app)}/api/attention/widget`;
  const base = chatUrl(task.id, chat.terminal_id);
  const events = await follow(`${base}/events?after=0`);
  const count = sdk.queries.length;
  const answer = await call('POST', `${widget}/items/local:${item.id}/reply`, { text: 'Go on, please.' }, { Authorization: 'Bearer window' });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const query = await started(count);
  assert.equal(query.received[0].message.content, 'Go on, please.');
  await waitFor(() => events.list.some(event => event.type === 'user' && event.source === 'widget' && event.text === 'Go on, please.'), 'the user event');
  events.close();
});

test('a `!` command of a chat runs on its engine, here and through a linked engine, and shows on the stream', async () => {
  const task = newTask('Shell');
  const chat = await newChat(task.id);
  const id = chat.terminal_id;
  let n = 0;
  for (const base of [chatUrl(task.id, id), `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals/${id}/chat`]) {
    const stream = await follow(`${base}/events?after=0`);
    await waitFor(() => stream.list.length, 'the replay');
    const run = `00000000-0000-4000-8000-00000000000${n += 1}`;
    assert.equal((await call('POST', `${base}/shell`, { id: run, command: 'echo from-shell-$((1+1))' })).status, 202);
    await waitFor(() => stream.list.some(event => event.type === 'shell' && event.shell.id === run && event.shell.status === 'done'), 'the end of the command');
    assert.equal(stream.list.find(event => event.type === 'shell' && event.shell.id === run && event.shell.status === 'done').shell.stdout, 'from-shell-2');
    assert.equal((await call('POST', `${base}/shell/${run}/stop`, {})).body.error, 'CHAT_SHELL_GONE');
    assert.equal((await call('POST', `${base}/shell`, { id: 'no', command: 'ls' })).body.error, 'CHAT_SHELL_INVALID');
    assert.equal((await call('GET', `${base}/mcp`)).body.servers[0].name, 't-agent-peers');
    assert.equal((await call('POST', `${base}/mcp/t-agent-peers/toggle`, { enabled: true })).status, 200);
    assert.equal((await call('POST', `${base}/mcp/t-agent-peers/remove`, {})).body.error, 'CHAT_MCP_INVALID');
    assert.equal((await call('GET', `${base}/screen/permissions`)).body.rules[0].source, 'flagSettings');
    assert.equal((await call('GET', `${base}/screen/other`)).body.error, 'CHAT_SCREEN_INVALID');
    assert.equal((await call('POST', `${base}/permissions`, { action: 'add', behavior: 'allow', rule: '' })).body.error, 'CHAT_SCREEN_INVALID');
    assert.equal((await call('POST', `${base}/config`, { key: 'env', value: true })).body.error, 'CHAT_SCREEN_INVALID');
    assert.match((await call('POST', `${base}/login`, {})).body.url, /^https:\/\/claude\.com\//);
    assert.equal((await call('POST', `${base}/login/code`, { code: 'x' })).body.error, 'CHAT_SCREEN_INVALID');
    assert.equal((await call('POST', `${base}/switch`, { ui: 'terminal', command: 'rm -r x' })).body.error, 'INVALID_SESSION_UI');
    assert.equal((await call('POST', `${base}/switch`, { ui: 'terminal', command: '/mcp' })).body.error, 'INVALID_SESSION_UI');
    stream.close();
  }
});

test("a link a chat's program opens: the shims and the hook token are in its environment, the relay offers it on the stream, here and through a linked engine", async () => {
  const task = newTask('Links');
  const chat = await newChat(task.id);
  const id = chat.terminal_id;
  const relayApp = express();
  relayApp.use('/api/tcli', require('../routes/open-link').createOpenLinkRelayRouter({ db, verifyToken: terminal.verifyHookToken, offer: terminal.offerLink, port: () => 1 }));
  const relay = await listen(relayApp);
  const bases = [chatUrl(task.id, id), `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals/${id}/chat`];
  const count = sdk.queries.length;
  assert.equal((await call('POST', `${bases[0]}/messages`, { id: 'l1', text: 'open it' })).status, 202);
  const query = await started(count);
  const { env } = query.options;
  assert.ok(env.PATH.split(':')[0].endsWith(path.join('scripts', 'clipboard-shims')), 'the link shims come first');
  assert.ok(env.BROWSER.endsWith('ta-browser'));
  assert.equal(env.TA_CLIPBOARD_OSC52, '1');
  const headers = { 'X-T-Agent-Task': String(task.id), 'X-T-Agent-Terminal': id, 'X-T-Agent-Token': env.TA_HOOK_TOKEN };
  const open = url => call('POST', `${relay}/api/tcli/open-link`, { url }, headers);
  assert.deepEqual((await open('https://example.com/none')).body, { delivered: false, reason: 'no-viewer' });

  // A copy by a program of the chat (no terminal) goes to the page on the stream; the token and the text are checked.
  const copyApp = express();
  copyApp.use('/api/tcli', require('../routes/clipboard-copy').createClipboardCopyRelayRouter({ db, verifyToken: terminal.verifyHookToken, offer: terminal.offerCopy }));
  const copyUrl = `${await listen(copyApp)}/api/tcli/clipboard-copy`;
  const copy = (body, more = {}) => fetch(copyUrl, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream', ...more }, body }).then(async res => ({ status: res.status, body: await res.json() }));
  assert.deepEqual((await copy('nobody')).body, { delivered: false });
  for (const base of bases) {
    const stream = await follow(`${base}/events?after=0`);
    await waitFor(() => stream.list.length, 'the replay');
    assert.deepEqual((await copy('to the page')).body, { delivered: true });
    await waitFor(() => stream.list.some(event => event.type === 'copy' && event.text === 'to the page'), 'the copy');
    stream.close();
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal((await copy('x', { 'X-T-Agent-Token': 'wrong' })).status, 403);
  assert.equal((await copy(Buffer.from([0xff, 0xfe]))).body.error, 'INVALID_TEXT');
  assert.equal((await copy('a'.repeat(70000))).status, 413);

  for (const base of bases) {
    const stream = await follow(`${base}/events?after=0`);
    await waitFor(() => stream.list.length, 'the replay');
    const url = `https://example.com/${stream.list.length}`;
    const answer = open(url);
    await waitFor(() => stream.list.some(event => event.type === 'open-link'), 'the offer');
    const offer = stream.list.find(event => event.type === 'open-link');
    assert.deepEqual([offer.url, offer.agent], [url, 'claude']);
    assert.deepEqual((await call('POST', `${base}/open-link-result`, { id: offer.id, shown: true })).body, { taken: true });
    assert.deepEqual((await answer).body, { delivered: true });
    assert.deepEqual((await call('POST', `${base}/open-link-result`, { id: offer.id, shown: true })).body, { taken: false });
    assert.equal((await call('POST', `${base}/open-link-result`, { id: offer.id })).body.error, 'INVALID_LINK_RESULT');
    stream.close();
    await new Promise(resolve => setTimeout(resolve, 100)); // the server notices that the page left
  }
  query.state('idle');
});

test('opening a chat: history and snapshot compressed here and through a linked engine, fill, no picture data, seen_at, the end of the replay', async () => {
  const task = newTask('Open quickly');
  const chat = await newChat(task.id);
  const id = chat.terminal_id;
  const bases = [chatUrl(task.id, id), `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals/${id}/chat`];
  const { session_id: sessionId } = (await call('GET', bases[0])).body;
  const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', task.work_dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const lines = Array.from({ length: 30 }, (_, i) => JSON.stringify({
    uuid: `h${i}`, parentUuid: i ? `h${i - 1}` : null, type: i % 2 ? 'assistant' : 'user', cwd: task.work_dir, timestamp: '2026-01-01T00:00:00Z',
    message: { role: i % 2 ? 'assistant' : 'user', content: i === 0 ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUFB'.repeat(1000) } }] : [{ type: 'text', text: `message ${i} ${'words '.repeat(100)}` }] },
  }));
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), `${lines.join('\n')}\n`);
  const raw = (url, headers) => new Promise((resolve, reject) => {
    require('node:http').get(url, { headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  const zlib = require('node:zlib');
  for (const base of bases) {
    for (const route of ['', '/history?limit=2']) {
      const plain = await raw(`${base}${route}`, {});
      assert.equal(plain.headers['content-encoding'], undefined, `${base}${route}`);
      const packed = await raw(`${base}${route}`, { 'Accept-Encoding': 'gzip' });
      assert.equal(packed.status, 200);
      if (plain.body.length >= 1024) {
        assert.equal(packed.headers['content-encoding'], 'gzip', `${base}${route}`);
        assert.equal(packed.headers['content-length'], undefined);
        assert.deepEqual(JSON.parse(zlib.gunzipSync(packed.body)), JSON.parse(plain.body));
      }
    }
    assert.equal((await call('GET', `${base}/history?limit=2`)).body.messages.length, 2);
    const filled = (await call('GET', `${base}/history?limit=2&fill=1`)).body;
    assert.equal(filled.messages.length, 12);
    assert.equal(filled.next, filled.messages[0].uuid);
    const first = (await call('GET', `${base}/history?limit=100`)).body.messages[0];
    assert.deepEqual(first.message.content, [{ type: 'image', source: { type: 'base64', media_type: 'image/png' }, size: null }]);
    const stream = await follow(`${base}/events?after=0`);
    await waitFor(() => stream.list.some(event => event.type === 'caught-up'), 'the end of the replay');
    const caughtUp = stream.list.find(event => event.type === 'caught-up');
    assert.equal(caughtUp.seq, undefined);
    assert.equal(caughtUp.last_seq, (await call('GET', base)).body.last_seq);
    stream.close();
  }
  // Events are never compressed.
  const events = await new Promise((resolve, reject) => {
    const request = require('node:http').get(`${bases[0]}/events`, { headers: { 'Accept-Encoding': 'gzip, br' } }, res => { resolve(res.headers); request.destroy(); });
    request.on('error', reject);
  });
  assert.equal(events['content-encoding'], undefined);

  assert.equal((await call('GET', bases[0])).body.seen_at, null);
  const before = Date.now() - 3600_000;
  db.prepare('INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)').run(`claude_chat_v1:${task.id}:${id}`, JSON.stringify({ seen: { prior: null, start: before - 1000, last: before, left: true } }));
  for (const base of bases) assert.equal((await call('GET', base)).body.seen_at, before);
  await call('POST', `${bases[1]}/presence`, { visible: true, client: 'far' });
  assert.equal((await call('GET', bases[0])).body.seen_at, before, 'the visit that begins does not move it');
  await call('POST', `${bases[0]}/settings`, { effort: 'low' });
  assert.equal((await call('GET', bases[0])).body.seen_at, before, 'a saved setting keeps it');
  await call('POST', `${bases[1]}/presence`, { visible: false, client: 'far' });
  assert.equal((await call('GET', bases[0])).body.seen_at, null, 'shown a moment ago');
  assert.equal((await call('POST', `${api(task.id)}/terminal/control`, { action: 'delete', terminal_id: id })).status, 200);
  assert.equal(db.prepare('SELECT 1 FROM system_state WHERE key = ?').get(`claude_chat_v1:${task.id}:${id}`), undefined);
});

test('a picture of a message: the bytes here, on the engine and through a linked server; a foreign task and an old engine are refused', async () => {
  const { image } = require('../test-support/chat-pictures');
  const task = newTask('Pictures');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  const pictures = [image(30, 20), image(20, 30, [10, 200, 10])];
  const id = '10000000-0000-4000-8000-000000000001';
  assert.equal((await call('POST', `${base}/messages`, { id, text: '', images: pictures })).status, 202);
  const tail = `/tasks/${task.id}/terminals/${chat.terminal_id}/chat/pictures/${id}`;
  for (const [url, headers] of [[`${local}/api${tail}`, {}], [`${engine}/v1${tail}`, auth], [`${proxy}/api/remote-servers/${remoteId}${tail}`, {}]]) {
    for (const index of [0, 1]) {
      const answer = await fetch(`${url}/${index}`, { headers });
      assert.equal(answer.status, 200, url);
      assert.equal(answer.headers.get('content-type'), 'image/png');
      assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(answer.headers.get('cache-control'), 'private, max-age=31536000, immutable');
      assert.equal(Buffer.from(await answer.arrayBuffer()).toString('base64'), pictures[index].data);
    }
    const missing = await fetch(`${url}/2`, { headers });
    assert.deepEqual([missing.status, (await missing.json()).error], [404, 'CHAT_PICTURE_NOT_FOUND'], url);
    assert.doesNotMatch(missing.headers.get('cache-control') || '', /immutable/);
  }
  const foreign = newTask('Foreign', 'somebody-else');
  const other = await call('GET', `${local}/api/tasks/${foreign.id}/terminals/${chat.terminal_id}/chat/pictures/${id}/0`);
  assert.deepEqual([other.status, other.body.error], [404, 'TASK_NOT_FOUND']);
  assert.equal((await call('GET', `${engine}/v1${tail}/0`)).status, 401);
  const old = await call('GET', `${proxy}/api/remote-servers/${oldRemoteId}${tail}/0`);
  assert.deepEqual([old.status, old.body.error], [501, 'CHAT_UNSUPPORTED']);
  assert.equal((await call('GET', `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals/${chat.terminal_id}/chat/pictures/%2E%2E/0`)).status, 404);
  assert.ok((await call('GET', `${engine}/v1/info`, undefined, auth)).body.capabilities.includes('terminal:claude-chat-pictures'));
});

test('a message handed over while a turn ran is in history under the page id, here and through a linked engine', async () => {
  const task = newTask('Queued history');
  const chat = await newChat(task.id);
  const base = chatUrl(task.id, chat.terminal_id);
  const { session_id: sessionId } = (await call('GET', base)).body;
  const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', task.work_dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const id = '20000000-0000-4000-8000-000000000001';
  const lines = [
    { uuid: 'q1', parentUuid: null, type: 'user', message: { role: 'user', content: 'go' } },
    { uuid: 'q2', parentUuid: 'q1', type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', source_uuid: id, prompt: 'meanwhile' } },
  ].map(line => JSON.stringify({ cwd: task.work_dir, isSidechain: false, timestamp: '2026-01-01T00:00:00Z', ...line }));
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), `${lines.join('\n')}\n`);
  for (const url of [base, `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminals/${chat.terminal_id}/chat`]) {
    const { messages } = (await call('GET', `${url}/history`)).body;
    assert.deepEqual(messages.map(message => [message.uuid, message.type, message.message.content]), [['q1', 'user', 'go'], [id, 'user', 'meanwhile']], url);
  }
});

test('rewind and fork routes: here, on the engine API and through a linked engine', async () => {
  const task = newTask('Rewind routes');
  const id = (await newChat(task.id)).terminal_id;
  const tail = `/tasks/${task.id}/terminals/${id}/chat`;
  const capabilities = (await call('GET', `${engine}/v1/info`, undefined, auth)).body.capabilities;
  assert.ok(capabilities.includes('terminal:claude-chat-rewind') && capabilities.includes('terminal:claude-chat-fork') && capabilities.includes('terminal:claude-chat-edit'));
  for (const [base, headers] of [[`${local}/api${tail}`, {}], [`${engine}/v1${tail}`, auth], [`${proxy}/api/remote-servers/${remoteId}${tail}`, {}]]) {
    assert.equal((await call('POST', `${base}/rewind/preview`, { message_id: 'nosuch' }, headers)).body.error, 'CHAT_REWIND_NOT_FOUND', base);
    assert.equal((await call('POST', `${base}/rewind`, { message_id: 'nosuch', mode: 'sideways' }, headers)).body.error, 'CHAT_REWIND_INVALID', base);
    assert.equal((await call('DELETE', `${base}/rewind`, undefined, headers)).body.error, 'CHAT_REWIND_NOTHING', base);
    assert.equal((await call('POST', `${base}/rewind/edit`, { message_id: 'nosuch' }, headers)).body.error, 'CHAT_REWIND_NOT_FOUND', base);
    const fork = await call('POST', `${base}/fork`, {}, headers);
    assert.deepEqual([fork.status, fork.body.ui, /\(fork\)$/.test(fork.body.title)], [201, 'chat', true], base);
  }
});

test('a chat on DeepSeek: the provider models, its default for a saved Claude name, and no effort variable that would override the choice', async () => {
  terminal.agentBackendSettings().save('owner', { backend: 'deepseek', api_key: 'sk-test-CHAT-ROUTES-0001' });
  const task = newTask('Provider chat');
  const chat = await newChat(task.id, { backend: 'deepseek' });
  const base = chatUrl(task.id, chat.terminal_id);
  db.prepare('INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
    .run(`claude_chat_v1:${task.id}:${chat.terminal_id}`, JSON.stringify({ model: 'opus', effort: 'xhigh' }));
  const snapshot = (await call('GET', base)).body;
  assert.deepEqual(snapshot.info.models.map(entry => entry.id), ['deepseek-flash[1m]', 'deepseek-v4-pro[1m]']);
  const count = sdk.queries.length;
  await call('POST', `${base}/messages`, { id: 'p1', text: 'hi' });
  const { options } = await started(count);
  assert.deepEqual([options.model, options.effort], ['deepseek-flash[1m]', 'max']);
  assert.equal(options.env.CLAUDE_CODE_EFFORT_LEVEL, undefined);
  assert.equal(options.settings.env.CLAUDE_CODE_EFFORT_LEVEL, undefined);
  assert.equal(options.env.ANTHROPIC_MODEL, 'deepseek-flash[1m]');
  const changed = await call('POST', `${base}/settings`, { model: 'deepseek-v4-pro[1m]', effort: 'low' });
  assert.deepEqual([changed.body.info.model, changed.body.info.effort], ['deepseek-v4-pro[1m]', 'low']);
  const next = terminal.chatAdapter.prepare(task.id, chat.terminal_id);
  assert.deepEqual([next.model, next.effort], ['deepseek-v4-pro[1m]', 'low']);
  // A row that moved to Official takes no provider model along.
  db.prepare('UPDATE task_terminals SET backend = NULL WHERE task_id = ? AND terminal_id = ?').run(task.id, chat.terminal_id);
  assert.equal(terminal.chatAdapter.prepare(task.id, chat.terminal_id).model, null);
});
