// The bookmark sync in buckets (services/bookmark-chunk-sync.js, services/browser-bookmarks.js): 30,000 bookmarks from an app to its engine and on to
// linked engines, one change, concurrent edits, deletions, older apps and engines, the bound. "Bookmark sync" in docs/design/browser-app-data.md.
// With T_BROWSER_DIR the app's own sync (main/bookmark-sync.js) of that checkout drives the app side.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const contract = require('../lib/browser-app-contract/bookmarks');
const { createBrowserBookmarks, KEY, chunkKey } = require('../services/browser-bookmarks');
const { createBookmarkChunkSync, CAPABILITY } = require('../services/bookmark-chunk-sync');
const { createBrowserBookmarksRouter } = require('../routes/browser-ext');
const { memoryDb } = require('./helpers/fake-browser-ext');

const { createBookmarkStore, bucketOf, BAR, OTHER, BUCKETS } = contract;
const browser = process.env.T_BROWSER_DIR;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bookmark-chunks-'));
const quiet = { warn() {} };
const START = Date.now() - 1_000_000;

// `count` bookmarks in 100 folders (two levels), the folders last, as the worst order for a transfer in parts.
function library(count) {
  const folders = Array.from({ length: 100 }, (_, i) => ({ id: `bk_folder_${i}`, kind: 'folder', parentId: i < 10 ? BAR : `bk_folder_${i % 10}`, position: i, title: `Folder ${i}`, addedAt: START, updatedAt: START }));
  const marks = Array.from({ length: count }, (_, i) => ({ id: `bk_${crypto.createHash('sha256').update(`mark ${i}`).digest('hex').slice(0, 32)}`, kind: 'bookmark', parentId: `bk_folder_${i % 100}`, position: i, title: `Bookmark number ${i} about something`, url: `https://site-${i % 500}.example.test/articles/${i}`, addedAt: START + i, updatedAt: START + i }));
  return [...marks, ...folders];
}
const canonical = records => JSON.stringify(records.map(record => contract.cleanRecord(record)).sort((a, b) => (a.id < b.id ? -1 : 1)));

// Engines joined by fake links: the request function calls the other side's two routes directly.
function network(names, options = {}) {
  const sides = {};
  const traffic = [];
  for (const name of names) {
    const db = memoryDb();
    const writes = [];
    const spy = { prepare: sql => { const statement = db.prepare(sql); return /INSERT|DELETE/.test(sql) ? { run: (...args) => { writes.push(args[0]); return statement.run(...args); } } : statement; }, transaction: work => db.transaction(work) };
    sides[name] = { name, db: spy, writes, peers: [] };
    sides[name].bookmarks = createBrowserBookmarks({ db: spy, changed: () => {}, log: quiet, ...(options[name] || {}) });
  }
  for (const side of Object.values(sides)) {
    const serviceLinks = { peers: () => side.peers, onChange: () => () => {} };
    side.sync = createBookmarkChunkSync({
      bookmarks: side.bookmarks, serviceLinks, log: quiet, identity: () => `engine-${side.name}`,
      linkKeys: { publicKey: () => 'k'.repeat(43), linkKey: () => Buffer.alloc(32, 7) },
      request: async (baseUrl, route, token, opts = {}) => {
        const target = sides[baseUrl];
        const url = new URL(route, 'http://x');
        const wire = value => JSON.parse(JSON.stringify(value));
        const link = { id: `link-${[side.name, target.name].sort().join('')}` };
        let answer;
        if (url.pathname === '/v1/info') answer = { capabilities: target.old ? [] : [CAPABILITY] };
        else if (opts.method === 'POST') answer = target.sync.engineExchange(link, wire(opts.body));
        else answer = target.sync.engineDigests(link, url.searchParams.get('public_key'));
        traffic.push({ from: side.name, to: target.name, path: url.pathname, bytes: (opts.body ? JSON.stringify(opts.body).length : 0) + JSON.stringify(answer).length });
        return wire(answer);
      },
    });
  }
  const link = (a, b) => {
    const id = `link-${[a, b].sort().join('')}`;
    sides[a].peers.push({ id, name: b, baseUrl: b, online: true, token: 't' });
    sides[b].peers.push({ id, name: a, baseUrl: a, online: true, token: 't' });
  };
  return { sides, link, traffic };
}
const peer = (side, name) => side.peers.find(candidate => candidate.name === name);

