// Delivering a prompt to a conversation ("Delivering a prompt" in docs/design/attention-prompt-schedules.md), services/prompt-delivery.js with fake sessions: idle, busy then
// idle, busy past the limit, a deleted terminal (a new one continues the conversation, or starts a new one with a note), a stopped terminal, a task that is gone or
// archived, a session that disappears while waiting, the minimum wait of a fresh session, cancel, the wake-up on activity, and a wait taken up again after a restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPromptDelivery, NOT_RESUMED } = require('../services/prompt-delivery');

const CONVERSATION = { agent: 'claude', id: '11111111-2222-3333-4444-555555555555' };
function fakeSessions(initial = {}) {
  const state = {
    task: 'ok', terminals: new Map(Object.entries({ t1: { state: 'idle', agent: 'claude' }, ...initial })), sent: [], opened: [], started: [], conversation: true, activity: new Set(), seq: 0,
    ids: { t1: CONVERSATION.id },
  };
  return {
    state,
    taskState: () => state.task,
    inspect: (task, terminal) => state.terminals.get(terminal) || { state: 'gone', agent: null },
    conversationExists: () => state.conversation,
    openSession: (task, options) => {
      const id = `new${++state.seq}`;
      state.opened.push({ task, ...options, id });
      state.terminals.set(id, { state: 'busy', agent: 'claude' });
      return { terminal_id: id, title: options.title, resumed: Boolean(options.resumeId) };
    },
    startTerminal: (task, terminal) => { state.started.push(terminal); state.terminals.get(terminal).state = 'busy'; return true; },
    send: (task, terminal, text) => { state.sent.push({ terminal, text }); return true; },
    agentSession: (task, terminal) => ({ agent: 'claude', id: state.ids[terminal] || CONVERSATION.id }),
    onActivity: fn => { state.activity.add(fn); return () => state.activity.delete(fn); },
  };
}
const order = (extra = {}) => ({ task_id: 7, terminal_id: 't1', text: 'check the build', agent_session: CONVERSATION, busy_wait_min: 30, title: 'Nightly', ...extra });
function run(sessions, extra = {}, options = {}) {
  const clock = options.clock || { now: 1_000_000 };
  const progress = [];
  let result = null;
  const delivery = createPromptDelivery({ sessions, now: () => clock.now, pollMs: options.pollMs || 15 });
  const handle = delivery.start(order(extra), { onProgress: info => progress.push(info), onEnd: value => { result = value; } });
  return { handle, progress, clock, result: () => result, done: handle.done.then(() => result) };
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('an idle session gets the prompt at once and the conversation id is read again', async () => {
  const sessions = fakeSessions();
  sessions.state.ids.t1 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'; // after a /clear the session has another id
  const { done } = run(sessions);
  const result = await done;
  assert.deepEqual(sessions.state.sent, [{ terminal: 't1', text: 'check the build' }]);
  assert.deepEqual([result.state, result.rebound, result.terminal_id], ['sent', false, 't1']);
  assert.deepEqual(result.agent_session, { agent: 'claude', id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
});

test('a busy session is waited for and gets the prompt when it is idle', async () => {
  const sessions = fakeSessions({ t1: { state: 'busy', agent: 'claude' } });
  const { done, progress } = run(sessions);
  await sleep(60);
  assert.equal(sessions.state.sent.length, 0, 'not typed into a busy session');
  assert.ok(progress.length >= 1 && typeof progress[0].wait_until === 'string', 'the deadline is told');
  sessions.state.terminals.get('t1').state = 'idle';
  const result = await done;
  assert.equal(result.state, 'sent');
  assert.equal(sessions.state.sent.length, 1);
});

test('activity wakes the wait at once, without waiting for the next check', async () => {
  const sessions = fakeSessions({ t1: { state: 'busy', agent: 'claude' } });
  const { done } = run(sessions, {}, { pollMs: 60_000 });
  await sleep(30);
  sessions.state.terminals.get('t1').state = 'idle';
  for (const fn of sessions.state.activity) fn();
  const result = await Promise.race([done, sleep(2000).then(() => 'late')]);
  assert.equal(result.state, 'sent');
});

test('a session that stays busy past the limit fails with the minutes; a wait of 0 minutes does not wait', async () => {
  const sessions = fakeSessions({ t1: { state: 'busy', agent: 'claude' } });
  const clock = { now: 1_000_000 };
  const { done } = run(sessions, { busy_wait_min: 30 }, { clock });
  await sleep(40);
  clock.now += 31 * 60 * 1000;
  const result = await done;
  assert.deepEqual([result.state, result.reason, result.minutes], ['failed', 'busy_timeout', 30]);
  assert.equal(sessions.state.sent.length, 0);
  const none = await run(fakeSessions({ t1: { state: 'busy', agent: 'claude' } }), { busy_wait_min: 0 }).done;
  assert.deepEqual([none.state, none.reason], ['failed', 'busy']);
});

test('a deleted terminal: a new terminal of the task resumes the conversation, the prompt goes there, and the result says rebound', async () => {
  const sessions = fakeSessions();
  sessions.state.terminals.delete('t1');
  const { done, progress } = run(sessions);
  await sleep(30);
  assert.deepEqual(sessions.state.opened.map(entry => [entry.resumeId, entry.replaces, entry.title]), [[CONVERSATION.id, 't1', 'Nightly']], 'resumes the saved conversation');
  assert.equal(sessions.state.sent.length, 0, 'the new session is not ready yet');
  assert.ok(progress.some(entry => entry.terminal_id === 'new1' && entry.rebound_from === 't1' && entry.resumed === true), 'progress tells the new terminal');
  sessions.state.terminals.get('new1').state = 'idle';
  const result = await done;
  assert.deepEqual([result.state, result.rebound, result.rebound_from, result.resumed, result.terminal_id], ['sent', true, 't1', true, 'new1']);
  assert.deepEqual(sessions.state.sent, [{ terminal: 'new1', text: 'check the build' }]);
});

test('a conversation that is gone starts a new one and the prompt carries the note in front', async () => {
  const sessions = fakeSessions();
  sessions.state.terminals.delete('t1');
  sessions.state.conversation = false;
  const { done } = run(sessions);
  await sleep(30);
  sessions.state.terminals.get('new1').state = 'idle';
  const result = await done;
  assert.equal(sessions.state.opened[0].resumeId, null);
  assert.deepEqual([result.rebound, result.resumed], [true, false]);
  assert.equal(sessions.state.sent[0].text, `${NOT_RESUMED}check the build`);
  assert.ok(NOT_RESUMED.startsWith('(The earlier conversation could not be resumed; this is a new conversation.)'));
});

test('a deleted terminal without a saved conversation, or of a plain shell, fails as not found', async () => {
  const sessions = fakeSessions();
  sessions.state.terminals.delete('t1');
  const result = await run(sessions, { agent_session: null }).done;
  assert.deepEqual([result.state, result.reason], ['failed', 'not_found']);
  assert.equal(sessions.state.opened.length, 0);
});

test('a stopped agent terminal is started again (same id); a stopped shell is not running', async () => {
  const sessions = fakeSessions({ t1: { state: 'stopped', agent: 'claude' } });
  const { done } = run(sessions);
  await sleep(30);
  assert.deepEqual(sessions.state.started, ['t1']);
  sessions.state.terminals.get('t1').state = 'idle';
  const result = await done;
  assert.deepEqual([result.state, result.rebound, result.terminal_id], ['sent', false, 't1']);
  const shell = fakeSessions({ t1: { state: 'stopped', agent: null } });
  const failed = await run(shell, { agent_session: null }).done;
  assert.deepEqual([failed.state, failed.reason], ['failed', 'not_running']);
});

test('a fresh session gets at least three minutes even when the wait is shorter', async () => {
  const sessions = fakeSessions({ t1: { state: 'stopped', agent: 'claude' } });
  const clock = { now: 1_000_000 };
  const { done } = run(sessions, { busy_wait_min: 1 }, { clock });
  await sleep(40);
  clock.now += 2 * 60 * 1000; // past the one minute, inside the three
  await sleep(40);
  assert.equal(sessions.state.sent.length, 0);
  sessions.state.terminals.get('t1').state = 'idle';
  const result = await done;
  assert.equal(result.state, 'sent', 'still waiting after two minutes: the three-minute floor applied');
});

test('a task that is gone or archived fails; one that goes while waiting fails too', async () => {
  const gone = fakeSessions();
  gone.state.task = 'gone';
  assert.equal((await run(gone).done).reason, 'task_gone');
  const archived = fakeSessions();
  archived.state.task = 'archived';
  assert.equal((await run(archived).done).reason, 'task_archived');
  const waiting = fakeSessions({ t1: { state: 'busy', agent: 'claude' } });
  const { done } = run(waiting);
  await sleep(40);
  waiting.state.task = 'archived';
  assert.equal((await done).reason, 'task_archived');
});

test('a session that disappears while waiting is replaced by a new one (once more)', async () => {
  const sessions = fakeSessions({ t1: { state: 'busy', agent: 'claude' } });
  const { done } = run(sessions);
  await sleep(40);
  sessions.state.terminals.delete('t1');
  await sleep(60);
  assert.equal(sessions.state.opened.length, 1);
  sessions.state.terminals.get('new1').state = 'idle';
  const result = await done;
  assert.deepEqual([result.state, result.rebound, result.terminal_id], ['sent', true, 'new1']);
});

test('cancel ends the wait with the state cancelled and sends nothing', async () => {
  const sessions = fakeSessions({ t1: { state: 'busy', agent: 'claude' } });
  const { done, handle } = run(sessions);
  await sleep(30);
  handle.cancel();
  const result = await done;
  assert.deepEqual([result.state, result.reason], ['cancelled', 'cancelled']);
  assert.equal(sessions.state.sent.length, 0);
});

test('after a restart the wait goes on to the same deadline and into the terminal that was made before', async () => {
  const sessions = fakeSessions({ new1: { state: 'busy', agent: 'claude' } });
  sessions.state.terminals.delete('t1');
  const clock = { now: 5_000_000 };
  const { done } = run(sessions, { terminal_id: 'new1', wait_until_ms: 5_000_000 + 60_000, rebound: { from: 't1', resumed: true } }, { clock });
  await sleep(30);
  assert.equal(sessions.state.opened.length, 0, 'no second terminal');
  sessions.state.terminals.get('new1').state = 'idle';
  const result = await done;
  assert.deepEqual([result.state, result.rebound, result.rebound_from, result.resumed, result.terminal_id], ['sent', true, 't1', true, 'new1']);
  assert.equal(result.wait_until, new Date(5_060_000).toISOString());
});

// `tcli session send` ("tcli session" in docs/design/tcli.md): `started` tells a stopped terminal that was started again, and `open: false` (--no-open) opens nothing.
test('a started terminal is told in the result; with open: false a stopped or deleted terminal is not opened and the delivery ends as not_open', async () => {
  const sessions = fakeSessions({ t1: { state: 'stopped', agent: 'claude' } });
  const { done } = run(sessions);
  await sleep(30);
  sessions.state.terminals.get('t1').state = 'idle';
  const result = await done;
  assert.deepEqual([result.state, result.started], ['sent', true]);
  assert.equal((await run(fakeSessions()).done).started, false, 'an idle session was not started');

  const stopped = fakeSessions({ t1: { state: 'stopped', agent: 'claude' } });
  const refused = await run(stopped, { open: false }).done;
  assert.deepEqual([refused.state, refused.reason, stopped.state.started, stopped.state.sent], ['failed', 'not_open', [], []]);
  const gone = fakeSessions({ t1: undefined });
  gone.state.terminals.delete('t1');
  const notOpened = await run(gone, { open: false }).done;
  assert.deepEqual([notOpened.reason, gone.state.opened], ['not_open', []]);
  // A session that stops while the message waits is not started again either.
  const busy = fakeSessions({ t1: { state: 'busy', agent: 'claude' } });
  const waiting = run(busy, { open: false });
  await sleep(30);
  busy.state.terminals.get('t1').state = 'stopped';
  const ended = await waiting.done;
  assert.deepEqual([ended.reason, busy.state.started], ['not_open', []]);
});

test('a Claude that is not at its input box is waited for; past the limit, or without a wait, the reason is not_ready', async t => {
  const slow = [];
  const debug = console.debug;
  console.debug = text => slow.push(text);
  t.after(() => { console.debug = debug; });
  const held = () => fakeSessions({ t1: { state: 'busy', agent: 'claude', notReady: 'trust' } });
  const sessions = held();
  const waited = run(sessions, {}, { pollMs: 60_000 }); // no activity report comes when the box shows: it is looked for every second
  await sleep(30);
  assert.equal(sessions.state.sent.length, 0);
  waited.clock.now += 25_000;
  sessions.state.terminals.set('t1', { state: 'idle', agent: 'claude' });
  assert.equal((await waited.done).state, 'sent');
  assert.deepEqual(slow, ["[terminal] 7:t1 waited 25 s for Claude's input box (last: trust; sent)"]);
  assert.equal((await run(held(), { busy_wait_min: 0 }).done).reason, 'not_ready');
  const late = run(held(), { busy_wait_min: 5 });
  await sleep(30);
  late.clock.now += 6 * 60_000;
  const result = await late.done;
  assert.deepEqual([result.state, result.reason, result.minutes], ['failed', 'not_ready', 5]);
});
