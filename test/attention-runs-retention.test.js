// The retention of run records ("Run records" in docs/design/attention-schedule-runs.md, services/attention-runs.js): a record is kept when it is one of the
// newest 50 of its item or started within the last 7 days, never when it is older than 30 days, and at most 1000 per item; a log is kept only for the newest
// 50 records and for failed or stopped runs (the record stays and says its log was removed). The `outcome=failed` filter of the list. The prune works on the
// index (item_id, id) only. A real schema on an in-memory database and a clock the test moves.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-attention-retention-'));

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createRunStore, KEEP, KEEP_DAYS, MAX_AGE_DAYS, MAX_PER_ITEM } = require('../services/attention-runs');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const NOW = Date.parse('2026-12-07T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = ms => new Date(ms).toISOString();
const error = (code, message, status) => Object.assign(new Error(message), { code, statusCode: status });

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  const prepared = [];
  const watched = new Proxy(db, { get: (target, name) => (name === 'prepare' ? sql => { prepared.push(sql); return target.prepare(sql); } : typeof target[name] === 'function' ? target[name].bind(target) : target[name]) });
  const store = createRunStore({ db: watched, now: () => new Date(NOW), error });
  const item = id => db.prepare("INSERT INTO attention_items (id, title, created_at, updated_at) VALUES (?, 'Item', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')").run(id);
  // Rows without the prune of every insert: `ages` are the ages in ms, `outcome`, and a log when `log` is set.
  // The oldest is inserted first, so the ids grow with time as they do for real.
  const mixed = (itemId, entries) => {
    const insert = db.prepare("INSERT INTO attention_runs (item_id, kind, trigger, started_at, finished_at, outcome, summary, log, log_bytes) VALUES (?, 'script', 'schedule', ?, ?, ?, 'x', ?, ?)");
    db.transaction(() => { for (const { age, outcome = 'ok', log = false } of [...entries].sort((a, b) => b.age - a.age)) insert.run(itemId, iso(NOW - age), iso(NOW - age), outcome, log ? `log of ${age}` : null, log ? 8 : null); })();
  };
  const rows = (itemId, ages, { outcome = 'ok', log = false } = {}) => mixed(itemId, ages.map(age => ({ age, outcome, log })));
  const count = itemId => db.prepare('SELECT COUNT(*) AS n FROM attention_runs WHERE item_id = ?').get(itemId).n;
  return { db, store, item, rows, mixed, count, prepared };
}

test('the constants are the rules of the decision: 50, 7 days, 30 days, 1000', () => {
  assert.deepEqual([KEEP, KEEP_DAYS, MAX_AGE_DAYS, MAX_PER_ITEM], [50, 7, 30, 1000]);
});

test('every record of the last 7 days stays, however many (every 5 minutes is 2016 a week, capped at 1000 by the next rule)', () => {
  const { store, item, rows, count } = setup();
  item(1);
  rows(1, Array.from({ length: 120 }, (_, index) => index * 5 * 60 * 1000));
  store.prune(1, NOW);
  assert.equal(count(1), 120);
});

test('beyond the newest 50, a record older than 7 days goes; the newest 50 stay up to 30 days; nothing is older than 30 days', () => {
  const { store, item, rows, count, db } = setup();
  item(1);
  // 60 records 8 to 27 days old, three a day: the newest 50 stay, the oldest 10 go.
  rows(1, Array.from({ length: 60 }, (_, index) => 8 * DAY + Math.floor(index / 3) * DAY + (index % 3) * 1000));
  store.prune(1, NOW);
  assert.equal(count(1), 50);
  const oldest = db.prepare('SELECT MIN(started_at) AS at FROM attention_runs WHERE item_id = 1').get().at;
  assert.ok(Date.parse(oldest) > NOW - 27 * DAY, 'the oldest ones are the ones that went');
  // Few records, some older than 30 days: those go although they are among the newest 50.
  item(2);
  rows(2, [DAY, 10 * DAY, 29 * DAY, 31 * DAY, 45 * DAY]);
  store.prune(2, NOW);
  assert.deepEqual(db.prepare('SELECT started_at FROM attention_runs WHERE item_id = 2 ORDER BY id').all().map(row => Math.round((NOW - Date.parse(row.started_at)) / DAY)), [29, 10, 1]);
  // Within 7 days and beyond the newest 50: they stay (100 records in the last two days).
  item(3);
  rows(3, Array.from({ length: 100 }, (_, index) => index * 1000 * 60 * 20));
  store.prune(3, NOW);
  assert.equal(count(3), 100);
});

