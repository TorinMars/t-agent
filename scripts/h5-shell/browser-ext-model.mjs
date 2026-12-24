// The small pure parts of Settings → Plugin market → Browser extension (BrowserExtSettings.jsx), tested in test/browser-ext-model.test.js.

// "ABCD EFGH" for reading and typing; the copied text has no space.
export const pairCodeText = code => (typeof code === 'string' && code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : String(code || ''));

// "2026-11-12 10:04" from an ISO time, or '' when there is none.
export const shortTime = value => (typeof value === 'string' && value.length >= 16 ? value.slice(0, 16).replace('T', ' ') : '');

// The name of a paired browser's kind: the Chrome extension or the T-Agent Browser app (`kind` of GET /api/browser-ext; a row without one is an extension).
export const kindLabel = browser => (browser && browser.kind === 'app' ? 'T-Agent Browser' : 'Chrome extension');

// The default choice as a radio value and back: 'extension', 'app', or 'newest' for the bridge's own rule (browser_default_v1 null).
export const defaultChoice = kind => (kind === 'extension' || kind === 'app' ? kind : 'newest');
export const defaultBody = choice => ({ default: choice === 'extension' || choice === 'app' ? choice : null });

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

// The states of the app's automatic rebuild that can still change by themselves.
export const updatePending = update => Boolean(update) && ['waiting', 'fetching', 'installing_tools', 'building', 'ready', 'installing'].includes(update.state);

// The command that builds and installs the app by hand, run from the install folder (a folder with other characters is quoted).
export function updateCommand(installDir) {
  const word = !installDir ? '' : /^[A-Za-z0-9_./~+-]+$/.test(installDir) ? installDir : `'${String(installDir).replace(/'/g, "'\\''")}'`;
  return `${word ? `cd ${word} && ` : ''}npm run build:browser-app -- --install`;
}

// The line of the automatic rebuild as [palette path, text], or null (idle, nothing known). `t` translates.
export function updateLine(update, { t = text => text, time = value => shortTime(value) } = {}) {
  if (!update) return null;
  // A download that failed waits for its next try: the reason and when that is.
  if (update.state === 'waiting' && update.reason) {
    const next = time(update.retry_at);
    return ['text.secondary', `${t(update.reason)}${next ? ` · ${t('Next try')}: ${next}` : ''}`];
  }
  if (update.state === 'fetching') return ['text.secondary', t('Getting the app’s source…')];
  if (update.state === 'installing_tools') return ['text.secondary', t('Getting the build tools…')];
  if (update.state === 'waiting' || update.state === 'building') return ['text.secondary', t('Building the new version…')];
  if (update.state === 'ready') return ['text.secondary', t('The new version is ready. It is installed when T-Agent Browser is closed.')];
  if (update.state === 'installing') {
    const step = update.step === 'copying' ? `${t('Copying')} (${Number(update.percent) || 0}%)` : t(update.step === 'restarting' ? 'Restarting' : 'Checking the new version');
    return ['text.secondary', `${t('Installing the new version')}: ${step}`];
  }
  if (update.state === 'updated') return ['success.main', `${t('Updated to the new version')}${time(update.at) ? ` · ${time(update.at)}` : ''}`];
  if (update.state === 'failed') return ['error.main', t(`Could not update the app: ${update.reason || t('Unknown')}`)];
  if (update.state === 'skipped' && update.reason) return ['text.secondary', t(update.reason)];
  return null;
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
    appInstalled: Boolean(data && data.app_installed),
    appProfileDir: data && typeof data.app_profile_dir === 'string' ? data.app_profile_dir : '',
    appUpdate: data && data.app_update && typeof data.app_update.state === 'string' ? data.app_update : null,
  };
}
