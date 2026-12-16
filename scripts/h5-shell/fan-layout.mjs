// Which function each of the 13 slots of the handle's fan runs ("Customizable buttons" in docs/design/page-terminal-mouse-ball.md). Pure (no React, no DOM;
// test/fan-layout.test.js). The layout is one list of function ids (fan-items.mjs `FUNCTION_ITEMS`): the first five fill the inner arc, the next eight the outer
// arc. It is state that describes the person, so it is kept in the shared page state under LAYOUT_KEY (public/js/page-state.js `MOVED`: the same fan on every device and
// engine; the whole list is one value and the newest edit wins, as for the other remembered choices). Rules:
//   - a function is in one slot only; choosing one that is used elsewhere swaps the two slots, choosing one that is in no slot replaces the function of the slot;
//   - "Customize buttons" (`customize`) can be moved but never taken out of the fan, so the person can always get back to this list;
//   - the stored list is read as the defaults complete it: unknown ids and repeats are dropped, a short list is filled with the default functions it lacks,
//     and a list without `customize` gets it back in the last slot.
import { ARC_ITEMS, FUNCTION_ITEMS } from './fan-items.mjs';

export const LAYOUT_KEY = 'h5-fan-layout';
export const SLOTS = ARC_ITEMS.length; // 13: five on the inner arc, eight on the outer one
export const INNER = 5;
export const KEEP = 'customize';
export const DEFAULT_LAYOUT = Object.freeze(ARC_ITEMS.map(item => item.id));
const KNOWN = new Set(FUNCTION_ITEMS.map(item => item.id));

// A list of function ids made whole: only known ids, each once, SLOTS of them, with `customize` among them.
export function completeLayout(list) {
  const seen = new Set();
  const kept = [];
  for (const id of Array.isArray(list) ? list : []) {
    if (typeof id === 'string' && KNOWN.has(id) && !seen.has(id) && kept.length < SLOTS) { seen.add(id); kept.push(id); }
  }
  for (const id of DEFAULT_LAYOUT) {
    if (kept.length >= SLOTS) break;
    if (!seen.has(id)) { seen.add(id); kept.push(id); }
  }
  if (!seen.has(KEEP)) kept[SLOTS - 1] = KEEP;
  return kept;
}

// The stored text (JSON) as a whole layout; null when nothing usable is stored (the default fan).
export function parseLayout(text) {
  if (typeof text !== 'string' || !text) return null;
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? completeLayout(list) : null;
  } catch { return null; }
}
export const isDefaultLayout = layout => layout.length === SLOTS && layout.every((id, index) => id === DEFAULT_LAYOUT[index]);
// What is stored for a layout: nothing (null: cleared) for the default one, else the JSON text.
export const serializeLayout = layout => (isDefaultLayout(layout) ? null : JSON.stringify(layout));

// The layout after the function `id` is chosen for `slot`: a function used in another slot swaps with this one, one used in no slot takes the place of the
// function of this slot. The change that would take `customize` out of the fan is refused (the same layout comes back).
export function chooseFunction(layout, slot, id) {
  const base = completeLayout(layout);
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS || !KNOWN.has(id) || base[slot] === id) return base;
  const next = base.slice();
  const from = base.indexOf(id);
  if (from >= 0) { next[from] = base[slot]; next[slot] = id; return next; }
  if (base[slot] === KEEP) return base;
  next[slot] = id;
  return next;
}
// The functions that are in no slot now.
export const unusedFunctions = layout => FUNCTION_ITEMS.map(item => item.id).filter(id => !completeLayout(layout).includes(id));
// The name of a slot: its arc and its place on it, from the top (`arc` 1 or 2, `index` from 1).
export const slotName = slot => (slot < INNER ? { arc: 1, index: slot + 1 } : { arc: 2, index: slot - INNER + 1 });
