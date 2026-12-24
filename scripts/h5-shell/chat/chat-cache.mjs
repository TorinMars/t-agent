// The conversations of the chat sessions this page showed last, so that coming back to one draws it at once ("Coming back to a session" in
// docs/design/claude-chat-page.md). A cache of server data in memory only: nothing here describes the person's work, a reload forgets it, and every
// visit reads the server again. Bounded by a count and a size; the session shown least recently goes first. No React and no DOM.
export const CACHE_SESSIONS = 6;
export const CACHE_CHARS = 4 * 1000 * 1000;

// The size of a value as the characters of its strings (what a conversation's memory is made of), stopping once `limit` is passed.
export function sizeOf(value, limit = Infinity) {
  let total = 0;
  const walk = node => {
    if (total > limit) return;
    if (typeof node === 'string') total += node.length;
    else if (node && typeof node === 'object') for (const key of Object.keys(node)) { total += 8; walk(node[key]); }
  };
  walk(value);
  return total;
}

export function createChatCache({ sessions = CACHE_SESSIONS, chars = CACHE_CHARS } = {}) {
  const entries = new Map(); // key -> { value, size }, the least recently shown first
  const total = () => [...entries.values()].reduce((sum, entry) => sum + entry.size, 0);
  return {
    // What was kept for this session; it counts as shown now.
    get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      entries.delete(key);
      const size = sizeOf(value, chars);
      if (size > chars) return; // a conversation larger than the whole cache is read again
      entries.set(key, { value, size });
      while (entries.size > sessions || total() > chars) entries.delete(entries.keys().next().value);
    },
    delete: key => { entries.delete(key); },
    keys: () => [...entries.keys()],
  };
}
