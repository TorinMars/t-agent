'use strict';
// The engine's copy of the bookmarks of T-Agent Browser (item E.2; "Bookmark sync" in docs/design/browser-app-data.md). The app on this computer
// sends its records and takes the merged set back (routes/browser-ext.js); settings sync (group `browser-bookmarks`) carries the set to the other
// engines. One system_state row, `browser_bookmarks_v1`: { records: [...] }. The record shape and the merge rule are the app's own
// (lib/browser-app-contract/bookmarks.js, a copy of the t-browser file): the newer `updatedAt` wins per record, a deletion is a record with `deleted: true`, kept 180 days.
const { cleanRecord, newerRecord, TOMBSTONE_MS } = require('../lib/browser-app-contract/bookmarks');
const { settingChanged, readState, writeState, objectOrNull } = require('./settings-sync-store');

const KEY = 'browser_bookmarks_v1';
const GROUP = 'browser-bookmarks';
// What the app may add to the set, as JSON: a settings sync envelope carries about 6 MB, and two engines' sets may be joined in it.
const CAP_BYTES = 2 * 1024 * 1024;

const sizeOf = record => Buffer.byteLength(JSON.stringify(record)) + 1;
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function createBrowserBookmarks({ db = require('../db'), now = Date.now, changed = () => settingChanged(GROUP), capBytes = CAP_BYTES } = {}) {
  const expired = record => record.deleted && now() - record.updatedAt > TOMBSTONE_MS;

  function read() {
    const stored = readState(db, KEY);
    const records = new Map();
    for (const raw of stored && Array.isArray(stored.records) ? stored.records : []) {
      const record = cleanRecord(raw);
      if (record && !expired(record)) records.set(record.id, record);
    }
    return records;
  }
  const sorted = records => [...records.values()].sort(byId);
  const write = records => writeState(db, KEY, records.size ? { records: sorted(records) } : null);

  // Merges `incoming` into `records`. With `room`, a record with a new id is taken only while the set stays under the cap.
  function mergeInto(records, incoming, { room = false } = {}) {
    let count = 0;
    let skipped = 0;
    let bytes = room ? [...records.values()].reduce((sum, record) => sum + sizeOf(record), 0) : 0;
    for (const raw of incoming) {
      const record = cleanRecord(raw);
      if (!record || expired(record)) continue;
      const current = records.get(record.id);
      if (room && !current) {
        if (bytes + sizeOf(record) > capBytes) { skipped++; continue; }
        bytes += sizeOf(record);
      }
      const winner = newerRecord(current, record);
      if (winner !== current) { records.set(record.id, winner); count++; }
    }
    return { count, skipped };
  }

  // The app's records in, the merged set out. `skipped`: new records that did not fit (they stay in that app only).
  function syncFromApp(incoming) {
    const records = read();
    const { count, skipped } = mergeInto(records, Array.isArray(incoming) ? incoming : [], { room: true });
    if (count) { write(records); changed(); }
    return { records: sorted(records), skipped };
  }

  function exportForSync() {
    const records = read();
    return records.size ? { records: sorted(records) } : null;
  }

  // A peer's set. Never calls `changed` (the sync forwards what it applied itself). A null from a peer adds nothing: deletions are records.
  function importFromSync(value) {
    const given = objectOrNull(value === undefined ? null : value);
    if (!given || !Array.isArray(given.records)) return false;
    const records = read();
    const { count } = mergeInto(records, given.records);
    if (count) write(records);
    return count > 0;
  }

  // Whether this engine holds a record that the peer's set lacks or has older (the sync then sends the union back).
  function aheadOfSync(value) {
    const theirs = new Map();
    for (const raw of value && Array.isArray(value.records) ? value.records : []) {
      const record = cleanRecord(raw);
      if (record) theirs.set(record.id, record);
    }
    for (const record of read().values()) {
      const other = theirs.get(record.id);
      if (!other) return true;
      if (record.updatedAt > other.updatedAt || (record.updatedAt === other.updatedAt && JSON.stringify(record) > JSON.stringify(other))) return true;
    }
    return false;
  }

  return { syncFromApp, exportForSync, importFromSync, aheadOfSync };
}

const byDb = new WeakMap();
function bookmarksFor(db) {
  const target = db || require('../db');
  let service = byDb.get(target);
  if (!service) { service = createBrowserBookmarks({ db: target }); byDb.set(target, service); }
  return service;
}
const getBrowserBookmarks = () => bookmarksFor(null);

// The settings-sync registry adapters.
const exportForSync = (deps, owner) => bookmarksFor(deps && deps.db).exportForSync(owner);
const importFromSync = (deps, owner, value) => bookmarksFor(deps && deps.db).importFromSync(value);
const aheadOfSync = (deps, owner, value) => bookmarksFor(deps && deps.db).aheadOfSync(value);

module.exports = { createBrowserBookmarks, getBrowserBookmarks, bookmarksFor, exportForSync, importFromSync, aheadOfSync, KEY, GROUP, CAP_BYTES };
