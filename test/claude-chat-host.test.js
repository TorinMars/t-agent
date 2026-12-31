// The host of Claude chat sessions (services/claude-chat.js, docs/design/claude-chat.md) with a scripted stand-in for the Agent SDK, a fake server
// behind it and a hand-driven clock: no program is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-host-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
const { createClaudeChatHost, createAttentionReporter, modelsOf, cleanMessage } = require('../services/claude-chat');
const { createFakeSdk } = require('../test-support/fake-claude-sdk');
const { historyPage } = require('../lib/claude-transcript');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const SESSION = '11111111-2222-4333-8444-555555555555';
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, what = 'the condition') {
  for (let i = 0; i < 200; i += 1) { if (check()) return; await tick(); }
  assert.fail(`${what} did not happen`);
}

function fakeClock() {
  let at = 1700000000000;
  let ids = 0;
  const timers = new Map();
  return {
    now: () => at,
    timers: {
      setTimeout(run, ms) { timers.set(++ids, { run, due: at + ms }); return ids; },
      clearTimeout(id) { timers.delete(id); },
    },
    advance(ms) {
      at += ms;
      for (const [id, timer] of [...timers]) if (timer.due <= at) { timers.delete(id); timer.run(); }
    },
    pending: () => timers.size,
  };
}

function setup(options = {}) {
  const sdk = createFakeSdk();
  const clock = fakeClock();
  const calls = { attention: [], saved: [], sessionIds: [], released: [], turns: [], inputs: [] };
  const rows = new Map();
  const row = (id, extra = {}) => rows.set(`1:${id}`, { sessionId: SESSION, title: 'Claude 1', workDir: '/work', backend: null, archived: false, settings: {}, ...extra });
  row('a'); row('b', { sessionId: '22222222-2222-4333-8444-555555555555' }); row('c', { sessionId: '33333333-2222-4333-8444-555555555555' });
  const adapter = {
    row: (taskId, id) => rows.get(`${taskId}:${id}`) || null,
    prepare: (taskId, id) => ({ sessionId: rows.get(`${taskId}:${id}`).sessionId, resume: false, cwd: '/work', env: { CLAUDE_CONFIG_DIR: '/home/claude' }, permissionMode: 'default', settings: { hooks: {} }, name: null, ...options.launch }),
    release: (taskId, id) => calls.released.push(id),
    bypassAllowed: () => false,
    setSessionId: (taskId, id, sessionId) => { calls.sessionIds.push(sessionId); rows.get(`${taskId}:${id}`).sessionId = sessionId; },
    saveSettings: (taskId, id, settings) => calls.saved.push(settings),
    historyFile: () => null,
    busyElsewhere: () => Boolean(options.busyElsewhere),
    changed() {}, input: (taskId, id) => calls.inputs.push(id), turnEnded: (taskId, id) => calls.turns.push(id),
    attention: event => calls.attention.push([event.state, event.request.tool_name]),
    ...options.adapter,
  };
  const host = createClaudeChatHost({ adapter, loadSdk: sdk.loadSdk, now: clock.now, timers: clock.timers, maxLive: () => options.maxLive || 8, log: { warn() {} }, ...options.host });
  const events = [];
  const watch = (id = 'a', after = 0) => {
    const list = [];
    const stream = host.subscribe(1, id, after, text => list.push(JSON.parse(text)));
    list.push(...stream.replay.map(text => JSON.parse(text)));
    return Object.assign(list, { stop: stream.unsubscribe });
  };
  let count = 0;
  const say = async (text, id = 'a', extra = {}) => {
    const before = sdk.queries.length;
    const answer = host.submit(1, id, { id: extra.id || `m${++count}`, text, ...extra });
    if (!host.get(1, id).live) return answer;
    await until(() => sdk.queries.length >= before && sdk.last() && host.get(1, id).live, 'a query');
    await tick();
    return answer;
  };
  return { host, sdk, clock, calls, rows, row, events, watch, say };
}
const of = (list, type) => list.filter(event => event.type === type);
const states = list => of(list, 'state').map(event => event.state);

test('the first message starts the query with the session id, the launch environment and the chat options', async () => {
  const t = setup();
  const events = t.watch();
  assert.equal(t.host.snapshot(1, 'a').state, 'none');
  assert.deepEqual(await t.say('hello'), { id: 'm1', queued: true });
  const query = t.sdk.last();
  await until(() => query.received.length === 1, 'the message');
  const { options } = query;
  assert.equal(options.sessionId, SESSION);
  assert.equal(options.resume, undefined);
  assert.equal(options.cwd, '/work');
  assert.equal(options.env.CLAUDE_CONFIG_DIR, '/home/claude');
  assert.equal(options.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1');
  // The chat view's paragraph about files is appended ("Files shown in the chat" in docs/design/claude-chat.md).
  const { append, ...preset } = options.systemPrompt;
  assert.deepEqual(preset, { type: 'preset', preset: 'claude_code' });
  assert.match(append, /^This conversation is shown in T-Agent's chat view/);
  assert.ok(append.includes('![short caption](/absolute/path/to/picture.png)') && append.includes('[name](/absolute/path/to/file.mp4)'));
  assert.match(append, /A link to a file inside a sentence stays a link that opens the file/);
  assert.ok(append.includes('[name](</path with spaces/file.pdf>)'));
  assert.match(append, /A web address is not loaded until the person taps it\.$/);
  assert.equal(options.includePartialMessages, true);
  assert.equal(options.forwardSubagentText, true);
  assert.equal(options.permissionMode, 'default');
  assert.equal(options.settingSources, undefined);
  assert.equal(typeof options.spawnClaudeCodeProcess, 'function', 'the host starts the program itself, to know when it has ended');
  assert.equal(query.received[0].message.content, 'hello');
  assert.deepEqual(of(events, 'user').map(event => [event.id, event.text, event.source]), [['m1', 'hello', 'page']]);
  assert.deepEqual(states(events), ['starting']);
  query.init();
  query.state('running');
  query.text('Hi.');
  query.result();
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'idle');
  assert.deepEqual(states(events), ['starting', 'running', 'idle']);
  const snapshot = t.host.snapshot(1, 'a');
  assert.equal(snapshot.live, true);
  assert.equal(snapshot.info.claude_code_version, '2.1.355');
  assert.deepEqual(snapshot.info.models, [{ id: 'opus', name: 'Opus 9', efforts: ['low', 'medium', 'high'] }, { id: 'haiku', name: 'Haiku 9', efforts: [], description: 'Fastest for quick answers', resolved: 'claude-haiku-9' }]);
  assert.equal(snapshot.info.commands[0].description, 'Start a new conversation');
  assert.deepEqual(snapshot.info.context, { used: 1200, total: 200000 });
  assert.equal(snapshot.info.cost_usd, 0.25);
  assert.equal(t.host.get(1, 'a').activity.state(), 'done');
  assert.deepEqual(t.calls.turns, ['a']);
  assert.deepEqual(events.map(event => event.seq), [...events.map(event => event.seq)].sort((x, y) => x - y));
  t.host.dispose();
  assert.equal(query.closed, true);
});

test('the last lines the program wrote are kept for a failure, without paths and environment values', async () => {
  const { PassThrough } = require('node:stream');
  const child = { stderr: new PassThrough() };
  const t = setup({ launch: { runAs: { uid: 1, gid: 1 }, env: { SOME_KEY: 'hunter2-hunter2', CLAUDE_CONFIG_DIR: '/home/claude' } }, host: { spawn: () => child } });
  await t.say('hi');
  const query = t.sdk.last();
  query.options.spawnClaudeCodeProcess({ command: 'claude', args: [], env: {} });
  for (let i = 0; i < 20; i += 1) child.stderr.write(`line ${i}\n`);
  child.stderr.write('Error: cannot read /Users/someone/secret.txt with hunter2-hunter2\n');
  await tick();
  query.init();
  query.crash();
  await until(() => t.host.snapshot(1, 'a').state === 'stopped', 'stopped');
  const { detail } = t.host.snapshot(1, 'a').error;
  assert.match(detail, /line 19 \| Error: cannot read <path> with <env>$/);
  assert.ok(!detail.includes('line 2 ') && !detail.includes('someone') && !detail.includes('hunter2'));
  t.host.dispose();
});

test('a root service runs the child as the terminal user', async () => {
  const spawned = [];
  const t = setup({ launch: { runAs: { uid: 1234, gid: 1235 } }, host: { spawn: (command, args, options) => { spawned.push({ command, args, options }); return {}; } } });
  await t.say('hi');
  t.sdk.last().options.spawnClaudeCodeProcess({ command: 'claude', args: ['-p'], cwd: '/work', env: { A: '1' } });
  assert.equal(spawned[0].options.uid, 1234);
  assert.equal(spawned[0].options.gid, 1235);
  t.host.dispose();
});

test('streamed text arrives as merged deltas, which the finished message replaces in the log', async () => {
  const t = setup();
  const events = t.watch();
  await t.say('go');
  const query = t.sdk.last();
  query.init();
  const id = query.stream(['Hel', 'lo ', 'there']);
  await until(() => t.clock.pending() > 0, 'the delta timer');
  await tick();
  assert.equal(of(events, 'delta').length, 0, 'held for the merge');
  t.clock.advance(50);
  assert.deepEqual(of(events, 'delta').map(event => [event.message_id, event.index, event.kind, event.text]), [[id, 0, 'text', 'Hello there']]);
  query.text('Hello there', { id });
  await until(() => of(events, 'sdk').some(event => event.message.type === 'assistant'), 'the message');
  const again = t.watch();
  assert.equal(of(again, 'delta').length, 0, 'the log keeps the message, not the deltas');
  assert.equal(of(again, 'sdk').length, of(events, 'sdk').length);
  t.host.dispose();
});

test('a permission request: allowed once, for the session, for the project, denied; two pages see it and its end', async () => {
  const t = setup();
  const one = t.watch();
  const two = t.watch();
  await t.say('run it');
  const query = t.sdk.last();
  query.init();
  const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }];
  const ask = async () => {
    const promise = query.ask('Bash', { command: 'npm test' }, { suggestions, decisionReason: 'not allowed yet' });
    await until(() => t.host.snapshot(1, 'a').pending.length === 1, 'the request');
    return { promise, request: t.host.snapshot(1, 'a').pending[0] };
  };
  let { promise, request } = await ask();
  assert.equal(request.kind, 'permission');
  assert.equal(request.tool_name, 'Bash');
  assert.equal(request.reason, 'not allowed yet');
  assert.equal(t.host.snapshot(1, 'a').state, 'waiting');
  assert.equal(t.host.get(1, 'a').activity.awaitingAnswer(), true);
  assert.equal(t.host.get(1, 'a').activity.waitingKind(), 'accept');
  assert.deepEqual([of(one, 'request').length, of(two, 'request').length], [1, 1]);
  t.host.answer(1, 'a', request.id, { decision: 'allow' });
  assert.deepEqual(await promise, { behavior: 'allow', updatedInput: { command: 'npm test' } });
  assert.deepEqual(of(two, 'request_resolved').map(event => [event.id, event.outcome]), [[request.id, 'allowed']]);
  assert.equal(t.host.snapshot(1, 'a').state, 'running');
  assert.equal(t.host.get(1, 'a').activity.state(), 'running');
  assert.throws(() => t.host.answer(1, 'a', request.id, { decision: 'deny' }), { message: 'REQUEST_GONE', statusCode: 409 });

  ({ promise, request } = await ask());
  t.host.answer(1, 'a', request.id, { decision: 'allow', remember: 'session' });
  assert.deepEqual((await promise).updatedPermissions, [{ ...suggestions[0], destination: 'session' }]);
  ({ promise, request } = await ask());
  t.host.answer(1, 'a', request.id, { decision: 'allow', remember: 'project' });
  assert.equal((await promise).updatedPermissions[0].destination, 'localSettings');
  ({ promise, request } = await ask());
  assert.throws(() => t.host.answer(1, 'a', request.id, { decision: 'maybe' }), { message: 'INVALID_REQUEST_ANSWER' });
  t.host.answer(1, 'a', request.id, { decision: 'deny', message: 'use yarn' });
  assert.deepEqual(await promise, { behavior: 'deny', message: 'use yarn' });
  assert.deepEqual(t.calls.attention.slice(0, 2), [['waiting', 'Bash'], ['working', 'Bash']]);

  ({ promise, request } = await ask());
  promise.abort();
  assert.equal((await promise).behavior, 'deny');
  assert.equal(of(one, 'request_resolved').at(-1).outcome, 'cancelled');
  assert.deepEqual(t.calls.attention.at(-1), ['review', 'Bash']);
  t.host.dispose();
});

