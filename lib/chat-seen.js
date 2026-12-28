'use strict';
// Until when a page showed each Claude chat session ("The snapshot" in docs/design/claude-chat.md): `seen_at` of the snapshot, the same for every
// device. It is fed by the presence reports of the pages (reportChatPresence of routes/terminal.js). A visit goes from the first "visible" of any page
// to the moment the last one takes it back, or to its last report when it lapses. Kept per session: { prior (the end of the visit before), start,
// last (the newest report), left (the last page took it back) }, written through `write` so it holds over a restart.
const { STALE_MS } = require('./terminal-presence');

const CONTINUE_MS = 10_000; // a visit that begins this soon after the last ended is the same one; so long after its end a session still counts as shown
const OPENING_MS = 30_000;  // a visit's own start must not move `seen_at`: for this long the end of the visit before it is given
const MAX_SESSIONS = 500;   // sessions whose pages are held in memory

function createChatSeen({ read, write, now = Date.now }) {
  const pages = new Map(); // "task:terminal" -> Map(page -> its last "visible")
  const keyOf = (taskId, terminalId) => `${Number(taskId)}:${terminalId}`;
  const shows = (record, at) => Boolean(record) && !record.left && at - record.last <= STALE_MS;

  function report(taskId, terminalId, client, visible) {
    const at = now();
    const key = keyOf(taskId, terminalId);
    let record = read(taskId, terminalId);
    const showing = shows(record, at);
    const own = pages.get(key) || new Map();
    for (const [name, heard] of own) if (at - heard > STALE_MS) own.delete(name);
    if (visible) {
      own.set(client, at);
      pages.delete(key); // re-inserted last, so the oldest key is the first one
      pages.set(key, own);
      if (pages.size > MAX_SESSIONS) pages.delete(pages.keys().next().value);
      if (!showing) {
        record = record && at - record.last < CONTINUE_MS ? record : { prior: record ? record.last : null, start: at };
      }
      write(taskId, terminalId, { prior: record.prior, start: record.start, last: at, left: false });
      return;
    }
    own.delete(client);
    if (own.size) return; // another page still shows it
    pages.delete(key);
    if (showing) write(taskId, terminalId, { ...record, last: at, left: true });
  }

  // The time (ms) until which a page showed the session, or null: never, or a page shows it now or did a moment ago. In the first OPENING_MS of a
  // visit: the end of the visit before it.
  function seenAt(taskId, terminalId) {
    const record = read(taskId, terminalId);
    if (!record) return null;
    const at = now();
    if (shows(record, at)) return at - record.start < OPENING_MS ? record.prior : null;
    return at - record.last < CONTINUE_MS ? null : record.last;
  }

  const forget = (taskId, terminalId) => { pages.delete(keyOf(taskId, terminalId)); };

  return { report, seenAt, forget };
}

module.exports = { createChatSeen, CONTINUE_MS, OPENING_MS };
