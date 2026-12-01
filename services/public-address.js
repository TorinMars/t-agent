'use strict';
// The public address of this engine ("Public address" in docs/design/vscode-web-proxy.md), one value in system_state (`public_address_v1`, device scope:
// each engine sits behind its own name, so it is set per engine, like the VS Code switch, and never copied by the settings sync).
// Empty means the page's own address is used, as before. Read by the VS Code proxy (services/vscode-proxy.js) and by the settings routes
// (routes/public-address.js).
const { normalizePublicAddress, INVALID_PUBLIC_ADDRESS } = require('../lib/public-address');

const KEY = 'public_address_v1';
const CAPABILITY = 'public-address:links';
const NONE = Object.freeze({ address: '', host: '', proto: '' });

function createPublicAddress({ db = () => require('../db') } = {}) {
  // { address, host, proto }: all empty when nothing valid is stored.
  function read() {
    let row;
    try { row = db().prepare('SELECT value FROM system_state WHERE key = ?').get(KEY); } catch { return NONE; }
    if (!row) return NONE;
    try {
      const done = normalizePublicAddress(JSON.parse(row.value).address);
      return done.ok ? { address: done.address, host: done.host, proto: done.proto } : NONE;
    } catch { return NONE; }
  }
  function write(input) {
    const done = normalizePublicAddress(input);
    if (!done.ok) throw Object.assign(new Error(INVALID_PUBLIC_ADDRESS), { statusCode: 400 });
    db().prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify({ address: done.address }));
    return { address: done.address };
  }
  return { read, write };
}

let shared = null;
const getPublicAddress = () => { if (!shared) shared = createPublicAddress(); return shared; };

module.exports = { createPublicAddress, getPublicAddress, CAPABILITY, KEY };
