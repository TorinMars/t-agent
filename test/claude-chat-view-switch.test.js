// What a forced switch between terminal and chat does besides switching ("Switching between terminal and chat" in docs/design/claude-chat.md): the
// continue prompt into the new view, the waiting messages that go back to the person, and what a refusal says. The Agent SDK is a scripted stand-in
// and the terminal a fake PTY: no program is started. Temporary data folder and agent homes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-view-switch-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_CLAUDE_BIN']) delete process.env[name];
require('../test-support/agent-homes').useTemporaryAgentHomes();

const { createClaudeChatSwitch } = require('../services/claude-chat-switch');
const { installFakePty, INPUT_BOX } = require('../test-support/fake-pty');
const fakePty = installFakePty();
const db = require('../db');
const terminal = require('../routes/terminal');
const engineTasks = require('../services/engine-tasks');
const { createClaudeChatHost } = require('../services/claude-chat');
const { SWITCH_CONTINUE_TEXT } = require('../services/claude-chat-switch');
const { createFakeSdk } = require('../test-support/fake-claude-sdk');

const sdk = createFakeSdk();
const host = createClaudeChatHost({ adapter: terminal.chatAdapter, loadSdk: sdk.loadSdk, log: { warn() {} } });
terminal.setChatHost(host);
terminal.setHookEndpoint('http://127.0.0.1:4567/hooks/terminal-activity');
terminal.restoreSessions({ log() {}, continues: { pollMs: 5, minAgeMs: 0, intervalMs: 0 } });
terminal.setInputBoxStableMs(0); // how long the box rests is test/claude-screen.test.js's
const alive = setInterval(() => {}, 1000);
test.after(() => { clearInterval(alive); terminal.shutdownTerminals(); fakePty.restore(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, rounds = 400) {
  for (let i = 0; i < rounds; i += 1) { if (check()) return; await wait(5); }
  assert.fail(`${what} did not happen`);
}
const task = engineTasks.createTask('owner', { title: 'Views' });
const work = fs.realpathSync(task.work_dir);
const row = id => db.prepare('SELECT * FROM task_terminals WHERE terminal_id = ?').get(id);
const transcript = sessionId => {
  const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), `${JSON.stringify({ uuid: 'u1', parentUuid: null, type: 'user', message: { role: 'user', content: 'hi' }, cwd: work, timestamp: new Date().toISOString() })}\n`);
};
let messages = 0;
const say = async (id, text) => {
  const count = sdk.queries.length;
  const live = host.snapshot(task.id, id).live;
  host.submit(task.id, id, { id: `m${++messages}`, text });
  if (!live) await until(() => sdk.queries.length > count && sdk.last().received.length, 'the process');
  return sdk.last();
};
const newChat = () => terminal.createTerminal(task.id, { agent: 'claude', ui: 'chat' }).terminal_id;
const typedContinues = pty => pty.typed.split(SWITCH_CONTINUE_TEXT).length - 1;
const refusal = async run => { try { await run(); } catch (error) { return { code: error.message, ...error.extra }; } return null; };
// The shell of the session as a terminal page opens it, with `foreground` holding it; the hooks of its Claude report `events`.
async function openTerminal(id, events = [], foreground = 'claude') {
  const ws = { readyState: 1, OPEN: 1, send() {}, on() {}, close() {} };
  const before = fakePty.made.length;
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${task.id}&terminalId=${id}&clientId=a` }, { login: 'owner' }, task.id, id);
  const pty = fakePty.made.length > before ? fakePty.made.at(-1) : null;
  assert.ok(pty, 'a shell');
  await wait(20); // the shell's first prompt
  if (foreground) pty.process = foreground; // null: the shell itself, as the server started it
  for (const [event, kind] of events) assert.equal(terminal.reportHook(task.id, id, pty.env.TA_HOOK_TOKEN, event, undefined, kind ? { kind } : {}), 204, event);
  return pty;
}

test('chat to terminal: a running turn is typed to go on once, and the waiting messages come back', async () => {
  const id = newChat();
  const query = await say(id, 'work');
  host.submit(task.id, id, { id: 'q1', text: 'also this', priority: 'later' });
  host.submit(task.id, id, { id: 'q2', text: 'and this', priority: 'later' });
  assert.deepEqual(await refusal(() => terminal.switchSessionUi(task.id, id, { ui: 'terminal' })), { code: 'CHAT_SESSION_BUSY', state: 'running', queued: 2 });
  transcript(row(id).agent_session_id);
  const answer = await terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true });
  assert.deepEqual(answer, { terminal_id: id, ui: 'terminal', changed: true, dropped: 2, returned: ['also this', 'and this'], continued: true });
  assert.ok(query.closed);
  const pty = fakePty.made.at(-1);
  pty.process = 'claude';
  await wait(60);
  assert.equal(typedContinues(pty), 0, 'nothing is typed before the input box is there');
  pty.say(INPUT_BOX);
  await until(() => typedContinues(pty) === 1, 'the continue prompt');
  await wait(60);
  assert.equal(typedContinues(pty), 1, 'once');
});

test('a command chosen in the chat is typed into Claude\'s input box, without Enter, only once it is there', async () => {
  const id = newChat();
  const query = await say(id, 'work');
  query.result({});
  query.state('idle');
  await until(() => host.snapshot(task.id, id).state === 'idle', 'idle');
  transcript(row(id).agent_session_id);
  assert.equal((await terminal.switchSessionUi(task.id, id, { ui: 'terminal', command: '/theme' })).changed, true);
  const pty = fakePty.made.at(-1);
  pty.process = 'claude';
  await wait(700);
  assert.ok(!pty.typed.includes('/theme'), 'nothing is typed before the input box is there');
  pty.say(INPUT_BOX);
  await until(() => pty.typed.includes('/theme'), 'the command', 800);
  assert.ok(!pty.typed.includes('/theme\r'), 'never sent');
});

// A page's terminal: what it got as control messages, and keys it types.
function page(id) {
  const controls = [];
  let typing = null;
  const ws = { readyState: 1, OPEN: 1, send(data) { if (Buffer.isBuffer(data)) controls.push(JSON.parse(data.toString())); }, on(event, run) { if (event === 'message') typing = run; }, close() {} };
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${task.id}&terminalId=${id}&clientId=a&proto=2` }, { login: 'owner' }, task.id, id);
  return { controls, type: keys => typing(Buffer.from(keys), false), skipped: () => controls.filter(message => message.type === 'continue_skipped' && message.skipped).length };
}
const POINTER = '\u276f';
const CLEAR = '\x1b[2J\x1b[H';
const TRUST = ` Trust this folder?\r\n ${POINTER} No, exit\r\n   Yes, I trust this folder\r\n Enter to confirm \u00b7 Esc to cancel\r\n`;
// A session switched with a running turn, its page attached, Claude in the foreground and `drawn` on the screen.
async function switchedInto(drawn) {
  const id = newChat();
  await say(id, 'work');
  transcript(row(id).agent_session_id);
  assert.equal((await terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true })).continued, true);
  const pty = fakePty.made.at(-1);
  const view = page(id);
  await wait(30);
  pty.process = 'claude';
  pty.say(CLEAR + drawn);
  await wait(80);
  return { id, pty, view };
}

