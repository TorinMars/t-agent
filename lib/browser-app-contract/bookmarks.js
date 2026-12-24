'use strict';
// The bookmarks of T-Agent Browser (item 1.5): the browser's own store, a JSON file `bookmarks.json` in the app's userData folder.
// Pure logic with an injected file system (the fs module in the app, a fake in the tests): no Electron import.
// "Bookmarks" in docs/design/browser-app-data.md.
//
// Design for a later merge between engines (E.2 imports from Chrome, and the settings sync will carry the records; neither is built here):
//   - every bookmark and folder is one record with a stable id (random, made on the engine that created it), `addedAt` and `updatedAt`
//     (milliseconds) and a `position` among its siblings (a number: a new place between two siblings takes the number in the middle, so
//     moving one record changes only that record);
//   - deleting keeps a record with `deleted: true` and a newer `updatedAt` (a tombstone), so a deletion on one engine wins over an older
//     edit on another; tombstones are dropped after 180 days (the engine keeps them as long, services/browser-bookmarks.js);
//   - this module is also loaded by the engine (services/browser-bookmarks.js) for cleanRecord and newerRecord: no Electron import;
//   - merge(remoteRecords) applies the rule "the newer `updatedAt` wins per record; on a tie the record with the larger JSON text wins",
//     which gives the same result on every engine whatever the order of the merges.
// The two top folders `bar` (shown in the bookmarks bar) and `other` are fixed and not stored.
const path = require('node:path');
const crypto = require('node:crypto');
const { isAllowedUrl, isInternalPage, ABOUT_BLANK } = require('./tab-model');

const FILE_NAME = 'bookmarks.json';
const BAR = 'bar';
const OTHER = 'other';
const ROOTS = Object.freeze([
  Object.freeze({ id: BAR, title: 'Bookmarks bar' }),
  Object.freeze({ id: OTHER, title: 'Other bookmarks' }),
]);
const MAX_RECORDS = 50000;
const MAX_TITLE = 512;
const MAX_URL = 8192;
const TOMBSTONE_MS = 180 * 24 * 60 * 60 * 1000;
const STEP = 1024;

const isRoot = id => id === BAR || id === OTHER;

// A bookmark may point to a web page or to one of the browser's own pages; nothing else (no javascript:, data:, file:).
function bookmarkableUrl(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > MAX_URL || text === ABOUT_BLANK) return '';
  if (isInternalPage(text)) return text;
  if (!isAllowedUrl(text)) return '';
  try { return new URL(text).href; } catch { return ''; }
}

const cleanTitle = value => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_TITLE);

function cleanRecord(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || raw.id.length > 80 || isRoot(raw.id)) return null;
  const kind = raw.kind === 'folder' ? 'folder' : raw.kind === 'bookmark' ? 'bookmark' : null;
  if (!kind) return null;
  const record = {
    id: raw.id,
    kind,
    parentId: typeof raw.parentId === 'string' && raw.parentId ? raw.parentId : OTHER,
    position: Number.isFinite(raw.position) ? raw.position : 0,
    title: cleanTitle(raw.title),
    addedAt: Number.isFinite(raw.addedAt) ? raw.addedAt : 0,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
  if (kind === 'bookmark') {
    record.url = bookmarkableUrl(raw.url);
    if (!record.url) return null;
  }
  if (raw.deleted === true) record.deleted = true;
  return record;
}

// The record that wins when two engines hold different versions of the same id.
function newerRecord(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  // Compared in the canonical key order of cleanRecord, so how a record was made does not matter.
  return JSON.stringify(cleanRecord(a) || a) >= JSON.stringify(cleanRecord(b) || b) ? a : b;
}

