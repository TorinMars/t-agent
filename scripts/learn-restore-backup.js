#!/usr/bin/env node
// Puts the rows of an English learning backup (`<data folder>/learn-trash/learn-<time>.json`, written by the hand-over to the main engine in
// services/learn-sync.js moveToBackup) back into this engine's database. "Restoring a backup" in "Learning data on the main engine" in
// docs/design/learn-english.md.
//
//   node scripts/learn-restore-backup.js <backup file> [--dry-run]
//
// Only missing rows are inserted: a row that exists is never changed (cards are matched by owner + kind + text, answers, chats, notes and the rest by their
// uid, moves by owner + kind + text), and a `system_state` key of the backup is written only when it is absent. Each row keeps its `sync_seq`, so the
// next hand-over round sends the restored rows to the main engine again (the check of a hand-over sends everything from change number 0). The database is
// the one the server uses (the data folder of lib/data-home.js, TAGENT_HOME or ~/.tagent); SQLite's WAL mode lets this run while the server runs, but the
// server counts its change numbers from the newest row at its start, so restart T-Agent after a restore. Prints the counts per table.
const fs = require('node:fs');
const path = require('node:path');
const learnModule = require('../services/learn');
const { readState, writeState, isPlainObject } = require('../services/settings-sync-store');

// The tables of a backup in the order they are restored (a card first: answers and chats point at it). `key`: the columns that make a row the same row;
// `cardId`: the table points at learn_cards.id (the id of this database is used, not the one of the backup); `id`: an autoincrement id, never copied.
const TABLES = [
  { name: 'learn_cards', key: ['owner', 'kind', 'norm'], id: true },
  { name: 'learn_card_moves', key: ['owner', 'kind', 'norm'] },
  { name: 'learn_reviews', key: ['uid'], id: true, cardId: true },
  { name: 'learn_chats', key: ['owner', 'uid'], id: true, cardId: true },
  { name: 'learn_convos', key: ['owner', 'uid'] },
  { name: 'learn_convo_messages', key: ['owner', 'uid'] },
  { name: 'learn_coach_notes', key: ['owner', 'uid'] },
  { name: 'learn_coach_summary', key: ['owner'] },
  { name: 'learn_coach_series', key: ['owner'] },
  { name: 'learn_reports', key: ['owner', 'uid'] },
  { name: 'learn_checks', key: ['owner', 'uid'] },
  { name: 'learn_sentence_chats', key: ['owner', 'uid'] },
];
const MAX_HOPS = 8;

class RestoreError extends Error {}

function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new RestoreError('The file is not valid JSON.'); }
  if (!data || typeof data !== 'object' || data.kind !== 'learn-backup') throw new RestoreError("The file is not a learning backup (its kind is not 'learn-backup').");
  if (!data.tables || typeof data.tables !== 'object' || Array.isArray(data.tables)) throw new RestoreError('The backup has no tables.');
  for (const table of TABLES) {
    if (data.tables[table.name] !== undefined && !Array.isArray(data.tables[table.name])) throw new RestoreError(`The backup table ${table.name} is not a list.`);
  }
  if (data.state !== undefined && (!data.state || typeof data.state !== 'object' || Array.isArray(data.state))) throw new RestoreError('The state of the backup is not an object.');
  return data;
}

// The `system_state` rows of the learning data of one owner (the same list as `stateRows` in services/learn-sync.js, each key spelled out): the settings
// with their version, the level, the listening sets and the day's sentence count. A key is written only when it is absent; the last summary of a home
// is a cache and is not restored. Any other key of the backup is left out.
function restoreState(db, backup, result) {
  const name = backup.owner;
  const state = isPlainObject(backup.state) ? backup.state : {};
  if (typeof name !== 'string' || !name) return;
  const put = (value, present, write) => {
    if (value === null || value === undefined) return;
    if (present) { result.state.present += 1; return; }
    write();
    result.state.restored += 1;
  };
  put(state[learnModule.settingsKey(name)], readState(db, learnModule.settingsKey(name)) !== null, () => writeState(db, learnModule.settingsKey(name), state[learnModule.settingsKey(name)]));
  put(state[learnModule.settingsVersionKey(name)], readState(db, learnModule.settingsVersionKey(name)) !== null, () => writeState(db, learnModule.settingsVersionKey(name), state[learnModule.settingsVersionKey(name)]));
  put(state[learnModule.levelKey(name)], readState(db, learnModule.levelKey(name)) !== null, () => writeState(db, learnModule.levelKey(name), state[learnModule.levelKey(name)]));
  put(state[`learn_listen_sets_v1:${name}`], readState(db, `learn_listen_sets_v1:${name}`) !== null, () => writeState(db, `learn_listen_sets_v1:${name}`, state[`learn_listen_sets_v1:${name}`]));
  put(state[`learn_sentences_day_v1:${name}`], readState(db, `learn_sentences_day_v1:${name}`) !== null, () => writeState(db, `learn_sentences_day_v1:${name}`, state[`learn_sentences_day_v1:${name}`]));
}

