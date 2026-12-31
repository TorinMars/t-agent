'use strict';
// The news reader's feeds and articles (docs/design/news.md). Storage (tables news_feeds and news_articles of db/schema.sql), fetching and the refresh.
// Nothing runs by itself: there is no timer, a feed is read when the page asks (services/news-home.js decides on which engine).
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { readState, writeState } = require('./settings-sync-store');
const { parseFeed, decodeBytes, decodeEntities } = require('./news-feed');
const mailHtml = require('../lib/mail-html');

const SEED_KEY = 'news_seeded_v1';
const DEFAULT_FEEDS = Object.freeze([
  ['OpenAI News', 'https://openai.com/news/rss.xml'],
  ['Google DeepMind Blog', 'https://deepmind.google/blog/rss.xml'],
  ['Hugging Face Blog', 'https://huggingface.co/blog/feed.xml'],
  ['Hacker News (100+ points)', 'https://hnrss.org/frontpage?points=100'],
  ['Simon Willison\u2019s blog', 'https://simonwillison.net/atom/everything/'],
  ['TechCrunch AI', 'https://techcrunch.com/category/artificial-intelligence/feed/'],
  ['ITHome', 'https://www.ithome.com/rss/'],
]);
const KEEP_PER_FEED = 200;
const MAX_FEEDS = 100;
const FRESH_MS = 10 * 60 * 1000;
const PARALLEL = 4;
const FEED_TIMEOUT_MS = 20_000;
const FAILED_RETRY_MS = 60 * 1000; // a source whose last read failed is due again after this
const RETRY_PAUSES_MS = [1000, 3000]; // the pauses before the second and the third attempt
const SOURCE_BUDGET_MS = 35_000; // one source, all attempts and pauses: well inside the 55 s of a forwarded call
const MIN_ATTEMPT_MS = 3000; // an attempt with less time than this is not started
const REFRESH_WAIT_MS = 45_000; // well inside the 60 s of a call to the main engine
const MAX_FEED_BYTES = 5 * 1024 * 1024;
const REMOVED_KEEP_MS = 60 * 60 * 1000; // how long a removed feed can still be put back
const PAGE_SIZE = 50;
const MARK_MAX = 30_000;
const ACCEPT = 'application/rss+xml, application/atom+xml, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5';

class NewsError extends Error {
  constructor(statusCode, code, message) { super(message); this.name = 'NewsError'; this.statusCode = statusCode; this.code = code; }
}
const invalid = message => new NewsError(400, 'NEWS_INVALID', message || 'The request is not valid');
const notFound = what => new NewsError(404, 'NEWS_NOT_FOUND', what === 'feed' ? 'This feed is not there any more' : 'This article is not there any more');

// The text of a failed read, for the person and the log: the sentence of lib/safe-fetch.js or of the parser, never a stack.
const failureText = error => (error && ['SafeFetchError', 'FeedError', 'NewsError'].includes(error.name) ? error.message : 'The feed could not be read');

// Some servers compress although `Accept-Encoding: identity` was asked for. The limit holds for the unpacked feed too.
const UNPACK = { gzip: zlib.gunzipSync, 'x-gzip': zlib.gunzipSync, br: zlib.brotliDecompressSync, deflate: zlib.inflateSync };
function unpack(body, encoding) {
  const inflate = UNPACK[String(encoding || '').trim().toLowerCase()];
  if (!inflate) return body;
  try { return inflate(body, { maxOutputLength: MAX_FEED_BYTES }); } catch { throw new NewsError(422, 'NEWS_FEED_UNREADABLE', 'The feed could not be read'); }
}

// Worth another try: the address was not reached, the answer was cut off or late, or the server failed. Not an address that is refused, a 4xx,
// a file that is too large or an answer that is not a feed.
const isPassing = error => Boolean(error) && error.name === 'SafeFetchError'
  && (['FETCH_FAILED', 'FETCH_TIMEOUT', 'FETCH_DNS'].includes(error.code) || (error.code === 'FETCH_STATUS' && error.status >= 500));

