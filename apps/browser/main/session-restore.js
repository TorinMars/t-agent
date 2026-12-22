'use strict';
// The pure logic behind "restore the tabs after a restart" and "reopen a closed tab" (item 1.2, "Phase 1 in detail" in docs/design/browser-app.md).
// No Electron import: the file system and the timers are handed in, so test/browser-app-tabs.test.js runs it everywhere.
//   ClosedTabStack  the last closed tabs (25), newest first out, like Chrome and min's tabRestore.js
//   resolveReopen   where a reopened tab goes: its old window at its old place when that window still exists, else the front window
//   buildSnapshot / parseSnapshot   the session file's content (version 1) and its strict reading
//   boundsOnScreen  a saved window position is used only when it still lands on a display
//   SessionStore    the file itself: a crash-safe write (a temporary file, fsync, rename; the previous file is kept as .bak) and a forgiving read
//   createSaver     a debounced "save soon" in front of the store
const path = require('node:path');
const { isAllowedUrl, isInternalPage, ABOUT_BLANK } = require('./tab-model');

const CLOSED_TAB_LIMIT = 25;
const SESSION_VERSION = 1;
const MAX_WINDOWS = 64;
const MAX_TABS_PER_WINDOW = 500;
const MAX_URL_LENGTH = 8192;
const MAX_TITLE_LENGTH = 512;

// A closed tab is remembered when it showed a page (a blank tab is not worth bringing back).
function closedEntry(input) {
  if (!input || typeof input.url !== 'string') return null;
  if (input.url === ABOUT_BLANK || input.url.length > MAX_URL_LENGTH || !(isAllowedUrl(input.url) || isInternalPage(input.url))) return null;
  return {
    url: input.url,
    title: typeof input.title === 'string' ? input.title.slice(0, MAX_TITLE_LENGTH) : '',
    windowId: Number.isInteger(input.windowId) ? input.windowId : null,
    index: Number.isInteger(input.index) && input.index >= 0 ? input.index : null,
    ...(input.pinned === true ? { pinned: true } : {}),
  };
}

class ClosedTabStack {
  constructor(limit = CLOSED_TAB_LIMIT) {
    this.limit = limit;
    this.entries = [];
  }

  get size() { return this.entries.length; }

  // Returns true when the tab was remembered. The oldest entry falls off at the limit.
  push(input) {
    const entry = closedEntry(input);
    if (!entry) return false;
    this.entries.push(entry);
    while (this.entries.length > this.limit) this.entries.shift();
    return true;
  }

  peek() { return this.entries.length ? { ...this.entries[this.entries.length - 1] } : null; }

  pop() { return this.entries.length ? this.entries.pop() : null; }
}

// Where a popped entry goes. `windowIds` are the open windows, `focusedId` the one in front (or null).
//   { windowId, index }  that window, at that place (index null = at the end)
//   { windowId: null }   no window is open: the caller makes a new one
function resolveReopen(entry, { windowIds = [], focusedId = null } = {}) {
  if (!entry) return null;
  if (entry.windowId != null && windowIds.includes(entry.windowId)) return { windowId: entry.windowId, index: entry.index };
  if (focusedId != null && windowIds.includes(focusedId)) return { windowId: focusedId, index: null };
  if (windowIds.length) return { windowId: windowIds[windowIds.length - 1], index: null };
  return { windowId: null, index: null };
}

const isInt = value => Number.isInteger(value) && Math.abs(value) < 1e6;

