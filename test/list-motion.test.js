// The pure part of the list motion (scripts/h5-shell/list-motion-plan.mjs; "List motion" in docs/design/page-motion.md): which rows enter, leave and
// move after a change, the rule that a change of too many rows happens at once, rows inside rows, the shown part of a long list, and a change that comes
// while rows still move.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/list-motion-plan.mjs');

// Rows of 40px from the top, in this order; `nodes` keeps the same element for a key across two drawings, as React does.
const nodes = new Map();
const node = key => { if (!nodes.has(key)) nodes.set(key, { key }); return nodes.get(key); };
function rows(keys, { height = 40, parents = {}, tops = {} } = {}) {
  const map = new Map();
  let top = 0;
  for (const key of keys) {
    map.set(key, { top: tops[key] ?? top, height, parent: parents[key] ?? null, node: node(key) });
    top += height;
  }
  return map;
}

test('a row that is removed leaves and the rows below it move up by its height', async () => {
  const { planListMotion } = await load();
  const plan = planListMotion(rows(['a', 'b', 'c', 'd']), rows(['a', 'c', 'd']));
  assert.deepEqual(plan.leave, ['b']);
  assert.deepEqual(plan.enter, []);
  assert.deepEqual(plan.move, [{ key: 'c', from: 40 }, { key: 'd', from: 40 }]);
  assert.equal(plan.tooMany, false);
});

test('a row that comes back in its place enters and the rows below move down (an Undo)', async () => {
  const { planListMotion } = await load();
  const plan = planListMotion(rows(['a', 'c', 'd']), rows(['a', 'b', 'c', 'd']));
  assert.deepEqual(plan.enter, ['b']);
  assert.deepEqual(plan.move, [{ key: 'c', from: -40 }, { key: 'd', from: -40 }]);
});

test('a reorder moves each row from where it was to its new place; rows that stay do not move', async () => {
  const { planListMotion } = await load();
  const plan = planListMotion(rows(['a', 'b', 'c']), rows(['c', 'a', 'b']));
  assert.deepEqual(plan.move, [{ key: 'c', from: 80 }, { key: 'a', from: -40 }, { key: 'b', from: -40 }]);
  assert.deepEqual(plan.enter, []);
  assert.deepEqual(plan.leave, []);
  const still = planListMotion(rows(['a', 'b']), rows(['a', 'b']));
  assert.deepEqual(still, { enter: [], leave: [], move: [], stop: [], tooMany: false });
});

test('the first drawing animates nothing', async () => {
  const { planListMotion } = await load();
  assert.deepEqual(planListMotion(null, rows(['a'])), { enter: [], leave: [], move: [], stop: [], tooMany: false });
});

test('another element under the same key is a new row: the old one leaves and the new one enters', async () => {
  const { planListMotion } = await load();
  const before = rows(['a', 'b']);
  const after = rows(['a', 'b']);
  after.set('b', { ...after.get('b'), node: { key: 'b2' } });
  const plan = planListMotion(before, after);
  assert.deepEqual(plan.enter, ['b']);
  assert.deepEqual(plan.leave, ['b']);
});

test('opening a task: its session rows enter, the tasks below move down, the sessions do not move on their own', async () => {
  const { planListMotion } = await load();
  // Task t1 opens two sessions under it (t1/s1, t1/s2), 32px each; t2 and t3 move down by 64px.
  const before = rows(['t1', 't2', 't3']);
  const after = new Map([
    ['t1', { top: 0, height: 104, parent: null, node: node('t1') }],
    ['t1/s1', { top: 40, height: 32, parent: 't1', node: node('t1/s1') }],
    ['t1/s2', { top: 72, height: 32, parent: 't1', node: node('t1/s2') }],
    ['t2', { top: 104, height: 40, parent: null, node: node('t2') }],
    ['t3', { top: 144, height: 40, parent: null, node: node('t3') }],
  ]);
  const plan = planListMotion(before, after);
  assert.deepEqual(plan.enter, ['t1/s1', 't1/s2']);
  assert.deepEqual(plan.move, [{ key: 't2', from: -64 }, { key: 't3', from: -64 }]);
  // Closing it again: the sessions leave, the tasks below move up.
  const back = planListMotion(after, rows(['t1', 't2', 't3']));
  assert.deepEqual(back.leave, ['t1/s1', 't1/s2']);
  assert.deepEqual(back.move, [{ key: 't2', from: 64 }, { key: 't3', from: 64 }]);
});

