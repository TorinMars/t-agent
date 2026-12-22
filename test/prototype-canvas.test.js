'use strict';
// The geometry of the prototype canvas (scripts/h5-shell/prototype-canvas.mjs; "The canvas" in docs/design/prototype-editing.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/prototype-canvas.mjs');
const FRAME = { outerWidth: 410, outerHeight: 864, width: 390, height: 844, edge: 10, bar: 0 };
const STAGE = { width: 1200, height: 700 };
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} is not ${b}`);
const boardPoint = (view, point) => ({ x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale });

test('frames lie in one row and wrap after eight', async () => {
  const { layoutFrames, GAP_X, GAP_Y } = await load();
  const one = layoutFrames(3, FRAME);
  assert.deepEqual(one.items.map(item => [item.x, item.y]), [[0, 0], [410 + GAP_X, 0], [2 * (410 + GAP_X), 0]]);
  assert.deepEqual([one.width, one.height], [3 * 410 + 2 * GAP_X, 864]);
  const many = layoutFrames(10, FRAME);
  assert.deepEqual([many.items[7].y, many.items[8].x, many.items[8].y], [0, 0, 864 + GAP_Y]);
  assert.deepEqual([many.width, many.height], [8 * 410 + 7 * GAP_X, 2 * 864 + GAP_Y]);
  assert.deepEqual(layoutFrames(0, FRAME), { items: [], width: 0, height: 0 });
  for (const gap of [GAP_X, GAP_Y]) assert.equal(gap % 8, 0);
});

test('zooming around a point keeps that point, within 10% to 400%', async () => {
  const { zoomAt, clampScale, wheelFactor } = await load();
  const view = { x: 40, y: -20, scale: 0.5 };
  const point = { x: 300, y: 200 };
  for (const scale of [0.8, 0.2, 3]) {
    const next = zoomAt(view, point, scale);
    near(next.scale, scale, 'scale');
    near(boardPoint(next, point).x, boardPoint(view, point).x, 'x');
    near(boardPoint(next, point).y, boardPoint(view, point).y, 'y');
  }
  assert.equal(clampScale(0.01), 0.1);
  assert.equal(clampScale(40), 4);
  assert.equal(clampScale(NaN), 1);
  near(zoomAt(view, point, 40).scale, 4, 'clamped');
  assert.ok(wheelFactor(-100) > 1 && wheelFactor(100) < 1);
  assert.equal(wheelFactor(-100), wheelFactor(-5000), 'one event is held to a step');
  assert.equal(wheelFactor(NaN), 1);
});

test('fit all and fit one frame centre their rectangle in the padded stage', async () => {
  const { layoutFrames, fitAll, fitFrame, boardToStage, FIT_PADDING } = await load();
  const layout = layoutFrames(10, FRAME);
  const view = fitAll(layout, STAGE);
  const all = boardToStage({ x: 0, y: 0, width: layout.width, height: layout.height }, view);
  assert.ok(all.x >= FIT_PADDING.left - 0.01 && all.y >= FIT_PADDING.top - 0.01);
  assert.ok(all.x + all.width <= STAGE.width - FIT_PADDING.right + 0.01 && all.y + all.height <= STAGE.height - FIT_PADDING.bottom + 0.01);
  assert.equal(fitAll(layoutFrames(1, { ...FRAME, outerWidth: 100, outerHeight: 100 }), STAGE).scale, 1, 'never larger than real');
  const one = fitFrame(layout, 9, STAGE);
  const frame = boardToStage(layout.items[9], one);
  near(frame.x + frame.width / 2, (FIT_PADDING.left + STAGE.width - FIT_PADDING.right) / 2, 'centred x');
  near(frame.y + frame.height / 2, (FIT_PADDING.top + STAGE.height - FIT_PADDING.bottom) / 2, 'centred y');
  near(frame.height, STAGE.height - FIT_PADDING.top - FIT_PADDING.bottom, 'as tall as fits');
  assert.deepEqual(fitFrame(layout, -1, STAGE), view);
});

test('panning cannot lose the board', async () => {
  const { layoutFrames, panBy, clampView, KEEP_VISIBLE } = await load();
  const board = layoutFrames(3, FRAME);
  const view = { x: 0, y: 0, scale: 0.5 };
  assert.deepEqual(panBy(view, 10, -5, board, STAGE), { x: 10, y: -5, scale: 0.5 });
  const right = panBy(view, 1e9, 1e9, board, STAGE);
  assert.deepEqual([right.x, right.y], [STAGE.width - KEEP_VISIBLE, STAGE.height - KEEP_VISIBLE]);
  const left = panBy(view, -1e9, -1e9, board, STAGE);
  assert.deepEqual([left.x, left.y], [KEEP_VISIBLE - board.width * 0.5, KEEP_VISIBLE - board.height * 0.5]);
  assert.equal(panBy(view, NaN, Infinity, board, STAGE).x, 0);
  assert.deepEqual(clampView(view, board, { width: 0, height: 0 }), view);
});

test('only frames on or near the stage are live, at most the limit, the active one always', async () => {
  const { layoutFrames, liveFrames, fitAll, LIVE_LIMIT } = await load();
  const layout = layoutFrames(40, FRAME);
  const all = liveFrames(layout, fitAll(layout, STAGE), STAGE, 39);
  assert.equal(all.size, LIVE_LIMIT);
  assert.ok(all.has(39));
  const closeUp = liveFrames(layout, { x: 0, y: 0, scale: 1 }, STAGE, 39);
  assert.deepEqual([...closeUp].sort((a, b) => a - b), [0, 1, 2, 3, 8, 9, 10, 11, 39], 'the frames within half a stage of the edges, and the active one far away');
  assert.deepEqual([...liveFrames(layout, { x: 0, y: 0, scale: 1 }, { width: 0, height: 0 }, 2)], [2]);
  assert.equal(liveFrames(layout, { x: 0, y: 0, scale: 0.1 }, STAGE, -1, 5).size, 5);
});

test('a rectangle inside a screen converts to the stage and back', async () => {
  const { layoutFrames, screenRectToStage, stageToScreen } = await load();
  const desktop = { outerWidth: 1442, outerHeight: 934, width: 1440, height: 900, edge: 1, bar: 32 };
  const layout = layoutFrames(2, desktop);
  const view = { x: 30, y: 50, scale: 0.5 };
  const rect = screenRectToStage({ x: 100, y: 200, width: 60, height: 40 }, layout.items[1], desktop, view);
  assert.deepEqual(rect, { x: 30 + (1442 + 80 + 1 + 100) * 0.5, y: 50 + (1 + 32 + 200) * 0.5, width: 30, height: 20 });
  assert.deepEqual(stageToScreen(rect, layout.items[1], desktop, view), { x: 100, y: 200 });
});

test('a frame that is mostly out of sight is brought in, another is left', async () => {
  const { layoutFrames, ensureVisible, boardToStage } = await load();
  const layout = layoutFrames(8, FRAME);
  const view = { x: 0, y: 0, scale: 0.5 };
  assert.equal(ensureVisible(view, layout.items[1], STAGE), view);
  const moved = ensureVisible(view, layout.items[7], STAGE);
  assert.equal(moved.scale, 0.5);
  const on = boardToStage(layout.items[7], moved);
  near(on.x + on.width / 2, STAGE.width / 2, 'centred');
});

test('what a screen says about the canvas is held to numbers and known words', async () => {
  const { readCanvasMessage, canvasKey } = await load();
  assert.deepEqual(readCanvasMessage({ type: 'tagent-proto-canvas-wheel', x: 1e9, y: 2, dx: -1e9, dy: 3, zoom: true }), { kind: 'zoom', x: 4000, y: 2, dx: -2000, dy: 3 });
  assert.equal(readCanvasMessage({ type: 'tagent-proto-canvas-wheel', x: 1, y: 2, dx: 'a', dy: 3 }), null);
  assert.deepEqual(readCanvasMessage({ type: 'tagent-proto-canvas-space', down: 'yes' }), { kind: 'space', down: false });
  assert.deepEqual(readCanvasMessage({ type: 'tagent-proto-canvas-key', key: 'fit' }), { kind: 'key', key: 'fit' });
  assert.equal(readCanvasMessage({ type: 'tagent-proto-canvas-key', key: 'delete' }), null);
  assert.equal(readCanvasMessage({ type: 'tagent-proto-canvas-drag', dx: Infinity, dy: 0 }), null);
  assert.equal(readCanvasMessage({ type: 'other' }), null);
  assert.equal(readCanvasMessage(null), null);
  assert.equal(canvasKey({ key: '!', code: 'Digit1', shiftKey: true }), 'fit');
  assert.equal(canvasKey({ key: '@', code: 'Digit2', shiftKey: true }), 'one');
  assert.equal(canvasKey({ key: ')', code: 'Digit0', shiftKey: true }), 'real');
  assert.equal(canvasKey({ key: '=' }), 'in');
  assert.equal(canvasKey({ key: '-' }), 'out');
  assert.equal(canvasKey({ key: '=', metaKey: true }), '', 'the browser keeps its own zoom keys');
});

test('the bridge reports to the canvas only while the page says it is on', async () => {
  const { BRIDGE } = require('../lib/prototype-doc');
  assert.match(BRIDGE, /setCanvas\(event\.data\.canvas === true\)/);
  assert.match(BRIDGE, /removeEventListener\('wheel', canvasWheel/);
});
