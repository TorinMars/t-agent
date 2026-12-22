'use strict';
// Downloads of T-Agent Browser (item 1.5). Two parts, both testable without Electron:
//   DownloadList     the persistent list: `downloads.json` in the app's userData folder, newest first, written atomically; a download that was
//                    still running when the app quit comes back as "interrupted".
//   watchDownloads   connects Electron's `session.on('will-download')` to the list: every download is saved without asking, into the
//                    Downloads folder with a name that does not replace a file ("name (1).ext"), and the list follows its progress. Everything
//                    Electron gives it (the session, the shell, notifications) is injected.
// Pause, resume, cancel and "retry" (a new download of the same address) work on the running items kept here. A finished download that ends
// while the person is looking at something else raises a Mac notification and the Dock's download bounce; a click on it shows the file.
// "Downloads" in docs/design/browser-app-data.md.
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'downloads.json';
const MAX_ENTRIES = 1000;
const STATES = Object.freeze(['progressing', 'paused', 'completed', 'cancelled', 'interrupted']);
const RUNNING = new Set(['progressing', 'paused']);

// A file name that is safe to create in the Downloads folder: no folders, no control characters, not empty, not hidden-only, not too long.
function safeName(name) {
  let text = path.basename(String(name ?? '')).replace(/[\u0000-\u001f\u007f/\\:]/g, '_').trim();
  text = text.replace(/^\.+/, '').trim();
  if (!text) text = 'download';
  if (text.length > 200) {
    const ext = path.extname(text).slice(0, 20);
    text = text.slice(0, 200 - ext.length) + ext;
  }
  return text;
}

// The first free path: dir/name, then dir/name (1).ext, (2) ...
function uniquePath(dir, name, exists) {
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  let candidate = path.join(dir, name);
  for (let n = 1; exists(candidate) && n < 10000; n++) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}

function cleanEntry(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || typeof raw.url !== 'string') return null;
  const state = STATES.includes(raw.state) ? raw.state : 'interrupted';
  const num = value => (Number.isFinite(value) && value >= 0 ? value : 0);
  return {
    id: raw.id,
    url: raw.url.slice(0, 8192),
    filename: typeof raw.filename === 'string' ? raw.filename.slice(0, 255) : '',
    path: typeof raw.path === 'string' ? raw.path : '',
    mime: typeof raw.mime === 'string' ? raw.mime.slice(0, 200) : '',
    totalBytes: num(raw.totalBytes),
    receivedBytes: num(raw.receivedBytes),
    // A download that was running when the app quit cannot go on.
    state: RUNNING.has(state) ? 'interrupted' : state,
    startTime: num(raw.startTime),
    endTime: num(raw.endTime),
  };
}