test('a question is answered, and a plan is approved with a mode or sent back', async () => {
  const t = setup();
  await t.say('plan');
  const query = t.sdk.last();
  query.init();
  const input = { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: true }] };
  const first = query.ask('AskUserQuestion', input);
  await until(() => t.host.snapshot(1, 'a').pending.length === 1, 'the question');
  const question = t.host.snapshot(1, 'a').pending[0];
  assert.equal(question.kind, 'question');
  assert.equal(t.host.get(1, 'a').activity.waitingKind(), 'select');
  assert.equal(t.calls.attention.length, 0, 'the PreToolUse hook reports a question');
  assert.throws(() => t.host.answer(1, 'a', question.id, { decision: 'allow' }), { message: 'INVALID_REQUEST_ANSWER' });
  t.host.answer(1, 'a', question.id, { decision: 'allow', answers: { 'Which colour?': ['Red', 'Blue'] } });
  assert.deepEqual((await first).updatedInput, { ...input, answers: { 'Which colour?': 'Red, Blue' } });

  const second = query.ask('ExitPlanMode', { plan: '1. do it' });
  await until(() => t.host.snapshot(1, 'a').pending.length === 1, 'the plan');
  const plan = t.host.snapshot(1, 'a').pending[0];
  assert.equal(plan.kind, 'plan');
  t.host.answer(1, 'a', plan.id, { decision: 'allow', mode_after: 'acceptEdits' });
  assert.deepEqual((await second).updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
  assert.equal(t.host.snapshot(1, 'a').info.permission_mode, 'acceptEdits');
  assert.equal(t.calls.saved.at(-1).permission_mode, 'acceptEdits');

  const third = query.ask('ExitPlanMode', { plan: '2' });
  await until(() => t.host.snapshot(1, 'a').pending.length === 1, 'the plan again');
  t.host.answer(1, 'a', t.host.snapshot(1, 'a').pending[0].id, { decision: 'deny', message: 'shorter' });
  assert.deepEqual(await third, { behavior: 'deny', message: 'shorter' });
  t.host.dispose();
});

test('messages queue while a turn runs: next goes in after a tool, later after the turn, and a queued one can be taken back', async () => {
  const t = setup();
  const events = t.watch();
  await t.say('one', 'a', { id: 'one' });
  const query = t.sdk.last();
  query.init();
  query.state('running');
  await until(() => t.host.snapshot(1, 'a').state === 'running', 'running');
  assert.deepEqual(await t.say('two', 'a', { id: 'two' }), { id: 'two', queued: true });
  await t.say('three', 'a', { id: 'three', priority: 'later' });
  await t.say('four', 'a', { id: 'four', priority: 'later' });
  assert.deepEqual(await t.say('two', 'a', { id: 'two' }), { id: 'two', queued: true });
  assert.deepEqual(t.host.snapshot(1, 'a').queue.map(item => item.id), ['two', 'three', 'four']);
  assert.equal(query.received.length, 1);
  assert.deepEqual(t.host.takeBack(1, 'a', 'four'), { ok: true });
  assert.throws(() => t.host.takeBack(1, 'a', 'four'), { message: 'MESSAGE_NOT_QUEUED' });
  assert.deepEqual(of(events, 'queue').at(-1).items.map(item => item.id), ['two', 'three']);
  query.toolUse('Bash', { command: 'ls' }, 'toolu_1');
  query.toolResult('toolu_1');
  await until(() => query.received.length === 2, 'the next message');
  assert.equal(query.received[1].message.content, 'two');
  assert.deepEqual(t.host.snapshot(1, 'a').queue.map(item => item.id), ['three']);
  query.result();
  query.state('idle');
  await until(() => query.received.length === 3, 'the later message');
  assert.equal(query.received[2].priority, 'later');
  assert.deepEqual(t.host.snapshot(1, 'a').queue, []);
  assert.deepEqual(of(events, 'user').map(event => event.id), ['one', 'two', 'three']);
  assert.deepEqual(await t.say('one', 'a', { id: 'one' }), { id: 'one', queued: false });
  assert.equal(query.received.length, 3, 'the same id is not sent twice');
  t.host.dispose();
});

// The order of Claude Code 2.1.358 with a sub-agent in the background: the main thread's result comes at once, 'idle' only when the sub-agent has ended.
async function behindBackground() {
  const t = setup();
  const events = t.watch();
  await t.say('delegate', 'a', { id: 'one' });
  const query = t.sdk.last();
  query.state('running');
  query.init();
  query.toolUse('Agent', { run_in_background: true }, 'toolu_1');
  query.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a1', task_type: 'local_agent' }] });
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'a1', task_type: 'local_agent', description: 'Wait', tool_use_id: 'toolu_1', is_backgrounded: true });
  query.toolResult('toolu_1', 'Async agent launched successfully.');
  query.toolUse('Read', { file_path: '/work/a' }, 'toolu_2');
  query.toolResult('toolu_2');
  query.text('It runs in the background.');
  return { t, events, query };
}
const subCall = query => query.emit({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { id: 'msg_sub', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s', name: 'Bash', input: { command: 'sleep 120' } }] } });
const snapshotState = t => t.host.snapshot(1, 'a').state;

test('a turn is over at its result when only background tasks run: a message goes to Claude at once', async () => {
  const { t, events, query } = await behindBackground();
  await until(() => snapshotState(t) === 'running', 'running');
  await t.say('before the result', 'a', { id: 'two' });
  await t.say('take me back', 'a', { id: 'gone' });
  assert.equal(query.received.length, 1, 'held while the main thread works');
  t.host.takeBack(1, 'a', 'gone');
  query.result();
  await until(() => query.received.length === 2, 'the waiting message, at the result');
  assert.equal(query.received[1].message.content, 'before the result');
  assert.equal(snapshotState(t), 'running');
  query.init();
  query.text('pong');
  query.result();
  await until(() => snapshotState(t) === 'idle', 'the turn ended without idle');
  assert.equal(t.host.get(1, 'a').turn, false);
  assert.equal(t.host.get(1, 'a').busy, true, 'the process stays for the sub-agent');
  assert.equal(t.host.sessions()[0].subagents, 1);
  assert.equal(t.host.get(1, 'a').activity.state(), 'done');
  // The sub-agent goes on working: nothing of it starts a turn.
  subCall(query);
  query.state('running');
  await tick(); await tick();
  assert.equal(snapshotState(t), 'idle');
  // A message now is handed over at once and starts a turn.
  await t.say('are you there', 'a', { id: 'three' });
  assert.deepEqual(t.host.snapshot(1, 'a').queue, []);
  await until(() => query.received.length === 3, 'the message');
  assert.equal(snapshotState(t), 'running');
  await t.say('are you there', 'a', { id: 'three' });
  query.init();
  query.result();
  await until(() => snapshotState(t) === 'idle', 'idle again');
  // Stop with no turn: the SDK is asked, the sub-agent goes on.
  await t.host.interrupt(1, 'a');
  assert.deepEqual(query.calls.at(-1), ['interrupt']);
  assert.deepEqual(t.host.snapshot(1, 'a').tasks.map(task => task.status), ['running']);
  // The sub-agent ends: Claude Code starts a turn of its own, shown as one, and then says idle.
  query.emit({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed', output_file: '', summary: '' });
  query.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  query.init();
  query.stream(['It finished.']);
  await until(() => snapshotState(t) === 'running', 'the notification turn');
  query.text('It finished.');
  query.result();
  await tick();
  assert.equal(snapshotState(t), 'running', 'without background tasks the turn ends at idle');
  query.state('idle');
  await until(() => snapshotState(t) === 'idle', 'idle');
  assert.equal(query.received.length, 3, 'nothing was sent twice');
  assert.deepEqual(of(events, 'user').map(event => event.id), ['one', 'two', 'three']);
  t.host.dispose();
});

test('a background sub-agent that asks after the main thread finished starts no turn', async () => {
  const { t, query } = await behindBackground();
  query.result();
  await until(() => snapshotState(t) === 'idle', 'the turn ended');
  const promise = query.ask('Bash', { command: 'make' }, { agentID: 'a1' });
  await until(() => snapshotState(t) === 'waiting', 'the request');
  await t.say('meanwhile', 'a', { id: 'two' });
  assert.equal(query.received.length, 1, 'an open request holds messages back');
  t.host.answer(1, 'a', t.host.snapshot(1, 'a').pending[0].id, { decision: 'allow' });
  await promise;
  await until(() => query.received.length === 2, 'the message');
  query.init();
  query.result();
  await until(() => snapshotState(t) === 'idle', 'idle');
  const again = query.ask('Bash', { command: 'make' }, { agentID: 'a1' });
  await until(() => snapshotState(t) === 'waiting', 'the second request');
  t.host.answer(1, 'a', t.host.snapshot(1, 'a').pending[0].id, { decision: 'allow' });
  await again;
  await until(() => snapshotState(t) === 'idle', 'no turn after the answer');
  assert.equal(t.host.get(1, 'a').turn, false);
  assert.equal(t.host.get(1, 'a').activity.awaitingAnswer(), false);
  t.host.dispose();
});

test('while the main thread waits for a sub-agent in the foreground, a message stays in the queue until the call ends', async () => {
  const t = setup();
  await t.say('delegate', 'a', { id: 'one' });
  const query = t.sdk.last();
  query.init();
  query.state('running');
  query.toolUse('Agent', { run_in_background: false }, 'toolu_1');
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'a1', task_type: 'local_agent', description: 'Wait', tool_use_id: 'toolu_1', is_backgrounded: false });
  subCall(query);
  query.emit({ type: 'user', parent_tool_use_id: 'toolu_1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s', content: 'ok' }] } });
  await t.say('two', 'a', { id: 'two' });
  t.clock.advance(60 * 1000);
  assert.equal(query.received.length, 1);
  assert.deepEqual(t.host.snapshot(1, 'a').queue.map(item => item.id), ['two']);
  query.toolResult('toolu_1', 'finished');
  await until(() => query.received.length === 2, 'the message');
  t.host.dispose();
});

