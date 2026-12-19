'use strict';
// The setting of the engine proxy ("The engine proxy" in docs/design/vpn-engine-proxy.md): system_state `vpn_engine_proxy_v1` = { enabled, port, mode?, subscription? }. It is
// device scope (lib/server-state-keys.js): it describes this computer's network, so each engine has its own. No row is the default: off, port not chosen.
// `port` is the port the proxy listens on at 127.0.0.1; null means the default (DEFAULT_PORT) is tried first, and a different one is stored when the
// default was busy.
const STATE_KEY = 'vpn_engine_proxy_v1';
// Never 7890 or 7897: those are the mixed ports of Clash apps (lib/local-proxy.js).
const DEFAULT_PORT = 17890;
// How the computer uses the proxy ("The three modes" in docs/design/vpn-engine-proxy.md): only this engine's process and its terminals ('process', the
// default and the meaning of a missing mode), the computer's network proxy settings ('system'), or a tunnel device through which all traffic goes ('tun').
const MODES = Object.freeze(['process', 'system', 'tun']);
const validMode = value => MODES.includes(value);

// Which subscription of the shared list ("Several subscriptions" in docs/design/android-vpn.md) this engine's proxy starts with: an id of the list, 'default' (the
// default subscription, which is also the meaning of a missing field). The choice is this engine's own (device scope), the subscriptions are shared.
const DEFAULT_SUBSCRIPTION = 'default';
const validSubscription = value => typeof value === 'string' && (value === DEFAULT_SUBSCRIPTION || /^[a-z0-9][a-z0-9-]{1,23}$/.test(value));

const validPort = value => Number.isInteger(value) && value >= 1024 && value <= 65535;

function createProxySetting({ db }) {
  function read() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY);
    const none = { enabled: false, port: null, mode: 'process', subscription: DEFAULT_SUBSCRIPTION };
    if (!row) return none;
    try {
      const value = JSON.parse(row.value);
      return { enabled: value.enabled === true, port: validPort(value.port) ? value.port : null, mode: validMode(value.mode) ? value.mode : 'process', subscription: validSubscription(value.subscription) ? value.subscription : DEFAULT_SUBSCRIPTION };
    } catch { return none; }
  }
  // `patch`: { enabled?, port?, mode?, subscription? } (port null clears it; mode 'process' and subscription 'default' are stored as nothing).
  function write(patch) {
    const next = { ...read(), ...patch };
    if (typeof next.enabled !== 'boolean') throw new TypeError('enabled');
    if (next.port !== null && !validPort(next.port)) throw new TypeError('port');
    if (!validMode(next.mode)) throw new TypeError('mode');
    if (!validSubscription(next.subscription)) throw new TypeError('subscription');
    if (!next.enabled && next.port === null && next.mode === 'process' && next.subscription === DEFAULT_SUBSCRIPTION) {
      db.prepare('DELETE FROM system_state WHERE key = ?').run(STATE_KEY);
    } else {
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify({ enabled: next.enabled, port: next.port, ...(next.mode === 'process' ? {} : { mode: next.mode }), ...(next.subscription === DEFAULT_SUBSCRIPTION ? {} : { subscription: next.subscription }) }));
    }
    return next;
  }
  return { read, write };
}

// An in-memory setting, for a core that has no database (the tests of the lifecycle).
function memoryProxySetting(initial = {}) {
  let value = { enabled: false, port: null, mode: 'process', subscription: DEFAULT_SUBSCRIPTION, ...initial };
  return { read: () => ({ ...value }), write: patch => { value = { ...value, ...patch }; return { ...value }; } };
}

module.exports = { createProxySetting, memoryProxySetting, STATE_KEY, DEFAULT_PORT, MODES, DEFAULT_SUBSCRIPTION, validSubscription };
