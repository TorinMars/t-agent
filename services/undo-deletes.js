// Deleting with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md): the one server mechanism for a deletion that can be taken back.
//
// A recoverable kind is deleted at once, through the store's own delete, so every list, every page push and every sync sees an ordinary delete (the
// tombstone or the missing row the store already makes). In the same transaction the exact record as it was (its row, its children, their order and
// links) is kept here as a snapshot for the window (WINDOW_MS). `restore` within the window writes the snapshot back through the kind's adapter, as a
// change that is newer than the delete, so the syncs carry it to every engine like any other change and the restore wins over the delete there.
// After the window the snapshot is purged and the delete is final.
//
// Storage: the table `undo_deletes` (db/schema.sql; ensureTable here for a database made from an older copy of that file; no schema generation, an
// older version leaves the table alone). One row per (kind, ref). The purge is lazy: every keep and take drops the rows past their time, the start
// of the server drops them (`resume`), and one timer, armed only while a snapshot waits, drops the last ones. A restart never brings a record back
// (it was deleted before the restart) and never loses an Undo that is still in time (the snapshot is in the database).
//
// createUndoDeletes({ db, now, windowMs }) -> the service; getUndoDeletes() is the shared one of this server. Every kind registers an adapter:
//   register(kind, { restore(snapshot, info) -> result })   restore writes the snapshot back; `info` is { ref, deleted_at, by }.
// The store's own delete calls `keep(kind, ref, snapshot, { by })` inside its transaction and answers the `undo` it returns to the page; its restore
// route calls `restore(kind, ref)`.
const CAPABILITY = 'delete:undo';
// The kinds an engine can delete with Undo, each listed in /v1/info as `delete:undo:<kind>` (a page keeps the confirmation for an engine without it).
const KINDS = Object.freeze(['attention-task', 'learn-chat', 'memory', 'memories', 'connection']);
// The page offers Undo while its capsule shows (8 s, held while the pointer, a finger or the focus is on it); the server keeps the snapshot much
// longer, so an Undo of a capsule that was held is still in time and a slow link does not lose it.
const WINDOW_MS = 5 * 60 * 1000;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const KIND = /^[a-z][a-z0-9-]{0,39}$/;
const REF = /^[^\u0000-\u001f\u007f]{1,300}$/;

const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode });

function ensureTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS undo_deletes (
    kind       TEXT    NOT NULL,
    ref        TEXT    NOT NULL,
    snapshot   TEXT    NOT NULL,
    deleted_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    by         TEXT    NOT NULL DEFAULT '',
    PRIMARY KEY (kind, ref)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_undo_deletes_expires ON undo_deletes (expires_at)');
}

