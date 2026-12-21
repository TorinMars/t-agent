'use strict';
// Draws the icon of T-Agent Browser as ten PNG files of an .iconset (no tool beyond Node: the PNG is encoded here with zlib), for
// scripts/build-browser-app.js, which turns the folder into AppIcon.icns with `iconutil -c icns`. The picture: a dark rounded square with a
// blue globe (a ring, one meridian and one parallel). Same file names as the Mac app's icon (ICON_FILES of scripts/build-mac-app.js).
//   node scripts/browser-app/make-icon.js <folder.iconset>
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ICON_FILES = [
  ['icon_16x16', 16], ['icon_16x16@2x', 32], ['icon_32x32', 32], ['icon_32x32@2x', 64], ['icon_128x128', 128],
  ['icon_128x128@2x', 256], ['icon_256x256', 256], ['icon_256x256@2x', 512], ['icon_512x512', 512], ['icon_512x512@2x', 1024],
];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6; // 8 bits, RGBA
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// The colour of the picture at (x, y) in 0..1 coordinates as [r, g, b, a] (a in 0..1), before anti-aliasing.
function sample(x, y) {
  // The rounded square (the macOS icon grid leaves a margin of about 10 %).
  const left = 0.1, right = 0.9, radius = 0.18;
  const dx = Math.max(left + radius - x, 0, x - (right - radius));
  const dy = Math.max(left + radius - y, 0, y - (right - radius));
  if (x < left || x > right || y < left || y > right || Math.hypot(dx, dy) > radius) return [0, 0, 0, 0];
  const shade = 1 - (y - left) / (right - left) * 0.35;
  let colour = [30 * shade, 42 * shade, 58 * shade];
  const cx = 0.5, cy = 0.5, r = 0.27, line = 0.028;
  const d = Math.hypot(x - cx, y - cy);
  const onRing = Math.abs(d - r) < line;
  const inside = d < r;
  const meridian = inside && (Math.abs(x - cx) < line * 0.7 || Math.abs(((x - cx) / (r * 0.5)) ** 2 + ((y - cy) / r) ** 2 - 1) < 0.09);
  const parallel = inside && Math.abs(y - cy) < line * 0.7;
  if (onRing || meridian || parallel) colour = [96, 165, 250];
  return [colour[0], colour[1], colour[2], 1];
}

function render(size) {
  const out = Buffer.alloc(size * size * 4);
  const grid = size <= 64 ? 4 : 2; // samples per axis per pixel
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < grid; sy += 1) {
        for (let sx = 0; sx < grid; sx += 1) {
          const [cr, cg, cb, ca] = sample((px + (sx + 0.5) / grid) / size, (py + (sy + 0.5) / grid) / size);
          r += cr * ca; g += cg * ca; b += cb * ca; a += ca;
        }
      }
      const n = grid * grid, at = (py * size + px) * 4;
      out[at] = a ? Math.round(r / a) : 0; out[at + 1] = a ? Math.round(g / a) : 0; out[at + 2] = a ? Math.round(b / a) : 0; out[at + 3] = Math.round(255 * a / n);
    }
  }
  return out;
}

function writeIconset(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const cache = new Map();
  for (const [name, size] of ICON_FILES) {
    if (!cache.has(size)) cache.set(size, encodePng(size, render(size)));
    fs.writeFileSync(path.join(folder, `${name}.png`), cache.get(size));
  }
}

if (require.main === module) {
  if (!process.argv[2]) { console.error('Usage: node make-icon.js <folder.iconset>'); process.exit(2); }
  writeIconset(path.resolve(process.argv[2]));
}

module.exports = { ICON_FILES, writeIconset, encodePng, render };
