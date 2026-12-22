'use strict';
// The small settings file of the browser app: `browser-settings.json` in the app's own userData folder (never in the engine's data home).
// It holds two switches, whether Chrome extension support is on (default OFF; item E.1) and whether the bookmarks bar is shown (item 1.5), and the
// search engine of the address field (`search`, search-engines.js; the Settings page sets it). The search engine stays local to this install of
// the app, not synced by the engine: the app works without an engine.
// With the switch off, nothing of electron-chrome-extensions is loaded and no extension runs. "Extension support status (item E.1)" in docs/design/browser-app-extensions.md.
const path = require('node:path');
const { DEFAULT_SEARCH, normalizeSearch } = require('./search-engines');

const FILE = 'browser-settings.json';
const DEFAULTS = Object.freeze({ extensions: Object.freeze({ enabled: false }), bookmarksBar: false, search: DEFAULT_SEARCH });

// Reads the file; a missing, damaged or unexpected file gives the defaults. Only `true` turns a switch on.
function loadSettings({ fs, dir }) {
  const settings = { extensions: { ...DEFAULTS.extensions }, bookmarksBar: DEFAULTS.bookmarksBar, search: { ...DEFAULTS.search } };
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
    if (parsed && parsed.extensions && parsed.extensions.enabled === true) settings.extensions.enabled = true;
    if (parsed && parsed.bookmarksBar === true) settings.bookmarksBar = true; // item 1.5: whether the bookmarks bar is shown (Cmd+Shift+B)
    settings.search = normalizeSearch(parsed && parsed.search);
  } catch { /* defaults */ }
  return settings;
}

function saveSettings({ fs, dir }, settings) {
  const file = path.join(dir, FILE);
  const tmp = `${file}.tmp`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, extensions: { enabled: settings.extensions.enabled === true }, bookmarksBar: settings.bookmarksBar === true, search: normalizeSearch(settings.search) }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = { FILE, DEFAULTS, loadSettings, saveSettings };