test('the question about the folder: nothing is typed, the person answers it, and the continue follows in the input box', async () => {
  const { pty, view } = await switchedInto(TRUST);
  assert.equal(typedContinues(pty), 0);
  view.type('\x1b[B');
  view.type('\r');
  await wait(30);
  pty.say(CLEAR + INPUT_BOX);
  await until(() => typedContinues(pty) === 1, 'the continue prompt');
  assert.equal(view.skipped(), 0);
});

test('a session used before Claude took input is not typed into, and its page is told, also when it attaches later', async () => {
  const { id, pty, view } = await switchedInto(` Do you want to use this API key?\r\n ${POINTER} No\r\n Esc to cancel\r\n`);
  view.type('\r');
  await until(() => view.skipped() === 1, 'the page is told');
  pty.say(CLEAR + INPUT_BOX);
  await wait(60);
  assert.equal(typedContinues(pty), 0);
  const later = page(id);
  await until(() => later.controls.some(message => message.type === 'history'), 'the history');
  assert.equal(later.controls.find(message => message.type === 'history').continue_skipped, true);
});

test('nothing of T-Agent counts a Claude at a start question as idle; a plain shell is as before', async () => {
  const id = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
  const pty = await openTerminal(id);
  pty.say(CLEAR + TRUST);
  await until(() => terminal.promptNotReady(task.id, id) === 'trust', 'the question on the server\'s screen'); // the output is parsed asynchronously
  assert.deepEqual([terminal.promptState(task.id, id), terminal.takesInput(task.id, id)], ['busy', false]);
  assert.equal(terminal.deliverySessions.inspect(task.id, id).notReady, 'trust');
  pty.say(CLEAR + INPUT_BOX);
  await until(() => terminal.takesInput(task.id, id), 'the input box on the server\'s screen');
  assert.deepEqual([terminal.promptState(task.id, id), terminal.promptNotReady(task.id, id)], ['idle', null]);
  const plain = terminal.createTerminal(task.id, {}).terminal_id;
  const shell = await openTerminal(plain, [], null);
  shell.say(CLEAR + TRUST); // words on a shell's screen change nothing
  await wait(40);
  assert.deepEqual([terminal.promptState(task.id, plain), terminal.takesInput(task.id, plain)], ['idle', true]);
});

