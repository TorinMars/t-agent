'use strict';
// How many Claude chat sessions of this computer may hold a running Claude process at once ("Limits" in docs/design/claude-chat.md): a choice for this
// machine (each process takes several hundred MB), kept in system_state.
const KEY = 'claude_chat_max_live_v1';
const DEFAULT_MAX_LIVE = 8;
const LIMIT = 32;

function createClaudeChatSettings({ db }) {
  function get() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
    try {
      const value = row ? JSON.parse(row.value).max_live : null;
      if (Number.isInteger(value) && value >= 1 && value <= LIMIT) return { max_live: value };
    } catch { /* the default */ }
    return { max_live: DEFAULT_MAX_LIVE };
  }
  function set(value) {
    if (!Number.isInteger(value) || value < 1 || value > LIMIT) throw Object.assign(new Error('VALIDATION_FAILED'), { statusCode: 400, code: 'VALIDATION_FAILED' });
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify({ max_live: value }));
    return { max_live: value };
  }
  return { get, set };
}

module.exports = { createClaudeChatSettings, KEY, DEFAULT_MAX_LIVE, LIMIT };
