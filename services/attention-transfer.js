// Moving T-Attention tasks between engines ("Tasks on the main engine" in docs/design/attention-schedules.md).
//
// Once one engine is marked as the main engine the tasks live only there. An engine that still holds tasks from before (a normal engine, or the engine that
// was the main one) hands them over to the main engine in batches (`plan` and `batch` here, `import` on the main engine) and keeps a backup file of them
// when the main engine has confirmed every one (`commit`, then `retire`). Task ids are local integers, so the main engine gives each task its own id and
// remembers the old one in the alias table `attention_aliases` (`<instance id>:<old id>` -> the new id): a request that still names an old id reaches the
// right task, and a batch that is sent again maps to the same tasks (the import is idempotent). The one exception is a switch of the main engine: the
// old main engine's tasks keep their ids on the new main engine when the id is free there, so the ids that agents hold in their briefs stay valid.
const fs = require('node:fs');
const path = require('node:path');

const ID = /^\d{1,15}$/;
const INSTANCE = /^[A-Za-z0-9-]{1,64}$/;
const ALIAS = /^([A-Za-z0-9-]{1,64}):(\d{1,15})$/;
const ITEM_COLUMNS = ['title', 'notes', 'status', 'priority', 'due_date', 'source', 'external_ref', 'attention_reason', 'link_url', 'link_label', 'meta', 'context', 'sort_order',
  'created_at', 'updated_at', 'completed_at', 'parent_id', 'custom_status', 'result', 'schedule', 'then_action', 'next_at', 'schedule_state', 'runs', 'last_fired_at',
  'last_done_at', 'script_runs', 'snoozed_until', 'paused_at'];
const EVENT_COLUMNS = ['at', 'actor', 'type', 'from_status', 'to_status', 'data'];
const RUN_COLUMNS = ['kind', 'trigger', 'started_at', 'finished_at', 'outcome', 'exit_code', 'duration_ms', 'missed', 'summary', 'terminal_id', 'log', 'log_truncated', 'log_bytes'];
const BATCH_ITEMS = 40;
const BATCH_BYTES = 1_500_000;

const parse = value => { if (!value) return null; try { return JSON.parse(value); } catch { return null; } };
const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode });

function createTransfer({ db, now = () => new Date(), instance = () => '', dataDir = () => null }) {
  // The same table as db/schema.sql (schema 31), for a database made from an older copy of that file.
  db.exec(`CREATE TABLE IF NOT EXISTS attention_aliases (
    origin  TEXT    NOT NULL,
    old_id  INTEGER NOT NULL,
    item_id INTEGER NOT NULL REFERENCES attention_items(id) ON DELETE CASCADE,
    at      TEXT    NOT NULL,
    PRIMARY KEY (origin, old_id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_attention_aliases_item ON attention_aliases (item_id)');
  const selectAlias = db.prepare('SELECT item_id FROM attention_aliases WHERE origin = ? AND old_id = ?');
  const insertAlias = db.prepare('INSERT OR REPLACE INTO attention_aliases (origin, old_id, item_id, at) VALUES (?, ?, ?, ?)');

  // ---- Aliases (the main engine) ----
  const parseAlias = value => { const match = ALIAS.exec(String(value)); return match ? { origin: match[1], id: Number(match[2]) } : null; };
  // `<instance id>:<old id>` -> the task's id now, or null.
  function resolve(value) {
    const alias = parseAlias(value);
    if (!alias) return null;
    const row = selectAlias.get(alias.origin, alias.id);
    return row ? row.item_id : null;
  }
  const aliasRows = () => db.prepare('SELECT origin, old_id, item_id FROM attention_aliases').all();

  // ---- The sending side ----
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM attention_items').get().n;
  // The ids to send in the order a parent comes before its children.
  function plan() {
    const rows = db.prepare('SELECT id, parent_id FROM attention_items ORDER BY id').all();
    const known = new Set(rows.map(row => row.id));
    const kids = new Map();
    const roots = [];
    for (const row of rows) {
      if (row.parent_id && known.has(row.parent_id)) { if (!kids.has(row.parent_id)) kids.set(row.parent_id, []); kids.get(row.parent_id).push(row.id); } else roots.push(row.id);
    }
    const out = [];
    const seen = new Set();
    for (let index = 0; index < roots.length; index += 1) {
      const id = roots[index];
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      for (const child of kids.get(id) || []) roots.splice(index + 1, 0, child);
    }
    for (const row of rows) if (!seen.has(row.id)) { seen.add(row.id); out.push(row.id); } // a parent loop that cannot happen: nothing is lost
    return out;
  }
  // One task with its timeline and run records, as the main engine takes it. `origin`: this engine, put on the session and prompt targets that name it.
  function packItem(id, origin) {
    const row = db.prepare('SELECT * FROM attention_items WHERE id = ?').get(id);
    if (!row) return null;
    const item = { id: row.id };
    for (const column of ITEM_COLUMNS) item[column] = row[column] === undefined ? null : row[column];
    const context = parse(item.context);
    if (context && context.tagent && typeof context.tagent === 'object' && !context.tagent.instance && !context.tagent.moved_to) {
      context.tagent = { ...context.tagent, instance: origin };
      item.context = JSON.stringify(context);
    }
    const action = parse(item.then_action);
    if (action && (action.kind === 'prompt' || action.kind === 'script') && !action.instance) item.then_action = JSON.stringify({ ...action, instance: origin });
    item.events = db.prepare('SELECT * FROM attention_events WHERE item_id = ? ORDER BY id').all(id).map(event => Object.fromEntries(EVENT_COLUMNS.map(column => [column, event[column] === undefined ? null : event[column]])));
    item.run_records = db.prepare('SELECT * FROM attention_runs WHERE item_id = ? ORDER BY id').all(id).map(run => Object.fromEntries(RUN_COLUMNS.map(column => [column, run[column] === undefined ? null : run[column]])));
    return item;
  }
  // The batches of a plan: [{ items }] each at most BATCH_ITEMS tasks and about BATCH_BYTES of text.
  function batches(ids, origin) {
    const out = [];
    let items = [];
    let bytes = 0;
    for (const id of ids) {
      const item = packItem(id, origin);
      if (!item) continue;
      const size = Buffer.byteLength(JSON.stringify(item));
      if (items.length && (items.length >= BATCH_ITEMS || bytes + size > BATCH_BYTES)) { out.push({ items }); items = []; bytes = 0; }
      items.push(item);
      bytes += size;
    }
    if (items.length) out.push({ items });
    return out;
  }

  // ---- The receiving side (the main engine) ----
  // { origin, keep, items, aliases } -> { map: { <old id>: <new id> }, merged }. `keep`: the sender was the main engine, its ids stay when free here.
  // `aliases`: [{ origin, old_id, item_id }] of the sender's own alias table (item_id: the sender's id), moved on to the new ids.
  function importBatch({ origin, keep = false, items, aliases = [] }) {
    if (typeof origin !== 'string' || !INSTANCE.test(origin) || !Array.isArray(items) || items.length > 200) throw fault('VALIDATION_FAILED', 400);
    const at = now().toISOString();
    const map = {};
    let merged = 0;
    const insertEvent = db.prepare('INSERT INTO attention_events (item_id, at, actor, type, from_status, to_status, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insertRun = db.prepare(`INSERT INTO attention_runs (item_id, ${RUN_COLUMNS.join(', ')}) VALUES (?, ${RUN_COLUMNS.map(() => '?').join(', ')})`);
    db.transaction(() => {
      for (const given of items) {
        if (!given || !Number.isSafeInteger(given.id) || given.id < 1 || typeof given.title !== 'string') throw fault('VALIDATION_FAILED', 400);
        const known = selectAlias.get(origin, given.id);
        if (known) { map[given.id] = known.item_id; continue; }
        const same = given.external_ref ? db.prepare('SELECT id FROM attention_items WHERE external_ref = ?').get(given.external_ref) : null;
        if (same) { map[given.id] = same.id; insertAlias.run(origin, given.id, same.id, at); merged += 1; continue; }
        const parent = given.parent_id ? (map[given.parent_id] || (selectAlias.get(origin, given.parent_id) || {}).item_id || null) : null;
        const row = {};
        for (const column of ITEM_COLUMNS) row[column] = given[column] === undefined ? null : given[column];
        row.parent_id = parent;
        if (row.runs === null) row.runs = 0;
        if (row.sort_order === null) row.sort_order = 0;
        const free = keep && !db.prepare('SELECT 1 FROM attention_items WHERE id = ?').get(given.id);
        const columns = [...(free ? ['id'] : []), ...ITEM_COLUMNS];
        const values = [...(free ? [given.id] : []), ...ITEM_COLUMNS.map(column => row[column])];
        const id = db.prepare(`INSERT INTO attention_items (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...values).lastInsertRowid;
        for (const event of Array.isArray(given.events) ? given.events : []) insertEvent.run(id, event.at, event.actor || 'user', event.type, event.from_status, event.to_status, event.data);
        for (const run of Array.isArray(given.run_records) ? given.run_records : []) insertRun.run(id, ...RUN_COLUMNS.map(column => (run[column] === undefined ? null : run[column])));
        map[given.id] = Number(id);
        insertAlias.run(origin, given.id, id, at);
      }
      for (const alias of Array.isArray(aliases) ? aliases : []) {
        const target = map[alias.item_id] || (selectAlias.get(origin, alias.item_id) || {}).item_id;
        if (target && typeof alias.origin === 'string' && INSTANCE.test(alias.origin) && Number.isSafeInteger(alias.old_id)) insertAlias.run(alias.origin, alias.old_id, target, at);
      }
    })();
    return { map, merged };
  }
  // Whether the main engine has every task of `ids` (the sender's ids) from `origin`: -> the ids it lacks.
  const missing = (origin, ids) => (Array.isArray(ids) ? ids : []).filter(id => !selectAlias.get(origin, id));

  // ---- The sender, after the main engine confirmed ----
  // A file with every task and its history (the tasks stay readable there; nothing reads it any more), then the tasks leave the tables. Written
  // before anything is deleted; a failure to write it keeps the tasks.
  function retire({ ids, main }) {
    const folder = dataDir();
    if (!folder) throw fault('ATTENTION_BACKUP_UNAVAILABLE', 500);
    const target = path.join(folder, 'backups');
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    const origin = instance();
    const items = ids.map(id => packItem(id, origin)).filter(Boolean);
    const file = path.join(target, `attention-before-main-${now().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify({ kind: 'attention-before-main', instance: origin, main, at: now().toISOString(), aliases: aliasRows(), items }), { mode: 0o600 });
    const check = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(check.items) || check.items.length !== items.length) throw fault('ATTENTION_BACKUP_FAILED', 500);
    db.transaction(() => {
      for (const item of [...items].reverse()) { db.prepare('DELETE FROM attention_items WHERE id = ?').run(item.id); } // children first (the plan has parents first)
    })();
    return { file, count: items.length };
  }

  // Every prompt or script action without `instance` gets one: the engine a task was handed over from (its newest alias), else `self`. A script of a
  // task handed over by an older version named that engine's task but ran on this one ("A script on another engine" in docs/design/attention-schedule-runs.md).
  // -> the number of actions changed.
  function tagActions(self) {
    if (!self) return 0;
    const rows = db.prepare("SELECT id, then_action FROM attention_items WHERE then_action IS NOT NULL AND then_action NOT LIKE '%\"instance\"%'").all();
    const originOf = db.prepare('SELECT origin FROM attention_aliases WHERE item_id = ? ORDER BY at DESC LIMIT 1');
    const write = db.prepare('UPDATE attention_items SET then_action = ? WHERE id = ? AND then_action = ?');
    let count = 0;
    db.transaction(() => {
      for (const row of rows) {
        const action = parse(row.then_action);
        if (!action || (action.kind !== 'prompt' && action.kind !== 'script') || action.instance) continue;
        const alias = originOf.get(row.id);
        const origin = alias && alias.origin ? alias.origin : self;
        count += write.run(JSON.stringify({ ...action, instance: origin }), row.id, row.then_action).changes;
      }
    })();
    return count;
  }
  return { resolve, parseAlias, aliasRows, count, plan, batches, importBatch, missing, retire, tagActions, ID };
}

module.exports = { createTransfer, ALIAS, BATCH_ITEMS };