// The screen a resumed Claude draws: the conversation in several bursts, then its input box. No turn of it has been reported.
async function resumeDraws(pty) {
  for (let at = 0; at < 8; at += 1) { pty.say(`\x1b[2J\x1b[H pineapple ${at}\r\n`); await wait(20); }
  pty.say(CLEAR + INPUT_BOX);
}
const shown = id => (terminal.activitySnapshot([task.id])[task.id] || {})[id] || 'idle';

test('a just resumed Claude is idle: not running in the lists, and it switches back without a force', async () => {
  const id = newChat();
  const query = await say(id, 'work');
  query.result({});
  query.state('idle');
  await until(() => host.snapshot(task.id, id).state === 'idle', 'idle');
  transcript(row(id).agent_session_id);
  assert.equal((await terminal.switchSessionUi(task.id, id, { ui: 'terminal' })).changed, true);
  const pty = fakePty.made.at(-1); // the switch started the shell; its page attaches
  page(id);
  await wait(20);
  pty.process = 'claude';
  await resumeDraws(pty);
  for (let i = 0; i < 25; i += 1) { assert.notEqual(shown(id), 'running'); await wait(100); } // past the trackers' slow poll
  assert.equal(terminal.promptState(task.id, id), 'idle');
  const answer = await terminal.switchSessionUi(task.id, id, { ui: 'chat' });
  assert.deepEqual([answer.ui, answer.continued], ['chat', undefined]);
});

test('before the first hook, a turn is one that Claude says is under way', async () => {
  const id = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
  const pty = await openTerminal(id);
  const busy = setInterval(() => pty.say('\x1b[2J\x1b[H working (esc to interrupt)\r\n'), 30);
  // The trackers look every 2 s while nobody watches, so the limit is well above that.
  try { await until(() => shown(id) === 'running', 'running', 2000); } finally { clearInterval(busy); }
});

test('a forced switch that cut off nothing types no continue prompt, even when the terminal reads as busy', async () => {
  const typed = [];
  const switcher = inTurn => createClaudeChatSwitch({
    row: () => ({ agent: 'claude', agent_session_id: 'c1a0de00-0000-4000-8000-000000000000' }), terminalState: () => ({ busy: true, inTurn, waiting: false }),
    isBackground: () => false, endTerminal: async () => {}, openChat() {}, changed() {}, continueTurn: (...args) => { typed.push(args); return true; },
  });
  assert.equal((await switcher(false).run(1, 'h', { ui: 'chat', force: true })).continued, undefined);
  assert.equal(typed.length, 0);
  assert.equal((await switcher(true).run(1, 'h', { ui: 'chat', force: true })).continued, true);
});

