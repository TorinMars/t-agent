// The switch "English learning" (Settings → Plugin market → "English learning"): turns the whole Learn feature on or off for the person, on every linked
// engine and every device. One `system_state` row, `learn_enabled_v1`, carried by the settings sync group `learn-enabled` ("English learning switch" in
// docs/design/learn-english-page.md): { enabled: false } while it is off, no row while it is on (the default). Nothing of the learning is deleted: the
// cards, progress and settings are kept and are there again when it is turned on. While it is off the page hides the Learn destination, and what Learn
// does by itself stops: the hourly checks of the weekly report, the word picking and the translation ahead of time, and the firing of the reminders the
// English coach made in T-Attention (source `learn-coach`; the reminder keeps its schedule and its next time moves on, it just does not come to the person).
// This row is also the older engines' twin of the app `learn` in `apps_enabled_v1` (services/apps-enabled.js, "Learn" there): one choice, written in both places
// by `setEnabled` here and by the switch of Manage apps, and carried over from the sync of either group (`importFromSync` below), so an engine that does not
// know the apps list keeps working.
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');

const KEY = 'learn_enabled_v1';
const GROUP = 'learn-enabled';
// The T-Attention sources whose scheduled items do not fire while Learn is off.
const PAUSED_SOURCES = Object.freeze(['learn-coach']);

const fault = (code, message, statusCode) => Object.assign(new Error(message), { code, statusCode });

// `db`: the database. Reads the row each time (one small indexed read), so a value that arrived through the sync counts at once.
function isEnabled(db) {
  const stored = readState(db, KEY);
  return !(isPlainObject(stored) && stored.enabled === false);
}

function setEnabled(db, enabled) {
  if (typeof enabled !== 'boolean') throw fault('VALIDATION_FAILED', 'enabled must be true or false', 400);
  require('./apps-enabled').setLearn(db, enabled, { told: true }); // the app `learn` of the apps list and this row
  settingChanged(GROUP);
  return enabled;
}

// Whether a scheduled item of this T-Attention source must not fire now.
const pausesSource = (db, source) => PAUSED_SOURCES.includes(source) && !isEnabled(db);

// The settings sync group learn-enabled (services/settings-sync.js): { enabled: false } while off, else null (the default, on).
function exportForSync({ db }) {
  return isEnabled(db) ? null : { enabled: false };
}
function importFromSync({ db }, owner, value) {
  if (value !== null && !(isPlainObject(value) && typeof value.enabled === 'boolean')) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  // The app `learn` follows what arrived (a choice made on an engine that has no apps list), then this row is written.
  require('./apps-enabled').setLearn(db, !(value && value.enabled === false));
}

// The switch of this server's database, for the pieces that run by themselves.
const enabledNow = () => isEnabled(require('../db'));

module.exports = { isEnabled, setEnabled, pausesSource, exportForSync, importFromSync, enabledNow, KEY, GROUP, PAUSED_SOURCES };
