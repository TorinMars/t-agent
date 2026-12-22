'use strict';
// The crash store of the main engine ("The crash store" in docs/design/android-crash-reports.md): the `crash` lines the Android app uploads to the VPN log
// (services/vpn-log.js calls `ingest` for each accepted one) are also grouped by a signature, so that a crash is one entry with a count instead of many lines.
//
//   signature   the class of the root cause plus the first frame of the app's own code (after the retrace; else the first frame), hashed to 8 hex digits. An
//               exit record of the system without a record of the app's handler is its own signature (`exit:<reason>`).
//   an entry    { id, key, root, frame, count, first, last, versions: { <app version>: n }, devices: { <device>: n }, latest: the newest record whole,
//               fixed_in, task (the T-Attention task of the alert), regressions }
//   kept        at most 200 entries and 30 days, in `<data home>/android-crashes/crashes.json` (mode 0600), with the switch of the alert.
//   the alert   the first time a signature is seen (or seen in a version newer than `fixed_in`): one top-level T-Attention task, status waiting_user; a repeat
//               only updates the notes of that task; at most 5 new tasks a day; off when the switch `alerts` is false (default on).
//   retrace     the mapping of the crash's app version: apps/android/dist/mapping/ of this install, else the cache <data home>/android-crashes/mappings/, else
//               downloaded once from the GitHub Release of that version (t-agent-<version>-mapping.txt.gz) and cached. Without a mapping the raw stack is shown.
// Nothing here may throw into the upload route: `ingest` is called without waiting for it and catches its own errors.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const retrace = require('../lib/crash-retrace');

const LIMITS = Object.freeze({ signatures: 200, keepDays: 30, newTasksPerDay: 5, recent: 200, mappingBytes: 32 * 1024 * 1024, mappingsKept: 12, missingMs: 10 * 60_000, parsed: 2 });
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const DAY_MS = 86_400_000;
const SOURCE = 'android-crash';
const APP_PREFIX = 'local.tagent.';

