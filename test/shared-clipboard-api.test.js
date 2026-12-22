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

async function server(t, { verifyToken = () => true } = {}) {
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
  app.use('/api/tcli', createClipboardRelayRouter({ clipboard: () => clipboard, self, db, verifyToken, isLocal: () => true, grants: { verify: () => ({ error: 'GRANT_INVALID' }) } }));
  const listener = http.createServer(app);
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => { clipboard.close(); listener.closeAllConnections(); listener.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${listener.address().port}`;
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()), type };
  };
  return { base, call, store, written, state, db };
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

function cli(base) {
  return async (argv, input = '') => {
    let out = '';
    let err = '';
    const sink = add => ({ write: text => { add(String(text)); return true; }, isTTY: false });
    const code = await tcli.main(argv, {
      env: { TA_HOOK_URL: `${base}/hooks/terminal-activity?task=1&terminal=t-1`, TA_HOOK_TOKEN: 'x' }, cwd: os.tmpdir(),
      stdin: Readable.from([input]), stdout: sink(text => { out += text; }), stderr: sink(text => { err += text; }),
    });
    return { code, out, err };
  };
}
// Another engine's copy of the history, fed with what the sync would pull.
function peerOf(t, store) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  t.after(() => db.close());
  const peer = createClipboardStore({ db, dir: path.join(os.tmpdir(), 'clip-peer-none'), selfId: () => 'bbb' });
  return { pull() { for (const row of store.exportPage(0).entries) peer.mergeRow(row); return peer.list().entries.map(entry => entry.id).sort(); } };
}
const add = (store, text) => store.add({ kind: 'text', text }, { kind: 'phone', id: 'dev-1', name: 'Pixel' }).row;

test('tcli clip rm and restore by id: found, missing and mixed, carried to another engine like a delete of the page', async t => {
  const { base, store, state } = await server(t);
  const run = cli(base);
  const peer = peerOf(t, store);
  const [one, two, three] = ['one', 'two', 'three'].map(text => add(store, text));
  const all = [one.id, two.id, three.id].sort();
  assert.deepEqual(peer.pull(), all);
  const changes = [];
  store.onChange(change => changes.push(change.local));

  const mixed = await run(['clip', 'rm', one.id, 'nope', two.id, one.id]);
  assert.equal(mixed.code, 0, mixed.err);
  assert.match(mixed.out, new RegExp(`^${one.id}  \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  Pixel  one\n${two.id}  .*  Pixel  two\nnope  not found\nRemoved 2 entries\n$`));
  assert.deepEqual(changes, [true, true], 'a local change: what makes the sync poke the peers');
  assert.equal(store.get(one.id).deleted, 1);
  assert.equal(store.get(one.id).text, '');
  assert.deepEqual(peer.pull(), [three.id]);

  state.on = false;
  const back = await run(['clip', 'restore', one.id, two.id, three.id]);
  assert.equal(back.code, 0, back.err);
  assert.match(back.out, new RegExp(`${three.id}  cannot be restored[^\n]*\nRestored 2 entries\n$`));
  assert.deepEqual(peer.pull(), all);

  assert.equal((await run(['clip', 'rm', one.id])).code, 0, 'works while the app is off, like clear');
  assert.equal(JSON.parse((await run(['clip', 'restore', one.id, '--json'])).out).count, 1);

  // None found; an empty or dot id never reaches the route that clears everything.
  for (const id of ['', '.', '..', 'latest', 'nope']) assert.equal((await run(['clip', 'rm', id])).code, 3, `"${id}"`);
  assert.equal((await run(['clip', 'restore', 'nope'])).code, 3);
  assert.equal((await run(['clip', 'rm'])).code, 1);
  assert.equal(store.list().entries.length, 3);
});

test('tcli clip rm --text: a count without --yes, then only the entries with exactly that text', async t => {
  const { base, store, db } = await server(t);
  const run = cli(base);
  const word = '\u6d4b\u8bd5 \u2713 done';
  const same = [add(store, word), add(store, 'between'), add(store, `${word}\n`), add(store, 'between again'), add(store, `${word}\r\n`)].filter(row => !row.text.startsWith('between'));
  const others = [add(store, `${word} and more`), add(store, `${word}\n\n`), add(store, ` ${word}`)];
  const image = store.add({ kind: 'image', data: PNG }, { kind: 'phone', id: 'dev-1', name: 'Pixel' }).row;
  const before = store.list().entries.length;

  const dry = await run(['clip', 'rm', '--text', word]);
  assert.equal(dry.code, 1);
  assert.match(dry.out, /^3 entries with exactly this text, from \S+ \S+ to \S+ \S+ \(UTC\)\. Nothing was removed\.\nRun it again with --yes after the user agreed\./);
  assert.equal(store.list().entries.length, before);

  const done = await run(['clip', 'rm', '--text', '-', '--yes'], `${word}\n`);
  assert.equal(done.code, 0, done.err);
  assert.equal(done.out, 'Removed 3 entries\n');
  const left = store.list().entries.map(entry => entry.id);
  for (const row of same) assert.ok(!left.includes(row.id));
  for (const row of [...others, image]) assert.ok(left.includes(row.id));
  assert.equal((await run(['clip', 'restore', ...same.map(row => row.id)])).code, 0);
  assert.equal(JSON.parse((await run(['clip', 'rm', '--text', word, '--yes', '--json'])).out).ids.length, 3);

  assert.equal((await run(['clip', 'rm', '--text', 'no such text', '--yes'])).code, 3);
  assert.equal((await run(['clip', 'rm', '--text', '\n', '--yes'])).code, 1);
  assert.equal((await run(['clip', 'rm', 'x', '--text', word])).code, 1);

  // At most 500 in one call.
  const insert = store.get(others[0].id);
  const put = db.prepare(`INSERT INTO clipboard_entries (${Object.keys(insert).join(', ')}) VALUES (${Object.keys(insert).map(key => `@${key}`).join(', ')})`);
  for (let i = 0; i < 501; i += 1) put.run({ ...insert, id: `many-${i}`, text: 'many' });
  assert.match((await run(['clip', 'rm', '--text', 'many', '--yes'])).out, /^Removed 500 entries\n1 more are left/);
  assert.match((await run(['clip', 'rm', '--text', 'many', '--yes'])).out, /^Removed 1 entry\n$/);
});

test('tcli clip rm and restore are behind the terminal credential like the other commands', async t => {
  const { base, store, call } = await server(t, { verifyToken: () => false });
  const row = add(store, 'keep');
  const run = cli(base);
  for (const argv of [['clip', 'rm', row.id], ['clip', 'rm', '--text', 'keep', '--yes'], ['clip', 'restore', row.id], ['clip', 'clear', '--yes']]) {
    const refused = await run(argv);
    assert.equal(refused.code, 2, argv.join(' '));
    assert.match(refused.err, /TCLI_AUTH_INVALID/);
  }
  const grant = await call('POST', '/api/tcli/clip/remove', { ids: [row.id] }, { 'X-T-Agent-Grant': 'tsg_x' });
  assert.equal(grant.status, 403);
  assert.equal((await call('POST', '/api/tcli/clip/remove', { ids: [row.id] })).status, 404, 'without the headers the relay does not take it');
  assert.equal(store.list().entries.length, 1);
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
