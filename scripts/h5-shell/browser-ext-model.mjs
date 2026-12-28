// The small pure parts of Settings → Plugin market → Browser extension (BrowserExtSettings.jsx), tested in test/browser-ext-model.test.js.

// "ABCD EFGH" for reading and typing; the copied text has no space.
export const pairCodeText = code => (typeof code === 'string' && code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : String(code || ''));

// "2026-11-12 10:04" from an ISO time, or '' when there is none.
export const shortTime = value => (typeof value === 'string' && value.length >= 16 ? value.slice(0, 16).replace('T', ' ') : '');

// The name of a paired browser's kind: the Chrome extension or the T-Agent Browser app (`kind` of GET /api/browser-ext; a row without one is an extension).
export const kindLabel = browser => (browser && browser.kind === 'app' ? 'T-Agent Browser' : 'Chrome extension');

// The default choice as a radio value and back: 'extension', 'app', or 'newest' for the bridge's own rule (browser_default_v1 null).
export const defaultChoice = (kind, computer = null) => (computer && computer.instance_id ? `linked:${computer.instance_id}` : kind === 'extension' || kind === 'app' ? kind : 'newest');
export const defaultBody = choice => (String(choice).startsWith('linked:') ? { default: 'linked', computer: String(choice).slice(7) } : { default: choice === 'extension' || choice === 'app' ? choice : null });

// The radios of linked computers' browsers in "Agent sessions use", from GET /api/browser-ext/linked, plus the chosen one when that list does not
// have it (it shows as offline). { value, computer, state: 'online' | 'offline' | 'not_allowed' }; computers too old are named in `older`.
export function linkedChoices(computers, chosen = null) {
  const list = (Array.isArray(computers) ? computers : []).filter(item => item && typeof item.instance_id === 'string');
  const choices = list.filter(item => item.state !== 'older').map(item => ({ value: `linked:${item.instance_id}`, computer: item.computer, state: item.state }));
  const older = list.filter(item => item.state === 'older').map(item => item.computer);
  if (chosen && chosen.instance_id && !choices.some(item => item.value === `linked:${chosen.instance_id}`)) {
    choices.push({ value: `linked:${chosen.instance_id}`, computer: chosen.name, state: 'offline' });
  }
  return { choices, older };
}

// "3 minutes ago" for the last use of this browser by another computer. `tf(template, ...values)` translates.
export function agoText(at, { t = text => text, tf, now = Date.now() } = {}) {
  const minutes = Math.floor(Math.max(0, now - Number(at)) / 60000);
  if (minutes < 1) return t('just now');
  if (minutes < 60) return minutes === 1 ? t('1 minute ago') : tf('{1} minutes ago', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? t('1 hour ago') : tf('{1} hours ago', hours);
  const days = Math.floor(hours / 24);
  return days === 1 ? t('1 day ago') : tf('{1} days ago', days);
}

// The line under a paired browser's name: the extension version, the browser, and when it was last seen (or that it is connected now).
// `t` translates the fixed words.
export function browserDetail(browser, { t = text => text } = {}) {
  if (!browser) return '';
  const parts = [];
  if (browser.version) parts.push(`${t(browser.kind === 'app' ? 'Version' : 'Extension')} ${browser.version}`);
  const kind = browser.browser && browser.browser.name;
  if (kind) parts.push(kind);
  if (browser.online) parts.push(t('Connected now'));
  else if (shortTime(browser.last_seen_at)) parts.push(`${t('Last seen')} ${shortTime(browser.last_seen_at)}`);
  else parts.push(t('Never connected'));
  return parts.join(' · ');
}

// The note under a connected browser whose extension is older than the side panel (its hello lists no `session.bind`; `side_panel` of the browser in
// GET /api/browser-ext), or '' ("Older peers" in docs/design/browser-permissions.md). An offline browser says nothing: its extension is not known.
export function sidePanelNote(browser, { t = text => text } = {}) {
  if (!browser || browser.kind === 'app' || !browser.online || browser.side_panel === true) return ''; // the app has its own panel
  return t('Update the browser extension for the side panel and permissions');
}

// The browser that was not in `before` (a list of browser ids): the one the code just paired, or null.
export function newlyPaired(before, browsers) {
  const known = new Set(before || []);
  return (Array.isArray(browsers) ? browsers : []).find(browser => browser && !known.has(browser.browser_id)) || null;
}

// The answer of GET /api/browser-ext in the shape the page uses.
export function normalizeStatus(data) {
  const browsers = data && Array.isArray(data.browsers) ? data.browsers.filter(browser => browser && typeof browser.browser_id === 'string') : [];
  return {
    browsers,
    connected: Boolean(data && data.connected),
    extensionDir: data && typeof data.extension_dir === 'string' ? data.extension_dir : '',
    extensionPresent: Boolean(data && data.extension_present),
    serverUrl: data && typeof data.server_url === 'string' && data.server_url ? data.server_url : '',
    defaultKind: data && (data.default_kind === 'extension' || data.default_kind === 'app') ? data.default_kind : null,
    defaultComputer: data && data.default_computer && typeof data.default_computer.instance_id === 'string' ? data.default_computer : null,
    remoteAccess: data && data.remote_access ? { enabled: data.remote_access.enabled === true, lastUse: data.remote_access.last_use || null } : null,
    appInstalled: Boolean(data && data.app_installed),
    appProfileDir: data && typeof data.app_profile_dir === 'string' ? data.app_profile_dir : '',
  };
}
