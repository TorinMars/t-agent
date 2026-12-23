// Prompt schedules in the service (services/attention.js): the busy wait, the rebind, the failures, Stop waiting, the wait across a restart, the frequency
// warning and its acknowledgement, pause and resume, and the schedules bound to a session ("Delivering a prompt", "The frequency warning", "Pause" and "Deleting a
// session" in docs/design/attention-prompt-schedules.md). A real schema on a temporary database, a clock the test moves, and fake terminals behind the real delivery.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-prompt-schedules-'));
process.env.T_AGENT_DATA_DIR = dataDir;

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createAttentionService, AttentionError } = require('../services/attention');
const { createPromptDelivery } = require('../services/prompt-delivery');
const scheduling = require('../services/attention-schedule');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const T0 = Date.parse('2026-11-20T00:30:00.000Z'); // Friday 08:30 in Taipei
const CONVERSATION = { agent: 'claude', id: '11111111-2222-3333-4444-555555555555' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The terminals of one fake machine; the delivery over them is the real one. `check` is promptState, `send` types, `deliver` is the delivery of services/prompt-delivery.js.
function fakeMachine(clock) {
  const state = {
    task: 'ok', terminals: new Map([['t1', { state: 'idle', agent: 'claude', title: 'Claude 1' }]]), sent: [], opened: [], started: [], conversation: true, seq: 0, ids: { t1: CONVERSATION.id }, tasks: new Map([[1, 'ok'], [2, 'archived']]),
  };
  const terminals = {
    taskState: () => state.task,
    inspect: (task, terminal) => state.terminals.get(terminal) || { state: 'gone', agent: null },
    conversationExists: () => state.conversation,
    openSession: (task, options) => {
      const id = `new${++state.seq}`;
      state.opened.push({ ...options, id });
      state.terminals.set(id, { state: 'idle', agent: 'claude', title: options.title || 'Claude 2' });
      return { terminal_id: id, title: options.title, resumed: Boolean(options.resumeId) };
    },
    startTerminal: (task, terminal) => { state.started.push(terminal); state.terminals.get(terminal).state = 'idle'; return true; },
    send: (task, terminal, text) => { state.sent.push({ terminal, text }); return true; },
    agentSession: (task, terminal) => (state.terminals.has(terminal) ? { agent: 'claude', id: state.ids[terminal] || CONVERSATION.id } : null),
  };
  const delivery = createPromptDelivery({ sessions: terminals, now: () => clock.now, pollMs: 10 });
  return {
    state,
    sessions: {
      check: (task, terminal) => (state.terminals.get(terminal) || { state: 'gone' }).state,
      send: terminals.send,
      scriptTask: taskId => state.tasks.get(taskId) || 'gone',
      names: (task, terminal) => ({ task: 'Build', terminal: (state.terminals.get(terminal) || {}).title || null }),
      agentSession: terminals.agentSession,
      deliver: (order, hooks) => delivery.start(order, hooks),
    },
  };
}
function setup({ file = null, clock = { now: T0 }, machine = null } = {}) {
  const db = new Database(file || ':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  const fake = machine || fakeMachine(clock);
  const service = createAttentionService({ db, now: () => new Date(clock.now), timeZone: () => 'Asia/Taipei', sessions: fake.sessions });
  const seen = [];
  service.onChange(change => seen.push(change));
  return { db, service, machine: fake, seen, clock, at: text => { clock.now = Date.parse(text); } };
}
const daily = (time = '09:00') => ({ kind: 'repeat', rule: { freq: 'daily', time } });
const every = (freq, interval) => ({ kind: 'repeat', rule: { freq, interval } });
const prompt = (extra = {}) => ({ kind: 'prompt', task_id: 1, terminal_id: 't1', text: 'check the build', ...extra });
const fails = (fn, code, status) => assert.throws(fn, error => error instanceof AttentionError && error.code === code && (status === undefined || error.statusCode === status));
const waitFor = async (check, label) => { for (let i = 0; i < 200; i += 1) { if (check()) return; await sleep(10); } assert.fail(`timed out: ${label}`); };

test('the saved prompt names its conversation; busy_wait_min is checked and an edit that leaves it out keeps the saved values', () => {
  const { service, machine } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt({ busy_wait_min: 10 }) });
  assert.deepEqual(item.then_action.agent_session, CONVERSATION, 'recorded on the engine of the session');
  assert.equal(item.then_action.busy_wait_min, 10);
  const edited = service.update(item.id, { then_action: prompt({ text: 'new text' }) });
  assert.deepEqual([edited.then_action.text, edited.then_action.busy_wait_min, edited.then_action.agent_session], ['new text', 10, CONVERSATION], 'kept');
  for (const bad of [-1, 241, 1.5, '5']) fails(() => service.update(item.id, { then_action: prompt({ busy_wait_min: bad }) }), 'VALIDATION_FAILED', 400);
  fails(() => service.update(item.id, { then_action: prompt({ agent_session: { agent: 'claude', id: 'x' } }) }), 'VALIDATION_FAILED', 400);
  machine.state.ids.t2 = 'ffffffff-0000-1111-2222-333333333333';
  machine.state.terminals.set('t2', { state: 'idle', agent: 'claude' });
  const moved = service.update(item.id, { then_action: prompt({ terminal_id: 't2' }) });
  assert.equal(moved.then_action.agent_session.id, 'ffffffff-0000-1111-2222-333333333333', 'another session: its own conversation');
});

