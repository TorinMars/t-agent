// The navigation of the page without the page: the rail's destinations and keys, the phone bar's destinations and which one is the current page. Used by
// NavRail.jsx (the wide layout), BottomNav.jsx (the phone) and the pages that sit right of the rail (NAV_WIDTH). The items come from the registry of
// destinations and apps (lib/apps-registry.mjs). See "Navigation rail" in docs/design/page-navigation.md.
import { appById, appIdsFor, navigation, navItem, pinnedItem } from './apps-registry.mjs';

// The navigation rail of the page (on the left, full height, wide layout only): icons over labels in touch input mode, icons only on a computer
// (`isCompact`). The page's own offsets use `--h5-nav-width` (public/css/h5.css), which holds the same two numbers.
export const NAV_WIDTH = 72; // px, touch input mode
export const NAV_WIDTH_COMPACT = 48; // px, a computer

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
// in docs/design/apps-built-steps-6-11.md and "Navigation (layout C)" in docs/design/apps-and-navigation.md): the core items Sessions and Attention, then every app that is
// on and has a screen of its own, the pinned ones first in the order of their pins and the others in the registry's order (the rail never reorders itself by use), each in
// the shape { view, id, icon, label, name?, toggle?, pinned? }. What does not fit the window's height is left to the Apps button after them (`railFit`).
// Attention is not a page: it shows or hides the T-Attention panel on the right. The apps are pages of their own over the rest (the one open app, `state.app`).
export const RAIL_DESTINATIONS = navigation('rail').map(entry => navItem(entry, 'rail'));
export const BAR_PINS = 1; // the phone bar shows the first pin
export const RAIL_APPS_ITEM = Object.freeze({ view: 'apps', id: 'h5-nav-apps', icon: 'apps', label: 'Apps' });
export const BAR_APPS_ITEM = Object.freeze({ view: 'apps', id: 'h5-bnav-apps', icon: 'apps', label: 'Apps' });
export const RAIL_ITEM_PX = 56;
export const RAIL_GAP_PX = 4;
// The pinned apps that have an item in `place` ('bar' or 'rail'), in the order of the list `pins` (the ids in the order of their pin time), at most `limit`; an id that is no
// pinnable app of the page is skipped.
export function pinnedItems(pins, place, limit = Infinity) {
  const out = [];
  for (const id of Array.isArray(pins) ? pins : []) {
    if (out.length >= limit) break;
    const item = pinnedItem(id, place);
    if (item && !out.some(other => other.view === item.view)) out.push(item);
  }
  return out;
}
// Whether an app is on, from the list of the apps that are on (`state.appsOn`), or from the registry's default while nothing is known. Learn follows its switch at once.
function isShown(id, on, learnOn) {
  if (id === 'learn' && !learnOn) return false;
  if (Array.isArray(on)) return on.includes(id);
  const entry = appById(id);
  return Boolean(entry) && entry.default === 'on';
}
// The app items of the rail: `pins` as above, `on` the ids of the apps that are on (null: not known yet; a pinned app then counts as on).
export function railApps({ pins = [], on = null, learnOn = true } = {}) {
  const pinned = pinnedItems(pins, 'rail').filter(item => (Array.isArray(on) ? on.includes(item.view) : true) && (item.view !== 'learn' || learnOn));
  const taken = new Set(pinned.map(item => item.view));
  const others = appIdsFor('rail').filter(id => !taken.has(id) && isShown(id, on, learnOn)).map(id => navItem(appById(id), 'rail'));
  return [...pinned, ...others];
}
export const railDestinations = (options = {}) => [...RAIL_DESTINATIONS, ...railApps(options)];
// How many of `count` app items fit in `height` px, keeping a place for the Apps button after them.
export function railFit(height, count, { item = RAIL_ITEM_PX, gap = RAIL_GAP_PX } = {}) {
  const places = Math.floor((height + gap) / (item + gap)) - 1;
  return Math.max(0, Math.min(count, places || 0));
}
// Whether the Apps button stands for the current page: an app is open (`view`) and has no item of its own among `shown` (the views of the items drawn).
export const appsIsCurrent = (view, shown) => appIdsFor('rail').includes(view) && !shown.includes(view);
// The destination that is the current page (`aria-current="page"`): Settings while it is open, else the open app that has a screen of its own, else Sessions.
// `app`: the one open app of the store (`state.app`, `{ id, target }` or null).
export function railView({ settingsOpen = false, app = null } = {}) {
  if (settingsOpen) return 'settings';
  if (app && appIdsFor('rail').includes(app.id)) return app.id;
  return 'sessions';
}
// The phone's bottom navigation (BottomNav.jsx): Sessions, Attention, the pinned app (the first pin; nothing when no app is pinned), Apps (the sheet of every app) and
// Settings: five items, four without a pin (MD2 allows three to five; "Navigation (layout C)" in docs/design/apps-and-navigation.md). On a phone Attention, the apps and
// Settings are pages of their own over the terminal page: one at a time, and Sessions is the terminal page itself. The ids are the bar's (Attention keeps the page's
// T-Attention id `#h5-attention`, which a phone has nowhere else; a pinned app keeps the id it always had: `#h5-bnav-maps`, `#h5-bnav-learn`, `#h5-bnav-protos`).
export const SETTINGS_DESTINATION = navItem(navigation('bar').find(entry => entry.id === 'settings'), 'bar');
// `pins`: the ids of the pinned apps in the order of their pin time (`state.appPins`).
export const phoneDestinations = (pins = []) => {
  const core = navigation('bar').map(entry => navItem(entry, 'bar'));
  return [...core.filter(item => item.view !== 'settings'), ...pinnedItems(pins, 'bar', BAR_PINS), BAR_APPS_ITEM, ...core.filter(item => item.view === 'settings')].map(item => ({ ...item, toggle: false }));
};
// The destination that is shown on a phone: Settings, T-Attention, or the open app that has a screen of its own, else Sessions.
export function phoneView({ settingsOpen = false, attentionOpen = false, app = null } = {}) {
  if (settingsOpen) return 'settings';
  if (attentionOpen) return 'attention';
  if (app && appIdsFor('bar').includes(app.id)) return app.id;
  return 'sessions';
}
