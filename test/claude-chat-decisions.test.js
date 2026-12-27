// Decisions that wait for the person in a Claude chat (docs/design/claude-chat-decisions.md): Claude's tools (limits, refusals), their storage over a
// restart, the routes (answer, drop, reopen, conflicts, a refused message), the events, the activity counts, the capability and a linked engine. The
// real routes and server behind the host, the scripted stand-in of the Agent SDK: no program is started. Temporary data folder, HOME and agent homes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-decisions-'));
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

const decisionsLib = require('../lib/chat-decisions');
const tick = () => new Promise(resolve => setImmediate(resolve));

const QUESTION = 'Which layout: A or B?';
const given = (extra = {}) => ({ question: QUESTION, reason: 'The files differ.', options: [{ label: 'A', consequence: 'Two rows' }, { label: 'B', consequence: 'One row' }], recommended: 'B', ...extra });

// A chat whose process runs a turn; `use(name, args, toolUseId)` calls a tool of that process as Claude Code would.
const open = [];
async function running(title) {
  // The processes of the tests before are ended: only so many may run at once.
  for (const [taskId, id] of open.splice(0)) host.stop(taskId, id);
  const task = newTask(title);
  const chat = await newChat(task.id);
  open.push([task.id, chat.terminal_id]);
  const url = chatUrl(task.id, chat.terminal_id);
  const count = sdk.queries.length;
  assert.equal((await call('POST', `${url}/messages`, { id: `first-${chat.terminal_id}`, text: 'start' })).status, 202);
  const query = await started(count);
  query.init();
  query.state('running');
  const server = query.options.mcpServers[decisionsLib.SERVER];
  const use = async (name, args = {}, toolUseId = null) => {
    const found = server.instance.tools.find(tool => tool.name === name);
    const result = await found.handler(args, toolUseId ? { _meta: { 'claudecode/toolUseId': toolUseId } } : {});
    return { text: result.content[0].text, error: Boolean(result.isError) };
  };
  const record = async (extra, toolUseId) => {
    const result = await use('record_decision', given(extra), toolUseId);
    assert.equal(result.error, false, result.text);
    return /d_[0-9a-f]{12}/.exec(result.text)[0];
  };
  const snapshot = async () => (await call('GET', url)).body;
  const answer = (id, body) => call('POST', `${url}/decisions/${id}/answer`, body);
  return { task, chat, url, query, server, use, record, snapshot, answer };
}
const userTexts = query => query.received.map(message => JSON.stringify(message.message.content));

test('a chat process gets the tools, the instruction and no permission question for them', async () => {
  const t = await running('options');
  assert.deepEqual(t.query.options.allowedTools, decisionsLib.TOOL_NAMES);
  assert.ok(t.query.options.systemPrompt.append.includes(decisionsLib.PROMPT));
  assert.equal(t.server.alwaysLoad, true);
  assert.deepEqual(t.server.instance.tools.map(tool => tool.name), ['record_decision', 'close_decision', 'list_decisions']);
  for (const name of decisionsLib.TOOL_NAMES) assert.equal((await t.query.ask(name, { a: 1 })).behavior, 'allow');
  const snapshot = await t.snapshot();
  assert.deepEqual(snapshot.pending, []);
  assert.deepEqual(snapshot.decisions, []);
});

test('record_decision keeps the decision, returns its id at once and tells the pages and the activity', async () => {
  const t = await running('record');
  const stream = await follow(`${t.url}/events`);
  const id = await t.record({ going_with: 'A' }, 'toolu_one');
  const [decision] = (await t.snapshot()).decisions;
  assert.ok(decision.created_at > 0);
  assert.deepEqual({ ...decision, created_at: 0 }, {
    id, question: QUESTION, reason: 'The files differ.', options: [{ label: 'A', consequence: 'Two rows' }, { label: 'B', consequence: 'One row' }],
    recommended: 1, going_with: 0, state: 'open', created_at: 0, resolved_at: null, tool_use_id: 'toolu_one',
  });
  const event = await waitFor(() => stream.list.find(item => item.type === 'decisions'), 'the event');
  assert.equal(event.decisions[0].id, id);
  stream.close();
  assert.deepEqual(terminal.activityExtra([t.task.id]).chat_decisions, { [t.task.id]: { [t.chat.terminal_id]: 1 } });
  // The same question while it is open is the same decision.
  assert.match((await t.use('record_decision', given())).text, new RegExp(id));
  assert.equal((await t.snapshot()).decisions.length, 1);
  assert.match((await t.use('list_decisions')).text, new RegExp(`${id}.*"recommended":"B"`));
});

