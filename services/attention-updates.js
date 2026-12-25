'use strict';
// The updates of agent sessions: what `tcli notify` says, kept in a list instead of only shown for a moment ("The store" in
// docs/design/attention-updates.md). One table, attention_updates; rows older than 7 days and all but the newest 500 are removed.
//
// The list is the person's own data ("The home of personal data" in docs/design/settings-sync.md): with a main engine marked it lives only there.
//   'none'     no main is marked (or it is an older engine without `attention:updates`): this engine keeps its own list;
//   'main'     this engine is the main one: its list is the person's, and it serves the others (routes/attention-updates.js, the home router);
//   'through'  another engine is: a new message goes to it (through the outbox of services/personal-home.js while it cannot be reached), reads and
//              read marks are asked of it (503 ATTENTION_MAIN_OFFLINE while it cannot be reached). Rows kept here from before are handed over.
// onChange(listener) is told { kind: 'updates', unread } after the list of this engine changed; a list on another engine tells through that
// engine's T-Attention change feed (services/attention-main.js).
const crypto = require('crypto');

const FEATURE = 'attention-updates';
const CAPABILITY = 'attention:updates';
const PREFIX = '/attention-updates';
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_MAX = 500;
const DEDUPE_MS = 60 * 1000;
const LIMIT_DEFAULT = 100;
const LIMIT_MAX = 200;
const IDS_MAX = 500;
const LEVELS = ['update', 'urgent'];
const SENDER_LIMITS = { instance_id: 64, engine_name: 80, task_id: 64, terminal_id: 64, name: 200 };
const LIMITS = { uid: 100, title: 200, text: 3000, link: 1000 };

const fault = (code, statusCode, message = code) => Object.assign(new Error(message), { code, statusCode });
const invalid = message => fault('VALIDATION_FAILED', 400, message);

function ensureUpdatesTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS attention_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, at TEXT NOT NULL, title TEXT, text TEXT NOT NULL, sender TEXT, link TEXT,
    level TEXT NOT NULL DEFAULT 'update', read_at TEXT)`);
}

const cut = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null);
function senderOf(value) {
  const given = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(Object.entries(SENDER_LIMITS).map(([key, max]) => [key, cut(given[key] === undefined || given[key] === null ? '' : String(given[key]), max)]));
}
// One update as it is stored: { uid, at, title, text, sender, link, level, read_at }.
function updateOf(input, { now }) {
  const given = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const text = cut(given.text, LIMITS.text);
  if (!text) throw invalid('The message text is required');
  const time = value => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
  return {
    uid: cut(given.uid, LIMITS.uid) || crypto.randomUUID(), at: time(given.at) || new Date(now()).toISOString(), title: cut(given.title, LIMITS.title), text,
    sender: senderOf(given.sender), link: /^https?:\/\//i.test(String(given.link || '')) ? cut(given.link, LIMITS.link) : null,
    level: LEVELS.includes(given.level) ? given.level : 'update', read_at: time(given.read_at),
  };
}
function rowOut(row) {
  let sender = {};
  try { sender = JSON.parse(row.sender) || {}; } catch { sender = {}; }
  const from = senderOf(sender);
  return {
    id: row.id, at: row.at, title: row.title || null, text: row.text,
    from: { name: from.name, instance_id: from.instance_id, engine_name: from.engine_name, task_id: from.task_id, terminal_id: from.terminal_id },
    link: row.link || null, level: row.level, read: Boolean(row.read_at),
  };
}

// The query of GET .../updates: limit 1..200 (default 100), before an id.
function listOptions(query = {}) {
  const whole = (value, name) => {
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string' && typeof value !== 'number') throw invalid(`${name} must be a whole number`);
    if (!/^\d{1,15}$/.test(String(value))) throw invalid(`${name} must be a whole number`);
    return Number(value);
  };
  const limit = whole(query.limit, 'limit');
  if (limit !== null && (limit < 1 || limit > LIMIT_MAX)) throw invalid(`limit must be from 1 to ${LIMIT_MAX}`);
  return { limit: limit === null ? LIMIT_DEFAULT : limit, before: whole(query.before, 'before') };
}
// The body of POST .../updates/read: { ids: [...] } or { all: true }.
function readOptions(body) {
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (given.all === true) return { all: true };
  if (!Array.isArray(given.ids) || given.ids.length > IDS_MAX || given.ids.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw invalid(`Give { "all": true } or { "ids": [...] } with at most ${IDS_MAX} ids`);
  }
  return { ids: given.ids };
}

function createStore({ db, now = () => Date.now() }) {
  ensureUpdatesTable(db);
  const prune = () => {
    db.prepare('DELETE FROM attention_updates WHERE at < ?').run(new Date(now() - KEEP_MS).toISOString());
    db.prepare('DELETE FROM attention_updates WHERE id NOT IN (SELECT id FROM attention_updates ORDER BY id DESC LIMIT ?)').run(KEEP_MAX);
  };
  prune();
  const unread = () => db.prepare('SELECT COUNT(*) AS n FROM attention_updates WHERE read_at IS NULL').get().n;
  return {
    prune, unread,
    // -> true when it was stored, false when the uid is known (the same write delivered twice).
    add(update) {
      const done = db.prepare(`INSERT OR IGNORE INTO attention_updates (uid, at, title, text, sender, link, level, read_at)
        VALUES (@uid, @at, @title, @text, @sender, @link, @level, @read_at)`).run({ ...update, sender: JSON.stringify(update.sender) });
      prune();
      return done.changes > 0;
    },
    list({ limit, before } = listOptions()) {
      const rows = db.prepare(`SELECT * FROM attention_updates ${before === null || before === undefined ? '' : 'WHERE id < @before'} ORDER BY id DESC LIMIT @limit`).all({ before, limit });
      return { updates: rows.map(rowOut), unread: unread(), total: db.prepare('SELECT COUNT(*) AS n FROM attention_updates').get().n };
    },
    // Unknown ids are ignored. -> the number of rows marked.
    markRead({ ids, all }) {
      const at = new Date(now()).toISOString();
      if (all) return db.prepare('UPDATE attention_updates SET read_at = ? WHERE read_at IS NULL').run(at).changes;
      const mark = db.prepare('UPDATE attention_updates SET read_at = ? WHERE id = ? AND read_at IS NULL');
      return db.transaction(() => ids.reduce((sum, id) => sum + mark.run(at, id).changes, 0))();
    },
    rows: () => db.prepare('SELECT * FROM attention_updates ORDER BY id').all(),
    remove: uid => db.prepare('DELETE FROM attention_updates WHERE uid = ?').run(uid),
  };
}

// The requests another engine may run here (services/personal-home.js feature `attention-updates`).
function allowsHomeRequest(method, path) {
  if (typeof path !== 'string' || !path.startsWith(PREFIX)) return false;
  const rest = path.slice(PREFIX.length);
  if (method === 'GET') return rest === '' || /^\?[^#]*$/.test(rest);
  return method === 'POST' && (rest === '/read' || rest === '/add');
}

function createAttentionUpdates({ db, home = null, now = () => Date.now(), log = console, enabled = () => true }) {
  const store = createStore({ db, now });
  const listeners = new Set();
  const changed = () => {
    if (!listeners.size) return;
    const change = { kind: 'updates', unread: store.unread() };
    for (const listener of [...listeners]) { try { listener(change); } catch { /* the listener's own failure */ } }
  };
  const where = () => (home && enabled() ? home.home({ needs: [CAPABILITY] }) : { mode: 'none' });
  function mode() {
    const at = where();
    if (at.mode === 'self') return 'main';
    if (at.mode === 'other') return at.reason === 'UNSUPPORTED' ? 'none' : 'through';
    return 'none';
  }
  // Reads the main engine's /v1/info first when it is online, so an older main is told from a newer one.
  async function ready() {
    if (home && enabled()) { try { await home.reach({ needs: [CAPABILITY] }); } catch { /* mode() says what is known */ } }
    return mode();
  }
  const outbox = () => home.outbox(FEATURE);
  const send = update => outbox().add({ method: 'POST', path: `${PREFIX}/add`, body: { update } });

  // Rows kept here from before another engine became the main one go to it.
  function handover() {
    for (const row of store.rows()) {
      let sender = {};
      try { sender = JSON.parse(row.sender) || {}; } catch { sender = {}; }
      try { send({ uid: row.uid, at: row.at, title: row.title, text: row.text, sender, link: row.link, level: row.level, read_at: row.read_at }); } catch { return; }
      store.remove(row.uid);
    }
  }

  async function forward(method, path, body) {
    const at = where();
    const offline = cause => {
      if (cause) log.warn(`[attention-updates] the main engine could not be reached (${/^[A-Z0-9_]{1,64}$/.test(cause.message || '') ? cause.message : 'FAILED'})`);
      return fault('ATTENTION_MAIN_OFFLINE', 503, `${at.name || 'The main engine'}, the main engine, is offline. Tasks show again when it is back.`);
    };
    let answer;
    try { answer = await home.call(FEATURE, { method, path, body }); } catch (error) { throw offline(error); }
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    const given = answer.body || {};
    throw fault(typeof given.error === 'string' ? given.error : 'ATTENTION_MAIN_OFFLINE', answer.status, typeof given.message === 'string' ? given.message : undefined);
  }

  // Stores one update here, whatever the mode (this engine is the main one, or keeps its own list). -> 'kept' | 'duplicate'
  function keep(update) {
    if (!store.add(update)) return 'duplicate';
    changed();
    return 'kept';
  }

  // The same sender, title and text within a minute are stored once.
  const recent = new Map();
  const keyOf = ({ sender, title, text }) => crypto.createHash('sha256').update(JSON.stringify([sender.instance_id, sender.task_id, sender.terminal_id, sender.name, title, text])).digest('hex');
  async function add(input) {
    const update = updateOf(input, { now });
    for (const [key, at] of recent) if (now() - at >= DEDUPE_MS) recent.delete(key);
    const key = keyOf(update);
    if (recent.has(key)) return { outcome: 'duplicate' };
    recent.set(key, now());
    try {
      if ((await ready()) !== 'through') return { outcome: keep(update) };
      handover();
      send(update);
      return { outcome: 'kept' };
    } catch (error) { recent.delete(key); throw error; }
  }

  async function list(query) {
    const options = listOptions(query);
    if ((await ready()) !== 'through') return store.list(options);
    handover();
    return forward('GET', `${PREFIX}?limit=${options.limit}${options.before === null ? '' : `&before=${options.before}`}`);
  }
  async function markRead(body) {
    const options = readOptions(body);
    if ((await ready()) === 'through') return forward('POST', `${PREFIX}/read`, options);
    return markLocal(options);
  }
  function markLocal(options) {
    if (store.markRead(options)) changed();
    return { unread: store.unread() };
  }

  return {
    mode, add, list, markRead,
    // The main engine's side (the home router): this engine's own list.
    homeList: query => store.list(listOptions(query)),
    homeRead: body => markLocal(readOptions(body)),
    homeAdd: body => ({ outcome: keep(updateOf(body && body.update, { now })) }),
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    store,
  };
}

let singleton = null;
function getAttentionUpdates() {
  if (singleton) return singleton;
  const settingsSync = require('./settings-sync');
  singleton = createAttentionUpdates({ db: require('../db'), home: require('./personal-home').getPersonalHome(), enabled: () => settingsSync.syncEnabled() });
  return singleton;
}

module.exports = { createAttentionUpdates, getAttentionUpdates, createStore, ensureUpdatesTable, listOptions, readOptions, allowsHomeRequest, FEATURE, CAPABILITY, PREFIX, KEEP_MAX, KEEP_MS };
