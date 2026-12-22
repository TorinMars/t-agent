'use strict';
// Zoom per site, remembered in the profile: a small JSON file in the app's userData ({ version, hosts: { "example.com": 125 } }, percent values).
// Pure logic: the file system is injected (the fs module in the app, a fake in the tests), so a damaged file, a failed write and the steps can be
// tested without Electron. "Menu and shortcuts" in docs/design/browser-app-shell.md.
const path = require('node:path');

// Chrome's ladder of zoom levels, in percent. Zoom In / Zoom Out move one step along it from the nearest level.
const ZOOM_LEVELS = Object.freeze([25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500]);
const DEFAULT_ZOOM = 100;
const FILE_NAME = 'zoom.json';
const MAX_HOSTS = 5000; // a file that grows without bound is cut here (the oldest entries go first)

// The key of a page's zoom is its host (port left out, www kept: sites are separate). Only http(s) pages have one.
function hostOf(url) {
  let parsed;
  try { parsed = new URL(String(url ?? '')); } catch { return ''; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  return parsed.hostname.toLowerCase();
}

const validPercent = value => Number.isFinite(value) && value >= ZOOM_LEVELS[0] && value <= ZOOM_LEVELS[ZOOM_LEVELS.length - 1];

// The level one step above or below `percent` (the nearest level first, so an odd stored value still steps cleanly).
function stepZoom(percent, direction) {
  const current = validPercent(percent) ? percent : DEFAULT_ZOOM;
  if (direction > 0) return ZOOM_LEVELS.find(level => level > current) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  const lower = ZOOM_LEVELS.filter(level => level < current);
  return lower.length ? lower[lower.length - 1] : ZOOM_LEVELS[0];
}

// createZoomStore({ dir, fs }) reads dir/zoom.json at once. A missing, unreadable, damaged or wrongly shaped file gives an empty store, and
// bad entries inside a good file are dropped; the next write replaces the file with a clean one.
//   defaultPercent  () => the level of a site without its own (the Settings page's "Page zoom")
function createZoomStore({ dir, fs, defaultPercent = () => DEFAULT_ZOOM }) {
  const fallback = () => (validPercent(defaultPercent()) ? defaultPercent() : DEFAULT_ZOOM);
  const file = path.join(dir, FILE_NAME);
  const hosts = new Map();

  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && typeof data === 'object' && data.hosts && typeof data.hosts === 'object' && !Array.isArray(data.hosts)) {
      for (const [host, percent] of Object.entries(data.hosts)) {
        if (host && validPercent(percent) && percent !== fallback()) hosts.set(host, percent);
      }
    }
  } catch { /* no file yet, or a damaged one: start empty */ }

  function save() {
    while (hosts.size > MAX_HOSTS) hosts.delete(hosts.keys().next().value);
    const temp = `${file}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, hosts: Object.fromEntries(hosts) }));
      fs.renameSync(temp, file); // atomic: a crash never leaves half a file
      return true;
    } catch { return false; } // zoom is a convenience: a failed write must not break the browser
  }

  const get = host => (host && hosts.has(host) ? hosts.get(host) : fallback());

  function set(host, percent) {
    if (!host || !validPercent(percent)) return fallback();
    if (percent === fallback()) hosts.delete(host); else { hosts.delete(host); hosts.set(host, percent); }
    save();
    return percent;
  }

  return {
    file,
    get,
    set,
    step: (host, direction) => set(host, stepZoom(get(host), direction)),
    reset: host => set(host, fallback()),
    entries: () => Object.fromEntries(hosts),
  };
}

module.exports = { ZOOM_LEVELS, DEFAULT_ZOOM, FILE_NAME, hostOf, stepZoom, createZoomStore };
