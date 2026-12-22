'use strict';
// The bounded event log of one chat session ("The event log" in docs/design/claude-chat.md): every event has a sequence number; the oldest are dropped
// past the limits. The numbers start at a time-based value, so a cursor of an earlier server process is always older than every event of this one.
const MAX_EVENTS = 5000;
const MAX_BYTES = 20 * 1024 * 1024;

function createEventLog({ now = Date.now, maxEvents = MAX_EVENTS, maxBytes = MAX_BYTES } = {}) {
  const base = now() * 1000; // before the first event
  let last = base;
  let first = base + 1;      // the oldest number that a replay can still start at
  let entries = [];          // { seq, text, size, delta: message id | null }
  let bytes = 0;

  const encode = event => {
    last += 1;
    const full = { seq: last, at: now(), ...event };
    return { full, text: JSON.stringify(full) };
  };
  const trim = () => {
    let drop = 0;
    while (entries.length - drop > 1 && (entries.length - drop > maxEvents || bytes > maxBytes)) bytes -= entries[drop++].size;
    if (drop) {
      first = entries[drop - 1].seq + 1;
      entries = entries.slice(drop);
    }
  };

  return {
    base,
    firstSeq: () => first,
    lastSeq: () => last,
    append(event) {
      const { full, text } = encode(event);
      entries.push({ seq: full.seq, text, size: text.length, delta: event.type === 'delta' ? event.message_id : null });
      bytes += text.length;
      trim();
      return text;
    },
    // The deltas of a finished answer block are replaced by the message that follows.
    dropDeltas(messageId) {
      entries = entries.filter(entry => {
        if (entry.delta !== messageId) return true;
        bytes -= entry.size;
        return false;
      });
    },
    // An event that is sent but not kept (reset): nothing before it can be replayed any more.
    clear(event) {
      entries = [];
      bytes = 0;
      const { text } = encode(event);
      first = last + 1;
      return text;
    },
    // What a reader that has everything up to `after` gets (0 or none: everything that is kept): { reset: reason | null, events: [text] }.
    since(after) {
      const cursor = Number(after) > 0 ? Number(after) : 0;
      let reset = null;
      if (cursor > last || (cursor && cursor < base)) reset = 'restarted';
      else if (cursor ? cursor < first - 1 : first > base + 1) reset = 'log_truncated';
      const events = entries.filter(entry => reset || entry.seq > cursor).map(entry => entry.text);
      return { reset, events };
    },
  };
}

module.exports = { createEventLog, MAX_EVENTS, MAX_BYTES };
