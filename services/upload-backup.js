// The cloud side of the files a computer keeps ("Backup" and "Old links" in docs/design/upload-local.md):
//   - backup: the computer that holds the files writes each one the bucket does not have yet (same key, same size) under `backup/uploads/`,
//     private on its own (a per-object private ACL), once a day. Nothing in the bucket is ever deleted.
//   - restore: brings files that are missing here back from that backup; a file that is here is never overwritten.
//   - copy: takes the files uploaded to the bucket before (the upload prefix) into the store, under the same names.
// Errors are kept and shown as the service's error code only: never a message, a secret or a signed link.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { attachment } = require('./oss-images');
const { isKey } = require('./file-store');

const BACKUP_PREFIX = 'backup/uploads/';
const STATE_KEY = 'upload_backup_v1';
const RUN_HOUR = 3; // local time
const DAY_MS = 24 * 60 * 60 * 1000;
const CHECK_MS = 5 * 60 * 1000;
const FIRST_CHECK_MS = 60 * 1000;
const TRANSFER_TIMEOUT_MS = 30 * 60 * 1000;
const FAILURES_IN_A_ROW = 3;
const ACL_HEADER = { oss: 'x-oss-object-acl', cos: 'x-cos-acl' };

const errorCode = error => (error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.code || '') ? error.code : 'RequestFailed');

// The file name of a `Content-Disposition` header (the RFC 5987 form first), else ''.
function dispositionName(value) {
  const text = typeof value === 'string' ? value : '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(text);
  if (encoded) { try { return decodeURIComponent(encoded[1].trim()); } catch { /* the plain form */ } }
  const plain = /filename="([^"]*)"/i.exec(text);
  return plain ? plain[1] : '';
}

// The latest 03:00 (local) that is not after `now`.
function lastBoundary(now) {
  const at = new Date(now);
  at.setHours(RUN_HOUR, 0, 0, 0);
  if (at.getTime() > now) at.setDate(at.getDate() - 1);
  return at.getTime();
}
// Whether a run is due: once after 03:00 each day; right after a start also when the last good run is older than a day. A failed run waits
// for the next of these.
function isDue({ lastAttemptAt = 0, lastSuccessAt = 0 }, now, justStarted) {
  if (lastAttemptAt < lastBoundary(now)) return true;
  return justStarted && now - lastSuccessAt > DAY_MS;
}

async function listAll(client, prefix) {
  const found = [];
  let marker;
  for (;;) {
    const answer = await client.list({ prefix, 'max-keys': 1000, ...(marker ? { marker } : {}) }, { timeout: 60_000 });
    for (const object of (answer && answer.objects) || []) found.push({ name: object.name, size: Number(object.size) || 0 });
    if (!answer || !answer.isTruncated || !answer.nextMarker || answer.nextMarker === marker) return found;
    marker = answer.nextMarker;
  }
}

