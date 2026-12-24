'use strict';
// What the desktop window's edge line shows of the shared clipboard ("The bubble at the Mac's edge line" in docs/design/shared-clipboard.md): the last
// entry of another device that was written to this Mac's clipboard, handed to the window's held request (GET /api/attention/widget/clips,
// routes/attention-widget.js). In memory only, nothing is logged. The same request carries the settings card's "Open System Settings".
const PREVIEW_CHARS = 60;
const PREVIEW_ROOM = PREVIEW_CHARS * 8;

// The one line of a text, by the rules of the Android bubble (core/ClipBubble.kt preview): white space and control characters collapsed, at most
// PREVIEW_CHARS code points, cut only between two characters as a person sees them.
function clipPreview(text) {
  const flat = String(text).slice(0, PREVIEW_ROOM * 4).replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const line = flat.slice(0, PREVIEW_ROOM);
  let more = flat.length > line.length || String(text).length > PREVIEW_ROOM * 4;
  let out = '';
  let count = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line)) {
    count += [...segment].length;
    if (count > PREVIEW_CHARS) { more = true; break; }
    out += segment;
  }
  return more ? `${out.trimEnd()}\u2026` : out;
}

function createClipBubbles({ clipboard, now = Date.now }) {
  let seq = 0;
  let latest = null; // { seq, at, clip }
  let settingsSeq = 0; // when the settings card last asked the window for System Settings
  const waiting = new Set();
  const wake = () => { for (const done of [...waiting]) done(); };
  clipboard.onArrived(row => {
    const preview = row.kind === 'text' ? clipPreview(row.text) : '';
    if (row.kind === 'text' && !preview) return; // only white space: nothing to show
    seq += 1;
    latest = { seq, at: now(), clip: { id: row.id, kind: row.kind, preview, device: row.source_name || '', image: row.kind === 'image' ? clipboard.store.blobPath(row.blob) : null } };
    wake();
  });
  const active = () => clipboard.live();

  // Without `after` (the window starts, or the screen was locked) only the number to go on from.
  function answer(after) {
    const known = after === undefined ? seq : after;
    return {
      seq, active: active(),
      clip: latest && latest.seq > known ? { ...latest.clip, age_ms: Math.max(0, now() - latest.at) } : null,
      accessibility: settingsSeq > known,
    };
  }
  // Answers at once when there is something after `after`, else on the next entry or after `waitMs`. `onClose(fn)`: called when the window went away.
  function next(after, waitMs, onClose = () => {}) {
    if (after === undefined || after !== seq || !active() || !waitMs) return Promise.resolve(answer(after));
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); waiting.delete(done); resolve(answer(after)); };
      const timer = setTimeout(done, waitMs);
      waiting.add(done);
      onClose(done);
    });
  }
  function askAccessibility() { seq += 1; settingsSeq = seq; wake(); }

  return { active, appOn: () => clipboard.enabled(), next, askAccessibility, copy: id => clipboard.rewrite(id) };
}

let shared = null;
function getClipBubbles() {
  if (!shared) shared = createClipBubbles({ clipboard: require('./shared-clipboard').getSharedClipboard() });
  return shared;
}

module.exports = { createClipBubbles, getClipBubbles, clipPreview, PREVIEW_CHARS };
