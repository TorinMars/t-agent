// The pictures of the person's messages in a Claude chat ("Pictures of the person's messages" in docs/design/claude-chat.md and
// claude-chat-page.md): the size from the first bytes, the picture read from the transcript by either id, the sizes in history and in the live
// event, the host's memory, and the page's state.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pictureSize, pictureType } = require('../lib/picture-size');
const { historyPage, pictureOf } = require('../lib/claude-transcript');
const { createClaudeChatHost } = require('../services/claude-chat');
const { createFakeSdk } = require('../test-support/fake-claude-sdk');
const { png, image } = require('../test-support/chat-pictures');

const base64 = bytes => Buffer.from(bytes).toString('base64');
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A JPEG header: an EXIF segment with this orientation, padded to `pad` bytes, then the frame.
function jpeg(width, height, turn = 1, pad = 0) {
  const tiff = Buffer.alloc(26 + pad);
  tiff.write('II', 0, 'latin1'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4); tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10); tiff.writeUInt16LE(3, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(turn, 18);
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const segment = Buffer.alloc(4);
  segment.writeUInt16BE(0xffe1, 0); segment.writeUInt16BE(exif.length + 2, 2);
  const frame = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 5); frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment, exif, frame, Buffer.from([0xff, 0xd9])]);
}

test('the type and size come from the signature and the header', () => {
  assert.deepEqual(pictureSize(base64(png(300, 200))), { width: 300, height: 200 });
  const gif = Buffer.from('GIF89a\x40\x01\xf0\x00\x00\x00\x00', 'latin1');
  assert.deepEqual([pictureType(gif), pictureSize(base64(gif))], ['image/gif', { width: 320, height: 240 }]);
  const webp = Buffer.alloc(34);
  webp.write('RIFF', 0, 'latin1'); webp.write('WEBPVP8X', 8, 'latin1'); webp.writeUIntLE(639, 24, 3); webp.writeUIntLE(479, 27, 3);
  assert.deepEqual([pictureType(webp), pictureSize(base64(webp))], ['image/webp', { width: 640, height: 480 }]);
  assert.deepEqual(pictureSize(base64(jpeg(800, 600))), { width: 800, height: 600 });
  assert.deepEqual(pictureSize(base64(jpeg(800, 600, 6))), { width: 600, height: 800 }, 'a turned photo');
  assert.deepEqual(pictureSize(base64(jpeg(800, 600, 1, 65000))), { width: 800, height: 600 });
  for (const other of [base64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), 'not base64 !', '', null]) assert.equal(pictureSize(other), null);
  assert.equal(pictureType(Buffer.from('<svg/>')), null);
});

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-pictures-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const block = picture => ({ type: 'image', source: { type: 'base64', media_type: picture.media_type, data: picture.data } });
const A = image(300, 200), B = image(40, 400, [200, 50, 50]), C = image(100, 100), TOOL = image(9, 9);
function transcript(name, entries) {
  const file = path.join(folder, name);
  let parent = null;
  fs.writeFileSync(file, entries.map((entry, i) => {
    const line = JSON.stringify({ uuid: uuid(i + 1), parentUuid: parent, isSidechain: false, timestamp: new Date(2026, 0, 1, 0, 0, i).toISOString(), ...entry });
    parent = entry.uuid || uuid(i + 1);
    return line;
  }).join('\n') + '\n');
  return file;
}
const MID = uuid(77);
const FILE = transcript('one.jsonl', [
  { type: 'user', message: { role: 'user', content: [block(A), block(B), { type: 'text', text: 'two pictures' }] } },
  { type: 'assistant', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [block(TOOL)] }] } },
  { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', source_uuid: MID, prompt: [block(C), { type: 'text', text: 'while it ran' }] } },
]);

test('a picture is read by the message uuid, or by the page id of a message handed over while a turn ran', () => {
  assert.equal(pictureOf(FILE, { id: uuid(1), index: 0 }).data, A.data);
  assert.equal(pictureOf(FILE, { id: uuid(1), index: 1 }).data, B.data);
  assert.equal(pictureOf(FILE, { id: MID, index: 0 }).data, C.data);
  assert.equal(pictureOf(FILE, { id: uuid(1), index: 2 }), null, 'no third picture');
  assert.equal(pictureOf(FILE, { id: uuid(3), index: 0 }), null, 'a tool result is not the person');
  assert.equal(pictureOf(FILE, { id: uuid(99), index: 0 }), null);
  assert.equal(pictureOf(null, { id: uuid(1), index: 0 }), null);
});

test('history leaves the data out and gives the sizes of the pictures of user messages', () => {
  const { messages } = historyPage(FILE, {});
  const [first, , result] = messages;
  assert.deepEqual(first.message.content.slice(0, 2).map(part => [part.source, part.size]), [
    [{ type: 'base64', media_type: 'image/png' }, { width: 300, height: 200 }], [{ type: 'base64', media_type: 'image/png' }, { width: 40, height: 400 }]]);
  assert.equal(result.message.content[0].content[0].size, undefined, 'not of a tool result');
  assert.ok(!JSON.stringify(messages).includes(A.data));
});

