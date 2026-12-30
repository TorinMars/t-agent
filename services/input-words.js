'use strict';
// The store of T-Input's synced words ("Word sync" in docs/design/input-t-agent.md, "Learned words" in docs/design/input.md): the newest snapshot of each
// device, merged by the devices, never here. In <data home>/input-words/ (0700, files 0600), each file AES-256-GCM with the session secret, outside settings
// sync and database backups. A snapshot is only checked for its header and size and its lines counted; its words are never logged.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { encryptToken, decryptToken } = require('../lib/token-crypto');

const HEADER = '# T-Input learned words\n#@format\tt-input-words\n#@version\t1\n';
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_DEVICES = 16;
const MAX_REMOVED = 64;
const DEVICE_ID = /^[a-f0-9]{16,64}$/;

const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode, code });
const clean = (value, max) => [...String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim()].slice(0, max).join('');

function createInputWordsStore({ dir, secret, now = Date.now }) {
  const indexFile = () => path.join(dir, 'index.enc');
  const snapshotFile = id => path.join(dir, `${id}.enc`);

  function read(file) {
    let sealed;
    try { sealed = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    // A file of another session secret cannot be read any more: the devices send their words again.
    try { return decryptToken(sealed, secret); } catch { return null; }
  }
  function write(file, text) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, encryptToken(text, secret), { mode: 0o600 });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  function index() {
    let value = null;
    try { value = JSON.parse(read(indexFile()) || 'null'); } catch { value = null; }
    return value && Array.isArray(value.devices) && Array.isArray(value.removed) ? value : { epoch: 0, devices: [], removed: [] };
  }
  const save = value => write(indexFile(), JSON.stringify(value));
  const checkId = id => { if (typeof id !== 'string' || !DEVICE_ID.test(id)) throw fault('INPUT_WORDS_INVALID', 400); };

  return {
    view() {
      const state = index();
      return { epoch: state.epoch, devices: state.devices.map(device => ({ ...device })), removed: [...state.removed] };
    },
    register(id, body) {
      checkId(id);
      const state = index();
      const found = state.devices.find(device => device.id === id);
      if (!found && state.devices.length >= MAX_DEVICES) throw fault('INPUT_WORDS_TOO_MANY_DEVICES', 409);
      const entry = { id, name: clean(body && body.name, 60) || 'Device', platform: clean(body && body.platform, 20), updated_at: found ? found.updated_at : null, hash: found ? found.hash : null, words: found ? found.words : 0 };
      state.devices = [...state.devices.filter(device => device.id !== id), entry];
      state.removed = state.removed.filter(other => other !== id);
      save(state);
      return { epoch: state.epoch };
    },
    put(id, body) {
      checkId(id);
      const text = body && body.words;
      if (typeof text !== 'string' || !text.startsWith(HEADER)) throw fault('INPUT_WORDS_INVALID', 400);
      if (Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) throw fault('INPUT_WORDS_TOO_LARGE', 413);
      const state = index();
      if (body.epoch !== state.epoch) throw fault('INPUT_WORDS_DELETED', 409);
      const entry = state.devices.find(device => device.id === id);
      if (!entry) throw fault('INPUT_WORDS_DEVICE_REMOVED', 410);
      write(snapshotFile(id), text);
      entry.hash = crypto.createHash('sha256').update(text).digest('hex');
      entry.words = text.split('\n').filter(line => line && !line.startsWith('#')).length;
      entry.updated_at = new Date(now()).toISOString();
      save(state);
      return { hash: entry.hash };
    },
    get(id) {
      checkId(id);
      const text = index().devices.some(device => device.id === id) ? read(snapshotFile(id)) : null;
      if (text === null) throw fault('INPUT_WORDS_NOT_FOUND', 404);
      return { words: text };
    },
    remove(id) {
      checkId(id);
      const state = index();
      state.devices = state.devices.filter(device => device.id !== id);
      state.removed = [...state.removed.filter(other => other !== id), id].slice(-MAX_REMOVED);
      fs.rmSync(snapshotFile(id), { force: true });
      save(state);
      return { ok: true };
    },
    removeAll() {
      const state = index();
      fs.rmSync(dir, { recursive: true, force: true });
      save({ epoch: state.epoch + 1, devices: [], removed: [] });
      return { ok: true };
    },
  };
}

let shared = null;
function sharedInputWords() {
  if (!shared) shared = createInputWordsStore({ dir: path.join(require('../lib/data-home').paths().root, 'input-words'), secret: require('../config').sessionSecret });
  return shared;
}

module.exports = { createInputWordsStore, sharedInputWords, HEADER, MAX_SNAPSHOT_BYTES, MAX_DEVICES };