// A main-thread call as Claude Code tells it: the tool_use, then a foreground task of it when it can go to the background (at once for a sub-agent,
// some seconds later for a shell command, never for an MCP tool).
const foreground = (query, toolUseId, type = 'local_bash') => query.emit({ type: 'system', subtype: 'task_started', task_id: `task_${toolUseId}`, task_type: type, description: 'x', tool_use_id: toolUseId, is_backgrounded: false });
async function inACall() {
  const t = setup();
  const events = t.watch();
  await t.say('work', 'a', { id: 'one' });
  const query = t.sdk.last();
  query.init();
  query.state('running');
  query.toolUse('Bash', { command: 'sleep 30' }, 'toolu_1');
  await until(() => snapshotState(t) === 'running', 'running');
  return { t, events, query };
}
const offered = t => t.host.snapshot(1, 'a').send_now;
const nothing = { message: 'CHAT_NOTHING_TO_MOVE', statusCode: 409 };

test('send now: offered after two seconds of a call that can go to the background, moves it and hands the next messages over', async () => {
  const { t, events, query } = await inACall();
  await t.say('two', 'a', { id: 'two' });
  await t.say('later', 'a', { id: 'late', priority: 'later' });
  await t.say('three', 'a', { id: 'three' });
  t.clock.advance(3000);
  assert.equal(offered(t), false, 'no task of the call yet: it cannot be moved');
  await assert.rejects(t.host.sendNow(1, 'a', 'two'), nothing);
  foreground(query, 'toolu_1');
  await until(() => offered(t), 'the offer');
  assert.equal(of(events, 'queue').at(-1).send_now, true);
  await assert.rejects(t.host.sendNow(1, 'a', 'late'), nothing);
  await assert.rejects(t.host.sendNow(1, 'a', 'nothing'), { message: 'MESSAGE_NOT_QUEUED', statusCode: 409 });
  const [first, second] = await Promise.all([t.host.sendNow(1, 'a', 'two'), t.host.sendNow(1, 'a', 'two')]);
  assert.deepEqual([first, second], [{ ok: true }, { ok: true }]);
  await until(() => query.received.length === 3, 'the messages');
  assert.deepEqual(query.calls.filter(call => call[0] === 'backgroundTasks'), [['backgroundTasks', 'toolu_1']]);
  assert.deepEqual(query.received.slice(1).map(message => message.message.content), ['two', 'three']);
  assert.deepEqual(t.host.snapshot(1, 'a').queue.map(item => item.id), ['late']);
  assert.equal(offered(t), false);
  assert.deepEqual(of(events, 'user').map(event => event.id), ['one', 'two', 'three']);
  query.toolResult('toolu_1', 'Command was manually backgrounded');
  await tick(); await tick();
  assert.equal(query.received.length, 3, 'nothing is sent twice');
  await assert.rejects(t.host.sendNow(1, 'a', 'two'), { message: 'MESSAGE_NOT_QUEUED' });
  t.host.dispose();
});

test('send now: not before two seconds, and no longer once the call has ended', async () => {
  const { t, events, query } = await inACall();
  foreground(query, 'toolu_1', 'local_agent');
  await t.say('two', 'a', { id: 'two' });
  t.clock.advance(1999);
  assert.equal(offered(t), false);
  t.clock.advance(1);
  assert.equal(offered(t), true);
  assert.equal(of(events, 'queue').at(-1).send_now, true);
  t.host.takeBack(1, 'a', 'two');
  assert.equal(offered(t), false, 'nothing waits');
  await t.say('again', 'a', { id: 'again' });
  assert.equal(offered(t), true);
  query.toolResult('toolu_1');
  await until(() => query.received.length === 2, 'the boundary');
  assert.equal(offered(t), false);
  t.host.dispose();
});

test('send now: refused by Claude Code, the message stays queued; an open request and a call that cannot move take the offer away', async () => {
  const { t, query } = await inACall();
  foreground(query, 'toolu_1');
  await t.say('two', 'a', { id: 'two' });
  t.clock.advance(2000);
  query.refuses = true;
  await assert.rejects(t.host.sendNow(1, 'a', 'two'), nothing);
  assert.deepEqual(t.host.snapshot(1, 'a').queue.map(item => item.id), ['two']);
  assert.equal(query.received.length, 1);
  query.refuses = false;
  const promise = query.ask('Write', { file_path: '/work/a' });
  await until(() => t.host.snapshot(1, 'a').pending.length === 1, 'the request');
  assert.equal(offered(t), false);
  await assert.rejects(t.host.sendNow(1, 'a', 'two'), nothing);
  t.host.answer(1, 'a', t.host.snapshot(1, 'a').pending[0].id, { decision: 'allow' });
  await promise;
  assert.equal(offered(t), true);
  // A second call beside it that cannot move: moving one would not let the message in.
  query.toolUse('mcp__slow__wait', {}, 'toolu_2');
  await until(() => !offered(t), 'no offer');
  t.host.takeBack(1, 'a', 'two');
  t.host.dispose();
});

test('a message is checked: size, images, id', async () => {
  const t = setup();
  const send = body => () => t.host.submit(1, 'a', body);
  assert.throws(send({ text: 'x' }), { message: 'CHAT_MESSAGE_INVALID' });
  assert.throws(send({ id: 'a', text: '  ' }), { message: 'CHAT_MESSAGE_INVALID' });
  assert.throws(send({ id: 'a', text: 'x'.repeat(200001) }), { message: 'CHAT_MESSAGE_TOO_LARGE', statusCode: 413 });
  assert.throws(send({ id: 'a', images: [{ media_type: 'image/svg+xml', data: 'AAAA' }] }), { message: 'CHAT_MESSAGE_INVALID' });
  assert.throws(send({ id: 'a', images: Array(11).fill({ media_type: 'image/png', data: 'AAAA' }) }), { message: 'CHAT_MESSAGE_TOO_LARGE' });
  assert.throws(send({ id: 'a', images: [{ media_type: 'image/png', data: 'A'.repeat(7 * 1024 * 1024) }] }), { message: 'CHAT_MESSAGE_TOO_LARGE' });
  // Over 5 MiB as base64 (what the model takes) and over 8000 pixels a side are refused here, not by the API.
  assert.throws(send({ id: 'a', images: [{ media_type: 'image/png', data: 'A'.repeat(5 * 1024 * 1024 + 4) }] }), { message: 'CHAT_MESSAGE_TOO_LARGE', detail: /too large for Claude/ });
  const header = Buffer.alloc(24);
  header.write('\x89PNG\r\n\x1a\n', 'latin1');
  header.writeUInt32BE(8001, 16);
  header.writeUInt32BE(10, 20);
  assert.throws(send({ id: 'a', images: [{ media_type: 'image/png', data: header.toString('base64') }] }), { message: 'CHAT_MESSAGE_TOO_LARGE', detail: /too large for Claude/ });
  assert.throws(() => t.host.submit(1, 'zz', { id: 'a', text: 'x' }), { message: 'CHAT_NOT_CHAT', statusCode: 409 });
  assert.equal(t.sdk.queries.length, 0);
  await t.say('', 'a', { id: 'img', images: [{ media_type: 'image/png', data: 'AAAA' }] });
  await until(() => t.sdk.last() && t.sdk.last().received.length === 1, 'the image');
  assert.equal(t.sdk.last().received[0].message.content[0].source.media_type, 'image/png');
  t.host.dispose();
});

