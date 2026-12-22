'use strict';
// The browsing history of T-Agent Browser (item 1.5): a SQLite file `history.sqlite` in the app's userData folder.
// SQLite comes from `node:sqlite`, the module built into Node 22.5+ and into Electron 45's Node 24: nothing to install and no native add-on to
// rebuild against Electron's ABI (better-sqlite3, which the T-Agent server uses, would need an electron-rebuild step per Electron version).
// The tests open it in a plain Node 24 with ':memory:' or a temporary file. No Electron import here.
// "History" in docs/design/browser-app-data.md.
//
// Two tables, the shape Chrome and `min` use: `urls` (one row per address: title, number of visits, last visit) and `visits` (one row per
// visit, with its time). The history page lists visits, newest first; the address suggestions rank `urls`.
const path = require('node:path');

const FILE_NAME = 'history.sqlite';
const MAX_URL = 2048; // a longer address (a data blob in the query) is not worth keeping
const MAX_TITLE = 512;
const PAGE_SIZE = 100;
const MAX_PAGE = 500;

const RANGES = Object.freeze({
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 28 * 24 * 60 * 60 * 1000,
});

// Which addresses are kept: web pages only (the browser's own pages, blank pages and everything else are not history).
function recordable(value) {
  const text = String(value ?? '');
  if (!text || text.length > MAX_URL) return false;
  try { const url = new URL(text); return url.protocol === 'http:' || url.protocol === 'https:'; } catch { return false; }
}

// LIKE patterns: % and _ in the person's text are literal.
const like = text => `%${String(text).replace(/[\\%_]/g, char => `\\${char}`)}%`;

function openDatabase(file) {
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(file);
}

