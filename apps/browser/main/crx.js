'use strict';
// Reading a Chrome extension package without Electron (item E.1, "Extension support status (item E.1)" in docs/design/browser-app-extensions.md).
// A .crx file is a small header and then an ordinary zip archive. This file checks the header enough to find the archive, reads the zip with
// Node's own zlib and returns the files. It does NOT check the package's signature or the extension id it claims: a package is only as
// trustworthy as the place the person got it from (the Chrome Web Store install of a later item will check more).
const zlib = require('node:zlib');
const path = require('node:path');

const LIMITS = Object.freeze({ maxEntries: 20000, maxTotalBytes: 400 * 1024 * 1024, maxEntryBytes: 200 * 1024 * 1024 });
const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

// Splits a .crx buffer into its version and the zip archive. A plain zip (starts with "PK") is accepted as it is.
// CRX3: "Cr24", version 3, header length, a protobuf header (not parsed), zip. CRX2: "Cr24", version 2, key length, signature length, key, signature, zip.
function parseCrx(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) throw new Error('The file is empty or too short');
  if (buffer.readUInt32LE(0) === SIG_LOCAL) return { version: 0, zip: buffer };
  if (buffer.toString('latin1', 0, 4) !== 'Cr24') throw new Error('Not a Chrome extension package (the file does not start with Cr24)');
  if (buffer.length < 12) throw new Error('The extension package is cut off');
  const version = buffer.readUInt32LE(4);
  let start;
  if (version === 3) {
    const headerLength = buffer.readUInt32LE(8);
    start = 12 + headerLength;
  } else if (version === 2) {
    if (buffer.length < 16) throw new Error('The extension package is cut off');
    start = 16 + buffer.readUInt32LE(8) + buffer.readUInt32LE(12);
  } else {
    throw new Error(`Unsupported extension package version ${version}`);
  }
  if (start >= buffer.length) throw new Error('The extension package header is longer than the file');
  if (buffer.readUInt32LE(start) !== SIG_LOCAL) throw new Error('The extension package has no zip archive after its header');
  return { version, zip: buffer.subarray(start) };
}

// A name inside the archive is safe when it is relative and stays inside the folder it is unpacked into.
function safeEntryName(name) {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/')) return null;
  const clean = path.posix.normalize(name);
  if (clean === '.' || clean === '..' || clean.startsWith('../') || path.posix.isAbsolute(clean)) return null;
  return clean;
}

// Reads the central directory of a zip and returns [{ name, data }] for every file (directories are left out). Throws on a damaged archive,
// an encrypted or zip64 one, an unsafe name or an archive over the limits.
function readZip(zip, limits = LIMITS) {
  const lowest = Math.max(0, zip.length - 22 - 0xffff);
  let end = -1;
  for (let at = zip.length - 22; at >= lowest; at -= 1) {
    if (zip.readUInt32LE(at) === SIG_END) { end = at; break; }
  }
  if (end < 0) throw new Error('The zip archive has no end record');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('Zip64 archives are not supported');
  if (count > limits.maxEntries) throw new Error('The archive has too many files');
  const files = [];
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== SIG_CENTRAL) throw new Error('The zip central directory is damaged');
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const compressedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const localAt = zip.readUInt32LE(at + 42);
    const rawName = zip.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (rawName.endsWith('/')) continue;
    if (flags & 1) throw new Error('Encrypted zip archives are not supported');
    if (compressedSize === 0xffffffff || size === 0xffffffff) throw new Error('Zip64 archives are not supported');
    const name = safeEntryName(rawName);
    if (!name) throw new Error(`The archive has an unsafe file name: ${rawName.slice(0, 80)}`);
    if (size > limits.maxEntryBytes) throw new Error(`A file of the archive is too large: ${name}`);
    total += size;
    if (total > limits.maxTotalBytes) throw new Error('The archive is too large when unpacked');
    if (localAt + 30 > zip.length || zip.readUInt32LE(localAt) !== SIG_LOCAL) throw new Error('The zip local header is damaged');
    const dataAt = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28);
    const raw = zip.subarray(dataAt, dataAt + compressedSize);
    if (raw.length !== compressedSize) throw new Error('The zip archive is cut off');
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
    else throw new Error(`Unsupported zip compression method ${method}`);
    if (data.length !== size) throw new Error(`The size of ${name} does not match the archive`);
    files.push({ name, data });
  }
  return files;
}

// Writes the files of readZip() below `dir` (which must exist and be empty) with the injected fs.
function writeFiles(files, dir, fs) {
  for (const { name, data } of files) {
    const target = path.join(dir, ...name.split('/'));
    if (path.relative(dir, target).startsWith('..')) throw new Error(`Unsafe file name: ${name}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data, { mode: 0o644 });
  }
}

module.exports = { parseCrx, readZip, writeFiles, safeEntryName, LIMITS };