test('an idle session gets the prompt at once and the saved conversation id follows a /clear', () => {
  const { service, machine, at } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  machine.state.ids.t1 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  assert.deepEqual(machine.state.sent, [{ terminal: 't1', text: 'check the build' }]);
  const after = service.get(item.id);
  assert.deepEqual([after.status, after.schedule_state, after.then_action.agent_session.id], ['todo', 'waiting', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee']);
});

test('a busy session: Working, "Waiting for the session to be idle (up to 09:30)", a new firing is skipped, Run now is 409, then it is sent', async () => {
  const { service, machine, at, db } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  machine.state.terminals.get('t1').state = 'busy';
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  let row = service.get(item.id);
  assert.deepEqual([row.status, row.schedule_state, row.wait_until], ['working', 'due', '2026-11-20T01:30:00.000Z']);
  const [record] = service.runs(item.id).runs;
  assert.deepEqual([record.outcome, record.summary, record.finished_at], ['waiting', 'Waiting for the session to be idle (up to 09:30)', null]);
  fails(() => service.runNow(item.id, { actor: 'user' }), 'PROMPT_WAITING', 409);
  // The next day's time comes while it still waits: skipped.
  at('2026-11-21T01:00:00.000Z');
  service.fireDue();
  assert.equal(service.runs(item.id).runs[0].outcome, 'skipped');
  assert.equal(service.runs(item.id).runs[0].summary, 'Skipped: the last prompt is still waiting for its session');
  assert.equal(machine.state.sent.length, 0);
  machine.state.terminals.get('t1').state = 'idle';
  await waitFor(() => machine.state.sent.length === 1, 'sent');
  await waitFor(() => service.get(item.id).status === 'todo', 'done');
  row = service.get(item.id);
  assert.deepEqual([row.status, row.schedule_state, row.wait_until], ['todo', 'waiting', null]);
  const sent = service.runs(item.id).runs.find(entry => entry.kind === 'prompt' && entry.outcome === 'ok');
  assert.equal(sent.summary, 'Prompt sent to Build \u00b7 Claude 1');
  assert.ok(service.events(item.id).some(event => event.type === 'prompt_sent'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attention_runs WHERE outcome = 'waiting'").get().n, 0);
});

test('busy past the limit: failed, Needs you, with the minutes and the time; the record is failed', async () => {
  const clock = { now: T0 };
  const { service, machine, at } = setup({ clock });
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt({ busy_wait_min: 30 }) });
  machine.state.terminals.get('t1').state = 'busy';
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  await sleep(40);
  at('2026-11-20T01:31:00.000Z');
  await waitFor(() => service.get(item.id).status === 'waiting_user', 'timed out');
  const row = service.get(item.id);
  assert.equal(row.attention_reason, 'The session stayed busy for 30 min; the prompt was not sent at 09:31');
  assert.deepEqual([row.schedule_state, row.wait_until], ['due', null]);
  const [record] = service.runs(item.id).runs;
  assert.deepEqual([record.outcome, record.summary], ['failed', 'Prompt not sent: the session stayed busy for 30 min']);
});

test('busy_wait_min 0 does not wait: busy, Needs you, as before', () => {
  const { service, machine, at } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt({ busy_wait_min: 0 }) });
  machine.state.terminals.get('t1').state = 'busy';
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  const row = service.get(item.id);
  assert.deepEqual([row.status, row.attention_reason], ['waiting_user', 'The session was busy at 09:00; the prompt was not sent']);
  assert.equal(service.runs(item.id).runs[0].outcome, 'busy');
});

