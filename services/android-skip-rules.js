'use strict';
// The rule sets of the Android app's "Skipping splash ads and pop-ups" ("Rule files" in docs/design/android-skip-ads.md): imported rule files and addresses,
// the switches of the built-in rules and of each set, and the apps where skipping is off. One shared value in system_state (`android_skip_rules_v1`),
// synced to linked engines by services/settings-sync.js (group `android-skip-rules`) so every engine and phone shows the same rules ("One experience on
// every device and engine" in AGENTS.md). The phone fetches the merged rules (`bundle()`) and keeps a copy; only the counts stay on the phone.
//
// The value: { sets: { <id>: set }, tombstones: { <id>: { updated_at, updated_by } }, builtin: { enabled, updated_at, updated_by },
//   apps: { <package>: { off, updated_at, updated_by } } }. A set: { id, name, source: { type: 'file' | 'url', file_name?, url?, format }, owner (the instance id
//   of the engine that imported it: only that one refreshes it every day), enabled, imported_at, last_update, last_error ({ code, message } or null),
//   rule_count, summary (of a LiTiaotiao conversion, else null), rules, updated_at, updated_by }.
// Merge on a sync (importFromSync): per set id, per package and for the built-in switch the newer { updated_at, updated_by } wins; a deleted set is a
// tombstone that beats an older version and loses against a newer one; an app switched on again is an entry with off false (pruned after 180 days).
const crypto = require('node:crypto');
const rules = require('../lib/skip-rules');
const importer = require('../lib/skip-rules-import');
const { safeFetch, SafeFetchError } = require('../lib/safe-fetch');

const KEY = 'android_skip_rules_v1';
const GROUP = 'android-skip-rules';
const LIMITS = Object.freeze({
  sets: 10,
  totalBytes: 2 * 1024 * 1024, // all rules of all sets: the value must stay small enough for one settings sync envelope
  apps: 500,
  nameChars: 80,
  tombstoneMaxAgeMs: 180 * 24 * 60 * 60 * 1000,
  refreshEveryMs: 24 * 60 * 60 * 1000,
  checkEveryMs: 60 * 60 * 1000,
});
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SET_ID = /^s[0-9a-f]{12}$/;

