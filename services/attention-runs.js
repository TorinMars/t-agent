// The run records of T-Attention scheduled tasks ("Run records" in docs/design/attention-schedules.md): one row of attention_runs per firing and per
// run now (remind, prompt, script), on the engine that owns the item only. services/attention.js writes them (in the firing's transaction, inside a
// savepoint, so a failed record never stops or doubles a firing) and serves them; a script's record also keeps its output log
// (lib/attention-run-log.js). Per item the newest KEEP records are kept and none older than MAX_AGE_DAYS; deleting the item deletes them.
// The records are not part of the item JSON, the change stream or the copies of linked engines: those never carry a log.
const KINDS = ['remind', 'prompt', 'script'];
const TRIGGERS = ['schedule', 'manual'];
const OUTCOMES = ['running', 'ok', 'failed', 'stopped', 'skipped', 'busy'];
const KEEP = 50;
const MAX_AGE_DAYS = 30;
const LIST_DEFAULT = 20;
const LIST_MAX = 50;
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
    log_bytes     INTEGER
  )`);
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
    summary: row.summary || '', terminal_id: row.terminal_id || null, has_log: Boolean(row.has_log), log_truncated: Boolean(row.log_truncated),
  };
}

// error(code, message, status) makes the service's AttentionError.
function createRunStore({ db, now = () => new Date(), error }) {
  ensureRunsTable(db);
  const VIEW_COLUMNS = 'id, item_id, kind, trigger, started_at, finished_at, outcome, exit_code, duration_ms, missed, summary, terminal_id, log_truncated, (log IS NOT NULL) AS has_log';
  const insertRow = db.prepare(`INSERT INTO attention_runs (item_id, kind, trigger, started_at, finished_at, outcome, exit_code, duration_ms, missed, summary, terminal_id)
    VALUES (@item_id, @kind, @trigger, @started_at, @finished_at, @outcome, @exit_code, @duration_ms, @missed, @summary, @terminal_id)`);
  const selectRow = db.prepare(`SELECT ${VIEW_COLUMNS} FROM attention_runs WHERE id = ?`);
  const cutoff = atMs => new Date(atMs - MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString();

  // Keeps the newest KEEP records of the item and none started before the cutoff.
  function prune(itemId, atMs = now().getTime()) {
    db.prepare(`DELETE FROM attention_runs WHERE item_id = ? AND (started_at < ? OR id NOT IN (SELECT id FROM attention_runs WHERE item_id = ? ORDER BY id DESC LIMIT ${KEEP}))`)
      .run(itemId, cutoff(atMs), itemId);
  }
  // Every item at once (at start).
  function pruneAll(atMs = now().getTime()) {
    db.prepare('DELETE FROM attention_runs WHERE started_at < ?').run(cutoff(atMs));
    for (const { item_id: itemId } of db.prepare(`SELECT item_id FROM attention_runs GROUP BY item_id HAVING COUNT(*) > ${KEEP}`).all()) prune(itemId, atMs);
  }

  // A new record: { item_id, kind, trigger, started_at, outcome, summary, finished_at?, exit_code?, duration_ms?, missed?, terminal_id? } -> its id.
  function insert(fields) {
    if (!KINDS.includes(fields.kind) || !TRIGGERS.includes(fields.trigger) || !OUTCOMES.includes(fields.outcome)) throw new Error('not a run record');
    const finished = fields.outcome === 'running' ? null : (fields.finished_at || fields.started_at);
    const id = Number(insertRow.run({
      item_id: fields.item_id, kind: fields.kind, trigger: fields.trigger, started_at: fields.started_at, finished_at: finished, outcome: fields.outcome,
      exit_code: Number.isInteger(fields.exit_code) ? fields.exit_code : null,
      duration_ms: Number.isFinite(fields.duration_ms) ? Math.round(fields.duration_ms) : (finished ? Math.max(0, Date.parse(finished) - Date.parse(fields.started_at)) : null),
      missed: Number.isInteger(fields.missed) && fields.missed > 1 ? fields.missed : null,
      summary: clip(fields.summary), terminal_id: fields.terminal_id ? String(fields.terminal_id) : null,
    }).lastInsertRowid);
    prune(fields.item_id, Date.parse(fields.started_at));
    return id;
  }

  // Changes a record: any of outcome, finished_at, exit_code, duration_ms, summary, terminal_id, and log ({ log, truncated, bytes }).
  function update(id, fields) {
    const set = {};
    if (fields.outcome !== undefined) { if (!OUTCOMES.includes(fields.outcome)) throw new Error('not a run outcome'); set.outcome = fields.outcome; }
    if (fields.finished_at !== undefined) set.finished_at = fields.finished_at;
    if (fields.exit_code !== undefined) set.exit_code = Number.isInteger(fields.exit_code) ? fields.exit_code : null;
    if (fields.duration_ms !== undefined) set.duration_ms = Number.isFinite(fields.duration_ms) ? Math.round(fields.duration_ms) : null;
    if (fields.summary !== undefined) set.summary = clip(fields.summary);
    if (fields.terminal_id !== undefined) set.terminal_id = fields.terminal_id ? String(fields.terminal_id) : null;
    if (fields.log && typeof fields.log.log === 'string') {
      set.log = fields.log.log;
      set.log_truncated = fields.log.truncated ? 1 : 0;
      set.log_bytes = Number.isFinite(fields.log.bytes) ? fields.log.bytes : Buffer.byteLength(fields.log.log, 'utf8');
    }
    const columns = Object.keys(set);
    if (!columns.length) return;
    db.prepare(`UPDATE attention_runs SET ${columns.map(column => `${column} = @${column}`).join(', ')} WHERE id = @id`).run({ ...set, id });
  }

  const get = id => runView(selectRow.get(Number(id)));
  // The open script record of an item's terminal (one whose terminal is not written yet counts: its start and end came together).
  const openScript = (itemId, terminalId) => db.prepare("SELECT id, started_at FROM attention_runs WHERE item_id = ? AND outcome = 'running' AND (terminal_id = ? OR terminal_id IS NULL) ORDER BY (terminal_id IS NULL), id DESC LIMIT 1")
    .get(itemId, terminalId === undefined || terminalId === null ? null : String(terminalId)) || null;
  // Every record still open (at start, after the script runs were ended): stopped.
  // keepTerminals: the terminal ids of runs that go on elsewhere (a script on another engine), left open.
  function endOpen(at, summary, { keepTerminals = [] } = {}) {
    const keep = new Set(keepTerminals.map(String));
    const open = db.prepare("SELECT id, started_at, terminal_id FROM attention_runs WHERE outcome = 'running'").all().filter(row => !keep.has(String(row.terminal_id)));
    for (const row of open) update(row.id, { outcome: 'stopped', finished_at: at, duration_ms: Math.max(0, Date.parse(at) - Date.parse(row.started_at)), summary });
    return open.length;
  }

  // GET /:id/runs: { runs (newest first), has_more }. before: a run id (the page's "More").
  function list(itemId, { limit, before } = {}) {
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
    const rows = below === null
      ? db.prepare(`SELECT ${VIEW_COLUMNS} FROM attention_runs WHERE item_id = ? ORDER BY id DESC LIMIT ?`).all(itemId, count + 1)
      : db.prepare(`SELECT ${VIEW_COLUMNS} FROM attention_runs WHERE item_id = ? AND id < ? ORDER BY id DESC LIMIT ?`).all(itemId, below, count + 1);
    return { runs: rows.slice(0, count).map(runView), has_more: rows.length > count };
  }

  // GET /:id/runs/:runId/log: { log, truncated, bytes }.
  function log(itemId, runId) {
    const row = Number.isSafeInteger(Number(runId)) ? db.prepare('SELECT item_id, log, log_truncated, log_bytes FROM attention_runs WHERE id = ?').get(Number(runId)) : null;
    if (!row || row.item_id !== itemId) throw error('RUN_NOT_FOUND', 'Run not found', 404);
    if (row.log === null || row.log === undefined) throw error('LOG_NOT_FOUND', 'This run has no log', 404);
    return { log: row.log, truncated: Boolean(row.log_truncated), bytes: Number.isFinite(row.log_bytes) ? row.log_bytes : Buffer.byteLength(row.log, 'utf8') };
  }

  const removeItem = itemId => db.prepare('DELETE FROM attention_runs WHERE item_id = ?').run(itemId);

  return { insert, update, get, openScript, endOpen, list, log, prune, pruneAll, removeItem };
}

module.exports = { createRunStore, ensureRunsTable, runView, KINDS, TRIGGERS, OUTCOMES, KEEP, MAX_AGE_DAYS, LIST_MAX, CAPABILITY };
