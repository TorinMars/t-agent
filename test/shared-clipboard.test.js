'use strict';
// The shared clipboard: the merge rule, the size limits, echo suppression, what is written to the Mac's clipboard and the sync between two engines
// (docs/design/shared-clipboard.md). The pasteboard helper is a fake: the real clipboard of this computer is never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.TAGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-home-'));
const Database = require('better-sqlite3');
const { createClipboardStore, MAX_TEXT_BYTES, MAX_IMAGE_BYTES } = require('../services/clipboard-store');
const { createSharedClipboard } = require('../services/shared-clipboard');
const { createClipboardSync, PIECE_BYTES } = require('../services/clipboard-sync');
const { createClipboardWatcher } = require('../services/clipboard-watcher');
const { createUndoDeletes } = require('../services/undo-deletes');

const PNG = size => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size, 7)]);
const quiet = { warn() {}, info() {} };

function engine(t, id, { clock = { at: 1_000_000 }, share = true } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-blobs-'));
  const now = () => clock.at;
  const undo = createUndoDeletes({ db, now, setTimer: () => null, clearTimer: () => {} });
  const store = createClipboardStore({ db, dir, now, selfId: () => id, undo });
  const written = [];
  const watcher = { state: 'running', error: '', start() {}, stop() {}, write(content) { written.push(content); return true; } };
  const state = { on: true };
  let copy;
  const clipboard = createSharedClipboard({ db, store, identity: () => ({ instance_id: id, name: id.toUpperCase() }), enabled: () => state.on, watcherFor: onChange => { copy = onChange; return watcher; }, now });
  if (!share) clipboard.setShare(false);
  t.after(() => { clipboard.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { id, db, store, clipboard, written, clock, state, dir, copy: message => copy(message) };
}
const source = id => ({ kind: 'engine', id, name: id });
const texts = e => e.store.list().entries.map(entry => entry.text).sort();

test('copies on two engines at the same time are both kept, and merging twice changes nothing', t => {
  const clock = { at: 1_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  a.store.add({ kind: 'text', text: 'from a' }, source('aaa'));
  b.store.add({ kind: 'text', text: 'from b' }, source('bbb'));
  const pageA = a.store.exportPage(0);
  for (const row of b.store.exportPage(0).entries) a.store.mergeRow(row);
  for (const row of pageA.entries) b.store.mergeRow(row);
  assert.deepEqual(texts(a), ['from a', 'from b']);
  assert.deepEqual(texts(b), ['from a', 'from b']);
  assert.equal(a.store.mergeRow(b.store.exportPage(0).entries[0]), null, 'an entry that is already here');
});

test('a delete wins over the live entry, Undo wins over the delete, and Clear all removes what was made by then', t => {
  const clock = { at: 1_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  const { row } = a.store.add({ kind: 'text', text: 'secret' }, source('aaa'));
  b.store.mergeRow(a.store.exportPage(0).entries[0]);
  const stale = b.store.exportPage(0).entries[0];
  clock.at += 1000;
  a.store.remove(row.id);
  assert.equal(a.store.get(row.id).text, '', 'a tombstone keeps no content');
  assert.equal(a.store.mergeRow(stale), null, 'the older live version does not come back');
  b.store.mergeRow(a.store.exportPage(0).entries.find(entry => entry.id === row.id));
  assert.deepEqual(texts(b), []);
  clock.at += 1000;
  a.store.restore(row.id);
  b.store.mergeRow(a.store.exportPage(0).entries.find(entry => entry.id === row.id));
  assert.deepEqual(texts(b), ['secret']);
  clock.at += 1000;
  assert.equal(a.store.clearAll(), 1);
  assert.equal(b.store.mergeClear(a.store.exportPage(0).clear), true);
  assert.deepEqual(texts(b), []);
  assert.equal(a.store.mergeRow(stale), null, 'an entry made before the clear is refused');
  clock.at += 1000;
  a.store.add({ kind: 'text', text: 'after' }, source('aaa'));
  assert.deepEqual(texts(a), ['after']);
});

test('entries made in the same millisecond are listed newest first, on every engine', t => {
  const clock = { at: 1_000_000 };
  const a = engine(t, 'engine-a', { clock });
  const made = Array.from({ length: 8 }, (_, index) => `entry ${index}`);
  for (const text of made) a.store.add({ kind: 'text', text }, source('engine-a'));
  const listed = store => store.list().entries.map(entry => entry.text);
  assert.deepEqual(listed(a.store), [...made].reverse());
  const b = engine(t, 'engine-b', { clock });
  // As the sync applies a page: the Clear all mark, then the entries.
  const pull = () => {
    const page = a.store.exportPage(0);
    b.store.mergeClear(page.clear);
    for (const row of page.entries) b.store.mergeRow(row);
  };
  pull();
  assert.deepEqual(listed(b.store), [...made].reverse());
  a.store.clearAll();
  a.store.add({ kind: 'text', text: 'after the clear' }, source('engine-a'));
  pull();
  assert.deepEqual(listed(b.store), ['after the clear']);
});

test('limits: text 1 MB, image 10 MB, only PNG, JPEG and TIFF; the same content right away is one entry', t => {
  const a = engine(t, 'aaa');
  const fails = (input, code) => assert.throws(() => a.store.add(input, source('aaa')), error => error.code === code);
  fails({ kind: 'text', text: 'x'.repeat(MAX_TEXT_BYTES + 1) }, 'CLIPBOARD_TOO_LARGE');
  fails({ kind: 'image', data: PNG(MAX_IMAGE_BYTES) }, 'CLIPBOARD_TOO_LARGE');
  fails({ kind: 'image', data: Buffer.from('not an image') }, 'CLIPBOARD_INVALID');
  fails({ kind: 'text', text: '' }, 'CLIPBOARD_INVALID');
  fails({ kind: 'file' }, 'CLIPBOARD_INVALID');
  assert.equal(a.store.add({ kind: 'text', text: 'one' }, source('aaa')).added, true);
  assert.equal(a.store.add({ kind: 'text', text: 'one' }, source('aaa')).added, false);
  a.clock.at += 61_000;
  assert.equal(a.store.add({ kind: 'text', text: 'one' }, source('aaa')).added, true);
  const image = a.store.add({ kind: 'image', data: PNG(100) }, source('aaa')).row;
  assert.equal(image.mime, 'image/png');
  assert.deepEqual(a.store.readBlob(image.blob), PNG(100));
});

test('what the sync writes to the clipboard is not sent back', t => {
  const a = engine(t, 'aaa');
  const peer = engine(t, 'bbb', { clock: a.clock });
  peer.store.add({ kind: 'text', text: 'hello' }, source('bbb'));
  const stored = a.store.mergeRow(peer.store.exportPage(0).entries[0]);
  a.store.announce([stored]);
  assert.deepEqual(a.written, [{ kind: 'text', text: 'hello' }]);
  a.clock.at += 500;
  a.copy({ kind: 'text', text: 'hello' }); // the watcher reports what was just written
  assert.equal(a.store.list().entries.length, 1);
  a.clock.at += 500;
  a.copy({ kind: 'text', text: 'typed here' });
  assert.deepEqual(a.store.list().entries.map(entry => entry.source.id), ['aaa', 'bbb']);
  assert.equal(a.written.length, 1, 'a local copy is not written back');
});

test('only a fresh entry from elsewhere, newer than the last local copy, is written; a paused or off computer reads and writes nothing', t => {
  const a = engine(t, 'aaa');
  const old = { id: 'o1', kind: 'text', text: 'old', blob: '', mime: 'text/plain', size: 3, hash: '', source_kind: 'engine', source_id: 'bbb', source_name: 'B', created_at: a.clock.at - 11 * 60_000, updated_at: a.clock.at, updated_by: 'bbb', deleted: 0 };
  a.store.announce([a.store.mergeRow(old)]);
  assert.equal(a.written.length, 0, 'older than 10 minutes');
  a.copy({ kind: 'text', text: 'mine' });
  a.store.announce([a.store.mergeRow({ ...old, id: 'o2', created_at: a.clock.at - 1000 })]);
  assert.equal(a.written.length, 0, 'older than the last local copy');
  a.clipboard.setShare(false);
  a.copy({ kind: 'text', text: 'paused' });
  a.store.announce([a.store.mergeRow({ ...old, id: 'o3', created_at: a.clock.at + 1 })]);
  assert.equal(a.written.length, 0);
  assert.equal(a.clipboard.device().state, 'paused');
  assert.ok(!a.store.list().entries.some(entry => entry.text === 'paused'));
  a.clipboard.setShare(true);
  a.state.on = false;
  a.copy({ kind: 'text', text: 'app off' });
  assert.equal(a.clipboard.device().state, 'off');
  assert.ok(!a.store.list().entries.some(entry => entry.text === 'app off'));
});

test('two linked engines: pull and poke carry text, images in pieces, deletes and Clear all', async t => {
  const clock = { at: 5_000_000 };
  const a = engine(t, 'aaa', { clock });
  const b = engine(t, 'bbb', { clock });
  const linkKey = Buffer.alloc(32, 3);
  const calls = [];
  let syncs;
  const request = async (baseUrl, route, token, { method = 'GET', body } = {}) => {
    const target = syncs[baseUrl];
    const link = { id: 'link-1', peer_instance_id: baseUrl === 'a' ? 'bbb' : 'aaa' };
    calls.push(`${baseUrl} ${method} ${route}`);
    const wire = body === undefined ? undefined : JSON.parse(JSON.stringify(body));
    const run = { '/v1/clipboard/status': 'engineStatus', '/v1/clipboard/pull': 'enginePull', '/v1/clipboard/blob': 'engineBlob', '/v1/clipboard/poke': 'enginePoke', '/v1/clipboard/device': 'engineDevice' }[route];
    return JSON.parse(JSON.stringify(target[run](link, wire)));
  };
  const make = (self, other) => createClipboardSync({
    db: self.db, clipboard: self.clipboard, request, identity: () => ({ instance_id: self.id, name: self.id }),
    serviceLinks: { peers: () => [{ id: 'link-1', name: other, online: true, baseUrl: other[0], token: 't', instanceId: other }], onChange: () => () => {} },
    linkKeys: { publicKey: () => 'k'.repeat(43), linkKey: () => linkKey }, log: quiet, intervalMs: 3_600_000, debounceMs: 5,
  });
  const sa = make(a, 'bbb');
  const sb = make(b, 'aaa');
  syncs = { a: sa, b: sb };
  sa.start();
  sb.start();
  t.after(() => { sa.stop(); sb.stop(); });
  const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise(resolve => setTimeout(resolve, 10)); };
  await settle();

  const big = PNG(PIECE_BYTES + 500);
  a.copy({ kind: 'text', text: 'shared' });
  clock.at += 10;
  const { row } = a.store.add({ kind: 'image', data: big }, source('aaa'));
  await settle();
  assert.equal(b.store.list().entries.length, 2);
  assert.deepEqual(b.store.readBlob(row.blob), big);
  assert.ok(calls.filter(call => call === 'a POST /v1/clipboard/blob').length >= 2, 'the image came in pieces');
  assert.equal(b.written.at(-1).kind, 'image', 'the newest entry is on b\'s clipboard');

  clock.at += 10;
  b.store.remove(row.id);
  await settle();
  assert.equal(a.store.get(row.id).deleted, 1);
  clock.at += 10;
  a.store.clearAll();
  await settle();
  assert.equal(b.store.list().entries.length, 0);

  const devices = await sa.setDevice('bbb', false);
  assert.equal(b.clipboard.device().state, 'paused');
  assert.deepEqual(devices.map(device => [device.instance_id, device.self, device.share]), [['aaa', true, true], ['bbb', false, false]]);
});

test('the watcher does nothing on another system and keeps the helper for the pasteboard only', async () => {
  let built = 0;
  const watcher = createClipboardWatcher({ platform: 'linux', tempDir: '/nonexistent', build: async () => { built += 1; return null; } });
  await watcher.start();
  assert.equal(watcher.state, 'unsupported');
  assert.equal(built, 0);
  let tries = 0;
  const broken = createClipboardWatcher({ platform: 'darwin', tempDir: '/nonexistent', build: async () => { tries += 1; throw new Error('no'); }, log: () => {} });
  await broken.start();
  await broken.start();
  assert.deepEqual([broken.state, tries], ['error', 1], 'a failed build is not repeated until the watcher is stopped');
  const missing = createClipboardWatcher({ platform: 'darwin', tempDir: '/nonexistent', build: async () => null });
  await missing.start();
  assert.equal(missing.state, 'needs-tools');
});