// Restores `backup` (the parsed file) into `db`. Returns { tables: { name: { backup, restored, present, skipped } }, state: { restored, present } }. With `dryRun`
// the same counts are made and nothing is written.
function restore(db, backup, { dryRun = false } = {}) {
  const result = { tables: {}, state: { restored: 0, present: 0 } };
  const columnsOf = Object.fromEntries(TABLES.map(table => [table.name, db.prepare(`PRAGMA table_info(${table.name})`).all().map(column => column.name)]));
  const missingTable = TABLES.find(table => columnsOf[table.name].length === 0);
  if (missingTable) throw new RestoreError(`This database has no table ${missingTable.name}.`);

  // The id of a card here for a card of the backup: the card with the same text, else the card the text moved to here.
  const cardAt = db.prepare('SELECT id FROM learn_cards WHERE owner = ? AND kind = ? AND norm = ?');
  const moveAt = db.prepare('SELECT moved_to FROM learn_card_moves WHERE owner = ? AND kind = ? AND norm = ?');
  const cardFollowing = (owner, kind, norm) => {
    let key = norm;
    for (let hops = 0; hops <= MAX_HOPS; hops += 1) {
      const card = cardAt.get(owner, kind, key);
      if (card) return card.id;
      const move = moveAt.get(owner, kind, key);
      if (!move) return null;
      key = move.moved_to;
    }
    return null;
  };

  const run = db.transaction(() => {
    const backupCards = new Map((backup.tables.learn_cards || []).map(row => [row.id, row]));
    const idOf = new Map(); // the id of a card in the backup -> its id here
    for (const table of TABLES) {
      const rows = Array.isArray(backup.tables[table.name]) ? backup.tables[table.name] : [];
      const counts = { backup: rows.length, restored: 0, present: 0, skipped: 0 };
      result.tables[table.name] = counts;
      const columns = columnsOf[table.name];
      const exists = db.prepare(`SELECT 1 FROM ${table.name} WHERE ${table.key.map(column => `${column} = @${column}`).join(' AND ')}`);
      for (const row of rows) {
        if (!row || typeof row !== 'object' || table.key.some(column => row[column] === undefined || row[column] === null)) { counts.skipped += 1; continue; }
        const keyOf = Object.fromEntries(table.key.map(column => [column, row[column]]));
        const present = exists.get(keyOf);
        if (table.name === 'learn_cards') {
          // A card whose text moved to another text here (it was edited on the main since) is not brought back as a second card.
          const target = present ? null : cardFollowing(row.owner, row.kind, row.norm);
          if (present || target) {
            idOf.set(row.id, present ? db.prepare('SELECT id FROM learn_cards WHERE owner = ? AND kind = ? AND norm = ?').get(row.owner, row.kind, row.norm).id : target);
            counts.present += 1;
            continue;
          }
        } else if (present) { counts.present += 1; continue; }
        const values = { ...row };
        if (table.id) delete values.id;
        if (table.cardId) {
          let card = idOf.get(row.card_id);
          if (card === undefined) {
            const old = backupCards.get(row.card_id);
            card = old ? cardFollowing(old.owner, old.kind, old.norm) : null;
          }
          if (!card) { counts.skipped += 1; continue; }
          values.card_id = card;
        }
        const names = Object.keys(values).filter(name => columns.includes(name));
        const info = db.prepare(`INSERT OR IGNORE INTO ${table.name} (${names.join(', ')}) VALUES (${names.map(name => `@${name}`).join(', ')})`)
          .run(Object.fromEntries(names.map(name => [name, values[name]])));
        if (!info.changes) { counts.present += 1; continue; }
        counts.restored += 1;
        if (table.name === 'learn_cards') idOf.set(row.id, Number(info.lastInsertRowid));
      }
    }
    restoreState(db, backup, result);
    if (dryRun) throw new RestoreError('dry-run');
  });
  try { run(); } catch (error) { if (!(dryRun && error instanceof RestoreError && error.message === 'dry-run')) throw error; }
  return result;
}

function format(result, { dryRun }) {
  const lines = [dryRun ? 'Dry run: nothing was written.' : 'Restored.', ''];
  for (const [name, counts] of Object.entries(result.tables)) {
    lines.push(`${name.padEnd(22)} in backup ${String(counts.backup).padStart(6)}   ${dryRun ? 'to restore' : 'restored'} ${String(counts.restored).padStart(6)}   already present ${String(counts.present).padStart(6)}${counts.skipped ? `   skipped ${counts.skipped}` : ''}`);
  }
  lines.push(`${'system_state'.padEnd(22)} ${dryRun ? 'to restore' : 'restored'} ${result.state.restored}   already present ${result.state.present}`);
  return lines.join('\n');
}

function main(argv) {
  const args = argv.filter(arg => arg !== '--dry-run');
  const dryRun = args.length !== argv.length;
  const unknown = args.filter(arg => arg.startsWith('--'));
  if (args.length !== 1 || unknown.length) {
    console.error('Usage: node scripts/learn-restore-backup.js <backup file> [--dry-run]');
    return 2;
  }
  const file = path.resolve(args[0]);
  let backup;
  try { backup = parseBackup(fs.readFileSync(file, 'utf8')); } catch (error) {
    console.error(error instanceof RestoreError ? error.message : `Cannot read ${file}: ${error.code || error.message}`);
    return 1;
  }
  const Database = require('better-sqlite3');
  const dbPath = require('../lib/data-home').paths().dbPath;
  if (!fs.existsSync(dbPath)) { console.error(`There is no database at ${dbPath}.`); return 1; }
  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 10000');
    db.pragma('foreign_keys = ON');
    // The columns the sync added to older databases are made the way the server makes them.
    require('../services/learn-sync-store').ensureSyncSchema(db);
    console.log(`Database: ${dbPath}\nBackup:   ${file} (owner ${backup.owner || '?'}, ${backup.at || 'no time'})\n`);
    console.log(format(restore(db, backup, { dryRun }), { dryRun }));
    if (!dryRun) console.log('\nRestart T-Agent so that its change counter starts after the restored rows; this engine then hands them over to the main engine again.');
    return 0;
  } catch (error) {
    console.error(`Restore failed, nothing was changed: ${error.message}`);
    return 1;
  } finally {
    db.close();
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { restore, parseBackup, format, TABLES, RestoreError };
