'use strict';
// The bubble at the Mac's edge line, the server's side ("The bubble at the Mac's edge line" in docs/design/shared-clipboard.md): the preview, which
// entries reach the window, the held request, the copy of a click, and the button of the settings card. The Mac helper is a fake: no pasteboard.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.TAGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-bubbles-'));
const express = require('express');
const Database = require('better-sqlite3');
const { createClipboardStore } = require('../services/clipboard-store');
const { createSharedClipboard } = require('../services/shared-clipboard');
const { createClipboardWatcher } = require('../services/clipboard-watcher');
const { createUndoDeletes } = require('../services/undo-deletes');
const { createClipBubbles, clipPreview } = require('../services/clip-bubbles');
const { createWidgetSettings } = require('../services/attention-widget');
const { createAttentionWidgetRoutes } = require('../routes/attention-widget');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

function kit(t) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-blobs-'));
  const clock = { at: 1_000_000 };
  const now = () => clock.at;
  const store = createClipboardStore({ db, dir, now, selfId: () => 'mac', undo: createUndoDeletes({ db, now, setTimer: () => null, clearTimer: () => {} }) });
  const state = { on: true, writes: true, put: [], written: [] };
  let copied;
  const clipboard = createSharedClipboard({
    db, store, now, identity: () => ({ instance_id: 'mac', name: 'TM1' }), enabled: () => state.on,
    watcherFor: onChange => {
      copied = onChange;
      return { state: 'running', error: '', start() {}, stop() {}, write(content) { state.written.push(content); return true; }, async put(content) { state.put.push(content); return state.writes; } };
    },
  });
  clipboard.start();
  const bubbles = createClipBubbles({ clipboard, now });
  t.after(() => { clipboard.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const phone = text => { clock.at += 1000; return store.add({ kind: 'text', text }, { kind: 'phone', id: 'p1', name: 'Pixel' }).row; };
  return { db, store, clipboard, bubbles, state, clock, phone, copy: message => copied(message) };
}

test('preview: one line, at most 60 characters, never a split character', () => {
  assert.equal(clipPreview('  one\n\t two\u0000three  '), 'one two three');
  assert.equal(clipPreview('x'.repeat(60)), 'x'.repeat(60));
  assert.equal(clipPreview('x'.repeat(61)), `${'x'.repeat(60)}\u2026`);
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'; // 5 code points
  assert.equal(clipPreview(`${'x'.repeat(57)}${family}`), `${'x'.repeat(57)}\u2026`);
  assert.equal(clipPreview('\u6570'.repeat(500_000)), `${'\u6570'.repeat(60)}\u2026`);
  assert.equal(clipPreview(' \n '), '');
});

test('an entry of another device answers the held request at once; this Mac\'s own copies do not', async t => {
  const { bubbles, clipboard, store, phone, copy, clock } = kit(t);
  const first = await bubbles.next(undefined, 5000);
  assert.deepEqual(first, { seq: 0, active: true, clip: null, accessibility: false });
  const held = bubbles.next(0, 5000);
  const row = phone('hello\nthere');
  const answer = await held;
  assert.deepEqual(answer.clip, { id: row.id, kind: 'text', preview: 'hello there', device: 'Pixel', image: null, age_ms: 0 });
  assert.equal((await bubbles.next(undefined, 5000)).clip, null, 'a window that starts later is not told');
  clock.at += 1000;
  copy({ kind: 'text', text: 'typed here' });
  clock.at += 1000;
  clipboard.quietly(() => store.add({ kind: 'text', text: 'from this Mac\'s page' }, { kind: 'web', id: 'mac', name: 'Web page' }));
  assert.deepEqual(await bubbles.next(answer.seq, 10), { seq: answer.seq, active: true, clip: null, accessibility: false });
  clock.at += 1000;
  const { row: picture } = store.add({ kind: 'image', data: PNG }, { kind: 'phone', id: 'p1', name: 'Pixel' });
  const shown = (await bubbles.next(answer.seq, 10)).clip;
  assert.equal(shown.kind, 'image');
  assert.equal(shown.image, store.blobPath(picture.blob));
});

test('nothing arrives and nothing is written while the app or this computer\'s sharing is off', async t => {
  const { bubbles, clipboard, state, phone } = kit(t);
  const row = phone('before');
  clipboard.setShare(false);
  phone('while paused');
  const answer = await bubbles.next(1, 5000);
  assert.deepEqual([answer.active, answer.clip, answer.seq], [false, null, 1]);
  await assert.rejects(bubbles.copy(row.id), error => error.code === 'CLIPBOARD_OFF');
  assert.deepEqual(state.put, []);
});

test('a click writes the entry again, and what it wrote does not come back as a copy of this Mac', async t => {
  const { bubbles, state, store, phone, copy, clock } = kit(t);
  const row = phone('hello');
  clock.at += 60_000;
  copy({ kind: 'text', text: 'something else' });
  await bubbles.copy(row.id);
  assert.deepEqual(state.put, [{ kind: 'text', text: 'hello' }]);
  const count = store.list().entries.length;
  copy({ kind: 'text', text: 'hello' });
  assert.equal(store.list().entries.length, count);
  await assert.rejects(bubbles.copy('missing'), error => error.statusCode === 404);
  state.writes = false;
  await assert.rejects(bubbles.copy(row.id), error => error.code === 'CLIPBOARD_NOT_WRITTEN');
});

test('the helper\'s answer belongs to its own write, and a helper that ends answers no', async () => {
  const child = Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding() {} }), stdin: Object.assign(new EventEmitter(), { write() {}, end() {} }), kill() {} });
  const watcher = createClipboardWatcher({ platform: 'darwin', tempDir: fs.mkdtempSync(path.join(os.tmpdir(), 'clip-put-')), build: async () => '/fake', spawn: () => child, log: () => {} });
  await watcher.start();
  const say = message => child.stdout.emit('data', `${JSON.stringify(message)}\n`);
  say({ event: 'ready' });
  watcher.write({ kind: 'text', text: 'sync' });
  const put = watcher.put({ kind: 'text', text: 'click' });
  say({ event: 'set', ok: false });
  say({ event: 'set', ok: true });
  assert.equal(await put, true);
  const last = watcher.put({ kind: 'text', text: 'click' });
  watcher.stop();
  assert.equal(await last, false);
  assert.equal(await watcher.put({ kind: 'text', text: 'x' }), false);
});

