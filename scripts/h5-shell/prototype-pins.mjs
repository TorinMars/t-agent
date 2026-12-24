// Where the pins of the comments are drawn over a prototype ("Where a pin is drawn" in docs/design/prototypes.md), as pure rules (test/prototype-pins.test.js);
// PrototypePins.jsx draws them. The screen says where a comment's element is now (`tagent-proto-places` of lib/prototype-anchor.js).
import anchors from '../../lib/prototype-anchor.js';
import { pinPlace } from './prototypes-model.mjs';

export const PIN = Object.freeze({ size: 28, apart: 30, step: 32, rings: 6, inset: 18 }); // px of the display

// The anchor a tapped screen sent, as it may be stored, or null (a screen is untrusted: what is not valid is dropped, the fractions stay).
export function anchorOf(value) {
  try { return anchors.readAnchor(value) || null; } catch { return null; }
}

const STATES = new Set(['on', 'out', 'hidden', 'gone']);
const SIDES = new Set(['up', 'down', 'left', 'right']);
// What `tagent-proto-places` says: a Map of the pin's id to { state, x, y, dir }, or null when it says nothing usable.
export function readPlaces(data) {
  if (!data || !Array.isArray(data.places)) return null;
  const out = new Map();
  for (const entry of data.places.slice(0, 501)) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !STATES.has(entry.state)) continue;
    const seen = entry.state === 'on' || entry.state === 'out';
    if (seen && !(Number.isFinite(entry.x) && Number.isFinite(entry.y) && Math.abs(entry.x) < 20000 && Math.abs(entry.y) < 20000)) continue;
    out.set(entry.id, seen ? { state: entry.state, x: entry.x, y: entry.y, dir: entry.state === 'out' ? (SIDES.has(entry.dir) ? entry.dir : 'down') : '' } : { state: entry.state });
  }
  return out;
}
// The screen's scroll position and size (`tagent-proto-meta`).
export function readMeta(data) {
  const number = value => (Number.isFinite(value) ? value : 0);
  return { scrollY: number(data.scrollY), height: number(data.height), width: number(data.width), viewHeight: number(data.viewHeight) };
}

// One comment: { state, left, top, dir } in the frame's px, or null (not drawn). `on`: on its element, or a comment without an anchor (by its fractions, as they
// always were); `out`: at the edge of the box it is scrolled out of; `gone` and `hidden`: uncertain, by the fractions. An anchor the screen has not answered for
// yet is not drawn.
export function placeOfPin(comment, { meta, places, frame }) {
  const place = comment.anchor ? places.get(comment.id) : null;
  if (comment.anchor && !place) return null;
  if (place && (place.state === 'on' || place.state === 'out')) return { state: place.state, left: place.x, top: place.y, dir: place.dir };
  const old = pinPlace(comment, meta, frame);
  return old.visible ? { state: place ? place.state : 'on', left: old.left, top: old.top, dir: '' } : null;
}

// The pins with their shift in px of the display ({ dx, dy }): each stays on its place when it can; one that would lie on another goes to the nearest free place
// around it, so every one can be tapped. An arrow is drawn inside the edge it is at, and moves along it.
export function fanOut(pins, scale, frame) {
  const width = frame.width * scale;
  const height = frame.height * scale;
  const half = PIN.size / 2;
  const taken = [];
  const free = (x, y) => taken.every(other => Math.hypot(other.x - x, other.y - y) >= PIN.apart - 0.01);
  const inFrame = (x, y) => x >= half && y >= half && x <= width - half && y <= height - half;
  return pins.map(pin => {
    const from = { x: pin.left * scale, y: pin.top * scale };
    const start = { ...from };
    if (pin.state === 'out') {
      if (pin.dir === 'up') start.y += PIN.inset; else if (pin.dir === 'down') start.y -= PIN.inset; else if (pin.dir === 'left') start.x += PIN.inset; else start.x -= PIN.inset;
      start.x = Math.min(width - half, Math.max(half, start.x));
      start.y = Math.min(height - half, Math.max(half, start.y));
    }
    let at = start;
    if (!free(at.x, at.y)) {
      const upright = pin.dir === 'left' || pin.dir === 'right';
      const ways = upright ? [90, 270, 0, 180, 45, 135, 315, 225] : [0, 180, 90, 270, 45, 135, 315, 225];
      const between = ways.map(angle => angle + 22.5); // room for more on the wider rings
      search: for (let ring = 1; ring <= PIN.rings; ring += 1) {
        for (const angle of ring > 1 ? [...ways, ...between] : ways) {
          const x = start.x + Math.cos((angle * Math.PI) / 180) * PIN.step * ring;
          const y = start.y + Math.sin((angle * Math.PI) / 180) * PIN.step * ring;
          if (inFrame(x, y) && free(x, y)) { at = { x, y }; break search; }
        }
      }
    }
    taken.push(at);
    return { ...pin, dx: Math.round((at.x - from.x) * 10) / 10, dy: Math.round((at.y - from.y) * 10) / 10 };
  });
}

// What the screen told the page about its pins, outside React's state: a scroll draws the pins again, not the whole viewer.
export function createPinStore() {
  const EMPTY = { meta: null, places: new Map() };
  let value = EMPTY;
  const listeners = new Set();
  const set = next => { value = next; for (const listener of [...listeners]) listener(); };
  return {
    get: () => value,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    meta: meta => set({ ...value, meta }),
    places: places => set({ ...value, places }),
    clear: () => { if (value !== EMPTY) set(EMPTY); },
    // The comments whose place is uncertain, as one text (it changes only when they do).
    uncertain: () => [...value.places].filter(([, place]) => place.state === 'gone' || place.state === 'hidden').map(([id]) => id).join(' '),
  };
}
