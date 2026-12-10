// The mouse ball of the phone terminal ("Mouse ball" in docs/design/page-terminal-mouse-ball.md): the pure parts, no DOM and no React, so they are
// tested with node (test/mouse-ball-model.test.js). MouseBall.jsx (a chunk of its own, screen-mouse-ball.jsx) draws the ball and the cursor and
// drives the terminal with them. The ball comes out of the mouse handle when it is slid toward the inside; a vertical drag on the handle turns its wheel.
// Rects are { left, top, right, bottom } in CSS px of the viewport; points are { x, y }.

export const BALL_SIZE = 52; // the ball's diameter
export const AXIS_SLOP = 10; // px a finger on the mouse handle travels before its axis is decided (scroll or mouse)
export const DETACH = 40; // px of travel toward the inside at which the stretched handle lets go and becomes the ball
export const TAIL_WIDTH = 20; // the widest the stretched tail gets
export const GLIDE_MS = 220; // the ball's glide back into the handle
export const OFFSET = 46; // the cursor is this far left of and above the ball's centre, so the finger never covers it
// The edge rule (the user, 2026-12-10, after the fv floating ball: the cursor reaches the right and bottom edges before the finger does): the cursor
// is on the right (bottom) edge while the ball's centre is still EDGE_MARGIN px short of it; over the band before that it moves EDGE_GAIN times as
// fast as the ball; an area narrower (shorter) than EDGE_SPAN shrinks the margin with it, so every column and row stays reachable.
export const EDGE_MARGIN = 36;
export const EDGE_GAIN = 2;
export const EDGE_SPAN = 240;
export const DWELL_MS = 600; // a ball kept still this long presses the left button
export const DWELL_SLOP = 6; // px the finger may move while the ball counts as still
export const SCROLL_ZONE = 24; // px from the top or bottom edge where a held button scrolls the terminal
export const SCROLL_MIN = 4; // lines per second at the inner edge of the zone
export const SCROLL_MAX = 40; // lines per second at the very edge

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
// The band of the edge rule for an area `span` px across: the margin, and where the band starts (distances from the far edge).
function edgeBand(span) {
  const margin = EDGE_MARGIN * clamp(span / EDGE_SPAN, 0, 1);
  return { margin, start: margin + (margin + OFFSET) / (EDGE_GAIN - 1) };
}

// The cursor's offset along one axis (the cursor is the ball's centre minus it) with the ball's centre `d` px before the far edge of an area `span`
// px across: OFFSET away from the band; inside it, smaller by (EDGE_GAIN - 1) px for every px closer (it passes 0 and changes side), so the cursor
// reaches the edge when d is the margin; closer than that, the cursor stays on the edge. Continuous, and the cursor never moves back.
export function edgeOffset(d, span) {
  const { margin, start } = edgeBand(span);
  if (d >= start) return OFFSET;
  if (d >= margin) return OFFSET - (EDGE_GAIN - 1) * (start - d);
  return -d;
}

// How much of the band is still ahead (1 outside it, 0 from the margin on): the share of a grab offset that the ball keeps near the far edge.
const edgeShare = (d, span) => {
  const { margin, start } = edgeBand(span);
  return clamp((d - margin) / (start - margin), 0, 1);
};

// The visible part of two rects (the terminal box and the visual viewport, or that and the xterm screen); null when they do not overlap.
export function intersect(a, b) {
  const box = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  return box.right > box.left && box.bottom > box.top ? box : null;
}

// The axis of a one-finger drag on the mouse handle, from its travel (dx, dy) since the touch: null while it is shorter than AXIS_SLOP, then
// 'mouse' for a slide more sideways than up or down, to either side (the ball comes out), 'scroll' for a drag at least as much up or down as sideways
// (the handle turns its wheel and scrolls the terminal). The caller keeps the first answer that is not null until the lift: a drag that started
// vertical stays a scroll and never becomes the mouse. The side of a 'mouse' slide is its dx (`slideSide`).
export function handleAxis(dx, dy) {
  if (Math.hypot(dx, dy) < AXIS_SLOP) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'mouse' : 'scroll';
}
// The side a slide goes to: 'left' or 'right'.
export const slideSide = dx => (dx < 0 ? 'left' : 'right');
const toward = side => (side === 'right' ? 1 : -1);

