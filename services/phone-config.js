'use strict';
// The settings of the Android app, read and changed by agent sessions ("Phone settings" in docs/design/phone-settings.md). The phone reports the values of
// its settings (a snapshot), takes the changes that wait for it after the event `phone-config` and reports each result. Titles, types and levels are the
// engine's (lib/phone-config-catalog.js). The confirmation, the record and Undo are those of services/agent-settings.js. A change that is not finished in
// 10 minutes is dropped and never applied later: pending changes are memory only, so a restart drops them too.
const crypto = require('node:crypto');
const catalog = require('../lib/phone-config-catalog');

const KEY = 'phone_config_v1';
const MAX_PHONES = 8;
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const CHANGE_TTL_MS = 10 * 60_000;
const WAIT_MS = 45_000; // how long a command waits for the phone
const REFRESH_WAIT_MS = 4_000;
const MAX_PENDING = 30;
const PHONE_ID = /^[A-Za-z0-9-]{1,64}$/;
const APP_PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

class PhoneConfigError extends Error {
  constructor(code, message, statusCode = 400, extra = {}) { super(message); this.code = code; this.statusCode = statusCode; this.extra = extra; }
}
const fail = (code, message, status, extra) => new PhoneConfigError(code, message, status, extra);

const clean = (value, max) => [...String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, max).join('');
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// A value of the phone, checked: booleans, numbers, short text, short lists of short text. Anything else is dropped.
function cleanValue(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') return clean(value, 200);
  if (Array.isArray(value) && value.length <= 600 && value.every(item => typeof item === 'string')) return value.map(item => clean(item, 255));
  return undefined;
}
const needsWords = code => (Object.hasOwn(catalog.NEEDS, code) ? catalog.NEEDS[code] : 'do it on the phone');

// ---- The engine's own settings that are a part of the phone's configuration (one home each) ----
function engineSources({
  owner = () => require('./single-user').ensureSingleUser().login,
  vpn = () => require('./vpn').getVpn(),
  rules = () => require('./android-skip-rules').getAndroidSkipRules(),
  phones = () => require('./clipboard-phones').getClipboardPhones(),
} = {}) {
  const apps = () => vpn().getApps(owner());
  const view = () => rules().view();
  const offApps = () => view().off_apps;
  const setsOn = () => view().sets.filter(set => set.enabled).map(set => set.name);
  return {
    read(id, phone) {
      if (id === 'skipads.off-apps') return offApps();
      if (id === 'skipads.builtin') return view().builtin.enabled;
      if (id === 'skipads.sets-on') return setsOn();
      if (id === 'vpn.apps-mode') return apps().mode;
      if (id === 'vpn.apps') return apps().packages;
      if (id === 'clipboard.share') {
        const row = phones().devices().find(item => item.instance_id === `phone:${phone}`);
        return row ? row.share : undefined;
      }
      return undefined;
    },
    write(id, phone, value) {
      if (id === 'skipads.off-apps') {
        const now = offApps();
        rules().patchOffApps({ add: value.filter(name => !now.includes(name)), remove: now.filter(name => !value.includes(name)) });
      } else if (id === 'skipads.builtin') rules().patchBuiltin({ enabled: value });
      else if (id === 'skipads.sets-on') {
        const sets = view().sets;
        const unknown = value.filter(name => !sets.some(set => set.name === name));
        if (unknown.length) throw fail('INVALID_VALUE', `There is no rule set called ${unknown[0]}. Sets: ${sets.map(set => set.name).join(', ') || 'none'}`, 400);
        for (const set of sets) if (set.enabled !== value.includes(set.name)) rules().patch(set.id, { enabled: value.includes(set.name) });
      } else if (id === 'vpn.apps-mode') vpn().saveApps(owner(), { mode: value, packages: apps().packages });
      else if (id === 'vpn.apps') vpn().saveApps(owner(), { mode: apps().mode, packages: value });
      else if (id === 'clipboard.share') {
        if (!phones().setShare(`phone:${phone}`, value)) throw fail('PHONE_NOT_FOUND', 'The phone has not used the shared clipboard yet', 404);
      }
    },
  };
}

