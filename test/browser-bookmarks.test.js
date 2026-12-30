// Bookmarks as the server and T-Agent Browser share them: the store and its merge rule (lib/browser-app-contract/bookmarks.js, a copy of
// t-browser's), the engine's set (services/browser-bookmarks.js) and the app's sync route. "Bookmark sync" in docs/design/browser-app-data.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createBookmarkStore, bookmarkableUrl, newerRecord, BAR, OTHER } = require('../lib/browser-app-contract/bookmarks');
const { createBrowserBookmarks } = require('../services/browser-bookmarks');
const { createBrowserBookmarksRouter } = require('../routes/browser-ext');
const { memoryDb } = require('./helpers/fake-browser-ext');
const { createBrowserBridge } = require('../services/browser-bridge');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-bookmarks-'));
function clock(start = 1_700_000_000_000) {
  const state = { t: start };
  return { now: () => state.t, tick: ms => { state.t += ms; } };
}
function counter() { let n = 0; return () => `id${++n}`; }

// ---- bookmarks ----

test('bookmarks: add, order, folders, the two top folders and stable ids', () => {
  const dir = tmp();
  const { now } = clock();
  const store = createBookmarkStore({ dir, fs, now, newId: counter() });
  const a = store.add({ title: 'A', url: 'https://a.test/' });
  const b = store.add({ title: 'B', url: 'https://b.test/' });
  const folder = store.addFolder({ title: 'Work' });
  const c = store.add({ title: 'C', url: 'https://c.test/', parentId: folder.id });
  assert.deepEqual(store.children(BAR).map(item => item.title), ['A', 'B', 'Work']);
  assert.deepEqual(store.children(folder.id).map(item => item.title), ['C']);
  assert.deepEqual(store.tree().map(root => [root.id, root.title]), [['bar', 'Bookmarks bar'], ['other', 'Other bookmarks']]);
  assert.equal(store.tree()[0].children[2].children[0].id, c.id);
  assert.equal(a.id, 'id1');
  // insert at a place: the other records do not change
  const before = JSON.stringify(store.get(a.id));
  const x = store.add({ title: 'X', url: 'https://x.test/', index: 1 });
  assert.deepEqual(store.children(BAR).map(item => item.title), ['A', 'X', 'B', 'Work']);
  assert.equal(JSON.stringify(store.get(a.id)), before);
  assert.equal(store.add({ url: 'https://z.test/', parentId: 'nope' }), null, 'unknown folder');
  assert.equal(store.add({ url: 'https://z.test/', parentId: b.id }), null, 'a bookmark is not a folder');
  assert.ok(x.addedAt > 0 && x.updatedAt === x.addedAt);
});

test('bookmarks: only web pages and the browser\'s own pages can be bookmarked', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'about:blank', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/x', '', 'tagent-browser://other']) assert.equal(bookmarkableUrl(bad), '', bad);
  assert.equal(bookmarkableUrl('https://a.test'), 'https://a.test/');
  assert.equal(bookmarkableUrl('tagent-browser://history'), 'tagent-browser://history');
  const store = createBookmarkStore({ dir: tmp(), fs });
  assert.equal(store.add({ url: 'javascript:alert(1)' }), null);
  const item = store.add({ url: 'https://a.test/page', title: '  \u0007Hello\n ' });
  assert.equal(item.title, 'Hello');
  assert.equal(store.add({ url: 'https://b.test/' }).title, 'https://b.test/', 'no title: the address');
});

test('bookmarks: update, move (no cycles), delete with undo, toggle by address', () => {
  const { now, tick } = clock();
  const store = createBookmarkStore({ dir: tmp(), fs, now, newId: counter() });
  const f1 = store.addFolder({ title: 'F1' });
  const f2 = store.addFolder({ title: 'F2', parentId: f1.id });
  const a = store.add({ title: 'A', url: 'https://a.test/', parentId: f2.id });
  tick(10);
  assert.equal(store.update(a.id, { title: 'A2', url: 'https://a2.test/x' }).url, 'https://a2.test/x');
  assert.ok(store.get(a.id).updatedAt > a.updatedAt);
  assert.equal(store.update(a.id, { url: 'javascript:1' }), null);
  assert.equal(store.get(a.id).title, 'A2', 'a refused patch changes nothing');
  assert.equal(store.move(f1.id, { parentId: f2.id }), null, 'a folder cannot go into its own folder');
  assert.equal(store.move(f1.id, { parentId: f1.id }), null);
  assert.equal(store.move(a.id, { parentId: OTHER }).parentId, OTHER);
  assert.deepEqual(store.children(OTHER).map(item => item.id), [a.id]);
  // delete a folder with content, then undo
  store.move(a.id, { parentId: f2.id });
  tick(10);
  const removed = store.remove(f1.id);
  assert.deepEqual(removed.sort(), [a.id, f1.id, f2.id].sort());
  assert.deepEqual(store.children(BAR), []);
  assert.equal(store.get(a.id), null);
  assert.equal(store.findByUrl('https://a2.test/x'), null);
  assert.equal(store.restore(removed), 3);
  assert.equal(store.get(a.id).parentId, f2.id);
  assert.deepEqual(store.children(BAR).map(item => item.id), [f1.id]);
  // toggle: the star
  const first = store.toggle({ url: 'https://s.test/', title: 'S' });
  assert.equal(first.bookmarked, true);
  assert.equal(first.bookmark.parentId, BAR);
  const second = store.toggle({ url: 'https://s.test/' });
  assert.equal(second.bookmarked, false);
  assert.deepEqual(second.removed, [first.bookmark.id]);
  assert.equal(store.findByUrl('https://s.test/'), null);
  assert.equal(store.toggle({ url: 'javascript:1' }).bookmarked, false);
});

