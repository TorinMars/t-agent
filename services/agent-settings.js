'use strict';
// What `tcli settings`, `tcli app`, `tcli system` and `tcli task` do ("tcli settings" in docs/design/agent-settings.md). Every read and write of a setting
// (lib/settings-registry.js) is a request to the page's own route, run in this process by `app` (the page's routers, mounted as server.js mounts them), so
// validation, settings sync, events to open pages and side effects are the page's. A core setting of a marked main engine goes to it as from the page
// (services/main-engine.js `forward`); a device setting of a linked engine goes through the page's own /device-settings proxy and its allowlist.
//
// Levels are enforced here: 'page' is refused, 'confirm' is kept as a request (memory only) until the signed-in person answers it on a page
// (routes/tcli-settings.js, /api/agent-changes/requests/:id/answer; no terminal token, attention token or engine link reaches that route), or on the page
// of a linked engine, whose server hands the answer on (routes/setting-requests.js, "Answering from a linked engine"). 'normal' is
// applied at once. Every change is recorded in system_state `agent_changes_v1` (device scope: what the sessions of this engine did; newest first, at
// most 200). Secrets are never read (the registry answers 'set' / 'not set'), so they are never in an answer, an error or the record.
const crypto = require('node:crypto');
const registryModule = require('../lib/settings-registry');

const KEY = 'agent_changes_v1';
const MAX_CHANGES = 200;
const MAX_SHOWN = 2000; // characters of a value as words
const MAX_RAW = 16 * 1024; // a bigger old value is not kept, so the change cannot be undone
const LONG = 120; // a value over this, or of several lines, is shown whole under the question instead of inside its sentence
const MAX_DIFF_CELLS = 4_000_000;
const TTL_MS = 5 * 60_000;
const IDLE_MS = 45_000; // a command that stopped asking (its session ended) takes its request with it
const DONE_TTL_MS = 10 * 60_000;
const MAX_OPEN = 20;
const MAX_OPEN_PER_SESSION = 3;
const SWEEP_MS = 5000;

class AgentSettingsError extends Error {
  constructor(code, message, statusCode = 400, extra = {}) { super(message); this.code = code; this.statusCode = statusCode; this.extra = extra; }
}
const fail = (code, message, status, extra) => new AgentSettingsError(code, message, status, extra);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const CODE = /^[A-Z0-9_]{1,64}$/;