test('a Claude that is not at its input box: not sent, recorded as not ready for input, with and without a wait', async () => {
  const clock = { now: T0 };
  const { service, machine, at } = setup({ clock });
  machine.state.terminals.set('t1', { state: 'busy', agent: 'claude', notReady: 'trust' });
  machine.sessions.notReady = (task, terminal) => machine.state.terminals.get(terminal).notReady;
  const now = service.create({ title: 'Now', schedule: daily(), then_action: prompt({ busy_wait_min: 0 }) });
  const later = service.create({ title: 'Later', schedule: daily(), then_action: prompt({ busy_wait_min: 30 }) });
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  assert.equal(service.get(now.id).attention_reason, 'The session was not ready for input at 09:00; the prompt was not sent');
  assert.deepEqual([service.runs(now.id).runs[0].outcome, service.runs(now.id).runs[0].summary], ['busy', 'Prompt not sent: the session was not ready for input']);
  await sleep(40);
  at('2026-11-20T01:31:00.000Z');
  await waitFor(() => service.get(later.id).status === 'waiting_user', 'timed out');
  assert.equal(service.get(later.id).attention_reason, 'The session was not ready for input at 09:31; the prompt was not sent');
  assert.equal(machine.state.sent.length, 0);
});

test('a deleted session: a new terminal continues the conversation, the schedule is rebound, and the run says so', async () => {
  const { service, machine, at } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  machine.state.terminals.delete('t1');
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  await waitFor(() => machine.state.sent.length === 1, 'sent');
  await waitFor(() => service.get(item.id).status === 'todo', 'finished');
  assert.deepEqual(machine.state.opened.map(entry => [entry.resumeId, entry.replaces]), [[CONVERSATION.id, 't1']]);
  const row = service.get(item.id);
  assert.equal(row.then_action.terminal_id, 'new1', 'rebound');
  assert.deepEqual(machine.state.sent, [{ terminal: 'new1', text: 'check the build' }]);
  const event = service.events(item.id).find(entry => entry.type === 'prompt_rebound');
  assert.deepEqual(event.data, { from_terminal: 't1', to_terminal: 'new1', resumed: true });
  assert.equal(service.runs(item.id).runs.find(entry => entry.outcome === 'ok').summary, 'Prompt sent to Build \u00b7 Nightly \u00b7 rebound from a deleted session');
});

test('a conversation that cannot be resumed: a new conversation with the note, and the record says it', async () => {
  const { service, machine, at } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  machine.state.terminals.delete('t1');
  machine.state.conversation = false;
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  await waitFor(() => machine.state.sent.length === 1, 'sent');
  await waitFor(() => service.get(item.id).status === 'todo', 'finished');
  assert.match(machine.state.sent[0].text, /^\(The earlier conversation could not be resumed; this is a new conversation\.\)\n\ncheck the build$/);
  assert.match(service.runs(item.id).runs.find(entry => entry.outcome === 'ok').summary, / · rebound from a deleted session · the earlier conversation could not be resumed$/);
});

test('a stopped terminal is started again and keeps its id (no rebind)', async () => {
  const { service, machine, at } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  machine.state.terminals.get('t1').state = 'stopped';
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  await waitFor(() => machine.state.sent.length === 1, 'sent');
  await waitFor(() => service.get(item.id).status === 'todo', 'finished');
  assert.deepEqual([machine.state.started, service.get(item.id).then_action.terminal_id], [['t1'], 't1']);
  assert.ok(!service.events(item.id).some(event => event.type === 'prompt_rebound'));
});

