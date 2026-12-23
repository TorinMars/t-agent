// Zoom and move in the viewer of a prototype ("Zoom and move" in docs/design/prototypes.md): the pure arithmetic and the fingers' meaning
// (scripts/h5-shell/prototype-zoom.mjs), and the bridge of the screen (lib/prototype-doc.js) run against a small fake document.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const doc = require('../lib/prototype-doc');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'prototype-zoom.mjs')).href);
// A 300 x 600 frame at half its real size in a 380 x 640 area around its centre.
const GEO = { width: 300, height: 600, fit: 0.5, area: { left: -190, top: -320, right: 190, bottom: 320 } };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('the limits: fit is the smallest, the largest is eight times fit or three times the real size', async () => {
  const zoom = await load();
  assert.equal(zoom.maxZoom(0.5), 8);
  assert.equal(zoom.maxZoom(0.25), 12);
  assert.deepEqual(zoom.clampView({ k: 0.4, x: 50, y: 50 }, GEO), { k: 1, x: 0, y: 0 });
  assert.equal(zoom.clampView({ k: 100, x: 0, y: 0 }, GEO).k, 8);
  assert.equal(zoom.closerZoom(0.6), 2.5);
  assert.equal(zoom.closerZoom(0.25), 4); // the real size is larger
  assert.equal(zoom.percentOf({ k: 2 }, 0.5), 100);
});

test('what was under the fingers stays under them, and the view stops at the edges', async () => {
  const zoom = await load();
  const from = { x: 30, y: -40 };
  const view = zoom.zoomAt(zoom.FIT_VIEW, 2, from, from, GEO);
  close((from.x - view.x) / view.k, from.x);
  close((from.y - view.y) / view.k, from.y);
  // Far to the right: the frame's left edge (x - 300) meets the area's (-190).
  assert.equal(zoom.clampView({ k: 2, x: 1000, y: 0 }, GEO).x, 110);
  assert.equal(zoom.clampView({ k: 2, x: -1000, y: -1000 }, GEO).y, -280);
  // An axis that still fits stays in its place.
  assert.equal(zoom.clampView({ k: 1.2, x: 80, y: 0 }, GEO).x, 0);
});

test('a pinch scales by the distance and moves with the middle', async () => {
  const zoom = await load();
  const view = zoom.pinchView(zoom.FIT_VIEW, { x: -20, y: 0 }, { x: 20, y: 0 }, { x: -30, y: 20 }, { x: 50, y: 20 }, GEO);
  assert.equal(view.k, 2);
  close(view.x, 10);
  close(view.y, 20);
});

test('a drag gives the view what it can take and the rest to the screen', async () => {
  const zoom = await load();
  const start = { k: 2, x: 0, y: -270 };
  const result = zoom.panBy(start, 5, -30, GEO);
  assert.deepEqual(result.view, { k: 2, x: 5, y: -280 });
  assert.equal(result.restX, 0);
  assert.equal(result.restY, -20);
});

function gestures(zoom, start = zoom.FIT_VIEW, { double = true } = {}) {
  const state = { view: start, scrolled: [], multi: 0, settled: 0 };
  state.g = zoom.createGestures({
    view: () => state.view, geo: () => GEO, set: (view, settle) => { state.view = view; if (settle) state.settled += 1; },
    scroll: (source, x, y) => state.scrolled.push([source, x, y]), multi: () => { state.multi += 1; }, doubleTap: () => double,
  });
  return state;
}
const down = (s, id, x, y, t = 0, own = false) => s.g.down({ id, source: 'a', x, y, t, own });
const tap = (s, x, y, t, own) => { down(s, 'f', x, y, t, own); s.g.up('f', t + 40); };

test('two fingers pinch; the finger that stays goes on as a drag without a jump', async () => {
  const zoom = await load();
  const s = gestures(zoom);
  down(s, 1, -20, 0);
  down(s, 2, 20, 0);
  assert.equal(s.multi, 1);
  s.g.move(1, -40, 0);
  s.g.move(2, 40, 0);
  assert.equal(s.view.k, 2);
  s.g.up(2, 100);
  const before = s.view;
  s.g.move(1, -38, 0);
  assert.deepEqual(s.view, before, 'under the slop: no move');
  s.g.move(1, -20, 0);
  close(s.view.x, before.x + 20);
});

test('one finger moves nothing at fit; zoomed it drags, and the rest scrolls', async () => {
  const zoom = await load();
  const fit = gestures(zoom);
  down(fit, 1, 0, 0);
  fit.g.move(1, 0, -100);
  assert.deepEqual(fit.view, zoom.FIT_VIEW);
  assert.equal(fit.scrolled.length, 0);
  const s = gestures(zoom, { k: 2, x: 0, y: -260 });
  down(s, 1, 0, 0);
  s.g.move(1, 0, -50);
  assert.equal(s.view.y, -280);
  assert.deepEqual(s.scrolled, [['a', 0, -30]]);
});

