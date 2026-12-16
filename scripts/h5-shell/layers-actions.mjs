// What a tap on a layer does: opens it over the session page, after the page that is open goes away ("The layers" in docs/design/page-navigation.md). Used by the launcher, the pull tab, the
// rail and the bar (a second tap on the open layer's item closes it). The page's own doors do the opening (`ui.actions`: openSettings, openLearn, openPrototypes, openMindmaps).
import { APP_CLOSERS, APP_DOORS } from './app-doors.mjs';
import { noteAppOpened } from './apps-recent.mjs';
import { layersToClose, openLayer, toggleLayer } from './layers-model.mjs';

// Closes the layer that is open (Settings through its close action, an app through its closer, the mind maps flush a waiting save).
export function closeLayer(ui) {
  const state = ui.get();
  const open = openLayer(state);
  if (open === 'settings') { if (ui.actions.closeSettings) ui.actions.closeSettings(); } else if (open && ui.actions[APP_CLOSERS[open]]) ui.actions[APP_CLOSERS[open]]();
}

// Opens layer `id` (one of layers-model.mjs LAYER_IDS). One at a time: the open one closes first; T-Attention (a page or a panel) goes away; the launcher closes.
export function openLayerById(ui, id) {
  const state = ui.get();
  const open = openLayer(state);
  if (state.layerLauncher) ui.set({ layerLauncher: false });
  if (open === id) return;
  if (state.attention && state.attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
  for (const other of layersToClose(open, id)) {
    if (other === 'settings') { if (ui.actions.closeSettings) ui.actions.closeSettings(); } else if (ui.actions[APP_CLOSERS[other]]) ui.actions[APP_CLOSERS[other]]();
  }
  if (id === 'settings') { if (ui.actions.openSettings) ui.actions.openSettings(); return; }
  if (ui.actions[APP_DOORS[id]]) { ui.actions[APP_DOORS[id]](); noteAppOpened(id); }
}

// A tap on a layer's item of the rail or the bar: opens it, or closes it when it is the one that is open (the page under it is Sessions).
export function chooseLayer(ui, id) {
  if (toggleLayer(openLayer(ui.get()), id) === 'close') closeLayer(ui); else openLayerById(ui, id);
}
