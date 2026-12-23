// The arithmetic of zoom and move in the viewer of a prototype ("Zoom and move" in docs/design/prototypes.md), as pure functions so the numbers are tested
// without a browser (test/prototype-zoom.test.js); PrototypeZoom.jsx does the listening and the drawing.
//
// A view is { k, x, y }: the device frame is scaled `k` times about its own centre (1: the frame as it fits the stage, the smallest) and moved by x, y screen px.
// Every point is in screen px relative to the frame's centre at rest. A geometry is { width, height (the frame at rest, on screen), area: { left, top, right,
// bottom } (the part of the stage the frame may fill), fit (the scale of the frame at rest, of its real size) }.

export const ZOOM = Object.freeze({
  maxTimesFit: 8, // the largest view: this many times fit,
  maxReal: 3, // or this many times the screen's real size when that is larger
  closer: 2.5, // a double tap goes to this many times fit, or the real size when that is larger
  step: 1.5, // one "Zoom in" or "Zoom out" of the menu
  slop: 6, // a finger that moved less than this has not dragged (px)
  tapMs: 300, // a tap is shorter than this, and the second tap of a double tap comes within it
  tapPx: 30, // and within this of the first
});

export const FIT_VIEW = Object.freeze({ k: 1, x: 0, y: 0 });
export const isZoomed = view => Boolean(view) && view.k > 1.001;

export function maxZoom(fit) {
  return Math.max(ZOOM.maxTimesFit, fit > 0 ? ZOOM.maxReal / fit : 0);
}
export function closerZoom(fit) {
  return Math.min(maxZoom(fit), Math.max(ZOOM.closer, fit > 0 ? 1 / fit : 0));
}
// The zoom in percent of the screen's real size.
export const percentOf = (view, fit) => Math.round(view.k * fit * 100);

// One axis: larger than the area, the view stops when an edge of the frame meets the edge of the area; else it stays where it rests.
function clampAxis(value, size, from, to) {
  if (size <= to - from + 0.5) return 0;
  return Math.min(from + size / 2, Math.max(to - size / 2, value));
}
export function clampView(view, geo) {
  const k = Math.min(maxZoom(geo.fit), Math.max(1, view.k));
  if (!(k > 1.001)) return { ...FIT_VIEW };
  const { area } = geo;
  return { k, x: clampAxis(view.x, geo.width * k, area.left, area.right), y: clampAxis(view.y, geo.height * k, area.top, area.bottom) };
}

