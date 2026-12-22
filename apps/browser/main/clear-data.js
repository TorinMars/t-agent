'use strict';
// "Clear browsing data": the kinds the person ticked, in the range chosen. Cookies, site data and cached files cannot follow a time range in
// Electron, so they are cleared whole (the dialog says so). The pairing with the engine, the bookmarks, the site permissions and everything of an
// installed extension are not touched. "Clearing browsing data" in docs/design/browser-app-sites.md.
const { RANGES } = require('./history');

const SITE_DATA = Object.freeze(['cookies', 'localStorage', 'indexedDB', 'fileSystems', 'serviceWorkers', 'webSQL', 'backgroundFetch']);
const RUNNING = new Set(['progressing', 'paused']);

// options: { range, history, cookies, cache, downloads }. Returns { ok, history, downloads }: the numbers removed.
async function clearBrowsingData(options, { history, downloads, session, extensionIds = () => [], now = Date.now }) {
  const range = String(options && options.range);
  if (range !== 'all' && !Object.prototype.hasOwnProperty.call(RANGES, range)) return { ok: false, history: 0, downloads: 0 };
  const result = { ok: true, history: 0, downloads: 0 };
  if (options.history === true) result.history = history.clear(range);
  if (options.downloads === true) {
    const from = range === 'all' ? 0 : now() - RANGES[range];
    for (const entry of downloads.list()) if (!RUNNING.has(entry.state) && entry.startTime >= from && downloads.remove(entry.id)) result.downloads += 1;
  }
  const excludeOrigins = extensionIds().map(id => `chrome-extension://${id}`);
  const except = excludeOrigins.length ? { excludeOrigins } : {};
  if (options.cookies === true) {
    await session.clearData({ dataTypes: [...SITE_DATA], ...except });
    await session.clearAuthCache();
  }
  if (options.cache === true) await session.clearCache();
  return result;
}

module.exports = { clearBrowsingData, SITE_DATA };
