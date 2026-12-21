// The catalogue of the Plugin market (Settings › Shared › Plugin market; "The Plugin market" in docs/design/plugin-market.md): the rows of its two tabs,
// Installed and Market, the page of each plugin with its sections (About, Settings, Every device, This device), the status of each engine and the line of
// the device tab. Pure functions, no React and no requests (test/plugin-catalog.test.js runs them in Node). The labels are English keys of
// public/js/i18n-zh-ui.js; plugin names, versions and descriptions from a manifest or an index are plugin content and are not translated.
//
// Inputs, each null while it is not read (or on an older server):
//   local    this engine's GET /api/plugin-market/status: { plugins: [{ name, kind, builtIn, installed, version, state, code?, message? }] }
//   overview normalizePlugins(GET /api/attention/plugins) of plugins-model.mjs: { listeners, notifiers } with each one's setup state
//   market   normalizeMarket(GET /api/attention/market) of market-model.mjs: { plugins: [entry] } (every plugin of the indexes and the installed ones)
//   list     GET /api/plugin-market/installed: { plugins: { <name>: { installed, kind, source, version, commit, at, by } } } (the shared list)
//   engines  [{ key, name, self, online, supported, status, failure }] (engineRows below), every engine that can report
//   learn    false while English learning is turned off (state.learnEnabled)

import { appById } from './apps-registry.mjs';

const plain = text => text;
const list = value => (Array.isArray(value) ? value : []);
const str = value => (typeof value === 'string' ? value : '');

// The parts of T-Agent that are plugins of the market without a folder of their own: built into every engine, with their settings in their page.
// `settings` and `device` name the parts (settings-tabs.mjs PARTS) drawn in the page's Settings and This device sections, in order.
export const FEATURES = Object.freeze([
  { id: 'feature:browser', title: 'Browser extension', description: 'Lets agent sessions use your Chrome through tcli browser: the skill, the workflows they run again and the site library.', settings: ['browser-skill', 'browser-workflows', 'browser-sites', 'browser-app', 'browser-app-default', 'browser-app-profile'], device: ['browser-ext'] },
  { id: 'feature:attention', title: 'T-Attention', description: 'The list of tasks that need you: the setup guide, the notifiers that tell you, their rules and the AI summary.', settings: ['attention-guide', 'notifier-plugins', 'notify-rules', 'attention-summary'], device: [] },
  { id: 'feature:mail', title: 'Mail', description: 'Read your QQ Mail, 163, Gmail and other mailboxes in T-Agent, and let agent sessions read them with tcli mail. Reading never marks a message read, and nothing is deleted or sent.', settings: ['mail-accounts'], device: [] },
  { id: 'feature:learn', title: 'English learning', description: 'Learn and its reminders, on every device. Your progress is kept when it is uninstalled.', settings: ['learn-enabled', 'learn-settings'], device: [], removable: true },
]);
// The built-in plugins of T-Agent (plugins/ of the install) with a name a person reads, and the parts of their pages.
export const BUILT_IN = Object.freeze({
  claude: { title: 'Claude listener', settings: [], device: ['listeners'] },
  email: { title: 'Email', settings: ['notifier-config'], device: [] },
  telegram: { title: 'Telegram', settings: ['telegram'], device: [] },
  android: { title: 'Android app notifications', settings: ['notifier-config'], device: [] },
  widget: { title: 'Desktop window (macOS)', settings: ['notifier-config', 'widget-language'], device: ['widget-enabled'] },
  't-agent-vscode': { title: 'VS Code extension', settings: [], device: ['vscode-install'] },
});
export const RULES_PAGE_ID = 'rules';
// The page "Manage apps" (AppsManage.jsx): the apps of the registry with their switches. A page of the Plugin market group like the rules, opened by its row above the tabs.
export const APPS_PAGE_ID = 'apps';
export const KIND_TEXT = { feature: 'Built into T-Agent', listener: 'Listener', notifier: 'Notifier', vscode: 'VS Code extension' };
export const MARKET_KINDS = Object.freeze([
  { key: '', label: 'All' }, { key: 'feature', label: 'Features' }, { key: 'listener', label: 'Listeners' }, { key: 'notifier', label: 'Notifiers' }, { key: 'vscode', label: 'VS Code extensions' },
]);

const featureOf = id => FEATURES.find(feature => feature.id === id) || null;
export const isFeature = id => Boolean(featureOf(id));

