// Undo for a closed column (scripts/h5-shell/columns.mjs `pendingCloses`, "Closing a column can be undone" in docs/design/page-shell-and-columns.md): what the column
// keeps is forgotten only when the notice has gone without Undo, and at once when the page goes away meanwhile.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)).href);

function clock() {
  const timers = [];
  return {
    setTimer: (fn, ms) => { const timer = { fn, ms, live: true }; timers.push(timer); return timer; },
    clearTimer: timer => { timer.live = false; },
    fire: () => { for (const timer of timers) if (timer.live) { timer.live = false; timer.fn(); } },
    timers,
  };
}

test('no Undo: the column is forgotten when the time is up', async () => {
  const { pendingCloses, UNDO_MS } = await load('columns.mjs');
  const time = clock();
  const closes = pendingCloses(time);
  const log = [];
  closes.start('c1', UNDO_MS, forced => log.push(['forget', 'c1', forced]));
  assert.equal(closes.has('c1'), true);
  assert.deepEqual(log, [], 'nothing is forgotten while the notice is shown');
  assert.equal(time.timers[0].ms, UNDO_MS);
  time.fire();
  assert.deepEqual(log, [['forget', 'c1', false]]);
  assert.equal(closes.has('c1'), false);
});

test('Undo: nothing is forgotten, not even later', async () => {
  const { pendingCloses } = await load('columns.mjs');
  const time = clock();
  const closes = pendingCloses(time);
  const log = [];
  closes.start('c1', 8000, forced => log.push(forced));
  assert.equal(closes.undo('c1'), true);
  time.fire();
  closes.flush();
  assert.deepEqual(log, []);
  assert.equal(closes.undo('c1'), false, 'a second Undo does nothing');
});

test('the page closed or reloaded meanwhile: every waiting close is committed at once, forced', async () => {
  const { pendingCloses } = await load('columns.mjs');
  const time = clock();
  const closes = pendingCloses(time);
  const log = [];
  closes.start('c1', 8000, forced => log.push(['c1', forced]));
  closes.start('c2', 8000, forced => log.push(['c2', forced]));
  closes.undo('c2');
  closes.flush();
  assert.deepEqual(log, [['c1', true]]);
  assert.equal(closes.size, 0);
  time.fire();
  assert.deepEqual(log, [['c1', true]], 'the timer does not commit twice');
});

test('closing the same column twice commits the first close before the second starts', async () => {
  const { pendingCloses } = await load('columns.mjs');
  const closes = pendingCloses(clock());
  const log = [];
  closes.start('c1', 8000, () => log.push('first'));
  closes.start('c1', 8000, () => log.push('second'));
  assert.deepEqual(log, ['first']);
  assert.equal(closes.commitNow('c1'), true);
  assert.deepEqual(log, ['first', 'second']);
});
