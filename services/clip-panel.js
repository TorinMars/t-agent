'use strict';
// What the clipboard history panel of the Mac reads and does ("The API of the panel" in docs/design/shared-clipboard.md): the rows of its list, the
// preview, the held request that tells an open panel of a change, and its actions. The routes are routes/clip-panel.js (the desktop window's
// credential). Nothing of the content is logged.
const { ClipboardError } = require('./clipboard-store');
const { undoJson } = require('./undo-deletes');

const ROW_CHARS = 1000; // the start of a text in a row
const TAIL_CHARS = 200; // and its end, for the cut in the middle
const SNIPPET_BEFORE = 60;
const SNIPPET_CHARS = 200;
const SNIPPET_FROM = 200; // a match that starts earlier is seen in the row as it is
const PREVIEW_CHARS = 10_000;

// The first `limit` characters (UTF-16 units) of a text, never half of a surrogate pair; `end`: the last ones.
function head(text, limit) {
  const cut = text.slice(0, limit);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}
function tail(text, limit) {
  const cut = text.slice(-limit);
  return /^[\udc00-\udfff]/.test(cut) ? cut.slice(1) : cut;
}
// The text around the first match, when a row that shows the start of the text would not have it.
function snippetOf(text, needle) {
  if (!needle) return '';
  const at = text.toLowerCase().indexOf(needle);
  if (at < SNIPPET_FROM) return '';
  const from = at - SNIPPET_BEFORE;
  return head(text.slice(from).replace(/^[\udc00-\udfff]/, ''), SNIPPET_CHARS);
}

function createClipPanel({ clipboard }) {
  const { store } = clipboard;
  const state = () => { const device = clipboard.device(); return { enabled: clipboard.enabled(), share: device.share, state: device.state }; };
  const requireOn = () => { if (!clipboard.enabled()) throw new ClipboardError('CLIPBOARD_OFF', 'The app Shared clipboard is off', 409); };
  const rowOf = (row, needle = '') => {
    const truncated = row.text.length > ROW_CHARS;
    return {
      id: row.id, kind: row.kind, text: truncated ? head(row.text, ROW_CHARS) : row.text, truncated, tail: truncated ? tail(row.text, TAIL_CHARS) : '',
      snippet: row.kind === 'text' ? snippetOf(row.text, needle) : '', pin: row.pin || '', pinned_at: row.pinned_at || 0, created_at: row.created_at, size: row.size,
      mime: row.mime, device: row.source_name || row.source_id, source_kind: row.source_kind, image: row.kind === 'image' ? store.blobPath(row.blob) : null,
    };
  };
  const liveRow = id => {
    requireOn();
    const row = store.get(id);
    if (!row || row.deleted) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such entry', 404);
    return row;
  };
  const pinRows = () => store.page({ limit: 1 }).pins.map(row => rowOf(row));

  function list({ q = '', before = 0, limit = 100 } = {}) {
    const base = { ...state(), seq: store.maxSeq(), current: clipboard.current() };
    if (!base.enabled) return { ...base, current: null, pins: [], entries: [], more: false, total: 0, matched: 0 };
    const found = store.page({ q, before, limit, textOnly: true });
    const needle = String(q || '').trim().toLowerCase();
    return { ...base, pins: found.pins.map(row => rowOf(row, needle)), entries: found.history.map(row => rowOf(row, needle)), more: found.more, total: found.total, matched: found.matched };
  }

  // One entry for the preview: at most PREVIEW_CHARS of its text, `truncated` when there is more, `chars` its whole length.
  function entry(id) {
    const row = liveRow(id);
    return { entry: { ...rowOf(row), text: head(row.text, PREVIEW_CHARS), truncated: row.text.length > PREVIEW_CHARS, tail: '' }, chars: row.text.length };
  }
  function image(id) {
    const row = liveRow(id);
    if (row.kind !== 'image' || !store.hasBlob(row.blob)) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such image', 404);
    return { mime: row.mime, bytes: store.readBlob(row.blob) };
  }

  const changes = () => ({ seq: store.maxSeq(), current: clipboard.current(), ...state() });
  // Answers at once when the history or the entry on the clipboard is not what the panel has, else on the next change or after `waitMs`.
  // `onClose(fn)`: called when the panel went away.
  function next({ after, current = null }, waitMs, onClose = () => {}) {
    const differs = () => after !== store.maxSeq() || (current || null) !== clipboard.current();
    if (after === undefined || differs() || !waitMs) return Promise.resolve(changes());
    return new Promise(resolve => {
      let timer = null;
      const off = [];
      const done = () => {
        clearTimeout(timer);
        while (off.length) off.pop()();
        resolve(changes());
      };
      const look = () => setImmediate(() => { if (off.length && differs()) done(); });
      off.push(store.onChange(look), clipboard.onCurrent(look));
      timer = setTimeout(done, waitMs);
      onClose(done);
    });
  }

  async function copy(id) {
    await clipboard.rewrite(id);
    return { ok: true, current: clipboard.current() };
  }
  function pin(id, pinned) {
    requireOn();
    return { entry: rowOf(store.setPin(id, pinned)), pins: pinRows() };
  }
  function remove(id) {
    requireOn();
    return { ok: true, undo: undoJson(store.remove(id)) };
  }
  function restore(id) {
    requireOn();
    return { entry: rowOf(store.restore(id)) };
  }
  function clearUnpinned() {
    requireOn();
    return { ok: true, removed: store.clearUnpinned() };
  }

  return { list, entry, image, next, copy, pin, remove, restore, clearUnpinned };
}

let shared = null;
function getClipPanel() {
  if (!shared) shared = createClipPanel({ clipboard: require('./shared-clipboard').getSharedClipboard() });
  return shared;
}

module.exports = { createClipPanel, getClipPanel, ROW_CHARS, TAIL_CHARS, PREVIEW_CHARS };