function createUndoDeletes({ db, now = Date.now, windowMs = WINDOW_MS, setTimer = setTimeout, clearTimer = clearTimeout, log = line => console.warn(line) } = {}) {
  if (!db) throw new TypeError('createUndoDeletes needs a database');
  ensureTable(db);
  const adapters = new Map();
  const insert = db.prepare(`INSERT INTO undo_deletes (kind, ref, snapshot, deleted_at, expires_at, by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(kind, ref) DO UPDATE SET snapshot = excluded.snapshot, deleted_at = excluded.deleted_at, expires_at = excluded.expires_at, by = excluded.by`);
  const select = db.prepare('SELECT * FROM undo_deletes WHERE kind = ? AND ref = ?');
  const remove = db.prepare('DELETE FROM undo_deletes WHERE kind = ? AND ref = ?');
  const expired = db.prepare('DELETE FROM undo_deletes WHERE expires_at <= ?');
  const next = db.prepare('SELECT MIN(expires_at) FROM undo_deletes').pluck();
  let timer = null;
  let timerAt = Infinity;

  const checkKind = kind => { if (typeof kind !== 'string' || !KIND.test(kind)) throw new TypeError(`Not a kind: ${kind}`); };
  const checkRef = ref => { if (typeof ref !== 'string' || !REF.test(ref)) throw fault('INVALID_UNDO_REF', 400); };

  function purge() {
    const count = expired.run(now()).changes;
    arm();
    return count;
  }
  // One timer, only while a snapshot waits, at the earliest end; it drops what is past its time and arms itself for the next one.
  function arm() {
    const at = next.get();
    if (!Number.isFinite(at)) { if (timer) clearTimer(timer); timer = null; timerAt = Infinity; return; }
    if (timer && at >= timerAt) return;
    if (timer) clearTimer(timer);
    timerAt = at;
    timer = setTimer(() => {
      timer = null;
      timerAt = Infinity;
      try { purge(); } catch (error) { log(`[undo] could not purge the deleted records: ${error.message}`); }
    }, Math.max(0, at - now()) + 50);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  const service = {
    windowMs,
    register(kind, adapter) {
      checkKind(kind);
      if (!adapter || typeof adapter.restore !== 'function') throw new TypeError(`The adapter of ${kind} needs restore()`);
      adapters.set(kind, adapter);
      return service;
    },
    has: kind => adapters.has(kind),
    // Keeps the snapshot of a record the store is deleting now (call it inside the store's transaction). Deleting the same record again replaces
    // the earlier snapshot. -> the `undo` of the answer: { kind, ref, deleted_at, expires_at, window_ms } (times in ms).
    keep(kind, ref, snapshot, { by = '' } = {}) {
      checkKind(kind);
      checkRef(ref);
      const text = JSON.stringify(snapshot === undefined ? null : snapshot);
      if (Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) throw fault('UNDO_SNAPSHOT_TOO_LARGE', 413);
      const at = now();
      expired.run(at);
      insert.run(kind, ref, text, at, at + windowMs, String(by || '').slice(0, 120));
      arm();
      return { kind, ref, deleted_at: at, expires_at: at + windowMs, window_ms: windowMs };
    },
    // The snapshot of a record, or null (never kept, restored already, or past its time).
    peek(kind, ref) {
      const row = select.get(kind, ref);
      if (!row || row.expires_at <= now()) return null;
      return { snapshot: JSON.parse(row.snapshot), deleted_at: row.deleted_at, expires_at: row.expires_at, by: row.by };
    },
    // Writes a record back: the adapter's restore and the removal of the snapshot are one transaction. -> the adapter's result.
    // 404 DELETE_NOT_UNDOABLE: no snapshot (never deleted with Undo, or restored already); 410 UNDO_EXPIRED: the window is over.
    restore(kind, ref, extra = {}) {
      checkKind(kind);
      checkRef(ref);
      const adapter = adapters.get(kind);
      if (!adapter) throw fault('DELETE_NOT_UNDOABLE', 404);
      const found = select.get(kind, ref);
      if (!found) throw fault('DELETE_NOT_UNDOABLE', 404);
      if (found.expires_at <= now()) { remove.run(kind, ref); arm(); throw fault('UNDO_EXPIRED', 410); }
      const result = db.transaction(() => {
        const row = select.get(kind, ref);
        if (!row) throw fault('DELETE_NOT_UNDOABLE', 404);
        remove.run(kind, ref);
        return adapter.restore(JSON.parse(row.snapshot), { ref, deleted_at: row.deleted_at, by: row.by, ...extra });
      })();
      arm();
      if (adapter.after) { try { adapter.after(result); } catch (error) { log(`[undo] after the restore of ${kind}: ${error.message}`); } }
      return result;
    },
    // The snapshot goes without a restore (the record was deleted for good another way).
    forget(kind, ref) { const gone = remove.run(kind, ref).changes > 0; if (gone) arm(); return gone; },
    purge,
    // At the start of the server: what is past its time goes, the timer waits for the rest.
    resume() { return purge(); },
    stop() { if (timer) clearTimer(timer); timer = null; timerAt = Infinity; },
    get size() { return db.prepare('SELECT COUNT(*) FROM undo_deletes').pluck().get(); },
  };
  return service;
}

// The `undo` part of an answer as the page gets it: ISO times.
const undoJson = undo => (undo ? { kind: undo.kind, deleted_at: new Date(undo.deleted_at).toISOString(), expires_at: new Date(undo.expires_at).toISOString(), window_ms: undo.window_ms } : null);

// The capabilities of /v1/info: `delete:undo` and one `delete:undo:<kind>` per kind.
const capabilities = () => [CAPABILITY, ...KINDS.map(kind => `${CAPABILITY}:${kind}`)];

// The answer of an undoable delete route that cannot keep this record (a company computer that hands its data over, a task with sub-tasks, a copy):
// nothing is deleted, and the page asks the confirmation and sends the plain delete instead.
const unsupported = (reason = '') => Object.assign(fault('DELETE_UNDO_UNSUPPORTED', 409), { reason });

// Rows written back exactly as they were kept (the columns the table has now). Only for the tables of the kinds above. `conflict`: 'fail' (default;
// the adapter checked what could be in the way), 'replace' (only for a table whose one key is the record's own, such as a tombstone row of the same
// record), 'ignore' (a child row that is there already).
const TABLES = new Set(['attention_items', 'attention_events', 'attention_runs', 'attention_aliases', 'learn_convos', 'learn_convo_messages', 'memories', 'remote_servers']);
const VERBS = { fail: 'INSERT', replace: 'INSERT OR REPLACE', ignore: 'INSERT OR IGNORE' };
function putRows(db, table, rows, { conflict = 'fail' } = {}) {
  if (!TABLES.has(table)) throw new TypeError(`Not a table of a deletable kind: ${table}`);
  if (!VERBS[conflict]) throw new TypeError(`Not a conflict rule: ${conflict}`);
  const known = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
  let count = 0;
  for (const row of rows || []) {
    const columns = Object.keys(row || {}).filter(column => known.has(column));
    if (!columns.length) continue;
    count += db.prepare(`${VERBS[conflict]} INTO ${table} (${columns.map(column => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map(column => row[column])).changes;
  }
  return count;
}

let shared = null;
function getUndoDeletes() {
  if (!shared) shared = createUndoDeletes({ db: require('../db') });
  return shared;
}

module.exports = { CAPABILITY, KINDS, WINDOW_MS, MAX_SNAPSHOT_BYTES, createUndoDeletes, getUndoDeletes, ensureTable, undoJson, capabilities, unsupported, putRows };
