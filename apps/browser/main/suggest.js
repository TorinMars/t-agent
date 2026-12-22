'use strict';
// The address field's suggestions: bookmarks and history that match what the person types (local, the two stores are injected), and, when the
// person's setting is on, the suggestions of the chosen search engine. mayAskEngine() is the one rule for what may leave the computer. Pure apart
// from the fetch that is handed in. "Address suggestions" in docs/design/browser-app-data.md.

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

// ---- The search engine's suggestions ----

// The engines that answer suggestions. A custom engine has none. %s is the text.
const ENDPOINTS = Object.freeze({
  google: 'https://suggestqueries.google.com/complete/search?client=firefox&ie=utf-8&oe=utf-8&q=%s',
  bing: 'https://api.bing.com/osjson.aspx?query=%s',
  baidu: 'https://suggestion.baidu.com/su?action=opensearch&ie=utf-8&wd=%s',
  duckduckgo: 'https://duckduckgo.com/ac/?type=list&q=%s',
});
const ENGINE_LIMIT = 4;
const MAX_ANSWER = 100 * 1000;
const TIMEOUT_MS = 1500;

const PRIVATE_HOST = /^(localhost|[^.]+|.*\.(local|localhost|internal|lan|home|corp|intranet))$/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

// Whether typed text may be sent to the engine. Never: nothing, more than 200 characters, control characters, any address with a scheme (file:,
// tagent-browser:, http://...), a user name or password, a path, or a local or internal host.
function mayAskEngine(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > MAX_TEXT || /[\u0000-\u001f\u007f]/.test(text)) return false;
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(text) || text.includes('@')) return false;
  if (/^[\/\\~.]/.test(text)) return false; // a path of a file
  if (/\s/.test(text)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('[')) return false; // file:, about:, data:, host:port, an IPv6 address
  if (/[\\/]/.test(text)) return false; // a host with a path
  const host = text.replace(/:\d+$/, '').replace(/\.$/, '');
  if (IPV4.test(host)) return false;
  // A single word is a search; a dotted name of a private network, and localhost, are not sent.
  if (host.includes('.') ? PRIVATE_HOST.test(host) : /^localhost$/i.test(host)) return false;
  return true;
}

// The phrases of an answer. All four engines speak the OpenSearch shape ["query", ["phrase", ...]]; DuckDuckGo may also answer [{ phrase }].
function parseEngineSuggestions(body) {
  let data;
  try { data = JSON.parse(String(body)); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const list = Array.isArray(data[1]) ? data[1] : data.map(item => item && item.phrase);
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const phrase = item.replace(/\s+/g, ' ').trim();
    if (phrase && phrase.length <= MAX_TEXT && !out.includes(phrase)) out.push(phrase);
  }
  return out;
}

// The text of an answer by its declared character set (Baidu may answer in GBK).
function decodeAnswer(bytes, contentType) {
  const label = /charset=([\w-]+)/i.exec(contentType || '');
  try { return new TextDecoder(label ? label[1] : 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

// The engine's phrases for `text`, at most four; [] for anything refused or failed. `endpoint` is the address with %s, `fetch` a fetch that
// carries no cookies (the caller's).
async function fetchEngineSuggestions({ text, endpoint, fetch, timeoutMs = TIMEOUT_MS }) {
  if (!endpoint || !mayAskEngine(text)) return [];
  const words = String(text).trim();
  try {
    const response = await fetch(endpoint.replace('%s', () => encodeURIComponent(words.replace(/\p{Surrogate}/gu, '\ufffd'))), { credentials: 'omit', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return [];
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_ANSWER) return [];
    return parseEngineSuggestions(decodeAnswer(bytes, response.headers.get('content-type'))).filter(phrase => phrase !== words).slice(0, ENGINE_LIMIT);
  } catch { return []; }
}

module.exports = { suggestions, rank, ENDPOINTS, mayAskEngine, parseEngineSuggestions, decodeAnswer, fetchEngineSuggestions };