test('the call that recorded a decision is taken from the stream when the tool is not told', async () => {
  const t = await running('link');
  t.query.toolUse(decisionsLib.RECORD_TOOL, given(), 'toolu_stream');
  const id = await t.record();
  t.query.toolResult('toolu_stream', [{ type: 'text', text: `Recorded as decision ${id}.` }]);
  await waitFor(async () => (await t.snapshot()).decisions[0].tool_use_id === 'toolu_stream', 'the link');
});

test('what record_decision refuses', async () => {
  const t = await running('refusals');
  const long = n => 'x'.repeat(n);
  const option = (label, consequence = 'c') => ({ label, consequence });
  for (const [extra, say] of [
    [{ question: '' }, /question is required/], [{ question: long(201) }, /question is too long: at most 200/], [{ reason: long(301) }, /reason is too long/],
    [{ options: [option('A')] }, /2 to 4/], [{ options: ['A', 'B', 'C', 'D', 'E'].map(l => option(l)) }, /2 to 4/],
    [{ options: [option(long(41)), option('B')] }, /label is too long/], [{ options: [option('A', long(121)), option('B')] }, /consequence is too long/],
    [{ options: [option('B'), option('B')] }, /label of its own/], [{ recommended: 'C' }, /recommended must be the label/], [{ recommended: undefined }, /recommended is required/],
    [{ going_with: 'C' }, /going_with must be the label/],
  ]) {
    const result = await t.use('record_decision', given(extra));
    assert.equal(result.error, true, JSON.stringify(extra));
    assert.match(result.text, say);
  }
  assert.deepEqual((await t.snapshot()).decisions, []);
});

test('at most ten are open and the newest thirty finished ones are kept', async () => {
  const t = await running('limits');
  const ids = [];
  for (let i = 0; i < 10; i += 1) ids.push(await t.record({ question: `Question ${i}?` }));
  const over = await t.use('record_decision', given({ question: 'One more?' }));
  assert.equal(over.error, true);
  assert.match(over.text, /10 open decisions already/);
  for (const id of ids) await t.use('close_decision', { id, outcome: 'no_longer_needed' });
  for (let i = 10; i < 35; i += 1) await t.use('close_decision', { id: await t.record({ question: `Question ${i}?` }), outcome: 'no_longer_needed' });
  const kept = (await t.snapshot()).decisions;
  assert.equal(kept.length, 30);
  assert.equal(kept[0].question, 'Question 5?');
});

test('close_decision: answered in words or with a choice, or no longer needed; a settled one stays', async () => {
  const t = await running('close');
  const a = await t.record({ question: 'One?' });
  const b = await t.record({ question: 'Two?' });
  const c = await t.record({ question: 'Three?' });
  await t.use('close_decision', { id: a, outcome: 'answered', choice: 'A' });
  await t.use('close_decision', { id: b, outcome: 'answered', note: 'Neither: keep it' });
  await t.use('close_decision', { id: c, outcome: 'no_longer_needed' });
  const list = (await t.snapshot()).decisions;
  assert.deepEqual(list.map(item => [item.state, item.answer, item.note]), [
    ['answered', { option: 0, text: null, by: 'claude' }, undefined], ['answered', { option: null, text: null, by: 'claude' }, 'Neither: keep it'], ['closed', undefined, undefined],
  ]);
  assert.match((await t.use('close_decision', { id: a, outcome: 'no_longer_needed' })).text, /answered already: A/);
  assert.equal((await t.use('close_decision', { id: 'd_000000000000', outcome: 'answered' })).error, true);
  assert.equal((await t.use('close_decision', { id: a, outcome: 'maybe' })).error, true);
  assert.equal((await t.use('list_decisions')).text, 'No open decisions.');
});