// The view at zoom `k` in which what was under `from` is under `to`.
export function zoomAt(view, k, from, to, geo) {
  const wanted = Math.min(maxZoom(geo.fit), Math.max(1, k));
  const ratio = wanted / view.k;
  return clampView({ k: wanted, x: to.x - (from.x - view.x) * ratio, y: to.y - (from.y - view.y) * ratio }, geo);
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
// Two fingers that started at a0, b0 (with the view `start`) are now at a, b.
export function pinchView(start, a0, b0, a, b, geo) {
  const from = distance(a0, b0);
  const k = from > 0 ? start.k * (distance(a, b) / from) : start.k;
  return zoomAt(start, k, middle(a0, b0), middle(a, b), geo);
}

// A drag of dx, dy: the view takes what it can, and the rest (the view is at its edge, or that axis has nothing to move) is for the screen's own scroll.
export function panBy(view, dx, dy, geo) {
  const next = clampView({ k: view.k, x: view.x + dx, y: view.y + dy }, geo);
  return { view: next, restX: dx - (next.x - view.x), restY: dy - (next.y - view.y) };
}

// Fit to a closer view around the point, and back.
export function doubleTapView(view, point, geo) {
  return isZoomed(view) ? { ...FIT_VIEW } : zoomAt(view, closerZoom(geo.fit), point, point, geo);
}

// The fingers on the viewer, from the stage and from inside the screens, and what they mean: two pinch (and move), one drags the view while it is zoomed (what
// the view cannot take goes to `scroll(source, dx, dy)`), two short taps in one place toggle the closer view. `io`: { view(), geo(), set(view, settle),
// scroll(source, dx, dy), multi() (a second finger came down), doubleTap() (may a double tap zoom now?) }. A finger is { id (unique), source, x, y, own (it
// started on something that handles taps itself), t (ms) }.
export function createGestures(io) {
  const fingers = new Map();
  let pinch = null; // { ids: [a, b], view, a, b }
  let multi = false; // this touch had two fingers: it is no tap
  let lastTap = null;
  const startPinch = () => {
    const [a, b] = [...fingers.values()];
    pinch = { ids: [a.id, b.id], view: io.view(), a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
  };
  const rest = finger => { finger.x0 = finger.x; finger.y0 = finger.y; finger.panning = false; };
  const lift = id => {
    fingers.delete(id);
    if (pinch && pinch.ids.includes(id)) {
      pinch = null;
      if (fingers.size >= 2) startPinch();
      else for (const left of fingers.values()) rest(left); // the finger that stays goes on as a drag
    }
  };
  return {
    size: () => fingers.size,
    has: id => fingers.has(id),
    down(finger) {
      if (!fingers.size) multi = false;
      fingers.set(finger.id, { ...finger, x0: finger.x, y0: finger.y, started: finger.t, panning: false, moved: false });
      if (fingers.size < 2) return;
      multi = true;
      lastTap = null;
      io.multi();
      if (!pinch) startPinch();
    },
    move(id, x, y) {
      const finger = fingers.get(id);
      if (!finger) return;
      const before = { x: finger.x, y: finger.y };
      finger.x = x;
      finger.y = y;
      if (Math.hypot(x - finger.x0, y - finger.y0) >= ZOOM.slop) finger.moved = true;
      if (pinch) {
        const a = fingers.get(pinch.ids[0]);
        const b = fingers.get(pinch.ids[1]);
        if (a && b) io.set(pinchView(pinch.view, pinch.a, pinch.b, a, b, io.geo()), false);
        return;
      }
      if (fingers.size !== 1 || !isZoomed(io.view())) return;
      let dx = x - before.x;
      let dy = y - before.y;
      if (!finger.panning) {
        if (Math.hypot(x - finger.x0, y - finger.y0) < ZOOM.slop) return;
        finger.panning = true;
        dx = x - finger.x0; // the frame catches up with the finger
        dy = y - finger.y0;
      }
      const result = panBy(io.view(), dx, dy, io.geo());
      io.set(result.view, false);
      if (result.restX || result.restY) io.scroll(finger.source, result.restX, result.restY);
    },
    up(id, t) {
      const finger = fingers.get(id);
      if (!finger) return;
      const single = fingers.size === 1 && !multi;
      lift(id);
      if (!single || finger.moved || t - finger.started > ZOOM.tapMs) { if (single) lastTap = null; return; }
      if (finger.own || !io.doubleTap()) { lastTap = null; return; }
      const point = { x: finger.x, y: finger.y };
      if (lastTap && finger.started >= lastTap.t && finger.started - lastTap.t <= ZOOM.tapMs && distance(lastTap, point) <= ZOOM.tapPx) {
        lastTap = null;
        io.set(doubleTapView(io.view(), point, io.geo()), true);
      } else lastTap = { ...point, t };
    },
    cancel(id) { lift(id); lastTap = null; },
    // Drops every finger of a source that it no longer has (its lift was never heard: the screen was replaced).
    keep(source, ids) {
      for (const finger of [...fingers.values()]) if (finger.source === source && !ids.includes(finger.id)) lift(finger.id);
    },
    reset() { fingers.clear(); pinch = null; multi = false; lastTap = null; },
  };
}

// What a screen's `tagent-proto-touch` message says, or null (a screen is untrusted: at most five fingers, finite numbers held to a range):
// { phase: 'start' | 'move' | 'end' | 'cancel', t (the touch event's time, ms, on the screen's own clock), fingers: [{ id, x, y (on the display), cx, cy (in the
// screen's viewport) }], live: [ids], own }.
const PHASES = new Set(['start', 'move', 'end', 'cancel']);
export function readTouch(data) {
  if (!data || typeof data !== 'object' || data.type !== 'tagent-proto-touch' || !PHASES.has(data.phase) || !Array.isArray(data.fingers)) return null;
  const clamp = value => (Number.isFinite(value) ? Math.max(-100000, Math.min(100000, value)) : 0);
  const id = value => (Number.isFinite(value) ? value : null);
  const fingers = data.fingers.slice(0, 5).filter(item => item && typeof item === 'object' && id(item.id) !== null)
    .map(item => ({ id: item.id, x: clamp(item.x), y: clamp(item.y), cx: clamp(item.cx), cy: clamp(item.cy) }));
  const live = Array.isArray(data.live) ? data.live.slice(0, 5).filter(value => id(value) !== null) : [];
  return { phase: data.phase, t: Number.isFinite(data.t) ? data.t : 0, fingers, live, own: data.own === true };
}
