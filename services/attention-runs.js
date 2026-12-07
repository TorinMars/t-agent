// The run records of T-Attention scheduled tasks ("Run records" in docs/design/attention-schedule-runs.md): one row of attention_runs per firing and per
// run now (remind, prompt, script), on the engine that owns the item only. services/attention.js writes them (in the firing's transaction, inside a
// savepoint, so a failed record never stops or doubles a firing) and serves them; a script's record also keeps its output log
// (lib/attention-run-log.js). Retention (pruned after every insert and at start): a record stays when it is one of the newest KEEP of its item or started
// within KEEP_DAYS, never past MAX_AGE_DAYS, and at most MAX_PER_ITEM per item; a log stays only for the newest KEEP records and for failed or stopped
// runs (the record stays and says "log removed"). Deleting the item deletes them.
// The records are not part of the item JSON, the change stream or the copies of linked engines: those never carry a log.
const KINDS = ['remind', 'prompt', 'script'];
const TRIGGERS = ['schedule', 'manual'];
// 'waiting': a prompt that waits for its session to be idle (services/prompt-delivery.js); `delivery` keeps what the recovery at start needs.
const OUTCOMES = ['running', 'waiting', 'ok', 'failed', 'stopped', 'skipped', 'busy'];
const KEEP = 50;
const KEEP_DAYS = 7;
const MAX_AGE_DAYS = 30;
const MAX_PER_ITEM = 1000;
const LIST_DEFAULT = 20;
const LIST_MAX = 50;
// The `outcome` filter of the list: 'failed' is the failed and the stopped runs.
const OUTCOME_FILTERS = { failed: ['failed', 'stopped'] };
const SUMMARY_MAX = 300;
// Capability in /v1/info: GET /v1/attention/:id/runs and /runs/:runId/log, and `run` in the answer of run now.
const CAPABILITY = 'attention:runs';

