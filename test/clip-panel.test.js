'use strict';
// The routes of the clipboard history panel of the Mac ("The API of the panel" in docs/design/shared-clipboard.md). The Mac helper is a fake: no
// pasteboard is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.TAGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-panel-'));
const express = require('express');
const Database = require('better-sqlite3');
const { createClipboardStore } = require('../services/clipboard-store');
const { createSharedClipboard } = require('../services/shared-clipboard');
const { createUndoDeletes } = require('../services/undo-deletes');
const { createClipPanel } = require('../services/clip-panel');
const { createWidgetSettings } = require('../services/attention-widget');
const { createAttentionWidgetRoutes } = require('../routes/attention-widget');
const registry = require('../lib/settings-registry');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

async function kit(t) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  db.exec('CREATE TABLE remote_servers (id INTEGER, owner_id TEXT, enabled INTEGER, created_at TEXT)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-panel-blobs-'));
  const clock = { at: 1_000_000 };
  const now = () => clock.at;
  const store = createClipboardStore({ db, dir, now, selfId: () => 'mac', undo: createUndoDeletes({ db, now, setTimer: () => null, clearTimer: () => {} }) });
  const state = { on: true, writes: true, put: [] };
  let copied;
  const clipboard = createSharedClipboard({
    db, store, now, identity: () => ({ instance_id: 'mac', name: 'TM1' }), enabled: () => state.on,
    watcherFor: onChange => {
      copied = onChange;
      return { state: 'running', error: '', start() {}, stop() {}, write() { return true; }, async put(content) { state.put.push(content); return state.writes; } };
    },
  });
  clipboard.start();
  const panel = createClipPanel({ clipboard });
  const settings = createWidgetSettings({ db });
  const launcher = { verifyToken: value => value === 'tok', status: async () => ({ running: true }) };
  const routes = createAttentionWidgetRoutes({
    service: { list: () => [], onChange() {} }, launcher, settings, db, clipPanel: () => panel, remote: { call: async () => ({}) }, owner: () => 'owner', hiddenDevices: () => [], copies: () => null,
    localName: () => 'TM1', localInstanceId: () => 'mac', mainMode: () => 'none', liveActivity: () => [], localSchedules: () => false,
  });
  const app = express();
  app.use('/w', routes.bearer);
  const server = await new Promise(resolve => { const made = app.listen(0, '127.0.0.1', () => resolve(made)); });
  t.after(() => { server.closeAllConnections(); server.close(); clipboard.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, route, { token = 'tok', body } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/w/history${route}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()), type };
  };
  const add = (text, source = { kind: 'engine', id: 'k01', name: 'K01' }) => { clock.at += 1000; return store.add({ kind: 'text', text }, source).row; };
  return { call, store, clipboard, state, clock, add, settings, copy: message => copied(message) };
}

test('every route needs the window\'s token', async t => {
  const { call } = await kit(t);
  for (const [method, route] of [['GET', ''], ['GET', '/changes'], ['GET', '/entries/x'], ['GET', '/entries/x/image'], ['POST', '/entries/x/copy'], ['PUT', '/entries/x/pin'], ['DELETE', '/entries/x'], ['POST', '/entries/x/restore'], ['DELETE', '?keep=pins']]) {
    for (const token of ['', 'wrong']) {
      const answer = await call(method, route, { token });
      assert.deepEqual([answer.status, answer.body.error], [401, 'WIDGET_TOKEN_INVALID'], `${method} ${route}`);
    }
  }
});