test('rows inside a row that moves move with it, and rows inside a row that leaves or enters go and come with it', async () => {
  const { planListMotion } = await load();
  const tree = (order, top0 = 0) => {
    const map = new Map();
    let top = top0;
    for (const task of order) {
      map.set(task, { top, height: 72, parent: null, node: node(task) });
      map.set(`${task}/s`, { top: top + 40, height: 32, parent: task, node: node(`${task}/s`) });
      top += 72;
    }
    return map;
  };
  // t1 leaves: only t1 leaves (its session goes with it); t2 moves up, its session with it.
  const plan = planListMotion(tree(['t1', 't2']), tree(['t2']));
  assert.deepEqual(plan.leave, ['t1']);
  assert.deepEqual(plan.move, [{ key: 't2', from: 72 }]);
  // t0 comes in at the top: only t0 enters.
  const add = planListMotion(tree(['t2']), tree(['t0', 't2']));
  assert.deepEqual(add.enter, ['t0']);
  assert.deepEqual(add.move, [{ key: 't2', from: -72 }]);
});

test('a session moved to another task moves by its whole shift', async () => {
  const { planListMotion } = await load();
  const before = new Map([
    ['t1', { top: 0, height: 72, parent: null, node: node('m1') }],
    ['s', { top: 40, height: 32, parent: 't1', node: node('ms') }],
    ['t2', { top: 72, height: 40, parent: null, node: node('m2') }],
  ]);
  const after = new Map([
    ['t1', { top: 0, height: 40, parent: null, node: node('m1') }],
    ['t2', { top: 40, height: 72, parent: null, node: node('m2') }],
    ['s', { top: 80, height: 32, parent: 't2', node: node('ms') }],
  ]);
  const plan = planListMotion(before, after);
  assert.deepEqual(plan.move, [{ key: 't2', from: 32 }, { key: 's', from: -40 }]);
});

test('more rows to animate than the limit: the list changes at once and running moves end where they are', async () => {
  const { planListMotion, LIST_MOTION_MAX } = await load();
  const keys = Array.from({ length: LIST_MOTION_MAX + 2 }, (_, index) => `r${index}`);
  const plan = planListMotion(rows(['x', ...keys]), rows(keys), { shown: new Map([['r1', 12]]) });
  assert.equal(plan.tooMany, true);
  assert.deepEqual(plan.enter, []);
  assert.deepEqual(plan.leave, []);
  assert.deepEqual(plan.move, []);
  assert.deepEqual(plan.stop, ['r1']);
  // At the limit it still animates.
  const fit = Array.from({ length: LIST_MOTION_MAX - 1 }, (_, index) => `f${index}`);
  assert.equal(planListMotion(rows(['y', ...fit]), rows(fit)).tooMany, false);
  // A smaller limit is honoured.
  assert.equal(planListMotion(rows(['a', 'b', 'c']), rows(['b', 'c']), { max: 1 }).tooMany, true);
});

test('only the shown part of a long list animates: rows far below the view change at once and do not count', async () => {
  const { planListMotion } = await load();
  const keys = Array.from({ length: 100 }, (_, index) => `r${index}`);
  const view = { top: 0, bottom: 400 }; // ten rows of 40px shown
  const plan = planListMotion(rows(keys), rows(keys.slice(1)), { view });
  assert.deepEqual(plan.leave, ['r0']);
  assert.equal(plan.tooMany, false);
  // r1 to r11 are near the view (one row of margin); r12 and below are not animated.
  assert.ok(plan.move.length >= 10 && plan.move.length <= 13, `moves: ${plan.move.length}`);
  assert.ok(plan.move.every(({ key }) => Number(key.slice(1)) <= 13));
  // A row removed out of view leaves at once.
  const far = planListMotion(rows(keys), rows(keys.filter(key => key !== 'r90')), { view });
  assert.deepEqual(far.leave, []);
  assert.deepEqual(far.move, []);
});

test('a change in the middle of a move starts the row from where it is seen, and a row seen in its place stops', async () => {
  const { planListMotion, remainingOffset } = await load();
  // b was moving up from 40px below its place and is still 10px away when c is removed below it: b stays, so it goes on from 10px.
  const plan = planListMotion(rows(['a', 'b', 'c']), rows(['a', 'b']), { shown: new Map([['b', 10]]) });
  assert.deepEqual(plan.move, [{ key: 'b', from: 10 }]);
  // b moved 40px down and is seen 40px above its new place, which is where it was: it is already there.
  const back = planListMotion(rows(['a', 'b'], { tops: { b: 80 } }), rows(['a', 'b'], { tops: { b: 40 } }), { shown: new Map([['b', -40]]) });
  assert.deepEqual(back.move, []);
  assert.deepEqual(back.stop, ['b']);
  assert.equal(remainingOffset(40, 0), 40);
  assert.equal(remainingOffset(40, 0.75), 10);
  assert.equal(remainingOffset(40, 1), 0);
  assert.equal(remainingOffset(40, null), 0);
  assert.equal(remainingOffset(-20, 0.5), -10);
});
