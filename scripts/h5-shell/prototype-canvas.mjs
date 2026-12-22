// The geometry of the prototype canvas ("The canvas" in docs/design/prototype-editing.md): every screen side by side on one board that is zoomed and panned.
// Pure: no React, no DOM.
//
// Three coordinate systems:
// - screen: CSS px inside a screen (what the screen's own events and getBoundingClientRect say);
// - board: CSS px of the board at 100%, where the frames lie;
// - stage: CSS px of the visible area. A view { x, y, scale } maps the board to it: stage = board * scale + (x, y).

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 4;
export const PER_ROW = 8;
export const GAP_X = 80;
export const GAP_Y = 160; // wider than GAP_X: the name above a frame keeps its size on screen, so it needs room at a small zoom too
export const LABEL_HEIGHT = 16; // the name above a frame (caption), stage px at any zoom
export const LABEL_GAP = 4;
export const LIVE_LIMIT = 24; // frames that hold a live iframe at once
export const LIVE_MARGIN = 0.5; // of the stage's size on each side: frames this near are drawn before they are seen
export const KEEP_VISIBLE = 64; // stage px of the board that panning cannot push out
export const FIT_PADDING = { left: 32, right: 32, top: 24 + LABEL_HEIGHT + LABEL_GAP, bottom: 72 }; // the bottom leaves room for the zoom control
export const ZOOM_STEP = 1.25;
export const PRESETS = [0.5, 1, 2];

const finite = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
export const clampScale = scale => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, finite(scale, 1)));

// Where the frames of `count` screens lie, in order: rows of PER_ROW. `frame` is frameOf() of prototypes-model.mjs.
export function layoutFrames(count, frame) {
  const items = [];
  for (let i = 0; i < count; i += 1) {
    items.push({ x: (i % PER_ROW) * (frame.outerWidth + GAP_X), y: Math.floor(i / PER_ROW) * (frame.outerHeight + GAP_Y), width: frame.outerWidth, height: frame.outerHeight });
  }
  const columns = Math.min(count, PER_ROW);
  const rows = Math.ceil(count / PER_ROW);
  return { items, width: columns ? columns * (frame.outerWidth + GAP_X) - GAP_X : 0, height: rows ? rows * (frame.outerHeight + GAP_Y) - GAP_Y : 0 };
}

// A new scale that keeps the board point under `point` (stage px) where it is.
export function zoomAt(view, point, scale) {
  const next = clampScale(scale);
  const k = next / view.scale;
  return { scale: next, x: point.x - (point.x - view.x) * k, y: point.y - (point.y - view.y) * k };
}
export const zoomCentre = (view, stage, scale) => zoomAt(view, { x: stage.width / 2, y: stage.height / 2 }, scale);

// The factor of one wheel event with Ctrl or Cmd (a pinch sends small steps, a mouse wheel about 100 a notch: one event is held to a step).
export function wheelFactor(deltaY, deltaMode = 0) {
  const delta = finite(deltaY) * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  return Math.exp(-Math.max(-25, Math.min(25, delta)) * 0.01);
}

// Keeps at least KEEP_VISIBLE stage px of the board in sight, so it cannot be lost.
export function clampView(view, board, stage) {
  if (!board.width || !stage.width || !stage.height) return view;
  const axis = (at, size, room) => {
    const keep = Math.min(KEEP_VISIBLE, size, room);
    return Math.min(room - keep, Math.max(keep - size, finite(at)));
  };
  return { scale: view.scale, x: axis(view.x, board.width * view.scale, stage.width), y: axis(view.y, board.height * view.scale, stage.height) };
}
export const panBy = (view, dx, dy, board, stage) => clampView({ scale: view.scale, x: view.x + finite(dx), y: view.y + finite(dy) }, board, stage);

// The view that shows `rect` (board px) as large as `max` allows, centred in the padded stage. The names above the frames keep their size, so they are part
// of the padding, not of the rectangle.
export function fitRect(rect, stage, { max = 1, padding = FIT_PADDING } = {}) {
  const width = Math.max(1, stage.width - padding.left - padding.right);
  const height = Math.max(1, stage.height - padding.top - padding.bottom);
  const scale = clampScale(Math.min(width / Math.max(1, rect.width), height / Math.max(1, rect.height), max));
  return { scale, x: padding.left + (width - rect.width * scale) / 2 - rect.x * scale, y: padding.top + (height - rect.height * scale) / 2 - rect.y * scale };
}
export const fitAll = (layout, stage) => fitRect({ x: 0, y: 0, width: layout.width, height: layout.height }, stage);
export const fitFrame = (layout, index, stage) => (layout.items[index] ? fitRect(layout.items[index], stage, { max: ZOOM_MAX }) : fitAll(layout, stage));

