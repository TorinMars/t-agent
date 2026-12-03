// lib/browser-waits.js ("Wire: approvals" in docs/design/browser-permissions.md): the waits of held browser commands. A wait follows its promise
// even when nobody polls, is read only by its owner, is kept after it settles and dropped after keepMs, makes room at the limit, and reports the
// approval as the 202 answer shows it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowserWaits } = require('../lib/browser-waits');

const OWNER = '21|term-b';
const held = (overrides = {}) => ({
  approval_id: 'ap_abcdefghij',
  expires_at: 1_298_000,
  brief: { verb: 'click', name: 'Send invoice', n: null, http_method: null, site: 'acme.example' },
  ...overrides,
});
// The promise callbacks of add() run in a microtask; a timer of 0 runs after them.
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('add: a w_ id, the owner, the shape; get only for that owner; pendingOf before and after a hold', async () => {
  let clock = 1_000_000;
  let seq = 0;
  const waits = createBrowserWaits({ now: () => clock, randomBytes: size => Buffer.alloc(size, (seq += 1)) });
  let finish;
  const wait = waits.add(OWNER, new Promise(resolve => { finish = resolve; }));
  assert.match(wait.id, /^w_[0-9a-f]{16}$/);
  assert.deepEqual(Object.keys(wait).sort(), ['done', 'error', 'held', 'id', 'ok', 'owner', 'result', 'settledAt']);
  assert.deepEqual([wait.owner, wait.held, wait.done, wait.ok], [OWNER, null, false, false]);
  assert.equal(waits.size(), 1);
  assert.equal(waits.get(wait.id, OWNER), wait);
  assert.equal(waits.get(wait.id, '22|term-c'), null, 'another owner');
  assert.equal(waits.get('w_0000000000000000', OWNER), null, 'unknown id');
  assert.deepEqual(waits.pendingOf(wait), { wait_id: wait.id, approval: null });

  waits.setHeld(wait, held({ expires_at: clock + 298_500 }));
  assert.deepEqual(waits.pendingOf(wait), {
    wait_id: wait.id,
    approval: {
      id: 'ap_abcdefghij', verb: 'click', name: 'Send invoice', n: null, http_method: null, site: 'acme.example',
      expires_at: clock + 298_500, seconds_left: 299,
    },
  });
  clock += 298_500 + 5_000;
  assert.equal(waits.pendingOf(wait).approval.seconds_left, 0, 'never below zero');
  waits.setHeld(wait, null);
  assert.equal(waits.pendingOf(wait).approval, null);

  finish({ clicked: { ref: 'e1' } });
  await flush();
  assert.deepEqual([wait.done, wait.ok, wait.result, wait.error], [true, true, { clicked: { ref: 'e1' } }, undefined]);
  assert.equal(wait.settledAt, clock);
  assert.equal(await waits.settled(wait, 1000), true, 'an already settled wait');
});

test('a wait that fails keeps the error; both kinds settle the wait', async () => {
  const waits = createBrowserWaits();
  const boom = Object.assign(new Error('The person did not allow it'), { code: 'ACTION_DENIED', status: 403 });
  const wait = waits.add(OWNER, Promise.reject(boom));
  await flush();
  assert.deepEqual([wait.done, wait.ok, wait.error], [true, false, boom]);
  const second = waits.add(OWNER, Promise.resolve({ ok: true }));
  await flush();
  assert.deepEqual([second.done, second.ok, second.result], [true, true, { ok: true }]);
  assert.equal(waits.size(), 2);
});

test('a settled wait is kept keepMs and then dropped, also by size(); a fresh get clears the old ones', async () => {
  let clock = 5_000;
  let seq = 0;
  const waits = createBrowserWaits({ now: () => clock, keepMs: 1000, randomBytes: size => Buffer.alloc(size, (seq += 1)) });
  let finish;
  const wait = waits.add(OWNER, new Promise(resolve => { finish = resolve; }));
  finish({});
  await flush();
  assert.equal(waits.get(wait.id, OWNER), wait, 'still there');
  clock += 999;
  assert.equal(waits.get(wait.id, OWNER), wait);
  clock += 1;
  assert.equal(waits.size(), 1, 'size() does not prune by itself');
  assert.equal(waits.get(wait.id, OWNER), null, 'dropped after keepMs');
  assert.equal(waits.size(), 0);
  waits.add(OWNER, Promise.resolve({}));
  await flush();
  clock += 1000;
  waits.add(OWNER, Promise.resolve({}));
  assert.equal(waits.size(), 1, 'the next add prunes the old settled one');
});

test('the limit: max waits; a fresh add makes room by the oldest settled wait, else answers null', async () => {
  let clock = 10_000;
  let seq = 0;
  const waits = createBrowserWaits({ now: () => clock, max: 3, randomBytes: size => Buffer.alloc(size, (seq += 1)) });
  const resolvers = [];
  const make = () => waits.add(OWNER, new Promise(resolve => { resolvers.push(resolve); }));
  const a = make();
  const b = make();
  const c = make();
  assert.equal(waits.size(), 3);
  assert.equal(make(), null, 'three unsettled: no room');
  resolvers[0]({ n: 1 });
  await flush();
  clock += 1;
  const d = make();
  assert.ok(d, 'the oldest settled wait made room');
  assert.equal(waits.get(a.id, OWNER), null);
  assert.equal(waits.size(), 3);
  resolvers[1]({ n: 2 });
  await flush();
  clock += 1;
  resolvers[2]({ n: 3 });
  await flush();
  clock += 1;
  const e = make();
  assert.ok(e);
  assert.equal(waits.get(b.id, OWNER), null, 'the oldest settled one goes first');
  assert.ok(waits.get(c.id, OWNER) && waits.get(d.id, OWNER));
});

test('settled: true as soon as the wait settles, false at the timeout', async () => {
  const waits = createBrowserWaits();
  let finish;
  const wait = waits.add(OWNER, new Promise(resolve => { finish = resolve; }));
  const started = Date.now();
  const early = waits.settled(wait, 1000);
  setTimeout(() => finish({ done: true }), 20);
  assert.equal(await early, true);
  assert.ok(Date.now() - started < 500, `settled early (${Date.now() - started} ms)`);

  const waiting = waits.add(OWNER, new Promise(() => {}));
  const at = Date.now();
  assert.equal(await waits.settled(waiting, 30), false);
  assert.ok(Date.now() - at >= 25, `waited for the timeout (${Date.now() - at} ms)`);
  assert.equal(await waits.settled(waiting, 0), false, '0 settles at once');
  assert.equal(await waits.settled(null, 10), false, 'no wait');
});

test('ids are unique: a collision of randomBytes is drawn again', () => {
  let calls = 0;
  const waits = createBrowserWaits({ randomBytes: () => Buffer.from(calls++ < 2 ? 'cccccccccccccccc' : 'dddddddddddddddd', 'hex') });
  const first = waits.add(OWNER, Promise.resolve({}));
  const second = waits.add(OWNER, Promise.resolve({}));
  assert.notEqual(first.id, second.id);
});
