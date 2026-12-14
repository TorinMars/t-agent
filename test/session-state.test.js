// The state of a session as the page shows it (scripts/h5-shell/session-state.mjs): running, needs you or idle, the kind of question it waits at, and the words.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/session-state.mjs');

test('the state of a session: running, needs you (with the count and the question), or idle', async () => {
  const { columnStatus } = await load();
  const info = { title: 'Re-render', target: { sourceKey: 'local', taskId: 4, terminalId: 'default' }, agent: 'claude' };
  assert.deepEqual(columnStatus(info, {}), { state: 'idle', kind: null, count: 0, question: '' });
  assert.equal(columnStatus(info, { activity: { local: { 4: { default: 'running' } } } }).state, 'running');
  assert.equal(columnStatus(info, { activity: { local: { 4: { default: 'done' } } } }).state, 'waiting', 'finished and not seen yet');
  assert.equal(columnStatus(info, { activity: { local: { 4: { other: 'running' } } } }).state, 'idle', 'another terminal of the task');
  const item = (id, extra) => ({ id, status: 'waiting_user', engine: 'local', context: { tagent: { task_id: 4, terminal_id: 'default' }, pending: { text: `Q${id}` } }, ...extra });
  const items = [item(1, { updated_at: '2026-01-01' }), item(2, { updated_at: '2026-02-01' }), item(3, { status: 'working' }), item(4, { engine: 'remote:2' }),
    { id: 5, status: 'waiting_user', engine: 'local', context: JSON.stringify({ tagent: { task_id: 4, terminal_id: 'default' } }), attention_reason: 'Allow edit?', updated_at: '2025-01-01' }];
  const status = columnStatus(info, { activity: { local: { 4: { default: 'running' } } }, items });
  assert.deepEqual(status, { state: 'waiting', kind: null, count: 3, question: 'Q2' }, 'needs you wins over running; the newest question');
  assert.deepEqual(columnStatus({ title: 'No terminal' }, { items }), { state: 'idle', kind: null, count: 0, question: '' }, 'a column with no terminal');
});

test('a terminal at a question: waiting with its kind, in the words of each table ("Two waiting kinds" in docs/design/terminals.md)', async () => {
  const { columnStatus, stateWord, STATE_WORDS, WAITING_WORDS } = await load();
  const info = { target: { sourceKey: 'remote:7', taskId: 4, terminalId: 'c1' } };
  for (const kind of ['select', 'accept']) {
    assert.deepEqual(columnStatus(info, { activity: { 'remote:7': { 4: { c1: kind } } } }), { state: 'waiting', kind, count: 0, question: '' });
  }
  assert.equal(columnStatus(info, { activity: { 'remote:7': { 4: { c1: 'done' } } } }).kind, null, 'a finished turn: plain needs you');
  assert.equal(columnStatus(info, { activity: { 'remote:7': { 4: { c1: 'running' } } } }).kind, null);
  assert.deepEqual(WAITING_WORDS, { select: 'Needs selection', accept: 'Needs acceptance' });
  const TASK_WORDS = { running: 'Running', waiting: 'Needs you', idle: 'Idle' }; // TaskDrawer.jsx STATE_WORDS
  assert.equal(stateWord(TASK_WORDS, 'waiting', 'select'), 'Needs selection');
  assert.equal(stateWord(TASK_WORDS, 'waiting', 'accept'), 'Needs acceptance');
  assert.equal(stateWord(TASK_WORDS, 'waiting', null), 'Needs you');
  assert.equal(stateWord(TASK_WORDS, 'running', 'select'), 'Running', 'a kind only names a wait');
  assert.equal(stateWord(STATE_WORDS, 'waiting', 'select'), 'needs selection', 'lower case in the labels');
  assert.equal(stateWord(STATE_WORDS, 'idle', undefined), 'idle');
});
