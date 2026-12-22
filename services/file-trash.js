// The editor's trash ("Trash" in docs/design/file-editor-api.md): a deletion that can be taken back. One folder per item under
// <data home>/trash/<id>/ with `item` (the file or folder) and `record.json` ({ id, root, path, type, size, at }). An item goes back only to the
// working directory it came from, is kept 7 days, and the oldest leave when the trash would pass its size limit. Symbolic links are never followed:
// a folder that holds some is moved with the links themselves.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { failure } = require('./file-content');
const { taskRoot, relativePath, resolvePath, mapFsError } = require('./task-files');
const dataHome = require('../lib/data-home');

const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ITEM_BYTES = 200 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const MAX_ITEM_ENTRIES = 20_000;
const ID = /^[0-9a-f]{32}$/;

// Size and number of entries of a file or folder, links not followed. Stops as soon as a limit is passed.
function measure(absolute, { maxBytes, maxEntries }) {
  let bytes = 0;
  let entries = 0;
  let special = false;
  const pending = [absolute];
  while (pending.length) {
    const current = pending.pop();
    const stat = fs.lstatSync(current);
    entries += 1;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(current)) pending.push(path.join(current, name));
    } else if (stat.isFile()) bytes += stat.size;
    else if (!stat.isSymbolicLink()) special = true;
    if (bytes > maxBytes || entries + pending.length > maxEntries) return { bytes, entries, over: true, special };
  }
  return { bytes, entries, over: false, special };
}

// A copy for a move to another disk: files, folders and the links themselves, with their modes and (as root) their owners.
function copyTree(from, to) {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
  else if (stat.isDirectory()) {
    fs.mkdirSync(to, { mode: 0o700 });
    for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
    fs.chmodSync(to, stat.mode & 0o7777);
  } else if (stat.isFile()) {
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(to, stat.mode & 0o7777);
    fs.utimesSync(to, stat.atime, stat.mtime);
  } else throw failure('FILE_UNSUPPORTED', 415);
  if (typeof process.getuid === 'function' && process.getuid() === 0) fs.lchownSync(to, stat.uid, stat.gid);
}

// Whether `file` is `folder` or is inside it.
function holds(folder, file) {
  const relative = path.relative(folder, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function createTrash({
  dir = () => path.join(dataHome.paths().root, 'trash'), now = () => Date.now(), rename = fs.renameSync,
  maxItemBytes = MAX_ITEM_BYTES, maxTotalBytes = MAX_TOTAL_BYTES, maxItemEntries = MAX_ITEM_ENTRIES, keepMs = KEEP_MS,
} = {}) {
  const drop = folder => fs.rmSync(folder, { recursive: true, force: true });

  // The items that are still kept, oldest first. Folders without a usable record, and expired ones, are removed.
  function prune(root) {
    let names;
    try { names = fs.readdirSync(root); } catch { return []; }
    const kept = [];
    for (const name of names) {
      if (!ID.test(name)) continue;
      const folder = path.join(root, name);
      let record = null;
      try { record = JSON.parse(fs.readFileSync(path.join(folder, 'record.json'), 'utf8')); } catch { /* broken */ }
      if (record && record.id === name && now() - record.at < keepMs) kept.push(record);
      // A record without a readable form is left for a week too: the item may be a person's only copy.
      else if (record || now() - fs.lstatSync(folder).mtimeMs >= keepMs) drop(folder);
    }
    return kept.sort((a, b) => a.at - b.at);
  }

  // Moves `from` to `to`; across disks it copies, then removes the original.
  function move(from, to) {
    try { rename(from, to); return; }
    catch (error) { if (error.code !== 'EXDEV') throw error; }
    try { copyTree(from, to); }
    catch (error) { drop(to); throw error; }
    drop(from);
  }

  function put(task, value) {
    const target = resolvePath(task, value);
    const { stat, absolute, relative, root } = target;
    if (!stat.isFile() && !stat.isDirectory()) throw failure('FILE_UNSUPPORTED', 415);
    const trashRoot = dir();
    try { fs.mkdirSync(trashRoot, { recursive: true, mode: 0o700 }); }
    catch (error) { throw mapFsError(error); }
    // The trash itself (or a folder that holds it) cannot go into the trash.
    const [item, bin] = [fs.realpathSync(absolute), fs.realpathSync(trashRoot)];
    if (holds(item, bin) || holds(bin, item)) throw failure('FILE_PATH_INVALID', 400);
    try {
      const size = measure(absolute, { maxBytes: maxItemBytes, maxEntries: maxItemEntries });
      if (size.over) throw failure('TRASH_TOO_LARGE', 413);
      const kept = prune(trashRoot);
      let total = kept.reduce((sum, record) => sum + record.size, 0);
      while (kept.length && total + size.bytes > maxTotalBytes) {
        const oldest = kept.shift();
        total -= oldest.size;
        drop(path.join(trashRoot, oldest.id));
      }
      const id = crypto.randomBytes(16).toString('hex');
      const folder = path.join(trashRoot, id);
      fs.mkdirSync(folder, { mode: 0o700 });
      const record = { id, root, path: relative, type: stat.isDirectory() ? 'dir' : 'file', size: size.bytes, at: now() };
      try {
        fs.writeFileSync(path.join(folder, 'record.json'), JSON.stringify(record), { mode: 0o600 });
        const again = resolvePath(task, value);
        if (again.stat.dev !== stat.dev || again.stat.ino !== stat.ino) throw failure('FILE_PATH_CHANGED', 409);
        move(absolute, path.join(folder, 'item'));
      } catch (error) {
        // The record goes only when the item is still where it was.
        if (fs.existsSync(absolute)) drop(folder);
        throw error;
      }
      return { success: true, trash_id: id };
    } catch (error) { throw mapFsError(error); }
  }

  function restore(task, id) {
    if (typeof id !== 'string' || !ID.test(id)) throw failure('TRASH_NOT_FOUND', 404);
    const root = taskRoot(task);
    const trashRoot = dir();
    const record = prune(trashRoot).find(entry => entry.id === id);
    if (!record || record.root !== root) throw failure('TRASH_NOT_FOUND', 404);
    const folder = path.join(trashRoot, id);
    const item = path.join(folder, 'item');
    try {
      const relative = relativePath(record.path);
      const parts = relative.split('/');
      // The folders above it are made again when they are gone.
      for (let i = 1; i < parts.length; i += 1) {
        const above = resolvePath(task, parts.slice(0, i).join('/'), { allowMissingLeaf: true });
        if (!above.stat) fs.mkdirSync(above.absolute);
        else if (!above.stat.isDirectory()) throw failure('FILE_EXISTS', 409);
      }
      const destination = resolvePath(task, relative, { allowMissingLeaf: true });
      if (destination.stat) throw failure('FILE_EXISTS', 409);
      if (record.type === 'file') {
        // `link` never replaces a file; a disk without hard links, or another disk, falls back to a move.
        let linked = false;
        try { fs.linkSync(item, destination.absolute); linked = true; }
        catch (error) { if (error.code === 'EEXIST') throw error; }
        if (!linked) move(item, destination.absolute);
      } else move(item, destination.absolute);
      drop(folder);
      return { path: relative };
    } catch (error) { throw mapFsError(error); }
  }

  return { put, restore };
}

const shared = createTrash();

module.exports = { KEEP_MS, MAX_ITEM_BYTES, MAX_TOTAL_BYTES, MAX_ITEM_ENTRIES, createTrash, put: shared.put, restore: shared.restore };
