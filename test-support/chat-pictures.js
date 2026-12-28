'use strict';
// Real little pictures for the tests of the pictures a chat message carries: a PNG of any size and one colour, drawn with node's own zlib.
const zlib = require('node:zlib');

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
  return out;
};

function png(width, height, [r, g, b] = [66, 133, 244]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const line = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    const shade = x < width / 2 ? 1 : 0.6;
    line.set([r * shade, g * shade, b * shade], 1 + x * 3);
  }
  const pixels = Buffer.concat(Array.from({ length: height }, () => line));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const image = (width, height, color) => ({ media_type: 'image/png', data: png(width, height, color).toString('base64') });

module.exports = { png, image };
