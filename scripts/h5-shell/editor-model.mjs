// The tabs of one task in the Editor app and the places the person jumped between ("Tabs" and "Back and forward" in docs/design/file-editor.md).
// Pure functions on plain values: a tab list is [{ path, preview }] and the active path; nothing here reads a file.
import { isInside, movedPath } from './editor-util.mjs';

export const MAX_TABS = 30;
export const emptyTabs = () => ({ tabs: [], active: null });
export const hasTab = (model, path) => model.tabs.some(tab => tab.path === path);

// Opens `path`. A preview tab (a single click in the tree) replaces the preview tab that is there; `dirty(path)` says which tabs are kept because they were
// edited. A new tab goes right after the active one. At MAX_TABS the oldest tab without unsaved edits goes.
export function openTab(model, path, { preview = false, dirty = () => false } = {}) {
  if (hasTab(model, path)) {
    return { tabs: model.tabs.map(tab => (tab.path === path && !preview && tab.preview ? { path, preview: false } : tab)), active: path };
  }
  const tabs = model.tabs.slice();
  const replaced = preview ? tabs.findIndex(tab => tab.preview && !dirty(tab.path)) : -1;
  if (replaced >= 0) tabs[replaced] = { path, preview: true };
  else {
    const at = tabs.findIndex(tab => tab.path === model.active);
    tabs.splice(at < 0 ? tabs.length : at + 1, 0, { path, preview });
  }
  while (tabs.length > MAX_TABS) {
    const drop = tabs.findIndex(tab => tab.path !== path && !dirty(tab.path));
    if (drop < 0) break;
    tabs.splice(drop, 1);
  }
  return { tabs, active: path };
}
export const keepTab = (model, path) => (model.tabs.some(tab => tab.path === path && tab.preview) ? { ...model, tabs: model.tabs.map(tab => (tab.path === path ? { path, preview: false } : tab)) } : model);

// Closes `paths`; the active tab goes to its right neighbour, else the left one.
export function closeTabs(model, paths) {
  const gone = new Set(paths);
  const tabs = model.tabs.filter(tab => !gone.has(tab.path));
  if (tabs.length === model.tabs.length) return model;
  let active = model.active;
  if (gone.has(active)) {
    const at = model.tabs.findIndex(tab => tab.path === active);
    const next = model.tabs.slice(at + 1).find(tab => !gone.has(tab.path)) || model.tabs.slice(0, at).reverse().find(tab => !gone.has(tab.path));
    active = next ? next.path : null;
  }
  return { tabs, active };
}
export const othersOf = (model, path) => model.tabs.filter(tab => tab.path !== path).map(tab => tab.path);
export const savedOf = (model, dirty) => model.tabs.filter(tab => !dirty(tab.path)).map(tab => tab.path);

// A file or folder was renamed or moved: every tab inside follows.
export function renameTabs(model, from, to) {
  if (!model.tabs.some(tab => isInside(tab.path, from))) return model;
  const seen = new Set();
  const tabs = model.tabs.map(tab => ({ path: movedPath(tab.path, from, to), preview: tab.preview })).filter(tab => !seen.has(tab.path) && seen.add(tab.path));
  return { tabs, active: model.active ? movedPath(model.active, from, to) : null };
}

// Back and forward between places { path, line, column }. `go(place)` records a jump: what was ahead is dropped. `leave(place)` notes where the person
// was before jumping away (it replaces the current entry's position in the same file).
export const HISTORY_MAX = 50;
export function createHistory() {
  let list = [];
  let at = -1;
  const same = (a, b) => a && b && a.path === b.path && a.line === b.line;
  return {
    go(from, to) {
      if (from) {
        if (at >= 0 && list[at].path === from.path) list[at] = from;
        else { list = list.slice(0, at + 1); list.push(from); at = list.length - 1; }
      }
      if (same(list[at], to)) return;
      list = list.slice(0, at + 1);
      list.push(to);
      if (list.length > HISTORY_MAX) list = list.slice(-HISTORY_MAX);
      at = list.length - 1;
    },
    // `here`: where the person is now, kept in the entry that is left.
    back(here) {
      if (at <= 0) return null;
      if (here && list[at].path === here.path) list[at] = here;
      at -= 1;
      return list[at];
    },
    forward(here) {
      if (at >= list.length - 1) return null;
      if (here && list[at].path === here.path) list[at] = here;
      at += 1;
      return list[at];
    },
    canBack: () => at > 0,
    canForward: () => at >= 0 && at < list.length - 1,
    rename(from, to) { list = list.map(item => ({ ...item, path: movedPath(item.path, from, to) })); },
  };
}
