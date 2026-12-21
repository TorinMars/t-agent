'use strict';
// The address field's suggestions (item 1.5): bookmarks and history that match what the person types. Local only: the text goes to the two
// stores in this app and nowhere else (no search engine suggestions). Pure: the two stores are injected. "Address suggestions" in docs/design/browser-app-data.md.

const MAX_TEXT = 200;

// How well an address or title matches: a host that starts with the text first, then an address that starts with it (scheme and www left out),
// then any other match. Lower is better.
function rank(text, item) {
  const query = text.toLowerCase();
  const bare = item.url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '');
  if (bare.startsWith(query)) return 0;
  if (bare.split(/[/?#]/, 1)[0].includes(query)) return 1;
  if ((item.title || '').toLowerCase().startsWith(query)) return 2;
  return 3;
}

// suggestions({ text, bookmarks, history, limit }) -> [{ kind: 'bookmark' | 'history', url, title }]
//   bookmarks  the bookmark store (search(text, limit))
//   history    the history (suggest(text, limit))
// A bookmark comes before a history entry of the same rank, and an address is listed once.
function suggestions({ text, bookmarks, history, limit = 6 }) {
  const query = String(text ?? '').trim().slice(0, MAX_TEXT);
  if (!query) return [];
  const found = [];
  const seen = new Set();
  const take = (kind, items) => {
    for (const item of items) {
      const key = item.url.replace(/\/$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ kind, url: item.url, title: item.title || '', rank: rank(query, item), order: found.length });
    }
  };
  if (bookmarks) take('bookmark', bookmarks.search(query, limit * 2));
  if (history) take('history', history.suggest(query, limit * 2));
  return found
    .sort((a, b) => (a.rank - b.rank) || (a.order - b.order))
    .slice(0, Math.max(1, Math.min(20, limit)))
    .map(({ kind, url, title }) => ({ kind, url, title }));
}

module.exports = { suggestions, rank };