// The title of a page: a feature's or a built-in plugin's own words (translated), else the plugin's name (not translated: `translate` false).
export function pageTitle(id, { t = plain } = {}) {
  if (id === RULES_PAGE_ID) return { text: t('Message and call rules'), translate: true };
  if (id === APPS_PAGE_ID) return { text: t('Manage apps'), translate: true };
  const app = typeof id === 'string' && id.startsWith('app:') ? appById(id.slice(4)) : null;
  if (app) return { text: t(app.title), translate: true };
  const feature = featureOf(id);
  if (feature) return { text: t(feature.title), translate: true };
  if (BUILT_IN[id]) return { text: t(BUILT_IN[id].title), translate: true };
  return { text: str(id), translate: false };
}

// ---- Every engine ----

// The engines whose status a page shows: this one first, then each linked device by name. `devices`: the linked devices of the settings tabs
// ({ id, name, online, supported }); `statuses`: { local: answer | { failure }, <device id>: answer | { failure } } with `failure` 'old' (an engine too
// old to install plugins from here), 'offline', 'error' or 'loading'.
export function engineRows({ localName = '', devices = [], statuses = {} } = {}) {
  const row = (key, name, self, online, supported) => {
    const answer = statuses[key];
    const failure = !online ? 'offline' : supported === false ? 'old' : !answer ? 'loading' : answer.failure || (answer.supported === true ? '' : 'old');
    return { key, name, self, online, supported, status: failure ? null : answer, failure };
  };
  const local = row('local', localName || 'This device', true, true, true);
  const others = list(devices).map(device => row(String(device.id), str(device.name), false, Boolean(device.online), device.supported));
  return [local, ...others.sort((a, b) => a.name.localeCompare(b.name))];
}

// One engine's state of one plugin: { state, version, message, retry } with state builtin | installed | installing | pending | failed | absent | kept |
// offline | old | loading | unknown.
export function engineState(engine, name) {
  if (!engine || engine.failure) return { state: engine ? engine.failure : 'unknown', version: '', message: '', retry: false };
  const entry = list(engine.status && engine.status.plugins).find(item => item && item.name === name);
  if (!entry) return { state: 'absent', version: '', message: '', retry: false };
  return { state: str(entry.state) || (entry.installed ? 'installed' : 'absent'), version: str(entry.version), message: str(entry.message), retry: entry.state === 'failed' };
}

export const STATE_TEXT = {
  builtin: 'Built in', installed: 'Installed', installing: 'Installing…', pending: 'Waiting to install', failed: 'Failed', absent: 'Not installed', kept: 'A linked folder: left as it is',
  offline: 'Offline: not reported', old: 'Needs an update', loading: 'Checking…', unknown: 'Not reported',
};
export const STATE_TONE = { builtin: 'default', installed: 'success', installing: 'primary', pending: 'primary', failed: 'error', absent: 'default', kept: 'warning', offline: 'default', old: 'warning', loading: 'default', unknown: 'default' };

// The rows of the "Every device" section of a page: one per engine.
export function deviceRows(name, engines, { t = plain } = {}) {
  return list(engines).map(engine => {
    const one = engineState(engine, name);
    const line = one.state === 'old' ? t(`${engine.name} needs an update to install plugins from here`)
      : one.state === 'failed' ? (one.message || t('Failed'))
        : one.version && (one.state === 'installed' || one.state === 'builtin') ? `${t(STATE_TEXT[one.state])} · ${one.version}` : t(STATE_TEXT[one.state] || STATE_TEXT.unknown);
    return { key: engine.key, name: engine.name, self: engine.self, state: one.state, tone: STATE_TONE[one.state] || 'default', label: t(STATE_TEXT[one.state] || STATE_TEXT.unknown), line, retry: one.retry };
  });
}

// The chips a plugin of the shared list gets from the engines: failed on some, still installing, or one or more engines too old for it.
function engineChips(name, engines, { t = plain } = {}) {
  const states = list(engines).map(engine => ({ engine, ...engineState(engine, name) }));
  const chips = [];
  const failed = states.filter(item => item.state === 'failed').map(item => item.engine.name);
  if (failed.length) chips.push({ key: 'failed', label: t(`Failed on ${failed.join(', ')}`), tone: 'error' });
  if (states.some(item => item.state === 'installing' || item.state === 'pending')) chips.push({ key: 'installing', label: t('Installing…'), tone: 'primary' });
  if (states.some(item => item.state === 'old')) chips.push({ key: 'old', label: t('Not on every device'), tone: 'warning' });
  return chips;
}

// ---- The rows of the two tabs ----

