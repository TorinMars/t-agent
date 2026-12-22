'use strict';
// The routes of the shared clipboard for the page, the Android app and `tcli clip` (docs/design/shared-clipboard.md). No Mac helper: the watcher is a fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Readable } = require('node:stream');

process.env.TAGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-api-'));
const express = require('express');
const Database = require('better-sqlite3');
const { createClipboardStore } = require('../services/clipboard-store');
const { createSharedClipboard } = require('../services/shared-clipboard');
const { createClipboardRouter, createClipboardRelayRouter } = require('../routes/clipboard');
const { createClipboardPhones } = require('../services/clipboard-phones');
const { createUndoDeletes } = require('../services/undo-deletes');
const tcli = require('../scripts/tcli');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const pass = (req, res, next) => next();

async function server(t) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (1, 'owner')").run();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-blobs-'));
  const undo = createUndoDeletes({ db, setTimer: () => null, clearTimer: () => {} });
  const store = createClipboardStore({ db, dir, selfId: () => 'aaa', undo });
  const written = [];
  const state = { on: true, events: 0 };
  const phones = createClipboardPhones({ db, onChange: () => { state.events += 1; } });
  const clipboard = createSharedClipboard({
    db, store, event: () => { state.events += 1; }, identity: () => ({ instance_id: 'aaa', name: 'TM1' }), enabled: () => state.on,
    watcherFor: () => ({ state: 'running', error: '', start() {}, stop() {}, write(content) { written.push(content); return true; } }),
  });
  const self = () => ({ instance_id: 'aaa', name: 'TM1' });
  const app = express();
  app.use(express.json({ limit: '32mb' }));
  app.use('/api/clipboard', createClipboardRouter({ clipboard: () => clipboard, self, requireAuth: pass, clientOrigin: pass, phones: () => phones, sync: () => ({ devices: async () => [], setDevice: async () => [] }) }));
  app.use('/api/tcli', createClipboardRelayRouter({ clipboard: () => clipboard, self, db, verifyToken: () => true, isLocal: () => true, grants: {} }));
  const listener = http.createServer(app);
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => { clipboard.close(); listener.closeAllConnections(); listener.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${listener.address().port}`;
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()), type };
  };
  return { base, call, store, written, state };
}

test('the page and the phone: add, list, search, the whole text, images, delete with Undo, clear all', async t => {
  const { call, written } = await server(t);
  const added = await call('POST', '/api/clipboard', { kind: 'text', text: 'from the phone', source: { kind: 'phone', name: 'Pixel' } }, { 'X-TA-Device': 'dev-1' });
  assert.equal(added.status, 200);
  assert.deepEqual(added.body.entry.source, { kind: 'phone', id: 'dev-1', name: 'Pixel' });
  assert.deepEqual(written, [{ kind: 'text', text: 'from the phone' }], 'what another device sends is on this computer\'s clipboard');
  const long = 'y'.repeat(70_000);
  const big = (await call('POST', '/api/clipboard', { kind: 'text', text: long })).body.entry;
  assert.equal(big.truncated, true);
  assert.equal((await call('GET', `/api/clipboard/entries/${big.id}`)).body.entry.text.length, long.length);
  const image = (await call('POST', '/api/clipboard', { kind: 'image', mime: 'image/png', data: PNG.toString('base64') })).body.entry;
  const picture = await call('GET', `/api/clipboard/entries/${image.id}/image`);
  assert.equal(picture.type, 'image/png');
  assert.deepEqual(picture.body, PNG);

  const list = (await call('GET', '/api/clipboard')).body;
  assert.equal(list.entries.length, 3);
  assert.equal(list.device.state, 'running');
  assert.equal(list.limits.image_bytes, 10 * 1024 * 1024);
  assert.deepEqual((await call('GET', '/api/clipboard?q=PHONE')).body.entries.map(entry => entry.text), ['from the phone']);

  const removed = await call('DELETE', `/api/clipboard/entries/${added.body.entry.id}`);
  assert.equal(removed.body.undo.kind, 'clipboard');
  assert.equal((await call('GET', '/api/clipboard')).body.entries.length, 2);
  assert.equal((await call('POST', `/api/clipboard/entries/${added.body.entry.id}/restore`)).body.entry.text, 'from the phone');
  assert.equal((await call('DELETE', '/api/clipboard')).body.removed, 3);
  assert.equal((await call('GET', '/api/clipboard')).body.entries.length, 0);
});

test('the long poll answers at the next change; errors and the app off', async t => {
  const { call, state } = await server(t);
  const { seq } = (await call('GET', '/api/clipboard')).body;
  const waiting = call('GET', `/api/clipboard/changes?after=${seq}&wait=10`);
  await new Promise(resolve => setTimeout(resolve, 50));
  await call('POST', '/api/clipboard', { kind: 'text', text: 'news' });
  const answer = (await waiting).body;
  assert.deepEqual(answer.entries.map(entry => entry.text), ['news']);
  assert.ok(answer.seq > seq);
  assert.equal((await call('GET', `/api/clipboard/changes?after=${answer.seq + 50}`)).body.reset, true);
  assert.equal((await call('POST', '/api/clipboard', { kind: 'text', text: 'x'.repeat(1024 * 1024 + 1) })).status, 413);
  assert.equal((await call('POST', '/api/clipboard', { kind: 'image', data: Buffer.alloc(10 * 1024 * 1024 + 9).toString('base64') })).body.error, 'CLIPBOARD_TOO_LARGE');
  assert.equal((await call('GET', '/api/clipboard/entries/nope')).status, 404);
  state.on = false;
  const off = await call('POST', '/api/clipboard', { kind: 'text', text: 'later' });
  assert.equal(off.status, 409);
  assert.equal(off.body.error, 'CLIPBOARD_OFF');
});

test('tcli clip: set, list, get, set --image, get --output, clear', async t => {
  const { base } = await server(t);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-cli-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = async (argv, input = '') => {
    let out = '';
    let err = '';
    const sink = add => ({ write: text => { add(String(text)); return true; }, isTTY: false });
    const code = await tcli.main(argv, {
      env: { TA_HOOK_URL: `${base}/hooks/terminal-activity?task=1&terminal=t-1`, TA_HOOK_TOKEN: 'x' }, cwd,
      stdin: Readable.from([input]), stdout: sink(text => { out += text; }), stderr: sink(text => { err += text; }),
    });
    return { code, out, err };
  };
  assert.match((await run(['clip', 'set', 'hello', 'world'])).out, /^Added: /);
  assert.equal((await run(['clip', 'get'])).out, 'hello world');
  assert.equal((await run(['clip', 'set', '-'], 'from stdin')).code, 0);
  assert.match((await run(['clip', 'list'])).out, /from stdin[\s\S]*hello world/);
  fs.writeFileSync(path.join(cwd, 'a.png'), PNG);
  assert.equal((await run(['clip', 'set', '--image', 'a.png'])).code, 0);
  assert.equal((await run(['clip', 'get'])).code, 1, 'an image needs --output');
  assert.equal((await run(['clip', 'get', '--output', 'b.png'])).code, 0);
  assert.deepEqual(fs.readFileSync(path.join(cwd, 'b.png')), PNG);
  assert.equal((await run(['clip', 'clear'])).code, 1);
  assert.match((await run(['clip', 'clear', '--yes'])).out, /Removed 3 entries/);
  assert.equal((await run(['clip', 'get'])).code, 3);
});

test('the Android app: it is listed with its own switch, a paused phone cannot send, and a new entry wakes it', async t => {
  const { call, state } = await server(t);
  const headers = { 'X-TA-Device': 'dev-9', 'X-TA-Device-Name': 'Pixel 8' };
  const first = await call('GET', '/api/clipboard?limit=10', null, headers);
  assert.deepEqual(first.body.phone, { share: true });
  assert.equal((await call('GET', '/api/clipboard')).body.phone, undefined, 'the page is not a phone');
  const listed = await call('GET', '/api/clipboard/devices');
  assert.deepEqual(listed.body.devices.map(device => [device.instance_id, device.name, device.share, device.state]), [['phone:dev-9', 'Pixel 8', true, 'running']]);
  const off = await call('PUT', '/api/clipboard/devices/phone:dev-9', { share: false });
  assert.equal(off.body.devices[0].state, 'paused');
  assert.equal(state.events, 1, 'a switch wakes the phone');
  const refused = await call('POST', '/api/clipboard', { kind: 'text', text: 'x', source: { kind: 'phone', name: 'Pixel 8' } }, headers);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'CLIPBOARD_PAUSED');
  assert.equal((await call('GET', '/api/clipboard/changes?after=0', null, headers)).body.phone.share, false);
  assert.equal((await call('PUT', '/api/clipboard/devices/phone:nobody', { share: true })).status, 404);
  assert.equal((await call('PUT', '/api/clipboard/devices/phone:dev-9', { share: 'yes' })).status, 400);
  await call('POST', '/api/clipboard', { kind: 'text', text: 'from the page' });
  assert.equal(state.events, 2, 'a new entry wakes the phone');
});
