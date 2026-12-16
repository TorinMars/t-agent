// The top layers without the page: which layer is open, what the launcher lists, the order of the back steps and the pull-down decisions. Pure functions
// (test/layers-model.test.js); TopLayer.jsx, LayerLauncher.jsx, Header.jsx, the rail and the bar draw and act on them. "The layers" in docs/design/page-navigation.md.
//
// A layer is how Settings, Mind maps, Prototypes and Learn are shown: pulled down from the top over the session page, which stays as it is underneath. The registry says which
// entries are layers (`presentation: 'layer'`, lib/apps-registry.mjs). Only one layer is open at a time: Settings is `state.settingsOpen`, an app is `state.app`.
import { LAYERS, appById } from './apps-registry.mjs';

// The order of the launcher and of the pull tab's first choice.
export const LAUNCHER_ORDER = ['settings', 'protos', 'maps', 'learn'];
export const LAYER_IDS = LAUNCHER_ORDER.filter(id => LAYERS.some(entry => entry.id === id));

// The id of the layer that is open (a layer of the registry), or null. `settingsOpen` / `app` are the store's.
export function openLayer({ settingsOpen = false, app = null } = {}) {
  if (settingsOpen) return 'settings';
  if (app && LAYER_IDS.includes(app.id)) return app.id;
  return null;
}

// The layers the launcher lists, in order: every layer of the registry, left out when its app is off (`appsOff`: ids) or, for Learn, while the shared switch "English learning" is off.
// Each item is { id, title, icon, summary }; the titles are English (the page translates them).
export function launcherItems({ learnEnabled = true, appsOff = [] } = {}) {
  return LAYER_IDS
    .filter(id => !(id === 'learn' && learnEnabled === false) && !appsOff.includes(id))
    .map(id => {
      const entry = appById(id);
      return { id, title: entry.title, icon: entry.icon, summary: entry.summary };
    });
}

// The layer the pull tab opens: the one used last while it is still listed, else null (then the launcher opens: the first time).
export function pullTarget(lastLayer, items) {
  return lastLayer && items.some(item => item.id === lastLayer) ? lastLayer : null;
}

// The back step of Back, Escape and the browser's back, one at a time. `sub`: a sub-page is open inside the layer (a Settings group, a prototype's viewer, a Learn mode);
// `launcher`: the small launcher sheet is open. -> 'sub' (the sub-page goes first), 'layer', 'launcher' or null (nothing is open).
export function backStep({ launcher = false, layer = null, sub = false } = {}) {
  if (launcher) return 'launcher';
  if (layer && sub) return 'sub';
  if (layer) return 'layer';
  return null;
}

// What opening a layer does to the others (one at a time): the ids that close first. Opening the one that is open closes nothing.
export function layersToClose(openId, nextId) {
  return openId && openId !== nextId ? [openId] : [];
}

// A tap on a layer's item of the bar or the rail while that layer is open closes it (the page under it is Sessions); a tap on another opens that one over it.
export const toggleLayer = (openId, id) => (openId === id ? 'close' : 'open');

// The pull down of the tab under the header (the numbers of the sheets' drags, sheet-drag.mjs): a let-go past `open` px, or a quicker move than `flick` px/ms, opens.
export const PULL_TAB = { slop: 6, open: 48, flick: 0.5, flickMinPx: 16 };
export function claimTabPull({ dx = 0, dy = 0, slop = PULL_TAB.slop }) {
  if (Math.abs(dx) < slop && Math.abs(dy) < slop) return null;
  return dy > 0 && dy >= Math.abs(dx) ? 'pull' : 'native';
}
export function releaseTabPull({ dy = 0, velocity = 0 }) {
  if (velocity >= PULL_TAB.flick && dy >= PULL_TAB.flickMinPx) return 'open';
  return dy >= PULL_TAB.open ? 'open' : 'stay';
}
