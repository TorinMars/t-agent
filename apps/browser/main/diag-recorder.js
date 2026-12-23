'use strict';
// The record of diagnostic events of T-Agent Browser and its sending ("Diagnostics" in docs/design/browser-app-diagnostics.md). Events wait in
// one file of the profile folder until the engine says the main engine has them: an event is removed only then, and it carries an id, so a
// retry is stored once. The same event again is counted on the waiting one instead of being added. No Electron here.
//
//   waiting        at most `maxEvents` events and `maxBytes` of them; the oldest are dropped first
//   sent already   an event that was in a sent batch is not counted on any more (its id and count are fixed), a later one is a new event
//   cooling        after an event was delivered, the next one of the same signature waits `coolMs` before it is sent, so a loop adds one row
//                  per `coolMs` and not one per turn
//   off            nothing is recorded, the file is removed and nothing is sent
const path = require('node:path');
const crypto = require('node:crypto');
const { cleanEvent } = require('./diag-scrub');

const FILE = 'diagnostics-queue.json';
const DEFAULTS = Object.freeze({ maxEvents: 500, maxBytes: 512 * 1024, batchBytes: 40 * 1024, batchEvents: 50, coolMs: 5 * 60_000, saveMs: 2_000, signatures: 1000 });

function createRecorder({ fs, dir, now = Date.now, versions = {}, enabled = true, limits = {}, timers = { setTimeout, clearTimeout }, randomId = () => crypto.randomBytes(8).toString('hex') } = {}) {
  const max = { ...DEFAULTS, ...limits };
  const file = path.join(dir, FILE);
  let on = enabled;
  let engine = null;
  let queue = []; // { event, sent }
  let known = null; // the extensions as last seen (diag-host.js), so an install or an update is noticed across restarts
  const delivered = new Map(); // signature -> when it was delivered
  let timer = null;
  let dirty = false;

  const sizeOf = item => Buffer.byteLength(JSON.stringify(item.event));

  function trim() {
    if (queue.length > max.maxEvents) queue = queue.slice(queue.length - max.maxEvents);
    let bytes = queue.reduce((total, item) => total + sizeOf(item), 0);
    while (bytes > max.maxBytes && queue.length) bytes -= sizeOf(queue.shift());
  }

  function load() {
    let stored = null;
    try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
    if (!stored || typeof stored !== 'object') return;
    for (const item of Array.isArray(stored.queue) ? stored.queue : []) {
      const event = item && cleanEvent(item.event);
      if (event) queue.push({ event, sent: item.sent === true });
    }
    known = stored.known && typeof stored.known === 'object' ? stored.known : null;
    if (typeof stored.engine === 'string') engine = stored.engine;
    trim();
  }

  function save() {
    timers.clearTimeout(timer);
    timer = null;
    if (!on || !dirty) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, engine, known, queue }), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      dirty = false;
    } catch { /* the record is kept in memory */ }
  }
  function later() {
    dirty = true;
    if (timer) return;
    timer = timers.setTimeout(save, max.saveMs);
    if (timer && timer.unref) timer.unref();
  }

  function remove() {
    timers.clearTimeout(timer);
    timer = null;
    dirty = false;
    try { fs.rmSync(file, { force: true }); fs.rmSync(`${file}.tmp`, { force: true }); } catch { /* nothing to remove */ }
  }

  if (on) load(); else remove();

  // Adds one event (kind, source, message and the optional fields). Returns the waiting event it became, or null (off, or not an event).
  function record(raw) {
    if (!on || !raw) return null;
    const at = new Date(now()).toISOString();
    const event = cleanEvent({ ...raw, id: randomId(), t: at, last: at, count: 1, versions, engine });
    if (!event) return null;
    const same = queue.find(item => !item.sent && item.event.sig === event.sig);
    if (same) {
      same.event.count += 1;
      same.event.last = at;
      later();
      return same.event;
    }
    queue.push({ event, sent: false });
    trim();
    later();
    return event;
  }

  // The next batch to send: what was sent and not answered, and what is not cooling. They are marked sent.
  function take() {
    if (!on) return [];
    const batch = [];
    let bytes = 0;
    const cooling = event => delivered.has(event.sig) && now() - delivered.get(event.sig) < max.coolMs;
    for (const item of queue) {
      if (!item.sent && cooling(item.event)) continue;
      const size = sizeOf(item) + 1;
      if (batch.length >= max.batchEvents || (batch.length && bytes + size > max.batchBytes)) break;
      item.sent = true;
      batch.push(item.event);
      bytes += size;
    }
    if (batch.length) { dirty = true; save(); } // written before it leaves: a restart must send the same ids again
    return batch.map(event => ({ ...event }));
  }

  // The engine has these (or will never take them): they leave the file.
  function done(ids) {
    const gone = new Set(ids);
    queue = queue.filter(item => {
      if (!gone.has(item.event.id)) return true;
      delivered.delete(item.event.sig);
      delivered.set(item.event.sig, now());
      return false;
    });
    while (delivered.size > max.signatures) delivered.delete(delivered.keys().next().value);
    dirty = true;
    save();
  }

  return {
    record,
    take,
    done,
    save,
    isEnabled: () => on,
    setEnabled(value) {
      if (on === Boolean(value)) return;
      on = Boolean(value);
      queue = [];
      known = null;
      delivered.clear();
      remove();
    },
    setEngine(id) { if (typeof id === 'string' && id !== engine) { engine = id; later(); } },
    waiting: () => queue.map(item => ({ ...item.event, sent: item.sent })),
    known: () => known,
    setKnown(value) { if (!on) return; known = value; later(); },
    file,
  };
}

// Sends the waiting events now and then. `send(events)` resolves with { accepted: [ids], rejected: [ids] }; a failure keeps them and waits longer.
function createUploader({ recorder, send, online = () => true, tickMs = 5_000, maxWaitMs = 10 * 60_000, now = Date.now, timers = { setInterval, clearInterval } }) {
  let timer = null;
  let busy = false;
  let failures = 0;
  let notBefore = 0;

  async function tick() {
    if (busy || !recorder.isEnabled() || !online() || now() < notBefore) return false;
    const batch = recorder.take();
    if (!batch.length) return false;
    busy = true;
    try {
      const answer = await send(batch);
      const ids = [...(Array.isArray(answer && answer.accepted) ? answer.accepted : []), ...(Array.isArray(answer && answer.rejected) ? answer.rejected : [])];
      recorder.done(ids);
      failures = 0;
      notBefore = 0;
      return true;
    } catch {
      failures += 1;
      notBefore = now() + Math.min(maxWaitMs, tickMs * (2 ** Math.min(failures, 12)));
      return false;
    } finally { busy = false; }
  }

  return {
    tick,
    start() {
      if (timer) return;
      timer = timers.setInterval(() => { void tick(); }, tickMs);
      if (timer && timer.unref) timer.unref();
    },
    stop() { timers.clearInterval(timer); timer = null; },
    // Try again at once (the switch was turned on again).
    reset() { failures = 0; notBefore = 0; },
  };
}

module.exports = { FILE, DEFAULTS, createRecorder, createUploader };
