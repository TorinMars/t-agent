// Sessions after a service restart, the pure rules (lib/terminal-restore.js): the order, the limit, the 7 days, the pacing with an injected timer, and
// the boot id. See "Sessions after a service restart" in docs/design/terminals.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const restore = require('../lib/terminal-restore');

const DAY = 24 * 60 * 60 * 1000;
const entry = (task, id, lastUsed) => ({ key: `${task}:${id}`, task, id, lastUsed });

test('the constants are the documented ones', () => {
  assert.equal(restore.MAX_RESTORED, 12);
  assert.equal(restore.START_INTERVAL_MS, 1500);
  assert.equal(restore.MAX_AGE_MS, 7 * DAY);
});

test('newest use first, at most 12, the rest wait and stay remembered', () => {
  const now = 10 * DAY;
  const entries = Array.from({ length: 15 }, (_, i) => entry(1, `t${i}`, now - i * 1000));
  const plan = restore.planRestore(entries.reverse(), { now, check: () => null });
  assert.equal(plan.restore.length, 12);
  assert.deepEqual(plan.restore.map(e => e.id), Array.from({ length: 12 }, (_, i) => `t${i}`));
  assert.equal(plan.waiting, 3);
  assert.deepEqual(plan.forget, []);
});

test('older than 7 days and rows that fail the check are skipped with a reason and forgotten', () => {
  const now = 20 * DAY;
  const plan = restore.planRestore([
    entry(1, 'fresh', now - DAY),
    entry(1, 'edge', now - 7 * DAY),
    entry(1, 'old', now - 7 * DAY - 1),
    entry(2, 'archived', now - 1000),
    entry(3, 'book', now - 2000),
  ], { now, check: task => (task === 2 ? 'task archived' : task === 3 ? 'notebook' : null) });
  assert.deepEqual(plan.restore.map(e => e.id), ['fresh', 'edge']);
  assert.deepEqual(plan.skipped, { 'older than 7 days': 1, 'task archived': 1, notebook: 1 });
  assert.deepEqual(plan.forget.sort(), ['1:old', '2:archived', '3:book']);
});

test('a skipped terminal does not use up a place of the limit', () => {
  const now = 5 * DAY;
  const entries = [entry(1, 'gone', now), ...Array.from({ length: 12 }, (_, i) => entry(1, `t${i}`, now - 1000 - i))];
  const plan = restore.planRestore(entries, { now, check: (task, id) => (id === 'gone' ? 'terminal gone' : null) });
  assert.equal(plan.restore.length, 12);
  assert.equal(plan.waiting, 0);
});

test('one start at once on the next turn, then one every 1.5 s; a failure is logged and skipped', async () => {
  const timers = [];
  const setTimer = (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; };
  const started = [];
  const logs = [];
  const run = restore.runRestore([entry(1, 'a', 3), entry(1, 'b', 2), entry(1, 'c', 1), entry(1, 'd', 0)], e => {
    if (e.id === 'b') throw new Error('spawn failed');
    if (e.id === 'c') return 'task archived';
    started.push(e.id);
    return 'started';
  }, { setTimer, clearTimer() {}, log: line => logs.push(line) });
  assert.equal(started.length, 0, 'nothing starts before the timer');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 0);
  const delays = [];
  while (timers.length) { const timer = timers.shift(); delays.push(timer.ms); timer.fn(); }
  assert.deepEqual(delays, [0, 1500, 1500, 1500]);
  assert.deepEqual(started, ['a', 'd']);
  assert.deepEqual(await run.done, { started: 2, running: 0, failed: 2 });
  assert.equal(logs.length, 2);
  assert.match(logs[0], /1:b failed: spawn failed/);
  assert.match(logs[1], /1:c skipped: task archived/);
});

test('cancel stops the run', async () => {
  const timers = [];
  const setTimer = fn => { const timer = { fn, unref() {} }; timers.push(timer); return timer; };
  const started = [];
  const run = restore.runRestore([entry(1, 'a', 2), entry(1, 'b', 1)], e => { started.push(e.id); return 'started'; }, { setTimer, clearTimer() {} });
  timers.shift().fn();
  run.cancel();
  assert.deepEqual(started, ['a']);
  await run.done;
});

test('the boot id is stable inside a process, a random uuid, and different in another process', () => {
  const { bootId } = require('../lib/boot-id');
  assert.match(bootId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(require('../lib/boot-id').bootId, bootId);
  const other = execFileSync(process.execPath, ['-e', "process.stdout.write(require(process.argv[1]).bootId)", path.resolve(__dirname, '../lib/boot-id.js')]).toString();
  assert.match(other, /^[0-9a-f-]{36}$/);
  assert.notEqual(other, bootId);
});
