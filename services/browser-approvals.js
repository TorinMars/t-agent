// Browser requests of the extension's risky actions, the saved "Always allow" rules and the default mode of a handover ("Approvals on the server:
// requests, rules, the page API" in docs/design/browser-permissions.md). The extension asks before an action (the command waits for the person) or
// before a handover crosses to a site outside it; the page and side panel answer, and "Always allow" saves a rule for that session and site.
//
// Memory only, and only this service holds it:
//  - open requests: an action request is a held command (at most 5 minutes), a site request has no limit. At most 200; an event with an id that is
//    already open replaces the fields and keeps created_at (a site question whose target changed; "The gate: questions, rules, modes" in docs/design/browser-permissions.md).
//  - resolved requests: the last 100, for 10 minutes, so an answer that arrives twice gets the recorded outcome with `won: false`.
//  - the answers waiting for `approval.resolved`: the page's answer route waits at most 3 s for the extension's confirmation.
// The rules and the default mode are the only persisted state, in system_state `browser_permissions_v1` (device scope: a rule names a session of
// this engine and only this engine's bridge reads it): `{ default_mode: 'ask' | 'free', rules: [{ id, session_key, session, site, kinds,
// created_at }] }`. Nothing else writes that key; no tcli command and no relay route reads or writes rules.
//
// The service is created without the bridge and gets it through attach(bridge), so services/browser-bridge.js and this module do not need each
// other at load. Every dependency on the terminals is lazy and injectable, so the tests need no terminal.
const crypto = require('node:crypto');
const { BridgeError } = require('./browser-bridge');

const CAPABILITY = 'browser:approvals';
const STATE_KEY = 'browser_permissions_v1';
// How questions ended: what the page shows as "answered elsewhere" or "timed out", and the step rows of a chat ("The answers" below).
const LOG_KEY = 'browser_answers_v1';
const MAX_LOG = 300;
const LOG_KEEP_MS = 30 * 24 * 60 * 60_000;
const LOG_RECENT_MS = 10 * 60_000;
const MAX_OPEN = 200;
const MAX_RESOLVED = 100;
const RESOLVED_TTL_MS = 10 * 60_000;
const MAX_RULES = 300;
const MAX_KINDS = 12;
const EXPIRY_GRACE_MS = 60_000;
const DEFAULT_CONFIRM_MS = 3000;
const NEVER_ALWAYS = new Set(['secret', 'own_page', 'frame']);
const OUTCOMES = new Set(['allowed', 'denied', 'expired', 'cancelled']);
const SCOPES = new Set(['once', 'always', 'handover']);
const RESOLVERS = new Set(['panel', 'pill', 'page', 'timer', 'system']);
const ID = /^ap_[a-z0-9]{6,20}$/;
const RISK = /^[a-z_]+(:[A-Z]{1,10})?$/;
const VERB = /^[a-z]{1,20}$/;
const TASK = /^\d{1,12}$/;
const TERMINAL = /^[a-zA-Z0-9_-]{1,64}$/;

const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);

