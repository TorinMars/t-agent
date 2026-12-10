// Updates that fetch only what changed ("Delta updates" in docs/design/android-app-delta.md). An APK is a zip: the new APK is rebuilt byte for byte from the
// old one plus the changed parts. The new file's end record and central directory are read with HTTP Range requests; each large entry whose name, CRC-32,
// sizes and method equal an entry of the old APK takes its compressed bytes from the old file; everything else of the new file (the local headers with
// their alignment, the other entries, the APK Signing Block, the central directory and the end record) is fetched by Range. The file is written in order
// (so a part on disk is always a prefix of the new file, and resumes like a whole download) and checked with the release's size and SHA-256 at the end:
// any doubt throws DeltaRefused, and the caller fetches the whole file instead.
//
// The same rules are in the Android app (apps/android/.../core/ApkDelta.kt) for its download from the engine. This module is pure where it can be
// (Buffers in, plans out) and is used by services/android-apk.js (the engine's fetch from GitHub) and scripts/android-app/build.js (the build's note).
'use strict';

const fs = require('node:fs');

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_SIZE = 22;
const LOCAL_SIZE = 30;
const CENTRAL_SIZE = 46;
// The end record is in the last 22 + 65535 bytes (its comment is at most 65535 bytes).
const TAIL_BYTES = EOCD_SIZE + 0xffff;
// A central directory larger than this is not an APK of this app (v2.240.0: 1,100 entries in 72 KB).
const MAX_CENTRAL_BYTES = 4 * 1024 * 1024;
// Only entries at least this large are taken from the old file: in practice the VPN core (23.5 MB compressed) and resources.arsc. Small entries are not
// worth a range of their own.
const MIN_REUSE_BYTES = 256 * 1024;
// A local header's name and extra field (the alignment padding of a stored or page-aligned entry can be up to 64 KB).
const MAX_LOCAL_HEADER = LOCAL_SIZE + 0xffff + 0xffff;

class DeltaRefused extends Error {
  constructor(reason) {
    super(`ANDROID_APP_DELTA_REFUSED: ${reason}`);
    this.code = 'ANDROID_APP_DELTA_REFUSED';
    this.reason = reason;
  }
}

const refuse = reason => { throw new DeltaRefused(reason); };

// The end record in `tail` (the last bytes of a file of `size` bytes, starting at `tailStart`): { cdOffset, cdSize, count }. Refused: no end record,
// zip64, more than one disk, a central directory that is too large or does not end where the end record starts (an APK's always does).
function readEnd(tail, tailStart, size) {
  if (!Buffer.isBuffer(tail) || tailStart < 0 || tailStart + tail.length !== size) refuse('the tail is not the end of the file');
  let at = -1;
  for (let index = tail.length - EOCD_SIZE; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) === EOCD_SIG && tail.readUInt16LE(index + 20) === tail.length - index - EOCD_SIZE) { at = index; break; }
  }
  if (at < 0) refuse('no end of central directory');
  const disk = tail.readUInt16LE(at + 4);
  const cdDisk = tail.readUInt16LE(at + 6);
  const onDisk = tail.readUInt16LE(at + 8);
  const count = tail.readUInt16LE(at + 10);
  const cdSize = tail.readUInt32LE(at + 12);
  const cdOffset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) refuse('zip64');
  if (at >= 20 && tail.readUInt32LE(at - 20) === ZIP64_LOCATOR_SIG) refuse('zip64');
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) refuse('more than one disk');
  if (cdSize > MAX_CENTRAL_BYTES || count === 0) refuse('central directory size');
  const eocdOffset = tailStart + at;
  if (cdOffset + cdSize !== eocdOffset) refuse('the central directory does not end at the end record');
  return { cdOffset, cdSize, count, eocdOffset };
}

