'use strict';
// Pins of the shared clipboard and "Clear unpinned": the letters, the limit, delete and restore, the merge between two engines, a peer that does not
// know pins, the routes of the page, the Android app and `tcli clip` ("Pins" in docs/design/shared-clipboard.md). The pasteboard is never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

process.env.TAGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-pins-home-'));
const express = require('express');
const Database = require('better-sqlite3');
const { createClipboardStore, ensureTable, PIN_LETTERS } = require('../services/clipboard-store');
const { createSharedClipboard } = require('../services/shared-clipboard');
const { createClipboardSync } = require('../services/clipboard-sync');
const { createUndoDeletes } = require('../services/undo-deletes');
const { createClipboardRouter, createClipboardRelayRouter } = require('../routes/clipboard');
const { createClipboardPhones } = require('../services/clipboard-phones');
const tcli = require('../scripts/tcli');

const quiet = { warn() {}, info() {} };
const PHONE = { kind: 'phone', id: 'p1', name: 'Pixel' };

function engine(t, id, { clock = { at: 1_000_000 } } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-pins-blobs-'));
  const now = () => clock.at;
  const undo = createUndoDeletes({ db, now, setTimer: () => null, clearTimer: () => {} });
  const store = createClipboardStore({ db, dir, now, selfId: () => id, undo });
  const written = [];
  const clipboard = createSharedClipboard({
    db, store, now, identity: () => ({ instance_id: id, name: id.toUpperCase() }), enabled: () => true,
    watcherFor: () => ({ state: 'running', error: '', start() {}, stop() {}, write(content) { written.push(content); return true; } }),
  });
  t.after(() => { clipboard.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const add = (text, source = PHONE) => { clock.at += 1000; return store.add({ kind: 'text', text }, source).row; };
  return { id, db, store, clipboard, written, clock, add };
}
const shown = e => e.store.list({ limit: 200 }).entries.map(entry => `${entry.pin || '-'}:${entry.text}`);

test('a pin takes the first free letter, at most 19; unpinning frees it; pinned come first in the order of pinning', t => {
  const a = engine(t, 'aaa');
  const rows = Array.from({ length: 21 }, (_, i) => a.add(`t${i}`));
  assert.equal(PIN_LETTERS, 'bcdefghijklmnorstux');
  assert.equal(a.store.setPin(rows[0].id, true).pin, 'b');
  assert.equal(a.store.setPin(rows[1].id, true).pin, 'c');
  const seq = a.store.maxSeq();
  assert.equal(a.store.setPin(rows[1].id, true).pin, 'c');
  assert.equal(a.store.maxSeq(), seq, 'the same again changes nothing');
  assert.equal(a.store.setPin(rows[0].id, false).pin, '');
  assert.equal(a.store.setPin(rows[2].id, true).pin, 'b', 'the freed letter');
  assert.deepEqual(shown(a).slice(0, 3), ['c:t1', 'b:t2', '-:t20']);
  for (let i = 3; i < 20; i += 1) a.store.setPin(rows[i].id, true);
  assert.equal(a.store.pins().length, 19);
  assert.equal(new Set(a.store.pins().map(entry => entry.pin)).size, 19);
  assert.throws(() => a.store.setPin(rows[20].id, true), error => error.code === 'CLIPBOARD_PIN_LIMIT' && error.statusCode === 409 && error.message === 'No more than 19 entries can be pinned.');
  assert.throws(() => a.store.setPin('nope', true), error => error.statusCode === 404);
  assert.throws(() => a.store.setPin(rows[20].id, 'yes'), error => error.code === 'VALIDATION_FAILED');
  // Pinned entries do not count toward the page, and `before` pages the history only.
  const first = a.store.list({ limit: 1 });
  assert.equal(first.pins.length, 19);
  assert.equal(first.entries.length, 20);
  assert.equal(first.more, true);
  const next = a.store.list({ limit: 1, before: first.entries.at(-1).created_at });
  assert.deepEqual([next.entries.map(entry => entry.text), next.pins.length], [['t0'], 19]);
});

test('deleting a pinned entry removes the pin; Undo brings both back, with another letter when its own is taken', t => {
  const a = engine(t, 'aaa');
  const [one, two, three] = ['one', 'two', 'three'].map(text => a.add(text));
  a.store.setPin(one.id, true);
  a.store.remove(one.id);
  assert.deepEqual([a.store.get(one.id).pin, a.store.pins().length], ['', 0]);
  a.clock.at += 1;
  assert.equal(a.store.restore(one.id).pin, 'b');
  a.store.remove(one.id);
  a.store.setPin(two.id, true);
  assert.equal(a.store.get(two.id).pin, 'b', 'a deleted entry holds no letter');
  assert.equal(a.store.restore(one.id).pin, 'c');
  a.store.remove(three.id);
  assert.equal(a.store.restore(three.id).pin, '');
});

test('clear unpinned keeps the pinned entries and cannot be undone; clear all takes the pins too', t => {
  const a = engine(t, 'aaa');
  const [one, two, three] = ['one', 'two', 'three'].map(text => a.add(text));
  a.store.setPin(two.id, true);
  a.store.remove(three.id);
  assert.equal(a.store.clearUnpinned(), 1);
  assert.deepEqual(shown(a), ['b:two']);
  assert.throws(() => a.store.restore(one.id));
  assert.throws(() => a.store.restore(three.id), 'an entry deleted before the clear is gone too');
  assert.equal(a.store.clearAll(), 1);
  assert.deepEqual(shown(a), []);
});

// Two or more engines linked in memory; `old` names engines that run the version without pins.
function mesh(t, engines, { old = [] } = {}) {
  const syncs = {};
  const linkKey = Buffer.alloc(32, 3);
  const online = new Set(engines.map(e => e.id));
  const strip = row => { const { pin, pinned_at: at, pin_updated_at: updated, pin_updated_by: by, ...rest } = row; return rest; };
  const linkId = (x, y) => [x, y].sort().join('-'); // one link, one id on both sides
  const request = from => async (baseUrl, route, token, { method = 'GET', body } = {}) => {
    const target = syncs[baseUrl];
    const link = { id: linkId(from, baseUrl), peer_instance_id: from };
    const run = { '/v1/clipboard/status': 'engineStatus', '/v1/clipboard/pull': 'enginePull', '/v1/clipboard/blob': 'engineBlob', '/v1/clipboard/poke': 'enginePoke' }[route];
    const answer = JSON.parse(JSON.stringify(target[run](link, body === undefined ? undefined : JSON.parse(JSON.stringify(body)))));
    if (route.endsWith('/status') && old.includes(baseUrl)) delete answer.pins;
    return answer;
  };
  const make = self => {
    // An old engine keeps no pin of what it takes; its pages carry none.
    if (old.includes(self.id)) {
      const { mergeRow, exportPage } = self.store;
      self.store.mergeRow = row => mergeRow(strip(row));
      self.store.exportPage = (...args) => { const page = exportPage(...args); delete page.clear_unpinned; return { ...page, entries: page.entries.map(strip) }; };
      self.store.mergeClearUnpinned = () => false;
    }
    return createClipboardSync({
      db: self.db, clipboard: self.clipboard, request: request(self.id), identity: () => ({ instance_id: self.id, name: self.id }),
      serviceLinks: { peers: () => engines.filter(e => e.id !== self.id).map(e => ({ id: linkId(self.id, e.id), name: e.id, online: online.has(self.id) && online.has(e.id), baseUrl: e.id, token: 't', instanceId: e.id })), onChange: () => () => {} },
      linkKeys: { publicKey: () => 'k'.repeat(43), linkKey: () => linkKey }, log: quiet, intervalMs: 3_600_000, debounceMs: 5,
    });
  };
  for (const e of engines) syncs[e.id] = make(e);
  for (const e of engines) syncs[e.id].start();
  t.after(() => { for (const sync of Object.values(syncs)) sync.stop(); });
  const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise(resolve => setTimeout(resolve, 10)); };
  const all = async () => { for (let i = 0; i < 3; i += 1) { for (const sync of Object.values(syncs)) await sync.syncAll(); await settle(); } };
  return { syncs, online, all, settle };
}

test('pins travel between engines, the later change wins, and pins are not put on a clipboard', async t => {
  const clock = { at: 5_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  const net = mesh(t, [a, b]);
  const one = a.add('one', { kind: 'engine', id: 'aaa', name: 'A' });
  a.add('two');
  await net.all();
  const writes = b.written.length;
  clock.at += 1000;
  a.store.setPin(one.id, true);
  await net.all();
  assert.deepEqual(shown(b), ['b:one', '-:two']);
  assert.equal(b.written.length, writes);
  // Offline: b unpins, later a pins anew. The later change wins on both.
  net.online.delete('bbb');
  clock.at += 1000;
  b.store.setPin(one.id, false);
  net.online.add('bbb');
  await net.all();
  assert.deepEqual(shown(a), ['-:two', '-:one']);
  net.online.delete('bbb');
  clock.at += 1000;
  b.store.setPin(one.id, true);
  clock.at += 1000;
  a.store.setPin(one.id, true);
  clock.at += 1000;
  a.store.setPin(one.id, false);
  net.online.add('bbb');
  await net.all();
  assert.deepEqual([shown(a), shown(b)], [['-:two', '-:one'], ['-:two', '-:one']]);
});

test('the same letter picked on two engines ends as two letters, equal on both; more than 19 keeps the earliest', async t => {
  const clock = { at: 5_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  const net = mesh(t, [a, b]);
  const x = a.add('x');
  const y = a.add('y');
  await net.all();
  net.online.delete('bbb');
  clock.at += 1000;
  a.store.setPin(x.id, true);
  clock.at += 1000;
  b.store.setPin(y.id, true);
  net.online.add('bbb');
  await net.all();
  assert.deepEqual(shown(a), ['b:x', 'c:y'], 'the earlier pin keeps the letter');
  assert.deepEqual(shown(b), shown(a));
  const before = [a.store.maxSeq(), b.store.maxSeq()];
  await net.all();
  assert.deepEqual([a.store.maxSeq(), b.store.maxSeq()], before, 'it settles and stays');

  const more = Array.from({ length: 34 }, (_, i) => a.add(`m${i}`));
  await net.all();
  net.online.delete('bbb');
  for (let i = 0; i < 17; i += 1) { clock.at += 10; a.store.setPin(more[i].id, true); }
  for (let i = 17; i < 34; i += 1) { clock.at += 10; b.store.setPin(more[i].id, true); }
  net.online.add('bbb');
  await net.all();
  assert.equal(a.store.pins().length, 19);
  assert.equal(new Set(a.store.pins().map(entry => entry.pin)).size, 19);
  assert.deepEqual(shown(b), shown(a));
  assert.equal(a.store.list({ limit: 200 }).entries.length, 36, 'no entry is lost, only pins beyond the 19th');
  assert.deepEqual(a.store.pins().slice(0, 3).map(entry => entry.text), ['x', 'y', 'm0']);
});

test('Clear unpinned reaches the linked engines; an entry unpinned after it, on an engine that was away, stays', async t => {
  const clock = { at: 5_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  const c = engine(t, 'ccc', { clock });
  const net = mesh(t, [a, b, c]);
  const keep = a.add('keep');
  a.add('drop');
  a.store.setPin(keep.id, true);
  await net.all();
  net.online.delete('ccc');
  const late = c.add('made on c before the clear');
  clock.at += 1000;
  a.store.clearUnpinned();
  await net.all();
  assert.deepEqual(shown(b), ['b:keep']);
  clock.at += 1000;
  a.store.setPin(keep.id, false);
  net.online.add('ccc');
  await net.all();
  for (const e of [a, b, c]) assert.deepEqual(shown(e), ['-:keep'], e.id);
  assert.ok(!a.store.get(late.id) || a.store.get(late.id).deleted);
});

test('an older peer keeps syncing the rest, and its changes do not remove a pin', async t => {
  const clock = { at: 5_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  const net = mesh(t, [a, b], { old: ['bbb'] });
  const one = a.add('one');
  a.store.setPin(one.id, true);
  const two = b.add('two');
  await net.all();
  assert.deepEqual(shown(a), ['b:one', '-:two']);
  assert.deepEqual(shown(b), ['-:two', '-:one'], 'the old engine has the entry without its pin');
  clock.at += 1000;
  b.store.remove(two.id);
  await net.all();
  assert.deepEqual(shown(a), ['b:one']);
  clock.at += 1000;
  b.store.remove(one.id);
  await net.all();
  assert.deepEqual(shown(a), []);
});

test('a peer that learns pins reads the rows again', async t => {
  const clock = { at: 5_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  const net = mesh(t, [a, b]);
  const one = a.add('one');
  await net.all();
  a.store.setPin(one.id, true);
  // What an older version of b had kept: the change number, and no `pins`.
  const state = () => JSON.parse(b.db.prepare("SELECT value FROM system_state WHERE key = 'clipboard_sync_peers_v1'").get().value);
  const saved = state();
  saved['aaa-bbb'] = { ...saved['aaa-bbb'], seq: a.store.maxSeq(), pins: undefined };
  b.db.prepare("UPDATE system_state SET value = ? WHERE key = 'clipboard_sync_peers_v1'").run(JSON.stringify(saved));
  await net.all();
  assert.deepEqual(shown(b), ['b:one']);
  assert.equal(state()['aaa-bbb'].pins, true);
});

test('the table of an older database gets the pin columns and keeps its rows', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE clipboard_entries (id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', blob TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0, hash TEXT NOT NULL DEFAULT '', source_kind TEXT NOT NULL, source_id TEXT NOT NULL, source_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0, sync_seq INTEGER NOT NULL)`);
  db.prepare("INSERT INTO clipboard_entries (id, kind, text, source_kind, source_id, created_at, updated_at, sync_seq) VALUES ('old', 'text', 'kept', 'web', 'x', 1, 1, 1)").run();
  ensureTable(db);
  ensureTable(db);
  assert.deepEqual(db.prepare('SELECT text, pin, pinned_at, pin_updated_at, pin_updated_by FROM clipboard_entries').get(), { text: 'kept', pin: '', pinned_at: 0, pin_updated_at: 0, pin_updated_by: '' });
  db.close();
});

async function server(t) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (1, 'owner')").run();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-pins-api-'));
  const undo = createUndoDeletes({ db, setTimer: () => null, clearTimer: () => {} });
  const store = createClipboardStore({ db, dir, selfId: () => 'aaa', undo });
  const clipboard = createSharedClipboard({
    db, store, identity: () => ({ instance_id: 'aaa', name: 'TM1' }), enabled: () => true,
    watcherFor: () => ({ state: 'running', error: '', start() {}, stop() {}, write() { return true; } }),
  });
  const phones = createClipboardPhones({ db, onChange: () => {} });
  const self = () => ({ instance_id: 'aaa', name: 'TM1' });
  const hint = { on: false };
  const pass = (req, res, next) => next();
  const app = express();
  app.use(express.json());
  const options = { clipboard: () => clipboard, self, requireAuth: pass, clientOrigin: pass, phones: () => phones, sync: () => ({ devices: async () => [], setDevice: async () => [] }) };
  app.use('/api/clipboard', createClipboardRouter({ ...options, historyPanel: () => hint.on }));
  app.use('/api/android-app/clipboard', createClipboardRouter(options));
  app.use('/api/tcli', createClipboardRelayRouter({ clipboard: () => clipboard, self, db, verifyToken: () => true, isLocal: () => true, grants: { verify: () => ({ error: 'GRANT_INVALID' }) } }));
  const listener = http.createServer(app);
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => { clipboard.close(); listener.closeAllConnections(); listener.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${listener.address().port}`;
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  let at = Date.now() - 100_000;
  const add = text => { at += 1000; const row = store.add({ kind: 'text', text }, PHONE).row; return row; };
  return { base, call, store, add, hint };
}

test('the page and the phone app: pin, unpin, the list with pins, the changes, clear unpinned, the hint', async t => {
  const { call, add, store, hint } = await server(t);
  const [one, two] = [add('one'), add('two')];
  const { seq } = (await call('GET', '/api/clipboard')).body;
  const waiting = call('GET', `/api/clipboard/changes?after=${seq}&wait=10`);
  const pinned = (await call('PUT', `/api/clipboard/entries/${one.id}/pin`, { pinned: true })).body;
  assert.deepEqual([pinned.entry.pin, pinned.entry.pinned_at > 0, pinned.pins.map(entry => entry.id)], ['b', true, [one.id]]);
  assert.equal((await waiting).body.entries[0].pin, 'b');
  for (const root of ['/api/clipboard', '/api/android-app/clipboard']) {
    const list = (await call('GET', root)).body;
    assert.deepEqual(list.entries.map(entry => [entry.text, entry.pin]), [['one', 'b'], ['two', '']]);
    assert.deepEqual(list.pins.map(entry => entry.id), [one.id]);
  }
  assert.equal((await call('PUT', `/api/clipboard/entries/${one.id}/pin`, { pinned: 'x' })).status, 400);
  assert.equal((await call('PUT', '/api/clipboard/entries/nope/pin', { pinned: true })).status, 404);
  for (let i = 0; i < 18; i += 1) await call('PUT', `/api/clipboard/entries/${add(`p${i}`).id}/pin`, { pinned: true });
  const full = await call('PUT', `/api/clipboard/entries/${two.id}/pin`, { pinned: true });
  assert.deepEqual([full.status, full.body], [409, { error: 'CLIPBOARD_PIN_LIMIT', message: 'No more than 19 entries can be pinned.' }]);
  assert.equal((await call('DELETE', '/api/clipboard?keep=all')).status, 400);
  assert.equal(store.list().entries.length, 20);
  assert.equal((await call('DELETE', '/api/clipboard?keep=pins')).body.removed, 1);
  assert.equal((await call('GET', '/api/clipboard')).body.entries.length, 19);

  assert.equal((await call('GET', '/api/clipboard')).body.history_panel, undefined);
  hint.on = true;
  assert.equal((await call('GET', '/api/clipboard')).body.history_panel, true);
  assert.equal((await call('GET', '/api/clipboard', undefined, { 'X-Forwarded-For': '10.0.0.9' })).body.history_panel, undefined, 'only this computer\'s own page');
  assert.equal((await call('GET', '/api/android-app/clipboard')).body.history_panel, undefined);
});

test('tcli clip pin, unpin, list and clear --keep-pins', async t => {
  const { base, store, add } = await server(t);
  const run = async argv => {
    let out = '';
    let err = '';
    const sink = write => ({ write: text => { write(String(text)); return true; }, isTTY: false });
    const code = await tcli.main(argv, {
      env: { TA_HOOK_URL: `${base}/hooks/terminal-activity?task=1&terminal=t-1`, TA_HOOK_TOKEN: 'x' }, cwd: os.tmpdir(),
      stdin: Readable.from(['']), stdout: sink(text => { out += text; }), stderr: sink(text => { err += text; }),
    });
    return { code, out, err };
  };
  const [one, two] = [add('one'), add('two')];
  assert.equal((await run(['clip', 'pin', one.id])).out, `Pinned as B: ${one.id}\n`);
  const list = await run(['clip', 'list', '--limit', '1']);
  assert.match(list.out, new RegExp(`^${one.id}  pin b  .*  one\n${two.id}  \\d{4}.*  two\n$`));
  const json = JSON.parse((await run(['clip', 'list', '--json'])).out);
  assert.deepEqual([json.entries[0].pin, json.pins.length, json.entries[1].pin], ['b', 1, '']);
  assert.equal((await run(['clip', 'unpin', one.id])).out, `Unpinned: ${one.id}\n`);
  assert.equal(store.pins().length, 0);
  assert.equal((await run(['clip', 'pin', '..'])).code, 3);
  assert.equal((await run(['clip', 'pin', 'nope'])).code, 3);
  assert.equal((await run(['clip', 'pin'])).code, 1);
  await run(['clip', 'pin', one.id]);
  const refused = await run(['clip', 'clear', '--keep-pins']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /everything that is not pinned/);
  assert.equal((await run(['clip', 'clear', '--yes', '--keep-pins'])).out, 'Removed 1 entries\n');
  assert.deepEqual(store.list().entries.map(entry => entry.id), [one.id]);
});