// createHistory({ file, now, open, onChange })
//   file      the database file, or ':memory:'
//   now       () => milliseconds
//   open      (file) => a DatabaseSync (injected by tests that want to break it)
// Returns null-safe methods: when the file cannot be opened (damaged, no disk space) the history is simply off and every method does nothing.
function createHistory({ file, now = Date.now, open = openDatabase, onChange = () => {} }) {
  let db = null;
  try {
    db = open(file);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS urls (
        id INTEGER PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        visit_count INTEGER NOT NULL DEFAULT 0,
        last_visit INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS visits (
        id INTEGER PRIMARY KEY,
        url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
        visit_time INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS visits_time ON visits(visit_time);
      CREATE INDEX IF NOT EXISTS visits_url ON visits(url_id);
      CREATE INDEX IF NOT EXISTS urls_last ON urls(last_visit);
      PRAGMA foreign_keys = ON;
    `);
  } catch (error) {
    try { if (db) db.close(); } catch { /* already closed */ }
    db = null;
    console.error('History is off:', error && error.message);
  }
  const ready = () => db !== null;
  const stmt = {};
  const prepare = (name, sql) => (stmt[name] ||= db.prepare(sql));

  // A visit of an address. `title` may be empty (the title arrives later: setTitle). Returns the visit id, or 0 when nothing was kept.
  function addVisit(url, title = '', time = now()) {
    if (!ready() || !recordable(url)) return 0;
    const cleanTitle = String(title ?? '').slice(0, MAX_TITLE);
    try {
      prepare('upsert', `INSERT INTO urls (url, title, visit_count, last_visit) VALUES (?, ?, 1, ?)
        ON CONFLICT(url) DO UPDATE SET visit_count = visit_count + 1, last_visit = MAX(last_visit, excluded.last_visit),
        title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END`).run(url, cleanTitle, time);
      const row = prepare('urlId', 'SELECT id FROM urls WHERE url = ?').get(url);
      const info = prepare('insertVisit', 'INSERT INTO visits (url_id, visit_time) VALUES (?, ?)').run(row.id, time);
      onChange();
      return Number(info.lastInsertRowid);
    } catch { return 0; }
  }

  // Many visits at once (the Chrome import): `list` is [{ url, title, time }]. A visit that is there already (same address and time) is skipped.
  function importVisits(list) {
    const summary = { added: 0, duplicates: 0, unsupported: 0 };
    if (!ready() || !Array.isArray(list)) return summary;
    try {
      const upsert = db.prepare(`INSERT INTO urls (url, title, visit_count, last_visit) VALUES (?, ?, 0, ?)
        ON CONFLICT(url) DO UPDATE SET title = CASE WHEN title = '' THEN excluded.title ELSE title END`);
      const idOf = db.prepare('SELECT id FROM urls WHERE url = ?');
      const has = db.prepare('SELECT 1 AS x FROM visits WHERE url_id = ? AND visit_time = ?');
      const insert = db.prepare('INSERT INTO visits (url_id, visit_time) VALUES (?, ?)');
      const count = db.prepare('UPDATE urls SET visit_count = (SELECT COUNT(*) FROM visits WHERE url_id = urls.id), last_visit = (SELECT COALESCE(MAX(visit_time), 0) FROM visits WHERE url_id = urls.id) WHERE id = ?');
      const touched = new Set();
      db.exec('BEGIN');
      try {
        for (const item of list) {
          const url = String((item && item.url) ?? '');
          if (!recordable(url) || !Number.isFinite(item.time) || item.time <= 0) { summary.unsupported++; continue; }
          const time = Math.round(item.time);
          upsert.run(url, String(item.title ?? '').slice(0, MAX_TITLE), time);
          const { id } = idOf.get(url);
          if (has.get(id, time)) { summary.duplicates++; continue; }
          insert.run(id, time);
          touched.add(id);
          summary.added++;
        }
        for (const id of touched) count.run(id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    } catch { return { added: 0, duplicates: 0, unsupported: 0, failed: true }; }
    if (summary.added) onChange();
    return summary;
  }

  // The title of a page that has been loaded: stored on the address.
  function setTitle(url, title) {
    if (!ready() || !recordable(url)) return false;
    const text = String(title ?? '').slice(0, MAX_TITLE);
    try {
      const info = prepare('setTitle', 'UPDATE urls SET title = ? WHERE url = ? AND title <> ?').run(text, url, text);
      if (info.changes) onChange();
      return info.changes > 0;
    } catch { return false; }
  }

  // The addresses with the most visits, for the tiles of the New Tab page (most-visited.js groups them by site).
  function topPages(limit = 500) {
    if (!ready()) return [];
    try {
      return db.prepare('SELECT url, title, visit_count AS visits FROM urls WHERE visit_count > 0 ORDER BY visit_count DESC, last_visit DESC LIMIT ?').all(limit)
        .map(row => ({ url: row.url, title: row.title, visits: Number(row.visits) }));
    } catch { return []; }
  }

  // The visits for the history page, newest first. `text` filters on address and title (every word must appear); `before` is the visit id
  // after which the next page starts (the id of the last visit of the previous page).
  function query({ text = '', limit = PAGE_SIZE, before = null } = {}) {
    if (!ready()) return { entries: [], more: false };
    const size = Math.max(1, Math.min(MAX_PAGE, Number.isInteger(limit) ? limit : PAGE_SIZE));
    const words = String(text ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
    const where = [];
    const args = [];
    if (Number.isInteger(before)) { where.push('(v.visit_time < (SELECT visit_time FROM visits WHERE id = ?) OR (v.visit_time = (SELECT visit_time FROM visits WHERE id = ?) AND v.id < ?))'); args.push(before, before, before); }
    for (const word of words) { where.push("(u.url LIKE ? ESCAPE '\\' OR u.title LIKE ? ESCAPE '\\')"); args.push(like(word), like(word)); }
    try {
      const rows = db.prepare(`SELECT v.id AS id, v.visit_time AS time, u.url AS url, u.title AS title FROM visits v JOIN urls u ON u.id = v.url_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY v.visit_time DESC, v.id DESC LIMIT ?`).all(...args, size + 1);
      return { entries: rows.slice(0, size).map(row => ({ id: Number(row.id), time: Number(row.time), url: row.url, title: row.title })), more: rows.length > size };
    } catch { return { entries: [], more: false }; }
  }

  // Addresses for the address suggestions: matching addresses, the most visited and most recent first.
  function suggest(text, limit = 8) {
    if (!ready()) return [];
    const words = String(text ?? '').split(/\s+/).filter(Boolean).slice(0, 6);
    if (!words.length) return [];
    const where = words.map(() => "(url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')").join(' AND ');
    const args = words.flatMap(word => [like(word), like(word)]);
    try {
      return db.prepare(`SELECT url, title, visit_count AS visits, last_visit AS last FROM urls WHERE ${where}
        ORDER BY visit_count DESC, last_visit DESC LIMIT ?`).all(...args, Math.max(1, Math.min(50, limit))).map(row => ({ url: row.url, title: row.title, visits: Number(row.visits), last: Number(row.last) }));
    } catch { return []; }
  }

  // Housekeeping after visits left: a URL row with no visits goes, and the counters follow the visits that remain.
  function tidy() {
    db.exec(`
      DELETE FROM urls WHERE id NOT IN (SELECT DISTINCT url_id FROM visits);
      UPDATE urls SET visit_count = (SELECT COUNT(*) FROM visits WHERE url_id = urls.id), last_visit = (SELECT MAX(visit_time) FROM visits WHERE url_id = urls.id);
    `);
  }

  // Removes one visit (a row of the history page). Returns whether it existed.
  function removeVisit(id) {
    if (!ready() || !Number.isInteger(id)) return false;
    try {
      const info = db.prepare('DELETE FROM visits WHERE id = ?').run(id);
      if (info.changes) { tidy(); onChange(); }
      return info.changes > 0;
    } catch { return false; }
  }

  // Removes every visit of an address ("Remove all from this site" is not offered; this is for one page).
  function removeUrl(url) {
    if (!ready()) return 0;
    try {
      const info = db.prepare('DELETE FROM visits WHERE url_id IN (SELECT id FROM urls WHERE url = ?)').run(String(url ?? ''));
      if (info.changes) { tidy(); onChange(); }
      return Number(info.changes);
    } catch { return 0; }
  }

  // Clears by range: 'hour' | 'day' | 'week' | 'month' (the last hour, 24 hours, 7 days, 4 weeks) or 'all'; or { from, to } in milliseconds.
  // Returns the number of visits removed.
  function clear(range = 'all') {
    if (!ready()) return 0;
    let from = 0;
    let to = Number.MAX_SAFE_INTEGER;
    if (range && typeof range === 'object') {
      if (Number.isFinite(range.from)) from = range.from;
      if (Number.isFinite(range.to)) to = range.to;
    } else if (range !== 'all') {
      if (!Object.prototype.hasOwnProperty.call(RANGES, range)) return 0;
      from = now() - RANGES[range];
    }
    try {
      const info = db.prepare('DELETE FROM visits WHERE visit_time >= ? AND visit_time <= ?').run(from, to);
      if (info.changes) { tidy(); onChange(); }
      return Number(info.changes);
    } catch { return 0; }
  }

  const count = () => { try { return ready() ? Number(db.prepare('SELECT COUNT(*) AS n FROM visits').get().n) : 0; } catch { return 0; } };
  const close = () => { try { if (db) db.close(); } catch { /* already closed */ } db = null; };

  return { topPages, addVisit, importVisits, setTitle, query, suggest, removeVisit, removeUrl, clear, count, close, isOn: ready, RANGES };
}

const historyFile = dir => path.join(dir, FILE_NAME);

module.exports = { FILE_NAME, RANGES, recordable, createHistory, historyFile };