test('interrupt cancels what waits and asks the query to stop', async () => {
  const t = setup();
  await t.say('long work');
  const query = t.sdk.last();
  query.init();
  const promise = query.ask('Bash', { command: 'sleep 100' });
  await until(() => t.host.snapshot(1, 'a').pending.length === 1, 'the request');
  assert.deepEqual(await t.host.interrupt(1, 'a'), { ok: true });
  assert.equal((await promise).behavior, 'deny');
  assert.deepEqual(query.calls.at(-1), ['interrupt']);
  assert.equal(t.host.get(1, 'a').activity.awaitingAnswer(), false, 'a stopped turn waits for no answer');
  assert.deepEqual(await t.host.interrupt(1, 'b'), { ok: true });
  query.result({ subtype: 'error_during_execution', result: undefined });
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'the turn ended');
  assert.equal(t.host.get(1, 'a').activity.awaitingAnswer(), false);
  assert.equal(t.host.get(1, 'a').activity.waitingKind(), null);
  t.host.dispose();
});

test('the result of a turn the person stopped is marked, and only that one', async () => {
  const t = setup();
  await t.say('long work');
  const query = t.sdk.last();
  query.init();
  query.state('running');
  const results = [];
  t.host.subscribe(1, 'a', 0, line => { const event = JSON.parse(line); if (event.type === 'sdk' && event.message.type === 'result') results.push(Boolean(event.message.stopped_by_person)); });
  const failure = { subtype: 'error_during_execution', is_error: true, result: undefined, errors: ['[ede_diagnostic] result_type=user'] };
  await t.host.interrupt(1, 'a');
  query.result(failure);
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'the turn ended');
  await t.say('again', 'a');
  query.result(failure);
  await until(() => results.length === 2, 'both results');
  assert.deepEqual(results, [true, false]);
  t.host.dispose();
});

test('Stop of a turn ends the turn only: background tasks go on until each is stopped', async () => {
  const t = setup();
  await t.say('delegate');
  const query = t.sdk.last();
  assert.equal(query.options.perTaskStopAffordance, true);
  query.init();
  query.state('running');
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'a1', task_type: 'local_agent', description: 'Look', tool_use_id: 'toolu_1', is_backgrounded: true });
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'b1', task_type: 'local_bash', description: 'sleep 120', is_backgrounded: true });
  query.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a1', task_type: 'local_agent' }, { task_id: 'b1', task_type: 'local_bash' }] });
  const statuses = () => t.host.snapshot(1, 'a').tasks.map(task => task.status);
  await until(() => statuses().length === 2, 'the tasks');
  await t.host.interrupt(1, 'a');
  query.result({ subtype: 'error_during_execution', result: undefined });
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'the turn ended');
  assert.deepEqual(statuses(), ['running', 'running']);
  assert.equal(t.host.snapshot(1, 'a').live, true, 'the process stays for them');
  await t.host.stopTask(1, 'a', 'a1');
  await until(() => statuses()[0] === 'stopped', 'the first stopped');
  assert.equal(statuses()[1], 'running');
  await t.host.stopTask(1, 'a', 'b1');
  await until(() => statuses()[1] === 'stopped', 'the second stopped');
  t.host.dispose();
});

test('model, permission mode and effort change on the running query and are kept', async () => {
  const t = setup();
  await t.host.settings(1, 'b', { model: 'haiku' });
  assert.equal(t.host.snapshot(1, 'b').info.model, 'haiku');
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  await until(() => t.host.snapshot(1, 'a').info.model, 'the info');
  const { info } = await t.host.settings(1, 'a', { model: 'sonnet', permission_mode: 'plan', effort: 'high' });
  assert.deepEqual([info.model, info.permission_mode, info.effort], ['sonnet', 'plan', 'high']);
  assert.deepEqual(query.calls, [['setModel', 'sonnet'], ['setPermissionMode', 'plan'], ['applyFlagSettings', { effortLevel: 'high' }]]);
  assert.deepEqual(t.calls.saved.at(-1), { model: 'sonnet', permission_mode: 'plan', effort: 'high' });
  await assert.rejects(t.host.settings(1, 'a', { permission_mode: 'root' }), { message: 'INVALID_CHAT_SETTINGS' });
  await assert.rejects(t.host.settings(1, 'a', { permission_mode: 'bypassPermissions' }), { message: 'CHAT_MODE_NOT_ALLOWED' });
  // The page offers that mode only when the server says so.
  assert.equal(info.allow_bypass, false);
  assert.equal(t.host.snapshot(1, 'a').info.allow_bypass, false);
  t.host.dispose();
});

test('models before the first message: what this engine last listed, else the aliases, none for another provider; effort can go back to the default', async () => {
  const t = setup();
  assert.deepEqual(t.host.snapshot(1, 'a').info.models.map(model => [model.id, model.efforts.length]), [['fable', 5], ['opus', 5], ['sonnet', 5], ['haiku', 0]]);
  t.row('d', { backend: 'deepseek' });
  assert.deepEqual(t.host.snapshot(1, 'd').info.models, []);
  // Chosen while the process is being started, before there is a query to tell: it starts with the choice.
  const sent = t.host.submit(1, 'a', { id: 'm1', text: 'hi' });
  await t.host.settings(1, 'a', { model: 'opus', effort: 'high' });
  await sent;
  await until(() => t.sdk.queries.length, 'the query');
  const query = t.sdk.last();
  assert.deepEqual([query.options.model, query.options.effort], ['opus', 'high']);
  const { info } = await t.host.settings(1, 'a', { effort: null });
  assert.equal(info.effort, null);
  assert.deepEqual(query.calls.at(-1), ['applyFlagSettings', { effortLevel: null }]);
  assert.equal(t.calls.saved.at(-1).effort, null);
  t.host.dispose();

  const kept = [{ id: 'opus', name: 'Opus 9', efforts: ['low'] }];
  const other = setup({ adapter: { modelsFor: backend => (backend ? null : kept) } });
  assert.deepEqual(other.host.snapshot(1, 'b').info.models, kept);
  other.host.dispose();
});

test('a model list that fails is logged once and leaves the stand-in list', async () => {
  const warnings = [];
  const fake = createFakeSdk();
  const loadSdk = async () => {
    const sdk = await fake.loadSdk();
    return { ...sdk, query: input => Object.assign(sdk.query(input), { supportedModels: async () => { throw new Error('no list today'); } }) };
  };
  const failing = setup({ host: { loadSdk, log: { warn: text => warnings.push(text) } } });
  for (const id of ['a', 'b']) {
    await failing.host.submit(1, id, { id: `m-${id}`, text: 'hi' });
    await until(() => failing.host.get(1, id).live, 'the process');
    await tick();
  }
  assert.deepEqual(warnings.filter(text => text.includes('supportedModels')), ['[claude-chat] Claude Code did not answer supportedModels: no list today']);
  assert.deepEqual(failing.host.snapshot(1, 'a').info.models.map(model => model.id), ['fable', 'opus', 'sonnet', 'haiku']);
  failing.host.dispose();
});

test('a listed model keeps one short description and the id it stands for, when Claude Code gives them', () => {
  const [long, plain, odd] = modelsOf([
    { value: 'opus', displayName: 'Opus', description: ` ${'x'.repeat(200)} `, resolvedModel: 'claude-opus-9' },
    { value: 'haiku', description: '   ' },
    { value: 'sonnet', description: 7, resolvedModel: {} },
  ]);
  assert.equal(long.description, 'x'.repeat(120));
  assert.equal(long.resolved, 'claude-opus-9');
  assert.deepEqual(plain, { id: 'haiku', name: 'haiku', efforts: [] });
  assert.deepEqual(odd, { id: 'sonnet', name: 'sonnet', efforts: [] });
});

test('a suggestion that comes after the result and before the turn is said to be over is kept too', async () => {
  const t = setup();
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  query.state('running');
  query.text('done');
  query.result();
  query.emit({ type: 'prompt_suggestion', suggestion: 'Run the tests' });
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'the turn ended');
  assert.equal(t.host.snapshot(1, 'a').info.suggestion, 'Run the tests');
  t.host.dispose();
});

test('a closed suggestion is gone for every page, and a newer one is left', async () => {
  const t = setup();
  const events = t.watch();
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  query.result();
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'idle');
  query.emit({ type: 'prompt_suggestion', suggestion: 'Run the tests' });
  const info = () => t.host.snapshot(1, 'a').info;
  await until(() => info().suggestion, 'the suggestion');
  assert.deepEqual(t.host.dismissSuggestion(1, 'a', { text: 'an older one' }), { ok: true });
  assert.equal(info().suggestion, 'Run the tests');
  const before = events.length;
  assert.deepEqual(t.host.dismissSuggestion(1, 'a', { text: 'Run the tests' }), { ok: true });
  assert.equal(info().suggestion, null);
  assert.ok(events.slice(before).some(event => event.type === 'info' && event.info.suggestion === null), 'said on the stream');
  assert.deepEqual(t.host.dismissSuggestion(1, 'a'), { ok: true });
  t.host.dispose();
});

