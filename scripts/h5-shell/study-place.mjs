// The fixed place of the study bubble and its long-press move ("The place of the bubble" in docs/design/study-spelling.md). Pure: no React, no DOM
// (test/study-place.test.js). The bubble does not follow the mouse handle. Its default place is horizontally centred at the top of the free box (the visible
// terminal under the header, above the key row and the on-screen keyboard, with an 8 px margin). A long press on a quiet part of the bubble lifts it and a drag
// moves it; where it was let go is kept on this device as two FRACTIONS of the range the bubble can move in (the free box less the bubble's own size), so a
// rotation, the keyboard and another height still give a sensible place, and the bubble is always inside the free box.

export const PLACE_KEY = 'h5-study-place'; // per device (public/js/local-keys.js): the bubble's top-left as { x, y }, each 0..1 of its range; absent is the default place
export const PLACE = Object.freeze({
  EDGE: 8, // the least gap between the bubble and the edge of the free box
  HOLD_MS: 500, // a press held this long, still within SLOP, lifts the bubble
  SLOP: 6, // px the finger may wander during the hold
  DRAG_PX: 4, // a mouse or a pen: the press moves the bubble once the pointer has travelled this far with the button held (no hold)
  TAP_MS: 350, TAP_PX: 24, // two taps on the header this close in time and place reset the place
  LIFT_SCALE: 1.02,
});
export const DEFAULT_PLACE = Object.freeze({ x: 0.5, y: 0 }); // centred, against the top

const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const unit = value => Math.max(0, Math.min(1, value));

// Reads the stored text: `{ x, y }` with both fractions in 0..1 (a value outside is clamped), or null (absent, damaged, not numbers: the default place).
export function parsePlace(text) {
  if (typeof text !== 'string' || !text) return null;
  let value = null;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const x = num(value.x);
  const y = num(value.y);
  if (x === null || y === null) return null;
  return { x: unit(x), y: unit(y) };
}
export const placeText = place => JSON.stringify({ x: Math.round(unit(place.x) * 1e4) / 1e4, y: Math.round(unit(place.y) * 1e4) / 1e4 });

// The free box: `area` (the visible terminal above the bottom bar and the on-screen keyboard) less the margin.
export function freeBox(area) {
  const left = area.left + PLACE.EDGE;
  const top = area.top + PLACE.EDGE;
  return { left, top, right: Math.max(left, area.right - PLACE.EDGE), bottom: Math.max(top, area.bottom - PLACE.EDGE) };
}

// The size the bubble gets: its width and height, cut to the free box (a 320 px wide screen gives a bubble of 304 px).
export function fitSize(size, area) {
  const box = freeBox(area);
  return { width: Math.min(size.width, box.right - box.left), height: Math.min(size.height, box.bottom - box.top) };
}

// How far the bubble's top-left can go inside the free box: { box, fit, rangeX, rangeY } (never negative).
export function rangeOf({ area, size }) {
  const box = freeBox(area);
  const fit = fitSize(size, area);
  return { box, fit, rangeX: Math.max(0, box.right - box.left - fit.width), rangeY: Math.max(0, box.bottom - box.top - fit.height) };
}

// The fractions to pixels: the bubble's { left, top, width, height } for `place` (null = the default place). The result is always inside the free box.
export function placeOf({ area, size, place = null }) {
  const { box, fit, rangeX, rangeY } = rangeOf({ area, size });
  const at = place || DEFAULT_PLACE;
  return { left: box.left + unit(at.x) * rangeX, top: box.top + unit(at.y) * rangeY, width: fit.width, height: fit.height };
}

// A point of the finger (the bubble's wanted top-left, in px) to a place inside the free box: { left, top } clamped, and the fractions that give it back.
// Where a range is 0 (a bubble as wide as the box) the fraction is the one `keep` had (the default when none): there is nothing to measure.
export function clampMove({ area, size, left, top, keep = null }) {
  const { box, rangeX, rangeY } = rangeOf({ area, size });
  const base = keep || DEFAULT_PLACE;
  const x = rangeX > 0 ? unit((left - box.left) / rangeX) : base.x;
  const y = rangeY > 0 ? unit((top - box.top) / rangeY) : base.y;
  return { x, y, left: box.left + (rangeX > 0 ? x * rangeX : 0), top: box.top + (rangeY > 0 ? y * rangeY : 0) };
}

// Two taps on the header close enough in time and in place: the reset gesture. `before` { at, x, y } the first tap or null, `now` the second.
export const isDoubleTap = (before, now) => Boolean(before) && now.at - before.at <= PLACE.TAP_MS && Math.hypot(now.x - before.x, now.y - before.y) <= PLACE.TAP_PX;

// How a move starts ("The place of the bubble" in docs/design/study-spelling.md). A mouse or a pen (a pointer that can drag with a button held) moves the bubble as soon as it has
// travelled PLACE.DRAG_PX; a finger (touch, and any other pointer) keeps the long press: held PLACE.HOLD_MS within PLACE.SLOP.
export const isMousePointer = type => type === 'mouse' || type === 'pen';
export const startOf = type => (isMousePointer(type) ? { how: 'drag', distance: PLACE.DRAG_PX } : { how: 'hold', ms: PLACE.HOLD_MS, slop: PLACE.SLOP });
export const dragStarts = (type, dx, dy) => isMousePointer(type) && Math.hypot(dx, dy) >= PLACE.DRAG_PX;
export const holdBroken = (type, dx, dy) => !isMousePointer(type) && Math.hypot(dx, dy) > PLACE.SLOP;

// A press on these never starts a move: a normal tap works there.
export const CONTROLS = 'button, a, input, select, textarea, [role="button"], [data-no-move]';
