// Where the pins of the comments are drawn (scripts/h5-shell/prototype-pins.mjs; "Where a pin is drawn" in docs/design/prototypes.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'prototype-pins.mjs')).href);
const FRAME = { width: 390, height: 844 };
const META = { scrollY: 100, height: 1688, width: 390, viewHeight: 844 };

test('what a screen says is read with care', async () => {
  const pins = await load();
  const places = pins.readPlaces({ places: [{ id: 'c1', state: 'on', x: 5, y: 6, dir: 'up' }, { id: 'c2', state: 'out', x: 1, y: 2, dir: 'sideways' }, { id: 'c3', state: 'gone', x: 'a' }, { id: 'c4', state: 'on', x: Infinity, y: 0 }, { id: 5, state: 'on' }, null, { id: 'c6', state: 'odd' }] });
  assert.deepEqual([...places], [['c1', { state: 'on', x: 5, y: 6, dir: '' }], ['c2', { state: 'out', x: 1, y: 2, dir: 'down' }], ['c3', { state: 'gone' }]]);
  assert.equal(pins.readPlaces({ places: 'no' }), null);
  assert.equal(pins.anchorOf({ path: 'a{}' }), null);
  assert.equal(pins.anchorOf({ tag: 'p', ox: 0, oy: 0 }).tag, 'p');
});

test('a comment without an anchor is drawn by its fractions as before; one with an anchor by its element, uncertain by the fractions', async () => {
  const pins = await load();
  const at = (comment, places = []) => pins.placeOfPin(comment, { meta: META, places: new Map(places), frame: FRAME });
  const old = { id: 'c1', x: 0.5, y: 0.25 };
  assert.deepEqual(at(old), { state: 'on', left: 195, top: 322, dir: '' });
  assert.equal(at({ ...old, y: 0.9 }), null, 'scrolled out of the screen');
  const anchored = { ...old, anchor: {} };
  assert.equal(at(anchored), null, 'not drawn before the screen has answered');
  assert.deepEqual(at(anchored, [['c1', { state: 'on', x: 7, y: 8, dir: '' }]]), { state: 'on', left: 7, top: 8, dir: '' });
  assert.deepEqual(at(anchored, [['c1', { state: 'out', x: 7, y: 0, dir: 'up' }]]), { state: 'out', left: 7, top: 0, dir: 'up' });
  for (const state of ['gone', 'hidden']) assert.deepEqual(at(anchored, [['c1', { state }]]), { state, left: 195, top: 322, dir: '' });
});

test('pins on one place fan out, stay in the frame, and one alone does not move', async () => {
  const pins = await load();
  const scale = 0.5;
  const spread = list => pins.fanOut(list, scale, FRAME).map(pin => ({ x: pin.left * scale + pin.dx, y: pin.top * scale + pin.dy, dx: pin.dx, dy: pin.dy }));
  const many = spread(Array.from({ length: 12 }, () => ({ state: 'on', left: 10, top: 10, dir: '' })));
  assert.deepEqual([many[0].dx, many[0].dy], [0, 0]);
  for (let i = 0; i < many.length; i += 1) for (let j = 0; j < i; j += 1) assert.ok(Math.hypot(many[i].x - many[j].x, many[i].y - many[j].y) >= 29, `${i} and ${j} lie on each other`);
  assert.ok(many.slice(1).every(pin => pin.x >= 14 && pin.y >= 14 && pin.x <= 181));
  assert.deepEqual(spread([{ state: 'on', left: 10, top: 10, dir: '' }, { state: 'on', left: 200, top: 10, dir: '' }]).map(pin => [pin.dx, pin.dy]), [[0, 0], [0, 0]]);
  // Arrows are inside the edge, next to each other along it.
  const arrows = spread([{ state: 'out', left: 200, top: 0, dir: 'up' }, { state: 'out', left: 200, top: 0, dir: 'up' }]);
  assert.deepEqual(arrows.map(pin => pin.y), [18, 18]);
  assert.equal(arrows[1].x - arrows[0].x, 32);
});

test('the store: cleared once, and the uncertain comments by id', async () => {
  const pins = await load();
  const store = pins.createPinStore();
  let told = 0;
  const stop = store.subscribe(() => { told += 1; });
  store.clear();
  assert.equal(told, 0);
  store.places(new Map([['c1', { state: 'gone' }], ['c2', { state: 'on', x: 0, y: 0 }], ['c3', { state: 'hidden' }]]));
  assert.equal(store.uncertain(), 'c1 c3');
  store.meta(META);
  store.clear();
  assert.deepEqual([told, store.get().meta, store.uncertain()], [3, null, '']);
  stop();
});
