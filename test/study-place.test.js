// The fixed place of the study bubble and its move (scripts/h5-shell/study-place.mjs; "The place of the bubble" in docs/design/study-spelling.md): the default place,
// the fractions to pixels and back, the clamp for a tall bubble and a narrow screen, the keyboard shrinking the free box without changing what is stored, a stored
// place that no longer fits, the reset. The real page is scripts/test-h5-study-place-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'study-place.mjs')).href);
const layout = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'study-layout.mjs')).href);
const AREA = { left: 0, top: 88, right: 390, bottom: 692 }; // 390 x 844 phone: under the header, above the bottom bar
const KEYBOARD = { left: 0, top: 88, right: 390, bottom: 420 }; // the on-screen keyboard open
const SHORT = { width: 322, height: 260 };
const TALL = { width: 322, height: 400 }; // a 15-letter word: two lines of slots and three rows of tiles
const inside = (area, box) => box.left >= area.left + 8 && box.top >= area.top + 8 && box.left + box.width <= area.right - 8 && box.top + box.height <= area.bottom - 8;

test('the default place: horizontally centred, against the top of the free box with an 8 px margin', async () => {
  const { placeOf, DEFAULT_PLACE } = await load();
  assert.deepEqual(DEFAULT_PLACE, { x: 0.5, y: 0 });
  const at = placeOf({ area: AREA, size: SHORT });
  assert.equal(at.left, (390 - 322) / 2, 'centred');
  assert.equal(at.top, 88 + 8, 'the top margin');
  assert.equal(at.width, 322);
  assert.deepEqual(placeOf({ area: AREA, size: SHORT, place: null }), at, 'no stored place is the default');
  assert.ok(inside(AREA, at));
});

test('the default place does not depend on the handle: placeOf takes no handle', async () => {
  const { placeOf } = await load();
  assert.deepEqual(placeOf({ area: AREA, size: SHORT, handle: { x: 370, y: 624 } }), placeOf({ area: AREA, size: SHORT, handle: { x: 20, y: 120 } }));
});

test('fractions to pixels and back: a place round-trips and stays inside the free box', async () => {
  const { placeOf, clampMove, rangeOf } = await load();
  const place = { x: 0.25, y: 0.6 };
  const at = placeOf({ area: AREA, size: SHORT, place });
  const range = rangeOf({ area: AREA, size: SHORT });
  assert.equal(at.left, 8 + 0.25 * range.rangeX);
  assert.equal(at.top, 96 + 0.6 * range.rangeY);
  const back = clampMove({ area: AREA, size: SHORT, left: at.left, top: at.top });
  assert.ok(Math.abs(back.x - 0.25) < 1e-9 && Math.abs(back.y - 0.6) < 1e-9, 'the same fractions come back');
  for (const x of [0, 0.5, 1]) for (const y of [0, 0.5, 1]) assert.ok(inside(AREA, placeOf({ area: AREA, size: SHORT, place: { x, y } })), `${x}, ${y}`);
});

test('a finger past the free box is clamped to its edge, with no snapping inside', async () => {
  const { clampMove } = await load();
  const out = clampMove({ area: AREA, size: SHORT, left: -300, top: 5000 });
  assert.deepEqual([out.x, out.y, out.left, out.top], [0, 1, 8, 692 - 8 - 260]);
  const mid = clampMove({ area: AREA, size: SHORT, left: 40, top: 200 });
  assert.equal(mid.left, 40, 'an ordinary position is kept as it is');
  assert.equal(mid.top, 200);
});

test('a tall bubble (a 15-letter word, about 400 px) still fits and stays inside, at every stored place', async () => {
  const { placeOf, clampMove } = await load();
  for (const y of [0, 0.5, 1]) assert.ok(inside(AREA, placeOf({ area: AREA, size: TALL, place: { x: 0.5, y } })), `y ${y}`);
  const low = placeOf({ area: AREA, size: TALL, place: { x: 0.5, y: 1 } });
  assert.equal(low.top + low.height, 692 - 8, 'a bubble kept at the bottom ends at the margin whatever its height');
  const moved = clampMove({ area: AREA, size: TALL, left: 20, top: 600 });
  assert.equal(moved.top, 692 - 8 - 400);
});

test('the keyboard open: the free box shrinks, the bubble is clamped above it, and the stored fractions are not changed', async () => {
  const { placeOf, parsePlace, placeText } = await load();
  const stored = parsePlace(placeText({ x: 0.3, y: 0.9 }));
  const before = placeOf({ area: AREA, size: SHORT, place: stored });
  const open = placeOf({ area: KEYBOARD, size: SHORT, place: stored });
  assert.ok(inside(KEYBOARD, open), `above the keyboard: ${JSON.stringify(open)}`);
  assert.ok(open.top + open.height <= 420 - 8);
  assert.ok(open.top < before.top, 'it moved up');
  assert.deepEqual(stored, { x: 0.3, y: 0.9 }, 'what is stored is untouched (only a drag writes it)');
  assert.deepEqual(placeOf({ area: AREA, size: SHORT, place: stored }), before, 'the keyboard closed: the stored place again');
});

test('a 320 px wide screen: the bubble is cut to the width and fills the free box', async () => {
  const { placeOf, fitSize } = await load();
  const area = { left: 0, top: 80, right: 320, bottom: 560 };
  const at = placeOf({ area, size: SHORT, place: { x: 0.9, y: 0 } });
  assert.equal(fitSize(SHORT, area).width, 304);
  assert.deepEqual([at.left, at.width], [8, 304], 'no room to move sideways: both margins are 8 px');
  assert.ok(inside(area, at));
});