function createUploadBackup({
  db, store, images, owner,
  // Whether this computer is the one that keeps the files and uploads go to it: { active, enabled } (services/uploads.js).
  holder, now = () => Date.now(), log = console,
} = {}) {
  let running = null;
  const indexFile = () => path.join(store.root(), '.backup-index.json');
  // The keys the bucket was seen to hold, as of the last run.
  function readIndex() {
    try { return new Set(JSON.parse(fs.readFileSync(indexFile(), 'utf8'))); } catch { return new Set(); }
  }
  function writeIndex(keys) {
    fs.mkdirSync(store.root(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${indexFile()}.tmp`, JSON.stringify([...keys]), { mode: 0o600 });
    fs.renameSync(`${indexFile()}.tmp`, indexFile());
  }
  function loadRun() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY);
    try { return row ? JSON.parse(row.value) : {}; } catch { return {}; }
  }
  function saveRun(patch) {
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify({ ...loadRun(), ...patch }));
  }
  const clients = () => images.bucketClients(owner());

  async function runOnce() {
    const target = clients()[0];
    if (!target) return;
    saveRun({ lastAttemptAt: now() });
    const confirmed = new Set();
    let failure = '';
    let inARow = 0;
    try {
      const present = new Map((await listAll(target.client, BACKUP_PREFIX)).map(item => [item.name, item.size]));
      for (const { key, size } of store.list()) {
        const name = `${BACKUP_PREFIX}${key}`;
        if (present.get(name) === size) { confirmed.add(key); continue; }
        try {
          const file = store.get(key);
          if (!file) continue;
          await target.client.putStream(name, fs.createReadStream(file.file), {
            contentLength: file.size, timeout: TRANSFER_TIMEOUT_MS,
            headers: { 'Content-Type': file.type, 'Content-Disposition': attachment(file.name), [ACL_HEADER[target.provider]]: 'private' },
          });
          const head = await target.client.head(name);
          if (Number(head.res.headers['content-length']) !== file.size) throw Object.assign(new Error('size'), { code: 'SizeMismatch' });
          confirmed.add(key);
          inARow = 0;
        } catch (error) {
          failure = errorCode(error);
          // The same failure again and again (no network, a refused key): stop and try at the next run.
          if (++inARow >= FAILURES_IN_A_ROW) break;
        }
      }
    } catch (error) { failure = errorCode(error); }
    try {
      // A run that stopped early keeps what earlier runs confirmed.
      writeIndex(failure ? new Set([...readIndex(), ...confirmed]) : confirmed);
    } catch (error) { failure = errorCode(error); }
    saveRun(failure ? { lastError: failure } : { lastError: '', lastSuccessAt: now() });
    if (failure) log.warn(`Upload backup failed: ${failure}`);
  }
  // One run at a time; a second call gets the running one.
  function run() {
    if (!running) running = runOnce().catch(error => log.warn(`Upload backup failed: ${errorCode(error)}`)).finally(() => { running = null; });
    return running;
  }

  function status() {
    const state = loadRun();
    const known = readIndex();
    const target = clients()[0];
    const choice = holder();
    return {
      available: Boolean(target) && choice.active, enabled: choice.enabled, running: Boolean(running),
      lastSuccessAt: state.lastSuccessAt || null, lastAttemptAt: state.lastAttemptAt || null, lastError: state.lastError || '',
      pending: store.list().filter(item => !known.has(item.key)).length,
    };
  }

  // Restores the files that are missing here. Counts only.
  async function restore() {
    const counts = { restored: 0, present: 0, skipped: 0, failed: 0 };
    const target = clients()[0];
    if (!target) throw Object.assign(new Error('No cloud storage service is set up'), { statusCode: 409 });
    for (const item of await listAll(target.client, BACKUP_PREFIX)) {
      const key = item.name.slice(BACKUP_PREFIX.length);
      if (!isKey(key)) { counts.skipped++; continue; }
      if (store.get(key)) { counts.present++; continue; }
      try { counts[await take(target.client, item, key) === 'added' ? 'restored' : 'failed']++; }
      catch { counts.failed++; }
    }
    return counts;
  }

  // Copies what was uploaded to the bucket before (every configured service's upload prefix) into the store. Safe to run again; deletes nothing.
  async function copyFromBucket() {
    const targets = clients();
    if (!targets.length) throw Object.assign(new Error('No cloud storage service is set up'), { statusCode: 409 });
    const counts = { copied: 0, present: 0, skipped: 0, failed: 0 };
    for (const target of targets) {
      for (const item of await listAll(target.client, target.prefix)) {
        const key = item.name.slice(target.prefix.length);
        if (!isKey(key)) { counts.skipped++; continue; }
        const local = store.get(key);
        if (local) { counts[local.size === item.size ? 'present' : 'failed']++; continue; }
        try { counts[await take(target.client, item, key) === 'added' ? 'copied' : 'failed']++; }
        catch { counts.failed++; }
      }
    }
    return counts;
  }

  async function take(client, item, key) {
    const answer = await client.getStream(item.name, { timeout: TRANSFER_TIMEOUT_MS });
    const headers = (answer.res && answer.res.headers) || {};
    try {
      return await store.add(key, answer.stream, {
        name: dispositionName(headers['content-disposition']) || path.basename(key), type: headers['content-type'], size: item.size,
      });
    } finally { answer.stream.destroy(); }
  }

  let timers = [];
  function check(justStarted) {
    try {
      const choice = holder();
      if (choice.active && choice.enabled && clients()[0] && isDue(loadRun(), now(), justStarted)) void run();
    } catch (error) { log.warn(`Upload backup could not be checked: ${errorCode(error)}`); }
  }
  function start() {
    const first = setTimeout(() => check(true), FIRST_CHECK_MS);
    const every = setInterval(() => check(false), CHECK_MS);
    timers = [first, every];
    for (const timer of timers) if (timer.unref) timer.unref();
  }
  function stop() { for (const timer of timers) clearTimeout(timer); timers = []; }

  return { run, status, restore, copyFromBucket, check, start, stop };
}

module.exports = { createUploadBackup, isDue, lastBoundary, dispositionName, BACKUP_PREFIX, STATE_KEY };