test('at most 1000 per item: the newest stay, and another item is not touched', () => {
  const { store, item, rows, count, db } = setup();
  item(1);
  item(2);
  rows(1, Array.from({ length: 1200 }, (_, index) => index * 1000));
  rows(2, Array.from({ length: 30 }, (_, index) => index * 1000));
  store.prune(1, NOW);
  assert.equal(count(1), MAX_PER_ITEM);
  assert.equal(count(2), 30);
  assert.equal(db.prepare('SELECT MIN(started_at) AS at FROM attention_runs WHERE item_id = 1').get().at, iso(NOW - 999 * 1000), 'the 1000 newest');
});

test('inserts prune the item: 1100 inserts leave 1000', () => {
  const { store, item, count } = setup();
  item(1);
  for (let index = 0; index < 1100; index += 1) store.insert({ item_id: 1, kind: 'remind', trigger: 'schedule', started_at: iso(NOW - (1100 - index) * 1000), outcome: 'ok', summary: 'Reminder fired' });
  assert.equal(count(1), MAX_PER_ITEM);
});

test('a log stays for the newest 50 records and for failed or stopped runs; another ok log beyond them is removed, the record stays and says so', () => {
  const { store, item, rows, mixed, db } = setup();
  item(1);
  // 60 records with logs, all within 7 days: the newest 50 (ages 0 to 49 minutes), then 5 failed and 5 ok ones beyond them.
  mixed(1, Array.from({ length: 60 }, (_, index) => ({ age: index * 60 * 1000, log: true, outcome: index >= 40 && index < 55 ? 'failed' : 'ok' })));
  store.prune(1, NOW);
  const all = db.prepare('SELECT * FROM attention_runs WHERE item_id = 1 ORDER BY id').all();
  assert.equal(all.length, 60, 'all within 7 days');
  const byAge = Object.fromEntries(all.map(row => [Math.round((NOW - Date.parse(row.started_at)) / 60000), row]));
  // Newest 50 (ages 0..49 minutes) keep every log.
  for (let minute = 0; minute < 50; minute += 1) assert.ok(byAge[minute].log, `log of ${minute}`);
  // Beyond them: the failed ones keep it, the ok ones lose it.
  for (let minute = 50; minute < 55; minute += 1) assert.ok(byAge[minute].log && !byAge[minute].log_removed, `failed log of ${minute}`);
  for (let minute = 55; minute < 60; minute += 1) assert.deepEqual([byAge[minute].log, byAge[minute].log_removed, byAge[minute].log_bytes, byAge[minute].outcome], [null, 1, null, 'ok']);
  // The view says so, and the log route says why.
  const view = store.list(1, { limit: 50 }).runs;
  assert.equal(view.length, 50);
  const removed = store.list(1, { limit: 50, before: all[0].id + 5 }).runs.find(run => run.log_removed);
  assert.deepEqual([removed.has_log, removed.log_removed, removed.outcome], [false, true, 'ok']);
  assert.throws(() => store.log(1, removed.id), { code: 'LOG_NOT_FOUND', message: 'The log of this run was removed' });
  // Stopped keeps its log within 30 days too, and a failed log older than 30 days goes with its record.
  item(2);
  mixed(2, [
    { age: 0 }, { age: 1000 },
    ...Array.from({ length: 60 }, (_, index) => ({ age: (10 + index * 0.1) * DAY, outcome: 'stopped', log: true })),
    { age: 35 * DAY, outcome: 'failed', log: true },
  ]);
  store.prune(2, NOW);
  const left = db.prepare("SELECT outcome, log IS NOT NULL AS has FROM attention_runs WHERE item_id = 2 AND outcome = 'stopped'").all();
  assert.equal(left.length, 48, 'the newest 50 stay (two ok runs and 48 stopped ones), the older stopped runs past 7 days go with their records');
  assert.ok(left.every(row => row.has), 'a stopped run keeps its log');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attention_runs WHERE item_id = 2 AND outcome = 'failed'").get().n, 0, 'older than 30 days: gone');
});

