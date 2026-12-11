// scripts/learn-restore-backup.js: puts the rows of a learning backup (`learn-trash/learn-<time>.json`) back into the database without changing a row that
// exists ("Restoring a backup" in "Learning data on the main engine" in docs/design/learn-english.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

process.env.TAGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-restore-data-'));
const Database = require('better-sqlite3');
const { createLearn } = require('../services/learn');
const syncStore = require('../services/learn-sync-store');
const { restore, parseBackup, TABLES, RestoreError } = require('../scripts/learn-restore-backup');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'learn-restore-backup.js');
const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const letters = n => { let text = ''; let rest = n; do { text = String.fromCharCode(97 + (rest % 26)) + text; rest = Math.floor(rest / 26); } while (rest > 0); return `w${text}`; };

function engine(t) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  t.after(() => db.close());
  const learn = createLearn({ db, timeZone: 'UTC', lookupWord: null, cacheOnly: () => false });
  return { db, learn };
}
const count = (db, table) => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
function backupOf(db) {
  const tables = {};
  for (const { name } of TABLES) tables[name] = db.prepare(`SELECT * FROM ${name} WHERE owner = 'me'`).all();
  const state = {};
  for (const row of db.prepare("SELECT key, value FROM system_state WHERE key LIKE 'learn_%'").all()) state[row.key] = JSON.parse(row.value);
  return { version: 1, kind: 'learn-backup', owner: 'me', at: '2026-12-12T00:00:00.000Z', tables, state };
}
// The data of an engine from before the hand-over: cards and answers over more than one page, a chat, a note.
function fill(side) {
  side.learn.saveSettings('me', { starter: null, daily_goal: 17 });
  for (let i = 0; i < 40; i += 1) side.learn.addCard('me', { kind: 'word', en: letters(i), zh: 'x', source: 'manual' });
  const ids = side.db.prepare("SELECT id FROM learn_cards WHERE owner = 'me' ORDER BY id").pluck().all();
  for (let n = 0; n < 60; n += 1) side.learn.answer('me', ids[(n * 7) % ids.length], { mode: 'review', grade: n % 4 ? 'good' : 'again', correct: n % 4 !== 0 });
  const card = ids[3];
  side.db.prepare("INSERT INTO learn_chats (owner, uid, card_id, role, text, at, by, sync_seq) VALUES ('me', ?, ?, 'user', 'why?', 5, '', ?)").run(crypto.randomUUID(), card, syncStore.nextSeq(side.db));
  side.db.prepare("INSERT INTO learn_coach_notes (owner, uid, text, until, created_at, updated_at, deleted, by, sync_seq) VALUES ('me', ?, 'short', NULL, 1, 1, 0, '', ?)").run(crypto.randomUUID(), syncStore.nextSeq(side.db));
}

test('restore: a partly filled database gets only the missing rows, every row keeps its change number', t => {
  const old = engine(t);
  fill(old);
  const backup = backupOf(old.db);
  const target = engine(t);
  // The target holds some of the cards (ids differ), an answer, and a card with a different content that must stay as it is.
  const kept = backup.tables.learn_cards.slice(0, 5);
  for (const card of kept) target.learn.addCard('me', { kind: 'word', en: card.en, zh: 'kept here', source: 'manual' });
  target.learn.addCard('me', { kind: 'word', en: 'zzzonly', zh: 'only here', source: 'manual' });
  const hereSeq = target.db.prepare("SELECT sync_seq FROM learn_cards WHERE norm = ?").pluck().get(kept[0].norm);
  target.db.prepare("INSERT INTO system_state (key, value) VALUES ('learn_v1:me', ?)").run(JSON.stringify({ daily_goal: 5 }));
  const beforeRows = count(target.db, 'learn_cards');

  const result = restore(target.db, backup);
  assert.deepEqual(
    [result.tables.learn_cards.restored, result.tables.learn_cards.present, result.tables.learn_cards.backup],
    [35, 5, 40], 'the cards that were missing came back, the five that exist were left alone',
  );
  assert.equal(count(target.db, 'learn_cards'), beforeRows + 35);
  assert.equal(target.db.prepare("SELECT zh FROM learn_cards WHERE norm = ?").pluck().get(kept[0].norm), 'kept here', 'a row that exists is not changed');
  assert.equal(target.db.prepare("SELECT sync_seq FROM learn_cards WHERE norm = ?").pluck().get(kept[0].norm), hereSeq);
  assert.equal(result.tables.learn_reviews.restored, 60);
  assert.equal(count(target.db, 'learn_reviews'), 60);
  assert.equal(result.tables.learn_chats.restored, 1);
  assert.equal(result.tables.learn_coach_notes.restored, 1);
  // Every answer points at the card with its text here (the ids are not the ones of the backup).
  const text = db => db.prepare('SELECT r.uid AS uid, c.norm AS norm, r.sync_seq AS seq FROM learn_reviews r JOIN learn_cards c ON c.id = r.card_id ORDER BY r.uid').all();
  assert.deepEqual(text(target.db), text(old.db));
  // The change numbers are the ones of the backup, so the hand-over sends the rows again.
  const seqs = db => db.prepare("SELECT norm, sync_seq FROM learn_cards WHERE norm != 'zzzonly' AND norm NOT IN (" + kept.map(() => '?').join(',') + ') ORDER BY norm').all(...kept.map(card => card.norm));
  assert.deepEqual(seqs(target.db), seqs(old.db));
  // The settings were there already: kept. The other state keys of the backup that are absent come back.
  assert.deepEqual(JSON.parse(target.db.prepare("SELECT value FROM system_state WHERE key = 'learn_v1:me'").pluck().get()), { daily_goal: 5 });
  assert.ok(result.state.present >= 1);

  // A second run changes nothing.
  const again = restore(target.db, backup);
  for (const counts of Object.values(again.tables)) assert.equal(counts.restored, 0);
  assert.equal(again.state.restored, 0);
  assert.equal(count(target.db, 'learn_reviews'), 60);
});

