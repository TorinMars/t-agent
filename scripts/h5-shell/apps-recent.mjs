// Recent apps ("Server state" and "Built in step 4" in docs/design/apps-built-steps-1-5.md): when each app was opened last, kept in the shared page state as the key
// `h5-apps-recent`, a flat map { <app id>: last opened ms }. It is the person's, the same on every device and engine (the server merges two versions per app by the
// later time, `FLAT_SIGNED_MAPS` in services/page-state-merge.js, so two devices that open different apps at once keep both). The search and command bar lists the
// apps opened last in its empty state. The page notes an open of an app (the one open app `state.app` changing: `startAppsRecent`) and the bar notes the apps with no
// page of their own that it opens through their settings. Pure parts first, then the little that touches the store.
import { readShared, writeShared } from './shared-store.mjs';

export const APPS_RECENT_KEY = 'h5-apps-recent';
const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const KEEP = 24; // apps remembered: the registry has fewer; the server keeps at most 64

// The map as it is kept, checked: only app ids with a positive whole time, the newest KEEP. Anything else (a bad text, a list) is an empty map.
export function cleanRecent(value) {
  let map = value;
  if (typeof map === 'string') { try { map = JSON.parse(map); } catch { map = null; } }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const entries = Object.entries(map).filter(([id, at]) => ID.test(id) && id.length <= 40 && Number.isSafeInteger(at) && at > 0);
  entries.sort(([a, x], [b, y]) => (y - x) || (a < b ? -1 : 1));
  return Object.fromEntries(entries.slice(0, KEEP));
}

// The map with `id` opened at `now` (its time only ever grows: an older clock does not move it back); the same object when nothing changes.
export function noted(map, id, now = Date.now()) {
  if (!ID.test(id || '')) return map;
  const before = map && map[id] > 0 ? map[id] : 0;
  if (now <= before) return map;
  return cleanRecent({ ...map, [id]: Math.floor(now) });
}

// The ids opened last first, only those in `ids` (the apps that exist and are on), at most `limit`.
export function recentIds(map, ids, limit = 4) {
  const allowed = new Set(ids);
  return Object.entries(cleanRecent(map)).filter(([id]) => allowed.has(id)).slice(0, limit).map(([id]) => id);
}

export const readRecent = () => cleanRecent(readShared(APPS_RECENT_KEY));
// Remembers that an app was opened now. A change of the same minute is not written again (an app opened and closed in a row costs one write).
export function noteAppOpened(id, now = Date.now()) {
  const map = readRecent();
  if (map[id] && now - map[id] < 60000) return false;
  const next = noted(map, id, now);
  if (next === map) return false;
  writeShared(APPS_RECENT_KEY, JSON.stringify(next));
  return true;
}

// Watches the one open app (`state.app`, store.mjs) and notes each app that comes to the front, whichever door opened it (the bar, the rail, a link, the search).
export function startAppsRecent(ui) {
  let last = ui.get().app ? ui.get().app.id : null;
  const note = state => {
    const id = state.app ? state.app.id : null;
    if (id === last) return;
    last = id;
    if (id) noteAppOpened(id);
  };
  note(ui.get());
  return ui.subscribe(() => note(ui.get()));
}
