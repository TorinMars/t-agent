// The pure rules of the Desk view of T-Attention (scripts/h5-shell/attention-desk-model.mjs, "The desk on the page" in docs/design/attention-desk.md).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/attention-desk-model.mjs');
const NOW = new Date(2026, 11, 27, 12, 0, 0);
const ago = minutes => new Date(NOW.getTime() - minutes * 60000).toISOString();
let ids = 0;
const item = (title, status, extra = {}) => {
  ids += 1;
  return { id: ids, key: `local:${ids}`, engine: 'local', title, status, priority: 'none', parent_id: null, updated_at: ago(5), ...extra };
};
const agent = { tagent: { task_id: '1', terminal_id: 't1' } };
const titles = rows => rows.map(row => row.item.title);

test('every task has its section; a tree is one row placed by its most urgent member', async () => {
  const { deskSections } = await load();
  const parent = item('parent', 'working', { context: agent });
  const rows = [
    item('asks', 'waiting_user'), item('reported', 'review'), item('broke', 'failed'),
    item('due', 'todo', { schedule_state: 'due', schedule: { kind: 'once' } }),
    item('running', 'working', { context: agent }), item('not started', 'todo', { context: agent }),
    item('own', 'todo'), item('later', 'todo', { schedule: { kind: 'once' }, schedule_state: 'waiting', next_at: ago(-60) }),
    item('finished', 'done', { updated_at: ago(60) }), item('old', 'cancelled', { updated_at: ago(3000) }),
    parent, item('child asks', 'waiting_user', { parent_id: parent.id }), item('child works', 'working', { parent_id: parent.id }),
  ];
  const sections = deskSections(rows, { now: NOW });
  assert.deepEqual(titles(sections.turn).sort(), ['asks', 'broke', 'due', 'parent', 'reported']);
  assert.deepEqual(titles(sections.progress).sort(), ['not started', 'running']);
  assert.deepEqual(titles(sections.mine), ['own']);
  assert.deepEqual(titles(sections.scheduled), ['later']);
  assert.deepEqual(titles(sections.done), ['finished']);
  assert.deepEqual(titles(sections.earlier), ['old']);
  const tree = sections.turn.find(row => row.item === parent);
  assert.equal(tree.lead.title, 'child asks');
  assert.equal(tree.parts.length, 2);
  assert.equal(sections.turn[0].lead.status, 'waiting_user', 'waiting first');
});

test('a failed part under a finished task does not ask again', async () => {
  const { deskSections } = await load();
  const root = item('over', 'done');
  const sections = deskSections([root, item('broken part', 'failed', { parent_id: root.id })], { now: NOW });
  assert.equal(sections.turn.length, 0);
  assert.deepEqual(titles(sections.done), ['over']);
});

test('walking the rows and the next row of Your turn', async () => {
  const { nextTurn, stepKey } = await load();
  assert.equal(stepKey(['a', 'b', 'c'], 'b', 1), 'c');
  assert.equal(stepKey(['a', 'b', 'c'], 'c', 1), 'c');
  assert.equal(stepKey(['a', 'b'], 'gone', -1), 'a');
  const turn = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
  assert.equal(nextTurn(turn, 'b'), 'c');
  assert.equal(nextTurn(turn, 'c'), 'b');
  assert.equal(nextTurn([{ key: 'a' }], 'a'), null);
});

