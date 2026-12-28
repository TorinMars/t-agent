'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => Promise.all([import('../scripts/h5-shell/attention-who-model.mjs'), import('../scripts/h5-shell/attention-steward-model.mjs')]);
const session = terminal => ({ instance: 'i1', task: 1, terminal });
const assignee = (id, terminal = id) => ({ id, name: id.toUpperCase(), short: id.slice(0, 2), session: session(terminal) });
const item = (id, assigneeId, status, extra = {}) => ({ id, title: `Task ${id}`, status, context: { assignee: assigneeId }, updated_at: '2026-05-01T10:00:00Z', ...extra });
const live = (activity, since = null, running = true) => ({ state: 'ok', item: { activity, since, running } });

test('rows: waiting first by the longest wait, then working by the longest, the rest apart; only what the data says', async () => {
  const [{ whoRows }] = await load();
  const assignees = ['late', 'long', 'busy', 'older', 'idle', 'off', 'gone', 'asks', 'me'].map(id => assignee(id));
  const items = [
    item(1, 'late', 'waiting_user', { context: { assignee: 'late', ask: { question: 'Which port?', at: '2026-05-01T09:50:00Z', options: [] } } }),
    item(2, 'long', 'review', { context: { assignee: 'long', report: { conclusion: 'It works.', at: '2026-05-01T08:00:00Z' } } }),
    item(3, 'busy', 'working', { custom_status: 'Running tests' }),
    item(4, 'busy', 'todo'), item(5, 'busy', 'done'),
    item(6, 'older', 'working', { context: { assignee: 'older', turn_started_at: '2026-05-01T07:00:00Z' } }),
    item(7, 'idle', 'todo'),
  ];
  const found = { late: live('idle'), long: live('idle'), busy: live('working', '2026-05-01T09:00:00Z'), older: live('working'), idle: live('idle'), off: live('idle', null, false), gone: { state: 'missing', item: null }, asks: live('needs', '2026-05-01T09:59:00Z'), me: live('working') };
  const rows = whoRows(assignees, items, () => null, ref => found[ref.terminal], session('me'));
  assert.deepEqual(rows.waiting.map(row => [row.id, row.since]), [['long', '2026-05-01T08:00:00Z'], ['late', '2026-05-01T09:50:00Z'], ['asks', '2026-05-01T09:59:00Z']]);
  assert.deepEqual(rows.working.map(row => [row.id, row.since]), [['older', '2026-05-01T07:00:00Z'], ['busy', '2026-05-01T09:00:00Z']]);
  assert.deepEqual(rows.rest.map(row => [row.id, row.word]), [['idle', 'idle'], ['off', 'stopped'], ['gone', 'session not found']], 'and the steward itself is not listed');
  const busy = rows.working[1];
  assert.deepEqual([busy.task.id, busy.step, busy.more, busy.word, busy.ask], [3, 'Running tests', 1, 'at work', null]);
  assert.deepEqual([rows.waiting[1].ask.text, rows.waiting[1].step, rows.waiting[0].ask.text], ['Which port?', '', 'It works.']);
  // A session that asks with no task, and an idle one with only tasks not in work: name and state.
  assert.deepEqual([rows.waiting[2].task, rows.waiting[2].more, rows.rest[0].task, rows.rest[0].since, rows.rest[0].step], [null, 0, null, null, '']);
  // Missing fields leave their cells empty.
  const bare = whoRows([assignee('x')], [{ id: 9, title: 'T', status: 'working', context: { assignee: 'x' } }], () => null, () => live('working'));
  assert.deepEqual([bare.working[0].since, bare.working[0].step, bare.working[0].more], [null, '', 0]);
});

test('the folds are one shared text', async () => {
  const [{ foldOf, foldText }] = await load();
  assert.deepEqual(foldOf(null), { folded: false, rest: false });
  assert.deepEqual(foldOf('not json'), { folded: false, rest: false });
  assert.equal(foldText({ folded: false, rest: false }), null);
  assert.deepEqual(foldOf(foldText({ folded: true, rest: false })), { folded: true, rest: false });
});

test("a header line T-Agent put over the person's words is taken off; its own wake-ups keep theirs", async () => {
  const [, { personWords }] = await load();
  const rules = require('../lib/steward-rules');
  const of = header => personWords(`${header}\nFirst line\nsecond`);
  const text = 'First line\nsecond';
  assert.deepEqual(of(rules.voiceHeader()), { text, voice: true });
  assert.deepEqual(of(rules.aboutHeader({ id: 12, title: 'Say "hi"' })), { text, voice: false });
  assert.deepEqual(of(rules.aboutHeader({ id: 12, title: 'x' }, { voice: true })), { text, voice: true });
  assert.deepEqual(of(rules.autoHeader()), { text, voice: false });
  assert.deepEqual(of(rules.autoHeader({ tag: 'fix' })), { text, voice: false });
  assert.equal(of('[T-Attention: the user said something else.]'), null);
  assert.equal(personWords(rules.BRIEF_PROMPT), null);
  assert.equal(personWords(rules.tidyLine([{ id: 1, kind: 'ask' }])), null);
  assert.equal(personWords(rules.voiceHeader()), null);
  assert.equal(personWords('Plain words'), null);
});
