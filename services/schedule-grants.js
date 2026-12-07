// Schedule grants ("Schedule grants" in docs/design/attention-schedule-runs.md): the own authorization of a scheduled script for `tcli`, on the engine that
// runs the script (`then_action.instance`).
//
// A script run used to carry the hook token of its terminal, which ends with the terminal and changes with the hook secret. A grant is made when the
// script action is saved and lives as long as the schedule: it is not affected by sessions that close or are deleted or by a restart. It is revoked when the
// schedule is deleted, its action goes or changes kind, its script text changes (a new grant is made) or the person revokes it on the page.
//
// Storage: the table `schedule_grants` (db/schema.sql; ensureGrantsTable here for a database made from an older copy of that file). The token is derived,
// never stored: `tsg_<grant id>_<hex hmac-sha256(secret, grant id)>`, with a random secret of this engine in engine_identity (`schedule_grant_secret_v1`,
// this machine only, made once), so a grant works again after a restart and never on another engine. A token is valid while its row exists and is not
// revoked. The token appears only in the environment of the run (TA_SCHEDULE_TOKEN), never in a log, a run record, an event or an item.
//
// Scopes limit what a grant may use: browser (`tcli browser` and `tcli site`), oss, notify, mindmap. Everything else (the peer file relay, the link
// relay, T-Attention, the agent compatibility relay) refuses a grant.
//
// createScheduleGrants({ db, now, secret }) -> the service; getScheduleGrants() is the shared one of this server.
const crypto = require('node:crypto');

const SCOPES = Object.freeze(['browser', 'oss', 'notify', 'mindmap']);
const CAPABILITY = 'attention:schedule-grants';
const SECRET_KEY = 'schedule_grant_secret_v1';
const TOKEN = /^tsg_(g_[0-9a-f]{16})_([0-9a-f]{64})$/;
const TOKEN_LIKE = /\btsg_g_[0-9a-f]{16}_[0-9a-f]{64}\b/g;
const USE_WRITE_MS = 60 * 1000; // last_used_at is written at most this often per grant
const TITLE_MAX = 200;
const REASON_MAX = 200;
const MESSAGE_MAX = 300;
const REFUSALS_PER_RUN = 20;
const REVOKED_BY_PERSON = 'Revoked by you';
const KEEP_REVOKED = 3; // revoked grants kept per item (the last states the page shows)
const REVOKED_DAYS = 30; // and none revoked longer ago than this

class GrantError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.code = code; this.statusCode = statusCode; }
}

// The table of schema.sql, for a database made from an older copy of it.
function ensureGrantsTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schedule_grants (
    id              TEXT PRIMARY KEY,
    owner_instance  TEXT NOT NULL,
    item_id         INTEGER NOT NULL,
    item_title      TEXT NOT NULL DEFAULT '',
    task_id         INTEGER NOT NULL,
    scopes          TEXT NOT NULL,
    script_hash     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    last_used_at    TEXT,
    last_used_scope TEXT,
    last_refusal    TEXT,
    revoked_at      TEXT,
    revoked_reason  TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_schedule_grants_item ON schedule_grants (owner_instance, item_id)');
}

const hashScript = text => crypto.createHash('sha256').update(String(text == null ? '' : text).replace(/\r\n?/g, '\n')).digest('hex');
const oneLine = (value, max) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// The scopes of a body or an action: an array of known names (each once, in the order of SCOPES). null: not given. Anything else is a 400.
function cleanScopes(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some(name => typeof name !== 'string' || !SCOPES.includes(name))) {
    throw new GrantError('VALIDATION_FAILED', `The scopes of a script are some of ${SCOPES.join(', ')}`);
  }
  return SCOPES.filter(name => value.includes(name));
}