test('two taps in one place toggle the closer view, not on what handles taps, not after a drag', async () => {
  const zoom = await load();
  const s = gestures(zoom);
  tap(s, 10, 10, 0);
  tap(s, 14, 12, 150);
  assert.equal(s.view.k, 2.5);
  assert.equal(s.settled, 1);
  tap(s, 10, 10, 1000);
  tap(s, 10, 10, 1150);
  assert.equal(s.view.k, 1);
  for (const [first, second] of [[{}, { t: 900 }], [{}, { x: 90 }], [{ own: true }, { own: true }]]) {
    const no = gestures(zoom);
    tap(no, 10, 10, 0, first.own);
    tap(no, second.x || 10, 10, second.t || 150, second.own);
    assert.equal(no.view.k, 1);
  }
  const off = gestures(zoom, zoom.FIT_VIEW, { double: false });
  tap(off, 10, 10, 0);
  tap(off, 10, 10, 150);
  assert.equal(off.view.k, 1);
});

test('a finger whose lift was never heard is dropped', async () => {
  const zoom = await load();
  const s = gestures(zoom);
  down(s, 1, 0, 0);
  s.g.keep('a', []);
  assert.equal(s.g.size(), 0);
});

test('a screen is untrusted: its message is held to fingers and numbers', async () => {
  const zoom = await load();
  assert.equal(zoom.readTouch({ type: 'tagent-proto-touch', phase: 'jump', fingers: [] }), null);
  assert.equal(zoom.readTouch({ type: 'tagent-proto-touch', phase: 'move' }), null);
  const read = zoom.readTouch({ type: 'tagent-proto-touch', phase: 'move', t: NaN, own: 'yes', live: [1, 'x'], fingers: [null, { id: 'x' }, ...Array.from({ length: 9 }, (_, id) => ({ id, x: 1e12, y: NaN }))] });
  assert.equal(read.fingers.length, 3, 'at most five items are read');
  assert.deepEqual(read.fingers[0], { id: 0, x: 100000, y: 0, cx: 0, cy: 0 });
  assert.deepEqual([read.t, read.own, read.live], [0, false, [1]]);
});

// The bridge against a fake document: what it reports for fingers, and the touch-action it sets.
function bridge() {
  const posted = [];
  const listeners = {};
  const on = (type, run) => { (listeners[type] = listeners[type] || []).push(run); };
  const root = { style: {}, scrollHeight: 2000, scrollWidth: 390, clientWidth: 390 };
  const parent = { postMessage: message => posted.push(message) };
  const window = { parent, innerWidth: 390, innerHeight: 844, scrollY: 0, addEventListener: (type, run) => on(`window:${type}`, run), getComputedStyle: () => ({ cursor: 'auto' }), scrollBy: () => {} };
  const context = vm.createContext({ window, document: { documentElement: root, addEventListener: on, querySelector: () => null }, requestAnimationFrame: () => {} });
  vm.runInContext(doc.BRIDGE, context);
  const fire = (type, event) => { for (const run of listeners[type] || []) run(event); };
  const tell = data => fire('window:message', { source: parent, data });
  const body = { nodeType: 1, tagName: 'DIV', closest: () => null, parentElement: null };
  const touch = id => ({ identifier: id, screenX: 10 * id, screenY: 20, clientX: 10, clientY: 20, target: body });
  const event = (changed, touches) => { const e = { changedTouches: changed, touches, target: body, timeStamp: 5, cancelable: true, prevented: false, preventDefault() { e.prevented = true; } }; return e; };
  return { posted: () => posted.filter(message => message.type === 'tagent-proto-touch'), fire, tell, root, touch, event };
}

test('the screen reports fingers only when told that zoom is on, and keeps from scrolling while zoomed or with two fingers', () => {
  const b = bridge();
  b.fire('touchstart', b.event([b.touch(1)], [b.touch(1)]));
  assert.equal(b.posted().length, 0, 'off until the page says so (tcli proto shot draws the same)');
  assert.equal(b.root.style.touchAction, undefined);
  b.tell({ type: 'tagent-proto-zoom', on: true, zoomed: false });
  assert.equal(b.root.style.touchAction, 'pan-x pan-y');
  const one = b.event([b.touch(1)], [b.touch(1)]);
  b.fire('touchstart', one);
  assert.equal(one.prevented, false);
  const two = b.event([b.touch(2)], [b.touch(1), b.touch(2)]);
  b.fire('touchstart', two);
  assert.equal(two.prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(b.posted()[1])), { type: 'tagent-proto-touch', phase: 'start', t: 5, fingers: [{ id: 2, x: 20, y: 20, cx: 10, cy: 20 }], live: [1, 2], own: false });
  b.tell({ type: 'tagent-proto-zoom', on: true, zoomed: true });
  assert.equal(b.root.style.touchAction, 'none');
  const move = b.event([b.touch(1)], [b.touch(1)]);
  b.fire('touchmove', move);
  assert.equal(move.prevented, true);
});
