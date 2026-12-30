// Phase 2 of Claude chat sessions (docs/design/claude-chat.md): attachments, usage totals, the to-do list and background tasks, commands, search and
// export, sub-agents in the history, waiting messages over a restart, a conversation changed from outside, and switching between terminal and chat.
// The Agent SDK is a scripted stand-in and the terminal a fake PTY: no program is started. Temporary data folder and agent homes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-phase2-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_CLAUDE_BIN']) delete process.env[name];
require('../test-support/agent-homes').useTemporaryAgentHomes();

const fakePty = require('../test-support/fake-pty').installFakePty();
const db = require('../db');
const terminal = require('../routes/terminal');
const engineTasks = require('../services/engine-tasks');
const { createClaudeChatHost } = require('../services/claude-chat');
const { createFakeSdk } = require('../test-support/fake-claude-sdk');
const { historyPage, lastMessageUuid } = require('../lib/claude-transcript');
const { runInWorker } = require('../lib/chat-transcript-worker');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const sdk = createFakeSdk();
const newHost = (options = {}) => createClaudeChatHost({ adapter: terminal.chatAdapter, loadSdk: sdk.loadSdk, log: { warn() {} }, ...options });
let host = newHost();
terminal.setChatHost(host);
const alive = setInterval(() => {}, 1000);
test.after(() => { clearInterval(alive); terminal.shutdownTerminals(); fakePty.restore(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, what) {
  for (let i = 0; i < 400; i += 1) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail(`${what} did not happen`);
}
const task = engineTasks.createTask('owner', { title: 'Phase two' });
const work = fs.realpathSync(task.work_dir);
const newChat = () => terminal.createTerminal(task.id, { agent: 'claude', ui: 'chat' }).terminal_id;
const row = id => db.prepare('SELECT * FROM task_terminals WHERE terminal_id = ?').get(id);
const project = () => path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
let serial = 0;
const entryOf = (type, content, extra = {}) => ({ uuid: `u${++serial}`, parentUuid: serial > 1 ? `u${serial - 1}` : null, type, message: { role: type, content }, cwd: work, timestamp: new Date(1700000000000 + serial * 1000).toISOString(), ...extra });
function write(sessionId, entries) {
  fs.mkdirSync(project(), { recursive: true });
  fs.appendFileSync(path.join(project(), `${sessionId}.jsonl`), entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
}
const eventsOf = id => { const list = []; const stream = host.subscribe(task.id, id, 0, text => list.push(JSON.parse(text))); list.unshift(...stream.replay.map(JSON.parse)); return list; };
let messages = 0;
async function say(id, text, extra = {}) {
  const count = sdk.queries.length;
  const live = host.snapshot(task.id, id).live;
  host.submit(task.id, id, { id: `m${++messages}`, text, ...extra });
  if (!live) await until(() => sdk.queries.length > count && sdk.last().received.length, 'the process');
  return sdk.last();
}
async function finish(query, id, result = {}) {
  query.result(result);
  query.state('idle');
  await until(() => host.snapshot(task.id, id).state === 'idle' && !host.snapshot(task.id, id).queue.length, 'idle');
}
const code = async run => { try { await run(); } catch (error) { return error.message; } return null; };

test('attachments: documents by value or from the working folder, nothing outside it', async () => {
  const id = newChat();
  fs.writeFileSync(path.join(work, 'notes.txt'), 'first line\n');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'x');
  fs.symlinkSync(path.join(root, 'outside.txt'), path.join(work, 'link.txt'));
  for (const file of [{ path: '../outside.txt' }, { path: path.join(root, 'outside.txt') }, { path: 'link.txt' }, { path: 'missing' }]) {
    assert.equal(await code(() => host.submit(task.id, id, { id: 'x', text: 'a', files: [file] })), 'CHAT_ATTACHMENT_NOT_FOUND', file.path);
  }
  assert.equal(await code(() => host.submit(task.id, id, { id: 'x', files: [{ name: 'a.bin', media_type: 'application/zip', data: 'AAAA' }] })), 'CHAT_ATTACHMENT_UNSUPPORTED');
  assert.equal(await code(() => host.submit(task.id, id, { id: 'x', files: [{ name: 'a.txt', media_type: 'text/plain', data: Buffer.alloc(1024 * 1024 + 1, 65).toString('base64') }] })), 'CHAT_MESSAGE_TOO_LARGE');
  const query = await say(id, 'read these', { files: [{ path: 'notes.txt' }, { name: 'paper.pdf', media_type: 'application/pdf', data: Buffer.from('%PDF-1.4 x').toString('base64') }] });
  const { content } = query.received[0].message;
  assert.deepEqual(content.map(block => [block.type, block.title, block.source?.type]), [['document', 'notes.txt', 'text'], ['document', 'paper.pdf', 'base64'], ['text', undefined, undefined]]);
  assert.equal(content[0].source.data, 'first line\n');
  assert.deepEqual(eventsOf(id).find(event => event.type === 'user').files, [{ name: 'notes.txt', kind: 'text' }, { name: 'paper.pdf', kind: 'pdf' }]);
  await finish(query, id);
  host.stop(task.id, id);
});

test('usage, the to-do list and background tasks: in the snapshot and as events', async () => {
  const id = newChat();
  const query = await say(id, 'plan it');
  query.init();
  query.toolUse('TaskCreate', { subject: 'Build it' }, 'toolu_1');
  query.emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] }, tool_use_result: { task: { id: '7', subject: 'Build it' } }, parent_tool_use_id: null });
  query.toolUse('TaskUpdate', { taskId: '7', status: 'in_progress' }, 'toolu_2');
  query.toolResult('toolu_2', 'ok');
  await until(() => host.snapshot(task.id, id).todos[0]?.status === 'in_progress', 'the list');
  assert.deepEqual(host.snapshot(task.id, id).todos, [{ id: '7', content: 'Build it', status: 'in_progress' }]);
  query.toolUse('TodoWrite', { todos: [{ content: 'a', status: 'completed', activeForm: 'doing a' }] }, 'toolu_3');
  await until(() => host.snapshot(task.id, id).todos[0]?.content === 'a', 'the whole list');
  const log = path.join(root, 'task.log');
  fs.writeFileSync(log, 'line\ntoken=abcdef123456\n');
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 't9', description: 'server', task_type: 'local_bash', is_backgrounded: true });
  query.emit({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed', output_file: log, summary: 'done' });
  await until(() => host.snapshot(task.id, id).tasks[0]?.status === 'completed', 'the task');
  assert.deepEqual([host.snapshot(task.id, id).tasks[0].description, host.snapshot(task.id, id).tasks[0].background], ['server', true]);
  assert.match(host.taskOutput(task.id, id, 'b1').output, /^line\ntoken=\[redacted\]/);
  // What the command says of its progress (routes/tcli-progress.js): kept on its task, sent as an event, secrets masked.
  assert.equal(terminal.chatProgress(task.id, id, 'b1', { done: 2, total: 5, fails: ['token=abcdef123456'] }), true);
  assert.deepEqual([host.snapshot(task.id, id).tasks[0].progress.done, host.snapshot(task.id, id).tasks[0].progress.fails], [2, ['token=[redacted]']]);
  assert.equal(eventsOf(id).filter(event => event.type === 'tasks').pop().tasks[0].progress.total, 5);
  assert.equal(terminal.chatProgress(task.id, 'nosuch', 'b1', { done: 2, total: 5 }), false);
  assert.equal(await code(() => host.taskOutput(task.id, id, 'zz')), 'CHAT_TASK_NOT_FOUND');
  await finish(query, id, {
    total_cost_usd: 0.2, duration_ms: 1500, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
    modelUsage: { one: { inputTokens: 100, outputTokens: 200, cacheReadInputTokens: 300, cacheCreationInputTokens: 400 } },
  });
  const { usage } = host.snapshot(task.id, id);
  assert.deepEqual(usage.session, { input_tokens: 100, output_tokens: 200, cache_read_tokens: 300, cache_write_tokens: 400, cost_usd: 0.2, turns: 1, duration_ms: 1500 });
  assert.deepEqual([usage.last_turn.input_tokens, usage.last_turn.cost_usd], [10, 0.2]);
  assert.ok(eventsOf(id).some(event => event.type === 'usage') && eventsOf(id).some(event => event.type === 'todos') && eventsOf(id).some(event => event.type === 'tasks'));
  host.stop(task.id, id);
  // A server that starts again knows the totals.
  assert.equal(newHost().snapshot(task.id, id).usage.session.turns, 1);
  // Without a cost there is none, not zero.
  const other = newChat();
  const second = await say(other, 'hi');
  await finish(second, other, { total_cost_usd: 0 });
  assert.equal(host.snapshot(task.id, other).usage.session.cost_usd, null);
  host.stop(task.id, other);
});