function cleanBounds(bounds) {
  if (!bounds || !isInt(bounds.x) || !isInt(bounds.y) || !isInt(bounds.width) || !isInt(bounds.height)) return null;
  if (bounds.width < 100 || bounds.height < 100) return null;
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

function cleanTab(tab) {
  if (!tab || typeof tab.url !== 'string' || tab.url.length > MAX_URL_LENGTH || !(isAllowedUrl(tab.url) || isInternalPage(tab.url))) return null;
  return { url: tab.url, title: typeof tab.title === 'string' ? tab.title.slice(0, MAX_TITLE_LENGTH) : '', ...(tab.pinned === true ? { pinned: true } : {}) };
}

function cleanWindow(entry) {
  if (!entry || !Array.isArray(entry.tabs)) return null;
  const tabs = [];
  const wanted = Number.isInteger(entry.activeIndex) ? entry.activeIndex : 0;
  let activeIndex = -1; // the place of the active tab among the tabs that were kept
  entry.tabs.slice(0, MAX_TABS_PER_WINDOW).forEach((tab, index) => {
    const clean = cleanTab(tab);
    if (!clean) return;
    if (index === wanted) activeIndex = tabs.length;
    tabs.push(clean);
  });
  if (!tabs.length) return null;
  if (activeIndex < 0 || activeIndex >= tabs.length) activeIndex = 0;
  return { bounds: cleanBounds(entry.bounds), activeIndex, tabs };
}

// The session file's content for the windows that are open now: [{ bounds, activeIndex, tabs: [{ url, title }] }], in the order they were
// opened, and the index of the window in front. Null when there is no window: the file of the last
// state with a window then stays, so quitting after the last window was closed still restores it.
function buildSnapshot({ windows = [], focusedIndex = 0 } = {}, now = () => new Date()) {
  const clean = windows.slice(0, MAX_WINDOWS).map(cleanWindow).filter(Boolean);
  if (!clean.length) return null;
  return {
    version: SESSION_VERSION,
    savedAt: now().toISOString(),
    focusedIndex: Number.isInteger(focusedIndex) && focusedIndex >= 0 && focusedIndex < clean.length ? focusedIndex : clean.length - 1,
    windows: clean,
  };
}

// Reads the text of a session file. Null for anything that is not a version-1 file with at least one usable window; usable parts of a
// partly damaged file are kept (a bad tab entry is dropped, a bad window position is ignored).
function parseSnapshot(text) {
  let data;
  try { data = JSON.parse(String(text)); } catch { return null; }
  if (!data || typeof data !== 'object' || data.version !== SESSION_VERSION || !Array.isArray(data.windows)) return null;
  const windows = data.windows.slice(0, MAX_WINDOWS).map(cleanWindow).filter(Boolean);
  if (!windows.length) return null;
  const focusedIndex = Number.isInteger(data.focusedIndex) && data.focusedIndex >= 0 && data.focusedIndex < windows.length ? data.focusedIndex : 0;
  return { version: SESSION_VERSION, savedAt: typeof data.savedAt === 'string' ? data.savedAt : '', focusedIndex, windows };
}

// A saved window is placed again only when at least `minVisible` px of it (both ways) lie on one of the displays' work areas
// ([{ x, y, width, height }]); otherwise the caller lets the system place it.
function boundsOnScreen(bounds, workAreas, minVisible = 80) {
  const clean = cleanBounds(bounds);
  if (!clean) return null;
  for (const area of workAreas || []) {
    const width = Math.min(clean.x + clean.width, area.x + area.width) - Math.max(clean.x, area.x);
    const height = Math.min(clean.y + clean.height, area.y + area.height) - Math.max(clean.y, area.y);
    if (width >= minVisible && height >= minVisible) return clean;
  }
  return null;
}

// The session file. `fs` is node's fs (or a stand-in with the same synchronous calls); every call that can fail is caught: a browser that
// cannot save its session must keep running.
//   save(snapshot)  writes <file>.tmp, flushes it to the disk, moves the old file to <file>.bak and renames the new one into place
//   load()          the snapshot of <file>, else of <file>.bak (a crash between the two renames), else null
class SessionStore {
  constructor({ fs, file }) {
    this.fs = fs;
    this.file = file;
    this.tmp = `${file}.tmp`;
    this.bak = `${file}.bak`;
  }

  save(snapshot) {
    if (!snapshot) return false;
    const { fs } = this;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const fd = fs.openSync(this.tmp, 'w', 0o600);
      try {
        fs.writeSync(fd, JSON.stringify(snapshot));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      try { fs.renameSync(this.file, this.bak); } catch { /* no file yet */ }
      fs.renameSync(this.tmp, this.file);
      return true;
    } catch {
      try { fs.rmSync(this.tmp, { force: true }); } catch { /* nothing to clean */ }
      return false;
    }
  }

  load() {
    for (const name of [this.file, this.bak]) {
      let text;
      try { text = this.fs.readFileSync(name, 'utf8'); } catch { continue; }
      const snapshot = parseSnapshot(text);
      if (snapshot) return snapshot;
    }
    return null;
  }
}

// schedule() writes after `delayMs` of quiet (a burst of events is one write); flush() writes at once (the app quits); stop() ends it for good
// (after stop, nothing is written: the windows that close during a quit must not overwrite the session).
//   collect()   the snapshot of the moment (buildSnapshot's result), called when the write happens
//   setTimer/clearTimer   injected for tests
function createSaver({ store, collect, delayMs = 400, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let stopped = false;
  const write = () => {
    timer = null;
    if (stopped) return false;
    return store.save(collect());
  };
  return {
    schedule() {
      if (stopped || timer !== null) return;
      timer = setTimer(write, delayMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    },
    flush() {
      if (timer !== null) { clearTimer(timer); timer = null; }
      return write();
    },
    stop() {
      stopped = true;
      if (timer !== null) { clearTimer(timer); timer = null; }
    },
    get pending() { return timer !== null; },
  };
}

module.exports = {
  CLOSED_TAB_LIMIT, SESSION_VERSION, ClosedTabStack, resolveReopen, buildSnapshot, parseSnapshot, boundsOnScreen, SessionStore, createSaver,
};