test('no suggestion stands in plan mode or after an interrupted reply', async () => {
  const t = setup();
  await t.say('hi');
  const query = t.sdk.last();
  const info = () => t.host.snapshot(1, 'a').info;
  const idle = async () => { query.state('idle'); await until(() => t.host.snapshot(1, 'a').state === 'idle', 'idle'); };
  const suggest = () => query.emit({ type: 'prompt_suggestion', suggestion: 'Run the tests' });
  query.init();
  query.state('running');
  query.result();
  await idle();
  suggest();
  await until(() => info().suggestion === 'Run the tests', 'a suggestion');
  await t.host.settings(1, 'a', { permission_mode: 'plan' });
  assert.equal(info().suggestion, null, 'dropped when plan mode is chosen');
  suggest();
  query.emit({ type: 'system', subtype: 'status', status: null, permissionMode: 'default' });
  await until(() => info().permission_mode === 'default', 'the mode');
  assert.equal(info().suggestion, null, 'none taken in plan mode');
  await t.say('long work');
  query.state('running');
  await until(() => t.host.snapshot(1, 'a').state === 'running', 'running');
  await t.host.interrupt(1, 'a');
  query.result({ subtype: 'error_during_execution', result: undefined });
  suggest();
  await idle();
  suggest();
  query.emit({ type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' });
  await until(() => info().permission_mode === 'acceptEdits', 'the messages were read');
  assert.equal(info().suggestion, null, 'none after an interrupt');
  await t.say('again');
  query.state('running');
  query.result();
  await idle();
  suggest();
  await until(() => info().suggestion === 'Run the tests', 'a suggestion again');
  t.host.dispose();
});

test('the suggested next message is kept in info until the next one goes, and the branch comes with info', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-repo-'));
  fs.mkdirSync(path.join(repo, '.git'));
  fs.writeFileSync(path.join(repo, '.git/HEAD'), 'ref: refs/heads/feat/one\n');
  const t = setup({ launch: { cwd: repo } });
  const events = t.watch();
  await t.say('hi');
  const query = t.sdk.last();
  assert.equal(query.options.promptSuggestions, true);
  const info = () => t.host.snapshot(1, 'a').info;
  assert.equal(info().branch, 'feat/one');
  query.init();
  query.state('running');
  query.result();
  query.state('idle');
  fs.writeFileSync(path.join(repo, '.git/HEAD'), 'ref: refs/heads/two\n');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'idle');
  query.emit({ type: 'prompt_suggestion', suggestion: `  Run the tests\n${'x'.repeat(3000)}` });
  await until(() => info().suggestion, 'the suggestion');
  assert.equal(info().suggestion.length, 2000);
  assert.ok(info().suggestion.startsWith('Run the tests\n'));
  assert.ok(events.some(event => event.type === 'info' && event.info.suggestion), 'sent to the page');
  assert.ok(!events.some(event => event.type === 'sdk' && event.message.type === 'prompt_suggestion'));
  await t.say('and then');
  assert.equal(info().suggestion, null, 'dropped when a message goes');
  // One that arrives while the next turn runs is too late.
  query.state('running');
  query.emit({ type: 'prompt_suggestion', suggestion: 'late' });
  query.result();
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'idle again');
  assert.equal(info().suggestion, null);
  assert.equal(info().branch, 'two', 'read again after a turn');
  fs.rmSync(repo, { recursive: true, force: true });
  t.host.dispose();
});

test('one running task is stopped; a task that is gone, ended or cannot be stopped is refused', async () => {
  const t = setup();
  await t.say('delegate');
  const query = t.sdk.last();
  assert.equal(t.host.snapshot(1, 'a').info.stop_task, true);
  query.init();
  query.state('running');
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'a1', task_type: 'local_agent', description: 'Look', tool_use_id: 'toolu_1' });
  query.emit({ type: 'system', subtype: 'task_started', task_id: 'b1', task_type: 'local_bash', description: 'npm test', is_backgrounded: true });
  const tasks = () => t.host.snapshot(1, 'a').tasks;
  await until(() => tasks().length === 2, 'the tasks');
  assert.deepEqual(await t.host.stopTask(1, 'a', 'a1'), { ok: true });
  assert.deepEqual(query.calls.filter(call => call[0] === 'stopTask'), [['stopTask', 'a1']]);
  await until(() => tasks()[0].status === 'stopped', 'stopped');
  await assert.rejects(t.host.stopTask(1, 'a', 'a1'), { message: 'CHAT_TASK_NOT_RUNNING', statusCode: 409 });
  await assert.rejects(t.host.stopTask(1, 'a', 'nothing'), { message: 'CHAT_TASK_NOT_FOUND', statusCode: 404 });
  query.stopTask = async () => { throw new Error('not this kind'); };
  await assert.rejects(t.host.stopTask(1, 'a', 'b1'), { message: 'CHAT_TASK_NOT_STOPPABLE', statusCode: 409 });
  delete query.stopTask;
  await assert.rejects(t.host.stopTask(1, 'a', 'b1'), { message: 'CHAT_TASK_NOT_STOPPABLE' });
  t.host.dispose();
});

test('a reader comes back with its cursor: replay, reset when too old, reset after a restart of the server', async () => {
  const t = setup({ host: { logLimits: { maxEvents: 6 } } });
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  await until(() => t.host.snapshot(1, 'a').info.claude_code_version, 'init');
  const before = t.host.snapshot(1, 'a').last_seq;
  query.text('one');
  await until(() => t.host.snapshot(1, 'a').last_seq > before, 'a message');
  const some = t.watch('a', before);
  assert.ok(some.length >= 1 && some.every(event => event.seq > before && event.type !== 'reset'));
  for (let i = 0; i < 10; i += 1) query.text(`more ${i}`);
  await until(() => t.host.snapshot(1, 'a').first_seq > before + 1, 'the log to drop');
  const old = t.watch('a', before);
  assert.deepEqual([old[0].type, old[0].reason, old[0].session_id], ['reset', 'log_truncated', SESSION]);
  assert.equal(old.length, 7);
  const snapshot = t.host.snapshot(1, 'a');
  assert.equal(t.watch('a', snapshot.last_seq).length, 0);
  assert.equal(t.watch('a', snapshot.first_seq - 1).length, 6);
  assert.equal(t.watch('a', 1234)[0].reason, 'restarted');
  assert.equal(t.watch('a', snapshot.last_seq + 100)[0].reason, 'restarted');
  t.host.dispose();
});

test('conversation_reset stores the new id, empties the log and tells the pages', async () => {
  const t = setup();
  const events = t.watch();
  await t.say('/clear');
  const query = t.sdk.last();
  query.init();
  const next = '99999999-2222-4333-8444-555555555555';
  query.emit({ type: 'conversation_reset', new_conversation_id: next, trigger: 'clear' });
  await until(() => of(events, 'reset').length === 1, 'reset');
  assert.deepEqual([of(events, 'reset')[0].reason, of(events, 'reset')[0].session_id], ['conversation_reset', next]);
  assert.deepEqual(t.calls.sessionIds, [next]);
  const snapshot = t.host.snapshot(1, 'a');
  assert.equal(snapshot.session_id, next);
  const replay = t.watch('a', snapshot.first_seq - 1);
  assert.equal(of(replay, 'user').length, 0);
  assert.equal(of(replay, 'reset').length, 0);
  t.host.dispose();
});

test('/clear tells the adapter once, and an init or a repeated report does not', async () => {
  const cleared = [];
  const t = setup({ adapter: { conversationCleared: (taskId, id, sessionId) => cleared.push([taskId, id, sessionId]) } });
  const events = t.watch();
  await t.say('/clear');
  const query = t.sdk.last();
  query.init({ session_id: '88888888-2222-4333-8444-555555555555' });
  await until(() => t.calls.sessionIds.length === 1, 'the id of init');
  assert.deepEqual(cleared, []);
  const next = '99999999-2222-4333-8444-555555555555';
  query.emit({ type: 'conversation_reset', new_conversation_id: next, trigger: 'clear' });
  query.emit({ type: 'conversation_reset', new_conversation_id: next, trigger: 'clear' });
  await until(() => of(events, 'reset').length === 2, 'the resets');
  assert.deepEqual(cleared, [[1, 'a', next]]);
  t.host.dispose();
});

test('a name given before the conversation has a file is written when it does; a newer one replaces it', async () => {
  const file = path.join(root, 'pending-name.jsonl');
  let ready = false;
  const t = setup({ adapter: { historyFile: () => (ready ? file : null) } });
  const names = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line).customTitle).filter(Boolean) : []);
  assert.equal(await t.host.rename(1, 'a', 'First'), false);
  assert.equal(await t.host.rename(1, 'a', 'Second'), false);
  // Another conversation than the named one: the name is dropped.
  assert.equal(await t.host.rename(1, 'b', 'Lost'), false);
  t.rows.get('1:b').sessionId = '44444444-2222-4333-8444-555555555555';
  await t.say('hi', 'b');
  ready = true;
  t.sdk.last().init({ session_id: '44444444-2222-4333-8444-555555555555' });
  t.sdk.last().result();
  await until(() => t.host.snapshot(1, 'b').state === 'idle', 'the turn of b');
  await t.say('hi', 'a');
  t.sdk.last().init({ session_id: SESSION });
  t.sdk.last().result();
  await until(() => names().length > 0, 'the name');
  assert.deepEqual(names(), ['Second']);
  t.host.dispose();
});

test('/rename and /name rename the row and never reach Claude, during a turn and with no process', async () => {
  const renamed = [];
  const t = setup({ adapter: { renameRow: (taskId, id, name) => { renamed.push([id, name]); return name; } } });
  assert.deepEqual(await t.say('/rename Before the start'), { id: 'm1', queued: false, renamed: 'Before the start' });
  assert.equal(t.sdk.queries.length, 0, 'no process is started');
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  await until(() => query.received.length === 1, 'the first message');
  assert.equal((await t.say('/name  During a turn ', 'a', { id: 'again' })).renamed, 'During a turn');
  assert.equal((await t.say('/rename During a turn', 'a', { id: 'again' })).renamed, 'During a turn');
  assert.deepEqual(renamed, [['a', 'Before the start'], ['a', 'During a turn']], 'a repeated id renames once');
  assert.equal(t.host.snapshot(1, 'a').queue.length, 0);
  assert.equal(query.received.length, 1, 'only the first message');
  // Bare, or not the command: it is a message as before.
  await t.say('/rename');
  await t.say('/renamed x');
  assert.equal(renamed.length, 2);
  t.host.dispose();
});

