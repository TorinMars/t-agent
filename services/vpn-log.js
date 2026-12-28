'use strict';
// The VPN log ("The VPN log" in docs/design/vpn-log.md): JSON lines of what the engine's core and the phone's VPN did, to find out later whether the
// VPN works normally and where it can be better. Files: <data home>/vpn-core/logs/vpn-YYYY-MM-DD.jsonl (the local date; mode 0600), kept 14 days, at most 20 MB a day
// (after that only counted: a `dropped` line). A line is { t: ISO, src: 'engine' | 'phone', dev?, kind, ...fields }; a phone's line also has `up` (when the engine
// got it). PRIVACY: only node and group NAMES, counts and times are written, never the subscription address, a server address, a port, a password, a uuid, the
// controller's secret or any profile text; every string is cut to 200 characters (a few fields of the phone's `crash` kind have a longer cut) and a field that is not in the list of its kind is dropped.
const fs = require('node:fs');
const path = require('node:path');

const LIMITS = Object.freeze({
  keepDays: 14,
  dayBytes: 20 * 1024 * 1024,
  stringChars: 200,
  uploadEvents: 500,
  uploadBytes: 256 * 1024,
  uploadsPerMinute: 30,
  readLimit: 5000,
  readLimitMax: 20_000,
  droppedEvery: 1000, // after the cap one `dropped` line per this many lost lines (and the first)
  changedMax: 16,
});

// The fields of every kind: 's' string, 'n' number, 'b' boolean, ['a', 'b'] one of these strings, 'names' a list of strings (at most 64), 'changed' a list of
// { group, from, to }. A field with another type makes the whole event invalid (phone) or is dropped (engine).
const NAMES = 'names';
const CHANGED = 'changed';
// A string field with its own cut (a `crash` or `tun` text is longer than the usual 200 characters).
const long = chars => Object.freeze({ str: chars });
const ENGINE_KINDS = Object.freeze({
  twin: { event: 's', reason: 's', profile: 's', code: 'n', proxy: 'b', ok: 'b', fallback: 'b' },
  profile: { quiet: 'b', sections: 'n' },
  dropped: { count: 'n' },
  // Every step of a start or stop of the TUN core, and why one failed (services/vpn-core-tun.js); the texts are cleaned there.
  tun: { event: 's', error: 's', step: 's', result: 's', ms: 'n', number: 'n', pid: 'n', message: 's', info: long(800), output: long(800) },
});
// Kinds the engine wrote while it tested the phone's nodes: no longer written, but lines of them may be in the files (kept 14 days), so the read route takes
// them in its `kind` filter.
const OLD_ENGINE_KINDS = Object.freeze(['round', 'node', 'choice', 'push', 'push-held', 'in-use', 'node-failed', 'test-now']);
const PHONE_KINDS = Object.freeze({
  start: { mode: ['engine', 'self'], reason: 's', engine_age_s: 'n', test_now: ['fresh', 'stale', 'timeout', 'none'] },
  stop: { reason: 's', run_s: 'n' },
  apply: { groups: 'n', changed: CHANGED },
  'select-switch': { group: 's', from: 's', to: 's', why: ['engine-dead', 'back', 'dial-failure'] },
  'dial-fail': { node: 's', targets: 'n', local_test: ['ok', 'fail'], ms: 'n' },
  profile: { why: ['start', 'dial-failure', 'age', 'event', 'update'], changed: 'b', applied: ['reload', 'restart', 'none', 'refused'] },
  'bad-expire': { node: 's', retest: ['ok', 'fail'] },
  hint: { shown: 'b', reason: 's', for_s: 'n' },
  'mode-switch': { to: ['engine', 'self'] },
  net: { type: ['wifi', 'cell', 'other', 'none'] },
  poll: { polls: 'n', events: 'n', wait_s: 'n', cuts: 'n' },
  // A break of the notifications' live connection, written when it ends ('t' is when it began), also while the VPN is off. `first` and `last`: the kind of
  // the first and last failed try or "http_<status>"; `start`: a start of the app's service caused it; `skipped`: breaks the phone's limit left out before it.
  break: { dur_s: 'n', first: 's', last: 's', tries: 'n', poll_s: 'n', net: ['wifi', 'cell', 'other', 'none'], net_changed: 'b', screen: 'b', orange: 'b', start: 'b', end: ['back', 'needs', 'stopped'], skipped: 'n' },
  // The app's crash recorder: an uncaught exception ('handler') or the system's record of how the process ended ('exit'; reason crash, crash-native or anr).
  // `code`: the app's version code, `os`: the Android version, `root`: the class of the root cause, `bare`: an exit with reason crash that the handler left no record of.
  crash: { source: ['handler', 'exit'], thread: 's', app: 's', code: 'n', os: 's', exc: 's', root: 's', msg: long(300), stack: long(8000), reason: 's', description: long(300), trace: long(4096), bare: 'b' },
});

