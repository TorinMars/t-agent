// The one list of "Apps and plugins" (CatalogueList.jsx in PluginMarketGroup.jsx; "Apps and plugins" in docs/design/plugin-market.md): the apps of the registry and the
// plugins of the Plugin market as rows of one shape, split into what is installed and what can be added, filtered by kind and by a search, with their counts. Also
// the engines that ignore the shared list of apps. Pure functions, no React and no requests (test/plugin-catalog.test.js runs them in Node).
import { appRows } from './command-index.mjs';
import { PINNED_MARK } from './all-apps-model.mjs';
import { KIND_WORD, pluginIcon } from './plugin-kinds.mjs';

const plain = text => text;
const list = value => (Array.isArray(value) ? value : []);
const str = value => (typeof value === 'string' ? value : '');

export const CATALOGUE_KINDS = Object.freeze([
  { key: '', label: 'All' }, { key: 'app', label: 'Apps' }, { key: 'listener', label: 'Listeners' }, { key: 'notifier', label: 'Notifiers' }, { key: 'vscode', label: 'VS Code extensions' },
]);
export { KIND_WORD };

// The chips of plugin-catalog.mjs that say something (what a row of the list shows), the most pressing first.
const STATE_CHIPS = ['failed', 'update', 'installing', 'old', 'local'];
const stateChips = chips => STATE_CHIPS.flatMap(key => list(chips).filter(chip => chip.key === key));

// Every row of the page, by name. `data`: the answer of GET /api/apps, or null while it is not read (then there are no app rows: no state is made up). `entries`:
// catalogEntries(...) of plugin-catalog.mjs; its features are not rows (the apps are the registry's, T-Attention has its row in General).
// A row: { key, page (the id of the page it opens), type: 'app' | 'plugin', kind, icon, title, translate, description, installed, installable, chips, app | entry }.
export function catalogueItems({ data = null, entries = [], t = plain } = {}) {
  const apps = data ? appRows(data).map(app => ({
    key: `app:${app.id}`, page: `app:${app.id}`, type: 'app', kind: 'app', icon: app.icon, title: t(app.title), translate: true, description: t(app.summary), words: [app.id, app.title, app.summary, ...list(app.ids)],
    installed: app.on, installable: false, chips: app.pinned ? [{ key: 'pinned', label: t(PINNED_MARK), tone: 'default' }] : [], app,
  })) : [];
  const plugins = list(entries).filter(entry => !entry.feature).map(entry => ({
    key: `plugin:${entry.id}`, page: entry.id, type: 'plugin', kind: str(entry.kind), icon: pluginIcon(entry), title: entry.title, translate: entry.translate, description: str(entry.description),
    words: [entry.name], installed: entry.installed, installable: !entry.installed && entry.market, chips: stateChips(entry.chips), entry,
  }));
  return [...apps, ...plugins].sort((a, b) => a.title.localeCompare(b.title));
}

export const catalogueCounts = items => {
  const installed = list(items).filter(item => item.installed).length;
  return { installed, available: list(items).length - installed };
};

// Whether a row passes the kind chip and every word of the search (name, what it does, in the page's language and in English).
export function itemMatches(item, { kind = '', q = '' } = {}) {
  if (kind && item.kind !== kind) return false;
  const hay = `${item.title} ${item.description} ${list(item.words).join(' ')}`.toLowerCase();
  return str(q).toLowerCase().split(/\s+/).filter(Boolean).every(word => hay.includes(word));
}

// The rows of a tab: 'installed' (the apps that are on and the installed plugins; `kept` holds the keys of apps switched off on this visit, which stay where they
// were until the tab is left) or 'available' (the rest).
export function tabItems(items, { tab = 'installed', kind = '', q = '', kept = null } = {}) {
  return list(items)
    .filter(item => (tab === 'installed' ? item.installed || Boolean(kept && kept.has(item.key)) : !item.installed))
    .filter(item => itemMatches(item, { kind, q }));
}

// The names of the engines that ignore the shared list of apps: `results` is [{ name, old }] (old: a 404 of GET /api/apps through the link, or a version without
// per-device settings).
export const olderEngines = results => list(results).filter(item => item && item.old && typeof item.name === 'string' && item.name).map(item => item.name).sort();
