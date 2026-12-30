'use strict';
// A large picture of a chat message is drawn smaller before it is sent (scripts/h5-shell/chat/chat-image.mjs).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'chat', 'chat-image.mjs')).href);
const MIB = 1024 * 1024;

// `bytes(width, height, type, quality)`: how large a drawing comes out.
function fake(width, height, bytes = () => 1000) {
  const drawn = [];
  return {
    drawn,
    decode: async () => ({ width, height }),
    draw: async (bitmap, w, h, type, quality) => { drawn.push([w, h, type, quality]); return { type, size: bytes(w, h, type, quality) }; },
  };
}

test('a small picture is sent as it is, a GIF too', async () => {
  const { fitImage } = await load();
  for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
    const file = { type, size: 2 * MIB };
    const tools = fake(2000, 1000);
    assert.equal(await fitImage(file, tools), file);
    assert.equal(tools.drawn.length, 0);
  }
});

test('over 20 MB is refused before it is read', async () => {
  const { fitImage } = await load();
  await assert.rejects(fitImage({ type: 'image/png', size: 20 * MIB + 1 }, { decode: () => assert.fail('read') }), { code: 'IMAGE_TOO_LARGE' });
  const tools = fake(100, 100);
  assert.ok(await fitImage({ type: 'image/png', size: 20 * MIB }, tools));
});

test('too many pixels or bytes: drawn again, at most 2000 a side', async () => {
  const { fitImage } = await load();
  const wide = fake(8000, 4000);
  assert.equal((await fitImage({ type: 'image/png', size: MIB }, wide)).type, 'image/png');
  assert.deepEqual(wide.drawn, [[2000, 1000, 'image/png', undefined]]);
  const photo = fake(1000, 1500);
  assert.equal((await fitImage({ type: 'image/jpeg', size: 6 * MIB }, photo)).type, 'image/jpeg');
  assert.deepEqual(photo.drawn, [[1000, 1500, 'image/jpeg', 0.92]]);
  const other = fake(100, 100);
  await fitImage({ type: 'image/heic', size: 1000 }, other);
  assert.equal(other.drawn[0][2], 'image/jpeg');
});

test('what stays large goes to JPEG, then smaller', async () => {
  const { fitImage, SEND_BYTES } = await load();
  const tools = fake(2000, 2000, width => (width > 1500 ? SEND_BYTES + 1 : SEND_BYTES));
  const blob = await fitImage({ type: 'image/png', size: 9 * MIB }, tools);
  assert.equal(blob.size, SEND_BYTES);
  assert.deepEqual(tools.drawn.map(([w, , type]) => `${w} ${type.slice(6)}`), [
    '2000 png', '2000 jpeg', '2000 jpeg', '2000 jpeg', '1600 png', '1600 jpeg', '1600 jpeg', '1600 jpeg', '1280 png',
  ]);
});