test('a screen that stays unknown is typed to as before; a question and a typed box never are', async t => {
  const debug = console.debug;
  const logged = [];
  console.debug = text => logged.push(text);
  terminal.setInputBoxStableMs(0, 3_600_000); // never yet; set to 0 below, so no look at a clock decides
  t.after(() => { console.debug = debug; terminal.setInputBoxStableMs(0); });
  const open = async drawn => {
    const id = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
    const pty = await openTerminal(id);
    pty.say(CLEAR + drawn);
    return id;
  };
  const unknown = await open('> an input box of another shape\r\n');
  const asked = await open(TRUST);
  const typed = await open(`${'\u2500'.repeat(40)}\r\n${POINTER} fix it\r\n${'\u2500'.repeat(40)}\r\n`);
  await until(() => terminal.promptNotReady(task.id, asked) === 'trust' && terminal.promptNotReady(task.id, typed) === 'typed', 'the screens'); // parsed asynchronously
  assert.equal(terminal.promptState(task.id, unknown), 'busy', 'not at once');
  terminal.setInputBoxStableMs(0, 0);
  assert.deepEqual([unknown, asked, typed].map(id => terminal.promptState(task.id, id)), ['idle', 'busy', 'busy']);
  assert.equal(logged.filter(line => /has not been recognised/.test(line)).length, 1);
});

test('a waiting message with an attachment: the refusal and the answer say that it is not kept', async () => {
  const id = newChat();
  await say(id, 'work');
  host.submit(task.id, id, { id: 'p1', text: 'look at this', priority: 'later', images: [{ media_type: 'image/png', data: 'iVBORw0KGgo=' }] });
  host.submit(task.id, id, { id: 'p2', text: 'and go on', priority: 'later' });
  assert.deepEqual(await refusal(() => terminal.switchSessionUi(task.id, id, { ui: 'terminal' })), { code: 'CHAT_SESSION_BUSY', state: 'running', queued: 2, attached: 1 });
  transcript(row(id).agent_session_id);
  const answer = await terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true });
  assert.deepEqual([answer.returned, answer.lost_attachments], [['look at this', 'and go on'], 1]);
});

test('chat to terminal: the continue prompt is never typed into a shell, and an idle switch types nothing', async () => {
  const id = newChat();
  await say(id, 'work');
  transcript(row(id).agent_session_id);
  assert.equal((await terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true })).continued, true);
  const shell = fakePty.made.at(-1); // its foreground stays the shell: Claude did not start
  await wait(120);
  assert.equal(typedContinues(shell), 0);

  const idle = newChat();
  const query = await say(idle, 'work');
  query.result({});
  query.state('idle');
  await until(() => host.snapshot(task.id, idle).state === 'idle', 'idle');
  transcript(row(idle).agent_session_id);
  assert.deepEqual(await terminal.switchSessionUi(task.id, idle, { ui: 'terminal', force: true }), { terminal_id: idle, ui: 'terminal', changed: true, dropped: 0 });
  const pty = fakePty.made.at(-1);
  pty.process = 'claude';
  await wait(120);
  assert.equal(typedContinues(pty), 0);
});

test('terminal to chat: a waiting request is continued in the chat by one message; an idle one is not', async () => {
  const id = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
  transcript(row(id).agent_session_id);
  await openTerminal(id, [['start'], ['attention', 'accept']]);
  assert.deepEqual(await refusal(() => terminal.switchSessionUi(task.id, id, { ui: 'chat' })), { code: 'CHAT_SESSION_BUSY', state: 'waiting', queued: 0 });
  const count = sdk.queries.length;
  assert.deepEqual(await terminal.switchSessionUi(task.id, id, { ui: 'chat', force: true }), { terminal_id: id, ui: 'chat', changed: true, dropped: 0, continued: true });
  await until(() => sdk.queries.length > count && sdk.last().received.length, 'the message');
  assert.equal(sdk.last().received.length, 1);
  assert.match(JSON.stringify(sdk.last().received[0]), /The view was switched and your last turn was cut off/);
  assert.equal(sdk.last().options.resume, row(id).agent_session_id);
  host.stop(task.id, id);

  const idle = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
  transcript(row(idle).agent_session_id);
  await openTerminal(idle);
  const before = sdk.queries.length;
  assert.deepEqual(await terminal.switchSessionUi(task.id, idle, { ui: 'chat', force: true }), { terminal_id: idle, ui: 'chat', changed: true, dropped: 0 });
  await wait(40);
  assert.equal(sdk.queries.length, before);
});