test('a task that was deleted or archived fails the run and needs the person; nothing is rebound', async () => {
  for (const [state, note, summary] of [['gone', 'The task of this prompt was deleted; the prompt was not sent at 09:00', 'Prompt not sent: the task was deleted'], ['archived', 'The task of this prompt was archived; the prompt was not sent at 09:00', 'Prompt not sent: the task was archived']]) {
    const { service, machine, at } = setup();
    const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
    machine.state.terminals.delete('t1');
    machine.state.task = state;
    at('2026-11-20T01:00:00.000Z');
    service.fireDue();
    await waitFor(() => service.get(item.id).status === 'waiting_user', state);
    const row = service.get(item.id);
    assert.deepEqual([row.attention_reason, row.then_action.terminal_id, machine.state.opened.length], [note, 't1', 0]);
    assert.equal(service.runs(item.id).runs[0].summary, summary);
  }
});

test('Stop waiting ends the wait: Needs you, the record stopped, and nothing is sent', async () => {
  const { service, machine, at } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  machine.state.terminals.get('t1').state = 'busy';
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  await assert.rejects(() => service.stopWaiting(item.id + 99), error => error.code === 'NOT_WAITING' || error.code === 'NOT_FOUND' || error.statusCode === 409);
  const row = await service.stopWaiting(item.id);
  assert.deepEqual([row.status, row.attention_reason, row.wait_until], ['waiting_user', 'Waiting was stopped at 09:00; the prompt was not sent', null]);
  const [record] = service.runs(item.id).runs;
  assert.deepEqual([record.outcome, record.summary], ['stopped', 'Prompt not sent: you stopped waiting']);
  await sleep(40);
  machine.state.terminals.get('t1').state = 'idle';
  await sleep(40);
  assert.equal(machine.state.sent.length, 0);
  await assert.rejects(() => service.stopWaiting(item.id), error => error.code === 'NOT_WAITING');
});

test('editing the prompt or finishing the item while it waits ends the wait quietly', async () => {
  const { service, machine, at } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  machine.state.terminals.get('t1').state = 'busy';
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  service.update(item.id, { then_action: prompt({ text: 'something else' }) });
  assert.equal(service.runs(item.id).runs[0].summary, 'Prompt not sent: the schedule was changed while it waited');
  machine.state.terminals.get('t1').state = 'idle';
  await sleep(50);
  assert.equal(machine.state.sent.length, 0);
  assert.equal(service.get(item.id).wait_until, null);
});

test('a wait goes on after a restart: the record stays open, and the new service sends when the session is idle', async () => {
  const file = path.join(dataDir, 'restart.db');
  const clock = { now: T0 };
  const first = setup({ file, clock });
  const item = first.service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  first.machine.state.terminals.get('t1').state = 'busy';
  first.at('2026-11-20T01:00:00.000Z');
  first.service.fireDue();
  first.db.close(); // the server stops (the open delivery of the old service has nothing to write into any more)
  const second = setup({ file, clock, machine: null });
  second.machine.state.terminals.get('t1').state = 'busy';
  assert.equal(second.service.get(item.id).wait_until, '2026-11-20T01:30:00.000Z');
  assert.equal(second.service.runs(item.id).runs[0].outcome, 'waiting');
  second.service.recoverPrompts();
  await sleep(40);
  fails(() => second.service.runNow(item.id, { actor: 'user' }), 'PROMPT_WAITING', 409);
  second.machine.state.terminals.get('t1').state = 'idle';
  await waitFor(() => second.machine.state.sent.length === 1, 'sent after the restart');
  await waitFor(() => second.service.get(item.id).status === 'todo', 'finished');
  assert.equal(second.service.runs(item.id).runs.find(entry => entry.kind === 'prompt').outcome, 'ok');
});

