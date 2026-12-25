// Which database backups of the backups folder are kept ("Apply" in docs/design/update-check-and-versions.md). Only the two names T-Agent
// writes itself are known: update backups (services/update-manager.js) and schema backups (db/index.js). Any other file stays. The backup
// just written is protected: it stays whatever time its name has (a clock that went back).
const fs = require('node:fs');
const path = require('node:path');

const KEEP_NEWEST_UPDATE_BACKUPS = 5;
const KEEP_UPDATE_BACKUP_DAYS = 7;
const KEEP_NEWEST_SCHEMA_BACKUPS = 3;

// The time of a backup, as in its name: an ISO time with "-" for ":" and ".". Fixed width, so it sorts as text.
const STAMP = String.raw`(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)`;
const UPDATE_BACKUP = new RegExp(`^db-${STAMP}\\.sqlite$`);
const SCHEMA_BACKUP = new RegExp(`^db-schema-\\d+-before-\\d+-${STAMP}\\.sqlite$`);
const COMPANIONS = ['-wal', '-shm'];

function newestFirst(names, pattern) {
  return names
    .map(name => ({ name, stamp: pattern.exec(name)?.[1] }))
    .filter(backup => backup.stamp)
    .sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0));
}

// Pure. `keep`: the backups that stay. `remove`: the backups that go, each followed by its -wal and -shm files. A name in `protect` stays and
// takes no place of the others.
function planBackupPrune(names, {
  newestUpdates = KEEP_NEWEST_UPDATE_BACKUPS,
  updateDays = KEEP_UPDATE_BACKUP_DAYS,
  newestSchemas = KEEP_NEWEST_SCHEMA_BACKUPS,
  protect = [],
} = {}) {
  const updates = newestFirst(names, UPDATE_BACKUP);
  const schemas = newestFirst(names, SCHEMA_BACKUP);
  const guarded = new Set(protect);
  const others = backups => backups.filter(backup => !guarded.has(backup.name));
  const kept = new Set([...guarded, ...[...others(updates).slice(0, newestUpdates), ...others(schemas).slice(0, newestSchemas)].map(backup => backup.name)]);
  const days = new Set();
  for (const { name, stamp } of others(updates)) {
    const day = stamp.slice(0, 10);
    if (days.has(day)) continue;
    if (days.size >= updateDays) break;
    days.add(day);
    kept.add(name);
  }

  const present = new Set(names);
  const keep = [];
  const remove = [];
  for (const { name } of [...updates, ...schemas]) {
    if (kept.has(name)) keep.push(name);
    else remove.push(name, ...COMPANIONS.map(suffix => name + suffix).filter(companion => present.has(companion)));
  }
  return { keep, remove };
}

// Removes what planBackupPrune gives up. Never throws: a failed clean-up must not fail an update. `removed` and `kept` are file names.
function pruneBackups(dir, { log = console.warn, protect } = {}) {
  let plan;
  try {
    plan = planBackupPrune(fs.readdirSync(dir), { protect });
  } catch (error) {
    log(`Old backups were not removed: ${error.message}`);
    return { removed: [], kept: [] };
  }
  const removed = [];
  const stayed = new Set();
  for (const name of plan.remove) {
    // A backup that could not be removed keeps its companions: they may hold data of it.
    const backup = name.replace(/-(wal|shm)$/, '');
    if (stayed.has(backup)) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
      removed.push(name);
    } catch (error) {
      stayed.add(backup);
      log(`Could not remove the old backup ${name}: ${error.message}`);
    }
  }
  return { removed, kept: plan.keep };
}

module.exports = {
  planBackupPrune,
  pruneBackups,
  KEEP_NEWEST_UPDATE_BACKUPS,
  KEEP_UPDATE_BACKUP_DAYS,
  KEEP_NEWEST_SCHEMA_BACKUPS,
};
