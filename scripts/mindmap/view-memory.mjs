// "Mind maps come back as you left them" (docs/design/mind-maps.md): the map that was open last, and each map's zoom and position. Pure parts.

// ── The map open last: shared page state (key LAST_KEY, the value is `<engine instance id>|<map id>`) ──
export const LAST_KEY = 'h5-mindmap-last';

export const formatLast = (instance, id) => (instance && id ? `${instance}|${id}` : null);

// `{ instance, id }` from the stored text, or null.
export function parseLast(text) {
  if (typeof text !== 'string') return null;
  const at = text.indexOf('|');
  if (at <= 0 || at === text.length - 1) return null;
  return { instance: text.slice(0, at), id: text.slice(at + 1) };
}

// Which service opens the remembered map. `sources`: [{ key, instanceId }] in the view's order; `lists`: Map(key -> { status, maps: [{ id }] }).
// A map has one id on every engine (the sync), so any listed service that has it will do; the one named by the instance id is tried first.
// Returns { state: 'open', src }, { state: 'wait' } (a list has not answered yet), or { state: 'gone' } (the lists answered and the map is not there, or its
// engine is offline: the list is shown as usual).
export function resolveLast(ref, sources, lists) {
  if (!ref) return { state: 'gone' };
  if (!sources.length) return { state: 'wait' };
  const ordered = [...sources.filter(src => src.instanceId === ref.instance), ...sources.filter(src => src.instanceId !== ref.instance)];
  let waiting = false;
  for (const src of ordered) {
    const list = lists.get(src.key);
    if (!list || list.status === 'loading') { waiting = true; continue; }
    if (list.status === 'ready' && list.maps.some(map => map.id === ref.id)) return { state: 'open', src };
  }
  return waiting ? { state: 'wait' } : { state: 'gone' };
}

// ── Zoom and position of each map: this browser only (the key depends on the size of this screen) ──
export const VIEWS_KEY = 'h5-mindmap-views';
export const VIEWS_MAX = 60; // maps remembered; the least recently left are forgotten

const finite = value => typeof value === 'number' && Number.isFinite(value);

// The stored views: { <map id>: { s, x, y, at } }, only the valid entries.
export function parseViews(text) {
  let raw = null;
  try { raw = JSON.parse(text); } catch { return {}; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, view] of Object.entries(raw)) if (view && finite(view.s) && finite(view.x) && finite(view.y) && view.s > 0) out[id] = { s: view.s, x: view.x, y: view.y, at: finite(view.at) ? view.at : 0 };
  return out;
}

// The views with `view` ({ s, x, y }) set for `id`, and at most `max` of them (the oldest by `at` dropped).
export function rememberView(views, id, view, now, max = VIEWS_MAX) {
  if (!id || !view || !finite(view.s) || !finite(view.x) || !finite(view.y) || !(view.s > 0)) return views;
  const next = { ...views, [id]: { s: view.s, x: view.x, y: view.y, at: now } };
  const ids = Object.keys(next);
  if (ids.length > max) for (const old of ids.sort((a, b) => next[a].at - next[b].at).slice(0, ids.length - max)) delete next[old];
  return next;
}

// The view to open map `id` at, or null the first time (the map is then fitted).
export const viewOf = (views, id) => (views && views[id] ? { s: views[id].s, x: views[id].x, y: views[id].y } : null);

// The zoom and position of a map from the library's transform text (`translate3d(10px, 20px, 0) scale(0.8)`), or null.
export function parseTransform(text) {
  const match = /translate3d\(\s*(-?[\d.e+-]+)px,\s*(-?[\d.e+-]+)px,\s*0(?:px)?\s*\)\s*scale\(\s*([\d.e+-]+)\s*\)/.exec(String(text || ''));
  if (!match) return null;
  const view = { x: Number(match[1]), y: Number(match[2]), s: Number(match[3]) };
  return finite(view.x) && finite(view.y) && finite(view.s) && view.s > 0 ? view : null;
}
export const transformOf = view => `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.s})`;
