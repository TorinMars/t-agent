'use strict';
// Item E.2: keeps the app's bookmarks and the engine's copy the same. It sends every record (deletions included) to the engine of this computer
// with the pairing token, and merges what comes back into the app's store; the engine shares its copy with the person's other engines through
// settings sync (services/browser-bookmarks.js). It runs shortly after a change here and every two minutes for changes made elsewhere.
// "Bookmark sync" in docs/design/browser-app-data.md. Everything outside is injected; no Electron import.
const pairing = require('./pairing');

const SYNC_PATH = '/api/browser-ext/bookmarks';
const INTERVAL_MS = 2 * 60_000;
const DEBOUNCE_MS = 3_000;
const TIMEOUT_MS = 20_000;

function createBookmarkSync({ store, tokenStore, dataHome, fs, fetchImpl = (...args) => fetch(...args), timers = globalThis, log = message => console.log(message), intervalMs = INTERVAL_MS, debounceMs = DEBOUNCE_MS }) {
  let running = null;
  let again = false;
  let debounce = null;
  let interval = null;
  let stopped = true;
  let lastSkipped = 0;

  // One round: 'ok', 'off' (not paired, no engine, or an engine without this route) or 'failed'. Never rejects.
  async function round() {
    const paired = tokenStore.load();
    const engineUrl = paired ? pairing.readServerUrl({ fs, dataHome: dataHome() }) : null;
    if (!engineUrl) return 'off';
    try {
      const response = await fetchImpl(`${engineUrl}${SYNC_PATH}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${paired.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ records: store.exportRecords() }),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) return 'off';
      const answer = await response.json();
      if (!answer || !Array.isArray(answer.records)) return 'failed';
      store.merge(answer.records);
      const skipped = Number(answer.skipped) || 0;
      if (skipped && skipped !== lastSkipped) log(`Bookmark sync: ${skipped} bookmarks do not fit in T-Agent and stay on this computer`);
      lastSkipped = skipped;
      return 'ok';
    } catch { return 'failed'; }
  }

  // One round at a time; a request during a round runs one more after it.
  function sync() {
    if (running) { again = true; return running; }
    running = (async () => {
      let result;
      do { again = false; result = await round(); } while (again && !stopped);
      return result;
    })().finally(() => { running = null; });
    return running;
  }

  function changed() {
    if (stopped) return;
    timers.clearTimeout(debounce);
    debounce = timers.setTimeout(() => { void sync(); }, debounceMs);
    if (debounce && debounce.unref) debounce.unref();
  }
  function start() {
    if (!stopped) return;
    stopped = false;
    interval = timers.setInterval(() => { void sync(); }, intervalMs);
    if (interval && interval.unref) interval.unref();
    changed();
  }
  function stop() {
    stopped = true;
    timers.clearTimeout(debounce);
    timers.clearInterval(interval);
  }

  return { sync, changed, start, stop };
}

module.exports = { createBookmarkSync, SYNC_PATH };
