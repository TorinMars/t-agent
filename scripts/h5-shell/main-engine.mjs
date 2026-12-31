// The main engine on the page ("Main engine" in docs/design/settings-sync.md and "The Shared tab and the main engine" in docs/design/linked-device-settings.md).
// Pure functions, no React and no requests: the list of core routes (a mirror of lib/main-settings-routes.js, which is server code; test/h5-main-engine.test.js
// checks that the two agree), the mapping of a page path to `/api/main-settings/...`, the shared part of a page the main engine answers whole, what each
// failure of the main engine means, and the words of the card, the line under the tabs and the locked parts. `t` is not used here: the callers translate.
import { cleanAppsMain } from './phone-apps.mjs';

const PLUGIN_NAME = '(?!telegram/)[a-z0-9][a-z0-9-]{0,40}';
const hasField = name => body => Boolean(body) && typeof body === 'object' && !Array.isArray(body) && Object.hasOwn(body, name);

// The page routes that read or write a core group: method, anchored path without `/api`, group, optional `fields` (the body fields the main engine
// takes; the rest is the device's own) and `when(body)` (whether a write is a write of the core group at all).
export const CORE_ROUTES = Object.freeze([
  { method: 'GET', path: /^\/translate\/config$/, group: 'translate' },
  { method: 'PUT', path: /^\/translate\/config$/, group: 'translate' },
  { method: 'DELETE', path: /^\/translate\/config$/, group: 'translate' },
  { method: 'GET', path: /^\/speech\/config$/, group: 'voice' },
  { method: 'PUT', path: /^\/speech\/config$/, group: 'voice' },
  { method: 'DELETE', path: /^\/speech\/config$/, group: 'voice' },
  { method: 'GET', path: /^\/oss\/config$/, group: 'oss' },
  { method: 'PUT', path: /^\/oss\/config$/, group: 'oss' },
  { method: 'DELETE', path: /^\/oss\/config$/, group: 'oss' },
  { method: 'PUT', path: /^\/oss\/upload-provider$/, group: 'oss' },
  { method: 'GET', path: /^\/oss\/upload-backup$/, group: 'oss' },
  { method: 'PUT', path: /^\/oss\/upload-backup$/, group: 'oss' },
  { method: 'GET', path: /^\/oss\/agent-access$/, group: 'oss-agent-access' },
  { method: 'PUT', path: /^\/oss\/agent-access$/, group: 'oss-agent-access' },
  { method: 'GET', path: /^\/agent-config$/, group: 'agent-config' },
  { method: 'PUT', path: /^\/agent-config\/defaults$/, group: 'agent-config' },
  { method: 'GET', path: /^\/attention\/settings\/summary$/, group: 'attention-summary' },
  { method: 'PUT', path: /^\/attention\/settings\/summary$/, group: 'attention-summary' },
  { method: 'GET', path: /^\/attention-notify\/config$/, group: 'notify-rules' },
  { method: 'PUT', path: /^\/attention-notify\/config$/, group: 'notify-rules' },
  { method: 'GET', path: new RegExp(`^/attention/plugins/${PLUGIN_NAME}/config$`), group: 'notifier-plugins' },
  { method: 'PUT', path: new RegExp(`^/attention/plugins/${PLUGIN_NAME}/config$`), group: 'notifier-plugins' },
  { method: 'GET', path: /^\/attention\/widget\/settings$/, group: 'widget-language' },
  { method: 'PUT', path: /^\/attention\/widget\/settings$/, group: 'widget-language', fields: ['language'], when: hasField('language') },
  { method: 'GET', path: /^\/access\/settings$/, group: 'access-alerts' },
  { method: 'PUT', path: /^\/access\/settings$/, group: 'access-alerts' },
  { method: 'GET', path: /^\/claude-backends\/settings$/, group: 'claude-backends' },
  { method: 'PUT', path: /^\/claude-backends\/settings$/, group: 'claude-backends' },
  { method: 'GET', path: /^\/agent-backends\/settings$/, group: 'agent-backends' },
  { method: 'PUT', path: /^\/agent-backends\/settings$/, group: 'agent-backends' },
  { method: 'GET', path: /^\/learn\/speech\/status$/, group: 'learn-voice' },
  { method: 'PUT', path: /^\/learn\/speech\/bailian-key$/, group: 'learn-voice' },
  { method: 'DELETE', path: /^\/learn\/speech\/bailian-key$/, group: 'learn-voice' },
  { method: 'GET', path: /^\/agent-skills\/wanted$/, group: 'agent-skills-wanted' },
  { method: 'PUT', path: /^\/agent-skills\/wanted$/, group: 'agent-skills-wanted' },
  { method: 'GET', path: /^\/shared-rules$/, group: 'shared-rules' },
  { method: 'PUT', path: /^\/shared-rules$/, group: 'shared-rules' },
  { method: 'GET', path: /^\/learn\/enabled$/, group: 'learn-enabled' },
  { method: 'PUT', path: /^\/learn\/enabled$/, group: 'learn-enabled' },
  { method: 'GET', path: /^\/plugin-market\/installed$/, group: 'plugins-installed' },
  { method: 'PUT', path: /^\/plugin-market\/installed$/, group: 'plugins-installed' },
  { method: 'POST', path: /^\/plugin-market\/installed\/seed$/, group: 'plugins-installed' },
  { method: 'GET', path: /^\/apps$/, group: 'apps-enabled' },
  { method: 'PUT', path: /^\/apps\/[a-z][a-z0-9-]{0,39}$/, group: 'apps-enabled', fields: ['on'], when: hasField('on') },
]);

