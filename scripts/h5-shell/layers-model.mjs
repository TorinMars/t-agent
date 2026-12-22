// The top layers without the page: which layer is open and the order of the back steps. Pure functions
// (test/layers-model.test.js); TopLayer.jsx, the rail and the bar draw and act on them. "The layers" in docs/design/page-navigation.md.
//
// A layer is how Settings, Mind maps, Prototypes and Learn are shown: pulled down from the top over the session page, which stays as it is underneath. The registry says which
// entries are layers (`presentation: 'layer'`, lib/apps-registry.mjs). Only one layer is open at a time: Settings is `state.settingsOpen`, an app is `state.app`.
import { LAYERS, appById } from './apps-registry.mjs';

// The layers, Settings first.
export const LAYER_ORDER = ['settings', 'protos', 'maps', 'learn', 'editor'];
export const LAYER_IDS = LAYER_ORDER.filter(id => LAYERS.some(entry => entry.id === id));

// The id of the layer that is open (a layer of the registry), or null. `settingsOpen` / `app` are the store's.
export function openLayer({ settingsOpen = false, app = null } = {}) {
  if (settingsOpen) return 'settings';
  if (app && LAYER_IDS.includes(app.id)) return app.id;
  return null;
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
