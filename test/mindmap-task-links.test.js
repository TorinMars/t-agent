// The pure parts of "Topics linked to tasks" in the map editor (docs/design/mind-maps.md): the mark of a status and a state, the tooltip, the filter of the
// link dialog, what a save sends, and the colours.
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../scripts/mindmap/task-badge.mjs');
const t = text => text;
const ok = (status, extra = {}) => ({ state: 'ok', item: { ref: { instance: 'i', id: 1 }, title: 'Fix login', status, ...extra } });

test('each status has its mark, its colour and, for the states that need the eye, its word', async () => {
  const { badgeOf } = await load();
  const look = status => { const b = badgeOf(ok(status)); return [b.mark, b.tone, b.word]; };
  assert.deepEqual(look('todo'), ['dot', 'grey', null]);
  assert.deepEqual(look('working'), ['dot', 'working', 'Working']);
  assert.deepEqual(look('waiting_user'), ['dot', 'notice', 'Needs you']);
  assert.deepEqual(look('review'), ['dot', 'notice', 'Review']);
  assert.deepEqual(look('done'), ['check', 'done', null]);
  assert.deepEqual(look('failed'), ['dot', 'failed', 'Failed']);
  assert.deepEqual(look('cancelled'), ['dash', 'grey', null]);
});

test('loading, offline, unsupported and no access are neutral; a missing task warns', async () => {
  const { badgeOf } = await load();
  for (const state of ['loading', 'offline', 'unsupported']) assert.deepEqual(badgeOf({ state, item: ok('failed').item }), { key: state, mark: 'ring', tone: 'grey', word: null });
  assert.deepEqual(badgeOf({ state: 'missing' }), { key: 'missing', mark: 'warning', tone: 'missing', word: 'Task not found' });
  assert.equal(badgeOf(ok('working'), false).key, 'unknown');
  assert.equal(badgeOf(null).key, 'unknown');
  assert.equal(badgeOf(ok('something_new')).key, 'unknown');
});

test('the tooltip says the title, status, custom status, result and schedule, and marks an old copy', async () => {
  const { tooltipText, accessibleName } = await load();
  assert.equal(tooltipText(ok('review', { customStatus: 'Waiting for CI', result: 'Fixed', scheduleText: 'Every Monday' }), t), 'Fix login\nReview \u00b7 Waiting for CI\nFixed\nEvery Monday');
  assert.equal(tooltipText({ state: 'offline', item: ok('working').item }, t), 'Fix login\nOffline \u00b7 Working\nAs of an older copy');
  assert.equal(tooltipText({ state: 'missing' }, t), 'Task not found');
  assert.equal(tooltipText({ state: 'loading' }, t), 'Loading...');
  assert.equal(tooltipText(ok('working'), t, false), 'Task status unknown');
  assert.equal(accessibleName(ok('waiting_user'), t), 'Task: Needs you');
});

test('the link dialog filters by every typed word in the title or custom status, in any script, and keeps the order', async () => {
  const { filterTasks } = await load();
  const items = [{ ref: { id: 1 }, title: 'Fix the login page' }, { ref: { id: 2 }, title: '\u4fee\u590d\u767b\u5f55' }, { ref: { id: 3 }, title: 'Release', customStatus: 'login blocked' }, { title: 'no ref' }];
  const ids = query => filterTasks(items, query).map(item => item.ref.id);
  assert.deepEqual(ids(''), [1, 2, 3]);
  assert.deepEqual(ids('LOGIN'), [1, 3]);
  assert.deepEqual(ids('page fix'), [1]);
  assert.deepEqual(ids('\u767b\u5f55'), [2]);
  assert.deepEqual(ids('nothing'), []);
  assert.deepEqual(filterTasks(undefined, 'a'), []);
});

test('a save says it keeps the task field, beside what it sends', async () => {
  const { saveBody } = await load();
  const body = { revision: 3, title: 'Plan', data: { nodeData: {} } };
  assert.deepEqual(saveBody(body), { ...body, features: ['task', 'session', 'done'] });
  assert.equal('features' in body, false);
});

test('a task title is cut at the limit of the task service without splitting a character', async () => {
  const { clipTaskTitle, TASK_TITLE_MAX } = await load();
  assert.equal(clipTaskTitle('  Fix  '), 'Fix');
  const cut = clipTaskTitle('\u{1F600}'.repeat(TASK_TITLE_MAX + 5));
  assert.equal(Array.from(cut).length, TASK_TITLE_MAX);
});

test('a copy loses the task links of the whole branch and the original keeps them', async () => {
  const { withoutTaskLinks, sanitizeDoc } = await import('../scripts/mindmap/doc.mjs');
  const node = { id: 'a', topic: 'A', task: { instance: 'i', id: 1 }, children: [{ id: 'b', topic: 'B', task: { instance: 'i', id: 2 }, children: [] }] };
  const copy = withoutTaskLinks(node);
  assert.equal(JSON.stringify(copy).includes('task'), false);
  assert.equal(node.children[0].task.id, 2);
  const read = sanitizeDoc({ nodeData: node });
  assert.deepEqual(read.nodeData.children[0].task, { instance: 'i', id: 2 });
});