test('bookmarks: restore after the folder is gone puts the record in Other bookmarks', () => {
  const store = createBookmarkStore({ dir: tmp(), fs, newId: counter() });
  const folder = store.addFolder({ title: 'F' });
  const a = store.add({ url: 'https://a.test/', parentId: folder.id });
  const ids = store.remove(folder.id);
  assert.equal(store.restore([a.id]), 1);
  assert.equal(store.get(a.id).parentId, OTHER);
  assert.equal(store.get(folder.id), null);
  assert.equal(ids.length, 2);
});

test('bookmarks: the file is written atomically, read back, and a damaged one gives an empty store', () => {
  const dir = tmp();
  const clockA = clock();
  const store = createBookmarkStore({ dir, fs, now: clockA.now, newId: counter() });
  store.add({ title: 'A', url: 'https://a.test/' });
  const folder = store.addFolder({ title: 'F' });
  store.add({ title: 'B', url: 'https://b.test/', parentId: folder.id });
  assert.ok(!fs.existsSync(`${store.file}.tmp`));
  assert.equal(JSON.parse(fs.readFileSync(store.file, 'utf8')).version, 1);
  assert.equal((fs.statSync(store.file).mode & 0o777), 0o600);
  const again = createBookmarkStore({ dir, fs, now: clockA.now });
  assert.deepEqual(again.all().map(item => item.title).sort(), ['A', 'B', 'F']);
  assert.equal(again.tree()[0].children[1].children[0].title, 'B');
  fs.writeFileSync(store.file, '{ not json');
  assert.deepEqual(createBookmarkStore({ dir, fs }).all(), []);
  fs.writeFileSync(store.file, JSON.stringify({ version: 1, records: [{ id: 'x', kind: 'bookmark', url: 'javascript:1' }, { id: 'bar', kind: 'folder' }, 5, { id: 'ok', kind: 'bookmark', url: 'https://ok.test/', title: 'Ok' }] }));
  assert.deepEqual(createBookmarkStore({ dir, fs }).all().map(item => item.id), ['ok'], 'bad records and the fixed folders are dropped');
});

test('bookmarks: a failed write keeps the list in memory and does not throw', () => {
  const failing = { ...fs, writeFileSync: () => { throw new Error('disk full'); } };
  const store = createBookmarkStore({ dir: tmp(), fs: failing });
  assert.ok(store.add({ url: 'https://a.test/' }));
  assert.equal(store.all().length, 1);
});

test('bookmarks: tombstones older than 180 days are dropped when the file is read', () => {
  const dir = tmp();
  const c = clock();
  const store = createBookmarkStore({ dir, fs, now: c.now, newId: counter() });
  const a = store.add({ url: 'https://a.test/' });
  const b = store.add({ url: 'https://b.test/' });
  store.remove(a.id);
  c.tick(181 * 24 * 60 * 60 * 1000);
  const again = createBookmarkStore({ dir, fs, now: c.now });
  assert.deepEqual(again.exportRecords().map(item => item.id), [b.id]);
});

