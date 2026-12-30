'use strict';
// Bookmark sync of the phone browser ("Bookmark sync of the phone browser" in docs/design/browser-app-data.md). Two routers:
//  - token: POST /api/android-app/browser-bookmarks/token { device, name } -> { token }. Behind the login (the app's main process asks with its cookie) and
//           the main-engine gate of /api/android-app.
//  - sync:  /api/phone-bookmarks, reachable over the network, mounted before the session and the gates. Authenticated by that token only. A request with
//           any web Origin is refused. GET -> { version, total, limit }; POST { records, reply } merges the records into the engine's set and answers
//           { skipped, version, records (the whole set, unless reply is false) }.
// Tokens and bodies are never logged. The desktop app's loopback route (routes/browser-ext.js) is not touched.
const crypto = require('node:crypto');
const express = require('express');

const BODY_LIMIT = '8mb';
const FAIL_LIMIT = 20;
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const MAX_TRACKED = 1000;

const versionOf = store => crypto.createHash('sha256').update(store.digests().join(',')).digest('hex').slice(0, 32);

function createPhoneBookmarksTokenRouter({ phones, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') }) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.post('/token', express.json({ limit: '4kb' }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { device, name } = req.body || {};
    try {
      const token = phones().issue(device, name);
      if (!token) return res.status(400).json({ error: 'BAD_PARAMS', message: 'device must be an install id' });
      return res.json({ token });
    } catch { return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Internal error' }); }
  });
  router.use((error, req, res, next) => (error && error.type ? res.status(400).json({ error: 'BAD_JSON', message: 'Invalid JSON body' }) : next(error)));
  return router;
}

// Failed tokens per client address, in memory: after FAIL_LIMIT in the window the address is refused without a look at its token.
function createFailures({ now = Date.now } = {}) {
  const seen = new Map();
  const current = key => {
    const entry = seen.get(key);
    if (entry && now() - entry.since < FAIL_WINDOW_MS) return entry;
    seen.delete(key);
    return null;
  };
  return {
    blocked: key => { const entry = current(key); return Boolean(entry && entry.count >= FAIL_LIMIT); },
    fail(key) {
      const entry = current(key);
      if (entry) { entry.count++; return; }
      if (seen.size >= MAX_TRACKED) seen.delete(seen.keys().next().value);
      seen.set(key, { since: now(), count: 1 });
    },
  };
}

// `allowed(req)`: whether the access mode lets this request in at all (local-only mode: this machine only). `addressOf(req)`: the client's address.
function createPhoneBookmarksSyncRouter({ phones, bookmarks, allowed = () => true, addressOf = req => req.socket.remoteAddress, now = Date.now }) {
  const router = express.Router();
  const failures = createFailures({ now });
  router.use((req, res, next) => {
    if (!allowed(req)) return res.status(404).type('text').send('Not Found');
    res.set('Cache-Control', 'no-store');
    if (req.get('origin') !== undefined) return res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED', message: 'Only the T-Agent app on a phone may sync bookmarks' });
    if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST' });
    const address = String(addressOf(req) || '');
    if (failures.blocked(address)) return res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many failed token attempts; try again later' });
    const match = /^Bearer (\S{1,200})$/.exec(req.get('authorization') || '');
    const id = match ? phones().idOfToken(match[1]) : null;
    if (!id) {
      failures.fail(address);
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'This phone is not allowed to sync bookmarks' });
    }
    req.phoneId = id;
    return next();
  });
  const fail = res => res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Internal error' });
  router.get('/', (req, res) => {
    try {
      const store = bookmarks();
      const answer = { version: versionOf(store), total: store.total(), limit: store.maxRecords };
      phones().synced(req.phoneId);
      return res.json(answer);
    } catch { return fail(res); }
  });
  router.post('/', express.json({ limit: BODY_LIMIT }), (req, res) => {
    try {
      const { records, reply } = req.body || {};
      if (!Array.isArray(records)) return res.status(400).json({ error: 'BAD_PARAMS', message: 'records must be a list' });
      const store = bookmarks();
      const { skipped } = store.receive(records);
      phones().synced(req.phoneId);
      return res.json({ skipped, version: versionOf(store), ...(reply === false ? {} : { records: store.all() }) });
    } catch { return fail(res); }
  });
  router.use((error, req, res, next) => {
    if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'TOO_LARGE', message: 'The request body is too large' });
    if (error && error.type) return res.status(400).json({ error: 'BAD_JSON', message: 'Invalid JSON body' });
    return next(error);
  });
  router.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'No such route' }));
  return router;
}

module.exports = { createPhoneBookmarksTokenRouter, createPhoneBookmarksSyncRouter, versionOf, FAIL_LIMIT, FAIL_WINDOW_MS };