class SkipRulesError extends Error {
  constructor(code, message, statusCode = 400, extra = {}) { super(message); this.name = 'SkipRulesError'; this.code = code; this.statusCode = statusCode; Object.assign(this, extra); }
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// a beats b: the later time, then the greater name (as in settings-sync).
const newer = (a, b) => {
  const aAt = Number(a && a.updated_at) || 0;
  const bAt = Number(b && b.updated_at) || 0;
  if (aAt !== bAt) return aAt > bAt;
  return String((a && a.updated_by) || '') > String((b && b.updated_by) || '');
};
const emptyValue = () => ({ sets: {}, tombstones: {}, builtin: { enabled: true, updated_at: 0, updated_by: '' }, apps: {} });
const FETCH_MESSAGES = Object.freeze({
  URL_INVALID: 'The address is not a valid URL',
  URL_NOT_HTTPS: 'Only https addresses are allowed',
  URL_BLOCKED_ADDRESS: 'This address points to a private or local network',
  FETCH_DNS: 'The host name did not resolve',
  FETCH_TOO_LARGE: 'The file is too large',
  FETCH_TIMEOUT: 'The address did not answer in time',
  FETCH_FAILED: 'The address could not be reached',
  FETCH_STATUS: 'The address did not answer with a file',
  FETCH_TOO_MANY_REDIRECTS: 'Too many redirects',
});

function createAndroidSkipRules({
  db = require('../db'),
  now = Date.now,
  fetchText = safeFetch,
  deviceName = () => { try { return require('./engine-identity').getEngineIdentity().name || 'this device'; } catch { return 'this device'; } },
  instanceId = () => { try { return require('./engine-identity').getEngineIdentity().engine_id || ''; } catch { return ''; } },
  // Called after a local change so settings-sync starts a round (importFromSync must not call it, or sync would loop).
  settingChanged = group => { try { require('./settings-sync-store').settingChanged(group); } catch { /* sync not loaded in a test */ } },
  // Tells the Android app that the rules it fetches changed (the event `skip-rules`, services/engine-events.js): after every write whose bundle stamp
  // differs, a local change and a sync alike.
  event = topic => require('./engine-events').emit(topic),
} = {}) {
  function read() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
    if (!row) return emptyValue();
    try {
      const value = JSON.parse(row.value);
      if (!isObject(value)) return emptyValue();
      return {
        sets: isObject(value.sets) ? value.sets : {}, tombstones: isObject(value.tombstones) ? value.tombstones : {},
        builtin: isObject(value.builtin) ? value.builtin : emptyValue().builtin, apps: isObject(value.apps) ? value.apps : {},
      };
    } catch { return emptyValue(); }
  }
  function write(value) {
    const before = stampOf(read());
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify(value));
    if (stampOf(value) !== before) { try { event('skip-rules'); } catch { /* the rules are saved; the app finds them when it fetches */ } }
  }
  // The clock of a change: never behind the version it replaces.
  const stamp = previous => ({ updated_at: Math.max(now(), (Number(previous && previous.updated_at) || 0) + 1), updated_by: deviceName() });
  const changed = () => settingChanged(GROUP);
  const sizeOf = sets => Object.values(sets).reduce((sum, set) => sum + Buffer.byteLength(JSON.stringify(set.rules || []), 'utf8'), 0);

  // ---- Reads ----
  const summaryOf = set => ({
    id: set.id, name: set.name, source: set.source, owner: set.owner, enabled: set.enabled !== false, imported_at: set.imported_at, last_update: set.last_update,
    last_error: set.last_error || null, rule_count: Array.isArray(set.rules) ? set.rules.length : 0, summary: set.summary || null,
    kinds: { splash: (set.rules || []).filter(rule => rule.kind !== 'popup').length, popup: (set.rules || []).filter(rule => rule.kind === 'popup').length },
  });
  const offApps = value => Object.entries(value.apps).filter(([, entry]) => entry && entry.off === true).map(([name]) => name).sort();

  // What the page shows: the sets without their rules, the built-in switch and the apps where skipping is off.
  function view() {
    const value = read();
    const sets = Object.values(value.sets).filter(isObject).sort((a, b) => (Number(a.imported_at) || 0) - (Number(b.imported_at) || 0));
    return {
      builtin: { enabled: value.builtin.enabled !== false },
      sets: sets.map(summaryOf),
      off_apps: offApps(value),
      limits: { sets: LIMITS.sets, file_bytes: rules.LIMITS.fileBytes, rules_per_file: rules.LIMITS.rules },
    };
  }

  // What the phone fetches: the enabled rules of the enabled sets in one rule file (our format, so the phone's parser reads it), the built-in switch and the
  // off-apps list as extra fields (an unknown field of a rule file is ignored), and a stamp that changes whenever the content does.
  function bundle() {
    return bundleOf(read());
  }
  const stampOf = value => bundleOf(value).stamp;
  function bundleOf(value) {
    const list = [];
    for (const set of Object.values(value.sets)) {
      if (!isObject(set) || set.enabled === false || !Array.isArray(set.rules)) continue;
      set.rules.forEach((rule, index) => { if (rule.enabled !== false) list.push({ ...rule, id: `${set.id}.${index + 1}` }); }); // unique over all sets; valid as a rule id
    }
    const body = { format: rules.FORMAT, version: rules.VERSION, name: 'T-Agent rules', builtin: value.builtin.enabled !== false, off_apps: offApps(value), rules: list };
    const stampText = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
    return { ...body, stamp: stampText };
  }

  function getSet(id) {
    const set = read().sets[id];
    if (!isObject(set)) throw new SkipRulesError('SKIP_RULES_SET_NOT_FOUND', 'No such rule set', 404);
    return set;
  }

  // A set in our format, as a file the person can keep and import again.
  function exportSet(id) {
    const set = getSet(id);
    return { format: rules.FORMAT, version: rules.VERSION, name: set.name, updated_at: new Date(Number(set.updated_at) || now()).toISOString(), rules: set.rules };
  }

  // ---- Import ----
  function invalid(errors) {
    return new SkipRulesError('SKIP_RULES_INVALID', 'The rule file is not valid', 400, {
      errors: errors.map(error => ({ index: error.index, field: error.field, code: error.code, message: rules.errorMessage(error) })),
    });
  }
  function fetchError(error) {
    if (error instanceof SafeFetchError) return new SkipRulesError(`SKIP_RULES_${error.code}`, FETCH_MESSAGES[error.code] || 'The address could not be fetched', error.code === 'URL_BLOCKED_ADDRESS' || error.code.startsWith('URL_') ? 400 : 502, { status: error.status });
    return new SkipRulesError('SKIP_RULES_FETCH_FAILED', FETCH_MESSAGES.FETCH_FAILED, 502);
  }

  // Puts a checked file into the store as a new set, or over the set that has the same address.
  function store(parsed, source, { name, summary } = {}) {
    const value = read();
    const sameUrl = source.type === 'url' ? Object.values(value.sets).find(set => set.source && set.source.url === source.url) : null;
    const id = sameUrl ? sameUrl.id : `s${crypto.randomBytes(6).toString('hex')}`;
    if (!sameUrl && Object.keys(value.sets).length >= LIMITS.sets) throw new SkipRulesError('SKIP_RULES_TOO_MANY_SETS', `At most ${LIMITS.sets} rule sets can be kept`, 400);
    const others = { ...value.sets };
    delete others[id];
    const bytes = Buffer.byteLength(JSON.stringify(parsed.rules), 'utf8');
    if (sizeOf(others) + bytes > LIMITS.totalBytes) throw new SkipRulesError('SKIP_RULES_STORE_FULL', 'The rule sets are too large together; delete one first', 400);
    const at = now();
    const set = {
      id, name: sameUrl ? sameUrl.name : (name || parsed.name).slice(0, LIMITS.nameChars), source: { ...source, format: parsed.source_format },
      owner: sameUrl ? sameUrl.owner : instanceId(), enabled: sameUrl ? sameUrl.enabled !== false : true, imported_at: sameUrl ? sameUrl.imported_at : at, last_update: at,
      last_error: null, rule_count: parsed.rules.length, summary: summary === undefined ? parsed.summary : summary, rules: parsed.rules,
      ...stamp(sameUrl || value.tombstones[id]),
    };
    value.sets[id] = set;
    delete value.tombstones[id];
    write(value);
    changed();
    return summaryOf(set);
  }

  // A file the person chose (the text of it).
  function importFile(text, { fileName = '' } = {}) {
    const parsed = importer.importRuleText(text, { fallbackName: importer.nameFrom(fileName) });
    if (!parsed.ok) throw invalid(parsed.errors);
    return store(parsed, { type: 'file', file_name: String(fileName || '').replace(/[\\/]/g, '').slice(0, 120) });
  }

  // Rules that were converted by the page's converter and are imported as they are (no second fetch): our format, checked again; the address, when there
  // is one, is kept for the daily refresh; the summary is cleaned.
  function importConverted(text, { url = '', fileName = '', summary = null } = {}) {
    const parsed = importer.importRuleText(text, { fallbackName: importer.nameFrom(url || fileName) });
    if (!parsed.ok) throw invalid(parsed.errors);
    const clean = importer.cleanSummary(summary);
    parsed.source_format = clean ? 'litiaotiao' : parsed.source_format;
    let source = { type: 'file', file_name: String(fileName || '').replace(/[\\/]/g, '').slice(0, 120) };
    if (url) source = { type: 'url', url: normalizeUrl(url) };
    return store(parsed, source, { summary: clean });
  }

  function normalizeUrl(address) {
    let url;
    try { url = new URL(address); } catch { throw new SkipRulesError('SKIP_RULES_URL_INVALID', FETCH_MESSAGES.URL_INVALID, 400); }
    if (url.protocol !== 'https:') throw new SkipRulesError('SKIP_RULES_URL_NOT_HTTPS', FETCH_MESSAGES.URL_NOT_HTTPS, 400);
    url.hash = '';
    return url.toString();
  }

  async function download(address) {
    try { return await fetchText(address, { maxBytes: rules.LIMITS.fileBytes + 1024 }); } catch (error) { throw fetchError(error); }
  }

  // An https address: fetched with the guard of lib/safe-fetch.js, then checked like a file.
  async function importUrl(address) {
    const url = normalizeUrl(address);
    const answer = await download(url);
    const parsed = importer.importRuleText(answer.body, { fallbackName: importer.nameFrom(url) });
    if (!parsed.ok) throw invalid(parsed.errors);
    return store(parsed, { type: 'url', url });
  }

  // The converter alone: a file or an address in, our format and the summary out; nothing is stored.
  async function convert({ text, url, fileName }) {
    let body = text;
    let from = fileName;
    if (url) { from = normalizeUrl(url); body = (await download(from)).body; }
    const done = importer.convertRuleText(body, { fallbackName: importer.nameFrom(from) });
    if (!done.ok) throw invalid(done.errors);
    return { rules: done.file, summary: done.summary };
  }

  // ---- Changes ----
  function patch(id, changes) {
    const value = read();
    const set = value.sets[id];
    if (!isObject(set)) throw new SkipRulesError('SKIP_RULES_SET_NOT_FOUND', 'No such rule set', 404);
    if (!isObject(changes)) throw new SkipRulesError('SKIP_RULES_INVALID_REQUEST', 'The changes must be an object', 400);
    const next = { ...set };
    if (changes.enabled !== undefined) {
      if (typeof changes.enabled !== 'boolean') throw new SkipRulesError('SKIP_RULES_INVALID_REQUEST', 'enabled must be true or false', 400);
      next.enabled = changes.enabled;
    }
    if (changes.name !== undefined) {
      const name = typeof changes.name === 'string' ? changes.name.trim() : '';
      if (!name || name.length > LIMITS.nameChars) throw new SkipRulesError('SKIP_RULES_INVALID_REQUEST', 'The name must be 1 to 80 characters', 400);
      next.name = name;
    }
    value.sets[id] = { ...next, ...stamp(set) };
    write(value);
    changed();
    return summaryOf(value.sets[id]);
  }

  function patchBuiltin(changes) {
    if (!isObject(changes) || typeof changes.enabled !== 'boolean') throw new SkipRulesError('SKIP_RULES_INVALID_REQUEST', 'enabled must be true or false', 400);
    const value = read();
    value.builtin = { enabled: changes.enabled, ...stamp(value.builtin) };
    write(value);
    changed();
    return { enabled: changes.enabled };
  }

  function remove(id) {
    const value = read();
    const set = value.sets[id];
    if (!isObject(set)) throw new SkipRulesError('SKIP_RULES_SET_NOT_FOUND', 'No such rule set', 404);
    delete value.sets[id];
    value.tombstones[id] = stamp(set);
    write(value);
    changed();
    return { removed: true, id };
  }

  // Fetches a URL set again and converts it again; a failure keeps the old rules and records last_error.
  async function refresh(id) {
    const set = getSet(id);
    if (!set.source || set.source.type !== 'url') throw new SkipRulesError('SKIP_RULES_NOT_URL', 'Only a set imported from an address can be updated', 400);
    let parsed;
    let failure = null;
    try {
      const answer = await download(set.source.url);
      parsed = importer.importRuleText(answer.body, { fallbackName: set.name });
      if (!parsed.ok) failure = invalid(parsed.errors);
    } catch (error) { failure = error; }
    const value = read();
    const current = value.sets[id];
    if (!isObject(current)) throw new SkipRulesError('SKIP_RULES_SET_NOT_FOUND', 'No such rule set', 404);
    const others = { ...value.sets };
    delete others[id];
    if (!failure && sizeOf(others) + Buffer.byteLength(JSON.stringify(parsed.rules), 'utf8') > LIMITS.totalBytes) {
      failure = new SkipRulesError('SKIP_RULES_STORE_FULL', 'The rule sets are too large together; delete one first', 400);
    }
    const at = now();
    if (failure) {
      const first = failure.errors && failure.errors[0];
      value.sets[id] = { ...current, last_update: at, last_error: { code: failure.code, message: first ? first.message : failure.message }, ...stamp(current) };
    } else {
      value.sets[id] = {
        ...current, source: { ...current.source, format: parsed.source_format }, last_update: at, last_error: null, rule_count: parsed.rules.length, rules: parsed.rules,
        summary: parsed.summary, ...stamp(current),
      };
    }
    write(value);
    changed();
    if (failure) throw failure;
    return summaryOf(value.sets[id]);
  }

  // The daily refresh: every URL set that this engine imported and that has not been updated for a day (a failed one is tried again after the same time).
  async function refreshDue() {
    const results = [];
    const mine = instanceId();
    for (const set of Object.values(read().sets)) {
      if (!isObject(set) || !set.source || set.source.type !== 'url') continue;
      if (set.owner && mine && set.owner !== mine) continue;
      if (now() - (Number(set.last_update) || 0) < LIMITS.refreshEveryMs) continue;
      try { await refresh(set.id); results.push({ id: set.id, ok: true }); } catch (error) { results.push({ id: set.id, ok: false, code: error.code }); }
    }
    return results;
  }
  let timer = null;
  function start() {
    if (timer) return;
    timer = setInterval(() => { refreshDue().catch(() => {}); }, LIMITS.checkEveryMs);
    if (timer.unref) timer.unref();
    const first = setTimeout(() => { refreshDue().catch(() => {}); }, 2 * 60 * 1000);
    if (first.unref) first.unref();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  // ---- Apps where skipping is off ----
  function patchOffApps(changes) {
    if (!isObject(changes)) throw new SkipRulesError('SKIP_RULES_INVALID_REQUEST', 'The changes must be an object', 400);
    const names = list => {
      if (list === undefined) return [];
      if (!Array.isArray(list) || list.length > 100) throw new SkipRulesError('SKIP_RULES_INVALID_REQUEST', 'The lists hold at most 100 package names', 400);
      return list.map(name => {
        const text = typeof name === 'string' ? name.trim() : '';
        if (!PACKAGE.test(text) || text.length > rules.LIMITS.appChars) throw new SkipRulesError('SKIP_RULES_INVALID_PACKAGE', `Not a package name: ${String(name).slice(0, 60)}`, 400);
        return text;
      });
    };
    const add = names(changes.add);
    const drop = names(changes.remove);
    const value = read();
    for (const name of add) value.apps[name] = { off: true, ...stamp(value.apps[name]) };
    for (const name of drop) if (value.apps[name]) value.apps[name] = { off: false, ...stamp(value.apps[name]) };
    if (Object.values(value.apps).filter(entry => entry.off === true).length > LIMITS.apps) throw new SkipRulesError('SKIP_RULES_TOO_MANY_APPS', `At most ${LIMITS.apps} apps can be switched off`, 400);
    write(value);
    changed();
    return { off_apps: offApps(value) };
  }

  // ---- Settings sync adapters (registry entry 'android-skip-rules', scope 'shared') ----
  function exportForSync() {
    const value = read();
    const cutoff = now() - LIMITS.tombstoneMaxAgeMs;
    let pruned = false;
    for (const [id, meta] of Object.entries(value.tombstones)) {
      if (value.sets[id] || (Number(meta && meta.updated_at) || 0) < cutoff) { delete value.tombstones[id]; pruned = true; }
    }
    for (const [name, entry] of Object.entries(value.apps)) {
      if (entry && entry.off === false && (Number(entry.updated_at) || 0) < cutoff) { delete value.apps[name]; pruned = true; }
    }
    if (pruned) write(value);
    const empty = !Object.keys(value.sets).length && !Object.keys(value.tombstones).length && !Object.keys(value.apps).length && !value.builtin.updated_at;
    return empty ? null : value;
  }

  // Applies a peer's value: per set id, per package and for the built-in switch the newer version wins; a null from a peer is a no-op. Never calls
  // settingChanged (the sync forwards what it applied). Returns true when anything changed.
  function importFromSync(incoming) {
    if (incoming === null || incoming === undefined) return false;
    if (!isObject(incoming)) throw new SkipRulesError('SKIP_RULES_INVALID_REQUEST', 'The synced value must be an object', 400);
    const value = read();
    let touched = false;
    const versionOf = id => (isObject(value.sets[id]) ? value.sets[id] : value.tombstones[id] || { updated_at: 0, updated_by: '' });
    for (const [id, set] of Object.entries(isObject(incoming.sets) ? incoming.sets : {})) {
      if (!SET_ID.test(id) || !isObject(set) || set.id !== id || !Array.isArray(set.rules)) continue;
      const checked = rules.validateRuleObject({ format: rules.FORMAT, version: rules.VERSION, rules: set.rules });
      if (!checked.ok) continue; // a peer's set that this engine would not accept is not stored
      if (newer(set, versionOf(id))) {
        value.sets[id] = { ...set, rules: checked.rules, name: String(set.name || 'Imported rules').slice(0, LIMITS.nameChars) };
        delete value.tombstones[id];
        touched = true;
      }
    }
    for (const [id, meta] of Object.entries(isObject(incoming.tombstones) ? incoming.tombstones : {})) {
      if (!SET_ID.test(id) || !isObject(meta)) continue;
      if (newer(meta, versionOf(id))) {
        delete value.sets[id];
        value.tombstones[id] = { updated_at: Number(meta.updated_at) || 0, updated_by: String(meta.updated_by || '') };
        touched = true;
      }
    }
    if (isObject(incoming.builtin) && typeof incoming.builtin.enabled === 'boolean' && newer(incoming.builtin, value.builtin)) {
      value.builtin = { enabled: incoming.builtin.enabled, updated_at: Number(incoming.builtin.updated_at) || 0, updated_by: String(incoming.builtin.updated_by || '') };
      touched = true;
    }
    for (const [name, entry] of Object.entries(isObject(incoming.apps) ? incoming.apps : {})) {
      if (!PACKAGE.test(name) || !isObject(entry) || typeof entry.off !== 'boolean') continue;
      if (newer(entry, value.apps[name] || { updated_at: 0, updated_by: '' })) {
        value.apps[name] = { off: entry.off, updated_at: Number(entry.updated_at) || 0, updated_by: String(entry.updated_by || '') };
        touched = true;
      }
    }
    if (touched) write(value);
    return touched;
  }

  return {
    view, bundle, exportSet, importFile, importUrl, importConverted, convert, patch, patchBuiltin, remove, refresh, refreshDue, patchOffApps,
    start, stop, exportForSync, importFromSync, read, LIMITS,
  };
}

let shared = null;
function getAndroidSkipRules() {
  if (!shared) shared = createAndroidSkipRules();
  return shared;
}

// A service bound to a given db (for settings-sync, which passes its own db, and for tests).
const byDb = new WeakMap();
function rulesFor(db) {
  if (!db) return getAndroidSkipRules();
  let service = byDb.get(db);
  if (!service) { service = createAndroidSkipRules({ db }); byDb.set(db, service); }
  return service;
}

// The settings-sync registry adapters: the whole shared value travels and is merged on import; a null from a peer is a no-op.
const exportForSync = deps => rulesFor(deps && deps.db).exportForSync();
const importFromSync = (deps, owner, value) => rulesFor(deps && deps.db).importFromSync(value);

module.exports = { createAndroidSkipRules, getAndroidSkipRules, rulesFor, exportForSync, importFromSync, SkipRulesError, KEY, GROUP, LIMITS };
