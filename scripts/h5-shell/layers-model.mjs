// The top layers without the page: which layer is open, what the pull tab may open, the order of the back steps and the pull-down decisions. Pure functions
// (test/layers-model.test.js); TopLayer.jsx, LayerPullTab.jsx, the rail and the bar draw and act on them. "The layers" in docs/design/page-navigation.md.
//
// A layer is how Settings, Mind maps, Prototypes and Learn are shown: pulled down from the top over the session page, which stays as it is underneath. The registry says which
// entries are layers (`presentation: 'layer'`, lib/apps-registry.mjs). Only one layer is open at a time: Settings is `state.settingsOpen`, an app is `state.app`.
import { LAYERS, appById } from './apps-registry.mjs';

// The layers, Settings first.
export const LAYER_ORDER = ['settings', 'protos', 'maps', 'learn'];
export const LAYER_IDS = LAYER_ORDER.filter(id => LAYERS.some(entry => entry.id === id));

// The id of the layer that is open (a layer of the registry), or null. `settingsOpen` / `app` are the store's.
export function openLayer({ settingsOpen = false, app = null } = {}) {
  if (settingsOpen) return 'settings';
  if (app && LAYER_IDS.includes(app.id)) return app.id;
  return null;
}

// The layers that can be opened now: every layer of the registry, left out when its app is off or, for Learn, while the shared switch "English learning" is off.
// `appsOn`: the ids of the apps that are on (`state.appsOn`), or null while not known; Settings is no app and always counts.
export function openableLayers({ learnEnabled = true, appsOn = null } = {}) {
  return LAYER_IDS.filter(id => !(id === 'learn' && learnEnabled === false) && (id === 'settings' || !Array.isArray(appsOn) || appsOn.includes(id)));
}

// The layer the pull tab opens: the one used last while it can be opened, else null (then the list of the apps opens: the first time).
export function pullTarget(lastLayer, ids) {
  return lastLayer && ids.includes(lastLayer) ? lastLayer : null;
}

// The back step of Back, Escape and the browser's back, one at a time. `sub`: a sub-page is open inside the layer (a Settings group, a prototype's viewer, a Learn mode).
// -> 'sub' (the sub-page goes first), 'layer' or null (nothing is open).
export function backStep({ layer = null, sub = false } = {}) {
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