// The kind of control the action is about, from the gate's description of the element: a word only, never its text, address or value.
const ELEMENT_ROLES = { button: 'button', link: 'link', checkbox: 'checkbox', radio: 'radio', switch: 'switch', menuitem: 'menu_item', option: 'option', tab: 'tab', textbox: 'field', combobox: 'list' };
function elementOf(target) {
  if (!isPlainObject(target)) return null;
  const tag = String(target.tag || '').toLowerCase();
  const type = String(target.type || '').toLowerCase();
  if (tag === 'input' && ['submit', 'button', 'reset', 'image'].includes(type)) return 'button';
  if (tag === 'input' && (type === 'checkbox' || type === 'radio')) return type;
  const role = String(target.role || '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(ELEMENT_ROLES, role)) return ELEMENT_ROLES[role];
  if (tag === 'button') return 'button';
  if (tag === 'a') return 'link';
  if (tag === 'select') return 'list';
  if (tag === 'input' || tag === 'textarea') return 'field';
  return null;
}

// The grant behind a schedule session key (`<engine>|schedule|<grant id>`), with the labels the page shows: { name: the schedule's title, task_id, task_title }.
function scheduleOf(db, id) {
  let grant = null;
  try { grant = db.prepare('SELECT item_title, task_id FROM schedule_grants WHERE id = ? AND revoked_at IS NULL').get(String(id)); } catch { grant = null; }
  if (!grant) return null;
  let title = '';
  try { const row = db.prepare('SELECT title FROM tasks WHERE id = ?').get(grant.task_id); title = row && row.title ? row.title : ''; } catch { title = ''; }
  return { name: grant.item_title, task_id: String(grant.task_id), task_title: title };
}
function scheduleIdsOf(db) {
  try { return db.prepare('SELECT id FROM schedule_grants WHERE revoked_at IS NULL').all().map(row => row.id); } catch { return []; }
}
const SCHEDULE_GRANT = /^g_[0-9a-f]{16}$/;

// The labels of a session, as the page gets them; a terminal the sessions service does not know is named by its terminal id.
function labelsOf(describe, context, terminalId) {
  let found = null;
  try { found = describe(context); } catch { found = null; }
  if (!isPlainObject(found)) return { name: terminalId.slice(0, 60), task_title: '', agent: null };
  return {
    name: cleanText(found.name, 60) || terminalId.slice(0, 60),
    task_title: cleanText(found.task_title, 80),
    agent: cleanText(found.agent, 20) || null,
  };
}

function createBrowserApprovals({
  db = null,
  now = Date.now,
  describe = context => require('./browser-sessions').describeSession(context),
  liveSessions = () => require('../routes/terminal').liveAgentSessions(),
  // The scheduled scripts' own sessions (services/schedule-grants.js): `schedule(id)` -> { name, task_title, task_id } of an active grant, null when there is
  // none; `scheduleIds()` -> the ids of the active grants (their rules count as live: the schedule exists).
  schedule = id => scheduleOf(db, id),
  scheduleIds = () => scheduleIdsOf(db),
  notify = () => require('../routes/terminal').notifyActivity(),
  // What the session is doing with the browser right now: { after: tool_use_id, intent } of a chat's running command; null otherwise.
  callOf = (taskId, terminalId) => require('../routes/terminal').browserCallOf(taskId, terminalId),
  confirmMs = DEFAULT_CONFIRM_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (!db) throw new Error('createBrowserApprovals needs db');
  let bridge = null;
  const open = new Map(); // id -> record (the full request, with the session labels of the moment)
  const resolved = new Map(); // id -> record + outcome/scope/by/reason/resolved_at, insertion order: the oldest goes first
  const waiting = new Map(); // id -> { promise, resolve }: the answers waiting for approval.resolved
  const listeners = new Set(); // called after every change of the open requests
  // Questions of a linked computer's browser about a session of this one (services/browser-remote-client.js): id -> { request, forward }.
  const linked = new Map();

  // ── The store (system_state browser_permissions_v1) ──
  function defaultStore() { return { default_mode: 'ask', rules: [] }; }
  function readStore() {
    let row = null;
    try { row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY); } catch { return defaultStore(); }
    if (!row) return defaultStore();
    let value = null;
    try { value = JSON.parse(row.value); } catch { return defaultStore(); }
    if (!isPlainObject(value) || !Array.isArray(value.rules)) return defaultStore();
    const rules = [];
    for (const rule of value.rules) {
      if (!isPlainObject(rule) || typeof rule.id !== 'string' || typeof rule.session_key !== 'string'
        || typeof rule.site !== 'string' || !Array.isArray(rule.kinds)) continue;
      const session = isPlainObject(rule.session) ? rule.session : {};
      rules.push({
        id: rule.id,
        session_key: rule.session_key,
        session: { name: cleanText(session.name, 60), task_title: cleanText(session.task_title, 80), agent: cleanText(session.agent, 20) || null },
        site: rule.site,
        kinds: rule.kinds.filter(kind => typeof kind === 'string').slice(0, MAX_KINDS),
        created_at: finiteOr(rule.created_at, 0),
      });
    }
    return { default_mode: value.default_mode === 'free' ? 'free' : 'ask', rules: rules.slice(0, MAX_RULES) };
  }
  function writeStore(value) {
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`)
      .run(STATE_KEY, JSON.stringify(value));
  }

  // ── How questions ended (system_state browser_answers_v1) ──
  function readLog() {
    try {
      const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(LOG_KEY);
      const value = row ? JSON.parse(row.value) : null;
      return Array.isArray(value) ? value.filter(item => isPlainObject(item) && typeof item.id === 'string') : [];
    } catch { return []; }
  }
  function logAnswer(request, end) {
    if (request.task_id === null || request.task_id === undefined) return; // a question for another computer's session: that computer keeps it
    const at = finiteOr(end.resolved_at, now());
    const item = {
      id: request.id, task_id: Number(request.task_id), terminal_id: String(request.terminal_id), kind: request.kind, outcome: end.outcome, scope: end.scope || null, by: end.by || 'system',
      verb: request.action ? request.action.verb : null, name: request.action ? request.action.name : null, n: request.action ? request.action.n : null,
      http_method: request.action ? request.action.http_method : null, site: request.kind === 'site' ? request.to_site : request.site,
      after: request.after || null, created_at: request.created_at, at,
    };
    const list = readLog().filter(old => old.id !== item.id && at - finiteOr(old.at, 0) < LOG_KEEP_MS);
    list.push(item);
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`)
      .run(LOG_KEY, JSON.stringify(list.slice(-MAX_LOG)));
  }
  // The ends of the last minutes on the given tasks (the activity snapshot), and all the kept ones of one session (its chat).
  function recentAnswers(taskIds) {
    const wanted = new Set((Array.isArray(taskIds) ? taskIds : []).map(Number));
    const since = now() - LOG_RECENT_MS;
    return readLog().filter(item => wanted.has(item.task_id) && item.at >= since);
  }
  function sessionAnswers(taskId, terminalId) {
    return readLog().filter(item => item.task_id === Number(taskId) && item.terminal_id === String(terminalId));
  }
  const callContext = (taskId, terminalId) => {
    let call = null;
    try { call = callOf(taskId, terminalId); } catch { call = null; }
    return { after: call && typeof call.after === 'string' ? call.after : null, intent: cleanText(call && call.intent, 160) || null };
  };
  const browserKind = browserId => {
    try { const found = (bridge.status().browsers || []).find(item => item.browser_id === browserId); return found ? found.kind : null; } catch { return null; }
  };

  // ── Sessions, live and labels ──
  // The live sessions of this engine as a Set of session keys; a terminal module that throws means none.
  function liveKeys() {
    const keys = new Set();
    let items = null;
    try { items = liveSessions(); } catch { items = null; }
    if (!bridge) return keys;
    for (const item of Array.isArray(items) ? items : []) {
      try {
        const key = bridge.sessionKey(item);
        if (key) keys.add(key);
      } catch { /* a row that cannot be a session is not live */ }
    }
    // Sessions of linked computers that used this browser are live too.
    for (const key of typeof bridge.remoteSessionKeys === 'function' ? bridge.remoteSessionKeys() : []) keys.add(key);
    // A schedule's session is live as long as its grant is (the schedule exists), so its rules are not the first to go.
    try { for (const id of scheduleIds()) { const key = bridge.sessionKey({ grant_id: id }); if (key) keys.add(key); } } catch { /* no grants: none are live */ }
    return keys;
  }

  // ── Changes ──
  function changed() {
    try { notify(); } catch { /* the page update is best effort */ }
    for (const listener of listeners) { try { listener(); } catch { /* a listener's own problem */ } }
  }

  // ── Rules ──
  function addRule(record) {
    const kind = record.risk;
    if (typeof kind !== 'string' || !kind || NEVER_ALWAYS.has(kind.split(':')[0])) return;
    const store = readStore();
    const rule = store.rules.find(item => item.session_key === record.session_key && item.site === record.site_key);
    if (rule) {
      rule.session = { ...record.session };
      if (!rule.kinds.includes(kind) && rule.kinds.length < MAX_KINDS) rule.kinds.push(kind);
    } else {
      while (store.rules.length >= MAX_RULES) evictRule(store.rules);
      store.rules.push({
        id: `r_${crypto.randomBytes(4).toString('hex')}`,
        session_key: record.session_key,
        session: { ...record.session },
        site: record.site_key,
        kinds: [kind],
        created_at: now(),
      });
    }
    writeStore(store);
  }
  // The oldest rule whose session is no longer live; when every session is live, the oldest rule.
  function evictRule(rules) {
    const live = liveKeys();
    let index = -1;
    let oldest = Infinity;
    for (let i = 0; i < rules.length; i += 1) {
      if (live.has(rules[i].session_key)) continue;
      const at = finiteOr(rules[i].created_at, 0);
      if (at < oldest) { oldest = at; index = i; }
    }
    if (index < 0) {
      oldest = Infinity;
      for (let i = 0; i < rules.length; i += 1) {
        const at = finiteOr(rules[i].created_at, 0);
        if (at < oldest) { oldest = at; index = i; }
      }
    }
    if (index >= 0) rules.splice(index, 1);
  }
  // The rules of one session as a command carries them: [{ site, kinds }] (copies).
  function rulesFor(sessionKey) {
    if (typeof sessionKey !== 'string' || !sessionKey) return [];
    return readStore().rules.filter(rule => rule.session_key === sessionKey)
      .map(rule => ({ site: rule.site, kinds: rule.kinds.slice() }));
  }
  // The "Always allow" rules of a session that was replaced by another one (a scheduled prompt continues its conversation in a new session when the old one was
  // deleted, "Browser rules move" in docs/design/attention-prompt-schedules.md): every rule of `oldKey` goes to `newKey` with the new session's labels, and is
  // merged into the rule of the same site that `newKey` has already (their kinds are joined). The 300-rule limit is not touched (a merge only removes rules). -> how many rules moved.
  function moveSession(oldKey, newKey, labels = null) {
    if (typeof oldKey !== 'string' || typeof newKey !== 'string' || !oldKey || !newKey || oldKey === newKey) return 0;
    const store = readStore();
    const moving = store.rules.filter(rule => rule.session_key === oldKey);
    if (!moving.length) return 0;
    let session = labels && isPlainObject(labels) ? { name: cleanText(labels.name, 60), task_title: cleanText(labels.task_title, 80), agent: cleanText(labels.agent, 20) || null } : null;
    if (!session) {
      const [, task, terminal] = newKey.split('|');
      session = labelsOf(describe, { task_id: task, terminal_id: terminal }, String(terminal || ''));
    }
    for (const rule of moving) {
      const same = store.rules.find(other => other !== rule && other.session_key === newKey && other.site === rule.site);
      if (same) {
        for (const kind of rule.kinds) if (!same.kinds.includes(kind) && same.kinds.length < MAX_KINDS) same.kinds.push(kind);
        same.session = { ...session };
        store.rules.splice(store.rules.indexOf(rule), 1);
      } else {
        rule.session_key = newKey;
        rule.session = { ...session };
      }
    }
    writeStore(store);
    announceRules();
    return moving.length;
  }
  // Tells every online browser that lists `approval` that the saved rules changed.
  function announceRules() {
    if (!bridge) return;
    let browsers = [];
    try { browsers = bridge.status().browsers || []; } catch { browsers = []; }
    for (const browser of browsers) {
      if (!browser || !browser.online) continue;
      let feature = false;
      try { feature = bridge.hasFeature(browser.browser_id, 'approval'); } catch { feature = false; }
      if (!feature) continue;
      try { bridge.send(browser.browser_id, { type: 'rules.changed' }); } catch { /* the browser is gone */ }
    }
  }

  // ── The open requests ──
  function pageShape(record) {
    return {
      id: record.id,
      engine_id: record.session_key.split('|')[0],
      kind: record.kind,
      risk: record.risk,
      task_id: record.task_id,
      terminal_id: record.terminal_id,
      session: { name: record.session.name, task_title: record.session.task_title, agent: record.session.agent },
      action: record.action ? { ...record.action } : null,
      site: record.site,
      to_site: record.to_site,
      cause: record.cause,
      browser: record.browser_kind || null,
      intent: record.intent || null,
      after: record.after || null,
      created_at: record.created_at,
      expires_at: record.expires_at,
      answers: record.answers.slice(),
    };
  }
  // The common part of both kinds: the id, the feature-checked browser, the session key of this engine, the labels and created_at. Null: ignore.
  function commonOf(data, browserId) {
    if (typeof data.id !== 'string' || !ID.test(data.id)) return null;
    if (data.kind !== 'action' && data.kind !== 'site') return null;
    const key = typeof data.session_key === 'string' ? data.session_key : '';
    const parts = key.split('|');
    if (parts.length !== 3) return null;
    const [instance, taskId, terminalId] = parts;
    let info = null;
    try { info = bridge ? bridge.engineInfo() : null; } catch { info = null; }
    if (!info || !info.instance_id) return null;
    if (instance !== info.instance_id) {
      // A session of a linked computer that sent commands here. No task id of this computer: its question and rules never appear on a task here.
      let remote = null;
      try { remote = typeof bridge.remoteSession === 'function' ? bridge.remoteSession(key) : null; } catch { remote = null; }
      if (!remote || remote.instance_id !== instance) return null;
      return {
        id: data.id, browser_id: browserId, kind: data.kind, session_key: key, task_id: null, terminal_id: remote.terminal_id, remote: instance,
        session: { name: cleanText(`${remote.labels.name} · ${remote.name}`, 60), task_title: remote.labels.task_title, agent: remote.labels.agent },
        created_at: finiteOr(data.created_at, now()),
      };
    }
    // The session of a scheduled script: the task is the script's task, the terminal is the grant, the labels are the schedule's.
    if (taskId === 'schedule' && SCHEDULE_GRANT.test(terminalId)) {
      let found = null;
      try { found = schedule(terminalId); } catch { found = null; }
      let same = null;
      try { same = bridge.sessionKey({ grant_id: terminalId }); } catch { same = null; }
      if (!found || same !== key) return null;
      return {
        id: data.id, browser_id: browserId, kind: data.kind, session_key: key, task_id: found.task_id, terminal_id: terminalId,
        session: { name: cleanText(found.name, 60) || terminalId, task_title: cleanText(found.task_title, 80), agent: null },
        created_at: finiteOr(data.created_at, now()),
      };
    }
    if (!TASK.test(taskId) || !TERMINAL.test(terminalId)) return null;
    let same = null;
    try { same = bridge.sessionKey({ task_id: taskId, terminal_id: terminalId }); } catch { same = null; }
    if (same !== key) return null;
    return {
      id: data.id, browser_id: browserId, kind: data.kind, session_key: key, task_id: taskId, terminal_id: terminalId,
      session: labelsOf(describe, { task_id: taskId, terminal_id: terminalId }, terminalId),
      created_at: finiteOr(data.created_at, now()),
    };
  }
  function actionRecord(data, common) {
    if (typeof data.risk !== 'string' || !RISK.test(data.risk)) return null;
    const action = isPlainObject(data.action) ? data.action : {};
    if (typeof action.verb !== 'string' || !VERB.test(action.verb)) return null;
    const site = isPlainObject(data.site) ? data.site : {};
    const risk = data.risk;
    const canAlways = data.can_always === true && !NEVER_ALWAYS.has(risk.split(':')[0]);
    return {
      ...common,
      risk,
      action: {
        verb: action.verb,
        name: cleanText(action.name, 80) || null,
        n: Number.isInteger(action.n) ? action.n : null,
        http_method: cleanText(action.http_method, 10) || null,
        why: cleanText(action.why, 20) || null,
        element: elementOf(data.target),
      },
      site: cleanText(site.label, 100),
      site_key: cleanText(site.key, 200),
      to_site: null,
      cause: null,
      expires_at: finiteOr(data.expires_at, common.created_at + 300000),
      can_always: canAlways,
      answers: canAlways ? ['deny', 'allow_once', 'allow_always'] : ['deny', 'allow_once'],
    };
  }
  function siteRecord(data, common) {
    const to = isPlainObject(data.to) && isPlainObject(data.to.site) ? data.to.site : null;
    if (!to || typeof to.label !== 'string' || !cleanText(to.label, 100)) return null;
    const from = isPlainObject(data.from) && isPlainObject(data.from.site) ? data.from.site : null;
    return {
      ...common,
      risk: null,
      action: null,
      site: from ? cleanText(from.label, 100) : '',
      site_key: from ? cleanText(from.key, 200) : '',
      to_site: cleanText(to.label, 100),
      cause: data.cause === 'agent' ? 'agent' : 'page',
      expires_at: null,
      can_always: false,
      answers: ['take_back', 'allow_once'],
    };
  }
  function trimOpen() {
    while (open.size > MAX_OPEN) {
      let oldestId = null;
      let oldest = Infinity;
      for (const record of open.values()) {
        if (record.created_at < oldest) { oldest = record.created_at; oldestId = record.id; }
      }
      if (oldestId === null) return;
      open.delete(oldestId);
    }
  }
  function pruneResolved() {
    const at = now();
    for (const [id, entry] of resolved) if (at - entry.resolved_at > RESOLVED_TTL_MS) resolved.delete(id);
  }
  function trimResolved() {
    pruneResolved();
    while (resolved.size > MAX_RESOLVED) resolved.delete(resolved.keys().next().value);
  }
  // Moves an open request to the resolved list, wakes the answer that waits for it and, for "always" on an action, saves the rule.
  function settle(record, data, { silent = false } = {}) {
    open.delete(record.id);
    const outcome = OUTCOMES.has(data.outcome) ? data.outcome : 'cancelled';
    const scope = SCOPES.has(data.scope) ? data.scope : null;
    const by = RESOLVERS.has(data.by) ? data.by : 'system';
    const entry = {
      ...record, outcome, scope, by, reason: cleanText(data.reason, 40) || null, resolved_at: finiteOr(data.resolved_at, now()),
    };
    resolved.delete(record.id);
    resolved.set(record.id, entry);
    trimResolved();
    const answer = waiting.get(record.id);
    if (answer) {
      waiting.delete(record.id);
      try { answer.resolve({ id: record.id, outcome, scope, by }); } catch { /* the waiter is gone */ }
    }
    if (record.kind === 'action' && outcome === 'allowed' && scope === 'always' && record.can_always) addRule(record);
    logAnswer(pageShape(record), entry);
    if (!silent) changed();
  }
  // The answers of an extension that vanished without saying so: an action request past its expiry plus a minute is dropped by list.
  function expireDue() {
    const at = now();
    for (const record of [...open.values()]) {
      if (record.kind === 'action' && Number.isFinite(record.expires_at) && record.expires_at + EXPIRY_GRACE_MS < at) {
        settle(record, { outcome: 'expired', scope: null, by: 'system', resolved_at: at }, { silent: true });
      }
    }
    for (const [id, { request }] of linked) {
      if (request.kind !== 'action' || !Number.isFinite(request.expires_at) || request.expires_at + EXPIRY_GRACE_MS >= at) continue;
      linked.delete(id);
      logAnswer(request, { outcome: 'expired', scope: null, by: 'system', resolved_at: at });
    }
  }

  // ── Events of the extension ──
  function onApprovalRequested(data, browserId) {
    const common = commonOf(data, browserId);
    if (!common) return;
    if (resolved.has(common.id)) return; // an id that was answered does not come back
    const existing = open.get(common.id);
    const record = common.kind === 'action' ? actionRecord(data, common) : siteRecord(data, common);
    if (!record) return;
    if (existing) record.created_at = existing.created_at; // an update keeps the moment the question first opened
    record.browser_kind = browserKind(browserId);
    Object.assign(record, existing ? { after: existing.after, intent: existing.intent } : callContext(record.task_id, record.terminal_id));
    open.set(record.id, record);
    if (!existing) trimOpen();
    changed();
  }
  function onApprovalResolved(data) {
    const id = typeof data.id === 'string' ? data.id : '';
    const record = open.get(id);
    if (!record) return;
    settle(record, data);
  }
  function onEvent(name, data, browserId) {
    if (name !== 'approval.requested' && name !== 'approval.resolved') return;
    if (!isPlainObject(data)) return;
    let feature = false;
    try { feature = Boolean(bridge && bridge.hasFeature(browserId, 'approval')); } catch { feature = false; }
    if (!feature) return; // an extension 1.1.0 sends site questions it cannot be answered for
    if (name === 'approval.requested') onApprovalRequested(data, browserId);
    else onApprovalResolved(data);
  }
  function onConnection(change, browserId) {
    if (change !== 'disconnected' || !bridge) return;
    const affected = [...open.values()].filter(record => record.browser_id === browserId);
    for (const record of affected) {
      settle(record, { outcome: 'cancelled', scope: null, by: 'system', reason: 'offline', resolved_at: now() }, { silent: true });
    }
    if (affected.length) changed();
  }

  // ── The page side ──
  function list(taskIds) {
    expireDue();
    const wanted = new Set((Array.isArray(taskIds) ? taskIds : []).map(value => Number(value)).filter(value => Number.isFinite(value)));
    const out = [];
    for (const record of open.values()) if (!record.remote && wanted.has(Number(record.task_id))) out.push(pageShape(record));
    for (const { request } of linked.values()) if (wanted.has(Number(request.task_id))) out.push({ ...request, answers: request.answers.slice() });
    return out.sort((a, b) => a.created_at - b.created_at);
  }
  function get(id) {
    pruneResolved();
    const record = open.get(id);
    if (record) return { request: pageShape(record), state: 'open', outcome: null, scope: null, by: null };
    const other = linked.get(id);
    if (other) return { request: { ...other.request }, state: 'open', outcome: null, scope: null, by: null };
    const entry = resolved.get(id);
    if (!entry) return null;
    return { request: entry.linked ? { ...entry.linked } : pageShape(entry), state: 'resolved', outcome: entry.outcome, scope: entry.scope, by: entry.by };
  }
  async function answer(id, answer) {
    const text = String(answer);
    pruneResolved();
    const settled = resolved.get(id);
    if (settled) return { id, outcome: settled.outcome, scope: settled.scope, by: settled.by, won: false };
    const other = linked.get(id);
    if (other) {
      if (!other.request.answers.includes(text)) throw Object.assign(new Error('This request cannot be answered with that'), { code: 'BAD_ANSWER', status: 400 });
      const reply = await other.forward(text); // the browser computer decides which answer was first
      if (linked.get(id) === other) {
        linked.delete(id);
        resolved.set(id, { id, linked: other.request, outcome: reply.outcome, scope: reply.scope, by: reply.by, resolved_at: now() });
        trimResolved();
        logAnswer(other.request, { outcome: reply.outcome, scope: reply.scope, by: reply.by });
        changed();
      }
      return { id, outcome: reply.outcome, scope: reply.scope, by: reply.by, won: reply.won === true };
    }
    const record = open.get(id);
    if (!record) throw Object.assign(new Error('There is no such request'), { code: 'APPROVAL_NOT_FOUND', status: 404 });
    if (!record.answers.includes(text)) throw Object.assign(new Error('This request cannot be answered with that'), { code: 'BAD_ANSWER', status: 400 });
    // An answer for this id is already on its way: wait for the same confirmation.
    const inFlight = waiting.get(id);
    if (inFlight) {
      const confirmation = await waitConfirmation(inFlight.promise);
      if (!confirmation) throw Object.assign(new Error('The browser did not confirm the answer'), { code: 'BROWSER_TIMEOUT', status: 504 });
      return { id, outcome: confirmation.outcome, scope: confirmation.scope, by: confirmation.by, won: false };
    }
    let deferred = null;
    deferred = { promise: null, resolve: null };
    deferred.promise = new Promise(resolve => { deferred.resolve = resolve; });
    waiting.set(id, deferred);
    let sent = false;
    try { sent = bridge ? bridge.send(record.browser_id, { type: 'approval.answer', id, answer: text, by: 'page' }) : false; } catch { sent = false; }
    if (!sent) {
      waiting.delete(id);
      throw Object.assign(new Error('The browser is not connected'), { code: 'BROWSER_NOT_CONNECTED', status: 503 });
    }
    const confirmation = await waitConfirmation(deferred.promise);
    if (!confirmation) {
      if (waiting.get(id) === deferred) waiting.delete(id);
      throw Object.assign(new Error('The browser did not confirm the answer'), { code: 'BROWSER_TIMEOUT', status: 504 });
    }
    return { id, outcome: confirmation.outcome, scope: confirmation.scope, by: confirmation.by, won: confirmation.by === 'page' };
  }
  async function waitConfirmation(promise) {
    let timer = null;
    const timeout = new Promise(resolve => {
      timer = setTimer(() => resolve(null), confirmMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    const result = await Promise.race([promise, timeout]);
    if (timer) { try { clearTimer(timer); } catch { /* it fired already */ } }
    return result;
  }
  // ── Questions of a linked computer's browser ──
  // `request` is in the page's shape with this computer's ids; `forward(answer)` sends an answer to the browser computer.
  function putRemote(request, forward) {
    if (!isPlainObject(request) || typeof request.id !== 'string' || !ID.test(request.id) || !Array.isArray(request.answers) || open.has(request.id) || resolved.has(request.id)) return;
    if (!linked.has(request.id) && linked.size >= MAX_OPEN) return;
    const existing = linked.get(request.id);
    const context = existing ? { after: existing.request.after, intent: existing.request.intent } : callContext(request.task_id, request.terminal_id);
    linked.set(request.id, { request: { ...request, ...context }, forward });
    changed();
  }
  // The question closed there (answered in the browser, expired) or its command ended.
  function dropRemote(id, result = null) {
    const other = linked.get(id);
    if (!other) return;
    linked.delete(id);
    if (result && OUTCOMES.has(result.outcome)) {
      resolved.set(id, { id, linked: other.request, outcome: result.outcome, scope: result.scope || null, by: result.by || 'system', resolved_at: now() });
      trimResolved();
      logAnswer(other.request, { outcome: result.outcome, scope: result.scope || null, by: result.by || 'system' });
    }
    changed();
  }
  // The instance id of the linked computer whose session an open or answered question is about; null otherwise.
  function remoteOwner(id) {
    const record = open.get(id) || resolved.get(id);
    return record && record.remote ? record.remote : null;
  }

  // Calls the listener after every change of the open requests; returns the function that removes it.
  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // ── The bridge ──
  function attach(next) {
    bridge = next;
    bridge.onEvent(onEvent);
    bridge.onConnection(onConnection);
    // The requests of the extension's options page ("Rules and the default mode" in docs/design/browser-permissions.md).
    bridge.onRequest('rules.list', () => {
      const store = readStore();
      const live = liveKeys();
      const rules = store.rules.slice()
        .sort((a, b) => finiteOr(b.created_at, 0) - finiteOr(a.created_at, 0))
        .map(rule => ({
          id: rule.id,
          session_key: rule.session_key,
          session: { name: rule.session.name, task_title: rule.session.task_title, agent: rule.session.agent },
          site: rule.site,
          kinds: rule.kinds.slice(),
          created_at: rule.created_at,
          live: live.has(rule.session_key),
        }));
      return { default_mode: store.default_mode, rules };
    });
    bridge.onRequest('rules.remove', params => {
      const id = params && typeof params.id === 'string' ? params.id : '';
      const store = readStore();
      const index = store.rules.findIndex(rule => rule.id === id);
      if (index < 0) throw new BridgeError('RULE_NOT_FOUND', 'There is no such rule', 404);
      store.rules.splice(index, 1);
      writeStore(store);
      announceRules();
      return { removed: true };
    });
    bridge.onRequest('rules.clear', () => {
      const store = readStore();
      const removed = store.rules.length;
      store.rules = [];
      writeStore(store);
      announceRules();
      return { removed };
    });
    bridge.onRequest('prefs.get', () => ({ default_mode: readStore().default_mode }));
    bridge.onRequest('prefs.set', params => {
      const mode = params && params.default_mode;
      if (mode !== 'ask' && mode !== 'free') throw new BridgeError('BAD_PARAMS', 'default_mode must be ask or free', 400);
      const store = readStore();
      store.default_mode = mode;
      writeStore(store);
      return { default_mode: store.default_mode };
    });
  }

  return {
    attach,
    moveSession,
    list,
    get,
    answer,
    rulesFor,
    onChange,
    recentAnswers,
    sessionAnswers,
    putRemote,
    dropRemote,
    remoteOwner,
  };
}

let shared = null;
function getBrowserApprovals() {
  if (!shared) shared = createBrowserApprovals({ db: require('../db') });
  return shared;
}

module.exports = { CAPABILITY, createBrowserApprovals, getBrowserApprovals };
