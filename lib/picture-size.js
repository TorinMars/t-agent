'use strict';
// The type and the size of a picture, read from the first bytes of its base64 data (PNG, JPEG, GIF, WebP): the chat keeps the room of a sent
// picture before it has loaded ("Pictures of the person's messages" in docs/design/claude-chat.md). The server and the page both use it, so there
// is no Buffer here. A JPEG that the camera stored turned (EXIF orientation 5 to 8) has its width and height as the browser draws it.

const PREFIX = 88 * 1024; // base64 characters read first: 64 KiB of the file

const bytesOf = base64 => {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};
const ascii = (bytes, from, text) => bytes.length >= from + text.length && [...text].every((char, i) => bytes[from + i] === char.charCodeAt(0));
const be = (b, at, n) => { let v = 0; for (let i = 0; i < n; i += 1) v = v * 256 + b[at + i]; return v; };
const le = (b, at, n) => { let v = 0; for (let i = n - 1; i >= 0; i -= 1) v = v * 256 + b[at + i]; return v; };

// The type by the signature, or null.
function pictureType(bytes) {
  if (ascii(bytes, 0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'image/gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  return null;
}

// The orientation of an EXIF segment that begins at `from`, or 1.
function orientation(b, from, end) {
  if (!ascii(b, from, 'Exif\0\0')) return 1;
  const tiff = from + 6;
  const read = ascii(b, tiff, 'II') ? le : be;
  const directory = tiff + read(b, tiff + 4, 4);
  if (directory + 2 > end) return 1;
  const count = read(b, directory, 2);
  for (let i = 0; i < count; i += 1) {
    const entry = directory + 2 + i * 12;
    if (entry + 12 > end) break;
    if (read(b, entry, 2) === 0x0112) return read(b, entry + 8, 2);
  }
  return 1;
}

function jpegSize(b) {
  let turned = false;
  for (let at = 2; at + 4 <= b.length;) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    const length = be(b, at + 2, 2);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > b.length) return null;
      const height = be(b, at + 5, 2);
      const width = be(b, at + 7, 2);
      return turned ? { width: height, height: width } : { width, height };
    }
    if (marker === 0xe1) turned = turned || orientation(b, at + 4, Math.min(b.length, at + 2 + length)) >= 5;
    at += 2 + length;
  }
  return null;
}

function sizeOfBytes(b, type) {
  if (type === 'image/png') return b.length >= 24 ? { width: be(b, 16, 4), height: be(b, 20, 4) } : null;
  if (type === 'image/gif') return b.length >= 10 ? { width: le(b, 6, 2), height: le(b, 8, 2) } : null;
  if (type === 'image/jpeg') return jpegSize(b);
  if (b.length < 30) return null;
  if (ascii(b, 12, 'VP8 ')) return { width: le(b, 26, 2) & 0x3fff, height: le(b, 28, 2) & 0x3fff };
  if (ascii(b, 12, 'VP8L')) { const bits = le(b, 21, 4); return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }; }
  if (ascii(b, 12, 'VP8X')) return { width: le(b, 24, 3) + 1, height: le(b, 27, 3) + 1 };
  return null;
}

// { width, height } of base64 data, or null when it cannot be told.
function pictureSize(base64) {
  if (typeof base64 !== 'string') return null;
  const read = text => {
    let bytes;
    try { bytes = bytesOf(text); } catch { return null; }
    const type = pictureType(bytes);
    const size = type ? sizeOfBytes(bytes, type) : null;
    return size && size.width > 0 && size.height > 0 ? size : null;
  };
  return read(base64.slice(0, PREFIX)) || (base64.length > PREFIX ? read(base64) : null);
}

module.exports = { pictureType, pictureSize };
