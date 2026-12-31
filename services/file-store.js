// The uploaded files a computer keeps itself ("Files on a computer" in docs/design/upload-local.md): `<data home>/uploads/<date>/<uuid>[.<ext>]`,
// private to this user (folders 0700, files 0600), and beside each one a small record `.<name>.meta` with its file name and type. A key is
// `<date>/<uuid>[.<ext>]`; nothing else is ever read or written, so a key can never name a folder outside the store. A file appears under its
// key only when it is complete (written beside it first) and never replaces a file that is there.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { MAX_IMAGE_BYTES, MAX_FILE_BYTES, fileName, fileType } = require('./oss-images');

const KEY = /^\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[a-z0-9]{1,10})?$/;
const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

class UploadError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
const isKey = key => typeof key === 'string' && KEY.test(key);

// The type of an image from its first bytes (the same rule as public/js/oss-direct.js), else null.
function imageType(bytes) {
  const starts = pattern => pattern.every((value, index) => bytes[index] === value);
  const ascii = (from, to) => bytes.subarray(from, to).toString('latin1');
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}
// The type to keep for a file: what its bytes say for an image; an image type the bytes do not show, or an active type, is plain bytes.
function keptType(head, declared) {
  const image = imageType(head);
  if (image) return image;
  const type = fileType(declared);
  return type.startsWith('image/') ? 'application/octet-stream' : type;
}

function createFileStore({ root = () => path.join(require('../lib/data-home').paths().root, 'uploads') } = {}) {
  const dirOf = typeof root === 'function' ? root : () => root;
  const fileOf = key => path.join(dirOf(), ...key.split('/'));
  const metaOf = key => path.join(path.dirname(fileOf(key)), `.${path.basename(key)}.meta`);
  function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }

  // Writes `stream` to a temporary file in the store. `limitFor(head)` gives the most bytes a file starting like this may have, as
  // `{ bytes, message }`. The stream is not destroyed on a refusal, so the request can still be answered. Resolves { temp, size, head }.
  async function receive(stream, limitFor) {
    const dir = dirOf();
    ensureDir(dir);
    const temp = path.join(dir, `.tmp-${crypto.randomUUID()}`);
    const handle = await fs.promises.open(temp, 'wx', 0o600);
    let size = 0;
    let head = Buffer.alloc(0);
    let limit = null;
    try {
      const chunks = typeof stream.iterator === 'function' ? stream.iterator({ destroyOnReturn: false }) : stream;
      for await (const chunk of chunks) {
        if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
        size += chunk.length;
        if (!limit && head.length >= 16) limit = limitFor(head);
        if (size > (limit ? limit.bytes : MAX_FILE_BYTES)) throw new UploadError((limit || limitFor(head)).message, 413);
        await handle.write(chunk);
      }
      if (!limit) {
        limit = limitFor(head);
        if (size > limit.bytes) throw new UploadError(limit.message, 413);
      }
      await handle.close();
      return { temp, size, head };
    } catch (error) {
      await handle.close().catch(() => {});
      await fs.promises.rm(temp, { force: true });
      throw error;
    }
  }
  const discard = temp => fs.promises.rm(temp, { force: true });

  // Gives a received file its key. Answers false, and leaves what is there, when the key is taken.
  async function commit(temp, key, record) {
    if (!isKey(key)) throw new UploadError('Invalid file key');
    ensureDir(path.dirname(fileOf(key)));
    try {
      if (fs.existsSync(fileOf(key))) return false;
      await fs.promises.writeFile(metaOf(key), JSON.stringify({ name: fileName(record.name), type: record.type, size: record.size }), { mode: 0o600 });
      // A hard link never replaces a file, unlike a rename.
      try { await fs.promises.link(temp, fileOf(key)); }
      catch (error) { if (error.code === 'EEXIST') return false; throw error; }
      return true;
    } finally { await discard(temp); }
  }

  // { file, name, type, size } of a stored file, or null.
  function get(key) {
    if (!isKey(key)) return null;
    let stat;
    try { stat = fs.lstatSync(fileOf(key)); } catch { return null; }
    if (!stat.isFile()) return null;
    let record = {};
    try { record = JSON.parse(fs.readFileSync(metaOf(key), 'utf8')); } catch { /* the type is unknown: served as a download */ }
    return {
      file: fileOf(key), size: stat.size,
      name: typeof record.name === 'string' ? fileName(record.name) : path.basename(key),
      type: typeof record.type === 'string' ? fileType(record.type) : 'application/octet-stream',
    };
  }

  // Every stored file: [{ key, size }], in key order.
  function list() {
    let days;
    try { days = fs.readdirSync(dirOf()).sort(); } catch { return []; }
    const found = [];
    for (const day of days) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      for (const name of fs.readdirSync(path.join(dirOf(), day)).sort()) {
        const key = `${day}/${name}`;
        if (!isKey(key)) continue;
        try {
          const stat = fs.lstatSync(fileOf(key));
          if (stat.isFile()) found.push({ key, size: stat.size });
        } catch { /* removed meanwhile */ }
      }
    }
    return found;
  }
  function usage() {
    const all = list();
    return { files: all.length, bytes: all.reduce((sum, item) => sum + item.size, 0) };
  }

  // A new upload of the page: the limits and key rules of the cloud upload (services/oss-images.js): an image (told from its bytes) at most
  // 10 MiB, any other file at most 100 MiB, a random name under today's date.
  async function save(stream, { name, type, declaredLength }) {
    if (Number.isFinite(declaredLength) && declaredLength > MAX_FILE_BYTES) throw new UploadError('The file cannot exceed 100 MiB', 413);
    const received = await receive(stream, head => (imageType(head)
      ? { bytes: MAX_IMAGE_BYTES, message: 'The image cannot exceed 10 MiB' }
      : { bytes: MAX_FILE_BYTES, message: 'The file cannot exceed 100 MiB' }));
    const image = imageType(received.head);
    if (!received.size) {
      await discard(received.temp);
      throw new UploadError('The file is empty');
    }
    const kept = keptType(received.head, type);
    const shown = fileName(name);
    const match = /\.([A-Za-z0-9]{1,10})$/.exec(shown);
    const extension = image ? `.${IMAGE_EXTENSIONS[image]}` : match ? `.${match[1].toLowerCase()}` : '';
    const key = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}${extension}`;
    await commit(received.temp, key, { name: shown, type: kept, size: received.size });
    return { key, size: received.size, type: kept, image: Boolean(image) };
  }

  // A file taken from the bucket (the copy and restore commands), under a given key: `size` must be what arrives. Answers 'exists',
  // 'size' (nothing kept) or 'added'.
  async function add(key, stream, { name, type, size }) {
    if (!isKey(key)) throw new UploadError('Invalid file key');
    if (get(key)) { stream.destroy(); return 'exists'; }
    const received = await receive(stream, () => ({ bytes: size, message: 'The file has another size than announced' }));
    if (received.size !== size) { await discard(received.temp); return 'size'; }
    return await commit(received.temp, key, { name, type: keptType(received.head, type), size }) ? 'added' : 'exists';
  }

  return { root: dirOf, save, add, get, list, usage };
}

let shared = null;
const getFileStore = () => { if (!shared) shared = createFileStore(); return shared; };

module.exports = { createFileStore, getFileStore, isKey, imageType, keptType, UploadError };