test('the list: pins apart, rows cut with their end and the match, paging, pictures never match', async t => {
  const { call, add, store, clock } = await kit(t);
  const empty = (await call('GET', '')).body;
  assert.deepEqual([empty.enabled, empty.share, empty.state, empty.current, empty.pins, empty.entries, empty.more, empty.total, empty.matched], [true, true, 'running', null, [], [], false, 0, 0]);
  const long = `${'a'.repeat(1500)}NEEDLE${'b'.repeat(1500)}end`;
  const first = add('first one');
  const big = add(long);
  clock.at += 1000;
  const picture = store.add({ kind: 'image', data: PNG }, { kind: 'phone', id: 'p1', name: 'needle phone' }).row;
  store.setPin(first.id, true);
  const list = (await call('GET', '')).body;
  assert.deepEqual([list.pins.map(row => [row.id, row.pin]), list.entries.map(row => row.id), list.total], [[[first.id, 'b']], [picture.id, big.id], 3]);
  assert.deepEqual(list.entries[0], {
    id: picture.id, kind: 'image', text: '', truncated: false, tail: '', snippet: '', pin: '', pinned_at: 0, created_at: picture.created_at, size: PNG.length, mime: 'image/png',
    device: 'needle phone', source_kind: 'phone', image: store.blobPath(picture.blob),
  });
  const row = list.entries[1];
  assert.deepEqual([row.text.length, row.truncated, row.tail.length, row.tail.endsWith('end'), row.snippet], [1000, true, 200, true, '']);
  const found = (await call('GET', '?q=needle')).body;
  assert.deepEqual([found.entries.map(item => item.id), found.pins, found.total, found.matched], [[big.id], [], 3, 1]);
  assert.ok(found.entries[0].snippet.startsWith(`${'a'.repeat(60)}NEEDLE`) && found.entries[0].snippet.length === 200);
  const page = (await call('GET', '?limit=1')).body;
  assert.deepEqual([page.entries.map(item => item.id), page.more, page.pins.length], [[picture.id], true, 1]);
  const next = (await call('GET', `?limit=1&before=${page.entries[0].created_at}`)).body;
  assert.deepEqual([next.entries.map(item => item.id), next.more, next.pins.length], [[big.id], false, 1]);
});

test('one entry, its picture, and a text longer than the preview', async t => {
  const { call, add, store, clock } = await kit(t);
  const row = add(`${'x'.repeat(9999)}\u{1F600}tail`);
  const one = (await call('GET', `/entries/${row.id}`)).body;
  assert.deepEqual([one.entry.text.length, one.entry.truncated, one.entry.tail, one.chars], [9999, true, '', 10005], 'no half of a surrogate pair');
  clock.at += 1000;
  const picture = store.add({ kind: 'image', data: PNG }, { kind: 'phone', id: 'p1', name: 'Pixel' }).row;
  const image = await call('GET', `/entries/${picture.id}/image`);
  assert.deepEqual([image.status, image.type, image.body], [200, 'image/png', PNG]);
  assert.equal((await call('GET', `/entries/${row.id}/image`)).status, 404);
  for (const id of ['nope', 'a.b', 'x'.repeat(101)]) assert.deepEqual([(await call('GET', `/entries/${id}`)).body.error], ['CLIPBOARD_NOT_FOUND'], id);
});

test('copy to this Mac, current, and the held request', async t => {
  const { call, add, state, store, clipboard, copy } = await kit(t);
  const one = add('one');
  const two = add('two');
  const count = store.list().entries.length;
  const start = (await call('GET', '/changes')).body;
  assert.deepEqual(start, { seq: store.maxSeq(), current: two.id, enabled: true, share: true, state: 'running' }, 'what arrived is on the clipboard');
  const held = call('GET', `/changes?after=${start.seq}&current=${two.id}&wait=10`);
  await new Promise(resolve => { setTimeout(resolve, 50); });
  const answer = await call('POST', `/entries/${one.id}/copy`);
  assert.deepEqual([answer.status, answer.body], [200, { ok: true, current: one.id }]);
  assert.equal((await held).body.current, one.id, 'no new entry, still told');
  assert.deepEqual(state.put, [{ kind: 'text', text: 'one' }]);
  copy({ kind: 'text', text: 'one' });
  assert.equal(store.list().entries.length, count, 'what was written does not come back');
  assert.equal((await call('GET', '')).body.current, one.id);
  // A change that the panel has not seen answers at once; a new entry ends the wait.
  assert.equal((await call('GET', `/changes?after=${start.seq}&current=${two.id}&wait=10`)).body.current, one.id);
  const waiting = call('GET', `/changes?after=${store.maxSeq()}&current=${one.id}&wait=10`);
  await new Promise(resolve => { setTimeout(resolve, 50); });
  const made = add('three');
  assert.equal((await waiting).body.seq, store.maxSeq());
  copy({ kind: 'text', text: 'typed here' });
  assert.equal(clipboard.current(), store.newest().id);
  store.remove(store.newest().id);
  assert.equal(clipboard.current(), null, 'a deleted entry is not current');
  assert.ok(made);
  assert.equal((await call('GET', '/changes?after=x')).status, 400);
  state.writes = false;
  assert.deepEqual([(await call('POST', `/entries/${one.id}/copy`)).status, (await call('POST', `/entries/${one.id}/copy`)).body.error], [503, 'CLIPBOARD_NOT_WRITTEN']);
  assert.equal((await call('POST', '/entries/nope/copy')).status, 404);
  clipboard.setShare(false);
  assert.equal((await call('POST', `/entries/${one.id}/copy`)).body.error, 'CLIPBOARD_OFF');
});