test('an answer sends the message of the person and closes the decision in one step; the first one wins', async () => {
  const t = await running('answer');
  const id = await t.record();
  const first = await t.answer(id, { id: 'answer-1', option: 1 });
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.equal(first.body.queued, true);
  assert.deepEqual(first.body.decision.answer, { option: 1, text: null, by: 'page' });
  assert.equal((await t.snapshot()).queue[0].text, 'About "Which layout: A or B": I choose B.');
  // The same message again is a retry; another one is a second device.
  assert.equal((await t.answer(id, { id: 'answer-1', option: 1 })).status, 202);
  const second = await t.answer(id, { id: 'answer-2', option: 0 });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'DECISION_NOT_OPEN');
  assert.equal(second.body.decision.answer.option, 1);
  assert.equal((await t.snapshot()).queue.length, 1);
  t.query.toolResult('toolu_any');
  await waitFor(() => userTexts(t.query).some(text => text.includes('I choose B.')), 'the message');
});

test('the text the page sends along is used when it is about this question and answer', async () => {
  const t = await running('words');
  const question = '\u5bfc\u51fa\u7528 CSV \u8fd8\u662f JSON\uff1f';
  const id = await t.record({ question, options: [{ label: 'CSV', consequence: 'c' }, { label: 'JSON', consequence: 'j' }], recommended: 'CSV' });
  const message = '\u5173\u4e8e\u300c\u5bfc\u51fa\u7528 CSV \u8fd8\u662f JSON\u300d\uff1a\u9009 JSON';
  for (const bad of ['', 'JSON', `${message}${'x'.repeat(200)}`, message.replace('JSON\u300d', 'XML\u300d'), 7]) {
    assert.equal((await t.answer(id, { id: 'words-1', option: 1, message: bad })).status, 400, String(bad));
  }
  assert.equal((await t.answer(id, { id: 'words-2', option: 1, message })).status, 202);
  assert.equal((await t.snapshot()).queue.at(-1).text, message);
});

test('a free text, bad answers, and a refused message leaves the decision open', async () => {
  const t = await running('free');
  const id = await t.record();
  for (const body of [{}, { id: 'x1' }, { id: 'x1', option: 5 }, { id: 'x1', option: '1' }, { id: 'x1', option: 1, text: 'no' }, { id: 'x1', text: '  ' }, { id: 'x1', text: 'y'.repeat(2001) }, { option: 1 }]) {
    const refused = await t.answer(id, body);
    assert.equal(refused.body.error, 'INVALID_DECISION_ANSWER', JSON.stringify(body));
  }
  // An id that carried another message would send nothing.
  assert.equal((await t.answer(id, { id: `first-${t.chat.terminal_id}`, option: 1 })).status, 400);
  const refused = await t.answer(id, { id: 'x2', option: 1, priority: 'soon' });
  assert.equal(refused.body.error, 'CHAT_MESSAGE_INVALID');
  db.prepare('UPDATE tasks SET archived_at = CURRENT_TIMESTAMP WHERE id = ?').run(t.task.id);
  assert.equal((await t.answer(id, { id: 'x3', option: 1 })).body.error, 'TASK_ARCHIVED');
  db.prepare('UPDATE tasks SET archived_at = NULL WHERE id = ?').run(t.task.id);
  assert.equal((await t.snapshot()).decisions[0].state, 'open');
  const free = await t.answer(id, { id: 'x4', text: 'Neither, keep it as it is' });
  assert.equal(free.status, 202);
  assert.deepEqual(free.body.decision.answer, { option: null, text: 'Neither, keep it as it is', by: 'page' });
  assert.equal((await t.snapshot()).queue.at(-1).text, 'About "Which layout: A or B": Neither, keep it as it is');
  assert.equal((await t.answer('d_000000000000', { id: 'x5', option: 0 })).status, 404);
});

test('an answer that is taken back, or dropped with the queue, leaves the decision open again', async () => {
  const t = await running('take back');
  const id = await t.record();
  await t.answer(id, { id: 'back-1', option: 0 });
  assert.equal((await call('DELETE', `${t.url}/queue/back-1`)).status, 200);
  assert.equal((await t.snapshot()).decisions[0].state, 'open');
  await t.answer(id, { id: 'back-2', option: 0 });
  host.stop(t.task.id, t.chat.terminal_id);
  assert.equal((await t.snapshot()).decisions[0].state, 'open');
});