test('switching back before the prompt was typed: nothing is typed and the chat goes on instead', async () => {
  const id = newChat();
  await say(id, 'work');
  transcript(row(id).agent_session_id);
  await terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true });
  const shell = fakePty.made.at(-1);
  const answer = await terminal.switchSessionUi(task.id, id, { ui: 'chat' });
  assert.deepEqual(answer, { terminal_id: id, ui: 'chat', changed: true, dropped: 0 });
  await wait(80);
  assert.equal(typedContinues(shell), 0);
});

// The gate: without `force` nothing of a session that is, or may be, at work is ended; with it everything goes as before.
const SESSION = 'c1a0de00-0000-4000-8000-000000000000';
function gate({ ui = 'terminal', terminalState = () => null, chatState = () => null }) {
  const ended = [];
  const switcher = createClaudeChatSwitch({
    row: () => ({ agent: 'claude', agent_session_id: SESSION, ui: ui === 'chat' ? null : 'chat' }),
    terminalState, chatState, isBackground: () => false, endTerminal: async () => { ended.push('terminal'); }, openChat() {}, changed() {},
    releaseChat: async () => { ended.push('chat'); return { dropped: 0 }; }, setUi() {}, startTerminal() {},
  });
  return { ended, run: force => switcher.run(1, 'g', { ui, ...(force ? { force: true } : {}) }) };
}
const broken = () => { throw new Error('unreadable'); };

for (const [name, live, expected] of [
  ['running', { busy: true, state: 'running' }, { state: 'running', queued: 0 }],
  ['waiting', { busy: true, state: 'waiting', waiting: true }, { state: 'waiting', queued: 0 }],
  ['background', { busy: true, state: 'background', subagents: 1, shells: 2, background: 3 }, { state: 'background', queued: 0, subagents: 1, shells: 2, background: 3 }],
  ['unknown', { busy: true, state: 'unknown' }, { state: 'unknown', queued: 0 }],
  ['unreadable', broken, { state: 'unknown', queued: 0 }],
]) {
  test(`the gate to the chat refuses a terminal that is ${name} until it is forced`, async t => {
    t.mock.method(console, 'warn', () => {});
    const one = gate({ ui: 'chat', terminalState: typeof live === 'function' ? live : () => live });
    assert.deepEqual(await refusal(() => one.run(false)), { code: 'CHAT_SESSION_BUSY', ...expected });
    assert.deepEqual(one.ended, [], 'nothing was ended');
    assert.equal((await one.run(true)).changed, true);
    assert.deepEqual(one.ended, ['terminal']);
  });
}

for (const [name, chat, expected] of [
  ['running', { busy: true, turn: true, queued: 0 }, { state: 'running', queued: 0 }],
  ['waiting', { busy: true, turn: true, waiting: true, queued: 0 }, { state: 'waiting', queued: 0 }],
  ['background', { busy: true, turn: false, queued: 0, subagents: 1, shells: 0, background: 1 }, { state: 'background', queued: 0, subagents: 1, shells: 0, background: 1 }],
  ['in the background with a waiting message', { busy: true, turn: false, queued: 1, returnable: 1, subagents: 0, shells: 1, background: 1 }, { state: 'background', queued: 1, subagents: 0, shells: 1, background: 1 }],
  ['unreadable', broken, { state: 'unknown', queued: 0 }],
]) {
  test(`the gate to the terminal refuses a chat that is ${name} until it is forced`, async t => {
    t.mock.method(console, 'warn', () => {});
    const one = gate({ ui: 'terminal', chatState: typeof chat === 'function' ? chat : () => chat });
    assert.deepEqual(await refusal(() => one.run(false)), { code: 'CHAT_SESSION_BUSY', ...expected });
    assert.deepEqual(one.ended, []);
    assert.equal((await one.run(true)).changed, true);
    assert.deepEqual(one.ended, ['chat']);
  });
}