test('a wait record without its item or action ends as stopped at start', () => {
  const { service, db } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  db.prepare("INSERT INTO attention_runs (item_id, kind, trigger, started_at, outcome, summary, delivery) VALUES (?, 'prompt', 'schedule', '2026-11-20T01:00:00.000Z', 'waiting', 'Waiting', NULL)").run(item.id);
  service.recoverPrompts();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attention_runs WHERE outcome = 'waiting'").get().n, 0);
  assert.equal(db.prepare("SELECT summary FROM attention_runs WHERE outcome = 'stopped'").get().summary, 'Script stopped: the server stopped');
});

// ---- The frequency warning ----
test('runsPerDay of every rule kind; more than 24 a day is frequent, every 60 minutes or every hour is not', () => {
  const rule = rule => ({ kind: 'repeat', rule });
  const cases = [
    [{ freq: 'minutes', interval: 5 }, 288], [{ freq: 'minutes', interval: 10 }, 144], [{ freq: 'minutes', interval: 30 }, 48], [{ freq: 'minutes', interval: 59 }, 25], [{ freq: 'minutes', interval: 60 }, 24],
    [{ freq: 'minutes', interval: 61 }, 24], [{ freq: 'minutes', interval: 1440 }, 1], [{ freq: 'hours', interval: 1 }, 24], [{ freq: 'hours', interval: 2 }, 12], [{ freq: 'hours', interval: 168 }, 1],
    [{ freq: 'daily', time: '09:00' }, 1], [{ freq: 'weekdays', time: '09:00' }, 1], [{ freq: 'weekly', days: [1, 3], time: '09:00' }, 1], [{ freq: 'monthly', day: 1, time: '09:00' }, 1],
    [{ freq: 'every', interval: 3, time: '09:00' }, 1], [{ freq: 'yearly', month: 1, day: 1, time: '09:00' }, 1],
  ];
  for (const [value, expected] of cases) assert.equal(scheduling.runsPerDay(rule(value)), expected, JSON.stringify(value));
  assert.equal(scheduling.runsPerDay({ kind: 'once', at: '2026-12-01T10:00', tz: 'UTC' }), 1);
  assert.equal(scheduling.runsPerDay(null), 0);
  assert.equal(scheduling.frequencyWarning({ kind: 'prompt' }, rule({ freq: 'minutes', interval: 10 })).runs_per_day, 144);
  assert.equal(scheduling.frequencyWarning({ kind: 'prompt' }, rule({ freq: 'hours', interval: 1 })), null);
  assert.equal(scheduling.frequencyWarning({ kind: 'script' }, rule({ freq: 'minutes', interval: 5 })), null, 'a script has no warning');
});

test('save answers carry the warning for a frequent prompt (create and update); not for an hourly one or a script', () => {
  const { service } = setup();
  const item = service.create({ title: 'Often', schedule: every('minutes', 10), then_action: prompt() });
  assert.deepEqual(item.warnings, [{ code: 'PROMPT_FREQUENT', runs_per_day: 144, message: 'This prompt runs 144 times a day. Each run is a model turn that uses tokens, and frequent runs make the conversation compact its context again and again. A script schedule may suit better.' }]);
  assert.equal(service.get(item.id).warnings, undefined, 'never stored');
  assert.equal(service.update(item.id, { schedule: every('hours', 1) }).warnings, undefined);
  assert.equal(service.update(item.id, { schedule: every('minutes', 15) }).warnings[0].runs_per_day, 96);
  assert.equal(service.update(item.id, { title: 'Often 2' }).warnings, undefined, 'only a save of the rule or the action says it');
  assert.equal(service.create({ title: 'Script', schedule: every('minutes', 5), then_action: { kind: 'script', task_id: 1, script: 'true' } }).warnings, undefined);
  assert.equal(service.create({ title: 'Hourly', schedule: every('minutes', 60), then_action: prompt() }).warnings, undefined);
});

