// Opens one plugin's page of the Plugin market from outside its group, for example T-Attention's first-run guide ("Set up Telegram"). A page is
// { kind, name } (plugins-model.mjs: a notifier, a listener, the rules page) or a page id of plugin-catalog.mjs. The Plugin market group
// (PluginMarketGroup.jsx) registers the opener while it is drawn and answers whether it took the page; false while no group takes it (Settings was
// never opened): the caller then opens Settings on the page instead (`ui.actions.openSettings('telegram')`, settings-target.mjs).
const pageOpeners = new Set();
export function setAttentionPluginPageOpener(opener) {
  pageOpeners.add(opener);
  return () => { pageOpeners.delete(opener); };
}
export const openAttentionPluginPage = page => [...pageOpeners].some(opener => opener(page) === true);
