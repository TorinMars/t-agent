// The door to the pages that open from the Settings home ("The Settings home" in docs/design/apps-and-navigation.md): the page of an app (`app:<registry id>`, AppPage.jsx),
// T-Attention's page (`feature:attention`) and the page of a plugin of the Plugin market. The stack of these pages lives in Settings.jsx (use-settings-pages.mjs, one stack
// for all of them, inside Settings, gone together with it); a row of the home opens one through `openPluginPage`, as T-Attention's first-run guide does
// (attention-slots.mjs). The older ids of an app's page (`feature:learn`, `feature:browser`, `feature:mail`) become the app's page.
import { findApp } from './apps-registry.mjs';

let opener = null;
// The stack registers itself while it is mounted; returns the function that removes it.
export function setPluginPageOpener(fn) {
  opener = fn;
  return () => { if (opener === fn) opener = null; };
}

// The page id for any id a caller may hold: `feature:learn` → `app:learn`; `app:learn` and every other id as it is.
export function pageIdOf(id) {
  if (typeof id !== 'string') return '';
  if (id === 'rules') return 'feature:attention'; // the rules page of before: the rules are on T-Attention's page
  const feature = id.match(/^feature:([a-z][a-z0-9-]*)$/);
  if (feature) { const entry = findApp(feature[1]); if (entry && entry.kind === 'app') return `app:${entry.id}`; }
  return id;
}

// Opens a page from the home; false when the stack is not mounted (Settings is closed).
export function openPluginPage(id) {
  const page = pageIdOf(id);
  return opener && page ? opener(page) : false;
}

export const isAppPage = id => typeof id === 'string' && /^app:[a-z][a-z0-9-]*$/.test(id);

// The home reads its rows again when a page opened from it is closed (an app may have been turned on or off, pinned or unpinned there).
const listeners = new Set();
export function onPagesChanged(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const notePagesChanged = () => { for (const listener of [...listeners]) listener(); };
