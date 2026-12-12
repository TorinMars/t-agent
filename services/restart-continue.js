// The switch "Continue interrupted sessions after a restart" ("Continuing an interrupted turn" in docs/design/terminals.md). One `system_state` row,
// `restart_continue_v1`, carried by the settings sync group `restart-continue`: { enabled: false } while it is off, no row while it is on (the default). It is a
// preference of the person, so every linked engine follows the same choice; an engine that does not know the group never continues (it does not advertise
// `terminal:restore-continue`). The restore itself is in routes/terminal.js (`restoreSessions`), the rules in lib/terminal-restore.js.
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');

const KEY = 'restart_continue_v1';
const GROUP = 'restart-continue';
const CAPABILITY = 'terminal:restore-continue';

const fault = (code, message, statusCode) => Object.assign(new Error(message), { code, statusCode });

// `db`: the database. Read every time (one small read), so a value that arrived through the sync counts at once.
function isEnabled(db) {
  const stored = readState(db, KEY);
  return !(isPlainObject(stored) && stored.enabled === false);
}

function setEnabled(db, enabled) {
  if (typeof enabled !== 'boolean') throw fault('VALIDATION_FAILED', 'enabled must be true or false', 400);
  writeState(db, KEY, enabled ? null : { enabled: false });
  settingChanged(GROUP);
  return enabled;
}

// The settings sync group restart-continue (services/settings-sync.js): { enabled: false } while off, else null (the default, on).
function exportForSync({ db }) {
  return isEnabled(db) ? null : { enabled: false };
}
function importFromSync({ db }, owner, value) {
  if (value !== null && !(isPlainObject(value) && typeof value.enabled === 'boolean')) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  writeState(db, KEY, value && value.enabled === false ? { enabled: false } : null);
}

// The switch of this server's database, for the restore.
const enabledNow = () => isEnabled(require('../db'));

module.exports = { isEnabled, setEnabled, exportForSync, importFromSync, enabledNow, KEY, GROUP, CAPABILITY };
