'use strict';
// A reader of the tar inside a release's source archive, for services/browser-app-fetch.js ("Unpacking" under "The app's source from a pinned
// t-browser release" in docs/design/browser-app-updates.md). It accepts only what `git archive` (and a plain `tar` of regular files) writes:
// regular files and folders below one top folder. Everything else refuses the whole archive. It reads bytes and returns entries; it writes nothing,
// so what the caller writes is exactly what was checked here.
const BLOCK = 512;
const MAX_ENTRIES = 10_000;
const MAX_BYTES = 200 * 1024 * 1024;
const MAX_PATH = 1024;
const MAX_NAME = 255;
const MAX_PAX = 64 * 1024;

class SourceTarError extends Error {
  constructor(reason) { super(reason); this.name = 'SourceTarError'; this.reason = reason; }
}
const refuse = reason => { throw new SourceTarError(reason); };

const utf8 = new TextDecoder('utf-8', { fatal: true });
function text(bytes) {
  const end = bytes.indexOf(0);
  try { return utf8.decode(end < 0 ? bytes : bytes.subarray(0, end)); } catch { return refuse('a name that is not UTF-8'); }
}
function octal(bytes) {
  const value = bytes.toString('latin1').replace(/\0.*$/s, '').trim();
  if (!/^[0-7]*$/.test(value)) refuse('a number field that is not octal');
  return value ? parseInt(value, 8) : 0;
}

// The records "<length> <key>=<value>\n" of an extended header.
function paxRecords(bytes) {
  const records = new Map();
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    const length = space < 0 ? NaN : Number(bytes.toString('latin1', at, space));
    if (!Number.isInteger(length) || length <= space - at + 1 || at + length > bytes.length || bytes[at + length - 1] !== 0x0a) refuse('a broken extended header');
    const record = bytes.subarray(space + 1, at + length - 1);
    const equals = record.indexOf(0x3d);
    if (equals < 1) refuse('a broken extended header');
    records.set(record.toString('latin1', 0, equals), record.subarray(equals + 1));
    at += length;
  }
  return records;
}

// The path of an entry below the top folder `top`, as its parts after it ([] for the top folder itself).
function partsBelow(name, top, folder) {
  const clean = folder && name.endsWith('/') ? name.slice(0, -1) : name;
  if (!clean || clean.length > MAX_PATH || clean.includes('\0') || clean.includes('\\')) refuse('a path that cannot be used');
  if (clean.startsWith('/')) refuse('an absolute path');
  const parts = clean.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..' || Buffer.byteLength(part) > MAX_NAME)) refuse('a path with an empty, "." or ".." part');
  if (parts[0] !== top) refuse('a path outside the top folder');
  return parts.slice(1);
}

// `tar`: the unpacked tar bytes; `top`: the one top folder. Returns [{ type: 'file' | 'dir', parts, executable, data }] or throws SourceTarError.
function readSourceTar(tar, top, { maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES } = {}) {
  const entries = [];
  let longPath = null;
  let total = 0;
  let count = 0;
  for (let at = 0; ;) {
    if (at + BLOCK > tar.length) refuse('the archive ends without its end mark');
    const header = tar.subarray(at, at + BLOCK);
    at += BLOCK;
    if (header.every(byte => byte === 0)) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (sum !== octal(header.subarray(148, 156))) refuse('a header with a wrong checksum');
    const size = octal(header.subarray(124, 136));
    if (size > tar.length - at) refuse('an entry that is longer than the archive');
    const data = tar.subarray(at, at + size);
    at += Math.ceil(size / BLOCK) * BLOCK;
    count += 1;
    if (count > maxEntries) refuse('too many entries');
    const flag = String.fromCharCode(header[156]);
    if (flag === 'x' || flag === 'g') {
      if (size > MAX_PAX) refuse('an extended header that is too large');
      const records = paxRecords(data);
      // These records would change what the next entry is or where it goes. Only a per-entry `path` is taken.
      if (records.has('linkpath') || records.has('size') || (flag === 'g' && records.has('path'))) refuse('an extended header that is not accepted');
      if ([...records.keys()].some(key => key.startsWith('GNU.sparse'))) refuse('a sparse file');
      if (flag === 'x' && records.has('path')) longPath = text(records.get('path'));
      continue;
    }
    if (flag !== '0' && flag !== '\0' && flag !== '5') refuse(flag === '1' || flag === '2' ? 'a link' : 'an entry that is neither a file nor a folder');
    const folder = flag === '5';
    const prefix = header.toString('latin1', 257, 263) === 'ustar\0' ? text(header.subarray(345, 500)) : '';
    const own = text(header.subarray(0, 100));
    const name = longPath !== null ? longPath : prefix ? `${prefix}/${own}` : own;
    longPath = null;
    const parts = partsBelow(name, top, folder);
    if (!folder) {
      if (!parts.length || name.endsWith('/')) refuse('a file where a folder belongs');
      total += size;
      if (total > maxBytes) refuse('the unpacked files are too large');
    }
    entries.push({ type: folder ? 'dir' : 'file', parts, executable: !folder && (octal(header.subarray(100, 108)) & 0o111) !== 0, data: folder ? null : data });
  }
  return entries;
}

module.exports = { readSourceTar, SourceTarError, MAX_ENTRIES, MAX_BYTES };
