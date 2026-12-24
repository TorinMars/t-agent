'use strict';
// The history of the shared clipboard: the table clipboard_entries and the image files of <data home>/clipboard ("The entry" and "Merge rule" in
// docs/design/shared-clipboard.md). Pure storage with the merge rule; the Mac watcher and the sync are elsewhere.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, isPlainObject } = require('./settings-sync-store');

const SEQ_KEY = 'clipboard_seq_v1';
const CLEAR_KEY = 'clipboard_clear_v1';
const CLEAR_UNPINNED_KEY = 'clipboard_clear_unpinned_v1';
// The letters a pinned entry can have, in the order they are given out ("Pins" in docs/design/shared-clipboard.md): without p and y, which the
// history panel of the Mac uses for its own actions.
const PIN_LETTERS = 'bcdefghijklmnorstux';
const PIN_COLUMNS = [['pin', "TEXT NOT NULL DEFAULT ''"], ['pinned_at', 'INTEGER NOT NULL DEFAULT 0'], ['pin_updated_at', 'INTEGER NOT NULL DEFAULT 0'], ['pin_updated_by', "TEXT NOT NULL DEFAULT ''"]];
const UNDO_KIND = 'clipboard';
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DUPLICATE_MS = 60_000;
const LIST_TEXT_CHARS = 64 * 1024;
const PAGE_BYTES = 3 * 1024 * 1024;
const BLOB_KEEP_MS = 10 * 60 * 1000;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/tiff'];
const SOURCE_KINDS = ['engine', 'phone', 'web'];
const ID = /^[A-Za-z0-9-]{1,64}$/;
const SHA = /^[a-f0-9]{64}$/;

class ClipboardError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.name = 'ClipboardError'; this.code = code; this.statusCode = statusCode; }
}

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const imageType = bytes => {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 4 && (bytes.subarray(0, 4).toString('latin1') === 'II*\u0000' || bytes.subarray(0, 4).toString('latin1') === 'MM\u0000*')) return 'image/tiff';
  return '';
};
// A text without its one trailing newline, as "the same text" is compared for a removal by text.
const withoutEndNewline = text => String(text).replace(/\r?\n$/, '');
const cleanName = value => [...String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, 60).join('');

function ensureTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS clipboard_entries (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', blob TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0, hash TEXT NOT NULL DEFAULT '', source_kind TEXT NOT NULL, source_id TEXT NOT NULL, source_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0, sync_seq INTEGER NOT NULL
  )`);
  // Schema 33: the pins. Added when missing, so a database of any lower schema keeps its rows and gets them.
  const columns = new Set(db.prepare('PRAGMA table_info(clipboard_entries)').all().map(column => column.name));
  for (const [name, type] of PIN_COLUMNS) if (!columns.has(name)) db.exec(`ALTER TABLE clipboard_entries ADD COLUMN ${name} ${type}`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_clipboard_created ON clipboard_entries (created_at DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_clipboard_seq ON clipboard_entries (sync_seq)');
}

// Whether version `a` of an entry beats version `b` (b may be missing).
const wins = (a, b) => !b || a.updated_at > b.updated_at
  || (a.updated_at === b.updated_at && (a.deleted > b.deleted || (a.deleted === b.deleted && String(a.updated_by) > String(b.updated_by))));
const laterMark = (a, b) => !b || a.at > b.at || (a.at === b.at && String(a.by) > String(b.by));

// The pin of a row is its own register, apart from delete and restore: the later change wins (its own time, then the engine, then the letter).
const pinOf = row => ({ pin: row.pin || '', pinned_at: row.pinned_at || 0, pin_updated_at: row.pin_updated_at || 0, pin_updated_by: row.pin_updated_by || '' });
const pinNewer = (a, b) => {
  const x = pinOf(a);
  const y = pinOf(b);
  for (const key of ['pin_updated_at', 'pin_updated_by', 'pin', 'pinned_at']) if (x[key] !== y[key]) return x[key] > y[key];
  return false;
};
// An entry that is deleted is not pinned.
const withoutDeletedPin = row => (row.deleted ? { ...row, pin: '', pinned_at: 0 } : row);
const byPinTime = (a, b) => a.pinned_at - b.pinned_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// A row from a peer, checked like one made here, or null.
function rowFromPeer(raw) {
  if (!isPlainObject(raw)) return null;
  const { id, kind, text, blob, mime, size, hash, source_kind: sourceKind, source_id: sourceId, source_name: sourceName, created_at: createdAt, updated_at: updatedAt, updated_by: updatedBy } = raw;
  const deleted = raw.deleted ? 1 : 0;
  if (typeof id !== 'string' || !ID.test(id) || !['text', 'image'].includes(kind)) return null;
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_TEXT_BYTES || typeof blob !== 'string' || (blob && !SHA.test(blob))) return null;
  if (!SOURCE_KINDS.includes(sourceKind) || typeof sourceId !== 'string' || !ID.test(sourceId) || typeof sourceName !== 'string') return null;
  if (![createdAt, updatedAt, size].every(n => Number.isSafeInteger(n) && n >= 0) || size > MAX_IMAGE_BYTES) return null;
  if (typeof updatedBy !== 'string' || (updatedBy && !ID.test(updatedBy)) || typeof hash !== 'string' || (hash && !SHA.test(hash))) return null;
  if (!deleted && (kind === 'text' ? (!text || blob) : (!blob || !IMAGE_TYPES.includes(mime)))) return null;
  // The pin of a peer that knows pins; a peer that does not sends none. A pin that is not one is left out, the row itself is kept.
  const { pin, pinned_at: pinnedAt, pin_updated_at: pinAt, pin_updated_by: pinBy } = raw;
  const pinned = typeof pin === 'string' && (pin === '' || (pin.length === 1 && PIN_LETTERS.includes(pin)))
    && [pinnedAt, pinAt].every(n => Number.isSafeInteger(n) && n >= 0) && typeof pinBy === 'string' && (!pinBy || ID.test(pinBy));
  return {
    id, kind, text: deleted ? '' : text, blob: deleted ? '' : blob, mime: typeof mime === 'string' && mime.length < 40 ? mime : '', size: deleted ? 0 : size,
    hash: deleted ? '' : hash, source_kind: sourceKind, source_id: sourceId, source_name: cleanName(sourceName), created_at: createdAt, updated_at: updatedAt, updated_by: updatedBy, deleted,
    ...(pinned && !deleted ? { pin, pinned_at: pin ? pinnedAt : 0, pin_updated_at: pinAt, pin_updated_by: pinBy } : pinned ? { pin: '', pinned_at: 0, pin_updated_at: pinAt, pin_updated_by: pinBy } : pinOf({})),
  };
}

function createClipboardStore({ db, dir, now = Date.now, selfId = () => '', undo = null }) {
  ensureTable(db);
  const listeners = new Set();
  const changed = info => { for (const listener of listeners) { try { listener(info); } catch (error) { console.warn(`Clipboard: ${error.message}`); } } };
  const me = () => { try { return selfId() || ''; } catch { return ''; } };
  const blobPath = hash => path.join(dir, hash);
  const hasBlob = hash => SHA.test(hash) && fs.existsSync(blobPath(hash));
  function writeBlob(bytes) {
    const hash = sha256(bytes);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(blobPath(hash))) {
      const temp = `${blobPath(hash)}.part-${crypto.randomBytes(4).toString('hex')}`;
      fs.writeFileSync(temp, bytes, { mode: 0o600 });
      fs.renameSync(temp, blobPath(hash));
    }
    return hash;
  }
  const readBlob = hash => (SHA.test(hash) ? fs.readFileSync(blobPath(hash)) : null);

  const maxSeq = () => Number(readState(db, SEQ_KEY)) || 0;
  const nextSeq = () => { const value = maxSeq() + 1; writeState(db, SEQ_KEY, value); return value; };
  const markOf = key => { const mark = readState(db, key); return isPlainObject(mark) && Number.isSafeInteger(mark.at) ? mark : null; };
  const clearMark = () => markOf(CLEAR_KEY);
  const unpinnedMark = () => markOf(CLEAR_UNPINNED_KEY);
  // Whether a "Clear unpinned" takes the row: made by then, not pinned, and its pin not changed since (an entry unpinned after the clear stays).
  const clearsUnpinned = (mark, row) => Boolean(mark) && !row.pin && row.created_at <= mark.at && (row.pin_updated_at || 0) <= mark.at;

  const getRow = id => (typeof id === 'string' ? db.prepare('SELECT * FROM clipboard_entries WHERE id = ?').get(id) || null : null);
  const put = row => db.prepare(`INSERT OR REPLACE INTO clipboard_entries (id, kind, text, blob, mime, size, hash, source_kind, source_id, source_name, created_at, updated_at, updated_by, deleted, sync_seq, pin, pinned_at, pin_updated_at, pin_updated_by)
    VALUES (@id, @kind, @text, @blob, @mime, @size, @hash, @source_kind, @source_id, @source_name, @created_at, @updated_at, @updated_by, @deleted, @sync_seq, @pin, @pinned_at, @pin_updated_at, @pin_updated_by)`).run({ ...row, ...pinOf(row) });
  const pinnedRows = () => db.prepare("SELECT * FROM clipboard_entries WHERE deleted = 0 AND pin != '' ORDER BY pinned_at, id").all();
  const freeLetter = taken => [...PIN_LETTERS].find(letter => !taken.has(letter)) || '';
  const newest = () => db.prepare('SELECT * FROM clipboard_entries WHERE deleted = 0 ORDER BY created_at DESC, id DESC LIMIT 1').get() || null;

  // An entry as the API shows it.
  function view(row, { full = false } = {}) {
    if (!row) return null;
    const truncated = !full && row.text.length > LIST_TEXT_CHARS;
    return {
      id: row.id, kind: row.kind, text: truncated ? row.text.slice(0, LIST_TEXT_CHARS) : row.text, truncated, mime: row.mime, size: row.size,
      created_at: row.created_at, updated_at: row.updated_at, deleted: Boolean(row.deleted), source: { kind: row.source_kind, id: row.source_id, name: row.source_name },
      pin: row.pin || '', pinned_at: row.pinned_at || 0,
    };
  }

  // The time of a new entry made here: the list is ordered by it (then by the random id), so two entries of one millisecond would have no defined
  // order. The later one takes the next free millisecond; the time travels with the entry, so every device shows the same order. It also stays after
  // a Clear all of the same millisecond, which would otherwise take it along on the linked engines.
  function freeTime(time) {
    const taken = db.prepare('SELECT 1 FROM clipboard_entries WHERE created_at = ?');
    const mark = clearMark();
    let at = mark && time <= mark.at && mark.at - time < 1000 ? mark.at + 1 : time;
    while (taken.get(at)) at += 1;
    return at;
  }

  // A new entry made here: { kind: 'text', text } or { kind: 'image', data: Buffer, mime? }, with `source` { kind, id, name }.
  // -> { row, added }: added false for the same content as the newest entry made within DUPLICATE_MS.
  function add(input, source) {
    const { kind } = input || {};
    let text = '';
    let blob = '';
    let mime = 'text/plain';
    let size = 0;
    let hash = '';
    let bytes = null;
    if (kind === 'text') {
      if (typeof input.text !== 'string' || !input.text) throw new ClipboardError('CLIPBOARD_INVALID', 'There is no text');
      size = Buffer.byteLength(input.text);
      if (size > MAX_TEXT_BYTES) throw new ClipboardError('CLIPBOARD_TOO_LARGE', 'The text is larger than 1 MB', 413);
      text = input.text;
      hash = sha256(Buffer.from(`text\0${text}`));
    } else if (kind === 'image') {
      bytes = input.data;
      if (!Buffer.isBuffer(bytes) || !bytes.length) throw new ClipboardError('CLIPBOARD_INVALID', 'There is no image');
      size = bytes.length;
      if (size > MAX_IMAGE_BYTES) throw new ClipboardError('CLIPBOARD_TOO_LARGE', 'The image is larger than 10 MB', 413);
      mime = imageType(bytes);
      if (!mime) throw new ClipboardError('CLIPBOARD_INVALID', 'The image must be PNG, JPEG or TIFF');
      hash = sha256(bytes);
    } else throw new ClipboardError('CLIPBOARD_INVALID', 'kind is text or image');
    if (!source || !SOURCE_KINDS.includes(source.kind) || !ID.test(String(source.id || ''))) throw new ClipboardError('CLIPBOARD_INVALID', 'The source device is missing');
    const time = now();
    const last = newest();
    if (last && last.hash === hash && time - last.created_at < DUPLICATE_MS) return { row: last, added: false };
    const at = freeTime(time);
    if (bytes) blob = writeBlob(bytes);
    const row = {
      id: crypto.randomUUID(), kind, text, blob, mime, size, hash, source_kind: source.kind, source_id: source.id, source_name: cleanName(source.name),
      created_at: at, updated_at: at, updated_by: me(), deleted: 0, sync_seq: 0,
    };
    db.transaction(() => { row.sync_seq = nextSeq(); put(row); })();
    changed({ local: true, rows: [row] });
    return { row, added: true };
  }

  // Deletes one entry: a tombstone without content; the record is kept for Undo.
  function remove(id) {
    const row = getRow(id);
    if (!row || row.deleted) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such entry', 404);
    let kept = null;
    db.transaction(() => {
      if (undo) kept = undo.keep(UNDO_KIND, row.id, row, { by: me() });
      // Deleting a pinned entry removes its pin, as a change of the pin of its own.
      const unpinned = row.pin ? { pin: '', pinned_at: 0, pin_updated_at: Math.max(now(), row.pin_updated_at + 1), pin_updated_by: me() } : {};
      put({ ...row, ...unpinned, text: '', blob: '', size: 0, hash: '', deleted: 1, updated_at: Math.max(now(), row.updated_at + 1), updated_by: me(), sync_seq: nextSeq() });
    })();
    changed({ local: true, rows: [getRow(id)] });
    return kept;
  }
  function restoreSnapshot(snapshot) {
    const current = getRow(snapshot.id);
    let pinned = pinOf(current || snapshot);
    // The pin comes back with its letter while that is free, else with the next free one; with none free the entry comes back unpinned.
    if (snapshot.pin) {
      const taken = new Set(pinnedRows().filter(other => other.id !== snapshot.id).map(other => other.pin));
      const letter = taken.has(snapshot.pin) ? freeLetter(taken) : snapshot.pin;
      pinned = { pin: letter, pinned_at: letter ? snapshot.pinned_at : 0, pin_updated_at: Math.max(now(), pinned.pin_updated_at + 1), pin_updated_by: me() };
    }
    const row = { ...snapshot, ...pinned, deleted: 0, updated_at: Math.max(now(), (current ? current.updated_at : 0) + 1), updated_by: me(), sync_seq: nextSeq() };
    put(row);
    return row;
  }
  if (undo) undo.register(UNDO_KIND, { restore: restoreSnapshot, after: row => changed({ local: true, rows: [row] }) });
  const restore = id => {
    if (!undo) throw new ClipboardError('DELETE_NOT_UNDOABLE', 'This entry cannot be restored', 404);
    return undo.restore(UNDO_KIND, id);
  };

  // Removes everything created up to `mark.at` and stores the mark. -> the number of entries removed.
  function applyClear(mark) {
    if (undo) for (const row of db.prepare('SELECT id FROM clipboard_entries WHERE deleted = 1 AND created_at <= ?').all(mark.at)) undo.forget(UNDO_KIND, row.id);
    const removed = db.prepare('SELECT COUNT(*) FROM clipboard_entries WHERE deleted = 0 AND created_at <= ?').pluck().get(mark.at);
    db.prepare('DELETE FROM clipboard_entries WHERE created_at <= ?').run(mark.at);
    writeState(db, CLEAR_KEY, { at: mark.at, by: mark.by, seq: nextSeq() });
    return removed;
  }
  function clearAll() {
    const newestAt = db.prepare('SELECT MAX(created_at) FROM clipboard_entries').pluck().get() || 0;
    let removed = 0;
    db.transaction(() => { removed = applyClear({ at: Math.max(now(), newestAt), by: me() }); })();
    sweep({ keepMs: 0 });
    changed({ local: true, rows: [] });
    return removed;
  }

  // ---- Pins ----
  const pins = () => pinnedRows().map(row => view(row));
  // Pins an entry (the first free letter) or unpins it. The same again changes nothing. -> the stored row.
  function setPin(id, pinned) {
    if (typeof pinned !== 'boolean') throw new ClipboardError('VALIDATION_FAILED', 'pinned must be true or false');
    let changedRow = null;
    db.transaction(() => {
      const row = getRow(id);
      if (!row || row.deleted) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such entry', 404);
      if (Boolean(row.pin) === pinned) return;
      let pin = '';
      let at = 0;
      if (pinned) {
        const rows = pinnedRows();
        pin = rows.length < PIN_LETTERS.length ? freeLetter(new Set(rows.map(other => other.pin))) : '';
        if (!pin) throw new ClipboardError('CLIPBOARD_PIN_LIMIT', `No more than ${PIN_LETTERS.length} entries can be pinned.`, 409);
        at = Math.max(now(), ...rows.map(other => other.pinned_at + 1));
      }
      changedRow = { ...row, pin, pinned_at: at, pin_updated_at: Math.max(now(), row.pin_updated_at + 1), pin_updated_by: me(), sync_seq: nextSeq() };
      put(changedRow);
    })();
    if (changedRow) changed({ local: true, rows: [changedRow], pins: true });
    return getRow(id);
  }
  // Two engines may give the same letter, or together more than all of them, while they cannot reach each other. The rule, the same everywhere: in
  // the order of pinning (then by id) each entry keeps its letter while no earlier one has it; then the others take the first free letter in the same
  // order, and one that finds none is unpinned. The change is stamped one millisecond after the pin it replaces, so every engine that sees the same
  // pins writes the same thing, and any change a person makes is later. -> the number of rows changed.
  function settlePins() {
    const changedRows = [];
    db.transaction(() => {
      const taken = new Set();
      const losers = pinnedRows().filter(row => { if (taken.has(row.pin)) return true; taken.add(row.pin); return false; });
      for (const row of losers.sort(byPinTime)) {
        const pin = freeLetter(taken);
        if (pin) taken.add(pin);
        const next = { ...row, pin, pinned_at: pin ? row.pinned_at : 0, pin_updated_at: row.pin_updated_at + 1, sync_seq: nextSeq() };
        put(next);
        changedRows.push(next);
      }
    })();
    if (changedRows.length) changed({ local: true, rows: changedRows, pins: true });
    return changedRows.length;
  }

  // ---- Clear unpinned ----
  // Removes every entry made up to `mark.at` that is not pinned, as tombstones (an older peer learns it from the rows), and stores the mark. -> the
  // rows removed.
  function applyClearUnpinned(mark) {
    const rows = db.prepare('SELECT * FROM clipboard_entries WHERE created_at <= ?').all(mark.at);
    const removed = [];
    for (const row of rows) {
      if (row.deleted) {
        if (undo) { const kept = undo.peek(UNDO_KIND, row.id); if (kept && !kept.snapshot.pin) undo.forget(UNDO_KIND, row.id); }
        continue;
      }
      if (!clearsUnpinned(mark, row)) continue;
      const tombstone = { ...row, text: '', blob: '', size: 0, hash: '', deleted: 1, updated_at: Math.max(mark.at, row.updated_at + 1), updated_by: mark.by, sync_seq: nextSeq() };
      put(tombstone);
      removed.push(tombstone);
    }
    writeState(db, CLEAR_UNPINNED_KEY, { at: mark.at, by: mark.by });
    return removed;
  }
  function clearUnpinned() {
    const newestAt = db.prepare('SELECT MAX(created_at) FROM clipboard_entries').pluck().get() || 0;
    let removed = [];
    db.transaction(() => { removed = applyClearUnpinned({ at: Math.max(now(), newestAt), by: me() }); })();
    sweep({ keepMs: 0 });
    changed({ local: true, rows: removed });
    return removed.length;
  }

  // Removes image files that no entry and no waiting Undo refers to (files younger than keepMs stay: a sync may be fetching them for a row).
  function sweep({ keepMs = BLOB_KEEP_MS } = {}) {
    let names = [];
    try { names = fs.readdirSync(dir).filter(name => SHA.test(name) || name.includes('.part-')); } catch { return 0; }
    const used = new Set(db.prepare("SELECT blob FROM clipboard_entries WHERE blob != ''").all().map(row => row.blob));
    if (undo) for (const row of db.prepare('SELECT id FROM clipboard_entries WHERE deleted = 1').all()) { const kept = undo.peek(UNDO_KIND, row.id); if (kept && kept.snapshot.blob) used.add(kept.snapshot.blob); }
    let count = 0;
    for (const name of names) {
      if (used.has(name)) continue;
      try {
        if (keepMs && now() - fs.statSync(path.join(dir, name)).mtimeMs < keepMs) continue;
        fs.unlinkSync(path.join(dir, name));
        count += 1;
      } catch { /* gone already */ }
    }
    return count;
  }

  // The condition of a search: a part of the text or of the device's name; with `textOnly` a part of a text entry's text (the history panel).
  function matching(q, textOnly) {
    const needle = String(q || '').trim().toLowerCase();
    if (!needle) return { where: [], args: [], needle };
    return textOnly
      ? { where: ["kind = 'text'", 'instr(lower(text), ?) > 0'], args: [needle], needle }
      : { where: ['(instr(lower(text), ?) > 0 OR instr(lower(source_name), ?) > 0)'], args: [needle, needle], needle };
  }
  // The pinned entries and one page of the others, newest first, as rows: -> { pins, history, more, total, matched }.
  function page({ q = '', before = 0, limit = 50, textOnly = false } = {}) {
    const size = Math.min(200, Math.max(1, Math.floor(Number(limit)) || 50));
    const search = matching(q, textOnly);
    const where = ['deleted = 0', ...search.where];
    const pinned = db.prepare(`SELECT * FROM clipboard_entries WHERE ${where.join(' AND ')} AND pin != '' ORDER BY pinned_at, id`).all(...search.args);
    const args = [...search.args];
    const rest = [...where, "pin = ''"];
    if (Number(before) > 0) { rest.push('created_at < ?'); args.push(Number(before)); }
    const rows = db.prepare(`SELECT * FROM clipboard_entries WHERE ${rest.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...args, size + 1);
    const total = db.prepare('SELECT COUNT(*) FROM clipboard_entries WHERE deleted = 0').pluck().get();
    const matched = search.needle ? db.prepare(`SELECT COUNT(*) FROM clipboard_entries WHERE ${where.join(' AND ')}`).pluck().get(...search.args) : total;
    return { pins: pinned, history: rows.slice(0, size), more: rows.length > size, total, matched };
  }
  // The list of the page and the apps: the pinned entries first (only on the first page, without `before`), then the history newest first, `limit`
  // counting the history; `pins` has the pinned ones again, on every page.
  function list({ q = '', before = 0, limit = 50 } = {}) {
    const found = page({ q, before, limit });
    const shown = found.pins.map(row => view(row));
    return { entries: [...(Number(before) > 0 ? [] : shown), ...found.history.map(row => view(row))], pins: shown, more: found.more };
  }
  // The live text entries whose whole text is exactly `text` (one trailing newline aside on both sides), oldest first. Never images or parts of a text.
  function withText(text) {
    const needle = withoutEndNewline(text);
    if (!needle) return [];
    return db.prepare(`SELECT * FROM clipboard_entries WHERE deleted = 0 AND kind = 'text' AND text IN (?, ?, ?) ORDER BY created_at, id`)
      .all(needle, `${needle}\n`, `${needle}\r\n`).filter(row => withoutEndNewline(row.text) === needle);
  }
  // The entries changed after a change number, oldest change first.
  function changes(after) {
    const max = maxSeq();
    const reset = after > max;
    const rows = db.prepare('SELECT * FROM clipboard_entries WHERE sync_seq > ? ORDER BY sync_seq LIMIT 100').all(reset ? max : after);
    const mark = clearMark();
    return { seq: rows.length === 100 ? rows[rows.length - 1].sync_seq : max, entries: rows.map(row => view(row)), cleared_at: mark ? mark.at : 0, ...(reset ? { reset: true } : {}) };
  }

  // ---- The sync ----
  function exportPage(after, limit = 200) {
    const rows = db.prepare('SELECT * FROM clipboard_entries WHERE sync_seq > ? ORDER BY sync_seq LIMIT ?').all(after, limit + 1);
    const taken = [];
    let bytes = 0;
    for (const row of rows.slice(0, limit)) {
      bytes += Buffer.byteLength(row.text) + 400;
      if (taken.length && bytes > PAGE_BYTES) break;
      taken.push(row);
    }
    const more = taken.length < rows.length;
    const mark = clearMark();
    const unpinned = unpinnedMark();
    return {
      entries: taken.map(({ sync_seq: seq, ...row }) => ({ ...row, seq })), clear: mark ? { at: mark.at, by: mark.by || me() } : null,
      clear_unpinned: unpinned ? { at: unpinned.at, by: unpinned.by || me() } : null,
      next: more ? taken[taken.length - 1].sync_seq : Math.max(maxSeq(), after), more,
    };
  }
  // Applies a peer's clear mark. -> true when it removed or moved something.
  function mergeClear(raw) {
    if (!isPlainObject(raw) || !Number.isSafeInteger(raw.at) || raw.at < 0) return false;
    const mark = { at: raw.at, by: typeof raw.by === 'string' && ID.test(raw.by) ? raw.by : '' };
    if (!laterMark(mark, clearMark())) return false;
    db.transaction(() => { applyClear(mark); })();
    return true;
  }
  // Applies a peer's "Clear unpinned". Call it after the rows of the same round are merged: the pins decide what it takes. -> true when new.
  function mergeClearUnpinned(raw) {
    if (!isPlainObject(raw) || !Number.isSafeInteger(raw.at) || raw.at < 0) return false;
    const mark = { at: raw.at, by: typeof raw.by === 'string' && ID.test(raw.by) ? raw.by : '' };
    if (!laterMark(mark, unpinnedMark())) return false;
    let removed = [];
    db.transaction(() => { removed = applyClearUnpinned(mark); })();
    sweep({ keepMs: 0 });
    // Told as a change of this engine, so the linked engines learn the tombstones too.
    if (removed.length) changed({ local: true, rows: removed });
    return true;
  }
  // Merges one row of a peer. The image of a live image row must be here already. -> the stored row when it changed something, else null.
  function mergeRow(raw) {
    const row = rowFromPeer(raw);
    if (!row) return null;
    const mark = clearMark();
    if (mark && row.created_at <= mark.at) return null;
    if (!row.deleted && row.kind === 'image' && !hasBlob(row.blob)) return null;
    let stored = null;
    db.transaction(() => {
      const current = getRow(row.id);
      // An entry that this engine never had and a "Clear unpinned" would have taken stays out.
      if (!current && !row.deleted && clearsUnpinned(unpinnedMark(), row)) return;
      const entryWins = wins(row, current);
      const pinWins = !current || pinNewer(row, current);
      if (!entryWins && !pinWins) return;
      const next = withoutDeletedPin({ ...(entryWins ? row : current), ...pinOf(pinWins ? row : current) });
      if (current && !entryWins && ['pin', 'pinned_at', 'pin_updated_at', 'pin_updated_by'].every(key => next[key] === current[key])) return;
      stored = { ...next, sync_seq: nextSeq() };
      put(stored);
      // Only the pin changed: nothing to put on a clipboard.
      stored.pinOnly = !entryWins;
    })();
    return stored;
  }
  const announce = rows => { if (rows.length) changed({ local: false, rows }); };

  return {
    add, remove, restore, clearAll, clearUnpinned, setPin, pins, settlePins, withText, list, page, changes, view, sweep, maxSeq, clearMark, unpinnedMark, newest, get: getRow,
    exportPage, mergeClear, mergeClearUnpinned, mergeRow, announce, readBlob, writeBlob, hasBlob, blobPath,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

module.exports = {
  createClipboardStore, rowFromPeer, wins, pinNewer, PIN_LETTERS, CLEAR_UNPINNED_KEY, imageType, sha256, withoutEndNewline, ensureTable, ClipboardError,
  MAX_TEXT_BYTES, MAX_IMAGE_BYTES, DUPLICATE_MS, LIST_TEXT_CHARS, IMAGE_TYPES, SEQ_KEY, CLEAR_KEY, UNDO_KIND,
};