const bySiblingOrder = (a, b) => (a.position - b.position) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// createBookmarkStore({ dir, fs, now, newId, onChange })
//   dir       the folder of bookmarks.json
//   now       () => milliseconds (injected for the tests)
//   newId     () => a new stable id
//   onChange  called after every change that is kept
function createBookmarkStore({ dir, fs, now = Date.now, newId = () => `bk_${crypto.randomUUID()}`, onChange = () => {} }) {
  const file = path.join(dir, FILE_NAME);
  const records = new Map();

  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && Array.isArray(data.records)) {
      for (const raw of data.records.slice(0, MAX_RECORDS * 2)) {
        const record = cleanRecord(raw);
        if (record) records.set(record.id, newerRecord(records.get(record.id), record));
      }
    }
  } catch { /* no file yet, or a damaged one: start empty */ }
  // Tombstones older than 180 days go; so does a record whose parent is gone for good.
  for (const [id, record] of records) if (record.deleted && now() - record.updatedAt > TOMBSTONE_MS) records.delete(id);

  function save() {
    const temp = `${file}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, records: [...records.values()] }), { mode: 0o600 });
      fs.renameSync(temp, file); // atomic: a crash never leaves half a file
      return true;
    } catch { return false; } // the list stays in memory; the next change writes it again
  }
  const changed = () => { save(); onChange(); };

  const isLiveFolder = id => isRoot(id) || (records.has(id) && records.get(id).kind === 'folder' && !records.get(id).deleted);
  const live = record => Boolean(record) && !record.deleted;
  const siblings = parentId => [...records.values()].filter(record => live(record) && record.parentId === parentId).sort(bySiblingOrder);

  // The number for a record that goes at `index` among `others` (the siblings without the moved record).
  function positionAt(others, index) {
    const at = Number.isInteger(index) ? Math.max(0, Math.min(others.length, index)) : others.length;
    const before = others[at - 1];
    const after = others[at];
    if (!before && !after) return STEP;
    if (!before) return after.position - STEP;
    if (!after) return before.position + STEP;
    return (before.position + after.position) / 2;
  }

  const view = record => (record ? { ...record } : null);

  function ancestorsInclude(id, ancestorId) {
    let current = id;
    for (let depth = 0; current && depth < 1000; depth++) {
      if (current === ancestorId) return true;
      const record = records.get(current);
      current = record ? record.parentId : null;
    }
    return false;
  }

  function add({ title = '', url, parentId = BAR, index = null } = {}) {
    const clean = bookmarkableUrl(url);
    if (!clean || !isLiveFolder(parentId) || records.size >= MAX_RECORDS) return null;
    const stamp = now();
    const record = {
      id: newId(), kind: 'bookmark', parentId, position: positionAt(siblings(parentId), index),
      title: cleanTitle(title) || clean, url: clean, addedAt: stamp, updatedAt: stamp,
    };
    records.set(record.id, record);
    changed();
    return view(record);
  }

  function addFolder({ title = '', parentId = BAR, index = null } = {}) {
    if (!isLiveFolder(parentId) || records.size >= MAX_RECORDS) return null;
    const stamp = now();
    const record = {
      id: newId(), kind: 'folder', parentId, position: positionAt(siblings(parentId), index),
      title: cleanTitle(title) || 'New folder', addedAt: stamp, updatedAt: stamp,
    };
    records.set(record.id, record);
    changed();
    return view(record);
  }

  function update(id, patch = {}) {
    const record = records.get(id);
    if (!live(record)) return null;
    let touched = false;
    if (typeof patch.title === 'string') {
      const title = cleanTitle(patch.title) || (record.kind === 'bookmark' ? record.url : record.title);
      if (title !== record.title) { record.title = title; touched = true; }
    }
    if (record.kind === 'bookmark' && typeof patch.url === 'string') {
      const url = bookmarkableUrl(patch.url);
      if (!url) return null;
      if (url !== record.url) { record.url = url; touched = true; }
    }
    if (touched) { record.updatedAt = Math.max(now(), record.updatedAt + 1); changed(); }
    return view(record);
  }

  // Moves a record into a folder at a place (the end when `index` is left out). A folder cannot go into itself or into one of its own folders.
  function move(id, { parentId, index = null } = {}) {
    const record = records.get(id);
    if (!live(record) || !isLiveFolder(parentId) || ancestorsInclude(parentId, id)) return null;
    const others = siblings(parentId).filter(item => item.id !== id);
    record.parentId = parentId;
    record.position = positionAt(others, index);
    record.updatedAt = Math.max(now(), record.updatedAt + 1);
    changed();
    return view(record);
  }

  const descendantsOf = id => {
    const out = [];
    const visit = parent => { for (const child of siblings(parent)) { out.push(child.id); if (child.kind === 'folder') visit(child.id); } };
    visit(id);
    return out;
  };

  // Deletes a record (a folder with everything in it). Returns the ids that were deleted, for restore(); [] for an unknown id.
  function remove(id) {
    const record = records.get(id);
    if (!live(record)) return [];
    const ids = [id, ...(record.kind === 'folder' ? descendantsOf(id) : [])];
    const stamp = now();
    for (const each of ids) {
      const item = records.get(each);
      item.deleted = true;
      item.updatedAt = Math.max(stamp, item.updatedAt + 1);
    }
    changed();
    return ids;
  }

  // Brings back what remove() deleted. A record whose folder is gone goes to "Other bookmarks".
  function restore(ids) {
    let count = 0;
    const stamp = now();
    for (const id of Array.isArray(ids) ? ids : []) {
      const record = records.get(id);
      if (!record || !record.deleted) continue;
      delete record.deleted;
      record.updatedAt = Math.max(stamp, record.updatedAt + 1);
      count++;
    }
    for (const id of Array.isArray(ids) ? ids : []) {
      const record = records.get(id);
      if (live(record) && !isLiveFolder(record.parentId)) record.parentId = OTHER;
    }
    if (count) changed();
    return count;
  }

  const findByUrl = url => {
    const clean = bookmarkableUrl(url);
    return clean ? view([...records.values()].filter(record => live(record) && record.kind === 'bookmark' && record.url === clean).sort(bySiblingOrder)[0]) : null;
  };

  // The star: removes the bookmark of this address when there is one, else adds it to the bookmarks bar.
  function toggle({ url, title = '' } = {}) {
    const existing = findByUrl(url);
    if (existing) return { bookmarked: false, removed: remove(existing.id), bookmark: existing };
    const bookmark = add({ title, url, parentId: BAR });
    return bookmark ? { bookmarked: true, removed: [], bookmark } : { bookmarked: false, removed: [], bookmark: null };
  }

  // The whole tree, for the manager: [{ id, title, kind: 'folder', children: [...] }] with the two top folders first.
  function tree() {
    const build = parent => siblings(parent).map(record => (record.kind === 'folder' ? { ...record, children: build(record.id) } : { ...record }));
    return ROOTS.map(root => ({ id: root.id, kind: 'folder', title: root.title, root: true, children: build(root.id) }));
  }

  const children = parentId => (isLiveFolder(parentId) ? siblings(parentId).map(view) : []);
  const get = id => (isRoot(id) ? { ...ROOTS.find(root => root.id === id), kind: 'folder', root: true } : (live(records.get(id)) ? view(records.get(id)) : null));
  const all = () => [...records.values()].filter(live).sort(bySiblingOrder).map(view);

  // Bookmarks whose title or address contains every word of the text (case ignored), newest first.
  function search(text, limit = 50) {
    const words = String(text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return [...records.values()]
      .filter(record => live(record) && record.kind === 'bookmark' && words.every(word => record.title.toLowerCase().includes(word) || record.url.toLowerCase().includes(word)))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(1, Math.min(200, limit)))
      .map(view);
  }

  // A bulk add (the Chrome import, import-chrome.js). `nodes` are { kind: 'folder', title, addedAt, children } or { kind: 'bookmark', title, url, addedAt }.
  // A folder with the same title in the same place is reused; the same address in the same folder is skipped. The ids come from the place and the
  // address (or name), so two engines that import the same Chrome profile end up with one copy after the sync. One write of the file at the end.
  function importTree(parentId, nodes) {
    const summary = { added: 0, folders: 0, duplicates: 0, unsupported: 0, full: 0 };
    if (!isLiveFolder(parentId)) return summary;
    const kids = new Map(); // parent id -> { urls, folders: title -> id, last: the largest position }
    const groupOf = id => {
      if (!kids.has(id)) kids.set(id, { urls: new Set(), folders: new Map(), last: 0 });
      return kids.get(id);
    };
    const note = record => {
      const group = groupOf(record.parentId);
      if (record.kind === 'folder') { if (!group.folders.has(record.title)) group.folders.set(record.title, record.id); } else group.urls.add(record.url);
      group.last = Math.max(group.last, record.position);
    };
    for (const record of records.values()) if (live(record)) note(record);
    // The stable id, unless a live record holds it (moved or renamed since): then a new one. A tombstone of it is brought back.
    const idFor = (...parts) => {
      const id = `bk_c${crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32)}`;
      return live(records.get(id)) ? newId() : id;
    };
    const put = fields => {
      const old = records.get(fields.id);
      if (!old && records.size >= MAX_RECORDS) { summary.full++; return null; }
      const record = cleanRecord({ ...fields, position: groupOf(fields.parentId).last + STEP, updatedAt: Math.max(now(), old ? old.updatedAt + 1 : 0) });
      records.set(record.id, record);
      note(record);
      return record;
    };
    const walk = (into, list, depth) => {
      for (const node of Array.isArray(list) ? list : []) {
        if (!node || depth > 100) continue;
        if (node.kind === 'folder') {
          const title = cleanTitle(node.title) || 'New folder';
          let folderId = groupOf(into).folders.get(title);
          if (!folderId) {
            const made = put({ id: idFor(into, 'folder', title), kind: 'folder', parentId: into, title, addedAt: node.addedAt });
            if (!made) continue;
            summary.folders++;
            folderId = made.id;
          }
          walk(folderId, node.children, depth + 1);
          continue;
        }
        const url = bookmarkableUrl(node.url);
        if (!url) { summary.unsupported++; continue; }
        if (groupOf(into).urls.has(url)) { summary.duplicates++; continue; }
        if (put({ id: idFor(into, 'bookmark', url), kind: 'bookmark', parentId: into, title: cleanTitle(node.title) || url, url, addedAt: node.addedAt })) summary.added++;
      }
    };
    walk(parentId, nodes, 0);
    if (summary.added || summary.folders) changed();
    return summary;
  }

  // Two engines that each moved a folder into the other would leave a circle no top folder reaches: the member with the smallest id goes to
  // "Other bookmarks" (the same choice on every engine).
  function breakCircles() {
    for (const start of records.values()) {
      if (!live(start) || start.kind !== 'folder') continue;
      const seen = [];
      let current = start;
      while (current && !seen.includes(current)) { seen.push(current); current = records.get(current.parentId); }
      if (!current) continue;
      const circle = seen.slice(seen.indexOf(current));
      circle.reduce((a, b) => (a.id < b.id ? a : b)).parentId = OTHER;
    }
  }

  // For the sync: every record (tombstones included), and the merge of records from another engine. Returns how many records changed here.
  const exportRecords = () => [...records.values()].map(view);
  function merge(remote) {
    let count = 0;
    for (const raw of Array.isArray(remote) ? remote : []) {
      const incoming = cleanRecord(raw);
      if (!incoming) continue;
      const current = records.get(incoming.id);
      const winner = newerRecord(current, incoming);
      if (winner !== current) { records.set(incoming.id, winner); count++; }
    }
    breakCircles();
    // A record whose folder is gone for good (deleted or never seen) goes to "Other bookmarks" rather than vanishing.
    for (const record of records.values()) if (live(record) && !isLiveFolder(record.parentId)) record.parentId = OTHER;
    if (count) changed();
    return count;
  }

  return { file, add, addFolder, update, move, remove, restore, toggle, findByUrl, get, children, tree, all, search, importTree, exportRecords, merge, isRoot, ROOTS };
}

module.exports = { FILE_NAME, BAR, OTHER, ROOTS, TOMBSTONE_MS, bookmarkableUrl, cleanRecord, newerRecord, createBookmarkStore };
