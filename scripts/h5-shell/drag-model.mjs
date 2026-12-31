// The decisions of the phone's three surfaces that follow the finger besides the bottom sheets ("Follow the finger" in docs/design/page-motion.md):
// the Sessions drawer (dragged open from the left edge, dragged closed, caught while it moves), the T-Attention calendar (a sideways swipe that the grid
// follows and that settles on the next or previous period) and the image viewer (a pull down that closes it). Pure functions, so the numbers are
// tested without a browser (test/phone-follow.test.js); DrawerGestures.jsx, CalendarPager.jsx and ImageViewer.jsx do the touching. They build on the
// numbers of a sheet (sheet-drag.mjs): the same slop, the same quarter-of-the-size distance and the same flick speed, so every surface lets go alike.
import { SHEET_DRAG, closeDistance } from './sheet-drag.mjs';

// ---- The left edge: a swipe that opens the Sessions drawer ----
// The gesture starts a little inside the edge: the first `from` px belong to the system (iOS Safari's back swipe, Android's gesture navigation), and
// the strip ends at `to` so the terminal keeps its own touches. A touch that starts in the strip and goes mostly right opens the drawer.
export const EDGE = { from: 24, to: 64 };
// In the Android app with "Left edge opens the task list" on (docs/design/android-edge-drawer.md) the edge is the page's: the strip starts at 0.
export const inEdge = (x, app = false) => x >= (app ? 0 : EDGE.from) && x <= EDGE.to;

// What a move of the finger from the start of a touch in the edge strip is: 'drawer' (right, more than up or down), 'native' (anything else: the page
// or the terminal keeps the touch) or null (too early to say).
export function claimEdge({ dx = 0, dy = 0, slop = SHEET_DRAG.slop }) {
  if (Math.abs(dx) < slop && Math.abs(dy) < slop) return null;
  return dx > 0 && Math.abs(dx) > Math.abs(dy) ? 'drawer' : 'native';
}

// ---- The swipe on the session's content ----
// A swipe to the right that starts on the terminal, the conversation or the notebook's cells, right of the strip ("The swipe on the page's content" in
// docs/design/page-navigation.md; the owner's decision, 2026-12-31). The person scrolls and reads there, so the claim is stricter than in the strip: the
// move goes right and at least `ratio` times as far sideways as up or down. It is decided at the same moment as the strip's (the first `slop` px).
export const CONTENT_SWIPE = { ratio: 2 };
export const rightOfEdge = x => x > EDGE.to;
export function claimContent({ dx = 0, dy = 0, slop = SHEET_DRAG.slop }) {
  if (Math.abs(dx) < slop && Math.abs(dy) < slop) return null;
  return dx > 0 && dx >= CONTENT_SWIPE.ratio * Math.abs(dy) ? 'drawer' : 'native';
}

// ---- The drawer ----
// `offset`: how far the drawer is from its open place, in px to the left (0: open, `size`: gone). The finger moves it 1:1 and never past either end.
export const drawerOffset = (start, toward, size) => Math.min(Math.max(0, size), Math.max(0, start + toward));

// What a let-go does: 'open' or 'close'. `origin` says where the gesture began: 'open' (a drawer that was open, or caught moving: past a quarter of its
// width it closes) or 'closed' (pulled out from the edge: past a quarter of its width it opens). `velocity`: px/ms toward closing (negative: toward open).
export function releaseDrawer({ offset, size, velocity = 0, origin = 'open' }) {
  const shown = size - offset;
  if (velocity >= SHEET_DRAG.flick && offset >= SHEET_DRAG.flickMinPx) return 'close'; // a quick move toward closing that has moved it a little
  if (velocity <= -SHEET_DRAG.flick && shown >= SHEET_DRAG.flickMinPx) return 'open'; // and one toward opening
  if (origin === 'open') return offset >= closeDistance(size) ? 'close' : 'open';
  return shown >= closeDistance(size) ? 'open' : 'close';
}

// ---- The app's Back gesture from the left edge ----
// Where the drawer is while the Android app drives it: the finger's place `x` (CSS px from the page's left edge) is how much of it shows, so it follows
// the finger 1:1; without one the system's `progress` (0 to 1, not 1:1 with the finger) says the share. Returns the `offset` of `drawerOffset`.
export function appOffset({ x, progress = 0, size }) {
  const shown = Number.isFinite(x) && x > 0 ? x : progress * size;
  return drawerOffset(size, -shown, size);
}