// The body of a request to make or bring up to date a grant (PUT /v1/attention/schedule-grants, and `grant` of POST /v1/attention/script-runs), checked ->
// { ownerInstance, itemId, itemTitle, taskId, scriptHash, scopes, force }.
const INSTANCE = /^[A-Za-z0-9._:-]{1,100}$/;
function cleanRequest(body) {
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const wrong = message => new GrantError('VALIDATION_FAILED', message);
  if (typeof given.owner_instance !== 'string' || !INSTANCE.test(given.owner_instance)) throw wrong('A grant needs the engine of the scheduled task (owner_instance)');
  if (!Number.isSafeInteger(Number(given.item_id)) || Number(given.item_id) < 1) throw wrong('A grant needs the scheduled task (item_id)');
  if (!Number.isSafeInteger(Number(given.task_id)) || Number(given.task_id) < 1) throw wrong('A grant needs the task of the script (task_id)');
  if (typeof given.script_hash !== 'string' || !/^[0-9a-f]{64}$/.test(given.script_hash)) throw wrong('A grant needs the hash of the script (script_hash)');
  return {
    ownerInstance: given.owner_instance, itemId: Number(given.item_id), itemTitle: oneLine(given.item_title, TITLE_MAX), taskId: Number(given.task_id),
    scriptHash: given.script_hash, scopes: cleanScopes(given.scopes), force: given.force === true,
  };
}

function loadSecret(db) {
  try {
    const row = db.prepare('SELECT value FROM engine_identity WHERE key = ?').get(SECRET_KEY);
    if (row && /^[0-9a-f]{64}$/.test(row.value)) return Buffer.from(row.value, 'hex');
    const made = crypto.randomBytes(32);
    db.prepare('INSERT OR REPLACE INTO engine_identity (key, value) VALUES (?, ?)').run(SECRET_KEY, made.toString('hex'));
    return made;
  } catch {
    return crypto.randomBytes(32); // no database: a secret for this process only
  }
}