test('a crashed process stops the session, and the next message resumes it', async () => {
  const t = setup();
  const events = t.watch();
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  const waiting = query.ask('Bash', { command: 'x' });
  await until(() => t.host.snapshot(1, 'a').pending.length === 1, 'the request');
  query.crash(new Error('Claude Code process exited with code 1 at /Users/someone/.local/bin/claude'));
  await until(() => t.host.snapshot(1, 'a').state === 'stopped', 'stopped');
  assert.equal((await waiting).behavior, 'deny');
  const stopped = of(events, 'state').at(-1);
  assert.equal(stopped.error.code, 'CHAT_STOPPED');
  assert.ok(!JSON.stringify(stopped).includes('/Users/'), 'no paths in an event');
  assert.equal(t.host.snapshot(1, 'a').live, false);
  assert.deepEqual(t.calls.released, ['a']);
  await t.say('again');
  assert.equal(t.sdk.queries.length, 2);
  assert.equal(t.sdk.last().options.resume, SESSION);
  assert.equal(t.sdk.last().options.sessionId, undefined);
  assert.equal(t.host.snapshot(1, 'a').state, 'starting');
  t.host.dispose();
});

test('a start that fails and a missing sign-in are named', async () => {
  const t = setup();
  t.sdk.failWith = new Error('spawn /opt/x/claude ENOENT');
  t.host.submit(1, 'a', { id: 'x', text: 'hi' });
  await until(() => t.host.snapshot(1, 'a').state === 'error', 'error');
  assert.equal(t.host.snapshot(1, 'a').error.code, 'CHAT_START_FAILED');
  assert.ok(!t.host.snapshot(1, 'a').error.detail.includes('/opt'));
  assert.deepEqual(t.host.snapshot(1, 'a').queue.map(item => item.id), ['x'], 'the message was not read');
  t.sdk.failWith = null;
  await t.say('hi');
  const query = t.sdk.last();
  await until(() => query.received.length === 2, 'both messages');
  query.init();
  query.result({ is_error: true, subtype: 'success', result: 'Not logged in · Please run /login' });
  await until(() => t.host.snapshot(1, 'a').state === 'error', 'signed out');
  assert.equal(t.host.snapshot(1, 'a').error.code, 'CHAT_SIGNED_OUT');
  assert.equal(query.closed, true);
  assert.equal(cleanMessage('token abcdefghijklmnopqrstuvwxyz0123456789ABCDEF at https://x.y/z'), 'token <x> at <url>');
  t.host.dispose();
});

test('an idle process is closed after 15 minutes, but not while a turn, a request or background work is open', async () => {
  const t = setup();
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  query.state('running');
  query.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'x' }] });
  await tick(); await tick();
  t.clock.advance(16 * 60 * 1000);
  assert.equal(query.closed, false, 'a turn runs');
  query.result();
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'idle');
  assert.equal(t.host.sessions()[0].shells, 1);
  t.clock.advance(16 * 60 * 1000);
  assert.equal(query.closed, false, 'background work runs');
  query.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  await until(() => t.host.sessions()[0].background === 0, 'no background work');
  t.clock.advance(14 * 60 * 1000);
  assert.equal(query.closed, false);
  t.clock.advance(60 * 1000);
  assert.equal(query.closed, true);
  assert.equal(t.host.snapshot(1, 'a').state, 'idle');
  assert.equal(t.host.snapshot(1, 'a').live, false);
  await t.say('more');
  assert.equal(t.sdk.last().options.resume, SESSION);
  t.sdk.last().init();
  // A total below what is known does not carry the earlier turns: they are added.
  t.sdk.last().result({ total_cost_usd: 0.1 });
  await until(() => Math.abs(t.host.snapshot(1, 'a').info.cost_usd - 0.35) < 1e-9, 'the cost of both processes');
  t.host.dispose();
});

test('the limit of processes: the idle one used longest ago goes, and CHAT_LIMIT when none is idle', async () => {
  const t = setup({ maxLive: 2 });
  const finish = async query => { query.init(); query.result(); query.state('idle'); await tick(); await tick(); };
  await t.say('a', 'a'); const first = t.sdk.last(); await finish(first);
  t.clock.advance(1000);
  await t.say('b', 'b'); const second = t.sdk.last(); await finish(second);
  t.clock.advance(1000);
  await t.say('c', 'c'); const third = t.sdk.last();
  assert.equal(first.closed, true);
  assert.equal(second.closed, false);
  await t.say('b again', 'b');
  assert.throws(() => t.host.submit(1, 'a', { id: 'z', text: 'x' }), { message: 'CHAT_LIMIT', statusCode: 429 });
  assert.equal(third.closed, false);
  t.host.dispose();
});

test('closing, deleting and shutting down end the process; a session in a terminal is refused', async () => {
  const t = setup();
  await t.say('a', 'a');
  await t.say('b', 'b');
  const [first, second] = t.sdk.queries;
  assert.equal(t.host.stop(1, 'a'), true);
  assert.equal(first.closed, true);
  assert.equal(t.host.snapshot(1, 'a').state, 'stopped');
  let ended = false;
  t.host.subscribe(1, 'b', 0, () => {}, () => { ended = true; });
  t.host.closeTask(1);
  assert.equal(second.closed, true);
  assert.equal(ended, true);
  assert.equal(t.host.get(1, 'b'), null);
  t.host.dispose();
  assert.equal(t.clock.pending(), 0);
  const busy = setup({ busyElsewhere: true });
  assert.throws(() => busy.host.submit(1, 'a', { id: 'x', text: 'hi' }), { message: 'CHAT_START_FAILED', statusCode: 409 });
});

test('the T-Attention task of the session is set to needs you and taken back, only when it exists', async () => {
  const updates = [];
  let item = { id: 7, status: 'working' };
  const service = { getByRef: ref => (ref === `claude:${SESSION}` ? item : null), update: (id, body) => { updates.push([id, body.status, body.attention_reason]); item = { ...item, status: body.status }; } };
  const report = createAttentionReporter({ main: () => null, service: () => service });
  const request = { tool_name: 'Bash' };
  await report({ sessionId: SESSION, state: 'waiting', request });
  await report({ sessionId: SESSION, state: 'working', request });
  await report({ sessionId: SESSION, state: 'working', request });
  await report({ sessionId: 'other', state: 'waiting', request });
  assert.deepEqual(updates, [[7, 'waiting_user', 'Claude needs your permission to use Bash'], [7, 'working', null]]);
  const calls = [];
  const through = createAttentionReporter({ main: () => ({ mode: () => 'through', handle: async call => { calls.push([call.method, call.path]); return { status: 200, body: { item: { id: 9, status: 'working' } } }; } }), service: () => null });
  await through({ sessionId: SESSION, state: 'waiting', request });
  assert.deepEqual(calls, [['GET', `/by-ref/claude%3A${SESSION}`], ['PATCH', '/9']]);
});

test('history comes from the transcript in pages, without what a rewind left behind', () => {
  const file = path.join(root, 'history.jsonl');
  const line = (uuid, parentUuid, type, text, extra = {}) => JSON.stringify({ uuid, parentUuid, type, timestamp: '2026-01-01T00:00:00Z', message: { role: type, content: text }, ...extra });
  fs.writeFileSync(file, [
    line('u1', null, 'user', 'one'), line('a1', 'u1', 'assistant', 'first'), line('gone', 'a1', 'user', 'rewound'),
    line('u2', 'a1', 'user', 'two'), line('meta', 'u2', 'user', 'caveat', { isMeta: true }), line('a2', 'meta', 'assistant', 'second'),
    line('side', 'a2', 'assistant', 'sub-agent', { isSidechain: true }), 'not json', '{"type":"summary"}', '',
  ].join('\n'));
  const all = historyPage(file, {});
  assert.deepEqual(all.messages.map(message => message.uuid), ['u1', 'a1', 'u2', 'a2']);
  assert.equal(all.next, null);
  const newest = historyPage(file, { limit: 3 });
  assert.deepEqual([newest.messages.map(message => message.uuid), newest.next], [['a1', 'u2', 'a2'], 'a1']);
  const older = historyPage(file, { limit: 3, before: newest.next });
  assert.deepEqual([older.messages.map(message => message.uuid), older.next], [['u1'], null]);
  assert.deepEqual(historyPage(null, {}), { messages: [], next: null });
});

test('history carries who Claude Code says a user entry is from', () => {
  const file = path.join(root, 'history-origin.jsonl');
  const line = (uuid, parentUuid, type, text, extra = {}) => JSON.stringify({ uuid, parentUuid, type, timestamp: '2026-01-01T00:00:00Z', message: { role: type, content: text }, ...extra });
  fs.writeFileSync(file, [
    line('u1', null, 'user', 'one', { origin: { kind: 'human' } }), line('a1', 'u1', 'assistant', 'first', { origin: { kind: 'human' } }),
    line('u2', 'a1', 'user', '<task-notification></task-notification>', { origin: { kind: 'task-notification', producer: 'x' } }), line('u3', 'u2', 'user', 'old'),
  ].join('\n'));
  assert.deepEqual(historyPage(file, {}).messages.map(message => [message.uuid, message.origin]), [['u1', 'human'], ['a1', undefined], ['u2', 'task-notification'], ['u3', undefined]]);
});

const openOf = (t, id = 'a') => t.host.sessions().find(item => item.terminalId === id)?.open;
function countedSetup() {
  const told = { count: 0 };
  return { told, ...setup({ adapter: { changed: () => { told.count += 1; } } }) };
}

test('a chat a page opened stays open after the page left, and neither leaving nor coming back is reported', () => {
  const t = countedSetup();
  const first = t.watch('a');
  assert.deepEqual(t.host.sessions().map(item => [item.live, item.open]), [[false, true]]);
  assert.equal(t.told.count, 1);
  const second = t.watch('a');
  assert.equal(t.told.count, 1, 'a second page changes nothing');
  first.stop();
  second.stop();
  second.stop();
  assert.equal(openOf(t), true);
  assert.equal(t.told.count, 1, 'the last page left: nothing to report');
  t.watch('a').stop();
  t.watch('a').stop();
  assert.equal(openOf(t), true);
  assert.equal(t.told.count, 1, 'a reconnect reports nothing');
});

