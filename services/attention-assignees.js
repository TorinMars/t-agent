'use strict';
// The assignees of T-Attention (docs/design/attention-assignees.md): named pointers to agent sessions, the same on every engine and device.
//
//   Stored  system_state `attention_assignees_v1` = { assignees: { <id>: { name, short, session, tags, order, at, by } | { deleted, at, by } } }
//           (shared; settings sync group `attention-assignees`). `session` is { instance, task, terminal } (lib/map-session-link.js sessionRefOf).
//   Merge   per assignee: the later `at` wins (a tie: the greater `by`), so changes of different assignees on two devices are both kept. A removed
//           assignee stays as a tombstone, so an older copy does not bring it back. A null from a peer changes nothing. It is not a core group: it
//           is written on any engine and merged, like the agent reports.
const crypto = require('node:crypto');
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');
const { sessionRefOf } = require('../lib/map-session-link');
const { TEXT_MAX } = require('../lib/assignee-command');

const KEY = 'attention_assignees_v1';
const GROUP = 'attention-assignees';
const LIMITS = Object.freeze({ assignees: 12, name: 24, short: 4, tags: 8, tag: 12, text: TEXT_MAX });
const ID = /^as_[0-9a-f]{8}$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const MAX_ENTRIES = 500;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const fault = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const invalid = message => fault('VALIDATION_FAILED', message);
const length = value => Array.from(value).length;

function lineOf(value, name, max) {
  if (typeof value !== 'string') throw invalid(`${name} must be text`);
  const out = value.trim();
  if (CONTROL.test(out)) throw invalid(`${name} must be one line`);
  if (!out || length(out) > max) throw invalid(`${name} is 1 to ${max} characters`);
  return out;
}
function tagsOf(value) {
  if (!Array.isArray(value)) throw invalid('tags must be a list');
  if (value.length > LIMITS.tags) throw invalid(`At most ${LIMITS.tags} tags`);
  const tags = value.map(tag => lineOf(tag, 'A tag', LIMITS.tag));
  if (new Set(tags.map(tag => tag.toLowerCase())).size !== tags.length) throw invalid('Each tag only once');
  return tags;
}
// What the button shows when nothing is given.
function defaultShort(name) {
  if (/^[A-Za-z0-9]/.test(name)) return Array.from(name.replace(/\s+/g, '')).slice(0, 3).join('').toUpperCase();
  return Array.from(name).slice(0, 2).join('').trim();
}
function sessionOf(value) {
  const ref = sessionRefOf(value);
  if (!ref) throw invalid('session names an agent session: { instance, task, terminal }');
  return ref;
}

// ---- The stored value ----
function cleanEntry(value) {
  if (!isPlainObject(value) || !Number.isSafeInteger(value.at) || value.at < 0) return null;
  const by = typeof value.by === 'string' && INSTANCE_ID.test(value.by) ? value.by : '';
  if (value.deleted === true) return { deleted: true, at: value.at, by };
  try {
    return {
      name: lineOf(value.name, 'name', LIMITS.name), short: lineOf(value.short, 'short', LIMITS.short), session: sessionOf(value.session),
      tags: tagsOf(value.tags), order: Number.isFinite(value.order) ? value.order : 0, at: value.at, by,
    };
  } catch { return null; }
}
function validValue(value) {
  if (!isPlainObject(value) || !isPlainObject(value.assignees)) return null;
  const entries = Object.entries(value.assignees);
  if (entries.length > MAX_ENTRIES) return null;
  const assignees = {};
  for (const [id, raw] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const entry = cleanEntry(raw);
    if (!ID.test(id) || !entry) return null;
    assignees[id] = entry;
  }
  return { assignees };
}
const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && String(a.by) > String(b.by));
function merge(a, b) {
  const assignees = { ...((a && a.assignees) || {}) };
  for (const [id, entry] of Object.entries((b && b.assignees) || {})) if (newer(entry, assignees[id])) assignees[id] = entry;
  return validValue({ assignees });
}

const listeners = new Set();
const announce = () => { for (const listener of [...listeners]) { try { listener({ kind: 'assignees' }); } catch { /* the listener's own failure */ } } };
const onChange = listener => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const readValue = db => validValue(readState(db, KEY));

// ---- The settings sync group (services/settings-sync.js) ----
const exportForSync = ({ db }) => readValue(db);
function importFromSync({ db }, owner, value) {
  if (value === null) return;
  const incoming = validValue(value);
  if (!incoming) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  const before = readValue(db);
  const merged = merge(before, incoming);
  writeState(db, KEY, merged);
  if (JSON.stringify(before) !== JSON.stringify(merged)) announce();
}
function aheadOfSync({ db }, owner, value) {
  const incoming = validValue(value);
  const mine = readValue(db);
  if (!incoming || !mine) return false;
  return Object.entries(mine.assignees).some(([id, entry]) => newer(entry, incoming.assignees[id]) && JSON.stringify(entry) !== JSON.stringify(incoming.assignees[id]));
}