test('a stored place out of range is clamped; damaged text is the default place', async () => {
  const { parsePlace, placeOf, placeText } = await load();
  assert.deepEqual(parsePlace('{"x":7,"y":-2}'), { x: 1, y: 0 });
  for (const bad of [null, undefined, '', 'nope', '[]', '{"x":"a","y":1}', '{"x":1}', '{"x":null,"y":0}', '42']) assert.equal(parsePlace(bad), null, String(bad));
  assert.equal(parsePlace(placeText({ x: 0.123456789, y: 1 })).x, 0.1235, 'four decimals are kept');
  const huge = placeOf({ area: AREA, size: SHORT, place: { x: 9, y: 9 } });
  assert.ok(inside(AREA, huge), 'never lost off screen');
  // A smaller screen than the one the place was made on: the same fractions, still inside.
  const small = { left: 0, top: 60, right: 320, bottom: 400 };
  assert.ok(inside(small, placeOf({ area: small, size: SHORT, place: { x: 1, y: 1 } })));
});

test('where a range is zero the fraction cannot be measured: the one kept stays', async () => {
  const { clampMove } = await load();
  const area = { left: 0, top: 80, right: 320, bottom: 560 };
  const out = clampMove({ area, size: SHORT, left: 100, top: 200, keep: { x: 0.2, y: 0.4 } });
  assert.equal(out.x, 0.2, 'no sideways range: the kept fraction');
  assert.ok(out.y >= 0 && out.y <= 1);
  assert.equal(out.left, 8);
});

test('the reset: no stored place gives the default place, and the double tap is two taps close in time and place', async () => {
  const { placeOf, isDoubleTap, PLACE } = await load();
  const moved = placeOf({ area: AREA, size: SHORT, place: { x: 0, y: 1 } });
  const reset = placeOf({ area: AREA, size: SHORT, place: null });
  assert.notDeepEqual(moved, reset);
  assert.equal(reset.top, 96);
  const first = { at: 1000, x: 100, y: 110 };
  assert.equal(isDoubleTap(null, first), false);
  assert.equal(isDoubleTap(first, { at: 1000 + PLACE.TAP_MS, x: 110, y: 112 }), true);
  assert.equal(isDoubleTap(first, { at: 1000 + PLACE.TAP_MS + 1, x: 100, y: 110 }), false, 'too slow');
  assert.equal(isDoubleTap(first, { at: 1100, x: 100 + PLACE.TAP_PX + 1, y: 110 }), false, 'too far apart');
});

test('the long press numbers and the controls that never start a move', async () => {
  const { PLACE, CONTROLS, PLACE_KEY } = await load();
  assert.deepEqual([PLACE.HOLD_MS, PLACE.SLOP, PLACE.LIFT_SCALE], [500, 6, 1.02]);
  assert.equal(PLACE_KEY, 'h5-study-place');
  assert.match(CONTROLS, /button/);
});

test('the layout file no longer places the bubble beside the handle (no tail, no placeBubble)', async () => {
  const layoutModule = await layout();
  assert.equal(layoutModule.placeBubble, undefined);
  assert.equal('TAIL' in layoutModule.BUBBLE, false);
  assert.equal(typeof layoutModule.placeChip, 'function', 'the chip keeps its place above the handle');
});

test('how a move starts: a mouse or a pen drags after 4 px with no hold, a finger keeps the 500 ms long press within 6 px', async () => {
  const { PLACE, isMousePointer, startOf, dragStarts, holdBroken, clampMove } = await load();
  assert.equal(PLACE.DRAG_PX, 4);
  assert.deepEqual([isMousePointer('mouse'), isMousePointer('pen'), isMousePointer('touch'), isMousePointer(''), isMousePointer(undefined)], [true, true, false, false, false]);
  assert.deepEqual(startOf('mouse'), { how: 'drag', distance: 4 });
  assert.deepEqual(startOf('pen'), { how: 'drag', distance: 4 });
  assert.deepEqual(startOf('touch'), { how: 'hold', ms: 500, slop: 6 }, 'a finger is exactly as before');
  // The mouse starts at 4 px of travel in any direction (the hypotenuse), not before.
  assert.equal(dragStarts('mouse', 3, 0), false);
  assert.equal(dragStarts('mouse', 0, -3.9), false);
  assert.equal(dragStarts('mouse', 4, 0), true);
  assert.equal(dragStarts('mouse', 3, 3), true, '4.24 px');
  assert.equal(dragStarts('pen', 0, 5), true);
  assert.equal(dragStarts('touch', 40, 40), false, 'a finger never starts by travel: it needs the hold');
  // The finger's hold is broken by wandering more than 6 px; the mouse has no hold to break.
  assert.equal(holdBroken('touch', 6, 0), false);
  assert.equal(holdBroken('touch', 4, 5), true);
  assert.equal(holdBroken('mouse', 50, 50), false);
  // The clamp is the existing one: a drag past the free box ends at its edge.
  const out = clampMove({ area: AREA, size: SHORT, left: 9000, top: -9000 });
  assert.deepEqual([out.x, out.y, out.left, out.top], [1, 0, 390 - 8 - 322, 96]);
});