test('a started chat stays open when its idle process is ended, with or without a page', async () => {
  const t = setup();
  await t.say('hi');
  assert.equal(openOf(t), true);
  const query = t.sdk.last();
  query.init();
  query.result();
  query.state('idle');
  await until(() => t.host.snapshot(1, 'a').state === 'idle', 'idle');
  t.clock.advance(15 * 60 * 1000);
  assert.deepEqual(t.host.sessions().map(item => [item.live, item.open]), [[false, true]]);
  t.host.dispose();
});

test('closing, a failed start and the hand-over to a terminal end an open chat, and a page does not reopen a stopped one', async () => {
  const t = countedSetup();
  // Closed while no process runs: no state changes, and it is reported all the same.
  t.watch('b');
  const before = t.told.count;
  t.host.stop(1, 'b');
  assert.equal(openOf(t, 'b'), false);
  assert.ok(t.told.count > before);
  // Closed while the process runs: the session is stopped, and a page on its stream does not make it open.
  await t.say('hi');
  t.sdk.last().init();
  t.host.stop(1, 'a');
  assert.equal(t.host.snapshot(1, 'a').state, 'stopped');
  assert.equal(openOf(t), false);
  const stopped = t.told.count;
  t.watch('a').stop();
  assert.equal(openOf(t), false);
  assert.equal(t.told.count, stopped);
  // A new message starts it again.
  await t.say('again');
  assert.equal(openOf(t), true);
  // The process ends before it answers: a failed start.
  t.sdk.last().crash();
  await until(() => ['error', 'stopped'].includes(t.host.snapshot(1, 'a').state), 'the failure');
  assert.equal(openOf(t), false);
  t.watch('a').stop();
  assert.equal(openOf(t), false);
  // Handed over to a terminal: the chat is gone.
  t.watch('c');
  assert.equal(openOf(t, 'c'), true);
  await t.host.handOver(1, 'c');
  assert.equal(openOf(t, 'c'), undefined);
  t.host.dispose();
});

test('a link a program opened is offered to the pages of the stream: the first "shown" takes it, every "no" or no answer leaves it to the engine', async () => {
  const t = setup();
  const offer = () => t.host.offerLink(1, 'a', 'https://example.com/pr/1', { timeoutMs: 2000 });
  assert.deepEqual(await offer(), { delivered: false, reason: 'no-viewer' }, 'a session nobody asked for');
  t.host.snapshot(1, 'a');
  assert.deepEqual(await offer(), { delivered: false, reason: 'no-viewer' }, 'no page reads the stream');

  const one = t.watch();
  const seq = t.host.snapshot(1, 'a').last_seq;
  const taken = offer();
  const [event] = of(one, 'open-link');
  assert.deepEqual([event.url, event.agent, typeof event.id, event.seq], ['https://example.com/pr/1', 'claude', 'string', undefined]);
  assert.equal(t.host.snapshot(1, 'a').last_seq, seq, 'not kept in the log');
  assert.equal(of(t.watch('a'), 'open-link').length, 0, 'a page that connects later does not get it');
  assert.deepEqual(t.host.linkResult(1, 'a', { id: 'other', shown: true }), { taken: false });
  assert.deepEqual(t.host.linkResult(1, 'b', { id: event.id, shown: true }), { taken: false }, 'the offer of another session');
  assert.deepEqual(t.host.linkResult(1, 'a', { id: event.id, shown: true }), { taken: true });
  assert.deepEqual(await taken, { delivered: true });
  assert.deepEqual(t.host.linkResult(1, 'a', { id: event.id, shown: true }), { taken: false }, 'a second "shown"');
  assert.throws(() => t.host.linkResult(1, 'a', { id: event.id }), /INVALID_LINK_RESULT/);
});

test('a link offer with two pages: one "no" leaves it open for the other, both "no" end it, silence ends it', async () => {
  const t = setup();
  const one = t.watch();
  const two = t.watch();
  const offer = () => t.host.offerLink(1, 'a', 'https://example.com/', { timeoutMs: 2000 });
  const idOf = list => of(list, 'open-link').at(-1).id;

  const second = offer();
  assert.equal(idOf(one), idOf(two));
  assert.deepEqual(t.host.linkResult(1, 'a', { id: idOf(one), shown: false }), { taken: false });
  assert.deepEqual(t.host.linkResult(1, 'a', { id: idOf(two), shown: true }), { taken: true });
  assert.deepEqual(await second, { delivered: true });

  const refused = offer();
  t.host.linkResult(1, 'a', { id: idOf(one), shown: false });
  t.host.linkResult(1, 'a', { id: idOf(two), shown: false });
  assert.deepEqual(await refused, { delivered: false, reason: 'not-shown' });

  const silent = offer();
  t.clock.advance(2000);
  assert.deepEqual(await silent, { delivered: false, reason: 'no-answer' });
  assert.deepEqual(t.host.linkResult(1, 'a', { id: idOf(one), shown: true }), { taken: false }, 'too late: the engine opened it');

  one.stop();
  two.stop();
  assert.deepEqual(await offer(), { delivered: false, reason: 'no-viewer' });
});

test('a service of this server chooses a mode: applied to the running query, a new process where the allowance differs, never under a turn', async () => {
  const changed = [];
  const t = setup({ adapter: { modeChanged: (task, id, mode) => changed.push([id, mode]) } });
  await t.say('hi');
  const query = t.sdk.last();
  query.init();
  await until(() => t.host.snapshot(1, 'a').info.model, 'the info');
  // A turn runs: full permission needs a new process, which waits.
  await assert.rejects(t.host.choosePermission(1, 'a', 'bypassPermissions'), { message: 'CHAT_BUSY' });
  await t.host.choosePermission(1, 'a', 'acceptEdits');
  assert.deepEqual([query.calls.at(-1), t.calls.saved.at(-1).permission_mode, t.host.snapshot(1, 'a').info.permission_mode], [['setPermissionMode', 'acceptEdits'], 'acceptEdits', 'acceptEdits']);
  assert.deepEqual(changed, [], 'its own choice is not told back');
  // Claude Code changes it: told to the adapter.
  query.emit({ type: 'system', subtype: 'status', status: null, permissionMode: 'auto' });
  await until(() => changed.length === 1, 'the change');
  assert.deepEqual(changed, [['a', 'auto']]);
  query.emit({ type: 'result', subtype: 'success' });
  query.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' });
  await until(() => t.host.get(1, 'a').state === 'idle', 'the turn ends');
  await t.host.choosePermission(1, 'a', 'bypassPermissions');
  assert.equal(t.host.get(1, 'a').live, false, 'the process ended; the next message starts one with the allowance');
  assert.equal(t.calls.saved.at(-1).permission_mode, 'bypassPermissions');
  await assert.rejects(t.host.choosePermission(1, 'a', 'root'), { message: 'INVALID_CHAT_SETTINGS' });
  t.host.dispose();
});

test('a browser command that runs is named for its question, and how the question ends goes to the open chat', async () => {
  let answers = [];
  const t = setup({ adapter: { browserAnswers: () => answers } });
  const events = t.watch();
  assert.deepEqual(t.host.snapshot(1, 'a').browser_answers, []);
  await t.say('submit it');
  await until(() => t.sdk.last().received.length === 1, 'the message');
  t.sdk.last().emit({ type: 'assistant', parent_tool_use_id: null, session_id: SESSION, message: { id: 'm', role: 'assistant', content: [
    { type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'tcli browser click --text Send', description: 'Submit the report' } },
  ] } });
  await until(() => t.host.browserCall(1, 'a'), 'the call');
  assert.deepEqual(t.host.browserCall(1, 'a'), { after: 'toolu_b', intent: 'Submit the report' });
  assert.equal(t.host.browserCall(1, 'b'), null);
  t.host.browserAnswersChanged();
  assert.equal(of(events, 'browser_answers').length, 0, 'nothing to say yet');
  answers = [{ id: 'ap_1', outcome: 'allowed' }];
  t.host.browserAnswersChanged();
  t.host.browserAnswersChanged();
  assert.deepEqual(of(events, 'browser_answers').map(event => event.browser_answers), [answers], 'once per change');
  events.stop();
});

test('a copy by a program is sent to the pages of the stream only, and not kept in the log', async () => {
  const t = setup();
  assert.deepEqual(t.host.offerCopy(1, 'a', 'x'), { delivered: false });
  const one = t.watch();
  const seq = t.host.snapshot(1, 'a').last_seq;
  assert.deepEqual(t.host.offerCopy(1, 'a', 'copied text'), { delivered: true });
  const [event] = of(one, 'copy');
  assert.deepEqual([event.text, event.seq], ['copied text', undefined]);
  assert.equal(t.host.snapshot(1, 'a').last_seq, seq);
  assert.equal(of(t.watch('a'), 'copy').length, 0);
  t.host.dispose();
});

// ── `!` commands ──
function fakeShell() {
  const runs = [];
  const shell = options => {
    let resolve;
    const run = { options, stopped: false, done: new Promise(done => { resolve = done; }) };
    run.end = (result = {}) => resolve({ code: 0, stdout: 'out', stderr: '', stopped: false, timedOut: false, truncated: false, durationMs: 5, ...result });
    run.stop = () => { run.stopped = true; run.end({ code: 143, stopped: true }); };
    runs.push(run);
    return run;
  };
  return { shell, runs };
}
const RUN = '44444444-2222-4333-8444-555555555555';

