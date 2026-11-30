// The waiting count and the "next session that needs you" choice (scripts/h5-shell/waiting.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/waiting.mjs');
const activity = {
  local: { 1: { a: 'done', b: 'running', c: 'select' }, 2: { d: 'accept' } },
  k01: { 7: { e: 'done', f: 'running' } },
};

test('counts waiting sessions of every task and engine, not running ones', async () => {
  const { waitingCount } = await load();
  assert.equal(waitingCount(activity, null), 4);
  assert.equal(waitingCount({}, null), 0);
  assert.equal(waitingCount(undefined, null), 0);
});

test('the shown session is not counted, even when it waits', async () => {
  const { waitingCount, waitingSessions } = await load();
  assert.equal(waitingCount(activity, { sourceKey: 'local', taskId: 1, terminalId: 'a' }), 3);
  assert.deepEqual(waitingSessions(activity, { sourceKey: 'k01', taskId: '7', terminalId: 'e' }).map(entry => entry.terminalId), ['a', 'c', 'd']);
});

test('the next session is the one that waited longest', async () => {
  const { nextWaiting, trackWaiting, waitKey } = await load();
  assert.equal(nextWaiting({}, null), null);
  assert.equal(nextWaiting(activity, null, {}).terminalId, 'a', 'no stamps: the first');
  let since = trackWaiting({}, { local: { 1: { c: 'select' } } }, 1000);
  since = trackWaiting(since, activity, 2000);
  assert.equal(since[waitKey({ sourceKey: 'local', taskId: 1, terminalId: 'c' })], 1000, 'a stamp is kept');
  assert.equal(nextWaiting(activity, null, since).terminalId, 'c');
  assert.equal(nextWaiting(activity, { sourceKey: 'local', taskId: 1, terminalId: 'c' }, since).terminalId, 'a', 'not the shown one');
  assert.equal(trackWaiting(since, activity, 3000), since, 'unchanged: the same object');
  assert.deepEqual(trackWaiting(since, {}, 4000), {}, 'sessions that stopped waiting are dropped');
});

test('the next-session row names the session from the recent list and gives the ref openRow takes', async () => {
  const { nextWaitingRow } = await load();
  const row = nextWaitingRow({ terminalActivity: activity, shownTarget: { sourceKey: 'local', taskId: 1, terminalId: 'a' }, waitSince: {}, recent: [{ sourceKey: 'local', taskId: '1', terminalId: 'c', title: 'ONCALL-CC' }] });
  assert.deepEqual(row, { key: 'local|1|c', ref: 'local|1', terminalId: 'c', name: 'ONCALL-CC' });
  assert.equal(nextWaitingRow({ terminalActivity: {}, shownTarget: null, waitSince: {}, recent: [] }), null);
  assert.equal(nextWaitingRow({ terminalActivity: activity, shownTarget: null, waitSince: {}, recent: undefined }).name, '');
});