// ---- A transform that is on its way ----
// The horizontal move of a computed CSS transform ('none', 'matrix(a, b, c, d, tx, ty)', 'matrix3d(...)'), as `translateYOf` reads the vertical one.
export function translateXOf(transform) {
  if (!transform || transform === 'none') return 0;
  const match = /^matrix(3d)?\((.+)\)$/.exec(String(transform).trim());
  if (!match) return 0;
  const values = match[2].split(',').map(value => parseFloat(value));
  const x = match[1] ? values[12] : values[4];
  return Number.isFinite(x) ? x : 0;
}

// The picture's place from its computed transform (the viewer's `translate(x, y) scale(s)` around its centre), so a finger can take over a zoom that
// is still animating: { s, x, y }; FIT for 'none' or something that is not a matrix.
export function viewOfTransform(transform) {
  const fit = { s: 1, x: 0, y: 0 };
  if (!transform || transform === 'none') return fit;
  const match = /^matrix(3d)?\((.+)\)$/.exec(String(transform).trim());
  if (!match) return fit;
  const values = match[2].split(',').map(value => parseFloat(value));
  const [s, x, y] = match[1] ? [values[0], values[12], values[13]] : [values[0], values[4], values[5]];
  return Number.isFinite(s) && Number.isFinite(x) && Number.isFinite(y) && s > 0 ? { s, x, y } : fit;
}

// ---- The calendar: a sideways swipe on the grid ----
export const PAGER = {
  share: 0.2, // a drag past this share of the grid's width turns the page when let go...
  minPx: 40, // ...but never less than this...
  maxPx: 120, // ...nor more than this
  fade: 0.5, // how much of its opacity the grid loses while it is dragged a whole width
  out: 150, // ms the grid takes to leave the rest of the way
  settle: 200, // ms it takes to come in, or to spring back
};

// What a move is: 'pager' (sideways, more than up or down), 'native' (the grid scrolls, or a block is lifted) or null (too early). A finger that
// catches the grid while it moves (`held`) is the grid's at once when it goes sideways.
export function claimPager({ dx = 0, dy = 0, slop = SHEET_DRAG.slop }) {
  if (Math.abs(dx) < slop && Math.abs(dy) < slop) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'pager' : 'native';
}

// The share of its opacity the grid keeps at `offset` px from its place.
export const pagerOpacity = (offset, width) => 1 - PAGER.fade * Math.min(1, Math.abs(offset) / Math.max(1, width));

// What a let-go does with the grid `dx` px from its place (positive: to the right): 'previous' (a swipe to the right shows the period before),
// 'next' or 'stay'. `velocity`: px/ms, positive to the right.
export function releasePager({ dx, width, velocity = 0 }) {
  const distance = Math.max(PAGER.minPx, Math.min(PAGER.maxPx, width * PAGER.share));
  if (Math.abs(velocity) >= SHEET_DRAG.flick && Math.abs(dx) >= SHEET_DRAG.flickMinPx && Math.sign(velocity) === Math.sign(dx)) return dx > 0 ? 'previous' : 'next';
  if (Math.abs(velocity) >= SHEET_DRAG.flick && Math.sign(velocity) !== Math.sign(dx)) return 'stay'; // a quick move back keeps the page
  if (Math.abs(dx) >= distance) return dx > 0 ? 'previous' : 'next';
  return 'stay';
}

// ---- The image viewer: a pull down at the fit size ----
// What a move of one finger at the fit size is: 'pull' (down, more than sideways: the picture follows and may close), 'native' (the rest: a sideways
// swipe steps to the next picture on let-go as before, up does nothing) or null (too early).
export function claimPull({ dx = 0, dy = 0, slop = SHEET_DRAG.slop }) {
  if (Math.abs(dx) < slop && Math.abs(dy) < slop) return null;
  return dy > 0 && dy > Math.abs(dx) ? 'pull' : 'native';
}

// How far the black behind the picture has faded after a pull of `dy` px on a stage `height` px tall (0: not at all, 1: gone): at half the height it
// is gone.
export const pullFade = (dy, height) => Math.min(1, Math.max(0, dy) / Math.max(1, height * 0.5));