const mappingName = version => `t-agent-${version}-mapping.txt.gz`;
const shortClass = cls => String(cls || '').slice(String(cls || '').lastIndexOf('.') + 1);
const clip = (value, max) => String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').slice(0, max);
const compareVersions = (a, b) => {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let index = 0; index < 3; index += 1) if (left[index] !== right[index]) return (left[index] || 0) > (right[index] || 0) ? 1 : -1;
  return 0;
};
const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// options: dir (<data home>/android-crashes), installDir (where apps/android/dist is), now(), attention() (the T-Attention service or null), download(version) ->
// Promise<Buffer | null> (the gzip of the mapping; null: none), log.
function createAndroidCrashes({ dir, installDir = null, now = Date.now, attention = () => null, download = async () => null, log = console } = {}) {
  const file = path.join(dir, 'crashes.json');
  const parsed = new Map(); // version -> { mapping, source }
  const missing = new Map(); // version -> when it was not found
  let state = null;
  let queue = Promise.resolve();

  function load() {
    if (state) return state;
    let stored = null;
    try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { stored = null; }
    state = {
      alerts: !(stored && stored.alerts === false),
      signatures: stored && stored.signatures && typeof stored.signatures === 'object' ? stored.signatures : {},
      recent: Array.isArray(stored && stored.recent) ? stored.recent.filter(item => typeof item === 'string') : [],
      handlers: Array.isArray(stored && stored.handlers) ? stored.handlers : [],
      tasks_day: stored && stored.tasks_day && typeof stored.tasks_day === 'object' ? stored.tasks_day : { day: '', n: 0 },
    };
    return state;
  }
  function save() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  function prune() {
    const cut = now() - LIMITS.keepDays * DAY_MS;
    for (const [id, entry] of Object.entries(state.signatures)) if (Date.parse(entry.last) < cut) delete state.signatures[id];
    const ids = Object.keys(state.signatures);
    if (ids.length > LIMITS.signatures) {
      ids.sort((a, b) => Date.parse(state.signatures[a].last) - Date.parse(state.signatures[b].last));
      for (const id of ids.slice(0, ids.length - LIMITS.signatures)) delete state.signatures[id];
    }
  }

  // ---- The mapping of a version ----
  function readGz(buffer) {
    try {
      const mapping = retrace.parseMapping(zlib.gunzipSync(buffer, { maxOutputLength: 256 * 1024 * 1024 }).toString('utf8'));
      return mapping.classes.size ? mapping : null;
    } catch { return null; }
  }
  function remember(version, mapping, source) {
    parsed.set(version, { mapping, source });
    while (parsed.size > LIMITS.parsed) parsed.delete(parsed.keys().next().value);
  }
  function cachePath(version) { return path.join(dir, 'mappings', mappingName(version)); }
  function pruneMappings() {
    try {
      const folder = path.join(dir, 'mappings');
      const names = fs.readdirSync(folder).filter(name => /^t-agent-\d+\.\d+\.\d+-mapping\.txt\.gz$/.test(name));
      names.sort((a, b) => compareVersions(a.slice(8, -16), b.slice(8, -16)));
      for (const name of names.slice(0, Math.max(0, names.length - LIMITS.mappingsKept))) fs.rmSync(path.join(folder, name), { force: true });
    } catch { /* the cache is optional */ }
  }
  // { mapping, source: 'build' | 'cache' | 'release' } or null. A version that is not X.Y.Z has none.
  async function mappingFor(version) {
    if (!VERSION.test(String(version || ''))) return null;
    if (parsed.has(version)) return parsed.get(version);
    const places = [];
    if (installDir) places.push(['build', path.join(installDir, 'mapping', mappingName(version))]);
    places.push(['cache', cachePath(version)]);
    for (const [source, place] of places) {
      let bytes = null;
      try { bytes = fs.readFileSync(place); } catch { bytes = null; }
      const mapping = bytes && readGz(bytes);
      if (mapping) { remember(version, mapping, source); return parsed.get(version); }
    }
    if (missing.has(version) && now() - missing.get(version) < LIMITS.missingMs) return null;
    let bytes = null;
    try { bytes = await download(version); } catch (error) { log.warn && log.warn(`Android crashes: no mapping of ${version} (${error && error.message})`); }
    const mapping = bytes && bytes.length <= LIMITS.mappingBytes ? readGz(bytes) : null;
    if (!mapping) { missing.set(version, now()); return null; }
    try {
      fs.mkdirSync(path.dirname(cachePath(version)), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${cachePath(version)}.${process.pid}.tmp`, bytes, { mode: 0o600 });
      fs.renameSync(`${cachePath(version)}.${process.pid}.tmp`, cachePath(version));
      pruneMappings();
    } catch { /* the mapping works from memory this time */ }
    remember(version, mapping, 'release');
    return parsed.get(version);
  }
  // The stack of a record of `version`, retraced: { text, mapped, source }. Without a mapping `text` is the raw stack and `mapped` false.
  async function retraceText(version, stack) {
    const found = stack ? await mappingFor(version) : null;
    if (!found) return { text: stack || '', mapped: false, source: null };
    const result = retrace.retraceStack(found.mapping, stack);
    return { text: result.text, mapped: true, source: found.source };
  }

  // ---- Signatures ----
  const idOf = key => crypto.createHash('sha1').update(key).digest('hex').slice(0, 8);

  async function describe(line) {
    if (line.source === 'exit') {
      const reason = clip(line.reason || 'other', 24);
      const tag = reason === 'crash' ? (line.bare === false ? 'seen' : (line.bare === true ? 'bare' : 'unknown')) : reason;
      return { key: `exit:${reason}:${tag}`, root: `exit (${reason})`, frame: null, text: line.trace || '', mapped: false, source: null, title: `the app's process ended (${reason}${reason === 'crash' && tag !== 'seen' ? ', no record from the crash handler' : ''})` };
    }
    const result = await retraceText(line.app, line.stack || '');
    const root = retrace.rootClassOf(result.text) || line.root || line.exc || 'unknown';
    const frame = retrace.firstAppFrame(result.text, APP_PREFIX) || retrace.framesOf(result.text)[0] || null;
    const where = frame ? `${shortClass(frame.cls)}.${frame.method}` : 'no frame';
    return { key: `${root}|${frame ? `${frame.cls}.${frame.method}` : 'no-frame'}`, root, frame, text: result.text, mapped: result.mapped, source: result.source, title: `${shortClass(root)} in ${where}` };
  }

  // A crash line (as the VPN log wrote it) into the store; returns the entry or null for a line that is not counted.
  function ingest(line) {
    const run = queue.then(() => ingestNow(line));
    queue = run.catch(() => null);
    return run.catch(error => { log.warn && log.warn(`Android crashes: ${error && error.message}`); return null; });
  }

  async function ingestNow(line) {
    if (!line || line.kind !== 'crash') return null;
    load();
    const at = Date.parse(line.t);
    if (!Number.isFinite(at)) return null;
    const dedupe = `${line.dev || ''}|${line.t}|${line.source || ''}|${line.reason || ''}`;
    if (state.recent.includes(dedupe)) return null;
    // An exit with reason crash that the handler's own record already covers is not counted again (old apps do not say: the times of the records tell).
    if (line.source === 'exit' && line.reason === 'crash' && line.bare !== true) {
      if (line.bare === false || state.handlers.some(item => item.dev === (line.dev || '') && at >= item.at - 2000 && at <= item.at + 20_000)) return null;
    }
    state.recent.push(dedupe);
    if (state.recent.length > LIMITS.recent) state.recent.splice(0, state.recent.length - LIMITS.recent);
    if (line.source === 'handler') {
      state.handlers.push({ dev: line.dev || '', at });
      if (state.handlers.length > 50) state.handlers.splice(0, state.handlers.length - 50);
    }
    const what = await describe(line);
    const id = idOf(what.key);
    const iso = new Date(at).toISOString();
    const version = clip(line.app || 'unknown', 20);
    const device = clip(line.dev || 'unknown', 64);
    let entry = state.signatures[id];
    const created = !entry;
    if (created) entry = state.signatures[id] = { id, key: what.key, root: what.root, frame: what.frame ? retrace.frameText(what.frame) : null, title: what.title, count: 0, first: iso, last: iso, versions: {}, devices: {}, fixed_in: null, task: null, regressions: 0, latest: null };
    const regress = !created && Boolean(entry.fixed_in) && VERSION.test(version) && compareVersions(version, entry.fixed_in) > 0;
    entry.count += 1;
    entry.versions[version] = (entry.versions[version] || 0) + 1;
    entry.devices[device] = (entry.devices[device] || 0) + 1;
    if (iso < entry.first) entry.first = iso;
    const newest = created || iso >= entry.last;
    if (iso > entry.last) entry.last = iso;
    if (newest) {
      entry.root = what.root;
      entry.frame = what.frame ? retrace.frameText(what.frame) : null;
      entry.title = what.title;
      entry.latest = {
        t: line.t, up: line.up || null, dev: device, app: version, code: typeof line.code === 'number' ? line.code : null, os: clip(line.os, 40) || null, thread: clip(line.thread, 60) || null,
        source: line.source || null, exc: clip(line.exc, 200) || null, root: clip(line.root, 200) || null, msg: clip(line.msg, 300), stack: clip(line.stack || line.trace || '', 8000), reason: clip(line.reason, 24) || null,
        description: clip(line.description, 300) || null, bare: typeof line.bare === 'boolean' ? line.bare : null,
      };
    }
    if (regress) { entry.regressions += 1; entry.fixed_in = null; }
    alert(entry, { created, regress });
    prune();
    save();
    return entry;
  }

  // ---- The alert ----
  const notesOf = entry => {
    const latest = entry.latest || {};
    return clip([
      `The Android app crashed: ${entry.title}.`,
      `Latest: ${latest.t || entry.last}, app ${latest.app || '?'}${latest.code ? ` (code ${latest.code})` : ''}, ${latest.dev || '?'}${latest.os ? `, Android ${latest.os}` : ''}${latest.thread ? `, thread ${latest.thread}` : ''}.`,
      `Root cause: ${entry.root}${latest.msg ? `: ${latest.msg}` : ''}`,
      entry.frame ? `First frame of the app: ${entry.frame}` : '',
      `Seen ${entry.count} time${entry.count === 1 ? '' : 's'} since ${entry.first} (last ${entry.last}); versions ${Object.keys(entry.versions).join(', ')}.`,
      entry.regressions ? `It came back after it was marked fixed (${entry.regressions} time${entry.regressions === 1 ? '' : 's'}).` : '',
      `Read the whole record, with its stack put back to the source names: tcli crash show ${entry.id}`,
    ].filter(Boolean).join('\n'), 3000);
  };
  function alertsEnabled() { return load().alerts !== false; }
  function alert(entry, { created, regress }) {
    const service = attention();
    if (!service || !state.alerts) return;
    try {
      if (created || regress) {
        const today = dayOf(now());
        if (state.tasks_day.day !== today) state.tasks_day = { day: today, n: 0 };
        if (state.tasks_day.n >= LIMITS.newTasksPerDay) { entry.task = null; return; }
        const item = service.create({
          title: clip(`Android crash: ${entry.title}`, 280), notes: notesOf(entry), status: 'waiting_user', source: SOURCE,
          attention_reason: 'The Android app crashed: read the record and fix it',
        }, { actor: SOURCE, defaultSource: SOURCE });
        state.tasks_day.n += 1;
        entry.task = item && item.id ? item.id : null;
      } else if (entry.task) {
        service.update(entry.task, { notes: notesOf(entry) }, { actor: SOURCE });
      }
    } catch (error) {
      log.warn && log.warn(`Android crashes: the alert failed (${error && error.message})`);
      if (!created && !regress) entry.task = null; // a task that is gone is not made again by a repeat
    }
  }

  // ---- Reading and settings ----
  const summary = entry => ({
    id: entry.id, count: entry.count, first: entry.first, last: entry.last, root: entry.root, frame: entry.frame, title: entry.title,
    versions: entry.versions, devices: entry.devices, latest_version: entry.latest && entry.latest.app, fixed_in: entry.fixed_in, task: entry.task, regressions: entry.regressions,
  });
  // The entries seen since `sinceMs` (null: all), the newest first.
  function list({ sinceMs = null } = {}) {
    load();
    return Object.values(state.signatures).filter(entry => sinceMs === null || Date.parse(entry.last) >= sinceMs).sort((a, b) => Date.parse(b.last) - Date.parse(a.last)).map(summary);
  }
  // One entry with its latest record and the stack retraced (when a mapping of that version can be found). null: no such id.
  async function show(id) {
    load();
    const entry = state.signatures[String(id)];
    if (!entry) return null;
    const latest = entry.latest || {};
    const result = await retraceText(latest.app, latest.stack || '');
    return { ...summary(entry), latest: { ...latest, stack_raw: latest.stack || '', stack: result.text }, retrace: result.mapped ? { state: 'mapped', mapping: result.source } : { state: latest.stack ? 'no-mapping' : 'no-stack', mapping: null } };
  }
  function setAlerts(enabled) {
    if (typeof enabled !== 'boolean') throw Object.assign(new Error('alerts must be true or false'), { statusCode: 400 });
    load();
    state.alerts = enabled;
    save();
    return enabled;
  }
  // Marks a signature fixed in `version` (default: the newest version it was seen in): seen again in a newer one, it alerts again.
  function markFixed(id, version = null) {
    load();
    const entry = state.signatures[String(id)];
    if (!entry) return null;
    const value = version || (entry.latest && entry.latest.app);
    if (!VERSION.test(String(value || ''))) throw Object.assign(new Error('version must be like 2.276.0'), { statusCode: 400 });
    entry.fixed_in = value;
    save();
    return summary(entry);
  }
  // The newest record of the last crash (for the page and the tests).
  const count = () => Object.keys(load().signatures).length;

  return { ingest, list, show, setAlerts, alertsEnabled, markFixed, mappingFor, retraceText, count, dir };
}

// The mapping of a version from the GitHub Release of the update repository (the same host rules as the app's own fetch), or null.
// `open`: `(version) => open(name, onBody)` of services/android-apk.js (default: GitHub's download address).
function releaseDownloader({ repository, enabled = true, open = null } = {}) {
  return async version => {
    if (!enabled || !VERSION.test(String(version || ''))) return null;
    const apk = require('./android-apk');
    const chunks = [];
    let length = 0;
    try {
      const asset = open ? open(version) : (name, onBody) => apk.get(apk.assetUrl(repository, version, name), onBody);
      await asset(mappingName(version), res => new Promise((resolve, reject) => {
        res.on('data', chunk => { length += chunk.length; if (length > LIMITS.mappingBytes) { res.destroy(); reject(new Error('too large')); return; } chunks.push(chunk); });
        res.on('error', reject);
        res.on('end', resolve);
      }));
    } catch { return null; }
    return Buffer.concat(chunks);
  };
}

let shared = null;
function sharedAndroidCrashes() {
  if (shared) return shared;
  const config = require('../config');
  const dataHome = require('../lib/data-home');
  const testing = dataHome.runningTests();
  shared = createAndroidCrashes({
    dir: path.join(dataHome.paths().root, 'android-crashes'),
    installDir: require('./android-apk').DEFAULT_DIR,
    attention: () => (testing ? null : require('./attention').defaultService()),
    download: releaseDownloader({
      repository: config.updateRepository, enabled: config.updateCheckEnabled && !testing,
      open: version => require('./android-apk').assetOpener(require('./release-asset').sharedReleaseAssets(), config.updateRepository, version),
    }),
  });
  return shared;
}
const setSharedAndroidCrashes = value => { shared = value; };

module.exports = { createAndroidCrashes, releaseDownloader, sharedAndroidCrashes, setSharedAndroidCrashes, LIMITS, SOURCE, mappingName, compareVersions };