function setup(file = null) {
  const sdk = createFakeSdk();
  const adapter = {
    row: (taskId, id) => (id === 'a' ? { sessionId: '11111111-2222-4333-8444-555555555555', title: 'Claude 1', workDir: folder, backend: null, archived: false, settings: {} } : null),
    prepare: () => ({ sessionId: '11111111-2222-4333-8444-555555555555', resume: false, cwd: folder, env: {}, permissionMode: 'default', settings: { hooks: {} }, name: null }),
    release() {}, bypassAllowed: () => false, setSessionId() {}, saveSettings() {}, historyFile: () => file, busyElsewhere: () => false,
    changed() {}, input() {}, turnEnded() {}, attention() {},
  };
  const host = createClaudeChatHost({ adapter, loadSdk: sdk.loadSdk, log: { warn() {} } });
  const events = [];
  host.subscribe(1, 'a', 0, text => events.push(JSON.parse(text)));
  return { host, events, sdk };
}
const gone = promise => assert.rejects(promise, error => error.message === 'CHAT_PICTURE_NOT_FOUND' && error.statusCode === 404);

test('the host answers a message that waits or was just sent from memory, and says the sizes in the user event', async t => {
  const { host, events } = setup();
  t.after(() => host.dispose());
  assert.equal(host.snapshot(1, 'a').pictures, true);
  const id = uuid(5);
  host.submit(1, 'a', { id, text: 'look', images: [A, B] });
  const waiting = await host.picture(1, 'a', id, '1');
  assert.deepEqual([waiting.type, waiting.body.toString('base64')], ['image/png', B.data]);
  for (let i = 0; i < 400 && !events.some(event => event.type === 'user'); i += 1) await new Promise(resolve => setTimeout(resolve, 5));
  const said = events.find(event => event.type === 'user');
  assert.deepEqual([said.images, said.pictures], [2, [{ width: 300, height: 200 }, { width: 40, height: 400 }]]);
  assert.equal((await host.picture(1, 'a', id, 0)).body.toString('base64'), A.data);
  await gone(host.picture(1, 'a', id, 2));
  await gone(host.picture(1, 'a', 'unknown-id', 0));
  await gone(host.picture(1, 'a', '../x', 0));
  await gone(host.picture(1, 'a', id, '1.5'));
});

test('the host finds an older picture in the transcript, and serves only what is a picture by its signature', async t => {
  const svg = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')) } };
  const file = transcript('two.jsonl', [{ type: 'user', message: { role: 'user', content: [block(C), svg] } }]);
  const { host } = setup(file);
  t.after(() => host.dispose());
  assert.equal((await host.picture(1, 'a', uuid(1), 0)).body.toString('base64'), C.data);
  await gone(host.picture(1, 'a', uuid(1), 1));
});

test('the page takes the sizes from history, from the user event and from its own send; an older engine stays with the words', async () => {
  const { createChat, reduce, toRows } = await import('../scripts/h5-shell/chat/chat-state.mjs');
  const items = state => toRows(state).filter(row => row.type === 'user').map(row => [row.item.id, row.item.images, row.item.pictures]);
  const sized = { type: 'image', source: { type: 'base64', media_type: 'image/png' }, size: { width: 3, height: 2 } };
  const old = { type: 'image', source: { type: 'base64', media_type: 'image/png' } };
  const entry = (n, part) => ({ uuid: uuid(n), type: 'user', message: { role: 'user', content: [part] }, timestamp: new Date(2026, 0, n).toISOString() });
  let state = reduce(createChat(), { type: 'history', messages: [entry(1, sized), entry(2, old)], next: null });
  assert.deepEqual(items(state), [[uuid(1), 1, [{ width: 3, height: 2 }]], [uuid(2), 1, undefined]]);

  state = reduce(createChat(), { type: 'snapshot', snapshot: { pictures: true, state: 'idle' } });
  assert.equal(state.pictures, true);
  state = reduce(state, { type: 'send', id: 'x', text: '', images: 1, pictures: [{ width: 3, height: 2 }] });
  assert.deepEqual(items(state), [['x', 1, [{ width: 3, height: 2 }]]]);
  state = reduce(state, { type: 'event', event: { type: 'user', id: 'x', text: '', images: 1, pictures: [{ width: 3, height: 2 }], seq: 1 } });
  assert.deepEqual(items(state), [['x', 1, [{ width: 3, height: 2 }]]]);
  state = reduce(state, { type: 'event', event: { type: 'user', id: 'y', text: 'from elsewhere', images: 2, seq: 2 } });
  assert.deepEqual(items(state).at(-1), ['y', 2, undefined], 'an event without sizes');
  assert.equal(reduce(createChat(), { type: 'snapshot', snapshot: { state: 'idle' } }).pictures, false);
});

test('the sent pictures kept by the page are bounded and released', async () => {
  const { keepSent, dropSent, sentUrl, SENT_KEPT } = await import('../scripts/h5-shell/chat/sent-pictures.mjs');
  const revoked = [];
  const original = URL.revokeObjectURL;
  URL.revokeObjectURL = url => { revoked.push(url); original.call(URL, url); };
  try {
    keepSent('one', [image(2, 2), image(3, 3)]);
    const first = sentUrl('one', 1);
    assert.match(first, /^blob:/);
    for (let i = 0; i < SENT_KEPT; i += 1) keepSent(`m${i}`, [image(2, 2)]);
    assert.equal(sentUrl('one', 0), '');
    assert.ok(revoked.includes(first));
    dropSent('m1');
    assert.equal(sentUrl('m1', 0), '');
  } finally { URL.revokeObjectURL = original; }
});