// The pages the main engine answers whole although only one field of them is shared: the rest (this engine's own machine list, its Telegram sender and
// recent notices, the window's switch and status) stays from this engine. Keyed by the page path.
export const SHARED_FIELD = Object.freeze({ '/agent-config': 'defaults', '/attention-notify/config': 'rules', '/attention/widget/settings': 'language' });

// A page URL split into its path without `/api` and its query string, or null for a URL that is not a page route.
export function splitUrl(url) {
  if (typeof url !== 'string' || !/^\/api\//.test(url)) return null;
  const at = url.search(/[?#]/);
  const path = (at < 0 ? url : url.slice(0, at)).slice('/api'.length);
  return { path, query: at < 0 ? '' : url.slice(at) };
}

// The entry of a request as the page writes it (exact path, like the server's `find`), or null.
export function coreEntry(method, url) {
  const parts = splitUrl(url);
  if (!parts || typeof method !== 'string') return null;
  const verb = method.toUpperCase();
  return CORE_ROUTES.find(entry => entry.method === verb && entry.path.test(parts.path)) || null;
}

// `/api/oss/config` -> `/api/main-settings/oss/config`.
export const mainUrl = url => `/api/main-settings${splitUrl(url).path}${splitUrl(url).query}`;

// A write whose body is partly the device's own (the desktop window: only `language` is shared): { main, rest }, `main` the body for the main engine
// (null when the write is not a write of the core group at all), `rest` the fields that stay on this engine (null when there are none).
export function splitWrite(entry, body) {
  if (typeof entry.when === 'function' && !entry.when(body)) return { main: null, rest: body === undefined ? null : body };
  if (!entry.fields) return { main: body, rest: null };
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const main = Object.fromEntries(entry.fields.filter(key => Object.hasOwn(given, key)).map(key => [key, given[key]]));
  const rest = Object.fromEntries(Object.entries(given).filter(([key]) => !entry.fields.includes(key)));
  return { main, rest: Object.keys(rest).length ? rest : null };
}

// The page this engine answers, with the shared field of the main engine's answer put in. Anything that is not a plain object is the main's as it is.
export function mergeShared(path, local, main) {
  const field = SHARED_FIELD[path];
  if (!field) return main;
  if (!local || typeof local !== 'object' || Array.isArray(local) || !main || typeof main !== 'object' || !Object.hasOwn(main, field)) return local || main;
  return { ...local, [field]: main[field] };
}

// ---- What a failure of the main engine means ----
// Codes of routes/main-settings.js. 'offline': the main engine cannot be reached now; 'not-linked': this engine has no link to it; 'unsupported':
// it is of an older version; 'unset' / 'stale': the page's idea of the main engine is out of date (read it again).
const KINDS = Object.freeze({
  REMOTE_OFFLINE: 'offline', REMOTE_TIMEOUT: 'offline', ENGINE_OFFLINE: 'offline', ENGINE_UNAUTHORIZED: 'offline',
  MAIN_ENGINE_NOT_LINKED: 'not-linked', MAIN_ENGINE_UNSUPPORTED: 'unsupported',
  MAIN_ENGINE_NOT_SET: 'unset', NOT_MAIN_ENGINE: 'stale', MAIN_ENGINE_ONLY: 'stale',
});
export const kindOfCode = code => (typeof code === 'string' && Object.hasOwn(KINDS, code) ? KINDS[code] : null);
// A kind that keeps the person from changing shared settings for now (the parts show this engine's copy, read-only).
export const isBlock = kind => kind === 'offline' || kind === 'not-linked' || kind === 'unsupported';

export const NO_MAIN_LINE = 'Choose the main engine first. Shared settings are changed on it and sent to every engine.';
export const SELF_LINE = 'This device is the main engine. Changes here are sent to every engine.';
export const savedOnLine = name => `Changes are saved on ${name}, the main engine, and sent to every engine.`;
export function blockLine(kind, name) {
  if (kind === 'offline') return `${name}, the main engine, is offline. Shared settings can be changed when it is back.`;
  if (kind === 'not-linked') return `This device is not linked to ${name}, the main engine. Link it to change shared settings.`;
  if (kind === 'unsupported') return `Update ${name} to change shared settings.`;
  return '';
}

// The answer of GET /api/main-engine, cleaned; null for anything else (an older server answers 404). `apps_main`: the main engine the phone apps belong
// to when it is another one (phone-apps.mjs), null otherwise.
export function normalizeView(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.candidates)) return null;
  const candidates = data.candidates.filter(entry => entry && typeof entry.instance_id === 'string' && entry.instance_id && typeof entry.name === 'string').map(entry => ({
    instance_id: entry.instance_id, name: entry.name, self: entry.self === true, online: entry.online !== false,
    supported: entry.supported === true ? true : entry.supported === false ? false : null,
    company_computer: entry.company_computer === true,
    reason: entry.reason === 'company_computer' || entry.reason === 'unsupported' ? entry.reason : null,
  }));
  const main = data.main && typeof data.main === 'object' && typeof data.main.instance_id === 'string' && data.main.instance_id
    ? {
      instance_id: data.main.instance_id, name: typeof data.main.name === 'string' && data.main.name ? data.main.name : data.main.instance_id,
      self: data.main.self === true, online: data.main.online !== false, linked: data.main.linked !== false,
      supported: data.main.supported === true ? true : data.main.supported === false ? false : null,
    }
    : null;
  return { main, candidates, apps_main: cleanAppsMain(data.apps_main) };
}

// Where shared settings stand now. `shared`: the Shared tab exists; `view`: normalizeView's answer (null: an older server or not read yet); `block`: a kind
// a call of the main engine failed with, kept until a call works again. { locked, reason, line, main }: `reason` is '' when changes can be made,
// else 'no-main', 'offline', 'not-linked' or 'unsupported'; `line` is the English line under the tabs; `main` the main engine or null.
export function sharedState({ shared, view, block = null }) {
  if (!shared || !view) return { locked: false, reason: '', line: '', main: null };
  const main = view.main;
  if (!main) return { locked: true, reason: 'no-main', line: NO_MAIN_LINE, main: null };
  if (main.self) return { locked: false, reason: '', line: SELF_LINE, main };
  const kind = !main.linked ? 'not-linked' : main.supported === false ? 'unsupported' : !main.online ? 'offline' : isBlock(block) ? block : '';
  if (kind) return { locked: true, reason: kind, line: blockLine(kind, main.name), main };
  return { locked: false, reason: '', line: savedOnLine(main.name), main };
}

// The shared parts of settings-tabs.mjs PARTS that are core configuration: they lock (read-only, values still shown) while shared settings cannot be
// changed. The other parts of the Shared tab (browser workflows and sites, "Show in task list", the usage switches, Telegram's sender, the sync status) are
// not core: they travel peer to peer as before and stay usable.
export const CORE_PARTS = Object.freeze(new Set([
  'oss', 'cos', 'bailian', 'agent-skills-wanted', 'shared-rules', 'deepseek', 'glm', 'agent-config', 'voice', 'translate', 'learn-enabled', 'notifier-plugins', 'notify-rules', 'widget-language', 'attention-summary', 'access-alerts',
]));
export const isCorePart = id => CORE_PARTS.has(id);
// Core parts that lock their own controls: a part with a control of this browser in it (the voice input switch, which must stay usable), and the rows
// that open a form (they still open while locked; the form is locked, SharedLock in DeviceTarget.jsx).
export const SELF_LOCKING = Object.freeze(new Set(['translate', 'voice', 'cos', 'oss', 'bailian', 'deepseek', 'glm']));

// ---- The card ----
export const COMPANY_NOTE = 'Company computers can’t be the main engine';
// The choices of the select: { value, name, self, online, disabled, note }. The current main engine is listed even when it is not one of the candidates
// (not linked to this engine), so the select always has its value.
export function candidateOptions(view) {
  if (!view) return [];
  const list = view.candidates.map(entry => ({
    value: entry.instance_id, name: entry.name, self: entry.self, online: entry.online, disabled: Boolean(entry.reason) && !(view.main && view.main.instance_id === entry.instance_id),
    note: entry.reason === 'company_computer' ? COMPANY_NOTE : entry.reason === 'unsupported' ? `Update ${entry.name} first` : !entry.online ? 'Offline' : '',
  }));
  if (view.main && !list.some(entry => entry.value === view.main.instance_id)) list.push({ value: view.main.instance_id, name: view.main.name, self: false, online: false, disabled: false, note: 'Not linked' });
  return list;
}

// The words of the confirmation question.
export const confirmTitle = name => `Make ${name} the main engine?`;
export const confirmText = name => `Shared settings are then changed on ${name} and sent to every engine. The copy on ${name} becomes the one every engine uses.`;
export const CONFIRM_LABEL = 'Make main engine';

// The words for a refusal of PUT /api/main-engine (the code is the server's `error`).
export function chooseError(code, name) {
  if (code === 'MAIN_ENGINE_COMPANY') return COMPANY_NOTE;
  if (code === 'MAIN_ENGINE_UNSUPPORTED') return `Update ${name} first`;
  return '';
}