// The plugins of this engine by name, from its status (or from the overview of an older server, which has no status route).
function hereByName(local, overview) {
  const out = new Map();
  for (const entry of list(local && local.plugins)) if (entry && entry.name) out.set(entry.name, entry);
  if (!local && overview) {
    for (const listener of list(overview.listeners)) out.set(listener.name, { name: listener.name, kind: 'listener', builtIn: Boolean(BUILT_IN[listener.name]), installed: true, version: str(listener.version), state: BUILT_IN[listener.name] ? 'builtin' : 'installed' });
    for (const notifier of list(overview.notifiers)) out.set(notifier.name, { name: notifier.name, kind: 'notifier', builtIn: Boolean(BUILT_IN[notifier.name]), installed: true, version: str(notifier.version), state: BUILT_IN[notifier.name] ? 'builtin' : 'installed' });
  }
  return out;
}

const overviewOf = (overview, name) => [...list(overview && overview.notifiers), ...list(overview && overview.listeners)].find(item => item.name === name) || null;
const descriptionOf = (name, overview, marketEntry, here) => str(marketEntry && marketEntry.description) || str((overviewOf(overview, name) || {}).description) || str(here && here.description);

// All the plugins of the catalogue: { id, name, kind, title, translate, description, builtIn, feature, installed (on every device, or on this one for a
// plugin outside the list), shared (in the shared list), local (installed on this device only: a linked folder), market (an index lists it), update,
// version, chips }. Built-in features first, then the built-in plugins, then the market's, each by title.
export function catalogEntries({ local = null, overview = null, market = null, list: shared = null, engines = [], learn = true, t = plain } = {}) {
  const here = hereByName(local, overview);
  const wanted = (shared && shared.plugins) || {};
  const inMarket = new Map(list(market && market.plugins).map(entry => [entry.name, entry]));
  const out = [];
  for (const feature of FEATURES) {
    const installed = feature.id === 'feature:learn' ? learn !== false : true;
    out.push({ id: feature.id, name: feature.id, kind: 'feature', title: t(feature.title), translate: true, description: t(feature.description), builtIn: !feature.removable, feature: true, installed, shared: false, local: false, market: true, update: false, version: '', chips: [installed ? { key: feature.removable ? 'installed' : 'builtIn', label: t(feature.removable ? 'Installed' : 'Built in'), tone: feature.removable ? 'success' : 'default' } : { key: 'absent', label: t('Not installed'), tone: 'default' }] });
  }
  const builtIns = [...here.values()].filter(entry => entry.builtIn).sort((a, b) => pageTitle(a.name, { t }).text.localeCompare(pageTitle(b.name, { t }).text));
  for (const entry of builtIns) {
    const title = pageTitle(entry.name, { t });
    out.push({ id: entry.name, name: entry.name, kind: entry.kind, title: title.text, translate: title.translate, description: descriptionOf(entry.name, overview, inMarket.get(entry.name), entry), builtIn: true, feature: false, installed: true, shared: false, local: false, market: inMarket.has(entry.name), update: false, version: str(entry.version), chips: [{ key: 'builtIn', label: t('Built in'), tone: 'default' }] });
  }
  const names = new Set([...Object.keys(wanted), ...[...here.values()].filter(entry => !entry.builtIn).map(entry => entry.name), ...inMarket.keys()]);
  const others = [];
  for (const name of names) {
    if (out.some(entry => entry.id === name)) continue;
    const entry = wanted[name] || null;
    const mine = here.get(name) || null;
    const listed = inMarket.get(name) || null;
    if (listed && listed.builtIn) continue;
    const local = Boolean(mine && (mine.origin === 'link' || mine.state === 'kept') && !(entry && entry.installed));
    const installed = Boolean(entry ? entry.installed : mine && mine.installed);
    const kind = str((entry && entry.kind) || (mine && mine.kind) || (listed && listed.kind));
    const update = Boolean(listed && listed.updateAvailable);
    const chips = [];
    if (installed && local) chips.push({ key: 'local', label: t('This device only'), tone: 'warning' });
    else if (installed) chips.push({ key: 'installed', label: t('Installed'), tone: 'success' });
    else chips.push({ key: 'absent', label: t('Not installed'), tone: 'default' });
    if (installed && entry && entry.installed) chips.push(...engineChips(name, engines, { t }));
    if (update && installed) chips.push({ key: 'update', label: t('Update available'), tone: 'warning' });
    others.push({ id: name, name, kind, title: name, translate: false, description: descriptionOf(name, overview, listed, mine), builtIn: false, feature: false, installed, shared: Boolean(entry && entry.installed), local, market: Boolean(listed && listed.inIndex !== false), update, version: str((mine && mine.version) || (listed && (listed.installedVersion || listed.version)) || (entry && entry.version)), chips });
  }
  others.sort((a, b) => a.title.localeCompare(b.title));
  return [...out, ...others];
}