test('restore: a dry run counts and writes nothing; an answer for a card whose text moved goes to the card it moved to', t => {
  const old = engine(t);
  fill(old);
  const backup = backupOf(old.db);
  const target = engine(t);
  const moved = backup.tables.learn_cards[0];
  target.learn.addCard('me', { kind: 'word', en: 'renamedword', zh: 'x', source: 'manual' });
  target.db.prepare("INSERT INTO learn_card_moves (owner, kind, norm, moved_to, at, by, sync_seq) VALUES ('me', 'word', ?, 'renamedword', 1, '', 1)").run(moved.norm);

  const dry = restore(target.db, backup, { dryRun: true });
  assert.equal(count(target.db, 'learn_cards'), 1);
  assert.equal(count(target.db, 'learn_reviews'), 0);
  assert.equal(dry.tables.learn_cards.restored, 39, 'the moved card is not brought back as a second card');
  assert.equal(dry.tables.learn_reviews.restored, 60);

  restore(target.db, backup);
  assert.equal(target.db.prepare("SELECT COUNT(*) FROM learn_cards WHERE norm = ?").pluck().get(moved.norm), 0);
  const onMoved = target.db.prepare("SELECT COUNT(*) FROM learn_reviews r JOIN learn_cards c ON c.id = r.card_id WHERE c.norm = 'renamedword'").pluck().get();
  const inBackup = backup.tables.learn_reviews.filter(review => review.card_id === moved.id).length;
  assert.ok(inBackup > 0);
  assert.equal(onMoved, inBackup);
});

test('restore: only a file of kind learn-backup is accepted', () => {
  assert.throws(() => parseBackup('{"kind":"other","tables":{}}'), RestoreError);
  assert.throws(() => parseBackup('not json'), RestoreError);
  assert.throws(() => parseBackup('{"kind":"learn-backup"}'), RestoreError);
  assert.doesNotThrow(() => parseBackup('{"kind":"learn-backup","tables":{}}'));
});

test('restore script: it works on the database of the data folder and refuses a file of another kind', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-restore-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const old = engine(t);
  fill(old);
  const file = path.join(home, 'learn-test.json');
  fs.writeFileSync(file, JSON.stringify(backupOf(old.db)));
  const other = path.join(home, 'other.json');
  fs.writeFileSync(other, JSON.stringify({ kind: 'something-else', tables: {} }));
  const db = new Database(path.join(home, 'db.sqlite'));
  db.exec(SCHEMA);
  db.close();
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, TAGENT_HOME: home }, encoding: 'utf8', timeout: 60000 });
  const count2 = table => { const check = new Database(path.join(home, 'db.sqlite'), { readonly: true }); try { return count(check, table); } finally { check.close(); } };

  const refused = run(other);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /learn-backup/);
  assert.equal(count2('learn_cards'), 0);

  const dry = run(file, '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run/);
  assert.match(dry.stdout, /learn_cards\s+in backup\s+40\s+to restore\s+40/);
  assert.equal(count2('learn_cards'), 0, 'a dry run writes nothing');

  const done = run(file);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /learn_reviews\s+in backup\s+60\s+restored\s+60/);
  assert.equal(count2('learn_cards'), 40);
  assert.equal(count2('learn_reviews'), 60);

  const second = run(file);
  assert.match(second.stdout, /learn_cards\s+in backup\s+40\s+restored\s+0\s+already present\s+40/);
  assert.equal(count2('learn_cards'), 40);
  assert.equal(run().status, 2, 'no file: the usage');
});