function selfId(db) {
  try {
    const row = db.prepare("SELECT value FROM engine_identity WHERE key = 'instance_id'").get();
    return row && INSTANCE_ID.test(row.value) ? row.value : '';
  } catch { return ''; }
}

function createAttentionAssignees({ db, identity = () => ({ instance_id: selfId(db) }), now = Date.now, randomId = () => `as_${crypto.randomBytes(4).toString('hex')}` } = {}) {
  const me = () => { try { return identity().instance_id || ''; } catch { return ''; } };
  const entries = () => (readValue(db) || { assignees: {} }).assignees;
  const view = (id, entry) => ({ id, name: entry.name, short: entry.short, session: { ...entry.session }, tags: [...entry.tags], order: entry.order });
  const live = () => Object.entries(entries()).filter(([, entry]) => !entry.deleted)
    .sort(([a, x], [b, y]) => x.order - y.order || (a < b ? -1 : 1)).map(([id, entry]) => view(id, entry));
  const notFound = () => fault('ASSIGNEE_NOT_FOUND', 'No such assignee', 404);
  const get = id => live().find(entry => entry.id === id) || null;
  const need = id => get(id) || (() => { throw notFound(); })();
  function save(changes) {
    const all = { ...entries() };
    for (const [id, entry] of Object.entries(changes)) all[id] = { ...entry, at: Math.max(now(), all[id] ? all[id].at + 1 : 0), by: me() };
    writeState(db, KEY, validValue({ assignees: all }));
    settingChanged(GROUP);
    announce();
  }
  const taken = (name, except) => live().some(entry => entry.id !== except && entry.name.toLowerCase() === name.toLowerCase());
  const nameTaken = () => fault('NAME_TAKEN', 'Another assignee has that name', 409);
  const object = body => { if (!isPlainObject(body)) throw invalid('The request body must be a JSON object'); return body; };

  function add(body) {
    const given = object(body);
    const name = lineOf(given.name, 'name', LIMITS.name);
    const short = given.short === undefined || given.short === null || given.short === '' ? defaultShort(name) : lineOf(given.short, 'short', LIMITS.short);
    const session = sessionOf(given.session);
    const tags = given.tags === undefined || given.tags === null ? [] : tagsOf(given.tags);
    const list = live();
    if (taken(name, null)) throw nameTaken();
    if (list.length >= LIMITS.assignees) throw fault('TOO_MANY', `At most ${LIMITS.assignees} assignees`, 409);
    const id = randomId();
    save({ [id]: { name, short, session, tags, order: list.length ? list[list.length - 1].order + 1 : 1 } });
    return need(id);
  }
  function update(id, body) {
    const current = need(id);
    const given = object(body);
    const next = { name: current.name, short: current.short, session: current.session, tags: current.tags, order: current.order };
    if (given.name !== undefined) {
      next.name = lineOf(given.name, 'name', LIMITS.name);
      if (next.name.toLowerCase() !== current.name.toLowerCase() && taken(next.name, id)) throw nameTaken();
    }
    if (given.short !== undefined) next.short = given.short === null || given.short === '' ? defaultShort(next.name) : lineOf(given.short, 'short', LIMITS.short);
    if (given.session !== undefined) next.session = sessionOf(given.session);
    if (given.tags !== undefined) next.tags = tagsOf(given.tags === null ? [] : given.tags);
    if (given.order !== undefined) {
      if (!Number.isFinite(given.order)) throw invalid('order must be a number');
      next.order = given.order;
    }
    save({ [id]: next });
    return need(id);
  }
  function remove(id) {
    need(id);
    save({ [id]: { deleted: true } });
  }
  // The given ids come first, in that order; the others follow.
  function order(body) {
    const ids = isPlainObject(body) && Array.isArray(body.ids) ? body.ids : null;
    if (!ids || !ids.every(id => typeof id === 'string') || new Set(ids).size !== ids.length) throw invalid('ids is a list of assignee ids, each once');
    const list = live();
    const byId = new Map(list.map(entry => [entry.id, entry]));
    if (!ids.every(id => byId.has(id))) throw notFound();
    const sorted = [...ids.map(id => byId.get(id)), ...list.filter(entry => !ids.includes(entry.id))];
    const changes = {};
    sorted.forEach((entry, index) => {
      const { id, ...rest } = entry;
      if (rest.order !== index + 1) changes[id] = { ...rest, order: index + 1 };
    });
    if (Object.keys(changes).length) save(changes);
    return live();
  }
  return { list: live, get, need, add, update, remove, order, onChange, limits: LIMITS };
}

let shared = null;
function getAttentionAssignees() {
  if (!shared) shared = createAttentionAssignees({ db: require('../db') });
  return shared;
}

module.exports = { createAttentionAssignees, getAttentionAssignees, exportForSync, importFromSync, aheadOfSync, validValue, merge, defaultShort, KEY, GROUP, LIMITS };
