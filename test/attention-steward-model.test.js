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

test('the steward\'s own tasks are in neither Your turn nor In progress', async () => {
  const { deskSections } = await desk();
  const own = { context: { ...agent, steward: true } };
  const parent = item('tree', 'working', own);
  const rows = [
    item('steward waits', 'waiting_user', own), item('steward reports', 'review', own), item('steward runs', 'working', own),
    item('steward brief', 'todo', { ...own, schedule: { kind: 'repeat' }, schedule_state: 'waiting', next_at: ago(-60) }),
    item('theirs', 'working', { context: agent }), parent, item('a part asks', 'waiting_user', { parent_id: parent.id }),
  ];
  const sections = deskSections(rows, { now: NOW });
  assert.deepEqual(titles(sections.turn), ['tree'], 'a tree with another open member is listed by that member');
  assert.equal(sections.turn[0].lead.title, 'a part asks');
  assert.deepEqual(titles(sections.progress), ['theirs']);
  assert.deepEqual(titles(sections.scheduled), ['steward brief']);
  assert.equal(sections.done.length + sections.earlier.length, 0, 'an open one is not listed as done');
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
  const stored = deskThread(task, [event(2, 10, { kind: 'instruction', to: 'steward', text: 'How far is it?' })], asked);
  assert.equal(stored.filter(line => line.type === 'me').length, 1, 'a line the history holds is not drawn twice');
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
  const { BRIEF_PROMPT, canAsk, chatBaseOf, isBrief, isTime, stewardLook } = await load();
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
  assert.equal(isBrief({ then_action: { kind: 'prompt', text: BRIEF_PROMPT } }), true);
  assert.equal(isBrief({ then_action: { kind: 'prompt', text: 'other' } }), false);
  assert.equal(isBrief({ context: { steward: true } }), false);
  const sources = [{ key: 'local', instanceId: 'a' }, { key: 'remote:3', instanceId: 'b' }];
  assert.equal(chatBaseOf({ instance: 'a', task: 7, terminal: 't' }, sources).base, '/api/tasks/7/terminals/t/chat');
  assert.equal(chatBaseOf({ instance: 'b', task: 7, terminal: 't' }, sources).base, '/api/remote-servers/3/tasks/7/terminals/t/chat');
  assert.equal(chatBaseOf({ instance: 'c', task: 7, terminal: 't' }, sources), null);
  assert.equal(isTime('09:00'), true);
  assert.equal(isTime('9:00'), false);
});