// A link-only item as hnrss.org writes it (Hacker News): the two addresses, the points and the number of comments, and no text of its own.
const LINK_ONLY = /^Article URL: \S+ Comments URL: (https?:\/\/\S+) Points: (\d+) # Comments: (\d+)$/;
// What the reader draws of a cleaned body: { html, link }. `html` is empty when there is nothing to show (no text and no picture).
function readable(html) {
  const text = decodeEntities(String(html).replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const only = LINK_ONLY.exec(text);
  if (only) return { html: '', link: { comments: only[1], points: Number(only[2]), count: Number(only[3]) } };
  return { html: text || /<img\b/i.test(html) ? html : '', link: null };
}

// One feed over the network: -> { title, items }. `fetch` is lib/safe-fetch.js safeFetch.
async function readFeed(url, { fetch = require('../lib/safe-fetch').safeFetch, env = process.env, timeoutMs = FEED_TIMEOUT_MS } = {}) {
  const answer = await fetch(url, {
    raw: true, maxBytes: MAX_FEED_BYTES, timeoutMs, headers: { Accept: ACCEPT, 'User-Agent': 'T-Agent-News' },
    proxyAgent: require('../lib/local-proxy').githubAgent(env) || null,
  });
  return parseFeed(decodeBytes(unpack(answer.body, answer.headers['content-encoding']), String(answer.headers['content-type'] || '')), answer.url);
}

function createNewsService({ db, read = readFeed, now = Date.now, log = message => console.warn(message), waitMs = REFRESH_WAIT_MS, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (!db) throw new Error('createNewsService needs the database');
  let stopped = false;
  let seeded = false;
  // One source with up to three attempts, all inside SOURCE_BUDGET_MS. -> what `read` answers, else the last error.
  async function readRetrying(url) {
    const end = now() + SOURCE_BUDGET_MS;
    for (let attempt = 0; ; attempt += 1) {
      try { return await read(url, { timeoutMs: Math.min(FEED_TIMEOUT_MS, end - now()) }); }
      catch (error) {
        const pause = RETRY_PAUSES_MS[attempt];
        if (stopped || pause === undefined || !isPassing(error) || end - now() - pause < MIN_ATTEMPT_MS) throw error;
        await sleep(pause);
        if (stopped) throw error;
      }
    }
  }
  const feedRow = id => db.prepare('SELECT * FROM news_feeds WHERE id = ? AND removed_at = 0').get(String(id));
  const newFeedId = () => `nf-${crypto.randomBytes(4).toString('hex')}`;
  const insertFeed = (url, name, position) => {
    const id = newFeedId();
    db.prepare('INSERT INTO news_feeds (id, url, name, position, added_at) VALUES (?, ?, ?, ?, ?)').run(id, url, name, position, now());
    return id;
  };
  // The default feeds, once: a default the person removed never comes back.
  function seed() {
    if (seeded) return;
    if (!readState(db, SEED_KEY)) {
      db.transaction(() => {
        DEFAULT_FEEDS.forEach(([name, url], index) => { if (!db.prepare('SELECT 1 FROM news_feeds WHERE url = ?').get(url)) insertFeed(url, name, index); });
        writeState(db, SEED_KEY, { at: now() });
      })();
    }
    seeded = true;
  }
  const purge = () => {
    const old = db.prepare('SELECT id FROM news_feeds WHERE removed_at > 0 AND removed_at < ?').all(now() - REMOVED_KEEP_MS);
    for (const { id } of old) db.transaction(() => { db.prepare('DELETE FROM news_articles WHERE feed_id = ?').run(id); db.prepare('DELETE FROM news_feeds WHERE id = ?').run(id); })();
  };
  const builtin = row => DEFAULT_FEEDS.some(([name, url]) => name === row.name && url === row.url);
  const publicFeed = row => ({ id: row.id, url: row.url, name: row.name, builtin: builtin(row), enabled: Boolean(row.enabled), error: row.last_error, fetchedAt: row.fetched_at, unread: row.unread || 0 });
  function feeds() {
    seed();
    purge();
    const rows = db.prepare(`SELECT f.*, (SELECT COUNT(*) FROM news_articles a WHERE a.feed_id = f.id AND a.read_at = 0) AS unread
      FROM news_feeds f WHERE f.removed_at = 0 ORDER BY f.position, f.added_at`).all();
    return { feeds: rows.map(publicFeed) };
  }

  // ---- Storing ----
  // Upserts the newest KEEP_PER_FEED of a feed's items and drops the older rows; the read state stays with the row. An item without a date gets the
  // time it was first seen (in the feed's order). -> how many are new.
  function store(feedId, items) {
    const at = now();
    const known = new Map(db.prepare('SELECT guid, published_at FROM news_articles WHERE feed_id = ?').all(feedId).map(row => [row.guid, row.published_at]));
    const dated = items.map((item, index) => ({ ...item, at: item.published ?? known.get(item.guid) ?? at - index }));
    const newest = [...dated].sort((a, b) => b.at - a.at).slice(0, KEEP_PER_FEED);
    let added = 0;
    db.transaction(() => {
      const upsert = db.prepare(`INSERT INTO news_articles (feed_id, guid, url, title, author, published_at, summary, content, added_at)
        VALUES (@feed_id, @guid, @url, @title, @author, @published_at, @summary, @content, @added_at)
        ON CONFLICT (feed_id, guid) DO UPDATE SET url = excluded.url, title = excluded.title, author = excluded.author, published_at = excluded.published_at, summary = excluded.summary, content = excluded.content`);
      for (const item of newest) {
        if (!known.has(item.guid)) added += 1;
        upsert.run({ feed_id: feedId, guid: item.guid, url: item.url, title: item.title, author: item.author, published_at: item.at, summary: item.content ? '' : item.summary, content: item.content, added_at: at });
      }
      db.prepare('DELETE FROM news_articles WHERE feed_id = ? AND id NOT IN (SELECT id FROM news_articles WHERE feed_id = ? ORDER BY published_at DESC, id DESC LIMIT ?)').run(feedId, feedId, KEEP_PER_FEED);
    })();
    return added;
  }

  // ---- The refresh: one run for everyone who asks while it goes ----
  let run = null;
  async function refreshOne(row, state) {
    try {
      const feed = await readRetrying(row.url);
      if (stopped) return;
      state.added += store(row.id, feed.items);
      db.prepare("UPDATE news_feeds SET fetched_at = ?, last_error = '' WHERE id = ?").run(now(), row.id);
    } catch (error) {
      if (stopped) return;
      const text = failureText(error);
      log(`[news] a feed could not be read (${error && (error.code || error.name)})`);
      db.prepare('UPDATE news_feeds SET fetched_at = ?, last_error = ? WHERE id = ?').run(now(), text, row.id);
    }
  }
  function pump(state) {
    while (!stopped && state.active < PARALLEL && state.queue.length) {
      const row = state.queue.shift();
      state.active += 1;
      void refreshOne(row, state).catch(() => {}).then(() => { state.active -= 1; pump(state); });
    }
    if (!state.active && (stopped || !state.queue.length)) { if (run === state) run = null; state.done(); }
  }
  // { force }: every enabled feed, else only those last read more than 10 minutes ago (1 minute when that read failed). Resolves { added, pending }: pending when the run still goes on.
  async function refresh({ force = false } = {}) {
    seed();
    const due = db.prepare('SELECT id, url FROM news_feeds WHERE removed_at = 0 AND enabled = 1 AND fetched_at <= CASE WHEN last_error = \'\' THEN ? ELSE ? END ORDER BY position, added_at').all(...(force ? [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] : [now() - FRESH_MS, now() - FAILED_RETRY_MS]));
    if (!run) {
      if (!due.length) return { added: 0, pending: false };
      const state = { queue: [], seen: new Set(), active: 0, added: 0 };
      state.promise = new Promise(resolve => { state.done = resolve; });
      run = state;
    }
    const state = run;
    for (const row of due) if (!state.seen.has(row.id)) { state.seen.add(row.id); state.queue.push(row); }
    pump(state);
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(true), waitMs); });
    const pending = await Promise.race([state.promise.then(() => false), late]);
    clearTimeout(timer);
    return { added: state.added, pending };
  }

  // ---- Feeds ----
  async function addFeed(input) {
    seed();
    const text = typeof (input && input.url) === 'string' ? input.url.trim() : '';
    const wanted = typeof (input && input.name) === 'string' ? input.name.trim().slice(0, 100) : '';
    if (!text || text.length > 2000) throw invalid('Enter the address of a feed');
    let url;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`).href; } catch { throw invalid('The address is not a valid URL'); }
    const existing = db.prepare('SELECT * FROM news_feeds WHERE url = ?').get(url);
    if (existing && !existing.removed_at) throw new NewsError(409, 'NEWS_FEED_EXISTS', 'This feed is already added');
    if (db.prepare('SELECT COUNT(*) AS n FROM news_feeds WHERE removed_at = 0').get().n >= MAX_FEEDS) throw new NewsError(409, 'NEWS_TOO_MANY_FEEDS', 'No more feeds can be added');
    let feed;
    try { feed = await readRetrying(url); } catch (error) { throw new NewsError(422, 'NEWS_FEED_UNREADABLE', failureText(error)); }
    if (stopped) throw new NewsError(503, 'NEWS_STOPPED', 'The service is stopping');
    const name = wanted || feed.title || new URL(url).hostname;
    const again = db.prepare('SELECT * FROM news_feeds WHERE url = ?').get(url);
    if (again && !again.removed_at) throw new NewsError(409, 'NEWS_FEED_EXISTS', 'This feed is already added');
    let id;
    if (again) { id = again.id; db.prepare('UPDATE news_feeds SET removed_at = 0, enabled = 1, name = ? WHERE id = ?').run(name, id); }
    else id = insertFeed(url, name, db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS n FROM news_feeds').get().n);
    store(id, feed.items);
    db.prepare("UPDATE news_feeds SET fetched_at = ?, last_error = '' WHERE id = ?").run(now(), id);
    return publicFeed(feedRow(id));
  }
  function updateFeed(id, input) {
    seed();
    if (!feedRow(id)) throw notFound('feed');
    const { enabled, name } = input || {};
    if (enabled === undefined && name === undefined) throw invalid();
    if (enabled !== undefined && typeof enabled !== 'boolean') throw invalid();
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw invalid();
    if (enabled !== undefined) db.prepare('UPDATE news_feeds SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, String(id));
    if (name !== undefined) db.prepare('UPDATE news_feeds SET name = ? WHERE id = ?').run(name.trim().slice(0, 100), String(id));
    return publicFeed(feedRow(id));
  }
  // Removed at once; the row and its articles stay for an hour for Undo, then go.
  function removeFeed(id) {
    seed();
    if (!db.prepare('UPDATE news_feeds SET removed_at = ? WHERE id = ? AND removed_at = 0').run(now(), String(id)).changes) throw notFound('feed');
  }
  function restoreFeed(id) {
    seed();
    if (!db.prepare('UPDATE news_feeds SET removed_at = 0 WHERE id = ? AND removed_at > 0').run(String(id)).changes) throw notFound('feed');
    return publicFeed(feedRow(id));
  }

  // ---- Articles ----
  const SHOWN = 'JOIN news_feeds f ON f.id = a.feed_id AND f.removed_at = 0 AND f.enabled = 1';
  function filterOf(input) {
    const where = [];
    const values = [];
    const feed = input && typeof input.feed === 'string' ? input.feed : '';
    if (feed) { where.push('a.feed_id = ?'); values.push(feed); }
    if (input && input.unread) where.push('a.read_at = 0');
    return { where, values };
  }
  const row = item => ({ id: item.id, feed: item.feed_id, source: item.source, builtin: builtin({ name: item.source, url: item.feed_url }), title: item.title, url: item.url, publishedAt: item.published_at, read: Boolean(item.read_at) });
  const COLUMNS = 'a.id, a.feed_id, a.title, a.url, a.published_at, a.read_at, f.name AS source, f.url AS feed_url';
  // Newest first; the cursor is "<published_at>.<id>" of the last row.
  function list(input = {}) {
    seed();
    const limit = Math.min(Math.max(Number(input.limit) || PAGE_SIZE, 1), 200);
    const { where, values } = filterOf(input);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM news_articles a ${SHOWN} WHERE ${[...filterOf({ feed: input.feed }).where, 'a.read_at = 0'].join(' AND ')}`).get(...filterOf({ feed: input.feed }).values).n;
    const cursor = /^(\d{1,15})\.(\d{1,15})$/.exec(String(input.cursor || ''));
    if (cursor) { where.push('(a.published_at < ? OR (a.published_at = ? AND a.id < ?))'); values.push(Number(cursor[1]), Number(cursor[1]), Number(cursor[2])); }
    const rows = db.prepare(`SELECT ${COLUMNS} FROM news_articles a ${SHOWN}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY a.published_at DESC, a.id DESC LIMIT ?`).all(...values, limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { articles: page.map(row), nextCursor: rows.length > limit ? `${last.published_at}.${last.id}` : null, unread: total };
  }
  function article(id) {
    seed();
    const found = db.prepare(`SELECT ${COLUMNS}, a.author, a.summary, a.content FROM news_articles a JOIN news_feeds f ON f.id = a.feed_id AND f.removed_at = 0 WHERE a.id = ?`).get(Number(id) || 0);
    if (!found) throw notFound('article');
    // The feed's content is shown as given; it is cleaned like the HTML of a message, and drawn in a sandboxed frame.
    const cleaned = mailHtml.sanitize(found.content || found.summary);
    return { ...row(found), author: found.author, ...readable(cleaned.html) };
  }
  function mark(id, read) {
    seed();
    if (typeof read !== 'boolean') throw invalid();
    if (!db.prepare('UPDATE news_articles SET read_at = CASE WHEN ? THEN CASE read_at WHEN 0 THEN ? ELSE read_at END ELSE 0 END WHERE id = ?').run(read ? 1 : 0, now(), Number(id) || 0).changes) throw notFound('article');
    return { id: Number(id), read };
  }
  function markMany(ids, read) {
    seed();
    if (!Array.isArray(ids) || ids.length > MARK_MAX || !ids.every(Number.isInteger) || typeof read !== 'boolean') throw invalid();
    const update = db.prepare('UPDATE news_articles SET read_at = ? WHERE id = ?');
    const at = read ? now() : 0;
    db.transaction(() => { for (const id of ids) update.run(at, id); })();
    return { ids, read };
  }
  // Marks every unread article of the filter; the ids it answers are what Undo marks unread again.
  function markAll(input = {}) {
    seed();
    const { where, values } = filterOf({ feed: input.feed, unread: true });
    const ids = db.prepare(`SELECT a.id FROM news_articles a ${SHOWN} WHERE ${where.join(' AND ')} LIMIT ?`).all(...values, MARK_MAX).map(item => item.id);
    markMany(ids, true);
    return { ids };
  }

  return { feeds, addFeed, updateFeed, removeFeed, restoreFeed, list, article, mark, markMany, markAll, refresh, store, seed, stop: () => { stopped = true; if (run) pump(run); } };
}

let shared = null;
function getNewsService() {
  if (!shared) shared = createNewsService({ db: require('../db') });
  return shared;
}
// At shutdown: nothing to stop when News was never used.
const stopShared = () => { if (shared) shared.stop(); };

module.exports = { createNewsService, getNewsService, stopShared, readFeed, NewsError, DEFAULT_FEEDS, KEEP_PER_FEED, FRESH_MS, FAILED_RETRY_MS, SOURCE_BUDGET_MS, SEED_KEY, REMOVED_KEEP_MS };