// createDownloadList({ dir, fs, now, newId, onChange })
function createDownloadList({ dir, fs, now = Date.now, newId = () => `dl_${crypto.randomUUID()}`, onChange = () => {} }) {
  const file = path.join(dir, FILE_NAME);
  let entries = [];
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && Array.isArray(data.entries)) entries = data.entries.map(cleanEntry).filter(Boolean).slice(0, MAX_ENTRIES);
  } catch { /* no file yet, or a damaged one */ }

  function save() {
    const temp = `${file}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
      fs.renameSync(temp, file);
      return true;
    } catch { return false; }
  }
  const changed = (persist = true) => { if (persist) save(); onChange(); };

  const get = id => entries.find(entry => entry.id === id) || null;

  function add(fields) {
    const entry = cleanEntry({ id: newId(), state: 'progressing', startTime: now(), ...fields });
    entries.unshift({ ...entry, state: fields && STATES.includes(fields.state) ? fields.state : 'progressing' }); // a new entry may run
    if (entries.length > MAX_ENTRIES) {
      // the oldest finished entries go first
      for (let at = entries.length - 1; at >= 0 && entries.length > MAX_ENTRIES; at--) if (!RUNNING.has(entries[at].state)) entries.splice(at, 1);
    }
    changed();
    return { ...entries[0] };
  }

  // `persist: false` for the frequent progress updates (the file is written when the state changes).
  function update(id, patch, { persist = true } = {}) {
    const entry = get(id);
    if (!entry) return null;
    for (const field of ['filename', 'path', 'mime', 'totalBytes', 'receivedBytes', 'state', 'endTime']) {
      if (patch && field in patch) entry[field] = patch[field];
    }
    changed(persist);
    return { ...entry };
  }

  function remove(id) {
    const at = entries.findIndex(entry => entry.id === id);
    if (at < 0) return false;
    entries.splice(at, 1);
    changed();
    return true;
  }

  // Takes the finished entries out of the list (the files stay). Returns how many.
  function clearFinished() {
    const before = entries.length;
    entries = entries.filter(entry => RUNNING.has(entry.state));
    if (entries.length !== before) changed();
    return before - entries.length;
  }

  // The list for the page; `exists` (path => boolean) marks a finished download whose file is gone.
  const list = (exists = () => true) => entries.map(entry => ({ ...entry, missing: entry.state === 'completed' && Boolean(entry.path) && !exists(entry.path) }));

  return { file, add, update, remove, clearFinished, get: id => { const entry = get(id); return entry ? { ...entry } : null; }, list, flush: save };
}

// The files the person chose in "Save ... As" (context-menu.js): address -> path, used once by the download of that address.
const chosenPaths = new Map();

// watchDownloads({ session, list, folder, fs, shell, Notification, dock, shouldNotify, retry })
//   session       the profile's session (`on('will-download', ...)`, `downloadURL(url)`)
//   folder        () => the folder to save into (app.getPath('downloads'))
//   fs            existsSync is used to pick a free name
//   shell         { showItemInFolder(path) }
//   Notification  Electron's Notification class (or a fake); null for none
//   dock          app.dock or null: dock.downloadFinished(path) bounces the Dock's Downloads stack
//   shouldNotify  (webContents) => true when the person is not looking at the tab that started the download
// Returns { pause, resume, cancel, retry, showInFolder, running }.
function watchDownloads({ session, list, folder, fs, shell, Notification = null, dock = null, shouldNotify = () => false, throttleMs = 250, now = Date.now }) {
  const running = new Map(); // id -> the DownloadItem
  const lastProgress = new Map();

  session.on('will-download', (_event, item, webContents) => {
    const dir = folder();
    const name = safeName(item.getFilename());
    const asked = item.getURLChain?.()[0] || item.getURL();
    const target = chosenPaths.get(asked) || uniquePath(dir, name, candidate => fs.existsSync(candidate));
    chosenPaths.delete(asked);
    item.setSavePath(target); // a path set here means no save dialog
    const entry = list.add({ url: item.getURL(), filename: path.basename(target), path: target, mime: item.getMimeType(), totalBytes: Math.max(0, item.getTotalBytes()), receivedBytes: 0, state: 'progressing' });
    running.set(entry.id, item);

    item.on('updated', (_updateEvent, state) => {
      const stamp = now();
      const next = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      const current = list.get(entry.id);
      const stateChanged = !current || current.state !== next;
      if (!stateChanged && stamp - (lastProgress.get(entry.id) || 0) < throttleMs) return;
      lastProgress.set(entry.id, stamp);
      list.update(entry.id, { receivedBytes: item.getReceivedBytes(), totalBytes: Math.max(0, item.getTotalBytes()), state: next }, { persist: stateChanged });
    });

    item.once('done', (_doneEvent, state) => {
      running.delete(entry.id);
      lastProgress.delete(entry.id);
      const finished = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
      list.update(entry.id, { receivedBytes: finished === 'completed' ? Math.max(item.getReceivedBytes(), item.getTotalBytes()) : item.getReceivedBytes(), totalBytes: Math.max(0, item.getTotalBytes()), state: finished, endTime: now() });
      if (finished !== 'completed') return;
      if (dock && typeof dock.downloadFinished === 'function') { try { dock.downloadFinished(target); } catch { /* the Dock is a convenience */ } }
      if (Notification && Notification.isSupported() && shouldNotify(webContents)) {
        const note = new Notification({ title: 'Download complete', body: path.basename(target), silent: false });
        note.on('click', () => shell.showItemInFolder(target));
        note.show();
      }
    });
  });

  const onItem = (id, run) => { const item = running.get(id); if (!item) return false; run(item); return true; };
  return {
    pause: id => onItem(id, item => { if (!item.isPaused()) item.pause(); }),
    resume: id => onItem(id, item => { if (item.canResume()) item.resume(); }),
    cancel: id => onItem(id, item => item.cancel()),
    // A new download of the same address (after a cancel or an interruption, or when the file is gone). The old entry stays until it is removed.
    retry: id => {
      const entry = list.get(id);
      if (!entry || !/^https?:\/\//i.test(entry.url) || RUNNING.has(entry.state)) return false;
      session.downloadURL(entry.url);
      return true;
    },
    showInFolder: id => {
      const entry = list.get(id);
      if (!entry || !entry.path || !fs.existsSync(entry.path)) return false;
      shell.showItemInFolder(entry.path);
      return true;
    },
    running: () => [...running.keys()],
  };
}

module.exports = { chosenPaths, FILE_NAME, STATES, safeName, uniquePath, createDownloadList, watchDownloads };
