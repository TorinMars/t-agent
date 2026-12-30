// Bookmark sync of the phone browser, the server's side: the per-phone token, the route the phone syncs with and the page's list
// ("Bookmark sync of the phone browser" in docs/design/browser-app-data.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createPhoneBookmarks, PHONE_BOOKMARKS_KEY, MAX_PHONES } = require('../services/phone-bookmarks');
const { createPhoneBookmarksSyncRouter, createPhoneBookmarksTokenRouter, FAIL_LIMIT, FAIL_WINDOW_MS } = require('../routes/phone-bookmarks');
const { createBrowserPageRouter } = require('../routes/browser-ext');
const { createBrowserBookmarks } = require('../services/browser-bookmarks');
const { memoryDb } = require('./helpers/fake-browser-ext');

const ROOT = path.join(__dirname, '..');

async function serve(t, setup) {
  const app = express();
  setup(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

async function world(t, { allowed } = {}) {
  const db = memoryDb();
  let time = 1_800_000_000_000;
  const now = () => time;
  const phones = createPhoneBookmarks({ db, now });
  const bookmarks = createBrowserBookmarks({ db, now, changed: () => {} });
  const url = await serve(t, app => {
    app.use('/api/phone-bookmarks', createPhoneBookmarksSyncRouter({ phones: () => phones, bookmarks: () => bookmarks, now, ...(allowed ? { allowed } : {}) }));
  });
  const sync = async (token, body, headers = {}) => {
    const res = await fetch(`${url}/api/phone-bookmarks`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null), cache: res.headers.get('cache-control') };
  };
  return { db, phones, bookmarks, url, sync, now, tick: ms => { time += ms; } };
}

const mark = (id, over = {}) => ({ id, kind: 'bookmark', parentId: 'bar', position: 1024, title: id, url: `https://${id}.example/`, addedAt: 1, updatedAt: 1_800_000_000_000, ...over });

test('phone tokens: random, stored as a hash, one row per install, replaced by a new one, bounded, removable', () => {
  const db = memoryDb();
  let time = 1000;
  const phones = createPhoneBookmarks({ db, now: () => time });
  const first = phones.issue('install-1', 'Pixel\u0000 8');
  assert.match(first, /^[A-Za-z0-9_-]{43}$/, '32 random bytes');
  const stored = db.prepare('SELECT value FROM system_state WHERE key = ?').get(PHONE_BOOKMARKS_KEY).value;
  assert.ok(!stored.includes(first), 'only the hash is stored');
  assert.equal(phones.idOfToken(first), 'install-1');
  const second = phones.issue('install-1', 'Pixel 8');
  assert.equal(phones.idOfToken(first), null);
  assert.equal(phones.idOfToken(second), 'install-1');
  assert.equal(phones.list().length, 1);
  assert.equal(phones.issue('bad id', 'x'), null);
  for (let i = 0; i < MAX_PHONES + 3; i++) { time += 1000; phones.issue(`p${i}`, `p${i}`); }
  assert.equal(phones.list().length, MAX_PHONES);
  assert.equal(phones.remove('p10'), true);
  assert.equal(phones.remove('p10'), false);
  assert.equal(phones.remove('__proto__'), false);
});

test('phone sync route: the token only; bad and removed tokens and a web Origin are refused; nothing is cached', async t => {
  const w = await world(t);
  const token = w.phones.issue('install-1', 'Phone');
  assert.equal((await w.sync(null)).status, 401);
  assert.equal((await w.sync('wrong')).status, 401);
  for (const origin of ['https://evil.example', w.url, 'null']) assert.equal((await w.sync(token, undefined, { origin })).status, 403, origin);
  const ok = await w.sync(token);
  assert.equal(ok.status, 200);
  assert.equal(ok.cache, 'no-store');
  assert.equal(typeof ok.body.version, 'string');
  w.phones.remove('install-1');
  assert.equal((await w.sync(token)).status, 401);
  assert.equal((await w.sync(token, { records: [mark('a')] })).status, 401);
  assert.equal(w.bookmarks.total(), 0);
});

test('phone sync route: after repeated failed tokens an address is refused for a while', async t => {
  const w = await world(t);
  const token = w.phones.issue('install-1', 'Phone');
  for (let i = 0; i < FAIL_LIMIT; i++) assert.equal((await w.sync('wrong')).status, 401);
  assert.equal((await w.sync('wrong')).status, 429);
  assert.equal((await w.sync(token)).status, 429);
  w.tick(FAIL_WINDOW_MS + 1);
  assert.equal((await w.sync(token)).status, 200);
});

test('phone sync route: the access mode can close it, the body is bounded and checked', async t => {
  const closed = await world(t, { allowed: () => false });
  assert.equal((await closed.sync(closed.phones.issue('i', 'P'))).status, 404);
  const w = await world(t);
  const token = w.phones.issue('install-1', 'Phone');
  assert.equal((await w.sync(token, { records: 'no' })).status, 400);
  assert.equal((await w.sync(token, '{broken')).status, 400);
  assert.equal((await w.sync(token, { records: [mark('a', { title: 'x'.repeat(9 * 1024 * 1024) })] })).status, 413);
  assert.equal(w.bookmarks.total(), 0);
});

test('phone sync route: merges both ways, the version follows the set, a partial batch gets no set back', async t => {
  const w = await world(t);
  const token = w.phones.issue('install-1', 'Phone');
  w.bookmarks.receive([mark('desktop'), mark('both', { title: 'engine', updatedAt: 1_800_000_000_000 })]);
  const before = (await w.sync(token)).body.version;

  const part = await w.sync(token, { records: [mark('phone-1')], reply: false });
  assert.equal(part.status, 200);
  assert.equal(part.body.records, undefined);

  const last = await w.sync(token, { records: [mark('both', { title: 'phone, older', updatedAt: 1_799_999_999_000 }), mark('gone', { deleted: true })], reply: true });
  const byId = new Map(last.body.records.map(record => [record.id, record]));
  assert.deepEqual([...byId.keys()].sort(), ['both', 'desktop', 'gone', 'phone-1']);
  assert.equal(byId.get('both').title, 'engine');
  assert.equal(byId.get('gone').deleted, true, 'tombstones travel');
  assert.notEqual(last.body.version, before);
  assert.equal((await w.sync(token)).body.version, last.body.version);
  assert.equal(w.phones.list()[0].synced_at, w.now());

  // A newer edit of the phone wins.
  const newer = await w.sync(token, { records: [mark('both', { title: 'phone, newer', updatedAt: 1_800_000_000_001 })] });
  assert.equal(newer.body.records.find(record => record.id === 'both').title, 'phone, newer');
});

test('issuing a token needs the login; the page lists and removes the phones', async t => {
  const source = fs.readFileSync(path.join(ROOT, 'routes/phone-bookmarks.js'), 'utf8');
  assert.match(source, /requireAuth = require\('\.\.\/middleware\/auth'\)/, 'the real routes use the login');
  const db = memoryDb();
  const phones = createPhoneBookmarks({ db });
  let signedIn = false;
  const url = await serve(t, app => {
    app.use((req, res, next) => { req.session = {}; next(); });
    app.use('/api/android-app/browser-bookmarks', createPhoneBookmarksTokenRouter({
      phones: () => phones,
      requireAuth: (req, res, next) => (signedIn ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' })),
    }));
    app.use('/api/browser-ext', createBrowserPageRouter({ bridge: () => ({}), phones: () => phones }));
  });
  const issue = body => fetch(`${url}/api/android-app/browser-bookmarks/token`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' }, body: JSON.stringify(body),
  });
  assert.equal((await issue({ device: 'install-1', name: 'Phone' })).status, 401);
  assert.deepEqual(phones.list(), []);
  signedIn = true;
  const answer = await issue({ device: 'install-1', name: 'Phone' });
  assert.equal(answer.status, 200);
  assert.equal(phones.idOfToken((await answer.json()).token), 'install-1');
  assert.equal((await issue({})).status, 400);

  const listed = await (await fetch(`${url}/api/browser-ext/phones`)).json();
  assert.deepEqual(listed.phones.map(phone => [phone.id, phone.name]), [['install-1', 'Phone']]);
  assert.ok(!JSON.stringify(listed).includes('hash'));
  assert.equal((await fetch(`${url}/api/browser-ext/phones/install-1`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${url}/api/browser-ext/phones/install-1`, { method: 'DELETE' })).status, 404);
  assert.deepEqual(phones.list(), []);
});

test('server.js mounts the sync route before the session and the token route behind the main-engine gate', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const at = text => { const index = server.indexOf(text); assert.ok(index >= 0, text); return index; };
  assert.ok(at("app.use('/api/phone-bookmarks'") < at('app.use(sessionMiddleware)'));
  assert.ok(at("app.use('/api/android-app/browser-bookmarks'") > at('createPhoneAppsMainOnly()'));
  // The desktop app's route stays for this machine only.
  assert.match(server, /app\.use\('\/api\/browser-ext\/bookmarks', browserExtRoutes\.createBrowserBookmarksRouter\(\{ bridge: \(\) => browserBridge, bookmarks:/);
});
