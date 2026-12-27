// The rules of the steward on the page (scripts/h5-shell/attention-steward-model.mjs and the steward's parts of attention-desk-model.mjs,
// docs/design/attention-steward.md).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/attention-steward-model.mjs');
const desk = () => import('../scripts/h5-shell/attention-desk-model.mjs');
const NOW = new Date(2026, 11, 28, 12, 0, 0);
const ago = minutes => new Date(NOW.getTime() - minutes * 60000).toISOString();
let ids = 0;
const item = (title, status, extra = {}) => {
  ids += 1;
  return { id: ids, key: `local:${ids}`, engine: 'local', title, status, priority: 'none', parent_id: null, updated_at: ago(5), ...extra };
};
const titles = rows => rows.map(row => row.item.title);
const agent = { tagent: { task_id: '1', terminal_id: 't1' } };

test('the steward\'s own listener task is not on the desk; what it added for the person is', async () => {
  const { deskSections } = await desk();
  const own = { context: { ...agent, steward: true } };
  const rows = [
    item('steward waits', 'waiting_user', own), item('steward reports', 'review', own), item('steward runs', 'working', own), item('steward done', 'done', own),
    item('added for the person', 'todo', { context: { steward_made: true } }),
    item('Daily brief', 'todo', { external_ref: 'steward:brief', schedule: { kind: 'repeat' }, schedule_state: 'waiting', next_at: ago(-60) }),
    item('theirs', 'working', { context: agent }),
  ];
  const sections = deskSections(rows, { now: NOW });
  assert.deepEqual(titles(sections.turn), []);
  assert.deepEqual(titles(sections.progress), ['theirs']);
  assert.deepEqual(titles(sections.mine), ['added for the person']);
  assert.deepEqual(titles(sections.scheduled), ['Daily brief']);
  assert.equal(sections.done.length + sections.earlier.length, 0);
});

test('the steward\'s own task counts for no assignee', async () => {
  const { tasksOf } = await import('../scripts/h5-shell/attention-assignees-model.mjs');
  const assignee = { id: 'as_1', session: { instance: 'i1', task: 1, terminal: 't1' } };
  const rows = [item('mine', 'working', { context: { assignee: 'as_1' } }), item('own', 'waiting_user', { context: { assignee: 'as_1', steward: true } })];
  assert.deepEqual(tasksOf(assignee, rows, () => 'i1').map(entry => entry.title), ['mine']);
});

test('the thread: the steward\'s notes and the person\'s questions to it', async () => {
  const { deskThread } = await desk();
  const task = item('t', 'working', { context: { ...agent, last_reply: 'the reply' }, updated_at: ago(30) });
  const event = (id, minutes, data) => ({ id, type: 'activity', at: ago(minutes), data });
  const events = [event(1, 40, { kind: 'turn_end' }), event(3, 5, { kind: 'note', by: 'steward', text: 'It is half done.' }), event(4, 4, { kind: 'note', text: 'another session\'s note' })];
  const asked = [{ id: 'q1', at: ago(10), text: 'How far is it?', via: 'text' }];
  const lines = deskThread(task, events, asked);
  assert.deepEqual(lines.map(line => line.type), ['turns', 'me', 'steward', 'latest']);
  assert.equal(lines[1].toSteward, true);
  assert.equal(lines[2].text, 'It is half done.');
  const question = event(2, 10, { kind: 'note', to: 'steward', text: 'How far is it?', via: 'text' });
  const stored = deskThread(task, [question], asked).filter(line => line.type === 'me');
  assert.equal(stored.length, 1, 'a line the history holds is not drawn twice');
  assert.equal(stored[0].toSteward, true);
  const again = deskThread(task, [question], [...asked, { id: 'q2', at: ago(9), text: 'How far is it?', via: 'text' }]).filter(line => line.type === 'me');
  assert.equal(again.length, 2, 'asked twice, stored once');
  const older = deskThread(task, [event(5, 90, { kind: 'note', to: 'steward', text: 'How far is it?' })], asked).filter(line => line.type === 'me');
  assert.equal(older.length, 2, 'an old question with the same words is not this one');
});

test('the capture choices with and without a steward', async () => {
  const { captureTargets, pickedTarget } = await desk();
  const people = [{ id: 'as_1', name: 'WEB' }];
  assert.deepEqual(captureTargets(people).map(entry => entry.value), ['mine', 'as_1']);
  assert.deepEqual(captureTargets(people, { auto: true }).map(entry => entry.value), ['auto', 'mine', 'as_1']);
  assert.equal(pickedTarget(null, people), 'mine');
  assert.equal(pickedTarget(null, people, { auto: true }), 'auto', 'the default of a first use');
  assert.equal(pickedTarget('mine', people, { auto: true }), 'mine', 'the remembered choice wins');
  assert.equal(pickedTarget('as_1', people, { auto: true }), 'as_1');
  assert.equal(pickedTarget('auto', people), 'mine', 'no steward, no Auto');
  assert.equal(pickedTarget('as_gone', people, { auto: true }), 'auto');
});

test('the tile, the brief row and where the session is', async () => {
  const { canAsk, chatBaseOf, isBrief, isTime, stewardLook } = await load();
  assert.equal(stewardLook(null).look, null);
  assert.deepEqual(stewardLook({ set_up: false }), { look: null, word: 'not set up', dim: false });
  assert.equal(stewardLook({ set_up: true, state: 'waiting' }).look, 'need');
  assert.equal(stewardLook({ set_up: true, state: 'working' }).look, 'run');
  assert.equal(stewardLook({ set_up: true, state: 'stopped' }).look, 'off');
  assert.equal(stewardLook({ set_up: true, state: 'missing' }).dim, true);
  assert.equal(stewardLook({ set_up: true, state: 'idle' }, { state: 'ok', item: { activity: 'working', running: true } }).look, 'run', 'what the page knows now wins');
  assert.equal(canAsk({ set_up: true, enabled: true, state: 'idle' }), true);
  assert.equal(canAsk({ set_up: true, enabled: false, state: 'idle' }), false);
  assert.equal(canAsk({ set_up: true, enabled: true, state: 'missing' }), false);
  assert.equal(canAsk(null), false);
  assert.equal(isBrief({ external_ref: 'steward:brief' }), true);
  assert.equal(isBrief({ external_ref: 'other' }), false);
  const sources = [{ key: 'local', instanceId: 'a' }, { key: 'remote:3', instanceId: 'b' }];
  assert.equal(chatBaseOf({ instance: 'a', task: 7, terminal: 't' }, sources).base, '/api/tasks/7/terminals/t/chat');
  assert.equal(chatBaseOf({ instance: 'b', task: 7, terminal: 't' }, sources).base, '/api/remote-servers/3/tasks/7/terminals/t/chat');
  assert.equal(chatBaseOf({ instance: 'c', task: 7, terminal: 't' }, sources), null);
  assert.equal(isTime('09:00'), true);
  assert.equal(isTime('9:00'), false);
});
