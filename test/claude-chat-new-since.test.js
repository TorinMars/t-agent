'use strict';
// The divider of what is new (chat/new-since.mjs; "Coming back to a session" in docs/design/claude-chat-page.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/chat/new-since.mjs');
const item = (key, kind, time, extra = {}) => ({ key, kind, time, at: time, ...extra });
const STATE = { historyNext: null, items: [item('a', 'user', 10), item('b', 'text', 20), item('c', 'user', 30), item('d', 'tool', 31, { startedAt: 31 }), item('e', 'text', 40), item('s', 'text', 45, { parent: 'x' })] };

test('the newest time is of the main conversation', async () => {
  const since = await load();
  assert.equal(since.newestTime(STATE), 40);
  assert.equal(since.itemTime({ startedAt: 7 }), 7);
  assert.equal(since.itemTime({}), null);
});

test('the divider stands before the first new item and counts messages and answers', async () => {
  const since = await load();
  assert.deepEqual(since.markNew(STATE, 20, 40), { key: 'c', count: 2, plus: false });
  assert.deepEqual(since.markNew(STATE, 30, 40), { key: 'd', count: 1, plus: false }, 'a step can be the first new item');
});

test('no divider: nothing new, only steps, all new with nothing older, no seen_at', async () => {
  const since = await load();
  assert.equal(since.markNew(STATE, 40, 40), null);
  assert.equal(since.markNew({ historyNext: null, items: STATE.items.slice(0, 4) }, 30, 31), null);
  assert.equal(since.markNew(STATE, 5, 40), null);
  assert.equal(since.markNew(STATE, null, 40), null);
  assert.equal(since.markNew(STATE, 20, 0), null);
});

test('what comes after the visit began changes nothing', async () => {
  const since = await load();
  assert.equal(since.markNew({ ...STATE, items: [...STATE.items, item('f', 'text', 90)] }, 20, 40).count, 2);
});

test('seen_at before everything that is read, with an older page: no place yet, a count with a plus', async () => {
  const since = await load();
  assert.deepEqual(since.markNew({ ...STATE, historyNext: 'u1' }, 5, 40), { key: null, count: 4, plus: true });
});

test('the divider goes before the row that holds the item, a fold included', async () => {
  const since = await load();
  const rows = [{ key: 'a' }, { key: 'b' }, { key: 'f:c', tools: [{ key: 'c' }] }];
  assert.deepEqual(since.withDivider(rows, { key: 'c', count: 2 }).map(row => row.key), ['a', 'b', 'new-since', 'f:c']);
  assert.deepEqual(since.withDivider(rows, { key: 'b', count: 1 }).map(row => row.key), ['a', 'new-since', 'b', 'f:c']);
  assert.equal(since.withDivider(rows, { key: null, count: 2 }), rows);
  assert.equal(since.withDivider(rows, { key: 'gone', count: 2 }), rows);
  assert.equal(since.withDivider(rows, null), rows);
});

test('the divider goes before a shut group line of background results that holds the item', async () => {
  const since = await load();
  const rows = [{ key: 'a' }, { key: 'g:n2', holds: 'n1\nt1\nn2\nt2' }, { key: 'n3' }];
  assert.deepEqual(since.withDivider(rows, { key: 't1', count: 2 }).map(row => row.key), ['a', 'new-since', 'g:n2', 'n3']);
});