test('commands: from the session, then from its folder before Claude has run', async () => {
  const id = newChat();
  fs.mkdirSync(path.join(work, '.claude', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(work, '.claude', 'commands', 'ship.md'), 'x');
  sdk.commands = [{ name: 'compact', description: 'Compact', argumentHint: '<what>', builtin: true }, { name: 'ship', description: 'Ship' }, { name: 'theme', builtin: true }, { name: 'kit:lint' }];
  const query = await say(id, 'hi');
  query.init({ terminal_slash_commands: ['theme'], skills: [] });
  await until(() => host.commands(task.id, id).commands.slice(0, 4).length === 4 && host.commands(task.id, id).commands[2].name === 'theme' && !host.commands(task.id, id).commands[2].usable_in_chat, 'the list');
  const { commands: all, known } = host.commands(task.id, id);
  assert.equal(known, 'session');
  const commands = all.slice(0, 4); // what Claude Code reports; the ones T-Agent adds follow (lib/chat-command-places.js)
  assert.ok(all.slice(4).every(item => item.place && item.source === 'builtin'));
  assert.deepEqual(commands.map(item => [item.name, item.source, item.usable_in_chat]), [['compact', 'builtin', true], ['ship', 'project', true], ['theme', 'builtin', false], ['kit:lint', 'plugin', true]]);
  assert.equal(commands[2].reason, 'terminal_only');
  await finish(query, id);
  host.stop(task.id, id);
  const count = sdk.queries.length;
  const later = newChat();
  assert.deepEqual([host.commands(task.id, later).known, host.commands(task.id, later).commands.filter(item => !item.place || item.name === 'theme').length], ['folder', 4]);
  assert.equal(sdk.queries.length, count, 'no process for it');
});

test('search and export over the whole transcript, sub-agents included', async () => {
  const id = newChat();
  const sessionId = row(id).agent_session_id;
  serial = 0;
  write(sessionId, [
    entryOf('user', '\u8bf7\u68c0\u67e5 Needle \u5728\u54ea\u91cc'),
    entryOf('assistant', [{ type: 'thinking', thinking: 'secretly' }, { type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { description: 'look' } }]),
    entryOf('user', [{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'found the needle' }], { toolUseResult: { agentId: 'abc1' } }),
    entryOf('assistant', [{ type: 'text', text: 'The NEEDLE is here. password=hunter22222' }]),
  ]);
  fs.mkdirSync(path.join(project(), sessionId, 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(project(), sessionId, 'subagents', 'agent-abc1.jsonl'), `${JSON.stringify({ uuid: 's1', parentUuid: null, isSidechain: true, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'sub needle' }] } })}\n`);
  const page = historyPage(path.join(project(), `${sessionId}.jsonl`), {});
  assert.deepEqual(page.messages.map(message => [message.uuid, message.parent_tool_use_id]), [['u1', null], ['u2', null], ['s1', 'toolu_a'], ['u3', null], ['u4', null]]);
  const first = await host.search(task.id, id, { q: 'needle', limit: 2 });
  assert.deepEqual(first.matches.map(match => [match.uuid, match.kind]), [['u4', 'assistant'], ['u3', 'tool_result']]);
  assert.equal(first.matches[0].snippet.slice(...first.matches[0].ranges[0]), 'NEEDLE');
  const rest = await host.search(task.id, id, { q: 'needle', before: first.next });
  assert.deepEqual([rest.matches.map(match => match.uuid), rest.next], [['s1', 'u1'], null]);
  assert.equal((await host.search(task.id, id, { q: '\u68c0\u67e5' })).matches.length, 1);
  assert.equal(await code(() => host.search(task.id, id, { q: ' ' })), 'CHAT_SEARCH_INVALID');
  const md = await host.exportAs(task.id, id, { format: 'md' });
  assert.match(md.filename, /^Claude.*\.md$/);
  assert.ok(md.body.includes('## You') && md.body.includes('- `Agent` look') && md.body.includes('<details>'));
  assert.ok(!md.body.includes('secretly') && !md.body.includes('hunter22222'));
  assert.ok((await host.exportAs(task.id, id, { format: 'md', thinking: true })).body.includes('secretly'));
  const json = JSON.parse((await host.exportAs(task.id, id, { format: 'json' })).body);
  assert.equal(json.messages.length, 5);
  assert.ok(!JSON.stringify(json).includes('hunter22222'));
  assert.equal(await code(() => host.exportAs(task.id, id, { format: 'pdf' })), 'CHAT_EXPORT_INVALID');
});

test('a background task notice is not found or exported as something the person said', async () => {
  const id = newChat();
  const sessionId = row(id).agent_session_id;
  const text = '<task-notification>\n<task-id>t1</task-id>\n<status>completed</status>\n<summary>Agent "Count zebras" finished</summary>\n</task-notification>';
  write(sessionId, [
    entryOf('user', 'Count the zebras', { origin: { kind: 'human' } }),
    entryOf('user', text, { origin: { kind: 'task-notification' } }),
    entryOf('user', text.replace('Count', 'Old count')),
    entryOf('assistant', [{ type: 'text', text: 'Seven zebras.' }]),
  ]);
  const found = await host.search(task.id, id, { q: 'zebras' });
  assert.deepEqual(found.matches.map(match => match.kind), ['assistant', 'user']);
  const md = await host.exportAs(task.id, id, { format: 'md' });
  assert.ok(md.body.includes('Count the zebras') && !md.body.includes('task-notification'));
  const json = JSON.parse((await host.exportAs(task.id, id, { format: 'json' })).body);
  assert.deepEqual(json.messages.map(message => message.origin), ['human', 'task-notification', undefined, undefined]);
});

test('a conversation written from outside is read again: the next message starts a new process', async () => {
  const id = newChat();
  const sessionId = row(id).agent_session_id;
  write(sessionId, [{ ...entryOf('assistant', [{ type: 'text', text: 'ours' }]), parentUuid: null }]);
  const query = await say(id, 'one');
  await finish(query, id);
  write(sessionId, [entryOf('user', 'typed in a terminal with /resume')]);
  const count = sdk.queries.length;
  host.submit(task.id, id, { id: 'after', text: 'two' });
  await until(() => sdk.queries.length === count + 1, 'a new process');
  assert.equal(query.closed, true);
  assert.equal(sdk.last().options.resume, sessionId);
  host.stop(task.id, id);
});

test('waiting messages survive a restart, with their attachments, and go with the row', async () => {
  const id = newChat();
  const query = await say(id, 'long work');
  host.submit(task.id, id, { id: 'w1', text: 'then this', images: [{ media_type: 'image/png', data: 'aGVsbG8=' }] });
  host.submit(task.id, id, { id: 'w2', text: 'and this', priority: 'later', files: [{ name: 'a.txt', media_type: 'text/plain', data: 'aGk=' }] });
  const stored = () => db.prepare('SELECT id FROM claude_chat_queue WHERE terminal_id = ? ORDER BY position').all(id).map(item => item.id);
  assert.deepEqual(stored(), ['w1', 'w2']);
  host.dispose();
  assert.equal(query.closed, true);
  host = newHost();
  terminal.setChatHost(host);
  assert.deepEqual(host.snapshot(task.id, id).queue.map(item => [item.id, item.images, item.files?.[0].name]), [['w1', 1, undefined], ['w2', 0, 'a.txt']]);
  const count = sdk.queries.length;
  assert.equal(host.resumeQueue(task.id, id), true);
  await until(() => sdk.queries.length > count && sdk.last().received.length, 'the first waiting message');
  assert.equal(sdk.last().received[0].message.content[0].source.data, 'aGVsbG8=');
  await finish(sdk.last(), id).catch(() => {});
  await until(() => sdk.last().received.length === 2, 'the second');
  assert.deepEqual(stored(), []);
  await finish(sdk.last(), id);
  host.submit(task.id, id, { id: 'w3', text: 'x' });
  host.submit(task.id, id, { id: 'w4', text: 'y', priority: 'later' });
  assert.ok(stored().length);
  terminal.controlSession(task.id, 'delete', id);
  assert.deepEqual(stored(), []);
});

test('switching: chat to terminal and back, never two writers', async () => {
  const id = newChat();
  const sessionId = row(id).agent_session_id;
  write(sessionId, [{ ...entryOf('assistant', [{ type: 'text', text: 'hi' }]), parentUuid: null }]);
  const child = new EventEmitter();
  Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), kill() {} });
  host.dispose();
  host = newHost({ spawn: () => child });
  terminal.setChatHost(host);
  await host.settings(task.id, id, { model: 'opus[1m]', effort: 'high' });
  const query = await say(id, 'work');
  query.options.spawnClaudeCodeProcess({ command: 'claude', args: [], env: {} });
  const events = eventsOf(id);
  assert.equal(await code(() => terminal.switchSessionUi(task.id, id, { ui: 'terminal' })), 'CHAT_SESSION_BUSY');
  const before = fakePty.made.length;
  const switched = terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true });
  await until(() => query.closed, 'the end of the chat process');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(fakePty.made.length, before, 'no terminal while the program still runs');
  assert.equal(await code(() => host.submit(task.id, id, { id: 'during', text: 'x' })), 'CHAT_SWITCHING');
  assert.equal(await code(() => terminal.switchSessionUi(task.id, id, { ui: 'terminal' })), 'CHAT_SWITCHING');
  child.exitCode = 0;
  child.emit('exit', 0);
  assert.deepEqual(await switched, { terminal_id: id, ui: 'terminal', changed: true, dropped: 0, continued: true });
  assert.equal(row(id).ui, null);
  assert.deepEqual(events.at(-1).type, 'switched');
  const pty = fakePty.made.at(-1);
  await until(() => pty.typed.includes('--resume'), 'the resume command');
  assert.match(pty.typed, new RegExp(`claude --resume ${sessionId} --model 'opus\\[1m\\]' --effort 'high'`));
  assert.deepEqual(await terminal.switchSessionUi(task.id, id, { ui: 'terminal' }), { terminal_id: id, ui: 'terminal', changed: false, dropped: 0 });

  // Back: the shell ends the way closing it does, and only then is the row a chat.
  const closed = [];
  const ws = { readyState: 1, OPEN: 1, send() {}, on() {}, close: (status, reason) => closed.push([status, reason]) };
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${task.id}&terminalId=${id}&clientId=a` }, { login: 'owner' }, task.id, id);
  assert.deepEqual(await terminal.switchSessionUi(task.id, id, { ui: 'chat' }), { terminal_id: id, ui: 'chat', changed: true, dropped: 0 });
  assert.equal(pty.ended, true);
  assert.deepEqual(closed, [[4011, 'SWITCHED_TO_CHAT']]);
  assert.deepEqual([row(id).ui, row(id).agent_session_id, row(id).title !== null], ['chat', sessionId, true]);
  const next = await say(id, 'go on');
  assert.equal(next.options.resume, sessionId);
  await finish(next, id);
  host.stop(task.id, id);

  const plain = terminal.createTerminal(task.id, {}).terminal_id;
  assert.equal(await code(() => terminal.switchSessionUi(task.id, plain, { ui: 'chat' })), 'CHAT_SWITCH_UNSUPPORTED');
  assert.equal(await code(() => terminal.switchSessionUi(task.id, id, { ui: 'x' })), 'INVALID_SESSION_UI');
});

test('history order with a sub-agent in the background: what it writes after the call was answered comes where it was written', () => {
  const sessionId = '00000000-0000-4000-8000-000000000001';
  const at = seconds => new Date(1700000000000 + seconds * 1000).toISOString();
  const line = (uuid, parentUuid, type, content, time, extra = {}) => ({ uuid, parentUuid, type, message: { role: type, content }, timestamp: at(time), ...extra });
  write(sessionId, [
    line('m1', null, 'user', 'go', 1),
    line('m2', 'm1', 'assistant', [{ type: 'tool_use', id: 'toolu_bg', name: 'Agent', input: {} }], 2),
    line('m3', 'm2', 'user', [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'launched' }], 3, { toolUseResult: { isAsync: true, agentId: 'bg1' } }),
    line('m4', 'm3', 'assistant', [{ type: 'text', text: 'meanwhile' }], 5),
    line('m5', 'm4', 'assistant', [{ type: 'text', text: 'later' }], 9),
  ]);
  fs.mkdirSync(path.join(project(), sessionId, 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(project(), sessionId, 'subagents', 'agent-bg1.jsonl'),
    [line('s1', null, 'user', 'task', 2.5), line('s2', 's1', 'assistant', 'a', 4), line('s3', 's2', 'assistant', 'b', 7), line('s4', 's3', 'assistant', 'c', 12)]
      .map(entry => `${JSON.stringify({ ...entry, isSidechain: true })}\n`).join(''));
  const file = path.join(project(), `${sessionId}.jsonl`);
  const uuids = page => page.messages.map(message => message.uuid);
  const all = historyPage(file, {});
  assert.deepEqual(uuids(all), ['m1', 'm2', 's1', 'm3', 's2', 'm4', 's3', 'm5', 's4']);
  assert.ok(all.messages.every((message, i) => !i || message.timestamp >= all.messages[i - 1].timestamp));
  // Pages of any size give every message once, with a main-thread cursor. What a sub-agent wrote goes with the page of its call, at its end when it
  // was written after it: the page draws it under the call, so the order on the screen is the same.
  for (const limit of [1, 2, 3]) {
    let found = [];
    let before = null;
    do {
      const page = historyPage(file, { before, limit });
      const own = uuids(page).filter(uuid => uuid.startsWith('s'));
      assert.deepEqual(own, uuids(page).includes('m2') ? ['s1', 's2', 's3', 's4'] : [], `pages of ${limit}`);
      found = [...uuids(page), ...found];
      before = page.next;
      assert.ok(!before || before.startsWith('m'));
    } while (before);
    assert.deepEqual([...found].sort(), [...uuids(all)].sort(), `pages of ${limit}`);
  }
});

test('the newest message is read from the end of the file, and late lines are not messages', () => {
  const file = path.join(root, 'tail.jsonl');
  const line = entry => `${JSON.stringify(entry)}\n`;
  const message = (uuid, size = 1) => line({ uuid, type: 'assistant', message: { role: 'assistant', content: 'x'.repeat(size) } });
  fs.writeFileSync(file, message('a') + message('big', 300 * 1024));
  assert.equal(lastMessageUuid(file), 'big', 'a line larger than the first window');
  fs.appendFileSync(file, line({ type: 'summary', summary: 's', leafUuid: 'big' }) + line({ type: 'custom-title', customTitle: 't' }) + line({ uuid: 'sys', type: 'system', subtype: 'turn_duration' })
    + line({ uuid: 'side', type: 'assistant', isSidechain: true, message: {} }) + '{"uuid":"half');
  assert.equal(lastMessageUuid(file), 'big');
  assert.equal(lastMessageUuid(path.join(root, 'no-such-file')), null);
});

test('a transcript of 70 MB leaves the main thread free: history, a message and a turn end', { timeout: 60000 }, async () => {
  const id = newChat();
  const sessionId = row(id).agent_session_id;
  fs.mkdirSync(project(), { recursive: true });
  const file = path.join(project(), `${sessionId}.jsonl`);
  const filler = 'lorem ipsum '.repeat(20);
  const out = fs.openSync(file, 'w');
  let parent = null;
  for (let size = 0, n = 0; size < 70 * 1024 * 1024;) {
    let chunk = '';
    for (let k = 0; k < 500; k += 1, n += 1) {
      const type = n % 2 ? 'assistant' : 'user';
      // Shaped like real entries (nested blocks, many keys): reading one such file on the main thread takes several times the limit.
      const content = [{ type: 'text', text: filler }, ...Array.from({ length: 6 }, (_, i) => ({ type: 'text', text: `part ${i}`, extra: { index: i, list: [n, i], flag: false } }))];
      chunk += `${JSON.stringify({ uuid: `big${n}`, parentUuid: parent, type, message: { role: type, content }, cwd: work, timestamp: new Date(1700000000000 + n).toISOString() })}\n`;
      parent = `big${n}`;
    }
    size += chunk.length;
    fs.writeSync(out, chunk);
  }
  fs.closeSync(out);
  const rest = () => new Promise(resolve => setTimeout(resolve, 100));
  // The longest time the event loop could not run anything while `run` went on.
  async function held(what, run) {
    await rest();
    const delay = monitorEventLoopDelay({ resolution: 5 });
    delay.enable();
    await rest();
    await run();
    await rest();
    delay.disable();
    const longest = delay.max / 1e6;
    assert.ok(longest < 100, `${what} held the main thread for ${Math.round(longest)} ms`);
  }
  await held('the first look at the session', () => host.snapshot(task.id, id));
  await held('a history page', async () => {
    const [first, same] = await Promise.all([host.history(task.id, id, { limit: 100 }), host.history(task.id, id, { limit: 100 })]);
    assert.equal(first.messages.length, 100);
    assert.equal(first, same, 'one read for both');
  });
  let query;
  await held('the first message', async () => { query = await say(id, 'one'); });
  await held('a turn end', () => finish(query, id));
  await held('a message to the running process', async () => { host.submit(task.id, id, { id: 'big-two', text: 'two' }); await until(() => query.received.length === 2, 'the message'); });
  await finish(query, id);
  assert.equal(query.closed, false, 'nothing wrote from outside');
  host.stop(task.id, id);
  await runInWorker('todos', file, {}, 30000); // its worker is done before the file goes
  fs.rmSync(file);
});

test('a command that runs gives its output from Claude Code itself; a monitor has the time of its last event', async () => {
  host = newHost({ monitorMs: 20, taskOutputMs: 50 });
  terminal.setChatHost(host);
  const id = newChat();
  const query = await say(id, 'watch it');
  query.init();
  query.toolUse('Monitor', { description: 'CI', command: 'x' }, 'toolu_mon');
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'w1', tool_use_id: 'toolu_mon', description: 'CI', task_type: 'local_bash', is_backgrounded: true });
  await until(() => host.snapshot(task.id, id).tasks.length, 'the monitor');
  assert.equal(host.snapshot(task.id, id).tasks[0].monitor, true);
  query.getTaskOutput = async taskId => ({ output: `\u001b[32mok\u001b[0m ${taskId}\ntoken=abcdef123456\n`, total_bytes: 9, truncated: false });
  assert.match((await host.taskOutput(task.id, id, 'w1')).output, /^ok w1\ntoken=\[redacted\]/);
  query.getTaskOutput = () => new Promise(() => {});
  assert.equal(await code(() => host.taskOutput(task.id, id, 'w1')), 'CHAT_TASK_NOT_FOUND', 'a program that says nothing');
  query.getTaskOutput = async () => { throw new Error('unknown request'); };
  assert.equal(await code(() => host.taskOutput(task.id, id, 'w1')), 'CHAT_TASK_NOT_FOUND', 'a program that cannot');
  write(row(id).agent_session_id, [{ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(Date.now() + 1000).toISOString(), content: '<task-notification>\n<task-id>w1</task-id>\n<event>tick</event>\n</task-notification>' }]);
  await until(() => host.snapshot(task.id, id).tasks[0].last_event_at, 'the last event');
  await finish(query, id);
  host.stop(task.id, id);
});

// ---- rewind, fork, search places (docs/design/claude-chat-history.md) ----
const said = (role, content) => ({ uuid: require('node:crypto').randomUUID(), type: role, message: { role, content }, cwd: work, timestamp: new Date().toISOString() });
const chain = entries => entries.map((entry, index) => ({ ...entry, parentUuid: index ? entries[index - 1].uuid : null }));
// A chat of two turns that ran and ended: its transcript, and its row.
async function twoTurns() {
  const id = newChat();
  const query = await say(id, 'first');
  query.init();
  await finish(query, id);
  host.stop(task.id, id);
  const session = row(id).agent_session_id;
  const entries = chain([said('user', 'first'), said('assistant', [{ type: 'text', text: 'one' }]), said('user', 'second build'), said('assistant', [{ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'npm run build' } }]), said('user', [{ type: 'tool_result', tool_use_id: 'toolu_b', content: 'built' }]), said('assistant', [{ type: 'text', text: 'two' }])]);
  write(session, entries);
  return { id, session, entries };
}
const texts = async id => (await host.history(task.id, id, {})).messages.map(message => (typeof message.message.content === 'string' ? message.message.content : message.message.content[0].text)).filter(Boolean);

test('rewind: the preview, the cut until the next message, undo, and the start that goes back', async () => {
  const { id, session, entries } = await twoTurns();
  const second = entries[2].uuid;
  const preview = await host.rewindPreview(task.id, id, { message_id: second });
  assert.deepEqual([preview.conversation.ok, preview.count, preview.files.ok, preview.files.total], [true, 1, true, 1]);
  assert.equal(sdk.last().options.enableFileCheckpointing, true);
  assert.equal(await code(() => host.rewind(task.id, id, { message_id: second, mode: 'all' })), 'CHAT_REWIND_INVALID');
  assert.equal(await code(() => host.rewind(task.id, id, { message_id: 'nosuch', mode: 'both' })), 'CHAT_REWIND_NOT_FOUND');
  assert.equal(await code(() => host.undoRewind(task.id, id)), 'CHAT_REWIND_NOTHING');
  const done = await host.rewind(task.id, id, { message_id: second, mode: 'both' });
  assert.deepEqual([done.ok, done.files, done.count], [true, 1, 1]);
  assert.deepEqual(await texts(id), ['first', 'one']);
  assert.equal(host.snapshot(task.id, id).info.rewound.count, 1);
  assert.equal((await host.search(task.id, id, { q: 'build' })).matches.length, 0, 'search stops at the cut');
  host.undoRewind(task.id, id);
  assert.equal(host.snapshot(task.id, id).info.rewound, null);
  assert.ok((await texts(id)).includes('two'));
  // Again, the conversation alone, then the next message: it resumes at the entry before the message, in the same session.
  await host.rewind(task.id, id, { message_id: second, mode: 'conversation' });
  const query = await say(id, 'another way');
  assert.deepEqual([query.options.resume, query.options.resumeSessionAt], [session, entries[1].uuid]);
  assert.equal(host.snapshot(task.id, id).info.rewound, null, 'no undo after the send');
  query.init();
  await finish(query, id);
  assert.equal(await code(() => host.undoRewind(task.id, id)), 'CHAT_REWIND_NOTHING');
  host.stop(task.id, id);
});

test('rewind: the first message starts a new conversation; a running turn refuses', async () => {
  const { id, session, entries } = await twoTurns();
  const running = await say(id, 'busy');
  assert.equal(await code(() => host.rewind(task.id, id, { message_id: entries[0].uuid, mode: 'conversation' })), 'CHAT_SESSION_BUSY');
  running.init();
  await finish(running, id);
  host.stop(task.id, id);
  await host.rewind(task.id, id, { message_id: entries[0].uuid, mode: 'conversation' });
  assert.deepEqual(await texts(id), []);
  const query = await say(id, 'from the start');
  assert.equal(query.options.resume, undefined);
  assert.notEqual(query.options.sessionId, session);
  query.init();
  await finish(query, id);
  assert.equal(row(id).agent_session_id, query.options.sessionId);
  host.stop(task.id, id);
});

test('edit: cuts the conversation alone when idle, and stops a running turn first', async () => {
  const { id, entries } = await twoTurns();
  const second = entries[2].uuid;
  const idle = await host.editMessage(task.id, id, { message_id: second });
  assert.deepEqual([idle.ok, idle.count, idle.stopped], [true, 1, false]);
  assert.deepEqual(await texts(id), ['first', 'one']);
  assert.equal(host.snapshot(task.id, id).info.rewound.files, false);
  host.undoRewind(task.id, id);
  const running = await say(id, 'busy');
  running.init();
  const edited = host.editMessage(task.id, id, { message_id: second });
  await until(() => running.calls.some(call => call[0] === 'interrupt'), 'the stop');
  assert.equal(await code(() => host.submit(task.id, id, { id: 'meanwhile', text: 'x' })), 'CHAT_SWITCHING', 'nothing goes in while it stops');
  running.result({ subtype: 'error_during_execution', result: undefined });
  running.state('idle');
  assert.deepEqual([(await edited).stopped, await texts(id)], [true, ['first', 'one']]);
  assert.equal(host.snapshot(task.id, id).state, 'idle');
  host.stop(task.id, id);
});

test('edit: what would refuse the cut is asked before Claude is stopped', async () => {
  const { id, entries, session } = await twoTurns();
  const running = await say(id, 'busy');
  running.init();
  const stops = () => running.calls.filter(call => call[0] === 'interrupt').length;
  const edit = message => code(() => host.editMessage(task.id, id, { message_id: message }));
  assert.equal(await edit('nosuch'), 'CHAT_REWIND_NOT_FOUND');
  // A message waits: it would be sent after the stop.
  host.submit(task.id, id, { id: 'waits', text: 'later', priority: 'later' });
  assert.equal(await edit(entries[2].uuid), 'CHAT_SESSION_BUSY');
  host.takeBack(task.id, id, 'waits');
  // Added while Claude worked.
  const added = entryOf('user', 'added', { type: 'attachment', attachment: { type: 'queued_command', prompt: 'added', source_uuid: '11111111-1111-4111-8111-111111111111' } });
  added.parentUuid = entries.at(-1).uuid;
  write(session, [added, entryOf('assistant', [{ type: 'text', text: 'three' }])]);
  assert.equal(await edit('11111111-1111-4111-8111-111111111111'), 'CHAT_REWIND_MID_TURN');
  write(session, [entryOf('system', null, { subtype: 'compact_boundary' }), entryOf('assistant', [{ type: 'text', text: 'after the compaction' }])]);
  assert.equal(await edit(entries[2].uuid), 'CHAT_REWIND_COMPACTED');
  running.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash' }] });
  await until(() => host.snapshot(task.id, id).tasks !== null && stops() === 0, 'the tasks');
  await tick();
  assert.equal(await edit(entries[2].uuid), 'CHAT_SESSION_BUSY');
  assert.equal(stops(), 0, 'Claude was never stopped');
  assert.equal(host.snapshot(task.id, id).info.rewound, null, 'nothing was removed');
  running.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  await finish(running, id);
  host.stop(task.id, id);
});

test('fork: a new session that reads its source until its first message', async () => {
  const { id, session, entries } = await twoTurns();
  const fork = await host.fork(task.id, id, { message_id: entries[2].uuid });
  assert.match(fork.title, / \(fork\)$/);
  assert.deepEqual(await texts(fork.terminal_id), ['first', 'one']);
  assert.equal(host.snapshot(task.id, fork.terminal_id).info.forked_from.terminal_id, id);
  const query = await say(fork.terminal_id, 'try it');
  assert.deepEqual([query.options.resume, query.options.forkSession, query.options.resumeSessionAt], [session, true, entries[1].uuid]);
  assert.equal(query.options.sessionId, row(fork.terminal_id).agent_session_id);
  query.init();
  await finish(query, fork.terminal_id);
  const whole = await host.fork(task.id, id, {});
  assert.ok((await texts(whole.terminal_id)).includes('two'));
  host.stop(task.id, fork.terminal_id);
});

test('the switch to the terminal waits while a rewind is pending or a fork has not started', async () => {
  const { id, entries } = await twoTurns();
  await host.rewind(task.id, id, { message_id: entries[2].uuid, mode: 'conversation' });
  assert.equal(await code(() => terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true })), 'CHAT_SWITCH_REWOUND');
  host.undoRewind(task.id, id);
  const fork = await host.fork(task.id, id, {});
  assert.equal(await code(() => terminal.switchSessionUi(task.id, fork.terminal_id, { ui: 'terminal' })), 'CHAT_SWITCH_FORK_PENDING');
});
