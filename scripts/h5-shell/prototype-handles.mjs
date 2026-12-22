// The pure parts of working on the screen directly on the prototype canvas ("Working on the screen" in docs/design/prototype-editing.md): the eight handles of
// the selection, the size a drag gives, snapping to the siblings and the parent, the distances between two elements, the keys, and what the screen's messages
// may say. Rectangles are { x, y, width, height } in the screen's own px unless said otherwise. No React, no DOM.

export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export const HANDLE_PX = 8; // on the monitor, at every zoom
const ROOM_PX = 24; // a side shorter than this on the monitor has no middle handle: the corners are enough, and the element stays reachable
export const handlesFor = shown => HANDLES.filter(handle => handle.length === 2 || ((handle === 'n' || handle === 's') ? shown.width >= ROOM_PX : shown.height >= ROOM_PX));
export const SIZE_MIN = 1;
export const SIZE_MAX = 4000;
export const SNAP_PX = 4; // on the monitor
export const SNAP_LIMIT = 200; // candidate rectangles a screen may supply
export const KEY_JOIN_MS = 1000; // repeated key presses within this are one undo step

const finite = value => typeof value === 'number' && Number.isFinite(value);
const size = value => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(value)));
export const snapThreshold = scale => SNAP_PX / (scale > 0 ? scale : 1);
export const sizeLabel = rect => `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
// The point of a handle on a rectangle.
export const handlePoint = (rect, handle) => ({
  x: rect.x + (handle.includes('w') ? 0 : handle.includes('e') ? rect.width : rect.width / 2),
  y: rect.y + (handle.includes('n') ? 0 : handle.includes('s') ? rect.height : rect.height / 2),
});
export const HANDLE_CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

// The part of `rect` inside `frame`, or null; `edges` says which sides of the result are the element's own (a side the frame cut off has no handle).
export function clipRect(rect, frame) {
  const left = Math.max(rect.x, frame.x);
  const top = Math.max(rect.y, frame.y);
  const right = Math.min(rect.x + rect.width, frame.x + frame.width);
  const bottom = Math.min(rect.y + rect.height, frame.y + frame.height);
  if (right < left || bottom < top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top, edges: { w: left <= rect.x, n: top <= rect.y, e: right >= rect.x + rect.width, s: bottom >= rect.y + rect.height } };
}

// The border-box size a drag of `handle` by (dx, dy) screen px gives from `start` ({ width, height }): only the dimensions the handle changes. `ratio`
// (Shift on a corner): the other one follows the one that changed most.
export function dragSize(start, handle, dx, dy, { ratio = false } = {}) {
  const out = {};
  if (handle.includes('e') || handle.includes('w')) out.width = size(start.width + (handle.includes('w') ? -dx : dx));
  if (handle.includes('n') || handle.includes('s')) out.height = size(start.height + (handle.includes('n') ? -dy : dy));
  if (ratio && handle.length === 2 && start.width > 0 && start.height > 0) {
    const byWidth = Math.abs(out.width / start.width - 1) >= Math.abs(out.height / start.height - 1);
    if (byWidth) out.height = size(out.width * start.height / start.width);
    else out.width = size(out.height * start.width / start.height);
  }
  return out;
}

const AXES = { x: { at: 'x', length: 'width', across: 'y', span: 'height' }, y: { at: 'y', length: 'height', across: 'x', span: 'width' } };
const linesOf = (rect, axis) => [rect[axis.at], rect[axis.at] + rect[axis.length] / 2, rect[axis.at] + rect[axis.length]];
// The nearest candidate line to one of `positions` within `threshold`: { shift, at } or null.
function nearest(positions, candidates, axis, threshold) {
  let best = null;
  for (const candidate of candidates) {
    for (const at of linesOf(candidate, axis)) {
      for (const position of positions) {
        const shift = at - position;
        if (Math.abs(shift) <= threshold && (!best || Math.abs(shift) < Math.abs(best.shift))) best = { shift, at };
      }
    }
  }
  return best;
}
// The guides of the lines `rect` shares with a candidate on an axis: one line per place, across both.
function guidesOf(rect, candidates, name, positions) {
  const axis = AXES[name];
  const found = new Map();
  for (const at of positions) {
    for (const candidate of candidates) {
      if (!linesOf(candidate, axis).some(line => Math.abs(line - at) < 0.5)) continue;
      const known = found.get(Math.round(at * 2)) || { axis: name, at, from: rect[axis.across], to: rect[axis.across] + rect[axis.span] };
      known.from = Math.min(known.from, candidate[axis.across]);
      known.to = Math.max(known.to, candidate[axis.across] + candidate[axis.span]);
      found.set(Math.round(at * 2), known);
    }
  }
  return [...found.values()];
}

// A moved rectangle: the shift that puts an edge or the centre on a candidate's, and the guides of what then lines up.
export function snapMove(rect, candidates, threshold) {
  const x = nearest(linesOf(rect, AXES.x), candidates, AXES.x, threshold);
  const y = nearest(linesOf(rect, AXES.y), candidates, AXES.y, threshold);
  const dx = x ? x.shift : 0;
  const dy = y ? y.shift : 0;
  const moved = { ...rect, x: rect.x + dx, y: rect.y + dy };
  return { dx, dy, guides: [...(x ? guidesOf(moved, candidates, 'x', linesOf(moved, AXES.x)) : []), ...(y ? guidesOf(moved, candidates, 'y', linesOf(moved, AXES.y)) : [])] };
}

// The size of a resize with the dragged edge on a candidate's line. `rect`: the element before the drag; `wanted`: dragSize(); `free`: the element lies
// at a point, so its west and north edges move too. In the flow only the east and south edges are where a drag puts them. With `ratio` one axis snaps
// and the other follows.
export function snapResize(rect, handle, wanted, candidates, threshold, { free = false, ratio = false } = {}) {
  const out = { ...wanted };
  const moving = [];
  for (const [name, start, end] of [['x', 'w', 'e'], ['y', 'n', 's']]) {
    const axis = AXES[name];
    const fromStart = handle.includes(start) && free;
    if (!handle.includes(end) && !fromStart) continue;
    const far = rect[axis.at] + rect[axis.length];
    const edge = fromStart ? far - out[axis.length] : rect[axis.at] + out[axis.length];
    const hit = nearest([edge], candidates, axis, threshold);
    if (!hit) continue;
    out[axis.length] = size(out[axis.length] + (fromStart ? -hit.shift : hit.shift));
    moving.push({ name, at: hit.at });
    if (ratio && handle.length === 2 && rect.width > 0 && rect.height > 0) {
      if (name === 'x') out.height = size(out.width * rect.height / rect.width);
      else out.width = size(out.height * rect.width / rect.height);
      break;
    }
  }
  const after = {
    x: free && handle.includes('w') ? rect.x + rect.width - out.width : rect.x, y: free && handle.includes('n') ? rect.y + rect.height - out.height : rect.y,
    width: out.width === undefined ? rect.width : out.width, height: out.height === undefined ? rect.height : out.height,
  };
  return { size: out, guides: moving.flatMap(({ name, at }) => guidesOf(after, candidates, name, [at])) };
}

// The gaps between the selected rectangle `a` and `b`, as lines { x1, y1, x2, y2, value }: the space between them where they are apart, or, when one holds
// the other, the four distances between their edges.
export function gapsBetween(a, b) {
  const holds = (outer, inner) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
  const lines = [];
  const line = (x1, y1, x2, y2) => { const value = Math.round(Math.abs(x2 - x1) + Math.abs(y2 - y1)); if (value > 0) lines.push({ x1, y1, x2, y2, value }); };
  if (holds(a, b) || holds(b, a)) {
    const [outer, inner] = holds(b, a) ? [b, a] : [a, b];
    const midX = inner.x + inner.width / 2;
    const midY = inner.y + inner.height / 2;
    line(outer.x, midY, inner.x, midY);
    line(inner.x + inner.width, midY, outer.x + outer.width, midY);
    line(midX, outer.y, midX, inner.y);
    line(midX, inner.y + inner.height, midX, outer.y + outer.height);
    return lines;
  }
  // Where the line runs on the other axis: through what the two share, else through the selected one.
  const through = (at, length) => { const from = Math.max(a[at], b[at]); const to = Math.min(a[at] + a[length], b[at] + b[length]); return to >= from ? (from + to) / 2 : a[at] + a[length] / 2; };
  const y = through('y', 'height');
  const x = through('x', 'width');
  if (b.x + b.width <= a.x) line(b.x + b.width, y, a.x, y);
  else if (b.x >= a.x + a.width) line(a.x + a.width, y, b.x, y);
  if (b.y + b.height <= a.y) line(x, b.y + b.height, x, a.y);
  else if (b.y >= a.y + a.height) line(x, a.y + a.height, x, b.y);
  return lines;
}

// What a key does with the selected element, or null. `free`: it lies at a point of its container. { op: 'move', delta } | { op: 'nudge', dx, dy } |
// { op: 'size', dw, dh } | { op: 'select', to: 'child' | 'parent' | 'next' | 'previous' } | { op: 'duplicate' | 'all' | 'copy' | 'cut' | 'paste' }.
const COMMANDS = { d: 'duplicate', a: 'all', c: 'copy', x: 'cut', v: 'paste' };
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
export function keyAction({ key, shiftKey = false, metaKey = false, ctrlKey = false, altKey = false } = {}, free = false) {
  if (altKey) return null;
  const mod = metaKey || ctrlKey;
  if (Object.hasOwn(ARROWS, key)) {
    const [x, y] = ARROWS[key];
    const step = shiftKey ? 8 : 1;
    if (mod) return { op: 'size', dw: x * step, dh: y * step };
    if (free) return { op: 'nudge', dx: x * step, dy: y * step };
    return { op: 'move', delta: x + y };
  }
  if (mod) return !shiftKey && Object.hasOwn(COMMANDS, key.toLowerCase()) ? { op: COMMANDS[key.toLowerCase()] } : null;
  if (key === 'Enter') return { op: 'select', to: shiftKey ? 'parent' : 'child' };
  if (key === 'Tab') return { op: 'select', to: shiftKey ? 'previous' : 'next' };
  return null;
}

// ---- What the active screen says about its elements. A screen is untrusted: only finite numbers, held to a range, and at most SNAP_LIMIT rectangles.
const bounded = value => Math.max(-20000, Math.min(20000, value));
function rectOf(list) {
  if (!Array.isArray(list) || list.length < 4 || !list.slice(0, 4).every(finite)) return null;
  return { x: bounded(list[0]), y: bounded(list[1]), width: Math.max(0, bounded(list[2])), height: Math.max(0, bounded(list[3])) };
}
const rectsOf = list => (Array.isArray(list) ? list.slice(0, SNAP_LIMIT).map(rectOf).filter(Boolean) : []);
const eidOf = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const number = value => (finite(value) ? bounded(value) : 0);
// A selected or marked element as the screen reports it: [eid, left, top, width, height, ex, ey, inline, styleLeft, styleTop].
function itemsOf(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, SNAP_LIMIT).flatMap(item => {
    const rect = Array.isArray(item) ? rectOf(item.slice(1, 5)) : null;
    if (!rect || !eidOf(item[0])) return [];
    return [{ eid: item[0], rect, extra: { width: Math.max(0, number(item[5])), height: Math.max(0, number(item[6])) }, inline: item[7] === 1, left: number(item[8]), top: number(item[9]) }];
  });
}
// The rectangle around several, or null.
export function unionOf(rects) {
  if (!rects.length) return null;
  const x = Math.min(...rects.map(rect => rect.x));
  const y = Math.min(...rects.map(rect => rect.y));
  return { x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x, height: Math.max(...rects.map(rect => rect.y + rect.height)) - y };
}
// The rectangle between two points.
export const spanOf = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
export function readHandleMessage(data) {
  if (!data || typeof data.type !== 'string') return null;
  const eid = eidOf(data.eid);
  if (data.type === 'tagent-proto-canvas-nav') {
    return typeof data.key === 'string' && data.key.length <= 16 ? { kind: 'nav', key: data.key, shiftKey: data.shift === true, metaKey: data.mod === true } : null;
  }
  if (data.type === 'tagent-proto-canvas-picked') return { kind: 'picked', items: itemsOf(data.items), end: data.end === true };
  if (data.type === 'tagent-proto-canvas-marquee') {
    if (!['move', 'end', 'cancel'].includes(data.phase)) return null;
    return { kind: 'marquee', phase: data.phase, rect: rectOf(data.rect), items: itemsOf(data.items), shift: data.shift === true };
  }
  if (eid === null) return null;
  if (data.type === 'tagent-proto-canvas-box') {
    const rect = rectOf(data.rect);
    const parent = rectOf(data.parent);
    if (!rect) return null;
    return { kind: 'box', eid, rect, parent: parent || rect, extra: { width: Math.max(0, number(data.ex)), height: Math.max(0, number(data.ey)) }, inline: data.inline === true, left: number(data.left), top: number(data.top), items: itemsOf(data.items) };
  }
  if (data.type === 'tagent-proto-canvas-snap') return { kind: 'snap', eid, rects: [...rectsOf(data.rects), ...rectsOf([data.parent])] };
  if (data.type === 'tagent-proto-canvas-hover') return { kind: 'hover', eid, rect: rectOf(data.rect), alt: data.alt === true };
  if (data.type === 'tagent-proto-canvas-move') {
    if (!['start', 'move', 'end', 'cancel'].includes(data.phase)) return null;
    return {
      kind: 'move', phase: data.phase, eid, dx: number(data.dx), dy: number(data.dy), alt: data.alt === true,
      ...(data.phase === 'start' ? { rects: [...rectsOf(data.rects), ...rectsOf([data.parent])], rect: rectOf(data.rect), left: number(data.left), top: number(data.top) } : {}),
    };
  }
  return null;
}