const clip = value => String(value).slice(0, LIMITS.stringChars);

// One value by its type spec, or undefined when it does not fit.
function clean(value, spec) {
  if (spec === 's') return typeof value === 'string' ? clip(value) : undefined;
  if (spec === 'n') return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  if (spec === 'b') return typeof value === 'boolean' ? value : undefined;
  if (Array.isArray(spec)) return typeof value === 'string' && spec.includes(value) ? value : undefined;
  if (spec && typeof spec === 'object' && spec.str) return typeof value === 'string' ? value.slice(0, spec.str) : undefined;
  if (spec === NAMES) return Array.isArray(value) && value.length <= 64 && value.every(item => typeof item === 'string') ? value.map(clip) : undefined;
  if (spec === CHANGED) {
    if (!Array.isArray(value) || value.length > LIMITS.changedMax) return undefined;
    const list = [];
    for (const item of value) {
      if (!item || typeof item !== 'object' || ![item.group, item.from, item.to].every(part => typeof part === 'string')) return undefined;
      list.push({ group: clip(item.group), from: clip(item.from), to: clip(item.to) });
    }
    return list;
  }
  return undefined;
}

// The fields of `fields` that the kind allows. `strict`: an allowed field of a wrong type (or an unknown kind) makes the result null; else it is dropped.
function pick(kinds, kind, fields, strict) {
  const spec = kinds[kind];
  if (!spec) return null;
  const out = {};
  const source = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  for (const [name, type] of Object.entries(spec)) {
    if (source[name] === undefined || source[name] === null) continue;
    const value = clean(source[name], type);
    if (value === undefined) { if (strict) return null; continue; }
    out[name] = value;
  }
  return out;
}

const pad = number => String(number).padStart(2, '0');
const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const FILE = /^vpn-(\d{4}-\d{2}-\d{2})\.jsonl$/;

