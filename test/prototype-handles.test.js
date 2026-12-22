'use strict';
// The pure parts of working on the screen on the canvas (scripts/h5-shell/prototype-handles.mjs and its operations in prototype-edit-model.mjs; "Working on the
// screen" in docs/design/prototype-editing.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/prototype-handles.mjs');
const model = () => import('../scripts/h5-shell/prototype-edit-model.mjs');
const rect = (x, y, width, height) => ({ x, y, width, height });

test('eight handles lie on the corners and sides, and a clipped side has none', async () => {
  const { HANDLES, handlePoint, clipRect, sizeLabel, snapThreshold } = await load();
  assert.equal(HANDLES.length, 8);
  const { handlesFor } = await load();
  assert.equal(handlesFor({ width: 100, height: 100 }).length, 8);
  assert.deepEqual(handlesFor({ width: 100, height: 10 }), ['nw', 'n', 'ne', 'se', 's', 'sw'], 'a low box has no handles at its sides');
  assert.deepEqual(handlePoint(rect(10, 20, 100, 40), 'nw'), { x: 10, y: 20 });
  assert.deepEqual(handlePoint(rect(10, 20, 100, 40), 'e'), { x: 110, y: 40 });
  assert.deepEqual(handlePoint(rect(10, 20, 100, 40), 's'), { x: 60, y: 60 });
  const cut = clipRect(rect(-10, 5, 50, 200), rect(0, 0, 100, 100));
  assert.deepEqual([cut.x, cut.y, cut.width, cut.height, cut.edges], [0, 5, 40, 95, { w: false, n: true, e: true, s: false }]);
  assert.equal(clipRect(rect(200, 0, 10, 10), rect(0, 0, 100, 100)), null);
  assert.equal(sizeLabel(rect(0, 0, 100.4, 39.6)), '100 × 40');
  assert.deepEqual([snapThreshold(0.5), snapThreshold(1), snapThreshold(4)], [8, 4, 1], '4px on the monitor');
});

test('the size a drag gives, with Shift on a corner and the limits', async () => {
  const { dragSize } = await load();
  const start = { width: 200, height: 80 };
  assert.deepEqual(dragSize(start, 'se', 40, 20.4), { width: 240, height: 100 });
  assert.deepEqual(dragSize(start, 'e', 40, 999), { width: 240 });
  assert.deepEqual(dragSize(start, 'n', 999, -20), { height: 100 });
  assert.deepEqual(dragSize(start, 'nw', -10, -10), { width: 210, height: 90 });
  assert.deepEqual(dragSize(start, 'se', 100, 1, { ratio: true }), { width: 300, height: 120 });
  assert.deepEqual(dragSize(start, 'se', 1, 80, { ratio: true }), { width: 400, height: 160 });
  assert.deepEqual(dragSize(start, 'e', 40, 0, { ratio: true }), { width: 240 }, 'a side handle has no ratio');
  assert.deepEqual(dragSize(start, 'se', -900, 9000), { width: 1, height: 4000 });
});

test('a moved rectangle snaps to edges and centres within the threshold, with guides across both', async () => {
  const { snapMove } = await load();
  const others = [rect(200, 150, 80, 60)];
  const hit = snapMove(rect(197, 20, 100, 50), others, 4);
  assert.deepEqual([hit.dx, hit.dy], [3, 0]);
  assert.deepEqual(hit.guides, [{ axis: 'x', at: 200, from: 20, to: 210 }]);
  assert.deepEqual(snapMove(rect(174, 20, 100, 50), others, 4), { dx: 0, dy: 0, guides: [] }, 'too far at this zoom');
  assert.equal(snapMove(rect(174, 20, 100, 50), others, 8).dx, 6, 'the threshold grows at a small zoom');
  assert.equal(snapMove(rect(188, 20, 100, 50), others, 4).dx, 2, 'centre to centre');
});

test('a resize snaps the edge that moves', async () => {
  const { snapResize, dragSize } = await load();
  const element = rect(54, 144, 120, 60);
  const others = [rect(24, 24, 200, 80)];
  const east = snapResize(element, 'e', dragSize(element, 'e', 48, 0), others, 4);
  assert.deepEqual(east.size, { width: 170 });
  assert.deepEqual(east.guides, [{ axis: 'x', at: 224, from: 24, to: 204 }]);
  assert.deepEqual(snapResize(element, 'w', { width: 148 }, others, 4), { size: { width: 148 }, guides: [] }, 'in the flow the west edge does not move there');
  assert.deepEqual(snapResize(element, 'w', { width: 148 }, others, 4, { free: true }).size, { width: 150 }, 'a freely placed one does');
  const both = snapResize(element, 'se', { width: 168, height: 84 }, others, 4, { ratio: true });
  assert.deepEqual(both.size, { width: 170, height: 85 });
});

test('the gaps to another element, and to the box around', async () => {
  const { gapsBetween } = await load();
  const a = rect(24, 24, 200, 80);
  assert.deepEqual(gapsBetween(a, rect(54, 144, 120, 60)), [{ x1: 114, y1: 104, x2: 114, y2: 144, value: 40 }]);
  assert.deepEqual(gapsBetween(a, rect(300, 150, 10, 10)).map(gap => gap.value), [76, 46]);
  assert.deepEqual(gapsBetween(a, rect(0, 0, 390, 400)).map(gap => gap.value), [24, 166, 24, 296], 'inside the parent: left, right, top, bottom');
  assert.deepEqual(gapsBetween(a, a), []);
  assert.deepEqual(gapsBetween(a, rect(100, 50, 200, 100)), [], 'overlapping');
});