test('the acknowledgement: the person sets it (the server time), an agent\'s terminal token cannot, it stays on a text edit and goes when the frequency changes', () => {
  const { service } = setup();
  const item = service.create({ title: 'Often', schedule: every('minutes', 10), then_action: prompt() });
  assert.equal(item.then_action.frequency_ack_at, undefined);
  const agent = { tagent: { task_id: '1', terminal_id: 't1' } };
  fails(() => service.update(item.id, { then_action: prompt({ frequency_ack_at: '2026-11-20T00:31:00.000Z' }) }, agent), 'FREQUENCY_ACK_NEEDS_PERSON', 403);
  fails(() => service.create({ title: 'x', schedule: every('minutes', 10), then_action: prompt({ frequency_ack_at: '2026-11-20T00:31:00.000Z' }) }, agent), 'FREQUENCY_ACK_NEEDS_PERSON', 403);
  const acknowledged = service.update(item.id, { then_action: prompt({ frequency_ack_at: '1999-01-01T00:00:00.000Z' }) });
  assert.equal(acknowledged.then_action.frequency_ack_at, new Date(T0).toISOString(), 'the server\'s time, not the client\'s');
  const edited = service.update(item.id, { then_action: prompt({ text: 'again' }) }, agent);
  assert.equal(edited.then_action.frequency_ack_at, new Date(T0).toISOString(), 'an agent editing the text keeps it');
  const sameFrequency = service.update(item.id, { schedule: every('minutes', 10) });
  assert.ok(sameFrequency.then_action.frequency_ack_at);
  const changed = service.update(item.id, { schedule: every('minutes', 15) });
  assert.equal(changed.then_action.frequency_ack_at, undefined, 'another frequency clears it');
  assert.equal(changed.warnings[0].runs_per_day, 96);
  const again = service.update(item.id, { then_action: { ...changed.then_action, frequency_ack_at: '2026-11-20T00:35:00.000Z' }, schedule: every('minutes', 20) });
  assert.ok(again.then_action.frequency_ack_at, 'a new acknowledgement in the same save as the new rule stays');
});

// ---- Pause ----
test('pause: no next time, state paused, nothing fires; resume works out the next time from now and does not fire the missed ones', () => {
  const { service, machine, at, seen } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  const paused = service.pause(item.id, { actor: 'user', reason: 'Its session was deleted' });
  assert.deepEqual([paused.next_at, paused.schedule_state, Boolean(paused.paused_at)], [null, 'paused', true]);
  const event = service.events(item.id).find(entry => entry.type === 'schedule_paused');
  assert.deepEqual(event.data.reason, 'Its session was deleted');
  assert.deepEqual(service.pause(item.id, {}).paused_at, paused.paused_at, 'pausing again changes nothing');
  at('2026-11-22T01:00:00.000Z');
  assert.deepEqual(service.fireDue(), []);
  assert.equal(machine.state.sent.length, 0);
  assert.equal(service.nextDueAt(), null);
  const resumed = service.resume(item.id, { actor: 'user' });
  assert.deepEqual([resumed.paused_at, resumed.schedule_state, resumed.next_at, resumed.runs], [null, 'waiting', '2026-11-23T01:00:00.000Z', 0], 'the missed times are not fired');
  assert.ok(service.events(item.id).some(entry => entry.type === 'schedule_resumed'));
  assert.ok(seen.length > 0);
});

test('pause: done of a paused recurring item stays paused; a new rule keeps the pause; no schedule ends it; run now works but does not move the time', () => {
  const { service, machine } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt() });
  service.pause(item.id, {});
  const ran = service.runNow(item.id, { actor: 'user' });
  assert.equal(machine.state.sent.length, 1);
  assert.deepEqual([ran.next_at, ran.schedule_state, ran.status], [null, 'paused', 'todo'], 'a recurring item stays; no time comes back');
  const done = service.update(item.id, { status: 'done' });
  assert.deepEqual([done.status, done.schedule_state, done.next_at, Boolean(done.paused_at)], ['todo', 'paused', null, true]);
  const changed = service.update(item.id, { schedule: daily('10:00') });
  assert.deepEqual([changed.schedule_state, changed.next_at, Boolean(changed.paused_at)], ['paused', null, true]);
  const cleared = service.update(item.id, { schedule: null });
  assert.deepEqual([cleared.paused_at, cleared.schedule_state], [null, null]);
  const plain = service.create({ title: 'No schedule' });
  fails(() => service.pause(plain.id, {}), 'VALIDATION_FAILED', 400);
  fails(() => service.pause(9999, {}), 'NOT_FOUND', 404);
});