test('bookmarks: merge keeps the newer record per id, a deletion wins over an older edit, and both orders give the same result', () => {
  const make = (id, now, newId) => createBookmarkStore({ dir: tmp(), fs, now, newId });
  const c1 = clock(1000);
  const left = make('left', c1.now, counter());
  const a = left.add({ title: 'A', url: 'https://a.test/' });
  const b = left.add({ title: 'B', url: 'https://b.test/' });
  const shared = left.exportRecords();
  const right = make('right', clock(1000).now, counter());
  right.merge(shared);
  assert.deepEqual(right.exportRecords().sort((x, y) => (x.id < y.id ? -1 : 1)), shared.slice().sort((x, y) => (x.id < y.id ? -1 : 1)));
  // the left engine renames A later; the right engine deletes B later and adds C
  c1.tick(100);
  left.update(a.id, { title: 'A left' });
  const c2 = clock(1200);
  const right2 = make('right2', c2.now, () => 'idC');
  right2.merge(shared);
  right2.remove(b.id);
  right2.add({ title: 'C', url: 'https://c.test/' });
  const toLeft = createBookmarkStore({ dir: tmp(), fs });
  toLeft.merge(left.exportRecords());
  toLeft.merge(right2.exportRecords());
  const toRight = createBookmarkStore({ dir: tmp(), fs });
  toRight.merge(right2.exportRecords());
  toRight.merge(left.exportRecords());
  const text = store => JSON.stringify(store.exportRecords().sort((x, y) => (x.id < y.id ? -1 : 1)));
  assert.equal(text(toLeft), text(toRight), 'the order of the merges does not matter');
  assert.deepEqual(toLeft.all().map(item => item.title).sort(), ['A left', 'C']);
  assert.equal(toLeft.get(b.id), null, 'the deletion arrived');
  // the tie rule is the same on both sides
  const x = { id: 'a', updatedAt: 5, title: 'x' };
  const y = { id: 'a', updatedAt: 5, title: 'y' };
  assert.equal(newerRecord(x, y), newerRecord(y, x));
  assert.equal(left.merge([{ id: 'junk' }, null, 5]), 0);
});

test('bookmarks: search finds every word in the title or the address', () => {
  const store = createBookmarkStore({ dir: tmp(), fs, newId: counter() });
  store.add({ title: 'Rust book', url: 'https://doc.rust-lang.org/book/' });
  store.add({ title: 'Cooking', url: 'https://food.test/rust-remover' });
  assert.deepEqual(store.search('rust book').map(item => item.title), ['Rust book']);
  assert.equal(store.search('rust').length, 2);
  assert.deepEqual(store.search('   '), []);
});

// ---- the sync ----

const record = (id, updatedAt, extra = {}) => ({ id, kind: 'bookmark', parentId: 'bar', position: 1, title: id, url: `https://${id}.test/`, addedAt: 1, updatedAt, ...extra });
const engine = (options = {}) => {
  const changes = [];
  const service = createBrowserBookmarks({ db: memoryDb(), changed: () => changes.push(1), ...options });
  return { ...service, changes };
};
const ids = value => value.records.map(item => `${item.id}:${item.title}${item.deleted ? ':deleted' : ''}`);

test('sync between engines: both sides keep everything, the newer wins per record, a deletion stays, and it settles', () => {
  const now = Date.now();
  const a = engine();
  const b = engine();
  a.syncFromApp([record('bk_1', now, { title: 'old' }), record('bk_2', now)]);
  b.syncFromApp([record('bk_1', now + 5, { title: 'new' }), record('bk_3', now)]);
  b.syncFromApp([record('bk_3', now + 9, { deleted: true })]);
  assert.equal(b.importFromSync(a.exportForSync()), true);
  assert.equal(b.aheadOfSync(a.exportForSync()), true);
  a.importFromSync(b.exportForSync());
  assert.deepEqual(ids(a.exportForSync()), ['bk_1:new', 'bk_2:bk_2', 'bk_3:bk_3:deleted']);
  assert.deepEqual(a.exportForSync(), b.exportForSync());
  assert.equal(a.aheadOfSync(b.exportForSync()), false);
  assert.equal(b.importFromSync(a.exportForSync()), false, 'nothing loops');
  assert.equal(a.importFromSync(null), false);
  assert.equal(a.changes.length, 1, 'only the app\'s change calls the hook');
});

test('sync: old deletions are dropped, everything is kept, and only the part for older engines is capped', () => {
  const now = Date.now();
  const service = engine({ capBytes: 400 });
  const out = service.syncFromApp([record('bk_1', now), record('bk_2', now), record('bk_3', now), record('bk_old', 1, { deleted: true })]);
  assert.equal(out.records.length, 3);
  assert.equal(out.skipped, 0);
  assert.equal(service.exportForSync().records.length, 2);
  assert.equal(service.syncFromApp([record('bk_1', now + 1, { title: 'x' })]).records[0].title, 'x', 'a change of a held record always fits');
});