test('keys: reorder in the flow, a nudge when placed freely, size, selection, duplicate', async () => {
  const { keyAction } = await load();
  const key = (name, more = {}) => ({ key: name, ...more });
  assert.deepEqual(keyAction(key('ArrowUp')), { op: 'move', delta: -1 });
  assert.deepEqual(keyAction(key('ArrowLeft')), { op: 'move', delta: -1 });
  assert.deepEqual(keyAction(key('ArrowDown')), { op: 'move', delta: 1 });
  assert.deepEqual(keyAction(key('ArrowRight')), { op: 'move', delta: 1 });
  assert.deepEqual(keyAction(key('ArrowLeft'), true), { op: 'nudge', dx: -1, dy: 0 });
  assert.deepEqual(keyAction(key('ArrowDown', { shiftKey: true }), true), { op: 'nudge', dx: 0, dy: 8 });
  assert.deepEqual(keyAction(key('ArrowRight', { metaKey: true })), { op: 'size', dw: 1, dh: 0 });
  assert.deepEqual(keyAction(key('ArrowUp', { ctrlKey: true, shiftKey: true }), true), { op: 'size', dw: 0, dh: -8 });
  assert.deepEqual(keyAction(key('Enter')), { op: 'select', to: 'child' });
  assert.deepEqual(keyAction(key('Enter', { shiftKey: true })), { op: 'select', to: 'parent' });
  assert.deepEqual(keyAction(key('Tab')), { op: 'select', to: 'next' });
  assert.deepEqual(keyAction(key('Tab', { shiftKey: true })), { op: 'select', to: 'previous' });
  assert.deepEqual(keyAction(key('d', { metaKey: true })), { op: 'duplicate' });
  assert.equal(keyAction(key('d')), null);
  assert.equal(keyAction(key('Tab', { ctrlKey: true })), null);
  assert.equal(keyAction(key('ArrowUp', { altKey: true })), null);
  assert.equal(keyAction(key('Delete')), null, 'Delete stays with the edit mode');
});

test('the screen is not trusted: numbers, ranges, at most 200 rectangles', async () => {
  const { readHandleMessage, SNAP_LIMIT } = await load();
  const box = readHandleMessage({ type: 'tagent-proto-canvas-box', eid: 3, rect: [1, 2, 1e9, -5], parent: ['a'], ex: -4, ey: 6, inline: 'yes', left: NaN, top: 2 });
  assert.deepEqual(box, { kind: 'box', eid: 3, rect: rect(1, 2, 20000, 0), parent: rect(1, 2, 20000, 0), extra: { width: 0, height: 6 }, inline: false, left: 0, top: 2, items: [] });
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-box', eid: -1, rect: [0, 0, 1, 1] }), null);
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-box', eid: 1, rect: [0, 0, 'x', 1] }), null);
  const many = readHandleMessage({ type: 'tagent-proto-canvas-snap', eid: 1, rects: Array.from({ length: 900 }, () => [0, 0, 1, 1]) });
  assert.equal(many.rects.length, SNAP_LIMIT);
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-move', eid: 1, phase: 'jump' }), null);
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-move', eid: 1, phase: 'move', dx: Infinity, dy: 3 }).dx, 0);
  assert.deepEqual(readHandleMessage({ type: 'tagent-proto-canvas-nav', key: 'Tab', shift: true }), { kind: 'nav', key: 'Tab', shiftKey: true, metaKey: false });
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-nav', key: 'x'.repeat(40) }), null);
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-hover', eid: 1.5 }), null);
  assert.equal(readHandleMessage({ type: 'other', eid: 1 }), null);
});

test('several properties are one step, and key presses within a second join', async () => {
  const { startDraft, applyStyles, applyOperation, relativeOf, styleText, htmlOf, describeElement } = await model();
  const source = '<main><div id="a">A</div><div id="b">B</div></main>'; // main 1, a 2, b 3
  const draft = startDraft({ version: 1, screens: [{ id: 'home', name: 'Home', html: source }], css: '', start: 'home' });
  const sized = applyStyles(draft, 'home', 2, { width: '10px', height: '20px' });
  assert.equal(sized.draft.past.length, 1);
  assert.equal(describeElement(htmlOf(sized.draft, 'home'), 2).style.height, '20px');
  assert.equal(applyStyles(sized.draft, 'home', 2, { width: '10px' }).changed, false);
  const join = { group: 'size', within: 1000 };
  const first = applyStyles(draft, 'home', 2, { width: '1px' }, join, 5000);
  const second = applyStyles(first.draft, 'home', 2, { width: '2px' }, join, 5900);
  assert.equal(second.draft.past.length, 1);
  assert.equal(applyStyles(second.draft, 'home', 2, { width: '3px' }, join, 7000).draft.past.length, 2, 'later');
  assert.equal(applyStyles(second.draft, 'home', 3, { width: '3px' }, join, 6000).draft.past.length, 2, 'another element');
  const down = applyOperation(draft, 'home', 2, { op: 'move', delta: 1, group: 'move', within: 1000 }, 100);
  const up = applyOperation(down.draft, 'home', down.eid, { op: 'move', delta: -1, group: 'move', within: 1000 }, 200);
  assert.equal(up.draft.past.length, 1);
  assert.equal(htmlOf(up.draft, 'home'), source);
  assert.deepEqual(['child', 'parent', 'next', 'previous'].map(to => relativeOf(source, 2, to)), [0, 1, 3, 3]);
  assert.equal(relativeOf(source, 1, 'child'), 2);
  assert.equal(relativeOf(source, 1, 'next'), 0);
  assert.equal(styleText(source, 2, { width: '5px' }), 'width: 5px');
  assert.equal(styleText(source, 2), '');
});