// A value as the person reads it on the card, in the record and in the CLI.
function words(value) {
  if (value === true) return 'On';
  if (value === false) return 'Off';
  if (value === null || value === undefined || value === '') return 'not set';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}… (${text.length} characters)` : text;
}

// What a change of a long value does, never cut: the lines of both, "-" removed and "+" added. Very long ones are given one after the other, both whole.
const plain = value => (value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const isLong = value => { const text = typeof value === 'string' ? value : JSON.stringify(value ?? ''); return text.length > LONG || text.includes('\n'); };
function changeDetail(old, next) {
  const before = plain(old);
  const after = plain(next);
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  if ((a.length + 1) * (b.length + 1) > MAX_DIFF_CELLS) return [...a.map(line => `- ${line}`), ...b.map(line => `+ ${line}`)].join('\n');
  const width = b.length + 1;
  const same_ = new Uint32Array((a.length + 1) * width); // the length of the longest common run of lines from (i, j) on
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) {
    same_[i * width + j] = a[i] === b[j] ? same_[(i + 1) * width + j + 1] + 1 : Math.max(same_[(i + 1) * width + j], same_[i * width + j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push(`  ${a[i]}`); i += 1; j += 1; }
    else if (i < a.length && (j >= b.length || same_[(i + 1) * width + j] >= same_[i * width + j + 1])) { out.push(`- ${a[i]}`); i += 1; }
    else { out.push(`+ ${b[j]}`); j += 1; }
  }
  return out.join('\n');
}

function createAgentSettings({
  db,
  app, // () => the express app of the page's routers
  dispatch = (...args) => require('../routes/main-settings').dispatch(...args),
  registry = registryModule,
  mainTable = require('../lib/main-settings-routes'),
  mainEngine = () => require('./main-engine').getMainEngine(),
  syncEnabled = () => require('./settings-sync').syncEnabled(),
  rule = () => require('./engine-exec-rule').createEngineExecRule(),
  notify = () => require('../routes/terminal').notifyActivity(),
  describe = context => require('./browser-sessions').describeSession(context),
  terminal = () => require('../routes/terminal'),
  selfName = () => require('./engine-name').engineNameState(db).name,
  linkedAnswers = () => require('./linked-answers').enabledNow(),
  phoneConfig = () => require('./phone-config').getPhoneConfig(),
  now = Date.now,
  ttlMs = TTL_MS,
  idleMs = IDLE_MS,
  setTimer = setInterval,
  clearTimer = clearInterval,
} = {}) {
  if (!db) throw new Error('createAgentSettings needs db');
  const requests = new Map(); // id -> record
  let sweeper = null;

  // ---- One call of a page route ----
  async function call(method, path, body, { serverId = null, query = '' } = {}) {
    let answer;
    const entry = serverId === null ? mainTable.find(method, path) : null;
    let main = null;
    if (entry && syncEnabled()) {
      try {
        const service = mainEngine();
        const mark = service.mark();
        if (mark && mark.instance_id !== service.selfId() && (method === 'GET' || mainTable.isCoreWrite(method, path, body))) main = service;
      } catch { /* without the service the call stays here, as on the page */ }
    }
    if (main) {
      try { answer = await main.forward({ method, path, query: mainTable.queryFor(entry, query), body: mainTable.bodyFor(entry, body) }); }
      catch (error) { throw fail(CODE.test(error.message || '') ? error.message : 'MAIN_ENGINE_FAILED', 'The main engine, which holds this setting, could not be asked', error.statusCode || 502); }
    } else {
      const target = serverId === null ? path : `/device-settings/${serverId}${path}`;
      answer = await dispatch(app(), { method, path: target, body, query });
    }
    if (answer.status >= 400) {
      const given = answer.body && typeof answer.body === 'object' ? answer.body : {};
      const code = CODE.test(given.error || '') ? given.error : CODE.test(given.code || '') ? given.code : 'CHANGE_FAILED';
      const text = typeof given.message === 'string' ? given.message : typeof given.error === 'string' && !CODE.test(given.error) ? given.error : `T-Agent refused it (${code})`;
      throw fail(code, text.slice(0, 400), answer.status);
    }
    return answer.body;
  }

  // ---- The linked engines ----
  // The device named by --engine, or null for this one.
  async function target(engine) {
    if (engine === undefined || engine === null || engine === '') return null;
    const wanted = String(engine).trim().toLowerCase();
    let own = '';
    try { own = String(selfName() || ''); } catch { own = ''; }
    if (own && own.toLowerCase() === wanted) return null;
    const { devices = [] } = (await call('GET', '/device-settings/devices')) || {};
    const found = devices.filter(device => String(device.name || '').toLowerCase() === wanted);
    if (!found.length) throw fail('ENGINE_NOT_FOUND', `There is no linked engine called ${String(engine).slice(0, 60)}. Linked: ${devices.map(device => device.name).join(', ') || 'none'}`, 404);
    if (found.length > 1) throw fail('ENGINE_AMBIGUOUS', 'Several linked engines have that name', 409);
    const device = found[0];
    if (!device.online) throw fail('ENGINE_OFFLINE', `${device.name} is offline. Try again when it is back online`, 502);
    if (device.supported === false) throw fail('ENGINE_NEEDS_UPDATE', `${device.name} runs an older version that cannot be changed from here. Update it first`, 501);
    return device;
  }
  function mayManage() {
    const answer = rule().thisEngineMayManage();
    if (!answer.allowed) throw fail('NOT_MAIN_ENGINE', `Only a session of the main engine (${(answer.main && answer.main.name) || 'another engine'}) changes other engines`, 403);
  }

  // ---- Reading ----
  const groupOf = entry => entry.group || '';
  function shape(entry) {
    const out = {
      id: entry.id, title: entry.title, group: groupOf(entry), scope: entry.scope, type: entry.type, level: registry.levelText(entry),
      description: entry.description || '',
    };
    if (entry.values) out.values = entry.values;
    if (entry.default !== undefined) out.default = entry.default;
    if (entry.where) out.where = entry.where;
    return out;
  }
  async function readEntry(entry, device, cache) {
    if (!entry.read) return {};
    const key = entry.read.path;
    if (!cache.has(key)) cache.set(key, call('GET', key, undefined, { serverId: device && device.id }));
    try { return { value: entry.read.pick(await cache.get(key)) }; }
    catch (error) { return { error: error.code || 'UNREADABLE' }; }
  }
  const forEngine = (entry, device) => !device || entry.device;
  async function list({ group = null, q = null, engine = null } = {}) {
    const device = await target(engine);
    const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const chosen = registry.SETTINGS.filter(entry => forEngine(entry, device) && (!group || groupOf(entry) === group)
      && terms.every(term => `${entry.id} ${entry.title} ${entry.description || ''} ${groupOf(entry)}`.toLowerCase().includes(term)));
    const cache = new Map();
    const items = await Promise.all(chosen.map(async entry => ({ ...shape(entry), ...(await readEntry(entry, device, cache)) })));
    return { engine: device ? device.name : null, settings: items };
  }
  function entryOf(id) {
    const entry = registry.findSetting(id);
    if (!entry) throw fail('SETTING_NOT_FOUND', `There is no setting ${String(id).slice(0, 80)}; see tcli settings list`, 404);
    return entry;
  }
  function onEngine(entry, device) {
    if (!device || entry.device) return;
    if (entry.scope === 'shared') throw fail('SETTING_SHARED', 'This setting is shared by all engines: leave --engine out', 400);
    throw fail('SETTING_LOCAL_ONLY', `${entry.title} of another engine is changed on that engine's own page`, 400);
  }
  async function get(id, { engine = null } = {}) {
    const entry = entryOf(id);
    const device = await target(engine);
    onEngine(entry, device);
    return { ...shape(entry), engine: device ? device.name : null, ...(await readEntry(entry, device, new Map())) };
  }

  // ---- The record ----
  function changes() {
    let row = null;
    try { row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY); } catch { return []; }
    try { const value = JSON.parse(row.value); return Array.isArray(value.changes) ? value.changes : []; } catch { return []; }
  }
  function writeChanges(list_) {
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify({ changes: list_.slice(0, MAX_CHANGES) }));
  }
  function record(change) {
    const item = { id: `ch_${crypto.randomBytes(6).toString('hex')}`, at: new Date(now()).toISOString(), ...change };
    writeChanges([item, ...changes()]);
    return item;
  }
  // How a recorded operation ended.
  function outcome(id, result) { writeChanges(changes().map(item => (item.id === id ? { ...item, result } : item))); }
  function markUndone(id) {
    writeChanges(changes().map(item => (item.id === id ? { ...item, undone_at: new Date(now()).toISOString(), undoable: false } : item)));
  }
  // What a change that waited for a phone turned out to be.
  function update(id, fields) { writeChanges(changes().map(item => (item.id === id ? { ...item, ...fields } : item))); }
  // As a command or the page gets it: the raw values stay on the server.
  // A change for a phone that was never answered is over after 10 minutes (a restart drops the waiting ones).
  const stale = item => item.kind === 'phone' && item.result === 'waiting for the phone' && now() - Date.parse(item.at) > 10 * 60_000;
  const publicChange = ({ old, new: next, server_id: serverId, ...item }) => ({ ...item, ...(stale(item) ? { result: 'expired' } : {}), undoable: Boolean(item.undoable && !item.undone_at) });
  const history = ({ limit = 50 } = {}) => ({ changes: changes().slice(0, Math.max(1, Math.min(MAX_CHANGES, Number(limit) || 50))).map(publicChange) });

  function labels(caller) {
    let found = null;
    try { found = describe(caller); } catch { found = null; }
    return { name: (found && found.name) || caller.terminal_id, task_title: (found && found.task_title) || '', agent: (found && found.agent) || null };
  }
  const who = caller => ({ task_id: Number(caller.task_id), terminal_id: String(caller.terminal_id), session: labels(caller).name });

  // ---- Changing a setting ----
  const valueOf = (entry, answer, next) => {
    const value = entry.read.pick(answer);
    // Only the keys that are changed of a map.
    return entry.type === 'map' ? Object.fromEntries(Object.keys(next).map(key => [key, value[key]])) : value;
  };
  async function readNow(entry, device) {
    const answer = await call('GET', entry.read.path, undefined, { serverId: device && device.id });
    return answer;
  }
  async function apply(entry, value, device, meta) {
    const answer = await readNow(entry, device);
    const old = valueOf(entry, answer, value);
    for (const write of entry.write(value, answer)) await call(write.method, write.path, write.body, { serverId: device && device.id });
    const after = valueOf(entry, await readNow(entry, device), value);
    const raw = JSON.stringify([old, after]);
    const change = record({
      kind: 'setting', setting: entry.id, title: entry.title, engine: device ? device.name : null, server_id: device ? device.id : null, ...meta.who,
      level: meta.level, result: 'applied', old_text: words(old), new_text: words(after),
      ...(raw.length <= MAX_RAW ? { old, new: after } : {}),
      undoable: meta.level === 'normal' && raw.length <= MAX_RAW && entry.type !== 'map' && old !== undefined && old !== null,
      ...(meta.undo_of ? { undo_of: meta.undo_of } : {}),
      ...(meta.answered_on ? { answered_on: meta.answered_on } : {}),
    });
    if (meta.undo_of) markUndone(meta.undo_of);
    return { changed: true, id: entry.id, old, value: after, change_id: change.id, undoable: change.undoable };
  }

  // { changed } at once, or { request } that waits for the person.
  async function change(caller, entry, value, device, extra = {}) {
    const answer = await readNow(entry, device);
    const old = valueOf(entry, answer, value);
    if (same(old, value)) return { changed: false, id: entry.id, value: old };
    if (entry.managesOthers && entry.managesOthers(value, answer)) mayManage();
    const level = registry.levelOf(entry, old, value);
    if (level === 'page') throw pageOnlyError(entry);
    const meta = { who: who(caller), level, ...extra };
    if (level !== 'confirm') return apply(entry, value, device, meta);
    return {
      request: ask(caller, {
        what: 'change', title: entry.title,
        ...(isLong(old) || isLong(value) ? { detail: changeDetail(old, value) } : { old_text: words(old), new_text: words(value) }),
        engine_label: device ? device.name : '',
        stillValid: async () => same(valueOf(entry, await readNow(entry, device), value), old),
        run: extra => apply(entry, value, device, { ...meta, ...extra }),
        refused: (result, extra) => record({ kind: 'setting', setting: entry.id, title: entry.title, engine: device ? device.name : null, ...meta.who, level, result, old_text: words(old), new_text: words(value), undoable: false, ...extra }),
      }),
    };
  }
  const pageOnlyError = entry => fail('PAGE_ONLY', `${entry.title} is changed on the page only: ${entry.where || 'Settings'}`, 403, { where: entry.where || 'Settings' });

  async function setValue(caller, id, given, { json = false, engine = null } = {}) {
    const entry = entryOf(id);
    if (entry.level === 'page') throw pageOnlyError(entry);
    const device = await target(engine);
    onEngine(entry, device);
    if (device) mayManage();
    const value = registry.parseValue(entry, given, { json });
    return change(caller, entry, value, device);
  }

  async function undo(caller, changeId = null) {
    const found = changes().find(item => (changeId ? item.id === changeId : item.undoable && !item.undone_at));
    if (!found) throw fail('CHANGE_NOT_FOUND', changeId ? 'There is no change with that id' : 'There is nothing to undo', 404);
    if (!found.undoable || found.undone_at) throw fail('NOT_UNDOABLE', found.undone_at ? 'This change was undone already' : 'This change cannot be undone', 409);
    // A setting of the Android app (services/phone-config.js, "Phone settings" in docs/design/phone-settings.md).
    if (found.kind === 'phone') return phoneConfig().undo(caller, found);
    const entry = entryOf(found.setting);
    const device = found.engine ? await target(found.engine) : null;
    if (caller && device) mayManage();
    const current = valueOf(entry, await readNow(entry, device), found.new);
    if (!same(current, found.new)) throw fail('CHANGED_SINCE', `${entry.title} was changed again since: it is ${words(current)} now. Nothing was undone`, 409);
    if (!caller) return apply(entry, found.old, device, { who: { session: '' }, level: 'normal', undo_of: found.id }); // the person, on the page
    return change(caller, entry, found.old, device, { undo_of: found.id });
  }

  // ---- Requests that wait for the person ----
  const open = () => [...requests.values()].filter(item => item.state === 'waiting');
  function announce() { try { notify(); } catch { /* the page update is best effort */ } }
  const view = item => ({
    id: item.id, state: item.state, title: item.title, what: item.what, old_text: item.old_text, new_text: item.new_text, engine_label: item.engine_label,
    expires_at: item.expires_at, ...(item.result ? { result: item.result } : {}), ...(item.error ? { error: item.error, message: item.message } : {}),
  });
  function ask(caller, { what, title, old_text = '', new_text = '', detail = '', engine_label = '', stillValid = null, run, refused = null }) {
    sweep();
    const mine = open().filter(item => item.task_id === Number(caller.task_id) && item.terminal_id === String(caller.terminal_id));
    if (mine.length >= MAX_OPEN_PER_SESSION || open().length >= MAX_OPEN) throw fail('TOO_MANY_REQUESTS', 'Too many requests wait for the person already: wait for their answer', 429);
    const at = now();
    const item = {
      id: `sr_${crypto.randomBytes(8).toString('hex')}`, state: 'waiting', what, title, old_text, new_text, detail, engine_label,
      task_id: Number(caller.task_id), terminal_id: String(caller.terminal_id), session: labels(caller), created_at: at, expires_at: at + ttlMs, seen_at: at,
      stillValid, run, refused, waiters: new Set(),
    };
    requests.set(item.id, item);
    if (!sweeper) { sweeper = setTimer(sweep, SWEEP_MS); if (sweeper && sweeper.unref) sweeper.unref(); }
    announce();
    return view(item);
  }
  // `extra`: what the record says besides (the linked engine the answer was given on).
  function end(item, state, more = {}, extra = {}) {
    Object.assign(item, { state, ended_at: now() }, more);
    if (['denied', 'expired', 'cancelled', 'stale'].includes(state) && item.refused) { try { item.refused(state, extra); } catch { /* the record is best effort */ } }
    item.run = item.stillValid = item.refused = null;
    for (const wake of [...item.waiters]) wake();
    announce();
  }
  const alive = item => {
    try { return require('../lib/terminal-relay-auth').terminalExists(db, item.task_id, item.terminal_id); } catch { return false; }
  };
  function sweep() {
    const at = now();
    for (const item of requests.values()) {
      if (item.state !== 'waiting') { if (item.ended_at && at - item.ended_at > DONE_TTL_MS) requests.delete(item.id); continue; }
      if (at >= item.expires_at) end(item, 'expired');
      else if ((!item.waiters.size && at - item.seen_at > idleMs) || !alive(item)) end(item, 'cancelled');
    }
    if (!requests.size && sweeper) { clearTimer(sweeper); sweeper = null; }
  }
  function terminalEnded({ task_id: taskId, terminal_id: terminalId }) {
    for (const item of open()) if (item.task_id === Number(taskId) && item.terminal_id === String(terminalId)) end(item, 'cancelled');
  }
  // The open requests of the given tasks, as a page draws them.
  function pending(taskIds) {
    sweep();
    const wanted = new Set((taskIds || []).map(Number));
    // Whether the page of a linked engine may answer now (it also needs this engine's capability, routes/engine-v1.js).
    let linked = false;
    try { linked = linkedAnswers() === true; } catch { linked = false; }
    return open().filter(item => wanted.has(item.task_id)).map(item => ({
      id: item.id, kind: 'setting', what: item.what, task_id: String(item.task_id), terminal_id: item.terminal_id, session: item.session,
      title: item.title, old_text: item.old_text, new_text: item.new_text, detail: item.detail, engine_label: item.engine_label,
      created_at: item.created_at, expires_at: item.expires_at, answers: ['deny', 'allow_once'], linked_answer: linked,
    }));
  }
  const taskOf = id => { const item = requests.get(String(id)); return item ? item.task_id : null; };
  // The person's answer (the page's route, or the route a linked engine's server hands it to). `from`: { name, instance_id } of that engine, kept in the
  // record. -> { id, outcome, scope, by, won, state }
  async function answer(id, given, { from = null } = {}) {
    const extra = from ? { answered_on: from } : {};
    sweep();
    const item = requests.get(String(id));
    if (!item) throw fail('APPROVAL_NOT_FOUND', 'There is no such request', 404);
    if (given !== 'allow_once' && given !== 'deny') throw fail('BAD_ANSWER', 'This request cannot be answered with that', 400);
    const done = state => ({ id: item.id, outcome: state === 'applied' ? 'allowed' : state, scope: null, by: 'page', state, won: false });
    if (item.state !== 'waiting') return done(item.state);
    if (given === 'deny') { end(item, 'denied', {}, extra); return { ...done('denied'), won: true }; }
    const { run, stillValid } = item;
    item.state = 'applying';
    try {
      if (stillValid && !(await stillValid())) { end(item, 'stale', {}, extra); return { ...done('stale'), won: true }; }
      const result = await run(extra);
      end(item, 'applied', { result });
      return { ...done('applied'), scope: 'once', won: true };
    } catch (error) {
      end(item, 'failed', { error: CODE.test(error.code || '') ? error.code : 'CHANGE_FAILED', message: String(error.message || '').slice(0, 400) });
      return { ...done('failed'), won: true };
    }
  }
  const owned = (caller, id) => {
    const item = requests.get(String(id));
    if (!item || item.task_id !== Number(caller.task_id) || item.terminal_id !== String(caller.terminal_id)) throw fail('REQUEST_NOT_FOUND', 'There is no such request', 404);
    return item;
  };
  // The long poll of the command that asked.
  async function status(caller, id, waitMs = 0) {
    sweep();
    const item = owned(caller, id);
    item.seen_at = now();
    if ((item.state === 'waiting' || item.state === 'applying') && waitMs > 0) {
      await new Promise(resolve => {
        const wake = () => { clearTimeout(timer); item.waiters.delete(wake); resolve(); };
        const timer = setTimeout(wake, waitMs);
        item.waiters.add(wake);
      });
      item.seen_at = now();
    }
    return view(item);
  }
  function cancel(caller, id) {
    const item = owned(caller, id);
    if (item.state === 'waiting') end(item, 'cancelled');
    return view(item);
  }
  function close() { if (sweeper) { clearTimer(sweeper); sweeper = null; } }

  return {
    call, list, get, set: setValue, undo, history, record, outcome, update, who, ask, pending, answer, taskOf, status, cancel, terminalEnded, sweep, close, target, mayManage, words,
  };
}

let shared = null;
let pageApp = null;
// server.js: the page's routers in an app of this process (routes/tcli-settings.js createAgentApp).
function registerApp(app) { pageApp = app; }
function getAgentSettings() {
  if (!shared) {
    shared = createAgentSettings({ db: require('../db'), app: () => pageApp });
    require('../routes/terminal').onTerminalEnded(event => shared.terminalEnded(event));
  }
  return shared;
}

module.exports = { KEY, AgentSettingsError, createAgentSettings, getAgentSettings, registerApp, words, changeDetail };
