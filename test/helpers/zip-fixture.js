// Small zip files shaped like an APK, for the tests of the delta updates (services/apk-delta.js, test/apk-delta.test.js, test/android-apk.test.js):
// entries stored or deflated, an extra field that pads the data to an alignment (as zipalign does), an optional block between the last entry and the
// central directory (the APK Signing Block), and the switches the delta must refuse (zip64 markers, a data descriptor).
'use strict';

const zlib = require('node:zlib');

// `entries`: [{ name, data (Buffer), store (no compression), align (pad the data to this many bytes), dataDescriptor }].
// Options: `signingBlock` (Buffer placed before the central directory), `zip64` (the end record says zip64), `comment` (of the end record).
function makeZip(entries, { signingBlock = null, zip64 = false, comment = Buffer.alloc(0) } = {}) {
  const parts = [];
  const central = [];
  let at = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const method = entry.store ? 0 : 8;
    const compressed = entry.store ? entry.data : zlib.deflateRawSync(entry.data, { level: entry.level ?? 6 });
    const crc = zlib.crc32(entry.data);
    const flags = entry.dataDescriptor ? 8 : 0;
    let extra = Buffer.alloc(0);
    if (entry.align) {
      const unpadded = at + 30 + name.length;
      extra = Buffer.alloc((entry.align - (unpadded % entry.align)) % entry.align);
    }
    if (entry.extraPad) extra = Buffer.concat([extra, Buffer.alloc(entry.extraPad)]);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(entry.dataDescriptor ? 0 : crc, 14);
    local.writeUInt32LE(entry.dataDescriptor ? 0 : compressed.length, 18);
    local.writeUInt32LE(entry.dataDescriptor ? 0 : entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const offset = at;
    parts.push(local, name, extra, compressed);
    at += 30 + name.length + extra.length + compressed.length;
    if (entry.dataDescriptor) {
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(compressed.length, 8);
      descriptor.writeUInt32LE(entry.data.length, 12);
      parts.push(descriptor);
      at += 16;
    }
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(entry.data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([record, name]));
  }
  if (signingBlock) { parts.push(signingBlock); at += signingBlock.length; }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : at, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...parts, cd, end, comment]);
}

// Deterministic bytes that do not compress away (a stand-in for the VPN core).
function noise(length, seed = 1) {
  const out = Buffer.alloc(length);
  let state = seed >>> 0 || 1;
  for (let index = 0; index < length; index += 1) {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    out[index] = state & 0xff;
  }
  return out;
}

module.exports = { makeZip, noise };