function createScheduleGrants({ db, now = () => new Date() } = {}) {
  if (!db) throw new Error('createScheduleGrants needs a database');
  ensureGrantsTable(db);
  const secret = loadSecret(db);
  const stamp = () => now().toISOString();
  const lastWrite = new Map(); // grant id -> time of the last last_used_at write (ms)
  const open = new Map(); // grant id -> { refusals: [] }: the run that is open now (beginRun / endRun)

  const tokenOf = id => `tsg_${id}_${crypto.createHmac('sha256', secret).update(id).digest('hex')}`;
  const idOf = token => { const match = typeof token === 'string' ? TOKEN.exec(token) : null; return match ? match[1] : null; };
  const select = db.prepare('SELECT * FROM schedule_grants WHERE id = ?');

  function parseJson(text) { try { return text ? JSON.parse(text) : null; } catch { return null; } }
  // The public shape of a row: no token.
  function view(row) {
    if (!row) return null;
    return {
      id: row.id, owner_instance: row.owner_instance, item_id: row.item_id, item_title: row.item_title, task_id: row.task_id,
      scopes: SCOPES.filter(name => (parseJson(row.scopes) || []).includes(name)),
      created_at: row.created_at, last_used_at: row.last_used_at || null, last_used_scope: row.last_used_scope || null,
      last_refusal: parseJson(row.last_refusal), revoked_at: row.revoked_at || null, revoked_reason: row.revoked_reason || null,
    };
  }
  const get = id => view(select.get(String(id)));
  // The newest grant of an item (the active one, else the last revoked one), or null.
  function forItem(ownerInstance, itemId) {
    const rows = db.prepare('SELECT * FROM schedule_grants WHERE owner_instance = ? AND item_id = ? ORDER BY (revoked_at IS NULL) DESC, created_at DESC, rowid DESC LIMIT 1').get(String(ownerInstance), Number(itemId));
    return view(rows);
  }
  const activeRow = (ownerInstance, itemId) => db.prepare('SELECT * FROM schedule_grants WHERE owner_instance = ? AND item_id = ? AND revoked_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1').get(String(ownerInstance), Number(itemId));

  function revokeRow(row, reason) {
    db.prepare('UPDATE schedule_grants SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL').run(stamp(), oneLine(reason, REASON_MAX) || 'Revoked', row.id);
    lastWrite.delete(row.id);
  }

  // Makes the grant of a script action, or brings the existing one up to date: { ownerInstance, itemId, itemTitle, taskId, scriptHash, scopes, force }.
  //   - none yet (or `force`: the person asked for a new one after a revoke): a new grant, 'issued' ('replaced' when it ended an active one);
  //   - the script text changed (another hash) or the task changed: the old grant is revoked ("The script changed") and a new one is made, 'replaced';
  //   - the title or scopes changed: the same grant is updated, 'updated'; nothing changed: 'unchanged'.
  // A revoked grant is not made active again by a plain save: it stays revoked until `force` (the person: "Issue a new one") or the script changes.
  // -> { change, grant }.
  function ensure({ ownerInstance, itemId, itemTitle = '', taskId, scriptHash, scopes = null, force = false, revokeReason = null } = {}) {
    if (!ownerInstance || !Number.isSafeInteger(Number(itemId)) || !Number.isSafeInteger(Number(taskId)) || typeof scriptHash !== 'string' || !/^[0-9a-f]{64}$/.test(scriptHash)) {
      throw new GrantError('VALIDATION_FAILED', 'A grant needs the scheduled task, the script task and the script hash');
    }
    const wanted = cleanScopes(scopes) || SCOPES.slice();
    const title = oneLine(itemTitle, TITLE_MAX);
    return db.transaction(() => {
      const row = activeRow(ownerInstance, itemId);
      if (row && !force && row.script_hash === scriptHash && Number(row.task_id) === Number(taskId)) {
        const same = JSON.stringify(parseJson(row.scopes)) === JSON.stringify(wanted) && row.item_title === title;
        if (same) return { change: 'unchanged', grant: view(row) };
        db.prepare('UPDATE schedule_grants SET scopes = ?, item_title = ? WHERE id = ?').run(JSON.stringify(wanted), title, row.id);
        return { change: 'updated', grant: get(row.id) };
      }
      if (!row && !force) {
        // The newest grant was revoked by the person and the script is the same: the revoke holds (a plain save does not undo it). The title and the
        // scopes follow the form, so "Issue a new one" gives what it says. Any other end (the script was removed and put back) gets a new grant.
        const last = db.prepare('SELECT * FROM schedule_grants WHERE owner_instance = ? AND item_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(String(ownerInstance), Number(itemId));
        if (last && last.script_hash === scriptHash && Number(last.task_id) === Number(taskId) && last.revoked_reason === REVOKED_BY_PERSON) {
          db.prepare('UPDATE schedule_grants SET scopes = ?, item_title = ? WHERE id = ?').run(JSON.stringify(wanted), title, last.id);
          return { change: 'unchanged', grant: get(last.id) };
        }
      }
      if (row) revokeRow(row, revokeReason || (force ? 'Replaced by a new authorization' : row.script_hash !== scriptHash ? 'The script changed' : 'The script moved to another task'));
      const id = `g_${crypto.randomBytes(8).toString('hex')}`;
      db.prepare('INSERT INTO schedule_grants (id, owner_instance, item_id, item_title, task_id, scopes, script_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, String(ownerInstance), Number(itemId), title, Number(taskId), JSON.stringify(wanted), scriptHash, stamp());
      pruneItem(ownerInstance, itemId);
      return { change: row ? 'replaced' : 'issued', grant: get(id) };
    })();
  }

  // Revokes the active grant of an item -> the grant (revoked) or null when it had none.
  function revokeItem(ownerInstance, itemId, reason) {
    return db.transaction(() => {
      const row = activeRow(ownerInstance, itemId);
      if (!row) return null;
      revokeRow(row, reason);
      return get(row.id);
    })();
  }

  // The token of a grant, for the environment of a run only. A revoked grant still has its token: the run then hears TCLI_GRANT_REVOKED from the relays,
  // with the name of the schedule and why. Throws when there is no such grant.
  function tokenFor(id) {
    const row = select.get(String(id));
    if (!row) throw new GrantError('GRANT_INVALID', 'The authorization of the scheduled task does not exist', 404);
    return tokenOf(row.id);
  }

  // Checks a token. -> { grant } (active), { error: 'GRANT_INVALID' } (not a token of this engine, or no such grant) or { error: 'GRANT_REVOKED', grant }.
  function verify(token) {
    const id = idOf(token);
    if (!id) return { error: 'GRANT_INVALID' };
    const given = Buffer.from(String(token));
    const expected = Buffer.from(tokenOf(id));
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { error: 'GRANT_INVALID' };
    const row = select.get(id);
    if (!row) return { error: 'GRANT_INVALID' };
    if (row.revoked_at) return { error: 'GRANT_REVOKED', grant: view(row) };
    return { grant: view(row) };
  }

  // The scope check of a relay: -> null (allowed) or { error: 'GRANT_SCOPE', grant }.
  const allows = (grant, scope) => Boolean(scope) && grant.scopes.includes(scope);

  // last_used_at and last_used_scope, written at most once a minute per grant (the use of a script that calls tcli in a loop costs no write each time).
  function noteUse(id, scope) {
    const at = now().getTime();
    const last = lastWrite.get(id);
    if (last !== undefined && at - last < USE_WRITE_MS) return false;
    lastWrite.set(id, at);
    if (lastWrite.size > 500) lastWrite.delete(lastWrite.keys().next().value);
    db.prepare('UPDATE schedule_grants SET last_used_at = ?, last_used_scope = ? WHERE id = ?').run(stamp(), scope || null, id);
    return true;
  }

  // A refused call with a grant: kept on the grant (the newest one) and in the open run of that grant, so the run ends as failed with the reason.
  // refusal: { code, scope, message }. -> the stored refusal.
  function noteRefusal(id, { code, scope = null, message = '' } = {}) {
    const entry = { at: stamp(), code: String(code || 'TCLI_GRANT_INVALID').slice(0, 40), scope: scope ? String(scope).slice(0, 20) : null, message: oneLine(message, MESSAGE_MAX) };
    try { db.prepare('UPDATE schedule_grants SET last_refusal = ? WHERE id = ?').run(JSON.stringify(entry), id); } catch { /* the grant is gone */ }
    const run = open.get(id);
    if (run && run.refusals.length < REFUSALS_PER_RUN) run.refusals.push(entry);
    return entry;
  }

  // The run of a grant that is open (a script is running with its token): its refusals are collected until endRun.
  function beginRun(id) { open.set(id, { refusals: [], at: stamp() }); }
  function endRun(id) { const run = open.get(id); open.delete(id); return run ? run.refusals : []; }
  const runOpen = id => open.has(id);

  // The ids of the active grants (the browser "Always allow" rules of a schedule are live while it exists).
  const activeIds = () => new Set(db.prepare('SELECT id FROM schedule_grants WHERE revoked_at IS NULL').all().map(row => row.id));
  // Per item the active grant and the newest KEEP_REVOKED revoked ones stay; none revoked more than REVOKED_DAYS ago (a deleted schedule's grant too).
  function pruneItem(ownerInstance, itemId) {
    db.prepare(`DELETE FROM schedule_grants WHERE owner_instance = ? AND item_id = ? AND revoked_at IS NOT NULL AND id NOT IN (
      SELECT id FROM schedule_grants WHERE owner_instance = ? AND item_id = ? AND revoked_at IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT ${KEEP_REVOKED})`)
      .run(String(ownerInstance), Number(itemId), String(ownerInstance), Number(itemId));
  }
  function prune() {
    db.prepare('DELETE FROM schedule_grants WHERE revoked_at IS NOT NULL AND revoked_at < ?').run(new Date(now().getTime() - REVOKED_DAYS * 24 * 60 * 60 * 1000).toISOString());
  }

  return { ensure, revokeItem, REVOKED_BY_PERSON, forItem, get, verify, tokenFor, allows, noteUse, noteRefusal, beginRun, endRun, runOpen, activeIds, prune, hashScript, SCOPES };
}

let shared = null;
function getScheduleGrants() {
  if (!shared) shared = createScheduleGrants({ db: require('../db') });
  return shared;
}

// Masks the tokens in a text (for logs and messages that could ever show one).
const maskTokens = text => String(text).replace(TOKEN_LIKE, 'tsg_[redacted]');

module.exports = { createScheduleGrants, getScheduleGrants, ensureGrantsTable, cleanScopes, cleanRequest, hashScript, maskTokens, GrantError, SCOPES, CAPABILITY, SECRET_KEY, TOKEN_LIKE };
