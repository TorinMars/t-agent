// The geometry and the gesture rules of the long-press fan of the mouse handle ("The long-press fan" in docs/design/page-terminal-mouse-ball.md). Pure: no
// React, no DOM (test/fan-model.test.js). The numbers were MEASURED on the owner's reference picture (two concentric arcs centred on the screen edge at the
// handle's height, drawn in headless Chrome and fitted with a least-squares circle, 1080 px wide picture scaled to a 390 px screen) and are shared with the
// Android ball's fan; on any screen width the buttons keep these px sizes and the measured px radii.
//   inner arc: radius 74.75 px, 5 buttons at 0, +-35.1, +-70.5 degrees (0 = straight toward the free side, up positive)
//   outer arc: radius 120.45 px (74.75 + 45.7), 8 buttons at +-10.7, +-32.3, +-53.9, +-75.4 degrees
//   neighbours 45 px apart centre to centre on both arcs and between the arcs: a 36 px button and a 9 px gap; the one under the finger is 48 px
//   the column of the handle's own buttons: 33 px from the opposite edge, 46.2 px apart, around the middle of the free box
export const FAN = Object.freeze({
  BTN: 36, HOVER: 48, GAP: 9,
  ARC1: 74.75, DR: 45.7, // the radius of the first arc and what each further arc adds
  CHORD: 45.1, // centre to centre of two neighbours on an arc: the step angle follows from it and the radius
  MAXA: 84, // the arc reaches at most this many degrees to either side of the straight line (capacity: 5 on the first arc, 8 on the second)
  COLX: 33, COLSTEP: 46.2, // the column: its distance from the opposite edge, and the distance between its buttons
  FREE: 32, // a button's centre stays this far from the top and from the bottom of the terminal's visible area (under the header, above the key row)
  DOCK: 4, // a handle within this many px of its resting place at an edge is docked: the arcs are centred on the screen edge itself
  ARM: 8, // the finger picks no button until it has moved this far from where it pressed (just past the hold's 6 px slop): a handle that was low sits under the fan's lowest button after the fan slid up
  PICK: 26, // the finger picks the nearest button centre within this many px; farther away it is on none (a lift there cancels)
  SWITCH: 4, // the button the finger is on is kept while it is at most this much farther than the nearest one (no flicker on the line between two)
  STAY_MS: 300, // a stay-down button (Scroll, Mouse, Move) is chosen by staying on it this long
  LABELS: 3, // the first this many times the fan opens, every label shows for a moment
  RING: 62, RING_R: 28.5, // the ring that fills around a stay-down button
});

const rad = degrees => degrees * Math.PI / 180;
export const radiusOf = k => FAN.ARC1 + k * FAN.DR;
export const stepOf = k => 2 * Math.asin(FAN.CHORD / 2 / radiusOf(k)) * 180 / Math.PI;
// How many buttons arc `k` holds: 5 on the first, 8 on the second (the rest overflow to the next arc).
export const capacityOf = k => Math.floor(2 * FAN.MAXA / stepOf(k) + 1e-9) + 1;

// The free box: where a button's centre may be (y only; x always fits). `area` is the terminal's visible area above the bottom bar and the on-screen keyboard.
export const freeBox = area => ({ y0: area.top + FAN.FREE, y1: area.bottom - FAN.FREE });

// Which side the fan opens to: toward the side with more room, the left for a handle in the right half. The column goes to the opposite edge.
export const fanSide = (x, area) => (x > (area.left + area.right) / 2 ? 'left' : 'right');

// A handle at its resting place at an edge (the disc's centre `reach` px in from the edge) or nearer to it: the arcs are centred on the screen edge.
export function isDocked(x, area, reach = 20) {
  return x >= area.right - reach - FAN.DOCK || x <= area.left + reach + FAN.DOCK;
}

