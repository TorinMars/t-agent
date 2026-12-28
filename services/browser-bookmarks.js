'use strict';
// The engine's copy of the bookmarks of T-Agent Browser (item E.2; "Bookmark sync" in docs/design/browser-app-data.md). The app on this computer
// syncs with it (routes/browser-ext.js), engines that know buckets sync it with each other (services/bookmark-chunk-sync.js), and older engines get
// a bounded part of it through settings sync (group `browser-bookmarks`). The record shape, the merge rule and the buckets are the app's own
// (lib/browser-app-contract/bookmarks.js, a copy of the t-browser file): the newer `updatedAt` wins per record, a deletion is a record with
// `deleted: true`, kept 180 days.
// Two kinds of system_state rows, each { records: [...] }:
//   browser_bookmarks_chunk_v1:<bucket>  the whole set, one row per bucket, so that a change rewrites one row;
//   browser_bookmarks_v1                 the part an older engine gets: at most CAP_BYTES (its envelope carries about 6 MB). A record that is in it
//                                        stays, with its later changes and its deletion; a new one joins while there is room, with its folders.
const { cleanRecord, newerRecord, bucketOf, bucketDigest, BUCKETS, MAX_RECORDS, TOMBSTONE_MS, BAR, OTHER } = require('../lib/browser-app-contract/bookmarks');
const { settingChanged, readState, writeState, objectOrNull } = require('./settings-sync-store');

const KEY = 'browser_bookmarks_v1';
const chunkKey = bucket => `browser_bookmarks_chunk_v1:${bucket}`;
const GROUP = 'browser-bookmarks';
const CAP_BYTES = 2 * 1024 * 1024;

const sizeOf = record => Buffer.byteLength(JSON.stringify(record)) + 1;
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const isRoot = id => id === BAR || id === OTHER;