// The entries of a central directory: [{ name (Buffer), key, flags, method, crc, compressedSize, size, offset }]. Every offset must lie before the
// directory; zip64 and encrypted entries are refused.
function readCentral(buffer, end) {
  if (!Buffer.isBuffer(buffer) || buffer.length !== end.cdSize) refuse('central directory length');
  const entries = [];
  let at = 0;
  for (let index = 0; index < end.count; index += 1) {
    if (at + CENTRAL_SIZE > buffer.length || buffer.readUInt32LE(at) !== CENTRAL_SIG) refuse('central directory entry');
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const disk = buffer.readUInt16LE(at + 34);
    const offset = buffer.readUInt32LE(at + 42);
    const next = at + CENTRAL_SIZE + nameLength + extraLength + commentLength;
    if (next > buffer.length) refuse('central directory entry length');
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff || disk === 0xffff) refuse('zip64');
    if (flags & 1) refuse('encrypted entry');
    if (disk !== 0) refuse('more than one disk');
    if (offset + LOCAL_SIZE + nameLength + compressedSize > end.cdOffset) refuse('entry outside the file');
    const name = Buffer.from(buffer.subarray(at + CENTRAL_SIZE, at + CENTRAL_SIZE + nameLength));
    entries.push({ name, key: [name.toString('hex'), crc, compressedSize, size, method].join(':'), flags, method, crc, compressedSize, size, offset });
    at = next;
  }
  if (at !== buffer.length) refuse('central directory length');
  return entries;
}

// Where the data of `entry` starts, from its local header (`header`: at least the 30 fixed bytes and the name, read at entry.offset). The header must
// name the same entry with the same method and, without a data descriptor, the same CRC and compressed size.
function dataStart(header, entry) {
  if (!Buffer.isBuffer(header) || header.length < LOCAL_SIZE + entry.name.length) refuse('local header length');
  if (header.readUInt32LE(0) !== LOCAL_SIG) refuse('local header signature');
  const flags = header.readUInt16LE(6);
  const method = header.readUInt16LE(8);
  const nameLength = header.readUInt16LE(26);
  const extraLength = header.readUInt16LE(28);
  if (nameLength !== entry.name.length || !header.subarray(LOCAL_SIZE, LOCAL_SIZE + nameLength).equals(entry.name)) refuse('local header name');
  if (method !== entry.method) refuse('local header method');
  if (flags & 8) refuse('data descriptor');
  if (header.readUInt32LE(14) !== entry.crc || header.readUInt32LE(18) !== entry.compressedSize) refuse('local header sizes');
  return entry.offset + LOCAL_SIZE + nameLength + extraLength;
}

// The entries of the new file that can be taken from the old one: same name, CRC-32, compressed and uncompressed size and method, at least `minBytes`
// compressed, without a data descriptor on either side (its local header would not carry the sizes), and a name that appears once in the old file.
function matchEntries(next, old, minBytes = MIN_REUSE_BYTES) {
  const byKey = new Map();
  const names = new Map();
  for (const entry of old) names.set(entry.name.toString('hex'), (names.get(entry.name.toString('hex')) || 0) + 1);
  for (const entry of old) if (names.get(entry.name.toString('hex')) === 1) byKey.set(entry.key, entry);
  const pairs = [];
  const seen = new Set();
  for (const entry of next) {
    const match = byKey.get(entry.key);
    if (!match || entry.compressedSize < minBytes || (entry.flags & 8) || (match.flags & 8) || seen.has(entry.key)) continue;
    seen.add(entry.key);
    pairs.push({ next: entry, old: match });
  }
  return pairs;
}

// The plan of the new file: segments in file order, each { start, end } of the new file and either `from` (the offset of the same bytes in the old file)
// or remote. `reused`: [{ start, length, from }] spans of entry data. They must not overlap and must lie before the central directory.
function planSegments(size, cdOffset, reused) {
  const spans = [...reused].sort((a, b) => a.start - b.start);
  const segments = [];
  let at = 0;
  for (const span of spans) {
    if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.length) || span.length <= 0 || span.start < at || span.start + span.length > cdOffset) refuse('overlapping data');
    if (span.start > at) segments.push({ start: at, end: span.start });
    segments.push({ start: span.start, end: span.start + span.length, from: span.from });
    at = span.start + span.length;
  }
  if (at > size) refuse('data past the end');
  if (at < size) segments.push({ start: at, end: size });
  return segments;
}

// The bytes the plan fetches (remote segments) from `have` on.
function remoteBytes(segments, have = 0) {
  return segments.reduce((sum, segment) => (segment.from === undefined ? sum + Math.max(0, segment.end - Math.max(segment.start, have)) : sum), 0);
}

// --- Reading a whole zip that is on disk (the old APK, and the build's note). ---

function readAt(fd, start, length) {
  const buffer = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const read = fs.readSync(fd, buffer, got, length - got, start + got);
    if (read <= 0) refuse('short read');
    got += read;
  }
  return buffer;
}