// The buttons of the arcs, relative to the centre of the arcs: `count` buttons filled inner arc first, each arc centred on the straight line (top to bottom in
// the order of the items). { dx, dy } point toward the free side for dx > 0 in `side` 'right' and mirrored for 'left'.
function arcOffsets(count, side) {
  const sign = side === 'left' ? -1 : 1;
  const arcs = [];
  const offsets = [];
  let left = count;
  for (let k = 0; left > 0 && k < 6; k += 1) {
    const m = Math.min(capacityOf(k), left);
    const r = radiusOf(k);
    const step = stepOf(k);
    arcs.push({ r, count: m, step });
    for (let j = 0; j < m; j += 1) {
      const angle = ((m - 1) / 2 - j) * step; // the first of an arc is the highest
      offsets.push({ dx: sign * r * Math.cos(rad(angle)), dy: -r * Math.sin(rad(angle)), arc: k, angle });
    }
    left -= m;
  }
  return { arcs, offsets };
}

// The whole fan for a handle whose disc is centred at `handle` ({ x, y }) in the terminal's visible `area` ({ left, top, right, bottom }): `count` buttons on
// the arcs and `columnCount` in the column of the handle's own buttons.
//   - the centre of the arcs is the screen edge at the handle's height when the handle is docked, the handle itself when it was moved off the edge;
//   - the fan opens toward the side with more room and the column is 33 px from the opposite edge;
//   - the whole fan (arcs and ring) slides along the edge, shape unchanged, until its buttons are inside the free box; the column slides to its middle;
//   - a fan that opens from a handle off the edge is kept clear of the column.
// Returns { side, docked, centre, ring, shift, arcs, points, column, box } where `points` are the arc buttons then the column buttons in item order, each
// { x, y, arc, angle } (the column's have arc -1), and `ring` is where the open ring (the handle) is drawn.
export function layoutFan({ handle, area, count, columnCount = 4, reach = 20 }) {
  const side = fanSide(handle.x, area);
  const docked = isDocked(handle.x, area, reach);
  const edge = side === 'left' ? area.right : area.left;
  const { arcs, offsets } = arcOffsets(count, side);
  const box = freeBox(area);
  let centreX = docked ? edge : handle.x;
  if (!docked && offsets.length) {
    // Keep the farthest button clear of the column on the other edge (its far side plus a gap), as far as the area allows.
    const reachX = Math.max(...offsets.map(offset => Math.abs(offset.dx)));
    const clearance = FAN.COLX + FAN.BTN / 2 + FAN.GAP + FAN.BTN / 2 + reachX; // from the opposite edge to the centre of the arcs
    const nearest = side === 'left' ? area.left + clearance : area.right - clearance;
    centreX = side === 'left' ? Math.max(centreX, Math.min(nearest, area.right)) : Math.min(centreX, Math.max(nearest, area.left));
  }
  let centreY = handle.y;
  if (offsets.length) {
    const minDy = Math.min(...offsets.map(offset => offset.dy));
    const maxDy = Math.max(...offsets.map(offset => offset.dy));
    const lo = box.y0 - minDy;
    const hi = box.y1 - maxDy;
    centreY = lo > hi ? (lo + hi) / 2 : Math.min(Math.max(handle.y, lo), hi); // too little room: centred in the box, some buttons reach out of it
  }
  const arcPoints = offsets.map(offset => ({ x: centreX + offset.dx, y: centreY + offset.dy, arc: offset.arc, angle: offset.angle }));
  const half = (columnCount - 1) / 2 * FAN.COLSTEP;
  const middle = (box.y0 + box.y1) / 2;
  const columnMid = box.y0 + half > box.y1 - half ? middle : Math.min(Math.max(middle, box.y0 + half), box.y1 - half);
  const columnX = side === 'left' ? area.left + FAN.COLX : area.right - FAN.COLX;
  const column = Array.from({ length: columnCount }, (_, index) => ({ x: columnX, y: columnMid + (index - (columnCount - 1) / 2) * FAN.COLSTEP, arc: -1, angle: 0 }));
  return {
    side, docked, centre: { x: centreX, y: centreY }, ring: { x: docked ? handle.x : centreX, y: centreY }, shift: centreY - handle.y, arcs,
    points: [...arcPoints, ...column], column, box,
  };
}