test('30,000 bookmarks reach a second and a third engine; a change moves one bucket only; edits and deletions merge', async () => {
  const { sides, link, traffic } = network(['a', 'b', 'c']);
  const { a, b, c } = sides;
  link('a', 'b');
  link('b', 'c');
  const records = library(30_000);
  let from = performance.now();
  a.bookmarks.receive(records);
  await a.sync.syncPeer(peer(a, 'b'));
  await b.sync.syncPeer(peer(b, 'c'));
  console.log(`first sync of 30,000 over two links: ${Math.round(performance.now() - from)} ms, ${traffic.length} requests, ${Math.round(traffic.reduce((sum, t) => sum + t.bytes, 0) / 1e5) / 10} MB`);
  assert.equal(canonical(b.bookmarks.all()), canonical(records));
  assert.equal(canonical(c.bookmarks.all()), canonical(records));
  assert.equal(a.bookmarks.exportForSync().records.length < 30_100, true);
  assert.ok(Buffer.byteLength(JSON.stringify(b.bookmarks.exportForSync())) <= 2.1 * 1024 * 1024, 'what older engines get stays bounded');

  traffic.length = 0;
  for (const side of [a, b, c]) side.writes.length = 0;
  const one = { ...records[1234], title: 'Renamed', updatedAt: START + 500_000 };
  from = performance.now();
  a.bookmarks.receive([one]);
  await a.sync.syncPeer(peer(a, 'b'));
  await b.sync.syncPeer(peer(b, 'c'));
  console.log(`one change over two links: ${Math.round(performance.now() - from)} ms, ${traffic.length} requests, ${Math.round(traffic.reduce((sum, t) => sum + t.bytes, 0) / 1024)} KB`);
  assert.equal(c.bookmarks.recordById(one.id).title, 'Renamed');
  for (const side of [a, b, c]) assert.deepEqual([...new Set(side.writes)].filter(key => key.startsWith(chunkKey(''))), [chunkKey(bucketOf(one.id))]);
  assert.ok(traffic.reduce((sum, t) => sum + t.bytes, 0) < 300 * 1024);

  // Concurrent edits of different records and of one record, and a deletion, on both ends.
  a.bookmarks.receive([{ ...records[1], title: 'from a', updatedAt: START + 600_000 }, { ...records[2], title: 'older', updatedAt: START + 600_000 }, { ...records[3], deleted: true, updatedAt: START + 600_000 }]);
  c.bookmarks.receive([{ ...records[4], title: 'from c', updatedAt: START + 600_000 }, { ...records[2], title: 'newer', updatedAt: START + 700_000 }]);
  for (let i = 0; i < 2; i++) { await a.sync.syncPeer(peer(a, 'b')); await c.sync.syncPeer(peer(c, 'b')); }
  for (const side of [a, b, c]) {
    assert.deepEqual([1, 2, 4].map(i => side.bookmarks.recordById(records[i].id).title), ['from a', 'newer', 'from c']);
    assert.equal(side.bookmarks.recordById(records[3].id).deleted, true);
  }
  assert.equal(canonical(a.bookmarks.all()), canonical(c.bookmarks.all()));
  traffic.length = 0;
  await a.sync.syncPeer(peer(a, 'b'));
  assert.deepEqual(traffic.map(t => t.path), ['/v1/info', '/v1/browser-bookmarks'], 'in step: digests only');

  // A new engine object on the same database reads the rows back.
  assert.deepEqual(createBrowserBookmarks({ db: a.db }).digests(), a.bookmarks.digests());
});