test('the log that comes to a record already beyond the newest 50 is dropped unless the run failed or stopped', () => {
  const { store, item, rows, db } = setup();
  item(1);
  rows(1, Array.from({ length: 60 }, (_, index) => index * 1000));
  const oldest = db.prepare('SELECT id FROM attention_runs WHERE item_id = 1 ORDER BY id LIMIT 1').pluck().get();
  store.update(oldest, { outcome: 'ok', log: { log: 'late', truncated: false, bytes: 4 } });
  assert.deepEqual(db.prepare('SELECT log, log_removed FROM attention_runs WHERE id = ?').get(oldest), { log: null, log_removed: 1 });
  store.update(oldest, { outcome: 'failed', log: { log: 'late', truncated: false, bytes: 4 } });
  assert.deepEqual(db.prepare('SELECT log, log_removed FROM attention_runs WHERE id = ?').get(oldest), { log: 'late', log_removed: 1 });
});

test('the failed filter lists the failed and the stopped runs; has_more and before work inside it; anything else is 400', () => {
  const { store, item, rows } = setup();
  item(1);
  const outcomes = ['ok', 'failed', 'ok', 'stopped', 'busy', 'skipped', 'failed', 'ok'];
  outcomes.forEach((outcome, index) => rows(1, [(outcomes.length - index) * 1000], { outcome }));
  const all = store.list(1, {}).runs;
  assert.equal(all.length, 8);
  const failed = store.list(1, { outcome: 'failed' });
  assert.deepEqual(failed.runs.map(run => run.outcome), ['failed', 'stopped', 'failed']);
  assert.equal(failed.has_more, false);
  const page = store.list(1, { outcome: 'failed', limit: 2 });
  assert.deepEqual([page.runs.length, page.has_more], [2, true]);
  assert.deepEqual(store.list(1, { outcome: 'failed', limit: 2, before: page.runs[1].id }).runs.map(run => run.outcome), ['failed']);
  assert.deepEqual(store.list(1, { outcome: '' }).runs.length, 8, 'an empty filter is no filter');
  assert.throws(() => store.list(1, { outcome: 'ok' }), { code: 'VALIDATION_FAILED', statusCode: 400 });
});

test('the prune reads the index of the item only: every statement of it is a SEARCH on idx_attention_runs_item, never a table scan', () => {
  const { store, item, rows, db } = setup();
  item(1);
  rows(1, Array.from({ length: 1200 }, (_, index) => index * 1000));
  store.prune(1, NOW);
  // The statements of the prune, as the store writes them.
  const names = sql => [...new Set([...sql.matchAll(/[@:]([a-z_]+)/g)].map(match => match[1]))];
  const sqlOf = [
    'SELECT id FROM attention_runs WHERE item_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?',
    'DELETE FROM attention_runs WHERE item_id = @item AND (id <= @cap OR started_at < @max OR (id < @keep AND started_at < @week))',
    "UPDATE attention_runs SET log = NULL, log_truncated = 0, log_bytes = NULL, log_removed = 1 WHERE item_id = @item AND id < @keep AND log IS NOT NULL AND outcome NOT IN ('failed', 'stopped')",
  ];
  for (const sql of sqlOf) {
    const params = Object.fromEntries(names(sql).map(name => [name, null]));
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(names(sql).length ? [params] : [null, null])).map(row => row.detail).join(' | ');
    assert.match(plan, /SEARCH attention_runs USING (COVERING )?INDEX idx_attention_runs_item \(item_id=\?/, plan);
    assert.doesNotMatch(plan, /SCAN attention_runs/, plan);
  }
});

test('pruneAll at start prunes every item', () => {
  const { store, item, rows, count } = setup();
  for (const id of [1, 2, 3]) item(id);
  rows(1, Array.from({ length: 70 }, (_, index) => (8 + index) * DAY));
  rows(2, [40 * DAY, 2 * DAY]);
  rows(3, [DAY]);
  store.pruneAll(NOW);
  assert.deepEqual([count(1), count(2), count(3)], [23, 1, 1], 'item 1: ages 8 to 30 days (30 days exactly stays); item 2: the one past 30 days goes');
});
