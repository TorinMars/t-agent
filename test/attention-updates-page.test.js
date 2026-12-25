// The Updates view without a browser ("The page" in docs/design/attention-updates.md): pages of the list, read marks, the unread count and failures.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'attention-updates-model.mjs')).href);
const update = (id, read = false) => ({ id, at: '2026-12-25T09:00:00Z', title: `T${id}`, text: 'x', read });
const idsOf = state => state.items.map(entry => entry.id);

test('the newest page over what is listed keeps the older pages loaded, and Show older appends', async () => {
  const { emptyUpdates, takeNewest, takeOlder, hasOlder } = await load();
  let state = takeNewest(emptyUpdates(), { updates: [update(5), update(4)], unread: 5, total: 4 });
  assert.equal(state.supported, true);
  assert.equal(hasOlder(state), true);
  state = takeOlder(state, { updates: [update(3), update(2)], unread: 5, total: 4 });
  assert.deepEqual(idsOf(state), [5, 4, 3, 2]);
  assert.equal(hasOlder(state), false);
  state = takeNewest(state, { updates: [update(6), update(5, true)], unread: 4, total: 5 });
  assert.deepEqual(idsOf(state), [6, 5, 4, 3, 2]);
  assert.equal(state.items[1].read, true);
  // A page that holds everything replaces the list; nothing older comes: no more.
  assert.deepEqual(idsOf(takeNewest(state, { updates: [update(6)], unread: 1, total: 1 })), [6]);
  assert.equal(hasOlder(takeOlder({ ...state, total: 9 }, { updates: [], unread: 4, total: 9 })), false);
});

test('read marks are counted once; all marks everything', async () => {
  const { emptyUpdates, takeNewest, markRead } = await load();
  const state = takeNewest(emptyUpdates(), { updates: [update(3), update(2), update(1, true)], unread: 2, total: 3 });
  assert.equal(markRead(state, [3]).unread, 1);
  assert.equal(markRead(markRead(state, [3]), [3]).unread, 1);
  assert.equal(markRead(state, [1]).unread, 2);
  const all = markRead(state, 'all');
  assert.equal(all.unread, 0);
  assert.ok(all.items.every(entry => entry.read));
});

test('no route: no entry; the main engine offline: its sentence; a network failure says nothing about the route', async () => {
  const { emptyUpdates, takeFailure } = await load();
  for (const status of [400, 404, 501]) assert.equal(takeFailure(emptyUpdates(), { status }).supported, false, String(status));
  const offline = takeFailure(emptyUpdates(), { status: 503, data: { error: 'ATTENTION_MAIN_OFFLINE', message: 'T01 is offline.' } });
  assert.deepEqual([offline.supported, offline.status, offline.offline], [true, 'error', 'T01 is offline.']);
  assert.equal(takeFailure(emptyUpdates(), new Error('fetch failed')).supported, null);
  assert.equal(takeFailure(emptyUpdates(), { status: 500 }).offline, '');
});

test('the time of a row: today the clock, earlier the day too', async () => {
  const { updateTime, firstLine } = await load();
  const now = new Date(2026, 11, 25, 12, 0);
  assert.equal(updateTime(new Date(2026, 11, 25, 9, 42).toISOString(), now), '09:42');
  assert.equal(updateTime(new Date(2026, 11, 24, 21, 5).toISOString(), now), 'Dec 24, 21:05');
  assert.match(updateTime(new Date(2025, 11, 24, 21, 5).toISOString(), now), /2025/);
  assert.equal(updateTime('nothing', now), '');
  assert.equal(firstLine('\n  one \ntwo'), 'one');
});