test('the gate switches an idle session without force, both ways', async () => {
  for (const [ui, ended] of [['chat', 'terminal'], ['terminal', 'chat']]) {
    const one = gate({ ui, terminalState: () => ({ busy: false, state: null }), chatState: () => ({ busy: false }) });
    assert.equal((await one.run(false)).changed, true);
    assert.deepEqual(one.ended, [ended]);
  }
});

test('terminal to chat: background work after the turn ended is busy, and a shell prompt has none', async () => {
  const id = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
  const sessionId = row(id).agent_session_id;
  transcript(sessionId);
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
  const started = toolUseResult => `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_result', content: 'started' }] }, toolUseResult })}\n`;
  fs.appendFileSync(file, started({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bshell001' }));
  const pty = await openTerminal(id, [['start'], ['stop']]);
  assert.deepEqual(await refusal(() => terminal.switchSessionUi(task.id, id, { ui: 'chat' })), { code: 'CHAT_SESSION_BUSY', state: 'background', queued: 0, subagents: 0, shells: 1, background: 1 });
  assert.equal(row(id).ui, null, 'still a terminal');
  pty.process = path.basename(pty.shell || '/bin/zsh'); // Claude has gone, and its command with it
  assert.equal((await terminal.switchSessionUi(task.id, id, { ui: 'chat', force: true })).changed, true);
  host.stop(task.id, id);
});

test('terminal to chat: a turn that the screen shows is busy although the activity says it is over', async () => {
  const id = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
  transcript(row(id).agent_session_id);
  const pty = await openTerminal(id, [['start'], ['stop']]);
  pty.say(`${CLEAR} working (esc to interrupt)\r\n`);
  await wait(40);
  assert.deepEqual(await refusal(() => terminal.switchSessionUi(task.id, id, { ui: 'chat' })), { code: 'CHAT_SESSION_BUSY', state: 'running', queued: 0 });
});

// The terminal's model, effort and permission mode come with the switch to the chat ("To the chat" in docs/design/claude-chat.md).
test('a switch to the chat carries what the terminal runs with, again after a change there, and keeps it on the way back', async () => {
  const id = newChat();
  await say(id, 'work');
  const sessionId = row(id).agent_session_id;
  transcript(sessionId);
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
  const turn = (model, effort) => {
    const time = new Date(Date.now() + 1000).toISOString();
    fs.appendFileSync(file, `${JSON.stringify({ type: 'user', entrypoint: 'cli', permissionMode: 'default', timestamp: time, message: { role: 'user', content: 'go' } })}\n`);
    fs.appendFileSync(file, `${JSON.stringify({ type: 'assistant', entrypoint: 'cli', effort, timestamp: time, message: { role: 'assistant', model, content: [] } })}\n`);
  };
  const rule = '\u2500'.repeat(30);
  const toChat = async (modeLine) => {
    const pty = fakePty.made.at(-1);
    pty.process = 'claude';
    pty.say(`${CLEAR}${rule}\r\n${POINTER} \r\n${rule}\r\n  ${modeLine}\r\n`);
    await wait(60);
    await terminal.switchSessionUi(task.id, id, { ui: 'chat', force: true });
  };
  const chosen = () => {
    const { model, effort, permission_mode } = host.snapshot(task.id, id).info;
    return { model, effort, permission_mode };
  };

  await terminal.switchSessionUi(task.id, id, { ui: 'terminal', force: true });
  turn('claude-opus-5-5', 'high');
  await toChat('\u23f5\u23f5 accept edits on');
  assert.deepEqual(chosen(), { model: 'claude-opus-5-5', effort: 'high', permission_mode: 'acceptEdits' });

  await terminal.switchSessionUi(task.id, id, { ui: 'terminal' });
  await wait(20);
  turn('claude-sonnet-5-5', 'max');
  await toChat('\u23f8 plan mode on');
  assert.deepEqual(chosen(), { model: 'claude-sonnet-5-5', effort: 'max', permission_mode: 'plan' });

  const before = fakePty.made.length;
  await terminal.switchSessionUi(task.id, id, { ui: 'terminal' });
  await until(() => fakePty.made.length > before && fakePty.made.at(-1).typed.includes('--resume'), 'the terminal');
  const { typed } = fakePty.made.at(-1);
  for (const flag of [/--model '?claude-sonnet-5-5'?/, /--effort '?max'?/, /--permission-mode '?plan'?/]) assert.match(typed, flag);
});

// ---- A terminal session that the person opens moves to the chat ("Existing sessions move to the chat" in docs/design/claude-chat.md). ----
const listed = id => terminal.listTerminals(task.id).find(entry => entry.terminal_id === id);
const open = id => terminal.switchSessionUi(task.id, id, { ui: 'chat', auto: true });
const terminalSession = () => {
  const id = terminal.createTerminal(task.id, { agent: 'claude' }).terminal_id;
  transcript(row(id).agent_session_id);
  return id;
};

test('opening an idle terminal session moves it to the chat once, and a switch back to the terminal stays', async () => {
  const id = terminalSession();
  await openTerminal(id);
  assert.equal(listed(id).chat_auto, true);
  assert.equal((await open(id)).changed, true);
  assert.equal(listed(id).ui, 'chat');
  assert.equal(listed(id).chat_auto, undefined);

  await terminal.switchSessionUi(task.id, id, { ui: 'terminal' });
  assert.equal(listed(id).chat_auto, undefined, 'what a page reads after a reload');
  assert.deepEqual(await open(id), { terminal_id: id, ui: 'terminal', changed: false, dropped: 0 });
  assert.equal(row(id).ui, null);
});

test('a switch made before this rule counts as the person\'s: the kept start of its terminal says so', async () => {
  const id = terminalSession();
  db.prepare("INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)").run(`claude_chat_v1:${task.id}:${id}`, JSON.stringify({ terminal_at: 1 }));
  assert.equal(listed(id).chat_auto, undefined);
  assert.equal((await open(id)).changed, false);
});

test('a busy session stays a terminal without an error, and moves when it is opened idle later', async () => {
  const id = terminalSession();
  const pty = await openTerminal(id, [['start'], ['attention', 'accept']]);
  assert.deepEqual(await open(id), { terminal_id: id, ui: 'terminal', changed: false, dropped: 0 });
  assert.equal(listed(id).chat_auto, true);
  assert.equal(terminal.reportHook(task.id, id, pty.env.TA_HOOK_TOKEN, 'stop', undefined, {}), 204);
  assert.equal((await open(id)).changed, true);
});

test('text that was not sent, a shell prompt and a saved start command keep the terminal', async () => {
  const typed = terminalSession();
  const pty = await openTerminal(typed);
  terminal.listTerminals(task.id);
  pty.say(CLEAR + INPUT_BOX);
  await wait(40);
  page(typed).type('half a sentence');
  pty.say(CLEAR + INPUT_BOX.replace(POINTER, `${POINTER} half a sentence`));
  await wait(40);
  assert.equal((await open(typed)).changed, false);

  const shell = terminalSession();
  const at = await openTerminal(shell, [], null);
  page(shell).type('ls\r');
  at.say(CLEAR + '$ ls\r\n$ ');
  await wait(40);
  assert.equal((await open(shell)).changed, false);

  const own = terminalSession();
  db.prepare("UPDATE task_terminals SET start_command = 'claude --add-dir /tmp' WHERE terminal_id = ?").run(own);
  assert.equal(listed(own).chat_auto, undefined);
  assert.equal((await open(own)).changed, false);
});

test('options given by hand are told from T-Agent\'s own', () => {
  const { startedWithOwnOptions } = require('../lib/terminal-session-settings');
  assert.equal(startedWithOwnOptions('node /usr/bin/claude --add-dir /srv'), true);
  assert.equal(startedWithOwnOptions('claude --append-system-prompt=x'), true);
  assert.equal(startedWithOwnOptions('claude --resume abc --settings {} --name a --model opus --effort high --permission-mode plan --mcp-config {}'), false);
});
