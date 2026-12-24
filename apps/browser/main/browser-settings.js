'use strict';
// The small settings file of the browser app: `browser-settings.json` in the app's own userData folder (never in the engine's data home).
// Every setting is one row of FIELDS below: its place in the file, its default and the function that turns whatever the file (or a request of the
// Settings page) holds into a valid value. The settings stay local to this install of the app, not synced by the engine: the app works without an
// engine. "Settings" in docs/design/browser-app-data.md.
const path = require('node:path');
const { DEFAULT_SEARCH, normalizeSearch } = require('./search-engines');
const { ZOOM_LEVELS, DEFAULT_ZOOM } = require('./zoom-store');

const FILE = 'browser-settings.json';
const LANGUAGES = Object.freeze(['system', 'en', 'zh']);
const STARTUP = Object.freeze(['continue', 'newtab']);
const MAX_HIDDEN = 200;

// Only `true` turns a switch on that is off by default, only `false` turns off one that is on by default.
const off = value => value === true;
const on = value => value !== false;
const oneOf = (list, fallback) => value => (list.includes(value) ? value : fallback);
const time = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const folder = value => (typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && path.isAbsolute(value) ? value : '');
const hosts = value => (Array.isArray(value) ? [...new Set(value.filter(item => typeof item === 'string' && item && item.length <= 255))].slice(-MAX_HIDDEN) : []);

const FIELDS = Object.freeze([
  { key: 'extensions.enabled', clean: off }, // item E.1: off means nothing of electron-chrome-extensions is loaded
  { key: 'bookmarksBar', clean: off },
  { key: 'search', clean: value => normalizeSearch(value) },
  { key: 'language', clean: oneOf(LANGUAGES, 'system') },
  { key: 'startup', clean: oneOf(STARTUP, 'continue') },
  { key: 'searchSuggestions', clean: on }, // what is typed in the address bar goes to the search engine (suggest.js)
  { key: 'downloads.folder', clean: folder }, // '' = the Downloads folder of the computer
  { key: 'downloads.askEachTime', clean: off },
  { key: 'defaultZoom', clean: oneOf(ZOOM_LEVELS, DEFAULT_ZOOM) },
  { key: 'newTab.hidden', clean: hosts }, // sites removed from the tiles of the New Tab page
  { key: 'diagnostics.enabled', clean: on }, // errors and extension events go to the main engine (diag-host.js)
  { key: 'debugLog.enabled', clean: off }, // a detailed log on this computer only (debug-log-host.js)
  { key: 'debugLog.since', clean: time }, // when it was switched on: it turns itself off 24 hours later
]);

const read = (object, key) => key.split('.').reduce((value, part) => (value && typeof value === 'object' ? value[part] : undefined), object);
function write(object, key, value) {
  const parts = key.split('.');
  const last = parts.pop();
  let at = object;
  for (const part of parts) at = (at[part] ||= {});
  at[last] = value;
}

// The settings object made whole from any value.
function normalizeSettings(source) {
  const out = {};
  for (const field of FIELDS) write(out, field.key, field.clean(read(source, field.key)));
  return out;
}

const DEFAULTS = Object.freeze(normalizeSettings({}));

// Reads the file; a missing, damaged or unexpected file gives the defaults.
function loadSettings({ fs, dir }) {
  try { return normalizeSettings(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'))); } catch { return normalizeSettings({}); }
}

function saveSettings({ fs, dir }, settings) {
  const file = path.join(dir, FILE);
  const tmp = `${file}.tmp`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, ...normalizeSettings(settings) }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = { FILE, FIELDS, LANGUAGES, STARTUP, DEFAULTS, normalizeSettings, loadSettings, saveSettings };