test('drop and Undo', async () => {
  const t = await running('drop');
  const id = await t.record();
  const post = action => call('POST', `${t.url}/decisions/${id}/${action}`, {});
  assert.equal((await post('drop')).body.decision.state, 'dropped');
  assert.equal((await post('drop')).status, 200);
  assert.equal((await t.answer(id, { id: 'late', option: 0 })).status, 409);
  assert.match((await t.use('close_decision', { id, outcome: 'answered' })).text, /dropped already/);
  assert.equal(terminal.activityExtra([t.task.id]).chat_decisions, undefined);
  assert.equal((await post('reopen')).body.decision.state, 'open');
  assert.equal((await post('reopen')).status, 200);
  await t.use('close_decision', { id, outcome: 'no_longer_needed' });
  assert.equal((await post('reopen')).body.error, 'DECISION_NOT_DROPPED');
  assert.equal((await post('drop')).body.error, 'DECISION_NOT_OPEN');
});

test('decisions outlive the process and the server, and go with the row', async () => {
  const t = await running('restart');
  const id = await t.record({}, 'toolu_kept');
  // A new host over the same database, as after a restart of T-Agent.
  const second = createClaudeChatHost({ adapter: terminal.chatAdapter, loadSdk: createFakeSdk().loadSdk, log: { warn() {} } });
  assert.equal(second.snapshot(t.task.id, t.chat.terminal_id).decisions[0].id, id);
  second.dispose();
  // The tools of an ended process do nothing.
  host.stop(t.task.id, t.chat.terminal_id);
  assert.equal((await t.use('record_decision', given({ question: 'Late?' }))).error, true);
  assert.equal((await t.snapshot()).decisions.length, 1);
  assert.equal((await call('POST', `${api(t.task.id)}/terminal/control`, { action: 'delete', terminal_id: t.chat.terminal_id })).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM claude_chat_decisions WHERE task_id = ?').get(t.task.id).n, 0);
});

test('a linked engine: the capability, the routes through the page server and the conflict', async () => {
  const t = await running('linked');
  const id = await t.record();
  const info = (await call('GET', `${engine}/v1/info`, undefined, auth)).body;
  assert.ok(info.capabilities.includes('terminal:claude-chat-decisions'));
  const through = server => `${proxy}/api/remote-servers/${server}/tasks/${t.task.id}/terminals/${t.chat.terminal_id}/chat`;
  const post = (server, action, body = {}) => call('POST', `${through(server)}/decisions/${id}/${action}`, body);
  assert.equal((await post(remoteId, 'drop')).body.decision.state, 'dropped');
  assert.equal((await post(remoteId, 'reopen')).body.decision.state, 'open');
  assert.equal((await post(remoteId, 'answer', { id: 'far-1', option: 0 })).status, 202);
  const conflict = await post(remoteId, 'answer', { id: 'far-2', option: 1 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.decision.answer.option, 0);
  assert.equal((await post(oldRemoteId, 'drop')).body.error, 'CHAT_UNSUPPORTED');
});

test('without the store or without in-process tools there are no tools, no instruction and no field', async () => {
  const task = newTask('bare');
  const chat = await newChat(task.id);
  const fake = createFakeSdk();
  const { decisions, ...rest } = terminal.chatAdapter;
  assert.ok(decisions);
  const bare = createClaudeChatHost({ adapter: rest, loadSdk: fake.loadSdk, log: { warn() {} } });
  assert.equal('decisions' in bare.snapshot(task.id, chat.terminal_id), false);
  bare.submit(task.id, chat.terminal_id, { id: 'bare-1', text: 'hello' });
  await waitFor(() => fake.queries.length && fake.last().received.length, 'the process');
  assert.equal(fake.last().options.allowedTools, undefined);
  assert.equal(fake.last().options.mcpServers?.[decisionsLib.SERVER], undefined);
  assert.ok(!fake.last().options.systemPrompt.append.includes('record_decision'));
  bare.dispose();
});