test('an engine without buckets is left to settings sync; its bounded part keeps changes and deletions, and folders', () => {
  const { sides } = network(['a'], { a: { capBytes: 20_000 } });
  const service = sides.a.bookmarks;
  const records = library(1000);
  service.receive(records);
  const part = service.exportForSync().records;
  assert.ok(Buffer.byteLength(JSON.stringify(part)) <= 21_000 && part.length > 20);
  const held = new Set(part.map(record => record.id));
  for (const record of part) assert.ok(record.parentId === BAR || held.has(record.parentId), 'no record without its folder');
  const mark = part.find(record => record.kind === 'bookmark');
  service.receive([{ ...mark, deleted: true, updatedAt: START + 5000 }]);
  assert.equal(service.exportForSync().records.find(record => record.id === mark.id).deleted, true);
  // Moved into a folder that was not in the part: the folder goes along.
  const outside = records.find(record => record.kind === 'folder' && !held.has(record.id));
  const second = part.filter(record => record.kind === 'bookmark')[1];
  service.receive([{ ...second, parentId: outside.id, updatedAt: START + 5000 }]);
  assert.ok(service.exportForSync().records.some(record => record.id === outside.id));
  // What an older engine sends is taken whole, and it is then not ahead.
  const theirs = { id: 'bk_old_engine', kind: 'bookmark', parentId: BAR, position: 1, title: 'T', url: 'https://old.test/', addedAt: START, updatedAt: START };
  assert.equal(service.importFromSync({ records: [theirs] }), true);
  assert.ok(service.recordById(theirs.id));
  assert.equal(service.aheadOfSync(service.exportForSync()), false);
  assert.equal(service.importFromSync({ records: [theirs] }), false);
});

