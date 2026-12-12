// The keyboard of the task list's search (scripts/h5-shell/search-nav.mjs, "Quick switcher" in docs/design/page-task-list.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)).href);

const row = (id, title) => ({ kind: 'terminal', id, title });
const tasks = [
  { ref: 'local|1', title: 'SELF-ONCALL', sessions: { rows: [row('a', 'ONCALL-CC'), row('b', 'ONCALL-OPEN'), row('c', 'notes')] } },
  { ref: 'remote:1|2', title: 'Old drills', sessions: { rows: [row('d', 'ONCALL drill 03')] } },
  { ref: 'local|3', title: 'Unrelated', sessions: { rows: [row('e', 'shell')] } },
  { ref: 'local|4', title: 'ONCALL notes', sessions: null },
];

test('the hits are the matching session rows of every task, in the order drawn', async () => {
  const { searchHits } = await load('search-nav.mjs');
  assert.deepEqual(searchHits(tasks, 'oncall').map(hit => hit.row.id), ['a', 'b', 'd']);
  assert.deepEqual(searchHits(tasks, '  ONCALL ').map(hit => hit.row.id), ['a', 'b', 'd'], 'trimmed, any case');
  assert.deepEqual(searchHits(tasks, ''), []);
  assert.deepEqual(searchHits(tasks, 'zzz'), []);
  assert.equal(searchHits(tasks, 'drill')[0].task, 'remote:1|2');
});

test('without a text every task is kept; with one, the tasks whose title or a session matches', async () => {
  const { keepTask } = await load('search-nav.mjs');
  assert.deepEqual(tasks.filter(task => keepTask(task, '')).length, tasks.length);
  assert.deepEqual(tasks.filter(task => keepTask(task, 'oncall')).map(task => task.ref), ['local|1', 'remote:1|2', 'local|4']);
});

test('the first hit is highlighted; Down and Up move through the hits and wrap', async () => {
  const { searchHits, hotIndex, moveHot } = await load('search-nav.mjs');
  const hits = searchHits(tasks, 'oncall');
  assert.equal(hotIndex(hits, null), 0, 'nothing chosen: the first');
  assert.equal(hotIndex(hits, 'gone'), 0, 'a highlight that left the results falls back to the first');
  let key = hits[0].key;
  key = moveHot(hits, key, 1); assert.equal(hotIndex(hits, key), 1);
  key = moveHot(hits, key, 1); assert.equal(hotIndex(hits, key), 2);
  key = moveHot(hits, key, 1); assert.equal(hotIndex(hits, key), 0, 'Down wraps to the first');
  key = moveHot(hits, key, -1); assert.equal(hotIndex(hits, key), 2, 'Up wraps to the last');
  assert.equal(moveHot([], null, 1), null);
  assert.equal(hotIndex([], null), -1);
});

test('the caption is for the wide layout, while the field has the focus and text', async () => {
  const { showCaption, SEARCH_CAPTION } = await load('search-nav.mjs');
  assert.equal(SEARCH_CAPTION, '↑ ↓ to move · Enter to open · Esc to close');
  assert.equal(showCaption({ wide: true, focused: true, text: 'on' }), true);
  assert.equal(showCaption({ wide: false, focused: true, text: 'on' }), false);
  assert.equal(showCaption({ wide: true, focused: false, text: 'on' }), false);
  assert.equal(showCaption({ wide: true, focused: true, text: '  ' }), false);
});