// Schema 30 (db/schema.sql makes it on every start; here too for a database made from an older schema.sql, as ensureScheduleColumns does).
function ensureRunsTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS attention_runs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id       INTEGER NOT NULL REFERENCES attention_items(id) ON DELETE CASCADE,
    kind          TEXT    NOT NULL,
    trigger       TEXT    NOT NULL,
    started_at    TEXT    NOT NULL,
    finished_at   TEXT,
    outcome       TEXT    NOT NULL,
    exit_code     INTEGER,
    duration_ms   INTEGER,
    missed        INTEGER,
    summary       TEXT    NOT NULL DEFAULT '',
    terminal_id   TEXT,
    log           TEXT,
    log_truncated INTEGER NOT NULL DEFAULT 0,
    log_bytes     INTEGER,
    run_id        TEXT,
    log_removed   INTEGER NOT NULL DEFAULT 0,
    delivery      TEXT
  )`);
  // A table made before the background runs: the id of a run without a terminal, and the mark of a log the retention removed.
  const columns = db.prepare('PRAGMA table_info(attention_runs)').all().map(column => column.name);
  if (!columns.includes('run_id')) db.exec('ALTER TABLE attention_runs ADD COLUMN run_id TEXT');
  if (!columns.includes('log_removed')) db.exec('ALTER TABLE attention_runs ADD COLUMN log_removed INTEGER NOT NULL DEFAULT 0');
  if (!columns.includes('delivery')) db.exec('ALTER TABLE attention_runs ADD COLUMN delivery TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_attention_runs_item ON attention_runs (item_id, id)');
}

const clip = value => String(value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, SUMMARY_MAX);

// The answer shape of one record (without the log). missed: how many due times one scheduled firing stood for (the engine was off), null for one.
function runView(row) {
  if (!row) return null;
  return {
    id: row.id, kind: row.kind, trigger: row.trigger, started_at: row.started_at, finished_at: row.finished_at || null, outcome: row.outcome,
    exit_code: Number.isInteger(row.exit_code) ? row.exit_code : null, duration_ms: Number.isFinite(row.duration_ms) ? row.duration_ms : null,
    missed: Number.isInteger(row.missed) && row.missed > 1 ? row.missed : null,
    summary: row.summary || '', terminal_id: row.terminal_id || null, run_id: row.run_id || null, has_log: Boolean(row.has_log), log_truncated: Boolean(row.log_truncated),
    log_removed: Boolean(row.log_removed),
  };
}

// error(code, message, status) makes the service's AttentionError.
function createRunStore({ db, now = () => new Date(), error }) {
  ensureRunsTable(db);
  const VIEW_COLUMNS = 'id, item_id, kind, trigger, started_at, finished_at, outcome, exit_code, duration_ms, missed, summary, terminal_id, run_id, log_truncated, log_removed, (log IS NOT NULL) AS has_log';
  const insertRow = db.prepare(`INSERT INTO attention_runs (item_id, kind, trigger, started_at, finished_at, outcome, exit_code, duration_ms, missed, summary, terminal_id, run_id, delivery)
    VALUES (@item_id, @kind, @trigger, @started_at, @finished_at, @outcome, @exit_code, @duration_ms, @missed, @summary, @terminal_id, @run_id, @delivery)`);
  const selectRow = db.prepare(`SELECT ${VIEW_COLUMNS} FROM attention_runs WHERE id = ?`);
  const cutoff = (atMs, days) => new Date(atMs - days * 24 * 60 * 60 * 1000).toISOString();
  // The id of the n-th newest record of an item (1 = the newest), or 0 when it has fewer: an index walk of (item_id, id), at most n entries.
  const nthNewest = db.prepare('SELECT id FROM attention_runs WHERE item_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?');
  const nthId = (itemId, n) => { const row = nthNewest.get(itemId, n - 1); return row ? row.id : 0; };
  // The records beyond the rules go: older than MAX_AGE_DAYS, beyond MAX_PER_ITEM, or beyond the newest KEEP and older than KEEP_DAYS. The logs of
  // the records beyond the newest KEEP go too, unless the run failed or stopped (it is still within MAX_AGE_DAYS then). Every statement works on the
  // item's own range of the index (item_id, id): with 1000 records an insert reads at most about 1000 index entries, never the table.
  const deleteOld = db.prepare('DELETE FROM attention_runs WHERE item_id = @item AND (id <= @cap OR started_at < @max OR (id < @keep AND started_at < @week))');
  const dropLogs = db.prepare("UPDATE attention_runs SET log = NULL, log_truncated = 0, log_bytes = NULL, log_removed = 1 WHERE item_id = @item AND id < @keep AND log IS NOT NULL AND outcome NOT IN ('failed', 'stopped')");
  function prune(itemId, atMs = now().getTime()) {
    const keep = nthId(itemId, KEEP);
    deleteOld.run({ item: itemId, cap: nthId(itemId, MAX_PER_ITEM + 1), max: cutoff(atMs, MAX_AGE_DAYS), keep, week: cutoff(atMs, KEEP_DAYS) });
    if (keep) dropLogs.run({ item: itemId, keep });
  }
  // Every item at once (at start).
  function pruneAll(atMs = now().getTime()) {
    for (const { item_id: itemId } of db.prepare('SELECT DISTINCT item_id FROM attention_runs').all()) prune(itemId, atMs);
  }

  // A new record: { item_id, kind, trigger, started_at, outcome, summary, finished_at?, exit_code?, duration_ms?, missed?, terminal_id?, run_id? } -> its id.
  function insert(fields) {
    if (!KINDS.includes(fields.kind) || !TRIGGERS.includes(fields.trigger) || !OUTCOMES.includes(fields.outcome)) throw new Error('not a run record');
    const finished = fields.outcome === 'running' || fields.outcome === 'waiting' ? null : (fields.finished_at || fields.started_at);
    const id = Number(insertRow.run({
      item_id: fields.item_id, kind: fields.kind, trigger: fields.trigger, started_at: fields.started_at, finished_at: finished, outcome: fields.outcome,
      exit_code: Number.isInteger(fields.exit_code) ? fields.exit_code : null,
      duration_ms: Number.isFinite(fields.duration_ms) ? Math.round(fields.duration_ms) : (finished ? Math.max(0, Date.parse(finished) - Date.parse(fields.started_at)) : null),
      missed: Number.isInteger(fields.missed) && fields.missed > 1 ? fields.missed : null,
      summary: clip(fields.summary), terminal_id: fields.terminal_id ? String(fields.terminal_id) : null, run_id: fields.run_id ? String(fields.run_id) : null,
      delivery: fields.delivery ? JSON.stringify(fields.delivery) : null,
    }).lastInsertRowid);
    prune(fields.item_id, Date.parse(fields.started_at));
    return id;
  }

  // Changes a record: any of outcome, finished_at, exit_code, duration_ms, summary, terminal_id, run_id, and log ({ log, truncated, bytes }).
  function update(id, fields) {
    const set = {};
    if (fields.outcome !== undefined) { if (!OUTCOMES.includes(fields.outcome)) throw new Error('not a run outcome'); set.outcome = fields.outcome; }
    if (fields.finished_at !== undefined) set.finished_at = fields.finished_at;
    if (fields.exit_code !== undefined) set.exit_code = Number.isInteger(fields.exit_code) ? fields.exit_code : null;
    if (fields.duration_ms !== undefined) set.duration_ms = Number.isFinite(fields.duration_ms) ? Math.round(fields.duration_ms) : null;
    if (fields.summary !== undefined) set.summary = clip(fields.summary);
    if (fields.terminal_id !== undefined) set.terminal_id = fields.terminal_id ? String(fields.terminal_id) : null;
    if (fields.run_id !== undefined) set.run_id = fields.run_id ? String(fields.run_id) : null;
    if (fields.delivery !== undefined) set.delivery = fields.delivery ? JSON.stringify(fields.delivery) : null;
    if (fields.log && typeof fields.log.log === 'string') {
      set.log = fields.log.log;
      set.log_truncated = fields.log.truncated ? 1 : 0;
      set.log_bytes = Number.isFinite(fields.log.bytes) ? fields.log.bytes : Buffer.byteLength(fields.log.log, 'utf8');
    }
    const columns = Object.keys(set);
    if (!columns.length) return;
    db.prepare(`UPDATE attention_runs SET ${columns.map(column => `${column} = @${column}`).join(', ')} WHERE id = @id`).run({ ...set, id });
    // A log that comes to a record already beyond the newest KEEP (a long run) is kept only for a failed or stopped one.
    if (set.log !== undefined) { const row = db.prepare('SELECT item_id FROM attention_runs WHERE id = ?').get(id); if (row) prune(row.item_id); }
  }

  const get = id => runView(selectRow.get(Number(id)));
  // The open script record of an item's run (`key`: its terminal id or its run id; one whose id is not written yet counts: its start and end came together).
  const openScript = (itemId, key) => db.prepare("SELECT id, started_at FROM attention_runs WHERE item_id = @item AND outcome = 'running' AND (terminal_id = @key OR run_id = @key OR (terminal_id IS NULL AND run_id IS NULL)) ORDER BY (terminal_id IS NULL AND run_id IS NULL), id DESC LIMIT 1")
    .get({ item: itemId, key: key === undefined || key === null ? null : String(key) }) || null;
  // Every record still open (at start, after the script runs were ended): stopped.
  // keepTerminals: the terminal ids of runs that go on elsewhere (a script on another engine), and their run ids, left open.
  function endOpen(at, summary, { keepTerminals = [] } = {}) {
    const keep = new Set(keepTerminals.map(String));
    const open = db.prepare("SELECT id, started_at, terminal_id, run_id FROM attention_runs WHERE outcome = 'running'").all().filter(row => !keep.has(String(row.terminal_id)) && !keep.has(String(row.run_id)));
    for (const row of open) update(row.id, { outcome: 'stopped', finished_at: at, duration_ms: Math.max(0, Date.parse(at) - Date.parse(row.started_at)), summary });
    return open.length;
  }

  // GET /:id/runs: { runs (newest first), has_more }. before: a run id (the page's "More").
  // outcome: 'failed' lists the failed and the stopped runs only (the page's "Failed only"); anything else but empty is 400.
  function list(itemId, { limit, before, outcome } = {}) {
    let count = LIST_DEFAULT;
    if (limit !== undefined && limit !== null && limit !== '') {
      count = Number(limit);
      if (!Number.isInteger(count) || count < 1 || count > LIST_MAX) throw error('VALIDATION_FAILED', `limit must be a whole number from 1 to ${LIST_MAX}`, 400);
    }
    let below = null;
    if (before !== undefined && before !== null && before !== '') {
      below = Number(before);
      if (!Number.isSafeInteger(below) || below < 1) throw error('VALIDATION_FAILED', 'before must be a run id', 400);
    }
    let only = null;
    if (outcome !== undefined && outcome !== null && outcome !== '') {
      only = OUTCOME_FILTERS[outcome];
      if (!only) throw error('VALIDATION_FAILED', `outcome must be ${Object.keys(OUTCOME_FILTERS).join(' or ')}`, 400);
    }
    const filter = only ? ` AND outcome IN (${only.map(name => `'${name}'`).join(', ')})` : '';
    const rows = below === null
      ? db.prepare(`SELECT ${VIEW_COLUMNS} FROM attention_runs WHERE item_id = ?${filter} ORDER BY id DESC LIMIT ?`).all(itemId, count + 1)
      : db.prepare(`SELECT ${VIEW_COLUMNS} FROM attention_runs WHERE item_id = ? AND id < ?${filter} ORDER BY id DESC LIMIT ?`).all(itemId, below, count + 1);
    return { runs: rows.slice(0, count).map(runView), has_more: rows.length > count };
  }

  // GET /:id/runs/:runId/log: { log, truncated, bytes }, and { ..., running: true } for the log so far of a run that is still open (`live(run_id)` gives it:
  // { log, truncated, bytes } or null; only a background run on this engine has one).
  function log(itemId, runId, { live = null } = {}) {
    const row = Number.isSafeInteger(Number(runId)) ? db.prepare('SELECT item_id, outcome, run_id, log, log_truncated, log_bytes, log_removed FROM attention_runs WHERE id = ?').get(Number(runId)) : null;
    if (!row || row.item_id !== itemId) throw error('RUN_NOT_FOUND', 'Run not found', 404);
    if ((row.log === null || row.log === undefined) && row.outcome === 'running' && row.run_id && typeof live === 'function') {
      let partial = null;
      try { partial = live(row.run_id); } catch { partial = null; }
      if (partial && typeof partial.log === 'string') return { log: partial.log, truncated: Boolean(partial.truncated), bytes: Number.isFinite(partial.bytes) ? partial.bytes : Buffer.byteLength(partial.log, 'utf8'), running: true };
    }
    if (row.log === null || row.log === undefined) throw error('LOG_NOT_FOUND', row.log_removed ? 'The log of this run was removed' : 'This run has no log', 404);
    return { log: row.log, truncated: Boolean(row.log_truncated), bytes: Number.isFinite(row.log_bytes) ? row.log_bytes : Buffer.byteLength(row.log, 'utf8') };
  }

  // The records of prompts that still wait: [{ id, item_id, started_at, delivery }] (the recovery at start).
  const openDeliveries = () => db.prepare("SELECT id, item_id, started_at, delivery FROM attention_runs WHERE outcome = 'waiting' ORDER BY id").all()
    .map(row => { let delivery = null; try { delivery = row.delivery ? JSON.parse(row.delivery) : null; } catch { delivery = null; } return { ...row, delivery }; });
  const rawDelivery = id => { const row = db.prepare('SELECT delivery, outcome FROM attention_runs WHERE id = ?').get(Number(id)); if (!row) return null; try { return { outcome: row.outcome, delivery: row.delivery ? JSON.parse(row.delivery) : null }; } catch { return { outcome: row.outcome, delivery: null }; } };

  const removeItem = itemId => db.prepare('DELETE FROM attention_runs WHERE item_id = ?').run(itemId);

  return { insert, update, get, openScript, endOpen, list, log, prune, pruneAll, removeItem, openDeliveries, rawDelivery };
}

module.exports = { createRunStore, ensureRunsTable, runView, KINDS, TRIGGERS, OUTCOMES, KEEP, KEEP_DAYS, MAX_AGE_DAYS, MAX_PER_ITEM, LIST_MAX, OUTCOME_FILTERS, CAPABILITY };
