'use strict';
// The switch "Accept answers to requests from linked devices" ("Answering from a linked engine" in docs/design/agent-settings.md): whether this engine takes
// the person's answer to a waiting request of `tcli settings` from the page of a linked engine (routes/setting-requests.js). On by default, one choice for
// every linked engine (settings sync group linked-answers).
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');

const KEY = 'linked_answers_v1';
const GROUP = 'linked-answers';
// Listed in /v1/info for the token of a live service link: this engine takes such an answer at POST /v1/setting-requests/:id/answer.
const CAPABILITY = 'setting-requests:answer';

const isEnabled = db => { const stored = readState(db, KEY); return !(stored && stored.enabled === false); };

// The open pages draw the buttons from the activity snapshot, so it is sent again. Only when the terminals are loaded (a server process).
function announce() {
  try { require.cache[require.resolve('../routes/terminal')]?.exports.notifyActivity(); } catch { /* the page update is best effort */ }
}
const store = (db, enabled) => writeState(db, KEY, enabled ? null : { enabled: false });

function setEnabled(db, enabled) {
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('enabled must be true or false'), { code: 'VALIDATION_FAILED', statusCode: 400 });
  store(db, enabled);
  settingChanged(GROUP);
  announce();
  return enabled;
}

// The settings sync group linked-answers: { enabled: false } while off, else null (the default, on).
function exportForSync({ db }) {
  return isEnabled(db) ? null : { enabled: false };
}
function importFromSync({ db }, owner, value) {
  if (value !== null && !(isPlainObject(value) && typeof value.enabled === 'boolean')) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  store(db, !(value && value.enabled === false));
  announce();
}

// The switch of this server's database.
const enabledNow = () => isEnabled(require('../db'));

module.exports = { isEnabled, setEnabled, exportForSync, importFromSync, enabledNow, KEY, GROUP, CAPABILITY };