function createBrowserBookmarks({ db = require('../db'), now = Date.now, changed = () => settingChanged(GROUP), capBytes = CAP_BYTES, maxRecords = MAX_RECORDS, log = console } = {}) {
  const expired = record => record.deleted && now() - record.updatedAt > TOMBSTONE_MS;
  const listeners = new Set(); // told after any change of the set, wherever it came from (the sync between engines)
  let state = null; // { records, buckets: [Set of ids], shared (the older engines' part), sharedBytes, sharedFull, digests: [] }
  let saidFull = false;

  function recordsOf(stored) {
    const out = [];
    for (const raw of stored && Array.isArray(stored.records) ? stored.records : []) {
      const record = cleanRecord(raw);
      if (record && !expired(record)) out.push(record);
    }
    return out;
  }
  const rowOf = list => (list.length ? { records: list.sort(byId) } : null);
  const transaction = work => (typeof db.transaction === 'function' ? db.transaction(work)() : work());

  function put(s, record) {
    s.records.set(record.id, record);
    const bucket = bucketOf(record.id);
    s.buckets[bucket].add(record.id);
    s.digests[bucket] = null;
    return bucket;
  }
  function share(s, record) {
    const old = s.shared.get(record.id);
    if (old) s.sharedBytes -= sizeOf(old);
    if (old && sizeOf(record) < sizeOf(old)) s.sharedFull = false;
    s.shared.set(record.id, record);
    s.sharedBytes += sizeOf(record);
  }
  // The folders of a record in that part go with it, whatever the room: a peer would move a record without its folder to "Other bookmarks".
  function shareFolders(s, ids) {
    for (const id of ids) {
      let folder = s.records.get(s.shared.get(id).parentId);
      for (let depth = 0; folder && !s.shared.has(folder.id) && depth < 1000; depth++) {
        share(s, folder);
        folder = s.records.get(folder.parentId);
      }
    }
  }
  const writeBuckets = (s, buckets) => {
    for (const bucket of buckets) writeState(db, chunkKey(bucket), rowOf([...s.buckets[bucket]].map(id => s.records.get(id)).filter(record => !expired(record))));
  };
  const writeShared = s => writeState(db, KEY, rowOf([...s.shared.values()].filter(record => !expired(record))));

  // Fills the older engines' part while there is room: folders before what they hold, older records first. Returns whether it grew.
  function fill(s) {
    if (s.sharedFull) return false;
    const waiting = new Map(); // parent id -> the records that wait for that folder
    const ready = [];
    for (const record of s.records.values()) {
      if (s.shared.has(record.id) || record.deleted) continue;
      if (isRoot(record.parentId) || s.shared.has(record.parentId)) ready.push(record);
      else if (waiting.has(record.parentId)) waiting.get(record.parentId).push(record);
      else waiting.set(record.parentId, [record]);
    }
    ready.sort((a, b) => (a.addedAt - b.addedAt) || byId(a, b));
    let grew = false;
    for (let i = 0; i < ready.length; i++) {
      const record = ready[i];
      if (s.sharedBytes + sizeOf(record) > capBytes) { s.sharedFull = true; break; }
      share(s, record);
      grew = true;
      for (const child of waiting.get(record.id) || []) ready.push(child);
    }
    return grew;
  }

  function load() {
    if (state) return state;
    const s = { records: new Map(), buckets: Array.from({ length: BUCKETS }, () => new Set()), digests: new Array(BUCKETS).fill(null), shared: new Map(), sharedBytes: 0, sharedFull: false };
    for (let bucket = 0; bucket < BUCKETS; bucket++) for (const record of recordsOf(readState(db, chunkKey(bucket)))) put(s, newerRecord(s.records.get(record.id), record));
    // The one row of older versions (and of this engine after a downgrade): it is part of the set too.
    const dirty = new Set();
    for (const record of recordsOf(readState(db, KEY))) {
      const winner = newerRecord(s.records.get(record.id), record);
      if (winner !== s.records.get(record.id)) dirty.add(put(s, winner));
      share(s, winner);
    }
    transaction(() => writeBuckets(s, dirty));
    state = s;
    return s;
  }

  const announce = () => { for (const listener of listeners) { try { listener(); } catch { /* the next round compares again */ } } };

  // Merges `incoming` into the set and keeps the older engines' part in step. `older`: they come from an engine that has one set only, so it holds
  // them all. Returns how many records changed and how many new ones the bound left out.
  function merge(incoming, { older = false } = {}) {
    const s = load();
    const dirty = new Set();
    let count = 0;
    let skipped = 0;
    const sharedNow = [];
    for (const raw of incoming) {
      const record = cleanRecord(raw);
      if (!record || expired(record)) continue;
      const current = s.records.get(record.id);
      if (!current && s.records.size >= maxRecords) { skipped++; continue; }
      const winner = newerRecord(current, record);
      if (winner !== current) { dirty.add(put(s, winner)); count++; }
      const held = s.shared.get(record.id);
      if (held ? held !== winner && winner !== current : older) { share(s, winner); sharedNow.push(record.id); }
    }
    shareFolders(s, sharedNow);
    const sharedChanged = Boolean(sharedNow.length) | (count > 0 && fill(s));
    if (count || sharedChanged) transaction(() => { writeBuckets(s, dirty); if (sharedChanged) writeShared(s); });
    if (skipped && !saidFull) log.warn(`[browser-bookmarks] the limit of ${maxRecords} records is reached; new bookmarks are left out`);
    saidFull = skipped > 0;
    return { count, skipped };
  }

  const all = () => [...load().records.values()].filter(record => !expired(record)).sort(byId);
  function recordsIn(buckets) {
    const s = load();
    const out = [];
    for (const bucket of new Set(buckets)) for (const id of s.buckets[bucket] || []) { const record = s.records.get(id); if (!expired(record)) out.push(record); }
    return out.sort(byId);
  }
  const recordById = id => load().records.get(id);
  // The digest of every bucket, kept until the bucket changes or one of its deletions gets too old.
  function digests() {
    const s = load();
    const stamp = now();
    return s.digests.map((cached, bucket) => {
      if (cached && stamp <= cached.until) return cached.digest;
      const records = [...s.buckets[bucket]].map(id => s.records.get(id));
      const until = records.reduce((min, record) => (record.deleted && !expired(record) ? Math.min(min, record.updatedAt + TOMBSTONE_MS) : min), Infinity);
      s.digests[bucket] = { digest: bucketDigest(records, stamp), until };
      return s.digests[bucket].digest;
    });
  }

  // Records from the app, or from a page of another engine's buckets. `skipped`: new records over the bound.
  function receive(incoming) {
    const { count, skipped } = merge(Array.isArray(incoming) ? incoming : []);
    if (count) { changed(); announce(); }
    return { count, skipped };
  }
  // An app without buckets: all its records in, the whole set out.
  function syncFromApp(incoming) {
    const { skipped } = receive(incoming);
    return { records: all(), skipped };
  }

  // ---- settings sync, for engines without buckets ----
  function exportForSync() {
    const records = [...load().shared.values()].filter(record => !expired(record)).sort(byId);
    return records.length ? { records } : null;
  }

  // Such a peer's set. Never calls `changed` (the sync forwards what it applied itself). A null from a peer adds nothing: deletions are records.
  function importFromSync(value) {
    const given = objectOrNull(value === undefined ? null : value);
    if (!given || !Array.isArray(given.records)) return false;
    const { count } = merge(given.records, { older: true });
    if (count) announce();
    return count > 0;
  }

  // Whether this engine's part holds a record that the peer's set lacks or has older (the sync then sends the union back).
  function aheadOfSync(value) {
    const theirs = new Map();
    for (const raw of value && Array.isArray(value.records) ? value.records : []) {
      const record = cleanRecord(raw);
      if (record) theirs.set(record.id, record);
    }
    for (const record of (exportForSync() || { records: [] }).records) {
      const other = theirs.get(record.id);
      if (!other) return true;
      if (record.updatedAt > other.updatedAt || (record.updatedAt === other.updatedAt && JSON.stringify(record) > JSON.stringify(other))) return true;
    }
    return false;
  }

  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { syncFromApp, receive, all, recordsIn, recordById, digests, exportForSync, importFromSync, aheadOfSync, onChange, maxRecords, total: () => load().records.size };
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

module.exports = { createBrowserBookmarks, getBrowserBookmarks, bookmarksFor, exportForSync, importFromSync, aheadOfSync, KEY, chunkKey, GROUP, CAP_BYTES };