// { size, end, entries, dataStart(entry) } of a zip file on disk. Refused like a remote one. `dataStart` reads the entry's local header when asked
// (only the entries that are reused), so an entry with a data descriptor elsewhere in the file does not matter.
function readLocalZip(file) {
  const fd = fs.openSync(file, 'r');
  let size;
  let end;
  let entries;
  try {
    size = fs.fstatSync(fd).size;
    const tailLength = Math.min(size, TAIL_BYTES);
    end = readEnd(readAt(fd, size - tailLength, tailLength), size - tailLength, size);
    entries = readCentral(readAt(fd, end.cdOffset, end.cdSize), end);
  } finally {
    fs.closeSync(fd);
  }
  const dataStartOf = entry => {
    const handle = fs.openSync(file, 'r');
    try {
      if (fs.fstatSync(handle).size !== size) refuse('the file changed');
      const start = dataStart(readAt(handle, entry.offset, Math.min(LOCAL_SIZE + entry.name.length, end.cdOffset - entry.offset)), entry);
      if (start + entry.compressedSize > end.cdOffset) refuse('entry outside the file');
      return start;
    } finally {
      fs.closeSync(handle);
    }
  };
  return { size, end, entries, dataStart: dataStartOf };
}

// What a delta from the zip at `oldFile` to the zip at `newFile` (both on disk) fetches: { size, reused, fetch, entries: [names] }. For the build's note.
function compareFiles(oldFile, newFile, minBytes = MIN_REUSE_BYTES) {
  const old = readLocalZip(oldFile);
  const next = readLocalZip(newFile);
  const pairs = matchEntries(next.entries, old.entries, minBytes);
  const segments = planSegments(next.size, next.end.cdOffset, pairs.map(pair => ({ start: next.dataStart(pair.next), length: pair.next.compressedSize, from: old.dataStart(pair.old) })));
  const fetch = remoteBytes(segments);
  return { size: next.size, reused: next.size - fetch, fetch, entries: pairs.map(pair => pair.next.name.toString('utf8')) };
}

// --- The plan against a remote file. ---

// Plans the delta of a remote file of `size` bytes against the zip `oldFile`. `range(start, end)` resolves the bytes [start, end) of the remote file
// (exactly those, or it rejects). Resolves { segments, fetch (remote bytes), reused (bytes from the old file), entries } or rejects with DeltaRefused
// (nothing to reuse included). Bounds: the tail and the central directory are capped, every offset lies inside the file, and the plan covers exactly
// `size` bytes.
async function planRemote({ size, range, oldFile, minBytes = MIN_REUSE_BYTES }) {
  if (!Number.isSafeInteger(size) || size <= EOCD_SIZE) refuse('size');
  const old = readLocalZip(oldFile);
  const tailLength = Math.min(size, TAIL_BYTES);
  const tailStart = size - tailLength;
  const tail = await range(tailStart, size);
  const end = readEnd(tail, tailStart, size);
  const central = end.cdOffset >= tailStart
    ? tail.subarray(end.cdOffset - tailStart, end.cdOffset - tailStart + end.cdSize)
    : await range(end.cdOffset, end.cdOffset + end.cdSize);
  const entries = readCentral(central, end);
  const pairs = matchEntries(entries, old.entries, minBytes);
  if (!pairs.length) refuse('nothing to reuse');
  const reused = [];
  for (const pair of pairs) {
    const headerEnd = Math.min(pair.next.offset + LOCAL_SIZE + pair.next.name.length, end.cdOffset);
    const start = dataStart(await range(pair.next.offset, headerEnd), pair.next);
    if (start + pair.next.compressedSize > end.cdOffset) refuse('entry outside the file');
    reused.push({ start, length: pair.next.compressedSize, from: old.dataStart(pair.old) });
  }
  const segments = planSegments(size, end.cdOffset, reused);
  if (segments.reduce((sum, segment) => sum + segment.end - segment.start, 0) !== size) refuse('plan size');
  const fetch = remoteBytes(segments);
  return { segments, fetch, reused: size - fetch, entries: pairs.map(pair => pair.next.name.toString('utf8')) };
}

module.exports = {
  DeltaRefused, readEnd, readCentral, dataStart, matchEntries, planSegments, remoteBytes, readLocalZip, compareFiles, planRemote,
  TAIL_BYTES, MAX_CENTRAL_BYTES, MIN_REUSE_BYTES, MAX_LOCAL_HEADER,
};
