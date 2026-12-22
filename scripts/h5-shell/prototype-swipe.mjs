// The decisions of the swipe between screens of a prototype ("Swipe between screens" in docs/design/prototypes.md), as pure functions so the numbers are tested
// without a browser (test/prototype-swipe.test.js); PrototypeSwipe.jsx does the touching. A swipe to the left shows the next screen, a swipe to the right the
// previous one, in the order of the screen chips. The frame follows the finger and lets go by the numbers of a sheet (sheet-drag.mjs), so every surface
// of the phone lets go alike.
import doc from '../../lib/prototype-doc.js';
import { SHEET_DRAG, closeDistance } from './sheet-drag.mjs';

// The claim of a touch: the bridge of the screen (lib/prototype-doc.js) uses the same numbers for a touch inside the screen.
export const { SWIPE } = doc;
export const RUBBER = { share: 0.3, max: 40 }; // past the first or last screen the frame moves this share of the finger, never more than `max` px
export const OUT = { shift: 30, ms: 90 }; // the frame that goes: it slides this far on (MD2 shared axis X: 30) and fades, in this time (MD2: leaving is quick)

// What a move of the finger from the start of a touch is: 'swipe' (more sideways than up or down), 'native' (anything else stays with the page) or null
// (too early to say).
export function claimSwipe({ dx = 0, dy = 0, slop = SWIPE.slop }) {
  if (Math.abs(dx) < slop && Math.abs(dy) < slop) return null;
  return Math.abs(dx) > SWIPE.ratio * Math.abs(dy) ? 'swipe' : 'native';
}

// The id of the screen `step` places from `current` (-1: the one before, 1: the next), or null at an end or when `current` is not one of the screens.
export function neighbourOf(screens, current, step) {
  if (!Array.isArray(screens)) return null;
  const at = screens.findIndex(screen => screen.id === current);
  if (at < 0) return null;
  const next = screens[at + step];
  return next ? next.id : null;
}

// Where the frame is while the finger has moved `dx` px (positive: to the right): 1:1 where there is a screen to go to, a rubber band (a part of the
// move, at most RUBBER.max) where there is none.
export function swipeOffset(dx, { hasPrevious = false, hasNext = false } = {}) {
  const free = dx > 0 ? hasPrevious : hasNext;
  if (free || !dx) return dx || 0;
  return Math.sign(dx) * Math.min(RUBBER.max, Math.abs(dx) * RUBBER.share);
}

// What a let-go does: 'next', 'previous' or 'stay'. `width`: the frame's width on screen in px; `velocity`: px/ms, positive to the right. Past a quarter of the
// width (40 to 160 px), or a flick that has moved it a little, it goes; a quick move back keeps the screen; nothing goes where there is no neighbour.
export function releaseSwipe({ dx = 0, width = 0, velocity = 0, hasPrevious = false, hasNext = false }) {
  if (!dx) return 'stay';
  const want = dx > 0 ? 'previous' : 'next';
  if (want === 'previous' ? !hasPrevious : !hasNext) return 'stay';
  const quick = Math.abs(velocity) >= SHEET_DRAG.flick;
  if (quick && Math.sign(velocity) !== Math.sign(dx)) return 'stay';
  if (quick && Math.abs(dx) >= SHEET_DRAG.flickMinPx) return want;
  return Math.abs(dx) >= closeDistance(width) ? want : 'stay';
}

// The screen step of a key: Left (-1) and Right (1) without Alt, Ctrl, Meta or Shift; 0 for anything else.
export function keyStep(event) {
  if (!event || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  return event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
}

// Where the swipe is on: the viewer shows one screen of at least two, and nothing else owns the touch (comment mode places a pin with a tap, the overview and
// the compare view are other pages, and the compare slider's divider owns the sideways drag).
export const swipeAllowed = ({ commenting = false, overview = false, comparing = false, screens = 0, shown = true }) => Boolean(shown) && !commenting && !overview && !comparing && screens > 1;

// What a screen's `tagent-proto-swipe` message says, or null: { phase: 'start' | 'move' | 'end' | 'cancel', dx, velocity } with finite numbers (a screen is
// untrusted: the move is held to a few thousand px and the speed to a few px/ms).
const PHASES = new Set(['start', 'move', 'end', 'cancel']);
export function readSwipe(data) {
  if (!data || typeof data !== 'object' || data.type !== 'tagent-proto-swipe' || !PHASES.has(data.phase)) return null;
  const clamp = (value, limit) => (Number.isFinite(value) ? Math.max(-limit, Math.min(limit, value)) : 0);
  return { phase: data.phase, dx: clamp(data.dx, 4000), velocity: clamp(data.velocity, 20) };
}
// What a screen's `tagent-proto-key` message says: the step (-1, 1) or 0.
export const readKey = data => (data && typeof data === 'object' && data.type === 'tagent-proto-key' ? keyStep({ key: data.key }) : 0);

// Is the target of a key (or a touch) in something that uses Left and Right itself: a field, a slider, a menu?
export function usesArrows(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName)) return true;
  return Boolean(el.closest && el.closest('[role="slider"], [role="menu"], [role="listbox"], [role="tablist"], [role="textbox"], [role="combobox"], [role="tree"]'));
}