test('pin, unpin, delete, restore and clear unpinned', async t => {
  const { call, add, store, clock } = await kit(t);
  const rows = Array.from({ length: 20 }, (_, i) => add(`t${i}`));
  const pinned = (await call('PUT', `/entries/${rows[0].id}/pin`, { body: { pinned: true } })).body;
  assert.deepEqual([pinned.entry.pin, pinned.pins.map(row => row.id)], ['b', [rows[0].id]]);
  assert.equal((await call('PUT', `/entries/${rows[0].id}/pin`, { body: {} })).body.error, 'VALIDATION_FAILED');
  for (let i = 1; i < 19; i += 1) await call('PUT', `/entries/${rows[i].id}/pin`, { body: { pinned: true } });
  const full = await call('PUT', `/entries/${rows[19].id}/pin`, { body: { pinned: true } });
  assert.deepEqual([full.status, full.body.error], [409, 'CLIPBOARD_PIN_LIMIT']);
  assert.equal((await call('PUT', `/entries/${rows[1].id}/pin`, { body: { pinned: false } })).body.pins.length, 18);

  const removed = (await call('DELETE', `/entries/${rows[0].id}`)).body;
  assert.equal(removed.undo.kind, 'clipboard');
  assert.ok(removed.undo.window_ms > 0);
  assert.equal((await call('DELETE', `/entries/${rows[0].id}`)).status, 404);
  assert.equal((await call('POST', `/entries/${rows[0].id}/restore`)).body.entry.pin, 'b');
  assert.deepEqual([(await call('POST', `/entries/${rows[1].id}/restore`)).status, (await call('POST', `/entries/${rows[1].id}/restore`)).body.error], [404, 'DELETE_NOT_UNDOABLE']);
  await call('DELETE', `/entries/${rows[0].id}`);
  clock.at += 3_600_000;
  assert.deepEqual([(await call('POST', `/entries/${rows[0].id}/restore`)).status, (await call('POST', `/entries/${rows[0].id}/restore`)).body.error !== undefined], [410, true]);

  for (const route of ['', '?keep=all']) assert.equal((await call('DELETE', route)).status, 400);
  const cleared = (await call('DELETE', '?keep=pins')).body;
  assert.deepEqual(cleared, { ok: true, removed: 2 });
  assert.equal(store.list({ limit: 200 }).entries.length, 17);
});

test('with the app off: the list says so and everything else is refused', async t => {
  const { call, add, state } = await kit(t);
  const row = add('one');
  state.on = false;
  const list = (await call('GET', '')).body;
  assert.deepEqual([list.enabled, list.pins, list.entries, list.total], [false, [], [], 0]);
  assert.equal((await call('GET', '/changes')).body.enabled, false);
  for (const [method, route, body] of [['GET', `/entries/${row.id}`], ['GET', `/entries/${row.id}/image`], ['POST', `/entries/${row.id}/copy`], ['PUT', `/entries/${row.id}/pin`, { pinned: true }], ['DELETE', `/entries/${row.id}`], ['POST', `/entries/${row.id}/restore`], ['DELETE', '?keep=pins']]) {
    const answer = await call(method, route, { body });
    assert.deepEqual([answer.status, answer.body.error], [409, 'CLIPBOARD_OFF'], `${method} ${route}`);
  }
});

test('the preference clip_history: on unless turned off, and in the settings registry of this device', async t => {
  const { settings } = await kit(t);
  assert.equal(settings.prefs().clip_history, true);
  assert.equal(settings.save({ clip_history: false }).clip_history, false);
  assert.throws(() => settings.save({ clip_history: 'no' }), error => error.code === 'VALIDATION_FAILED');
  const entry = registry.findSetting('widget.clip-history');
  assert.deepEqual([entry.title, entry.scope], ['Clipboard history with Shift+Command+V', 'device']);
});
