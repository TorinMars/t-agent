// "The main engine may run commands on this engine" (on by default; "Running commands on linked engines" in docs/design/engine-exec.md). One switch per
// engine, in system_state: off, and every route of /v1/exec and /v1/files of this engine answers 403 ENGINE_EXEC_DISABLED. It is this machine's own
// permission, so it is never synced (settings sync group engine-exec: device); a linked device's page reaches it through /v1/device-settings.
const KEY = 'engine_exec_v1';

function createEngineExecSettings({ db }) {
  function enabled() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
    if (!row) return true;
    try {
      const stored = JSON.parse(row.value);
      return !(stored && stored.enabled === false);
    } catch { return true; }
  }
  function setEnabled(value) {
    if (typeof value !== 'boolean') {
      const error = new Error('VALIDATION_FAILED');
      error.statusCode = 400;
      throw error;
    }
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify({ enabled: value }));
    return { enabled: value };
  }
  return { enabled, setEnabled };
}

let shared = null;
function engineExecSettings() {
  if (!shared) shared = createEngineExecSettings({ db: require('../db') });
  return shared;
}

module.exports = { createEngineExecSettings, engineExecSettings, ENGINE_EXEC_KEY: KEY };
