// The navigation of the page without the page: the rail's destinations and keys, the phone bar's destinations and which one is the current page. Used by
// NavRail.jsx (the wide layout), BottomNav.jsx (the phone) and the pages that sit right of the rail (NAV_WIDTH). The items come from the registry of
// destinations and apps (lib/apps-registry.mjs). See "Navigation rail" in docs/design/page-navigation.md.
import { navigation, navItem, pinnedItem } from './apps-registry.mjs';

// The navigation rail of the page (NAV_WIDTH px on the left, full height, wide layout only).
export const NAV_WIDTH = 72; // px

// ── The navigation rail ──
// The arrow keys move the focus between the rail's destinations (Up / Left: the previous, Down / Right: the next, wrapping; Home / End: the first and
// the last); Tab reaches each of them and Enter or Space opens one (they are buttons). Returns the index to focus, or -1 for another key.
export function railKey(key, index, count) {
  if (!(count > 0)) return -1;
  if (key === 'ArrowDown' || key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return -1;
}
// The destinations of the rail, top to bottom (Update and Settings sit at its bottom). Built from the registry of destinations and apps (apps-registry.mjs, "The registry"
// and "Built in step 6" in docs/design/apps-built-steps-6-11.md): the core items Sessions, Columns and Attention, then the apps that are pinned (up to RAIL_PINS, in the order of
// their pin time), each in the shape { view, id, icon, label, needsColumns?, toggle?, pinned? } (`pinned` marks an app's item: the rail draws a divider before the first).
// Columns and Mind maps are tabs of the columns view; a page that cannot show that view (a framed page: `state.columns` is null) has no Columns destination and
// opens the mind maps over the whole window. Attention is not a page: it shows or hides the T-Attention panel on the right. Learn, Prototypes and Mail are pages of
// their own over the rest (the one open app, `state.app`). Mind maps, Learn, Prototypes and Mail are on the rail only while pinned.
export const RAIL_DESTINATIONS = navigation('rail').map(entry => navItem(entry, 'rail'));
export const RAIL_PINS = 3;
export const BAR_PINS = 1;
// The pinned apps that have an item in `place` ('bar' or 'rail'), in the order of the list `pins` (the ids in the order of their pin time), at most `limit`; an id that is no
// pinnable app of the page is skipped.
export function pinnedItems(pins, place, limit) {
  const out = [];
  for (const id of Array.isArray(pins) ? pins : []) {
    const item = pinnedItem(id, place);
    if (item && !out.some(other => other.view === item.view)) out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
// `pins`: the ids of the pinned apps in the order of their pin time (`state.appPins`; the apps that are off are not in it).
export const railDestinations = (canShowColumns, pins = []) => [...RAIL_DESTINATIONS.filter(item => canShowColumns || !item.needsColumns), ...pinnedItems(pins, 'rail', RAIL_PINS)];
// The destination that is the current page (`aria-current="page"`): Settings while it is open, else Learn, else Prototypes while it is open, else the tab of the
// columns view while it is shown, else Sessions (the single view).
// `app`: the one open app of the store (`state.app`, `{ id, target }` or null).
export function railView({ settingsOpen = false, app = null, columns = null } = {}) {
  if (settingsOpen) return 'settings';
  if (app && (app.id === 'learn' || app.id === 'protos')) return app.id;
  if (columns && columns.shown) return columns.tab === 'maps' ? 'maps' : 'columns';
  return 'sessions';
}
// The phone's bottom navigation (BottomNav.jsx): Sessions, Attention, the pinned app (the first pin; nothing when no app is pinned) and Settings: four items, three without a
// pin (MD2 allows three to five; "Navigation (layout C)" in docs/design/apps-and-navigation.md). A phone has no columns view. On a phone Attention, the pinned app and
// Settings are pages of their own over the terminal page: one at a time, and Sessions is the terminal page itself. Mind maps, Learn, Prototypes and Mail are reached from the
// search, All apps or a pin; the task drawer has no Prototypes row any more. The ids are the bar's (Attention keeps the page's T-Attention id `#h5-attention`, which a phone
// has nowhere else; a pinned app keeps the id it always had: `#h5-bnav-maps`, `#h5-bnav-learn`, `#h5-bnav-protos`).
export const SETTINGS_DESTINATION = navItem(navigation('bar').find(entry => entry.id === 'settings'), 'bar');
// `pins`: the ids of the pinned apps in the order of their pin time (`state.appPins`).
export const phoneDestinations = (pins = []) => {
  const core = navigation('bar').map(entry => navItem(entry, 'bar'));
  return [...core.filter(item => item.view !== 'settings'), ...pinnedItems(pins, 'bar', BAR_PINS), ...core.filter(item => item.view === 'settings')].map(item => ({ ...item, toggle: false }));
};
// The destination that is shown on a phone: Settings, T-Attention, or the open app (Learn, Prototypes or the mind maps), else Sessions.
// `app`: the one open app (`state.app`); Mail is a dialog over the page, not a destination, so it leaves the view as it is (a pinned Mail is never the current item).
export function phoneView({ settingsOpen = false, attentionOpen = false, app = null } = {}) {
  if (settingsOpen) return 'settings';
  if (attentionOpen) return 'attention';
  if (app && (app.id === 'learn' || app.id === 'protos' || app.id === 'maps')) return app.id;
  return 'sessions';
}