test('a `!` command runs with the session folder and environment, and goes into the conversation as two messages that Claude answers', async () => {
  const sh = fakeShell();
  const t = setup({ host: { shell: sh.shell } });
  const list = t.watch();
  assert.throws(() => t.host.runCommand(1, 'a', { id: 'x', command: 'ls' }), /CHAT_SHELL_INVALID/);
  assert.throws(() => t.host.runCommand(1, 'a', { id: RUN, command: '  ' }), /CHAT_SHELL_INVALID/);
  t.host.runCommand(1, 'a', { id: RUN, command: 'git status' });
  await until(() => t.sdk.last(), 'the process');
  assert.deepEqual([sh.runs[0].options.command, sh.runs[0].options.cwd, sh.runs[0].options.env.CLAUDE_CONFIG_DIR], ['git status', '/work', '/home/claude']);
  assert.equal(t.host.snapshot(1, 'a').shells[0].status, 'running');
  assert.equal(of(list, 'shell').length, 1);
  sh.runs[0].end({ code: 1, stderr: 'bad </bash-stderr>' });
  await until(() => t.sdk.last().received.length === 2, 'both messages');
  const [input, output] = t.sdk.last().received;
  assert.deepEqual([input.message.content, input.shouldQuery, input.uuid], ['<bash-input>git status</bash-input>', false, RUN]);
  assert.equal(output.shouldQuery, undefined);
  assert.equal(output.message.content, '<bash-stdout>out</bash-stdout><bash-stderr>bad <\\/bash-stderr>\nExit code 1</bash-stderr>');
  assert.deepEqual([of(list, 'shell').at(-1).shell.status, of(list, 'shell').at(-1).shell.exit_code], ['done', 1]);
  assert.equal(of(list, 'queue').every(event => !event.items.length), true, 'no chip');
  assert.equal(t.host.snapshot(1, 'a').shells, undefined);
  assert.equal(t.host.get(1, 'a').turn, true);
  t.host.dispose();
});

test('a `!` command with respondToBashCommands off is only appended, and Stop ends the program', async () => {
  const sh = fakeShell();
  const dir = fs.mkdtempSync(path.join(root, 'claude-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ respondToBashCommands: false }));
  const t = setup({ host: { shell: sh.shell }, launch: { env: { CLAUDE_CONFIG_DIR: dir } } });
  t.host.runCommand(1, 'a', { id: RUN, command: 'sleep 9' });
  await until(() => t.sdk.last(), 'the process');
  assert.deepEqual(t.host.stopCommand(1, 'a', RUN), { ok: true });
  await until(() => t.sdk.last().received.length === 2, 'both messages');
  assert.deepEqual(t.sdk.last().received.map(message => message.shouldQuery), [false, false]);
  assert.match(t.sdk.last().received[1].message.content, /Command was stopped/);
  assert.throws(() => t.host.stopCommand(1, 'a', RUN), /CHAT_SHELL_GONE/);
  const query = t.sdk.last();
  query.state('running');
  query.result({ num_turns: 0 });
  query.result({ num_turns: 0 });
  query.state('idle');
  await tick();
  await tick();
  assert.equal(t.host.get(1, 'a').turn, false, 'no turn started');
  assert.equal(t.calls.turns.length, 0, 'and none ended');
  t.host.dispose();
});

test('MCP servers: listed without their configuration, from a process started for the request; reconnect, on or off, sign in', async () => {
  const t = setup({ launch: { mcpServers: { peers: { type: 'http', url: 'http://x' } } } });
  t.sdk.mcp = [
    { name: 'peers', status: 'connected', config: { headers: { Authorization: 'secret-value' } }, tools: [{ name: 'search' }] },
    { name: 'db', status: 'failed', scope: 'user', config: { type: 'stdio', command: 'pg', env: { PASSWORD: 'secret-value' } }, error: 'token=secret-value refused' },
    { name: 't-agent-decisions', status: 'connected' },
  ];
  const listed = await t.host.mcpList(1, 'a');
  assert.deepEqual(listed.servers.map(server => [server.name, server.from, server.transport, server.tools]), [['peers', 'tagent', '', ['search']], ['db', 'user', 'stdio', []]]);
  assert.ok(!JSON.stringify(listed).includes('secret-value'));
  assert.deepEqual(t.host.snapshot(1, 'a').info.mcp_servers, [{ name: 'peers', status: 'connected' }, { name: 'db', status: 'failed' }]);
  t.sdk.mcpError = 'spawn pg ENOENT';
  await assert.rejects(t.host.mcpDo(1, 'a', 'db', 'reconnect'), error => error.code === 'CHAT_MCP_FAILED' && /ENOENT/.test(error.detail));
  t.sdk.mcpError = null;
  assert.equal((await t.host.mcpDo(1, 'a', 'db', 'toggle', { enabled: false })).servers[1].status, 'disabled');
  assert.deepEqual(await t.host.mcpDo(1, 'a', 'db', 'signin'), { url: 'https://auth.example/authorize' });
  await assert.rejects(t.host.mcpDo(1, 'a', 'db', 'callback', { url: 'file:///x' }), /CHAT_MCP_INVALID/);
  await assert.rejects(t.host.mcpDo(1, 'a', 'db', 'callback', { url: 'http://localhost:1/callback' }), /CHAT_MCP_FAILED/);
  assert.equal((await t.host.mcpDo(1, 'a', 'db', 'callback', { url: 'http://localhost:1/callback?code=c' })).servers[1].status, 'connected');
  await assert.rejects(t.host.mcpDo(1, 'a', 't-agent-decisions', 'toggle', { enabled: false }), /CHAT_MCP_INVALID/);
  await assert.rejects(t.host.mcpDo(1, 'a', 'db', 'remove'), /CHAT_MCP_INVALID/);
  t.host.dispose();
});

test('command screens: what Claude Code answers, rules and switches written to the settings files, sign-in', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'screens-'));
  const cwd = fs.mkdtempSync(path.join(root, 'folder-'));
  const t = setup({ launch: { cwd, env: { CLAUDE_CONFIG_DIR: dir } } });
  await assert.rejects(t.host.screenOf(1, 'a', 'other'), /CHAT_SCREEN_INVALID/);
  const rules = await t.host.permissionRule(1, 'a', { action: 'add', behavior: 'allow', rule: 'Bash(ls:*)' });
  assert.deepEqual(rules.rules.map(rule => [rule.source, rule.rule]), [['flagSettings', 'Bash(ls:*)'], ['localSettings', 'Bash(ls:*)']]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf8')).permissions.allow, ['Bash(ls:*)']);
  assert.equal((await t.host.permissionRule(1, 'a', { action: 'remove', behavior: 'allow', rule: 'Bash(ls:*)' })).rules.length, 1);
  await assert.rejects(t.host.permissionRule(1, 'a', { action: 'add', behavior: 'maybe', rule: 'x' }), /CHAT_SCREEN_INVALID/);
  assert.equal((await t.host.screenOf(1, 'a', 'hooks')).hooks[0].text.includes('abc123def'), false, 'a secret in a command is masked');
  assert.equal((await t.host.screenOf(1, 'a', 'memory')).auto.enabled, true);
  assert.deepEqual((await t.host.screenOf(1, 'a', 'status')).rows.map(row => row.key), ['version', 'account', 'model', 'folder', 'mcp']);
  const config = await t.host.configChange(1, 'a', { key: 'respondToBashCommands', value: false });
  assert.equal(config.settings.respondToBashCommands, false);
  assert.deepEqual(config.output_styles, ['default', 'Explanatory']);
  assert.equal((await t.host.configChange(1, 'a', { key: 'outputStyle', value: 'Explanatory' })).output_style, 'Explanatory');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), { respondToBashCommands: false, outputStyle: 'Explanatory' });
  await assert.rejects(t.host.configChange(1, 'a', { key: 'permissions', value: true }), /CHAT_SCREEN_INVALID/);
  t.sdk.screens = { list_permission_rules: null };
  await assert.rejects(t.host.screenOf(1, 'a', 'permissions'), error => error.code === 'CHAT_SCREEN_FAILED');
  assert.match((await t.host.loginStart(1, 'a')).url, /^https:\/\/claude\.com\//);
  await assert.rejects(t.host.loginCode(1, 'a', { code: 'nostate' }), /CHAT_SCREEN_INVALID/);
  await assert.rejects(t.host.loginCode(1, 'a', { code: 'bad#s' }), /CHAT_SCREEN_FAILED/);
  assert.deepEqual(await t.host.loginCode(1, 'a', { code: 'good#s' }), { done: true });
  t.host.dispose();
});

test('a provider session lists the provider models, never what Claude Code answers, and keeps its choices within them', async () => {
  const { providerModels } = require('../lib/agent-backends');
  const list = providerModels('deepseek', {});
  const fake = createFakeSdk();
  const loadSdk = async () => {
    const sdk = await fake.loadSdk();
    return { ...sdk, query: input => Object.assign(sdk.query(input), { supportedModels: async () => [{ value: 'fable', displayName: 'Fable', supportsEffort: true }] }) };
  };
  const saved = [];
  const t = setup({ host: { loadSdk }, adapter: { modelsFor: backend => (backend ? list : null), saveModels: (...given) => saved.push(given) }, launch: { backend: 'deepseek', model: 'deepseek-flash[1m]', effort: 'max' } });
  t.row('d', { backend: 'deepseek' });
  await t.host.submit(1, 'd', { id: 'm1', text: 'hi' });
  await until(() => fake.queries.length, 'the query');
  await tick();
  const query = fake.last();
  assert.deepEqual(t.host.snapshot(1, 'd').info.models, list);
  assert.deepEqual(saved, []);
  let { info } = await t.host.settings(1, 'd', { model: 'deepseek-v4-pro[1m]', effort: 'low' });
  assert.deepEqual([info.model, info.effort], ['deepseek-v4-pro[1m]', 'low']);
  assert.deepEqual(query.calls.slice(-2), [['setModel', 'deepseek-v4-pro[1m]'], ['applyFlagSettings', { effortLevel: 'low' }]]);
  ({ info } = await t.host.settings(1, 'd', { effort: null }));
  assert.equal(info.effort, 'max');
  assert.deepEqual(query.calls.at(-1), ['applyFlagSettings', { effortLevel: 'max' }]);
  ({ info } = await t.host.settings(1, 'd', { model: 'opus', effort: 'medium' }));
  assert.deepEqual([info.model, info.effort], ['deepseek-flash[1m]', 'max']);
  t.host.dispose();
});