// The value a command gives, as the setting's type. `json`: it was --json-value.
function parseValue(entry, given) {
  const word = typeof given === 'string' ? given.trim() : given;
  if (entry.type === 'boolean') {
    if (word === true || word === 'on' || word === 'true') return true;
    if (word === false || word === 'off' || word === 'false') return false;
    throw fail('INVALID_VALUE', 'The value is on or off');
  }
  if (entry.type === 'enum') {
    const found = entry.values.find(value => String(value).toLowerCase() === String(word).toLowerCase());
    if (found === undefined) throw fail('INVALID_VALUE', `The value is one of: ${entry.values.join(', ')}`);
    return found;
  }
  if (entry.type === 'integer') {
    const value = Number(word);
    if (!Number.isInteger(value) || value < entry.min || value > entry.max || (value - entry.min) % entry.step !== 0) {
      throw fail('INVALID_VALUE', `The value is a whole number from ${entry.min} to ${entry.max}, in steps of ${entry.step}`);
    }
    return value;
  }
  if (entry.type === 'list') {
    let list = word;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = list.split(',').map(item => item.trim()).filter(Boolean); } }
    if (!Array.isArray(list) || list.length > 500) throw fail('INVALID_VALUE', 'The value is a list (JSON or words separated by commas)');
    return [...new Set(list.map(item => checkItem(entry, item)))].sort();
  }
  throw fail('NOT_CHANGEABLE', `${entry.title} can only be read`, 403);
}
function checkItem(entry, item) {
  const text = clean(item, 255);
  if (!text) throw fail('INVALID_VALUE', 'An item is empty');
  if (entry.values && !entry.values.includes(text)) throw fail('INVALID_VALUE', `The items are: ${entry.values.join(', ')}`);
  if ((entry.id === 'skipads.off-apps' || entry.id === 'vpn.apps') && !APP_PACKAGE.test(text)) throw fail('INVALID_VALUE', `Not a package name: ${text.slice(0, 80)}`);
  return text;
}