// A rectangle of the board in stage px.
export const boardToStage = (rect, view) => ({ x: rect.x * view.scale + view.x, y: rect.y * view.scale + view.y, width: rect.width * view.scale, height: rect.height * view.scale });

// Where the screen itself begins inside its device frame (board px).
export const screenOrigin = (item, frame) => ({ x: item.x + frame.edge, y: item.y + frame.edge + frame.bar });
// A rectangle inside a screen (what an element's getBoundingClientRect says there) in stage px, and a stage point back inside the screen: what draws over
// an element of the active frame, or aims at one, goes through these.
export function screenRectToStage(rect, item, frame, view) {
  const origin = screenOrigin(item, frame);
  return boardToStage({ x: origin.x + rect.x, y: origin.y + rect.y, width: rect.width, height: rect.height }, view);
}
export function stageToScreen(point, item, frame, view) {
  const origin = screenOrigin(item, frame);
  return { x: (point.x - view.x) / view.scale - origin.x, y: (point.y - view.y) / view.scale - origin.y };
}

// Brings a frame into sight when less than half of it is (the zoom stays).
export function ensureVisible(view, rect, stage) {
  if (!rect || !stage.width || !stage.height) return view;
  const on = boardToStage(rect, view);
  const seen = (at, size, room) => Math.max(0, Math.min(room, at + size) - Math.max(0, at)) >= Math.min(size, room) / 2;
  if (seen(on.x, on.width, stage.width) && seen(on.y, on.height, stage.height)) return view;
  return { scale: view.scale, x: stage.width / 2 - (rect.x + rect.width / 2) * view.scale, y: stage.height / 2 - (rect.y + rect.height / 2) * view.scale };
}

// The indexes of the frames that hold a live iframe: the active one, and those on or near the stage, nearest to its middle first, at most `limit`.
export function liveFrames(layout, view, stage, active = -1, limit = LIVE_LIMIT) {
  const live = new Set(active >= 0 && active < layout.items.length ? [active] : []);
  if (!stage.width || !stage.height) return live;
  const marginX = stage.width * LIVE_MARGIN;
  const marginY = stage.height * LIVE_MARGIN;
  const near = [];
  layout.items.forEach((item, index) => {
    const on = boardToStage(item, view);
    if (on.x + on.width < -marginX || on.x > stage.width + marginX || on.y + on.height < -marginY || on.y > stage.height + marginY) return;
    near.push({ index, distance: Math.hypot(on.x + on.width / 2 - stage.width / 2, on.y + on.height / 2 - stage.height / 2) });
  });
  near.sort((a, b) => a.distance - b.distance);
  for (const entry of near) { if (live.size >= limit) break; live.add(entry.index); }
  return live;
}

// What the active screen says on the canvas, or null. A screen is untrusted: only finite numbers, held to a range, and only these words.
const KEYS = new Set(['in', 'out', 'fit', 'one', 'real']);
const bounded = (value, limit) => Math.max(-limit, Math.min(limit, finite(value)));
export function readCanvasMessage(data) {
  if (!data || typeof data.type !== 'string') return null;
  if (data.type === 'tagent-proto-canvas-wheel') {
    if (![data.x, data.y, data.dx, data.dy].every(Number.isFinite)) return null;
    return { kind: data.zoom === true ? 'zoom' : 'pan', x: bounded(data.x, 4000), y: bounded(data.y, 4000), dx: bounded(data.dx, 2000), dy: bounded(data.dy, 2000) };
  }
  if (data.type === 'tagent-proto-canvas-space') return { kind: 'space', down: data.down === true };
  if (data.type === 'tagent-proto-canvas-key') return KEYS.has(data.key) ? { kind: 'key', key: data.key } : null;
  if (data.type === 'tagent-proto-canvas-drag') {
    if (!Number.isFinite(data.dx) || !Number.isFinite(data.dy)) return null;
    return { kind: 'drag', dx: bounded(data.dx, 2000), dy: bounded(data.dy, 2000) };
  }
  return null;
}

// The canvas shortcut of a key event of the page, or ''.
export function canvasKey(event) {
  if (!event || event.ctrlKey || event.metaKey || event.altKey) return '';
  if (event.shiftKey && (event.code === 'Digit1' || event.code === 'Digit2' || event.code === 'Digit0')) return { Digit1: 'fit', Digit2: 'one', Digit0: 'real' }[event.code];
  if (event.key === '+' || event.key === '=') return 'in';
  if (event.key === '-' || event.key === '_') return 'out';
  return '';
}
