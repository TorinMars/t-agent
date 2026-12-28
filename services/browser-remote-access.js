// The state of "another computer's browser" on this computer ("Another computer's browser" in docs/design/browser-app-remote.md), system_state
// `browser_remote_v1` (device scope, never synced):
//  - enabled: the switch "Let my other computers use this browser" (this computer as the browser computer), off by default;
//  - last_use: { computer, session, at } of the last command another computer sent here (names only, never page content);
//  - seen: { <instance id>: { name, allowed } } of the linked computers that had a T-Agent Browser when they were last asked (this computer as the
//    session computer), so an offline one is still listed.
const KEY = 'browser_remote_v1';
const MAX_SEEN = 50;
const USE_WRITE_MS = 30_000; // the same computer and session: the time is written at most this often

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');

function createBrowserRemoteAccess({ db, now = Date.now } = {}) {
  if (!db) throw new Error('createBrowserRemoteAccess needs db');
  function read() {
    let value = null;
    try {
      const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
      value = row ? JSON.parse(row.value) : null;
    } catch { value = null; }
    const found = isPlainObject(value) ? value : {};
    const last = isPlainObject(found.last_use) && Number.isFinite(found.last_use.at) ? { computer: cleanText(found.last_use.computer, 80), session: cleanText(found.last_use.session, 60), at: found.last_use.at } : null;
    const seen = {};
    for (const [id, entry] of Object.entries(isPlainObject(found.seen) ? found.seen : {}).slice(0, MAX_SEEN)) {
      if (isPlainObject(entry)) seen[id] = { name: cleanText(entry.name, 80), allowed: entry.allowed === true };
    }
    return { enabled: found.enabled === true, last_use: last, seen };
  }
  function write(value) {
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify(value));
  }
  const enabled = () => read().enabled;
  function setEnabled(value) {
    write({ ...read(), enabled: value === true });
    return { enabled: value === true };
  }
  function noteUse({ computer, session }) {
    const state = read();
    const next = { computer: cleanText(computer, 80), session: cleanText(session, 60), at: now() };
    const last = state.last_use;
    if (last && last.computer === next.computer && last.session === next.session && next.at - last.at < USE_WRITE_MS) return;
    write({ ...state, last_use: next });
  }
  // `entry` null forgets the computer (it has no T-Agent Browser any more).
  function noteSeen(instanceId, entry) {
    if (typeof instanceId !== 'string' || !instanceId) return;
    const state = read();
    const before = state.seen[instanceId];
    if (!entry) {
      if (!before) return;
      delete state.seen[instanceId];
    } else {
      const next = { name: cleanText(entry.name, 80), allowed: entry.allowed === true };
      if (before && before.name === next.name && before.allowed === next.allowed) return;
      state.seen[instanceId] = next;
    }
    write(state);
  }
  return { read, enabled, setEnabled, noteUse, noteSeen };
}

let shared = null;
function getBrowserRemoteAccess() {
  if (!shared) shared = createBrowserRemoteAccess({ db: require('../db') });
  return shared;
}

module.exports = { KEY, createBrowserRemoteAccess, getBrowserRemoteAccess };