// options: dir (the folder of the files), now() (ms), log (console like).
// `onCrash(line)`: called with every accepted `crash` line of a phone (the crash store of services/android-crashes.js); it must not throw.
function createVpnLog({ dir, now = Date.now, log = console, limits = {}, onCrash = null } = {}) {
  const lim = { ...LIMITS, ...limits };
  const sizes = new Map(); // file name -> bytes written (read from the disk once)
  const lost = new Map(); // day -> lines lost to the cap
  let cleanedDay = null;

  function ensureDir() { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  const fileOf = day => path.join(dir, `vpn-${day}.jsonl`);
  function sizeOf(day) {
    if (!sizes.has(day)) { try { sizes.set(day, fs.statSync(fileOf(day)).size); } catch { sizes.set(day, 0); } }
    return sizes.get(day);
  }

  // Deletes the files older than keepDays (by their local date), once per day (and at the first write).
  function cleanup() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return 0; }
    const oldest = dayOf(now() - (lim.keepDays - 1) * 86_400_000);
    let removed = 0;
    for (const name of names) {
      const match = FILE.exec(name);
      if (!match || match[1] >= oldest) continue;
      try { fs.rmSync(path.join(dir, name), { force: true }); sizes.delete(match[1]); lost.delete(match[1]); removed += 1; } catch { /* the next day tries again */ }
    }
    cleanedDay = dayOf(now());
    return removed;
  }

  function append(day, text) {
    ensureDir();
    fs.appendFileSync(fileOf(day), text, { mode: 0o600 });
    sizes.set(day, sizeOf(day) + Buffer.byteLength(text));
  }

  // Writes one complete line object `{ t, src, ... }` (already cleaned). The cap: past dayBytes only `dropped` lines (the first and every droppedEvery-th lost one).
  function writeLine(line, atMs) {
    const day = dayOf(atMs);
    try {
      if (cleanedDay !== dayOf(now())) cleanup();
      const text = `${JSON.stringify(line)}\n`;
      if (sizeOf(day) + Buffer.byteLength(text) > lim.dayBytes) {
        const count = (lost.get(day) || 0) + 1;
        lost.set(day, count);
        if (count === 1 || count % lim.droppedEvery === 0) append(day, `${JSON.stringify({ t: new Date(atMs).toISOString(), src: 'engine', kind: 'dropped', count })}\n`);
        return false;
      }
      append(day, text);
      return true;
    } catch (error) {
      log.warn(`VPN log: ${error && error.message}`);
      return false;
    }
  }

  // An event of the engine: kind and fields as listed in ENGINE_KINDS (other fields are dropped, an unknown kind is not written).
  function engine(kind, fields = {}) {
    const picked = pick(ENGINE_KINDS, kind, fields, false);
    if (!picked) return false;
    const at = now();
    return writeLine({ t: new Date(at).toISOString(), src: 'engine', kind, ...picked }, at);
  }

  // The events of a phone's upload: `events` is the body's list (each { t, kind, ...fields }), `dev` the device label. Returns { accepted, rejected }.
  // An event with an unknown kind or a field of the wrong type is rejected; a time that is not valid (or is in the future, or more than 14 days old) becomes now.
  function phone(events, dev) {
    const at = now();
    let accepted = 0;
    let rejected = 0;
    const label = typeof dev === 'string' && dev ? clip(dev) : undefined;
    for (const event of Array.isArray(events) ? events : []) {
      const picked = event && typeof event === 'object' ? pick(PHONE_KINDS, event.kind, event, true) : null;
      if (!picked) { rejected += 1; continue; }
      let when = typeof event.t === 'string' ? Date.parse(event.t) : Number.NaN;
      if (!Number.isFinite(when) || when > at + 60_000 || when < at - lim.keepDays * 86_400_000) when = at;
      const line = { t: new Date(when).toISOString(), src: 'phone', ...(label ? { dev: label } : {}), kind: event.kind, ...picked, up: new Date(at).toISOString() };
      if (writeLine(line, when)) {
        accepted += 1;
        if (onCrash && event.kind === 'crash') { try { onCrash(line); } catch (error) { log.warn(`VPN log: crash store: ${error && error.message}`); } }
      } else rejected += 1;
    }
    return { accepted, rejected };
  }

  // The lines of the files that match, oldest first, at most `limit` (the newest ones when there are more). since: ms; src, kind: exact.
  function read({ since = null, src = null, kind = null, limit = lim.readLimit } = {}) {
    let names = [];
    try { names = fs.readdirSync(dir).filter(name => FILE.test(name)).sort(); } catch { return []; }
    const from = since === null ? null : dayOf(since);
    const out = [];
    for (const name of names) {
      if (from !== null && FILE.exec(name)[1] < from) continue;
      let text = '';
      try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
      for (const raw of text.split('\n')) {
        if (!raw) continue;
        let line = null;
        try { line = JSON.parse(raw); } catch { continue; }
        if (!line || typeof line !== 'object') continue;
        if (since !== null && Date.parse(line.t) < since) continue;
        if (src && line.src !== src) continue;
        if (kind && line.kind !== kind) continue;
        out.push(line);
      }
    }
    out.sort((x, y) => Date.parse(x.t) - Date.parse(y.t)); // a phone's events come late: the order is the order of time (stable)
    const max = Math.max(1, Math.min(Number(limit) || lim.readLimit, lim.readLimitMax));
    return out.length > max ? out.slice(out.length - max) : out;
  }

  return { engine, phone, read, cleanup, dir };
}

// A rate limit of uploads per key: at most `perMinute` calls a minute.
function createUploadLimiter({ now = Date.now, perMinute = LIMITS.uploadsPerMinute } = {}) {
  const seen = new Map();
  return key => {
    const t = now();
    const recent = (seen.get(key) || []).filter(at => t - at < 60_000);
    if (recent.length >= perMinute) { seen.set(key, recent); return false; }
    recent.push(t);
    seen.set(key, recent);
    for (const [other, list] of seen) if (!list.some(at => t - at < 60_000)) seen.delete(other);
    return true;
  };
}

// The shared log of this engine: <data home>/vpn-core/logs.
let shared = null;
function sharedVpnLog() {
  if (shared) return shared;
  shared = createVpnLog({ dir: path.join(require('../lib/data-home').paths().root, 'vpn-core', 'logs'), onCrash: line => require('./android-crashes').sharedAndroidCrashes().ingest(line) });
  return shared;
}
const setSharedVpnLog = value => { shared = value; };

// The time of `since`: '24h', '7d', '30m' or an ISO date; null when it is not one of those.
function parseSince(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return null;
  const match = /^(\d{1,4})([mhd])$/.exec(String(value));
  if (match) return now - Number(match[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]];
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? at : Number.NaN;
}

module.exports = { createVpnLog, createUploadLimiter, sharedVpnLog, setSharedVpnLog, parseSince, dayOf, LIMITS, ENGINE_KINDS, OLD_ENGINE_KINDS, PHONE_KINDS };
