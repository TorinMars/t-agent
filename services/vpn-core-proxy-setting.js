'use strict';
// The setting of the engine proxy ("The engine proxy" in docs/design/vpn-engine-core.md): system_state `vpn_engine_proxy_v1` = { enabled, port }. It is
// device scope (lib/server-state-keys.js): it describes this computer's network, so each engine has its own. No row is the default: off, port not chosen.
// `port` is the port the proxy listens on at 127.0.0.1; null means the default (DEFAULT_PORT) is tried first, and a different one is stored when the
// default was busy.
const STATE_KEY = 'vpn_engine_proxy_v1';
// Never 7890 or 7897: those are the mixed ports of Clash apps (lib/local-proxy.js).
const DEFAULT_PORT = 17890;

const validPort = value => Number.isInteger(value) && value >= 1024 && value <= 65535;

function createProxySetting({ db }) {
  function read() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY);
    if (!row) return { enabled: false, port: null };
    try {
      const value = JSON.parse(row.value);
      return { enabled: value.enabled === true, port: validPort(value.port) ? value.port : null };
    } catch { return { enabled: false, port: null }; }
  }
  // `patch`: { enabled?, port? } (port null clears it).
  function write(patch) {
    const next = { ...read(), ...patch };
    if (typeof next.enabled !== 'boolean') throw new TypeError('enabled');
    if (next.port !== null && !validPort(next.port)) throw new TypeError('port');
    if (!next.enabled && next.port === null) {
      db.prepare('DELETE FROM system_state WHERE key = ?').run(STATE_KEY);
    } else {
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify({ enabled: next.enabled, port: next.port }));
    }
    return next;
  }
  return { read, write };
}

// An in-memory setting, for a core that has no database (the tests of the lifecycle).
function memoryProxySetting(initial = {}) {
  let value = { enabled: false, port: null, ...initial };
  return { read: () => ({ ...value }), write: patch => { value = { ...value, ...patch }; return { ...value }; } };
}

module.exports = { createProxySetting, memoryProxySetting, STATE_KEY, DEFAULT_PORT };