// How far the handle is stretched (0 to 1) for the finger at `finger` after a touch at `start`: the travel toward `side` (the side of the slide,
// 'left' or 'right') over DETACH px. At 1 it lets go and is the ball. A finger back the other way is 0.
export function stretchProgress(start, finger, side = 'left') {
  return clamp(((finger.x - start.x) * toward(side)) / DETACH, 0, 1);
}

// Where the stretch hangs on the handle: the disc's centre x, at the touch's height kept inside the disc (`bar`: the disc's rect; a touch beside the
// disc, in the box around it, stretches from its nearest end).
export function barAnchor(bar, y) {
  return { x: (bar.left + bar.right) / 2, y: clamp(y, bar.top, bar.bottom) };
}

// The stretched handle at `progress` (stretchProgress): a head under the finger (never behind the handle: not right of it for a slide to the left,
// not left of it for a slide to the right, `side`) that grows from the disc's width (`from`) to the ball (`size`, `scale` of the 52px ball), and a tail
// from `root` (barAnchor) to the head, as wide as the head up to TAIL_WIDTH.
export function stretchShape(root, finger, progress, side = 'left', from = HANDLE.width) {
  const p = clamp(progress, 0, 1);
  const size = from + (BALL_SIZE - from) * p;
  const head = { x: side === 'right' ? Math.max(finger.x, root.x) : Math.min(finger.x, root.x), y: finger.y };
  return { head, size, scale: size / BALL_SIZE, tail: { x1: root.x, y1: root.y, x2: head.x, y2: head.y, width: Math.min(size, TAIL_WIDTH) } };
}

// Where the ball glides back to at the lift: the middle of the handle's disc (`bar`: its rect), kept inside the visible terminal `area` (a disc
// under the on-screen keyboard is not followed out of sight).
export function glideTarget(bar, area) {
  return { x: clamp((bar.left + bar.right) / 2, area.left, area.right), y: clamp((bar.top + bar.bottom) / 2, area.top, area.bottom) };
}

// The ball's centre for the finger at `finger`: it keeps the place where it was grabbed (`grab`: the ball's centre minus the finger at the touch),
// except in the edge rule's band before the right and bottom edges, where that grab offset shrinks to nothing at the margin (relative to how much of
// the band was ahead at the touch, `start`: the finger then), so a ball grabbed on its right side still brings the cursor to the last column. The
// centre stays inside `area`. (Out of the handle the ball is under the finger: no grab.)
export function ballFor(finger, grab, start, area) {
  // A touch that began within the margin (nothing of the band ahead) keeps its grab: the cursor is on the edge there either way.
  const scale = (now, then) => (then > 0 ? Math.min(1, now / then) : 1);
  const w = area.right - area.left;
  const h = area.bottom - area.top;
  const gx = scale(edgeShare(area.right - finger.x, w), edgeShare(area.right - start.x, w));
  const gy = scale(edgeShare(area.bottom - finger.y, h), edgeShare(area.bottom - start.y, h));
  return { x: clamp(finger.x + grab.x * gx, area.left, area.right), y: clamp(finger.y + grab.y * gy, area.top, area.bottom) };
}

// How far the cursor is from the ball's centre: OFFSET left and up, by the edge rule (edgeOffset) before the right edge (sideways) and the bottom edge
// (upward) of `area`, so the cursor reaches the last column and the last row while the finger is still EDGE_MARGIN px short of them.
export function cursorOffset(ball, area) {
  return { x: edgeOffset(area.right - ball.x, area.right - area.left), y: edgeOffset(area.bottom - ball.y, area.bottom - area.top) };
}

// A point kept inside `bounds` (the visible cells of the terminal), its right and bottom edges excluded.
export function insideCells(point, bounds) {
  return { x: clamp(point.x, bounds.left, bounds.right - 0.5), y: clamp(point.y, bounds.top, bounds.bottom - 0.5) };
}
// The cursor (the centre of its plus, the mouse position) for the ball at `ball`, kept inside `bounds` (the visible cells of the terminal).
export function cursorFor(ball, area, bounds = area) {
  const offset = cursorOffset(ball, area);
  return insideCells({ x: ball.x - offset.x, y: ball.y - offset.y }, bounds);
}