test('the one row of an older version becomes part of the set, also after a downgrade', () => {
  const db = memoryDb();
  const [mark] = library(1);
  const row = records => db.prepare('INSERT INTO system_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify({ records }));
  row([mark]);
  assert.deepEqual(createBrowserBookmarks({ db }).all().map(record => record.id), [mark.id]);
  row([{ ...mark, title: 'changed by the older version', updatedAt: mark.updatedAt + 5 }]);
  assert.equal(createBrowserBookmarks({ db }).all()[0].title, 'changed by the older version');
});

test('the bound: no new record over it, changes still go through, and it is said', () => {
  const warnings = [];
  const service = createBrowserBookmarks({ db: memoryDb(), changed: () => {}, maxRecords: 150, log: { warn: line => warnings.push(line) } });
  const records = library(100);
  const out = service.receive(records);
  assert.deepEqual([out.skipped, service.total()], [50, 150]);
  assert.equal(service.receive([{ ...records[0], title: 'x', updatedAt: START + 9 }]).count, 1);
  assert.equal(warnings.length, 1);
  const store = createBookmarkStore({ dir: tmp(), fs, maxRecords: 2 });
  store.add({ url: 'https://a.test/' });
  store.add({ url: 'https://b.test/' });
  assert.equal(store.add({ url: 'https://c.test/' }), null);
  assert.equal(store.merge(records.slice(0, 3)), 0);
  assert.equal(store.status().full, true);
});

test('the engine routes take a live link token only', async t => {
  const { createEngineBookmarkSyncRouter } = require('../routes/bookmark-sync');
  const app = express();
  app.use(express.json());
  app.use('/v1/browser-bookmarks', createEngineBookmarkSyncRouter({
    service: { engineDigests: () => ({ ok: 1 }), engineExchange: () => ({ ok: 2 }) },
    serviceLinks: { linkForToken: token => (token === 'linked' ? { id: 'l' } : null) },
    requireEngineAuth: () => (req, res, next) => { req.engineAuth = { tokenId: req.get('x-token') }; next(); },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const at = `http://127.0.0.1:${server.address().port}/v1/browser-bookmarks`;
  assert.equal((await fetch(at, { headers: { 'x-token': 'linked' } })).status, 200);
  assert.equal((await fetch(at, { headers: { 'x-token': 'other' } })).status, 403);
  assert.equal((await fetch(`${at}/exchange`, { method: 'POST', headers: { 'x-token': 'other' } })).status, 403);
});

// ---- the app (of the t-browser checkout) and its engine ----
async function serve(t, router) {
  const app = express();
  app.use('/api/browser-ext/bookmarks', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('the app syncs 30,000 bookmarks with its engine and on to a second one; an older app and an older engine keep working', { skip: !browser && 'set T_BROWSER_DIR to a t-browser checkout' }, async t => {
  const appStore = require(path.join(browser, 'main', 'bookmarks')).createBookmarkStore;
  const { createBookmarkSync } = require(path.join(browser, 'main', 'bookmark-sync'));
  const { sides, link } = network(['a', 'b']);
  link('a', 'b');
  const router = service => createBrowserBookmarksRouter({ bridge: () => ({ isAppToken: () => true }), bookmarks: () => service });
  const paths = [];
  const appOf = async (url, store = appStore({ dir: tmp(), fs })) => {
    const dataHome = tmp();
    fs.writeFileSync(path.join(dataHome, 'app.json'), JSON.stringify({ url }));
    const sync = createBookmarkSync({ store, fs, dataHome: () => dataHome, tokenStore: { load: () => ({ token: 'tab_x' }) }, log: () => {}, fetchImpl: (address, options) => { paths.push(`${options.method} ${new URL(address).pathname}`); return fetch(address, options); } });
    return { store, sync };
  };
  const urlA = await serve(t, router(sides.a.bookmarks));
  const urlB = await serve(t, router(sides.b.bookmarks));
  const first = await appOf(urlA);
  const records = library(30_000);
  first.store.merge(records);
  let from = performance.now();
  assert.equal(await first.sync.sync(), 'ok');
  console.log(`first sync app to engine, 30,000: ${Math.round(performance.now() - from)} ms, ${paths.length} requests`);
  await sides.a.sync.syncPeer(peer(sides.a, 'b'));
  const second = await appOf(urlB);
  from = performance.now();
  assert.equal(await second.sync.sync(), 'ok');
  console.log(`first sync engine to a new app, 30,000: ${Math.round(performance.now() - from)} ms`);
  assert.equal(canonical(second.store.exportRecords()), canonical(records));

  const id = records[77].id;
  second.store.update(id, { title: 'Renamed' });
  paths.length = 0;
  from = performance.now();
  await second.sync.sync();
  await sides.b.sync.syncPeer(peer(sides.b, 'a'));
  await first.sync.sync();
  console.log(`one change, app to app over two engines: ${Math.round(performance.now() - from)} ms`);
  assert.equal(first.store.get(id).title, 'Renamed');
  const removed = first.store.remove('bk_folder_1');
  await first.sync.sync();
  await sides.a.sync.syncPeer(peer(sides.a, 'b'));
  await second.sync.sync();
  assert.ok(removed.length > 300 && second.store.get(removed[5]) === null);
  assert.equal(second.store.children(OTHER).length, 0, 'nothing was moved for a folder that was on its way');

  // An older app: one POST of everything, the whole set back.
  const answer = await (await fetch(`${urlA}/api/browser-ext/bookmarks`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tab_x' }, body: '{"records":[]}' })).json();
  assert.equal(answer.records.length, sides.a.bookmarks.total());

  // An older engine: 405 to GET, a 2 MB set, everything kept in the app.
  const held = new Map();
  const old = express.Router();
  old.use((req, res, next) => (req.method === 'POST' ? next() : res.status(405).json({})));
  old.post('/', express.json({ limit: '24mb' }), (req, res) => {
    let bytes = [...held.values()].reduce((sum, record) => sum + JSON.stringify(record).length, 0);
    let skipped = 0;
    for (const record of req.body.records) {
      if (!held.has(record.id) && bytes + JSON.stringify(record).length > 2 * 1024 * 1024) { skipped++; continue; }
      if (!held.has(record.id)) bytes += JSON.stringify(record).length;
      held.set(record.id, record);
    }
    res.json({ records: [...held.values()], skipped });
  });
  const third = await appOf(await serve(t, old));
  third.store.merge(records);
  assert.equal(await third.sync.sync(), 'ok');
  assert.equal(third.store.exportRecords().length, records.length);
  assert.equal(third.store.status().oldEngine, true);
  assert.equal(third.store.status().notSynced, records.length - held.size);
  assert.equal(third.store.children(OTHER).length, 0);
  assert.equal(BUCKETS, 256);
});