// The Installed tab: every plugin that is installed (on every device, or on this one only).
export const installedRows = entries => list(entries).filter(entry => entry.installed);

// The Market tab: every plugin, installed or not, with Install for one that is not, else Open; filtered by kind and by every word of the search.
export function marketRows(entries, { q = '', kind = '' } = {}) {
  const words = str(q).toLowerCase().split(/\s+/).filter(Boolean);
  return list(entries)
    .filter(entry => !kind || entry.kind === kind)
    .filter(entry => !words.length || words.every(word => `${entry.title} ${entry.name} ${entry.description}`.toLowerCase().includes(word)))
    .map(entry => ({ ...entry, action: entry.installed ? 'open' : entry.feature || entry.market ? 'install' : 'open' }));
}

// ---- One plugin's page ----

// The sections of a page and the parts in each: { about: true, settings: [part], devices: boolean, device: [part], removable, removeShared }.
// `devices` (every engine's status) for the plugins every engine has: built-in ones and the ones of the shared list; a feature has none. `removable`: a
// plugin of the shared list or a feature that can be uninstalled (English learning); a built-in plugin cannot be removed (its page says so).
export function pageSections(entry) {
  if (!entry) return null;
  const feature = featureOf(entry.id);
  if (feature) return { settings: [...feature.settings], devices: false, device: [...feature.device], removable: Boolean(feature.removable), builtIn: !feature.removable };
  const builtIn = BUILT_IN[entry.id];
  if (builtIn && entry.builtIn) return { settings: [...builtIn.settings], devices: true, device: [...builtIn.device], removable: false, builtIn: true };
  const settings = entry.kind === 'notifier' && entry.installed ? ['notifier-config'] : [];
  // A listener of the market is set up on each machine like the Claude listener (its login and hooks): This device; a VS Code extension is installed into
  // this machine's VS Code.
  const device = !entry.installed ? [] : entry.kind === 'vscode' ? ['vscode-install'] : entry.kind === 'listener' ? ['listeners'] : [];
  return { settings, devices: Boolean(entry.shared), device, removable: entry.installed, builtIn: false };
}

// The page a part of settings-tabs.mjs lives in, for a deep link (`ui.actions.openSettings(<part>)`), or '' for a part of no page.
export function pageOfPart(part) {
  if (part === 'apps-manage') return APPS_PAGE_ID;
  for (const feature of FEATURES) if (feature.settings.includes(part) || feature.device.includes(part)) return feature.id === 'feature:attention' ? feature.id : feature.id.replace('feature:', 'app:'); // T-Attention keeps its page; the other features are apps now
  for (const [name, page] of Object.entries(BUILT_IN)) if (page.settings.includes(part) || page.device.includes(part)) return name;
  return '';
}

// ---- The device tab ----

// "Plugins on this device": the plugins of the market on the device of the tab (not the built-in ones) with their state, and one summary line.
export function deviceSummary(status, { t = plain } = {}) {
  const plugins = list(status && status.plugins).filter(item => item && !item.builtIn && item.state !== 'absent');
  const count = state => plugins.filter(item => item.state === state).length;
  const parts = [];
  const installed = count('installed');
  parts.push(installed === 1 ? t('1 plugin installed') : t(`${installed} plugins installed`));
  if (count('installing') + count('pending')) parts.push(t(`${count('installing') + count('pending')} still installing`));
  if (count('failed')) parts.push(t(`${count('failed')} failed to install`));
  return { line: plugins.length ? parts.join(' · ') : t('No plugins from the market on this device'), rows: plugins.map(item => ({ name: item.name, state: item.state, tone: STATE_TONE[item.state] || 'default', label: t(STATE_TEXT[item.state] || STATE_TEXT.unknown), version: str(item.version), message: str(item.message) })) };
}

// ---- Writing the shared list ----

// The entry the page sends when a plugin of the market is installed from it: its kind, where it came from (its index, or the Git address) and the version and
// commit that were installed, or null when it cannot go into the list (a linked folder).
export function listEntryFor(plugin) {
  if (!plugin || plugin.dev || plugin.origin === 'link') return null;
  const source = plugin.source || {};
  if (!['listener', 'notifier', 'vscode'].includes(plugin.kind)) return null;
  if (source.type === 'git') return source.url ? { installed: true, kind: plugin.kind, source: { type: 'git', url: source.url, ref: str(source.ref), path: str(source.path) }, version: str(plugin.version), commit: str(source.commit) } : null;
  return { installed: true, kind: plugin.kind, source: { type: 'index' }, version: str(plugin.version), commit: str(source.commit) };
}