// The mouse pointer the ball shows (the classic arrow, since 2026-12-10; a plus before, which the Android app's own cursor still is; 3/4 of its first size
// of 11.7 x 18px since the user's "smaller", 2026-12-10, the outline scaled with it): its tip is the
// mouse position (the origin of the path), its body goes down and to the right of the tip, `width` x `height` px, in a dark outline `outline` px wide
// around it. Near the right or bottom edge of the visible terminal the body would be cut off, so it is mirrored there (pointerFlip): the tip stays
// exactly where the mouse is.
export const POINTER = Object.freeze({ path: 'M0 0V12L3.075 9.225L5.175 13.5L6.975 12.675L4.95 8.475H8.775Z', width: 8.775, height: 13.5, outline: 1.125 });
// Which way the pointer is mirrored with its tip at `tip` in `area` (the visible terminal): { x, y }, true when the body would pass the right (bottom)
// edge. An area too small for the body in either direction is left as it is.
export function pointerFlip(tip, area) {
  const reachX = POINTER.width + POINTER.outline;
  const reachY = POINTER.height + POINTER.outline;
  return {
    x: tip.x + reachX > area.right && tip.x - reachX >= area.left,
    y: tip.y + reachY > area.bottom && tip.y - reachY >= area.top,
  };
}

// The cell under a point of the xterm screen (`screen`: its bounding box, which includes the 4px inset, a sideways offset and the keyboard
// shift), as a column boundary (0 to cols: the edge between two cells nearest to the point, as a mouse selection counts it) and a buffer row
// (the screen row plus `viewportY`, the first buffer line shown). Points outside the screen count as its nearest cell.
export function cellFromPoint(point, screen, cols, rows, viewportY = 0) {
  const width = (screen.right - screen.left) / cols;
  const height = (screen.bottom - screen.top) / rows;
  const col = clamp(Math.round((point.x - screen.left) / width), 0, cols);
  const row = clamp(Math.floor((point.y - screen.top) / height), 0, rows - 1);
  return { col, row: row + viewportY };
}

// The selection from the press point `a` to the cursor `b` (cells of cellFromPoint) in xterm's terms, `term.select(col, row, length)`: the
// buffer runs row after row, so a range over several rows (wrapped or not) is one start and a length. null when nothing is between them.
export function selectionRange(a, b, cols) {
  const at = cell => cell.row * cols + cell.col;
  const first = Math.min(at(a), at(b));
  const length = Math.abs(at(a) - at(b));
  if (!length) return null;
  return { col: first % cols, row: Math.floor(first / cols), length };
}