test('pause and resume of a script: any token may pause, only the person resumes', () => {
  const { service } = setup();
  const item = service.create({ title: 'Script', schedule: daily(), then_action: { kind: 'script', task_id: 1, script: 'true' } });
  service.pause(item.id, { actor: 'agent' });
  fails(() => service.resume(item.id, { actor: 'agent', tagent: { task_id: '1', terminal_id: 't1' } }), 'SCRIPT_NEEDS_PERSON', 403);
  assert.equal(service.resume(item.id, { actor: 'user' }).schedule_state, 'waiting');
  const reminder = service.create({ title: 'Remind', schedule: daily() });
  service.pause(reminder.id, {});
  assert.equal(service.resume(reminder.id, { actor: 'agent', tagent: { task_id: '1', terminal_id: 't1' } }).paused_at, null, 'a prompt or a reminder may be resumed by an agent');
});

// ---- Deleting a session ----
test('bound: the prompt schedules of a session or a task, not the done or cancelled ones, scripts or reminders; paused ones say so', () => {
  const { service, machine } = setup();
  machine.state.terminals.set('t2', { state: 'idle', agent: 'claude' });
  const a = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt({ instance: 'eng-1' }) });
  const b = service.create({ title: 'Other session', schedule: daily(), then_action: prompt({ instance: 'eng-1', terminal_id: 't2' }) });
  service.create({ title: 'Other engine', schedule: daily(), then_action: prompt({ instance: 'eng-2' }) });
  service.create({ title: 'Script', schedule: daily(), then_action: { kind: 'script', task_id: 1, script: 'true', instance: 'eng-1' } });
  const doneOne = service.create({ title: 'Finished', schedule: { kind: 'once', at: '2026-12-01T10:00' }, then_action: prompt({ instance: 'eng-1' }) });
  service.update(doneOne.id, { status: 'done' });
  service.pause(b.id, {});
  const forSession = service.bound({ sessions: 'eng-1|1|t1' });
  assert.deepEqual(forSession.items.map(entry => [entry.id, entry.title, entry.paused]), [[a.id, 'Nightly', false]]);
  assert.deepEqual(Object.keys(forSession.items[0]).sort(), ['id', 'next_at', 'paused', 'schedule_text', 'title']);
  assert.equal(forSession.items[0].schedule_text, 'Every day at 09:00');
  assert.deepEqual(service.bound({ tasks: 'eng-1|1' }).items.map(entry => entry.title).sort(), ['Nightly', 'Other session']);
  assert.deepEqual(service.bound({ sessions: 'eng-1|1|t1,eng-1|1|t2' }).items.map(entry => entry.paused), [false, true]);
  assert.deepEqual(service.bound({ sessions: 'eng-9|1|t1' }).items, []);
  assert.deepEqual(service.bound({}).items, []);
});

test('a session deleted outside the page: the bound prompt schedules get the event; nothing is rebound or paused', () => {
  const { service, seen, machine } = setup();
  machine.state.terminals.set('t2', { state: 'idle', agent: 'claude' });
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: prompt({ instance: 'eng-1' }) });
  const other = service.create({ title: 'Other', schedule: daily(), then_action: prompt({ instance: 'eng-1', terminal_id: 't2' }) });
  const before = seen.length;
  assert.deepEqual(service.sessionDeleted({ instance: 'eng-1', task_id: 1, terminal_id: 't1' }), { count: 1 });
  const event = service.events(item.id).find(entry => entry.type === 'bound_session_deleted');
  assert.deepEqual(event.data, { terminal: 't1' });
  assert.equal(service.events(other.id).some(entry => entry.type === 'bound_session_deleted'), false);
  assert.equal(service.get(item.id).then_action.terminal_id, 't1', 'the next firing rebinds, not now');
  assert.equal(seen.length, before + 1);
  assert.equal(service.get(item.id).paused_at, null);
});