test('two folders moved into each other on two engines: nothing is hidden, and both engines pick the same repair', () => {
  const now = Date.now();
  const dir = (id, parentId, updatedAt) => ({ id, kind: 'folder', parentId, position: 1, title: id, addedAt: 1, updatedAt });
  const one = createBookmarkStore({ dir: tmp(), fs });
  const two = createBookmarkStore({ dir: tmp(), fs });
  one.merge([dir('bk_a', 'bk_b', now + 1), dir('bk_b', 'bar', now)]);
  one.merge([dir('bk_b', 'bk_a', now + 2)]);
  two.merge([dir('bk_b', 'bk_a', now + 2), dir('bk_a', 'bar', now)]);
  two.merge([dir('bk_a', 'bk_b', now + 1)]);
  for (const store of [one, two]) {
    assert.equal(store.get('bk_a').parentId, OTHER);
    assert.equal(store.get('bk_b').parentId, 'bk_a');
  }
});

async function listen(router) {
  const app = express();
  app.use('/api/browser-ext/bookmarks', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('the sync route takes the app\'s pairing token only; another token or a web page is refused', async t => {
  const service = engine();
  const { server, base } = await listen(createBrowserBookmarksRouter({ bridge: () => ({ isAppToken: token => token === 'tab_good' }), bookmarks: () => service }));
  t.after(() => server.close());
  service.syncFromApp([record('bk_theirs', Date.now())]);
  const post = (headers, records = []) => fetch(`${base}/api/browser-ext/bookmarks`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ records }) });
  const answer = await post({ authorization: 'Bearer tab_good' }, [record('bk_mine', Date.now())]);
  assert.equal(answer.status, 200);
  assert.deepEqual((await answer.json()).records.map(item => item.id).sort(), ['bk_mine', 'bk_theirs']);
  const changes = service.changes.length;
  assert.equal((await post({ authorization: 'Bearer tab_good' }, service.exportForSync().records)).status, 200);
  assert.equal(service.changes.length, changes, 'a second round changes nothing');
  assert.equal((await post({ authorization: 'Bearer tab_other' })).status, 401);
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ authorization: 'Bearer tab_good', origin: 'https://web.test' })).status, 403);
});

test('the sync route with the real bridge: a paired app syncs; an extension token and a wrong token are refused', async t => {
  const bridge = createBrowserBridge({ db: memoryDb(), serverName: () => 'T01', log: () => {} });
  t.after(() => bridge.closeAll());
  const pairAs = kind => bridge.pair({ code: bridge.createPairCode().code, kind }).token;
  const app = pairAs('app');
  const extension = pairAs('extension');
  const service = engine();
  const { server, base } = await listen(createBrowserBookmarksRouter({ bridge: () => bridge, bookmarks: () => service }));
  t.after(() => server.close());
  const call = (token, method) => fetch(`${base}/api/browser-ext/bookmarks`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(method === 'POST' ? { body: JSON.stringify({ records: [record('bk_mine', Date.now())] }) } : {}),
  });
  const posted = await call(app, 'POST');
  assert.equal(posted.status, 200);
  assert.deepEqual((await posted.json()).records.map(item => item.id), ['bk_mine']);
  const got = await call(app, 'GET');
  assert.equal(got.status, 200);
  assert.equal((await got.json()).total, 1);
  for (const token of [extension, `${app}x`, 'tab_wrong']) {
    assert.equal((await call(token, 'GET')).status, 401);
    assert.equal((await call(token, 'POST')).status, 401);
  }
});

test('a failing token check answers a JSON error without a stack trace', async t => {
  const bridge = () => ({ isAppToken: () => { throw new TypeError('secret detail'); } });
  const { server, base } = await listen(createBrowserBookmarksRouter({ bridge, bookmarks: () => engine() }));
  t.after(() => server.close());
  const answer = await fetch(`${base}/api/browser-ext/bookmarks`, { headers: { authorization: 'Bearer tab_any' } });
  assert.equal(answer.status, 500);
  assert.deepEqual(await answer.json(), { error: 'INTERNAL_ERROR', message: 'Internal error' });
});

// Routes and services call the bridge by name; a method left out of the factory's returned object fails only at run time.
test('every bridge method that routes and services call is on the object the factory returns', t => {
  const bridge = createBrowserBridge({ db: memoryDb(), serverName: () => 'T01', log: () => {} });
  t.after(() => bridge.closeAll());
  const root = path.join(__dirname, '..');
  const files = ['server.js', ...['routes', 'services'].flatMap(dir => fs.readdirSync(path.join(root, dir), { recursive: true })
    .filter(name => name.endsWith('.js') && name !== 'browser-bridge.js').map(name => path.join(dir, name)))];
  const called = new Set();
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (!/browser/i.test(file) && !source.includes('browser-bridge')) continue;
    for (const [, name] of source.matchAll(/\b(?:bridge|browserBridge)(?:\(\))?\??\.([A-Za-z_]\w*)/g)) if (name !== 'js') called.add(name);
  }
  assert.ok(called.has('isAppToken'), 'the scan finds the calls');
  assert.deepEqual([...called].filter(name => typeof bridge[name] !== 'function').sort(), []);
});