test('the window\'s routes: the held request, the switch, the copy and the settings card\'s button', async t => {
  const { db, bubbles, phone, state } = kit(t);
  const settings = createWidgetSettings({ db });
  const status = { running: true };
  const pasted = [];
  const launcher = { verifyToken: value => value === 'tok', status: async () => status, noteClipPaste: value => pasted.push(value) };
  const service = { list: () => [], onChange() {} };
  const routes = createAttentionWidgetRoutes({
    service, launcher, settings, db, clips: () => bubbles, remote: { call: async () => ({}) }, owner: () => 'owner', hiddenDevices: () => [], copies: () => null,
    localName: () => 'TM1', localInstanceId: () => 'mac', mainMode: () => 'none', liveActivity: () => [], localSchedules: () => false,
  });
  db.exec('CREATE TABLE remote_servers (id INTEGER, owner_id TEXT, enabled INTEGER, created_at TEXT)');
  const app = express();
  app.use('/w', routes.bearer);
  app.use('/w/settings', express.json(), routes.settings);
  const server = await new Promise(resolve => { const made = app.listen(0, '127.0.0.1', () => resolve(made)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = async (method, route, { token = true, body } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/w${route}`, { method, headers: { ...(token ? { Authorization: 'Bearer tok' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await call('GET', '/clips', { token: false })).status, 401);
  assert.deepEqual((await call('GET', '/tick?paste=0')).body.clips, { active: true, app: true });
  await call('GET', '/tick');
  assert.deepEqual(pasted, [false, null]);
  assert.deepEqual((await call('GET', '/clips')).body, { seq: 0, active: true, clip: null, accessibility: false });
  const held = call('GET', '/clips?after=0&wait=10');
  await new Promise(resolve => { setTimeout(resolve, 50); });
  const row = phone('hello');
  assert.equal((await held).body.clip.id, row.id);
  assert.deepEqual(await call('POST', `/clips/${row.id}/copy`), { status: 200, body: { ok: true } });
  assert.equal((await call('POST', '/clips/none/copy')).status, 404);
  state.writes = false;
  assert.equal((await call('POST', `/clips/${row.id}/copy`)).body.error, 'CLIPBOARD_NOT_WRITTEN');

  assert.equal((await call('GET', '/settings', { token: false })).body.clip_active, true);
  assert.equal((await call('POST', '/settings/accessibility')).status, 403, 'not with the window\'s token');
  assert.equal((await call('POST', '/settings/accessibility', { token: false })).status, 200);
  assert.equal((await call('GET', '/clips?after=1&wait=0')).body.accessibility, true);
  status.running = false;
  assert.equal((await call('POST', '/settings/accessibility', { token: false })).status, 409);

  await call('PUT', '/settings', { token: false, body: { clip_bubble: false } });
  phone('unseen');
  const off = (await call('GET', '/clips?after=2&wait=10')).body;
  assert.deepEqual([off.active, off.clip], [false, null]);
  assert.deepEqual((await call('GET', '/tick')).body.clips, { active: false, app: true });
});
