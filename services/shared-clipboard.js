'use strict';
// The shared clipboard of this engine ("Shared clipboard" in docs/design/shared-clipboard.md): the history (services/clipboard-store.js), the Mac
// watcher (services/clipboard-watcher.js) with its echo suppression, and the rule of what is written to this Mac's clipboard. The watcher runs while
// the app `clipboard` is on and the device switch "Share this device's clipboard" is on.
const path = require('node:path');
const fs = require('node:fs');
const { readState, writeState, isPlainObject } = require('./settings-sync-store');
const { createClipboardStore, ClipboardError, sha256 } = require('./clipboard-store');

// Device scope: it describes this computer, so that one machine can be paused without turning the app off everywhere.
const DEVICE_KEY = 'clipboard_device_v1';
const ECHO_MS = 10_000;
const FRESH_MS = 10 * 60 * 1000;
const TICK_MS = 5_000;
const SWEEP_MS = 60 * 60 * 1000;
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/tiff': 'tiff' };

// options: db, store, watcherFor(onChange) -> watcher, enabled(), identity() -> { instance_id, name }, now().
// `event()` wakes the Android app (the engine event `clipboard`): a new entry, or the app turned on or off.
function createSharedClipboard({ db, store, watcherFor, enabled, identity, now = Date.now, tickMs = TICK_MS, event = () => {}, log = message => console.warn(message) }) {
  let written = { hash: '', at: 0, created: 0 };
  let lastLocalAt = 0;
  let live = false; // on and shared, as the last tick saw it (asked often, so without a query)
  let quiet = false;
  let current = null; // the id of the entry on this Mac's clipboard now, as far as this engine knows
  const arrived = new Set();
  const currentListeners = new Set();
  const setCurrent = id => {
    if (current === id) return;
    current = id;
    for (const listener of currentListeners) { try { listener(id); } catch (error) { log(`Clipboard: ${error.message}`); } }
  };
  const share = () => { const value = readState(db, DEVICE_KEY); return !(isPlainObject(value) && value.share === false); };
  const active = () => Boolean(enabled()) && share();
  const self = () => { const me = identity(); return { kind: 'engine', id: me.instance_id, name: me.name }; };

  // A change of this Mac's clipboard.
  function onCopy(message) {
    if (!active()) return;
    const input = message.kind === 'image' ? { kind: 'image', data: fs.readFileSync(message.path) } : { kind: 'text', text: message.text };
    const hash = input.kind === 'text' ? sha256(Buffer.from(`text\0${input.text}`)) : sha256(input.data);
    if (hash === written.hash && now() - written.at < ECHO_MS) return; // what the sync has just written
    lastLocalAt = now();
    try { setCurrent(store.add(input, self()).row.id); } catch (error) {
      if (!(error instanceof ClipboardError)) throw error;
      setCurrent(null); // copied, but not an entry of the history
    }
  }
  const watcher = watcherFor(onCopy);

  const contentOf = row => (row.kind === 'image' ? { kind: 'image', path: store.blobPath(row.blob), mime: row.mime } : { kind: 'text', text: row.text });
  // Writes the newest of the arrived rows to this Mac's clipboard, when it was made elsewhere, is fresh and is newer than what was copied or written here.
  function apply(rows) {
    if (!active()) return null;
    const me = identity().instance_id;
    const candidates = rows.filter(row => !row.deleted && !(row.source_kind === 'engine' && row.source_id === me)
      && now() - row.created_at < FRESH_MS && row.created_at > lastLocalAt && row.created_at > written.created);
    const row = candidates.sort((a, b) => b.created_at - a.created_at)[0];
    if (!row) return null;
    if (!watcher.write(contentOf(row))) return null;
    written = { hash: row.hash, at: now(), created: row.created_at };
    setCurrent(row.id);
    if (!quiet) for (const listener of arrived) { try { listener(row); } catch (error) { log(`Clipboard: ${error.message}`); } }
    return row;
  }
  // An entry that a person on this Mac adds (its own page, `tcli clip set`): written like any other, but not told to onArrived.
  function quietly(work) {
    quiet = true;
    try { return work(); } finally { quiet = false; }
  }
  // Puts an entry on this Mac's clipboard again (a click on the bubble at the edge line), whatever was copied since. Resolves when it is there.
  async function rewrite(id) {
    if (!active()) throw new ClipboardError('CLIPBOARD_OFF', 'The app Shared clipboard is off', 409);
    const row = store.get(id);
    if (!row || row.deleted) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such entry', 404);
    if (!await watcher.put(contentOf(row))) throw new ClipboardError('CLIPBOARD_NOT_WRITTEN', 'The clipboard could not be written', 503);
    written = { hash: row.hash, at: now(), created: Math.max(written.created, row.created_at) };
    setCurrent(row.id);
  }
  // A new entry made through this engine's API (page, phone, tcli) is written here too; rows of a peer are written by the sync's announce.
  const unsubscribe = store.onChange(({ local, rows, pins }) => {
    if (pins) return; // a pin is not new content
    const me = identity().instance_id;
    const fresh = local ? rows.filter(row => !(row.source_kind === 'engine' && row.source_id === me) && row.updated_at === row.created_at) : rows.filter(row => !row.pinOnly);
    if (fresh.length) apply(fresh);
    // The phone takes what was made on this computer too.
    if (enabled() && rows.some(row => !row.pinOnly && !row.deleted && row.updated_at === row.created_at && now() - row.created_at < FRESH_MS)) event();
  });
  let lastEnabled = null;

  let timer = null;
  let sweptAt = 0;
  function tick() {
    const on = Boolean(enabled());
    if (lastEnabled !== null && on !== lastEnabled) event();
    lastEnabled = on;
    live = on && share();
    if (live) void watcher.start(); else { watcher.stop(); setCurrent(null); } // copies are not seen while it does not watch
    if (now() - sweptAt > SWEEP_MS) { sweptAt = now(); try { store.sweep(); } catch (error) { log(`Clipboard: ${error.message}`); } }
  }
  function start() {
    if (timer) return;
    tick();
    timer = setInterval(tick, tickMs);
    if (timer.unref) timer.unref();
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    live = false;
    watcher.stop();
  }
  function setShare(value) {
    if (typeof value !== 'boolean') throw new ClipboardError('VALIDATION_FAILED', 'share must be true or false');
    writeState(db, DEVICE_KEY, value ? null : { share: false });
    if (timer) tick();
    return value;
  }
  function device() {
    const on = Boolean(enabled());
    const state = !on ? (watcher.state === 'unsupported' ? 'unsupported' : 'off') : !share() && watcher.state !== 'unsupported' ? 'paused' : watcher.state;
    return { share: share(), state, error: state === 'error' ? watcher.error : '' };
  }

  // Tells about each entry of another device at the moment it is written to this Mac's clipboard: the row. -> unsubscribe.
  const onArrived = listener => { arrived.add(listener); return () => arrived.delete(listener); };

  // The entry on this Mac's clipboard now (the last one copied here or written by the engine), while it is still a live entry; else null.
  const currentId = () => { const row = current ? store.get(current) : null; return row && !row.deleted ? current : null; };
  const onCurrent = listener => { currentListeners.add(listener); return () => currentListeners.delete(listener); };

  return { live: () => live, onArrived, current: currentId, onCurrent, quietly, rewrite, store, enabled: () => Boolean(enabled()), device, setShare, start, stop, tick, apply, onCopy, close: () => { stop(); unsubscribe(); } };
}

let shared = null;
function getSharedClipboard() {
  if (shared) return shared;
  const dataHome = require('../lib/data-home');
  const db = require('../db');
  const dir = path.join(dataHome.paths().root, 'clipboard');
  const identity = () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; };
  const { createClipboardWatcher, buildHelper } = require('./clipboard-watcher');
  const store = createClipboardStore({ db, dir, selfId: () => identity().instance_id, undo: require('./undo-deletes').getUndoDeletes() });
  shared = createSharedClipboard({
    db, store, identity,
    event: () => { require('./engine-events').emit('clipboard'); },
    enabled: () => !dataHome.runningTests() && require('./apps-enabled').isOn(db, 'clipboard'),
    watcherFor: onChange => createClipboardWatcher({ tempDir: path.join(dir, 'tmp'), build: () => buildHelper({ binDir: path.join(dir, 'bin') }), onChange }),
  });
  return shared;
}
const setSharedClipboard = value => { shared = value; };

module.exports = { createSharedClipboard, getSharedClipboard, setSharedClipboard, DEVICE_KEY, FRESH_MS, ECHO_MS, EXTENSIONS };
