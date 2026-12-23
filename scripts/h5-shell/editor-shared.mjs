// What the Editor app keeps in the shared page state ("State kept on the server" in docs/design/file-editor.md), the same on every device and engine.
// Pure: the value in, the value out. services/page-state-merge.js merges two versions of a task's value with the same rule (`EDITOR_PREFIX`).
//
//   h5-editor:<instance id>:<task id>  { t: { <path>: [ms, order] | [ms, order, 1] | [-ms] }, a: [ms, <path>] }
//        t: every file that is open (a positive time; the third value marks a preview tab) or was closed (a negative time, so that a close on one
//        device is not undone by another's older copy); a: the active file. Merged per path by the later time.
//   h5-editor-layout { w: <side bar width>, s: <side bar shown> }    h5-editor-wrap  true | false    h5-editor-autosave  true | false
export const LAYOUT_KEY = 'h5-editor-layout';
export const WRAP_KEY = 'h5-editor-wrap';
export const AUTOSAVE_KEY = 'h5-editor-autosave';
export const SIDE_MIN = 200;
export const SIDE_MAX = 480;
export const SIDE_DEFAULT = 260;
const CLOSED_MAX = 30;
const VALUE_MAX = 15000; // under the server's 16384 characters of one key

export const taskKey = (instanceId, taskId) => (instanceId ? `h5-editor:${String(instanceId).toLowerCase()}:${taskId}` : null);
const record = value => (value && typeof value === 'object' && !Array.isArray(value) && value.t && typeof value.t === 'object' ? value : { t: {} });
const time = entry => (Array.isArray(entry) ? Math.abs(Number(entry[0])) || 0 : 0);

// The value as this page's tabs: the open files in their order, the preview one marked, and the active one.
export function decodeTabs(value) {
  const { t, a } = record(value);
  const open = Object.entries(t).filter(([, entry]) => Array.isArray(entry) && entry[0] > 0).sort(([x, m], [y, n]) => (m[1] - n[1]) || (x < y ? -1 : 1));
  const tabs = open.slice(0, 30).map(([path, entry]) => ({ path, preview: entry[2] === 1 }));
  const active = Array.isArray(a) && tabs.some(tab => tab.path === a[1]) ? a[1] : tabs.length ? tabs[tabs.length - 1].path : null;
  return { tabs, active };
}

// The stored value after this page's tabs became `model`: only what differs from `before` (the tabs this page showed until now) is written, with the
// time `now`, so a change another device made meanwhile stays. Returns null when nothing changed.
export function encodeTabs(value, before, model, now = Date.now()) {
  const current = record(value);
  const t = { ...current.t };
  let changed = false;
  const stamp = old => Math.max(now, time(old) + 1);
  const was = new Map(before.tabs.map(tab => [tab.path, tab]));
  const is = new Map(model.tabs.map(tab => [tab.path, tab]));
  for (const path of was.keys()) if (!is.has(path)) { t[path] = [-stamp(t[path])]; changed = true; }
  const moved = model.tabs.map(tab => tab.path).filter(path => was.has(path)).join('\n') !== before.tabs.map(tab => tab.path).filter(path => is.has(path)).join('\n');
  model.tabs.forEach((tab, index) => {
    const old = was.get(tab.path);
    const stored = t[tab.path];
    if (old && !moved && old.preview === tab.preview) return;
    const order = orderAt(model.tabs, index, t, old && !moved);
    t[tab.path] = [stamp(stored), old && !moved && stored && stored[0] > 0 ? stored[1] : order, ...(tab.preview ? [1] : [])];
    changed = true;
  });
  let a = current.a;
  if (model.active && model.active !== before.active) { a = [stamp(a), model.active]; changed = true; }
  if (!changed) return null;
  return trim({ t, ...(a ? { a } : {}) });
}
// A sort position between the neighbours of `index`, so inserting a tab does not rewrite the others.
function orderAt(tabs, index, t) {
  const read = tab => (tab && t[tab.path] && t[tab.path][0] > 0 ? Number(t[tab.path][1]) : null);
  const left = index > 0 ? read(tabs[index - 1]) : null;
  let right = null;
  for (let i = index + 1; i < tabs.length && right === null; i += 1) right = read(tabs[i]);
  if (left === null) return right === null ? index : right - 1;
  return right === null || right <= left ? left + 1 : (left + right) / 2;
}
function trim(value) {
  const entries = Object.entries(value.t);
  const closed = entries.filter(([, entry]) => entry[0] < 0).sort(([, x], [, y]) => time(y) - time(x)).slice(0, CLOSED_MAX);
  const open = entries.filter(([, entry]) => entry[0] > 0).sort(([, x], [, y]) => time(y) - time(x)).slice(0, 30);
  const out = { ...value, t: Object.fromEntries([...open, ...closed]) };
  while (JSON.stringify(out).length > VALUE_MAX) {
    const keys = Object.keys(out.t);
    if (!keys.length) break;
    delete out.t[keys[keys.length - 1]];
  }
  return out;
}

export function decodeLayout(value) {
  const width = Number(value && value.w);
  return { width: Number.isFinite(width) && width ? Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(width))) : SIDE_DEFAULT, shown: !(value && value.s === false) };
}
export const encodeLayout = ({ width, shown }) => ({ w: width, s: shown });
