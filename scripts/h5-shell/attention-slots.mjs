// SLOT for other parts of T-Attention in the Settings page (SettingsGroups.jsx draws them in its groups), for example the plugins (PluginSettings.jsx).
// A part registers its component once, from its own module:
//
//   import { registerAttentionSettings } from './attention-slots.mjs';
//   registerAttentionSettings({ id: 'plugins', order: 30, Component: PluginSlot });
//
// The component gets `side` too: 'shared' (the settings of the Shared tab: the notifiers, the language of the desktop window) or 'device' (what is installed on a device:
// the listeners, the marketplace, the desktop window's switch), and draws only that half of its controls.
// The module is imported for that side effect in screen-settings.jsx (the Settings chunk, loaded before the sheet is first drawn). The component gets { ui, opened } (the
// page store: `ui.notify`, `ui.actions`; `opened` counts the openings of the group, 0 before the first one: the group's content stays mounted while it
// is closed, so a component reads nothing while `opened` is 0) and draws its own content inside the group (headings, fields, buttons; reuse Form.jsx). When nothing is
// registered the group draws nothing extra. A second registration with the same id replaces the first.
const slots = new Map();

export function registerAttentionSettings({ id, order = 100, Component, part = '' }) {
  if (!id || typeof Component !== 'function') throw new TypeError('registerAttentionSettings needs an id and a Component');
  slots.set(id, { id, order, Component, part });
}

export const attentionSettingsSlots = () => [...slots.values()].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));

// Opens one plugin's page ({ kind, name }, see plugins-model.mjs) from outside the plugin list, for example the first-run guide. False while no list takes the
// page (Settings was never opened). The plugin list is drawn twice, the notifiers in the Plugin market group and what is installed in Plugin management; each
// registers an opener that answers whether the page is its own, and removes it with the function it gets back.
const pageOpeners = new Set();
export function setAttentionPluginPageOpener(opener) {
  pageOpeners.add(opener);
  return () => { pageOpeners.delete(opener); };
}
export const openAttentionPluginPage = page => [...pageOpeners].some(opener => opener(page) === true);