test('the words of a row', async () => {
  const { kindOf, cardText, stateWord, progressWords, personName, waitedParts, storedAsk, leadOption } = await load();
  const ask = item('q', 'waiting_user', { context: { ask: { id: 'ask_1', question: 'Which one?', options: [{ label: 'a' }, { label: 'b', recommended: true }] } } });
  assert.deepEqual(kindOf(ask), { label: 'Question', tone: 'warning' });
  assert.equal(leadOption(storedAsk(ask).options), 1);
  assert.equal(kindOf({ ...ask, context: { ask: { ...ask.context.ask, plan: 'x' } } }).label, 'Plan');
  assert.equal(kindOf(item('r', 'review')).label, 'Report');
  assert.equal(cardText(ask).text, 'Which one?');
  assert.equal(storedAsk({ ...ask, status: 'working' }), null, 'an ask of a task that works is over');
  assert.equal(stateWord({ section: 'progress', lead: item('w', 'working') }, { activity: 'idle' }), 'idle');
  assert.equal(stateWord({ section: 'turn', lead: item('r', 'review') }), 'reported');
  assert.deepEqual(progressWords(item('n', 'todo')), [{ text: 'Not started', translate: true }]);
  assert.deepEqual(progressWords(item('n', 'working', { custom_status: '2/3', notes: 'n\nRunning the tests' })).map(part => part.text), ['2/3', 'Running the tests']);
  assert.equal(personName(item('p', 'working', { context: { assignee: 'as_1' } }), [{ id: 'as_1', name: 'VPN' }], null), 'VPN');
  assert.equal(personName(item('p', 'working'), [], { title: 'S' }, session => session.title), 'S');
  assert.deepEqual(waitedParts(ago(3), NOW.getTime()), ['min', 3]);
  assert.deepEqual(waitedParts(ago(180), NOW.getTime()), ['hour', 3]);
});

test('the thread: the person\'s lines, the asks and reports that are over, folded turns and the latest reply', async () => {
  const { deskThread, EVENT_LIMIT } = await load();
  const at = minutes => ago(minutes);
  let id = 0;
  const event = (minutes, data, type = 'activity') => { id += 1; return { id, type, at: at(minutes), data }; };
  const events = [
    event(60, { kind: 'prompt', text: 'Do it' }), event(58, { kind: 'turn_end', text: '' }), event(55, { kind: 'resumed', text: '' }), event(50, { kind: 'turn_end', text: '' }),
    event(45, { kind: 'ask', text: 'Old question?', ask: { id: 'ask_old' } }), event(40, { kind: 'answer', text: 'Yes', via: 'voice' }),
    event(39, {}, 'status'), event(30, { kind: 'note', text: 'Rejected: wrong' }), event(20, { kind: 'mystery', text: 'x' }),
    event(10, { kind: 'ask', text: 'Now?', ask: { id: 'ask_new' } }),
  ].reverse();
  const row = { status: 'waiting_user', updated_at: at(10), context: { ask: { id: 'ask_new', question: 'Now?' }, last_reply: 'Latest' } };
  const thread = deskThread(row, events);
  assert.deepEqual(thread.map(line => line.type), ['me', 'turns', 'theirs', 'me', 'me', 'latest']);
  assert.equal(thread[1].count, 2);
  assert.equal(thread[2].text, 'Old question?');
  assert.equal(thread[3].via, 'voice');
  assert.equal(thread[4].sentBack, true);
  // The person spoke after the last turn ended: the reply is older and is left out.
  assert.equal(deskThread(row, events).at(-1).type, 'latest');
  const spoke = [event(1, { kind: 'instruction', text: 'Now this' }), event(2, { kind: 'turn_end' })];
  assert.equal(deskThread(row, spoke).some(line => line.type === 'latest'), false);
  const many = Array.from({ length: EVENT_LIMIT }, (_, n) => event(100 + n, { kind: 'prompt', text: 'x' }));
  assert.equal(deskThread(row, many)[0].type, 'earlier');
});

test('the capture choices', async () => {
  const { captureTargets, pickedTarget } = await load();
  const assignees = [{ id: 'as_1', name: 'VPN' }];
  assert.deepEqual(captureTargets(assignees).map(entry => entry.value), ['mine', 'as_1']);
  assert.equal(pickedTarget('as_1', assignees), 'as_1');
  assert.equal(pickedTarget('as_gone', assignees), 'mine');
});