// Has the finger left the place where it pressed (the handle's)? Until it has, it is on no button, and a lift there cancels.
export const isArmed = (from, at) => Math.hypot(at.x - from.x, at.y - from.y) > FAN.ARM;

// The index (into `layout.points`) of the button centre nearest to `point`, or -1 when none is within PICK px.
export function nearestIndex(layout, point) {
  let best = -1;
  let bestDistance = Infinity;
  layout.points.forEach((p, index) => {
    const distance = Math.hypot(p.x - point.x, p.y - point.y);
    if (distance < bestDistance) { best = index; bestDistance = distance; }
  });
  return bestDistance <= FAN.PICK ? best : -1;
}

// The button under the finger at `point` given the one it was on (`current`, -1 for none): the nearest centre wins, but the one it is on is kept while it is
// within PICK px and not SWITCH px farther than the nearest, so a finger on the line between two buttons does not flicker.
export function hoverNext(layout, point, current) {
  const next = nearestIndex(layout, point);
  if (current < 0 || current === next || current >= layout.points.length) return next;
  const here = layout.points[current];
  const distance = Math.hypot(here.x - point.x, here.y - point.y);
  if (distance > FAN.PICK) return next;
  if (next < 0) return current;
  const there = layout.points[next];
  return Math.hypot(there.x - point.x, there.y - point.y) + FAN.SWITCH >= distance ? current : next;
}

// ── The stay-down rule ──
// Scroll, Mouse and Move work with the moving finger, so they are chosen by staying on the button for STAY_MS. A pure clock over the events (with their
// times): `over` (the finger is on button `index`, -1 for none; a new button restarts the wait), `tick`. State { index, since, ready }.
export const STAY_IDLE = Object.freeze({ index: -1, since: 0, ready: false });
export function stayStep(state, event) {
  if (event.type === 'over') return event.index === state.index ? state : { index: event.index, since: event.t, ready: false };
  if (event.type === 'tick') return state.index >= 0 && !state.ready && event.t - state.since >= FAN.STAY_MS ? { ...state, ready: true } : state;
  return state;
}
export const stayProgress = (state, now) => (state.index < 0 ? 0 : state.ready ? 1 : Math.max(0, Math.min(1, (now - state.since) / FAN.STAY_MS)));

// ── The first uses ──
// The number of times the fan opened on this device, read safely from its stored text.
export const parseOpens = text => { const n = Number.parseInt(text, 10); return Number.isFinite(n) && n > 0 ? Math.min(n, 99) : 0; };
// Every label shows for a moment the first FAN.LABELS times it opens (`opens` is the number before this one).
export const showAllLabels = opens => parseOpens(opens) < FAN.LABELS;

// ── The label pill ──
// Where the pill that names the button under the finger goes: for a button of the arcs at the top of the fan on the free side (over the highest button), for a
// column button beside it (toward the middle of the screen). `size` { width, height } of the pill. Returns { left, top } inside `area`.
export function pillPlace({ layout, index, area, size }) {
  const point = layout.points[index];
  if (!point) return null;
  const clampX = x => Math.max(area.left + 8, Math.min(area.right - size.width - 8, x));
  if (point.arc < 0) {
    const toRight = layout.side === 'left'; // the column is on the left edge: the pill goes to its right
    const left = clampX(toRight ? point.x + FAN.BTN / 2 + 8 : point.x - FAN.BTN / 2 - 8 - size.width);
    return { left, top: Math.max(area.top + 4, Math.min(area.bottom - size.height - 4, point.y - size.height / 2)) };
  }
  const arcPoints = layout.points.filter(p => p.arc >= 0);
  const topmost = Math.min(...arcPoints.map(p => p.y));
  const left = clampX(layout.side === 'left' ? area.right - size.width - 8 : area.left + 8);
  return { left, top: Math.max(area.top + 4, topmost - FAN.HOVER / 2 - 8 - size.height) };
}