// The text of a selection, joined the way a person reads it ("Copy" in docs/design/page-terminal-mouse-ball.md). `rows`: one entry per buffer row
// of the selection, { text (the selected part of the row), wrapped (xterm soft-wrapped it onto the row before), full (the selection runs to the end
// of the row), length (the length of the whole row without its trailing blanks) }; `cols`: the terminal width. A soft-wrapped row continues the one
// before it as it is. A row that a program wrapped itself (Claude Code cuts its lines at the width) is one line again when the row before
// runs to the right edge (within HARD_WRAP_SLACK columns: a long word, a path or an address cut in the middle) or when the first word of this row
// would not have fitted after it (a break at a space): joined with one space, or with nothing after a cut word. A row that starts a list item, a
// quote, a heading or a table row, a blank row and a row after a short row are new lines.
export const HARD_WRAP_SLACK = 2;
const NEW_LINE_START = /^\s*([-*+\u2022>|#\u2502]|\d+[.)])(\s|$)/;
function continues(before, row, cols) {
  if (!before.full || !row.text.trim() || NEW_LINE_START.test(row.text)) return false;
  if (before.length >= cols - HARD_WRAP_SLACK) return 'cut';
  const word = /^\s*(\S+)/.exec(row.text)[1];
  return before.length + 1 + word.length > cols ? 'space' : false;
}
export function joinSelection(rows, cols) {
  let out = '';
  rows.forEach((row, index) => {
    if (!index) { out = row.text; return; }
    const before = rows[index - 1];
    if (row.wrapped) { out += row.text; return; }
    const how = continues(before, row, cols);
    if (how) {
      const glue = how === 'space' || /\s/.test(before.text.trim()) ? ' ' : '';
      out = out.replace(/\s+$/, '') + glue + row.text.replace(/^\s+/, '');
      return;
    }
    out += `\n${row.text}`;
  });
  return out;
}

// Scrolling while the button is down: lines per second for the cursor at height `y` inside `bounds`: negative (older lines) within SCROLL_ZONE px
// of the top edge, positive (newer) within it of the bottom edge, faster the nearer the edge (SCROLL_MIN to SCROLL_MAX); 0 elsewhere.
export function scrollSpeed(y, bounds) {
  const speed = distance => SCROLL_MIN + (SCROLL_MAX - SCROLL_MIN) * (1 - clamp(distance, 0, SCROLL_ZONE) / SCROLL_ZONE);
  const top = y - bounds.top;
  const bottom = bounds.bottom - y;
  if (top < SCROLL_ZONE && top <= bottom) return -speed(top);
  if (bottom < SCROLL_ZONE) return speed(bottom);
  return 0;
}

// The lines to scroll in one frame of `dt` ms at `speed` lines per second (scrollSpeed), with the fraction left from the frames before (`carry`):
// { lines (whole lines, signed), carry (the new fraction) }. A speed of 0 drops the fraction.
export function scrollStep(carry, speed, dt) {
  if (!speed) return { lines: 0, carry: 0 };
  const total = carry + (speed * dt) / 1000;
  const lines = Math.trunc(total);
  return { lines, carry: total - lines };
}

// Who gets the button ("Two modes" in docs/design/page-terminal-mouse-ball.md), decided once at the press and kept until the lift: 'program'
// when the program in the terminal turned mouse reporting on (xterm `term.modes.mouseTrackingMode`: 'x10', 'vt200', 'drag' or 'any'), so the
// press, the motion and the release go to the program and it selects and copies by itself; 'page' otherwise (the page's own selection and copy).
export function buttonMode(tracking) {
  return tracking && tracking !== 'none' ? 'program' : 'page';
}
// What the ball sends a program in mouse tracking mode `tracking` besides the press: the release (not in x10, which reports presses only),
// motion with the button held (drag and any), wheel steps for the edge scroll (not in x10) and, before the press, hover motion with no button
// (only any, mode 1003: the only mode in which xterm, like a real terminal, reports a mouse that moves without a button).
export function programReports(tracking) {
  return { release: tracking !== 'x10', motion: tracking === 'drag' || tracking === 'any', wheel: tracking !== 'x10', hover: tracking === 'any' };
}

// The dwell that presses the button, as a reducer over the touch and a clock (the time `t` of each event, in ms):
//   idle    no finger on the ball
//   waiting the finger is down and the ball counts how long it has been still (`since`, from the point x, y)
//   pressed the left button is down (from the dwell on, until the finger is lifted)
// Events: { type: 'down', x, y, t }, { type: 'move', x, y, t }, { type: 'tick', t }, { type: 'up' }, { type: 'cancel' }. A move of more than
// DWELL_SLOP px from where the wait began starts it again from there; a move after the button went down only selects.
export const DWELL_IDLE = Object.freeze({ phase: 'idle' });
export function dwellStep(state, event) {
  switch (event.type) {
    case 'down': return { phase: 'waiting', since: event.t, x: event.x, y: event.y };
    case 'tick':
      return state.phase === 'waiting' && event.t - state.since >= DWELL_MS ? { phase: 'pressed', since: event.t, x: state.x, y: state.y } : state;
    case 'move': {
      const now = dwellStep(state, { type: 'tick', t: event.t }); // a wait that is over presses first, from where the ball stood
      if (now.phase !== 'waiting') return now;
      return Math.hypot(event.x - now.x, event.y - now.y) > DWELL_SLOP ? { phase: 'waiting', since: event.t, x: event.x, y: event.y } : now;
    }
    case 'up':
    case 'cancel': return DWELL_IDLE;
    default: return state;
  }
}
// How full the ring around the ball is (0 to 1) at time `t`.
export function dwellProgress(state, t) {
  if (state.phase === 'pressed') return 1;
  return state.phase === 'waiting' ? clamp((t - state.since) / DWELL_MS, 0, 1) : 0;
}

// ── The mouse handle ("The mouse handle" in docs/design/page-terminal-mouse-ball.md) ──
// A disc of its own on the terminal, in the look of the Android app's former floating ball in its Wheel form (HANDLE_LOOK): a drag up or down turns it
// like a wheel (wheelContent and the rest of "Scrolling with the handle"; the disc stays where it is), a slide sideways to either side pulls the ball
// out of it (handleAxis, stretchProgress and stretchShape with the slide's `side`) and a long press picks it up to be moved anywhere in the visible
// terminal (the lift leaves it where the finger left it). Its place is kept per device as { x, y }: the disc's centre as fractions of the visible
// terminal's width and height (y null: the default height; the default x is 1, the right edge); the place is clamped to the area at every use, so it
// survives a resize, a rotation and the keyboard. The first version kept { edge: 'left' | 'right', y } (it snapped to an edge); parsePlace reads it.
export const HANDLE = Object.freeze({
  width: 32, height: 32, // the drawn disc at rest (1 CSS px is 1 dp: the 32 dp ball of the Android app)
  moveScale: 1.1, moveSize: 38, // the disc while it is moved: 1.1 times larger; moveSize: its width with the 2px primary ring, rounded up
  hitWidth: 44, hitHeight: 56, // the box that takes the touch (at least 44px in touch input), centred on the disc
  inset: 4, // the disc's least gap to the edge of the terminal's area (the browser's edge swipe stays free; the moved disc with its ring fits it too)
  reach: 20, // the disc's centre stays this far (its radius and the inset) from every edge of the area
  bottom: 68, // the default height: the centre this far above the bottom of the terminal (the box ends 40px above it, clear of the key row)
});
// The drawing of the disc, the numbers of the Android ball (BallLook.kt, removed with the ball in v2.241.0; "Look" in docs/design/page-terminal-mouse-ball.md),
// in CSS px from its centre. A capsule is a rounded rectangle { halfWidth, halfHeight, corner }. The colours are the theme's (`theme.mouseHandle`).
const WHEEL_SCALE = 0.95; // the wheel is 0.95 times the picture's size, so the ring clears it
const capsule = (halfWidth, halfHeight, corner) => Object.freeze({ halfWidth: halfWidth * WHEEL_SCALE, halfHeight: halfHeight * WHEEL_SCALE, corner: corner * WHEEL_SCALE });
const RIB_COUNT = 5;
const RIB_SPAN = 8.4 * WHEEL_SCALE;
export const HANDLE_LOOK = Object.freeze({
  radius: 16, band: 0.75, ring: 1.25, moveRing: 2, // the disc, the slate band between its rim and the ring's outer edge, the light ring, the move mode's ring (centred on the rim)
  // The wheel from the back to the front, each part in `fill`: 'outline' (dark), 'ring' (light) or 'wheel' (the body's slate).
  wheel: Object.freeze([
    { ...capsule(7.4, 4.6, 1.8), fill: 'outline' }, { ...capsule(6.5, 3.7, 0.9), fill: 'ring' }, // the axle tabs, left and right
    { ...capsule(5.8, 10.7, 3.6), fill: 'outline' }, { ...capsule(4.9, 9.8, 2.7), fill: 'ring' }, // the rim
    { ...capsule(3.75, 11.75, 2.2), fill: 'outline' }, { ...capsule(2.85, 10.85, 1.3), fill: 'wheel' }, // the body
  ]),
  body: capsule(2.85, 10.85, 1.3), // the wheel's body inside its outline: the ribs are clipped to it
  ribs: Object.freeze(Array.from({ length: RIB_COUNT }, (_, i) => -RIB_SPAN + (2 * RIB_SPAN * i) / (RIB_COUNT - 1))), // heights of the 5 ribs, downward positive
  ribWidth: 1.1 * WHEEL_SCALE, ribHalf: 1.85 * WHEEL_SCALE, // round-capped bars, in the outline colour
  // The light ring's radius (its middle) and its outer edge: the outer edge is `band` in from the rim, whatever the ring's width.
  get ringOuter() { return this.radius - this.band; },
  get ringMiddle() { return this.ringOuter - this.ring / 2; },
});
// The ribs of the wheel's body turn while the handle scrolls (the user, 2026-12-10: "the scroll wheel inside it should turn while it scrolls"). They are
// RIB_TOTAL ribs at equal angles around the wheel's axle, seen from the front: a rib's place is its position `u` in rib spacings from the middle (one
// spacing is a turn of 360 / RIB_TOTAL degrees). At rest the 5 ribs of HANDLE_LOOK.ribs are the ones with u from -2 to 2 and the others hide on the back
// half. Within the rest span the height is linear in u (so the rest ribs are exactly HANDLE_LOOK.ribs and a rib passes at an even speed); beyond it the
// height eases to the drum's side with the same slope (a quarter-sine, so the ribs slow down at the side as on a drum), and the rib thins and fades with
// the cosine of its angle, relative to the rest span's rim (1 inside it, 0 at the side, 90 degrees). Nothing is drawn on the back half.
export const RIB_TOTAL = 10;
const RIB_REST_HALF = (RIB_COUNT - 1) / 2; // the rest ribs have u from -2 to 2
const RIB_QUARTER = RIB_TOTAL / 4; // the side of the drum: 90 degrees, 2.5 spacings from the middle
const RIB_STEP = RIB_SPAN / RIB_REST_HALF; // the rest ribs' spacing in px
const RIB_EDGE = RIB_SPAN + (RIB_STEP * (RIB_QUARTER - RIB_REST_HALF) * 2) / Math.PI; // the height at the side, reached with the slope of the rest span at the join
// The height (downward positive) and the thickness / opacity factor (0 to 1; 0 is hidden) of the rib at the position `u` (spacings from the middle, from
// -RIB_TOTAL/2 up to but excluding RIB_TOTAL/2).
function ribAt(u) {
  const a = Math.abs(u);
  if (a >= RIB_QUARTER) return { y: 0, scale: 0 };
  if (a <= RIB_REST_HALF) return { y: u * RIB_STEP, scale: 1 };
  const side = (a - RIB_REST_HALF) / (RIB_QUARTER - RIB_REST_HALF); // 0 at the rest span's rim, 1 at the side
  const rim = Math.cos((RIB_REST_HALF * 2 * Math.PI) / RIB_TOTAL);
  return { y: Math.sign(u) * (RIB_SPAN + (RIB_EDGE - RIB_SPAN) * Math.sin((Math.PI / 2) * side)), scale: Math.max(0, Math.cos((a * 2 * Math.PI) / RIB_TOTAL) / rim) };
}
// The ribs when the wheel is turned by `turn` spacings (positive: the ribs move down, the way the surface of a wheel moves under a finger rolling it toward
// you): RIB_TOTAL entries { y, scale }, scale 0 for a rib on the back half. A whole `turn` is the rest layout (the same set of ribs, other ones in the places).
export function ribLayout(turn = 0) {
  return Array.from({ length: RIB_TOTAL }, (_, i) => {
    const u = ((((i - RIB_TOTAL / 2 + turn + RIB_TOTAL / 2) % RIB_TOTAL) + RIB_TOTAL) % RIB_TOTAL) - RIB_TOTAL / 2;
    return ribAt(u);
  });
}
// The turn (in spacings, from 0 up to but excluding RIB_TOTAL) after the scroll moved `distance` px (content px, positive: toward later lines): one spacing
// for every detent (WHEEL.detent px), so each tick goes with one rib passing.
export function turnAfter(turn, distance) {
  return ((((turn + distance / WHEEL.detent) % RIB_TOTAL) + RIB_TOTAL) % RIB_TOTAL);
}
export const RIB_SETTLE = Object.freeze({
  tau: 30, // ms: the ease back to the nearest rest layout (at most about 4 time constants, 120 ms, from half a spacing)
  within: 0.02, // spacings: this close it is on the rest layout
});
// The turn after `dtMs` of settling back to the nearest whole spacing (the rest layout, whichever ribs are in the places); 0 once it is there.
export function settleTurn(turn, dtMs) {
  const whole = Math.round(turn);
  const next = easeStep(turn, whole, dtMs, RIB_SETTLE.within, RIB_SETTLE.tau);
  return next === whole ? 0 : next;
}
export const HOLD_MS = 500; // a handle held still this long is picked up to be moved
export const HOLD_SLOP = 6; // px the finger may move while the handle counts as held still (as DWELL_SLOP)
export const DEFAULT_PLACE = Object.freeze({ x: 1, y: null });

// The stored place, read safely: { x, y } with x a number from 0 to 1 and y a number from 0 to 1 or null; the first version's { edge, y } (the
// edge 'left' is x 0, 'right' is x 1). Anything else is the default; a bad y alone keeps x and takes the default height, a bad x alone with a
// valid edge reads the edge.
export function parsePlace(text) {
  let value = null;
  try { value = typeof text === 'string' ? JSON.parse(text) : null; } catch { value = null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_PLACE;
  const unit = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  const x = unit(value.x) ? value.x : value.edge === 'left' ? 0 : value.edge === 'right' ? 1 : null;
  if (x === null) return DEFAULT_PLACE;
  return { x, y: unit(value.y) ? value.y : null };
}
export function serializePlace(place) {
  const round = n => Math.round(clamp(n, 0, 1) * 1000) / 1000;
  const number = n => typeof n === 'number' && Number.isFinite(n);
  return JSON.stringify({ x: number(place.x) ? round(place.x) : DEFAULT_PLACE.x, y: number(place.y) ? round(place.y) : null });
}
// A centre for a box of `w` x `h` kept inside `area` (in a terminal too small for it: its middle).
export function clampCentre(point, area, w, h) {
  const fit = (value, low, high) => (high < low ? (low + high) / 2 : clamp(value, low, high));
  return { x: fit(point.x, area.left + w / 2, area.right - w / 2), y: fit(point.y, area.top + h / 2, area.bottom - h / 2) };
}
// The place the Android app keeps free of the system's edge swipe, which takes a slide inward from the screen's edge as Back ("The mouse handle in
// the Android app" in docs/design/android-app.md): the handle's touch box at `left`, `top`, GESTURE_MARGIN taller above and below, and widened to the
// screen's edge on a side where it is within GESTURE_EDGE px of it; in whole CSS pixels as "x,y,width,height" (the body of the app's `tagentGesture`
// listener). `viewWidth`: the width of the page's viewport.
export const GESTURE_MARGIN = 8;
export const GESTURE_EDGE = 24;
export function gestureArea({ left, top, viewWidth }) {
  const right = left + HANDLE.hitWidth;
  const from = left < GESTURE_EDGE ? 0 : Math.max(0, Math.floor(left));
  const to = viewWidth - right < GESTURE_EDGE ? Math.max(Math.ceil(viewWidth), Math.ceil(right)) : Math.ceil(right);
  const y = Math.max(0, Math.floor(top - GESTURE_MARGIN));
  const bottom = Math.ceil(top + HANDLE.hitHeight + GESTURE_MARGIN);
  return `${from},${y},${Math.max(1, to - from)},${Math.max(1, bottom - y)}`;
}
// The centre of the handle's disc at `place` in `area` (the visible terminal): the fractions of the area (by default the right edge, HANDLE.bottom above
// the bottom), kept HANDLE.reach from every edge so that the whole disc stays inside (in an area too small for it: its middle).
export function handleCentre(place, area) {
  const x = area.left + place.x * (area.right - area.left);
  const y = place.y === null ? area.bottom - HANDLE.bottom : area.top + place.y * (area.bottom - area.top);
  return clampCentre({ x, y }, area, 2 * HANDLE.reach, 2 * HANDLE.reach);
}
// Where a handle let go at `centre` stays: the centre kept inside, and the place to keep (fractions of the area).
export function placeFor(centre, area) {
  const kept = clampCentre(centre, area, 2 * HANDLE.reach, 2 * HANDLE.reach);
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  return { place: { x: width > 0 ? clamp((kept.x - area.left) / width, 0, 1) : 1, y: height > 0 ? clamp((kept.y - area.top) / height, 0, 1) : null }, centre: kept };
}
// A finger on the handle still counts as held still: within HOLD_SLOP px of the touch.
export function heldStill(from, at) {
  return Math.hypot(at.x - from.x, at.y - from.y) <= HOLD_SLOP;
}

// ── Scrolling with the handle ("Scrolling" in "The mouse handle", docs/design/page-terminal-mouse-ball.md) ──
// The Wheel form of the Android floating ball (WheelModel and Detents of FloatBall.kt): a vertical drag on the disc turns a wheel; the disc stays where it
// is. The terminal scrolls by WHEEL.gain times the finger's travel like a mouse wheel turned by the finger (the user, 2026-12-10): finger down toward later
// (newer) lines, finger up toward older ones; one detent tick every WHEEL.detent px of scroll; a flick goes on by itself and slows down exponentially. The
// terminal does not jump to the target: the shown position eases toward it (SMOOTH, easeStep, splitShown). Distances are "content px": positive toward
// later lines. Speeds are px per second.
export const WHEEL = Object.freeze({
  gain: 3, // the scroll is this many times the finger's travel
  detent: 20, // one tick for every 20px of scroll, either way
  flingSpeed: 900, // px per second of scroll (after the gain) a lift must reach to fling
  maxSpeed: 9000, // the fastest a fling starts
  tau: 325, // ms: the exponential slow-down's time constant
  stopSpeed: 30, // px per second below which a fling stops
  window: 100, // ms of the finger's last samples the lift's speed is read from
});
export const STALE_MS = 3000; // a finger with no pointer event for this long stops the scrolling (a lost pointerup must not keep it)
// The scroll of a finger move of `dy` px (positive: down): finger down is positive, toward later (newer) lines, like a mouse wheel turned toward you.
export const wheelContent = dy => dy * WHEEL.gain;
// The smooth scroll ("Scrolling" in docs/design/page-terminal-mouse-ball.md): the finger and the fling move a target, the shown position follows it.
export const SMOOTH = Object.freeze({
  tau: 90, // ms: the time constant of the ease (the shown position closes 63% of the distance to the target in this time)
  rest: 0.5, // px: the shown position is on the target when it is this close (the loop stops)
});
// The shown position (any unit, here lines) after `dtMs` of easing toward `target`: exponential and exact for any frame time, so a slow frame does not
// slow the motion; it converges and never passes the target. `within` (same unit as the positions): at this distance or closer it is on the target.
// No time, no step; an infinite time (or a tau of 0) is the target at once.
export function easeStep(shown, target, dtMs, within = 0, tau = SMOOTH.tau) {
  if (!(dtMs > 0)) return shown;
  const next = tau > 0 ? target + (shown - target) * Math.exp(-dtMs / tau) : target;
  return Math.abs(target - next) <= within ? target : next;
}
// The shown position `shown` (lines) against `applied` whole lines already sent to the terminal: { lines (still to send, signed), fraction (the part of a
// line the picture is still off, from -0.5 up to but excluding 0.5; the terminal draws whole rows, so the sub-line offset is this fraction of a row) }.
export function splitShown(shown, applied = 0) {
  const whole = Math.round(shown);
  return { lines: whole - applied + 0, fraction: shown - whole + 0 };
}
// How far (in rows, from -1 to 1) the drawn rows are moved down so that the picture is at `logical + fraction` while the rows drawn are those of the line
// `rendered` (xterm draws a frame after it is told the lines; `logical` is the first line it was told). A lag longer than a row is not followed.
export function renderShift(rendered, logical, fraction) {
  const shift = rendered - (logical + fraction);
  return Math.max(-1, Math.min(1, shift));
}
// The detents crossed by a scroll of `distance` px after `travel` px since the last tick: { ticks, travel }. A turn of direction counts again from 0.
export function detentStep(travel, distance, spacing = WHEEL.detent) {
  if (!(spacing > 0) || !distance) return { ticks: 0, travel };
  let now = travel !== 0 && Math.sign(travel) !== Math.sign(distance) ? 0 : travel;
  now += distance;
  const ticks = Math.floor(Math.abs(now) / spacing);
  if (ticks) now -= Math.sign(now) * ticks * spacing;
  return { ticks, travel: now };
}
// The finger's last samples ({ y, t }, t in ms), with the sample (`y`, `t`) added: only the last WHEEL.window ms stay, never fewer than two.
export function addSample(samples, y, t) {
  const next = [...samples, { y, t }];
  while (next.length > 2 && t - next[0].t > WHEEL.window) next.shift();
  return next;
}
// The finger's vertical speed in px per second (positive: down) from its samples; 0 for fewer than two, for no time between them and for a finger that
// rested before the lift (its last two samples more than twice the window apart).
export function fingerSpeed(samples) {
  if (samples.length < 2) return 0;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dt = last.t - first.t;
  return dt <= 0 || dt > WHEEL.window * 2 ? 0 : ((last.y - first.y) * 1000) / dt;
}
// The speed of the fling after a lift at the finger speed `vy` (positive: down): scroll px per second, 0 when it is too slow to fling, at most WHEEL.maxSpeed.
export function flingStart(vy) {
  const speed = wheelContent(vy);
  return Math.abs(speed) >= WHEEL.flingSpeed ? Math.sign(speed) * Math.min(Math.abs(speed), WHEEL.maxSpeed) : 0;
}
// The next `dtMs` of a fling at `speed`: { distance (scroll px), speed (now) }. Exact for the exponential slow-down, so the frame rate does not matter;
// the speed is 0 once it falls under WHEEL.stopSpeed.
export function flingStep(speed, dtMs) {
  if (!speed || !(dtMs > 0)) return { distance: 0, speed };
  const decay = Math.exp(-dtMs / WHEEL.tau);
  const next = speed * decay;
  return { distance: (speed * WHEEL.tau * (1 - decay)) / 1000, speed: Math.abs(next) < WHEEL.stopSpeed ? 0 : next };
}