function createPhoneConfig({
  db,
  agent = () => require('./agent-settings').getAgentSettings(),
  emit = () => require('./engine-events').emit('phone-config'),
  sources = engineSources(),
  mainEngine = () => require('../middleware/phone-apps-main-only').appsMain(),
  now = Date.now,
  waitMs = WAIT_MS,
  refreshWaitMs = REFRESH_WAIT_MS,
  ttlMs = CHANGE_TTL_MS,
} = {}) {
  if (!db) throw new Error('createPhoneConfig needs db');
  const pending = new Map(); // change id -> item
  const snapshotWaiters = new Map(); // phone id -> Set of wake functions

  function readPhones() {
    try {
      const value = JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY).value);
      return value && typeof value.phones === 'object' ? value.phones : {};
    } catch { return {}; }
  }
  function writePhones(phones) {
    const kept = Object.entries(phones).filter(([, phone]) => now() - phone.at < KEEP_MS).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_PHONES);
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify({ phones: Object.fromEntries(kept) }));
  }

  // ---- What the phone sends ----
  function saveSnapshot(body) {
    const id = String(body && body.phone || '');
    if (!PHONE_ID.test(id) || !Array.isArray(body.settings) || body.settings.length > 300) throw fail('INVALID_SNAPSHOT', 'Not a snapshot');
    const values = {};
    for (const item of body.settings) {
      const entry = item && catalog.findSetting(item.id);
      // Only known settings are kept: an unknown id of a newer app is not stored, and the engine's own settings are never copied.
      if (!entry || entry.home !== 'phone') continue;
      const value = cleanValue(item.value);
      const needs = typeof item.needs === 'string' && Object.hasOwn(catalog.NEEDS, item.needs) ? item.needs : null;
      if (value === undefined) continue;
      values[entry.id] = { value, ...(needs ? { needs } : {}) };
    }
    const phones = readPhones();
    phones[id] = { name: clean(body.name, 60) || 'Phone', app_version: clean(body.app_version, 30), allow_changes: body.allow_changes !== false, at: now(), values };
    writePhones(phones);
    for (const wake of [...(snapshotWaiters.get(id) || [])]) wake();
    return { ok: true };
  }

  function sweep() {
    const at = now();
    for (const item of [...pending.values()]) {
      if (at < item.expires_at) continue;
      pending.delete(item.id);
      finishRecord(item, { result: 'expired' });
      item.wake({ ok: false, code: 'expired' });
    }
  }
  function finishRecord(item, fields) {
    if (item.change_id) agent().update(item.change_id, fields);
  }

  // The changes that wait for this phone. A change is given out once.
  function takeChanges(phone) {
    sweep();
    const out = [];
    for (const item of pending.values()) {
      if (item.phone !== phone || item.taken) continue;
      item.taken = true;
      out.push({ id: item.id, setting: item.setting, value: item.value, expires_at: item.expires_at });
    }
    return { changes: out };
  }

  function saveResults(body) {
    sweep();
    const phone = String(body && body.phone || '');
    const list = Array.isArray(body && body.results) ? body.results.slice(0, MAX_PENDING) : [];
    for (const result of list) {
      const item = pending.get(String(result && result.id));
      if (!item || item.phone !== phone) continue; // expired, or not this phone's: never recorded as done
      pending.delete(item.id);
      const entry = catalog.findSetting(item.setting);
      const given = cleanValue(result.value);
      const ok = result.ok === true;
      const needs = typeof result.needs === 'string' && Object.hasOwn(catalog.NEEDS, result.needs) ? result.needs : null;
      finishRecord(item, ok
        ? { result: 'applied', new: given === undefined ? item.value : given, new_text: agent().words(given === undefined ? item.value : given), undoable: item.level === 'normal' && entry.type !== 'list' }
        : { result: 'failed' });
      if (ok) {
        const phones = readPhones();
        if (phones[phone]) { phones[phone].values[item.setting] = { value: given === undefined ? item.value : given }; writePhones(phones); }
      }
      item.wake({ ok, value: given === undefined ? item.value : given, needs, code: ok ? null : clean(result.code, 60) || 'failed' });
    }
    if (body && body.snapshot) saveSnapshot(body.snapshot);
    return { ok: true };
  }

  // ---- The phones ----
  const phoneRows = () => Object.entries(readPhones()).map(([id, phone]) => ({ id, ...phone })).sort((a, b) => b.at - a.at);
  function noPhone() {
    const main = mainEngine();
    if (main) return fail('PHONE_ON_MAIN_ENGINE', `The phone is served by the main engine ${main.name}: run this in a session there`, 409);
    return fail('NO_PHONE', 'No phone has reported its settings. Open the T-Agent app on the phone (an app older than this engine needs an update) with Notifications on', 404);
  }
  function findPhone(wanted) {
    const rows = phoneRows();
    if (!rows.length) throw noPhone();
    if (wanted === undefined || wanted === null || wanted === '') {
      if (rows.length === 1) return rows[0];
      throw fail('PHONE_AMBIGUOUS', `Several phones: name one with --phone (${rows.map(row => row.name).join(', ')})`, 409);
    }
    const found = rows.filter(row => row.id === wanted || row.name.toLowerCase() === String(wanted).toLowerCase());
    if (!found.length) throw fail('PHONE_NOT_FOUND', `There is no phone called ${clean(wanted, 60)}. Phones: ${rows.map(row => row.name).join(', ')}`, 404);
    if (found.length > 1) throw fail('PHONE_AMBIGUOUS', 'Several phones have that name', 409);
    return found[0];
  }
  const phones = () => ({ phones: phoneRows().map(row => ({ id: row.id, name: row.name, app_version: row.app_version, changes_allowed: row.allow_changes, reported_at: new Date(row.at).toISOString() })) });

  // Asks the phone for a new snapshot; true when it answered within `refreshWaitMs`.
  async function refresh(phone) {
    const waiters = snapshotWaiters.get(phone) || new Set();
    snapshotWaiters.set(phone, waiters);
    let wake;
    const answered = new Promise(resolve => {
      const timer = setTimeout(() => { waiters.delete(wake); resolve(false); }, refreshWaitMs);
      wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(true); };
      waiters.add(wake);
    });
    emit();
    return answered;
  }

  // ---- Reading ----
  function shape(entry, row) {
    const out = { id: entry.id, title: entry.title, type: entry.type, level: catalog.levelText(entry), home: entry.home, description: entry.description || '' };
    if (entry.values) out.values = entry.values;
    if (entry.min !== undefined) Object.assign(out, { min: entry.min, max: entry.max, step: entry.step });
    out.changeable = entry.type !== 'info' && entry.level !== 'page';
    const reported = entry.home === 'phone' ? row.values[entry.id] : undefined;
    if (entry.home === 'engine') {
      try { out.value = sources.read(entry.id, row.id); } catch { out.error = 'UNREADABLE'; }
    } else if (reported) {
      out.value = reported.value;
      if (reported.needs) { out.needs = reported.needs; out.needs_text = needsWords(reported.needs); }
    }
    if (entry.type === 'info' || entry.level === 'page') out.how = entry.level === 'page' && entry.type !== 'info' ? 'on the phone' : 'shown only';
    if (!row.allow_changes) out.changeable = false;
    return out;
  }
  async function view(wanted, { q = null, id = null } = {}) {
    let row = findPhone(wanted);
    const answered = await refresh(row.id);
    row = findPhone(row.id);
    const head = { phone: row.name, phone_id: row.id, answered, reported_at: new Date(row.at).toISOString(), changes_allowed: row.allow_changes };
    if (id) {
      const entry = entryOf(id);
      return { ...head, setting: shape(entry, row) };
    }
    const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const settings = catalog.SETTINGS
      // A setting the phone never reported (an older app) is not there.
      .filter(entry => entry.home === 'engine' || row.values[entry.id])
      .filter(entry => terms.every(term => `${entry.id} ${entry.title} ${entry.description || ''}`.toLowerCase().includes(term)))
      .map(entry => shape(entry, row));
    return { ...head, settings };
  }
  function entryOf(id) {
    const entry = catalog.findSetting(id);
    if (!entry) throw fail('SETTING_NOT_FOUND', `There is no phone setting ${clean(id, 80)}; see tcli phone config list`, 404);
    return entry;
  }

  // ---- Changing ----
  function onlyOnPhone(entry) {
    if (entry.type === 'info' || entry.level === 'page') throw fail('PAGE_ONLY', `${entry.title} is changed on the phone only${entry.description ? `: ${entry.description}` : ''}`, 403);
  }
  // Queues one change for the phone and waits for its result.
  async function deliver(item, meta) {
    sweep();
    if (pending.size >= MAX_PENDING) throw fail('TOO_MANY_CHANGES', 'Too many changes wait for the phone', 429);
    const record = agent().record({ ...meta.record, result: 'waiting for the phone', undoable: false });
    const created = now();
    const change = { id: `pc_${crypto.randomBytes(6).toString('hex')}`, phone: item.phone, setting: item.setting, value: item.value, level: meta.level, change_id: record.id, expires_at: created + ttlMs, taken: false };
    const answer = new Promise(resolve => {
      const timer = setTimeout(() => resolve(null), waitMs);
      change.wake = result => { clearTimeout(timer); resolve(result); };
    });
    pending.set(change.id, change);
    const expiry = setTimeout(sweep, ttlMs + 10);
    if (expiry.unref) expiry.unref();
    emit();
    const result = await answer;
    change.wake = () => {};
    if (result === null) {
      return { changed: false, pending: true, id: item.setting, phone: item.phoneName, change_id: record.id, expires_at: new Date(change.expires_at).toISOString() };
    }
    if (!result.ok) {
      if (result.needs) throw fail('NEEDS_PHONE', `${item.phoneName} needs you: ${needsWords(result.needs)}. Nothing was changed`, 409, { needs: result.needs });
      throw fail(result.code === 'expired' ? 'PHONE_NO_ANSWER' : result.code === 'changes-off' ? 'PHONE_CHANGES_OFF' : 'PHONE_REFUSED', result.code === 'changes-off' ? `Changes by agents are off on ${item.phoneName}` : `${item.phoneName} did not apply it (${result.code})`, 409);
    }
    return { changed: true, id: item.setting, phone: item.phoneName, old: item.old, value: result.value, change_id: record.id, undoable: meta.level === 'normal' && item.entry.type !== 'list' };
  }

  // Applies the engine's own setting at once (its service, the same as the page).
  function applyEngine(item, meta) {
    sources.write(item.setting, item.phone, item.value);
    const after = sources.read(item.setting, item.phone);
    const record = agent().record({ ...meta.record, result: 'applied', new: after, new_text: agent().words(after), undoable: meta.level === 'normal' && item.entry.type !== 'list' });
    return { changed: true, id: item.setting, phone: item.phoneName, old: item.old, value: after, change_id: record.id, undoable: record.undoable };
  }

  async function change(caller, row, entry, value, { undoOf = null } = {}) {
    onlyOnPhone(entry);
    if (!row.allow_changes) throw fail('PHONE_CHANGES_OFF', `Changes by agents are off on ${row.name} (App settings, "Let T-Agent agents change settings")`, 403);
    let old;
    if (entry.home === 'engine') old = sources.read(entry.id, row.id);
    else old = row.values[entry.id] && row.values[entry.id].value;
    if (old === undefined) throw fail('SETTING_NOT_REPORTED', `${row.name} has not reported this setting; update the app on the phone`, 409);
    if (same(old, value)) return { changed: false, id: entry.id, phone: row.name, value: old };
    const needs = row.values[entry.id] && row.values[entry.id].needs;
    if (needs && value === true) throw fail('NEEDS_PHONE', `${row.name} needs you: ${needsWords(needs)}. Nothing was changed`, 409, { needs });
    const level = catalog.levelOf(entry, old, value);
    const item = { phone: row.id, phoneName: row.name, setting: entry.id, entry, value, old };
    const meta = {
      level,
      record: {
        kind: 'phone', setting: entry.id, title: entry.title, phone: row.name, phone_id: row.id, engine: null, ...(caller ? agent().who(caller) : { session: '' }),
        level, old_text: agent().words(old), new_text: agent().words(value), old, new: value, ...(undoOf ? { undo_of: undoOf } : {}),
      },
    };
    const run = async (extra = {}) => {
      meta.record = { ...meta.record, ...extra };
      const result = entry.home === 'engine' ? applyEngine(item, meta) : await deliver(item, meta);
      if (undoOf && result.changed) agent().update(undoOf, { undone_at: new Date(now()).toISOString(), undoable: false });
      return result;
    };
    if (level !== 'confirm' || !caller) return run();
    return {
      request: agent().ask(caller, {
        what: 'change', title: entry.title, old_text: meta.record.old_text, new_text: meta.record.new_text, engine_label: row.name,
        stillValid: async () => same(entry.home === 'engine' ? sources.read(entry.id, row.id) : (findPhone(row.id).values[entry.id] || {}).value, old),
        run: async extra => {
          const result = await run(extra);
          if (result.pending) throw fail('PHONE_NO_ANSWER', `${row.name} has not answered. The change waits until ${result.expires_at.slice(11, 16)} UTC and is then dropped`, 504);
          return result;
        },
        refused: (result, extra) => agent().record({ ...meta.record, result, undoable: false, ...extra }),
      }),
    };
  }

  async function set(caller, id, given, { phone = null } = {}) {
    const entry = entryOf(id);
    onlyOnPhone(entry);
    const row = await current(phone);
    return change(caller, row, entry, parseValue(entry, given));
  }
  async function current(phone) {
    const row = findPhone(phone);
    await refresh(row.id);
    return findPhone(row.id);
  }
  // add and rm of a list setting.
  async function edit(caller, action, id, item, { phone = null } = {}) {
    const entry = entryOf(id);
    if (entry.type !== 'list') throw fail('NOT_A_LIST', `${entry.title} is not a list: use set`);
    const text = checkItem(entry, item);
    const row = await current(phone);
    const old = entry.home === 'engine' ? sources.read(entry.id, row.id) : (row.values[entry.id] || {}).value;
    if (!Array.isArray(old)) throw fail('SETTING_NOT_REPORTED', `${row.name} has not reported this setting`, 409);
    const next = (action === 'add' ? [...new Set([...old, text])] : old.filter(value => value !== text)).sort();
    if (action === 'rm' && !old.includes(text)) return { changed: false, id: entry.id, phone: row.name, value: old };
    return change(caller, row, entry, next);
  }
  // Undo of a recorded change (services/agent-settings.js hands the ones of kind `phone` here).
  async function undo(caller, found) {
    const entry = entryOf(found.setting);
    const row = await current(found.phone_id);
    const value = entry.home === 'engine' ? sources.read(entry.id, row.id) : (row.values[entry.id] || {}).value;
    if (!same(value, found.new)) throw fail('CHANGED_SINCE', `${entry.title} was changed again since: it is ${agent().words(value)} now. Nothing was undone`, 409);
    return change(caller, row, entry, found.old, { undoOf: found.id });
  }

  return { saveSnapshot, takeChanges, saveResults, phones, view, set, edit, undo, sweep, findPhone };
}

let shared = null;
function getPhoneConfig() {
  if (!shared) shared = createPhoneConfig({ db: require('../db') });
  return shared;
}

module.exports = { KEY, PhoneConfigError, createPhoneConfig, getPhoneConfig, engineSources, parseValue, CHANGE_TTL_MS };
