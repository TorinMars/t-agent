// The pure part of the list motion (list-motion.mjs `useListMotion`; "List motion" in docs/design/page-motion.md): given where every row of a list
// was at the last drawing and where it is now, which rows enter, which leave and which move, and by how much. No DOM here, so it is tested on its own
// (test/list-motion.test.js).
//
// A row is { top, height, parent, node }: `top` in the list's own coordinates (offsets: a slide in progress and the scroll do not count), `parent` the
// key of the row it is drawn inside (a session row inside its task row) or null, `node` its element (another element under the same key is a new row).

// More rows than this to animate at once: the list changes at once instead (the user's rule: a long list never animates row by row).
export const LIST_MOTION_MAX = 24;
// A row closer than this to its old place (px) does not move.
const STILL_PX = 1;
// The rows near the shown part of the list still animate (one row of margin); the rest of a long list changes at once.
const MARGIN_PX = 48;

const relTop = (rows, key) => {
  const row = rows.get(key);
  const parent = row.parent != null ? rows.get(row.parent) : null;
  return parent ? row.top - parent.top : row.top;
};
const seen = (row, view) => !view || (row.top + row.height >= view.top - MARGIN_PX && row.top <= view.bottom + MARGIN_PX);

// before, after: Map key -> row. options:
//   view   { top, bottom } of the shown part of the list (null: all of it is shown)
//   shown  Map key -> px: how far a row still is from its place by a move animation that runs (a change in the middle of one starts where the row is seen)
//   max    the most rows that may animate
// Returns { enter: [key], leave: [key], move: [{ key, from }], stop: [key], tooMany }: `from` is the offset (px) a moving row starts from, toward 0;
// `stop` the rows whose running move should end where they are now.
export function planListMotion(before, after, { view = null, shown = new Map(), max = LIST_MOTION_MAX } = {}) {
  const none = { enter: [], leave: [], move: [], stop: [], tooMany: false };
  if (!before || !after) return none;
  const same = key => before.has(key) && after.has(key) && before.get(key).node === after.get(key).node;
  const entering = new Set([...after.keys()].filter(key => !same(key)));
  const leaving = new Set([...before.keys()].filter(key => !same(key)));
  // A row inside a row that comes or goes comes or goes with it.
  const enter = [...entering].filter(key => !entering.has(after.get(key).parent) && seen(after.get(key), view));
  const leave = [...leaving].filter(key => !leaving.has(before.get(key).parent) && seen(before.get(key), view));
  const move = [];
  const stop = [];
  for (const key of after.keys()) {
    if (!same(key)) continue;
    const was = before.get(key);
    const now = after.get(key);
    // Inside the same parent the row moves with it, so only its own shift counts; moved to another parent, its whole shift.
    const inPlace = was.parent === now.parent && (now.parent == null || same(now.parent));
    const delta = (inPlace ? relTop(before, key) - relTop(after, key) : was.top - now.top) + (shown.get(key) || 0);
    if (Math.abs(delta) < STILL_PX) { if (shown.has(key)) stop.push(key); continue; }
    if (!seen(was, view) && !seen(now, view)) { if (shown.has(key)) stop.push(key); continue; }
    move.push({ key, from: Math.round(delta) });
  }
  if (enter.length + leave.length + move.length > max) return { ...none, stop: [...shown.keys()].filter(key => after.has(key)), tooMany: true };
  return { enter, leave, move, stop, tooMany: false };
}

// How far a move animation still has to go: `from` at its start, 0 at its end, eased by `progress` (0 to 1, the eased share of the way done).
export function remainingOffset(from, progress) {
  if (typeof progress !== 'number' || !Number.isFinite(progress)) return 0;
  return from * (1 - Math.min(1, Math.max(0, progress)));
}
