'use strict';
// The steward of T-Attention (docs/design/attention-steward.md): one ordinary Claude chat session with rules of its own, that T-Agent sets up, wakes
// and limits.
//
//   Stored   system_state `attention_steward_v1` = { session: { instance, task, terminal } | null, enabled, tidy, brief: { enabled, time }, model,
//            voice: { read }, permission_mode, approvals: { level }, set_up_at, at, by } (shared; settings sync group `attention-steward`). One record: the later `at` wins (a tie: the greater `by`).
//   Home     the engine that holds the tasks (the main one when one is marked, else this engine) has the session, its folder and the brief's schedule.
//   Limits   what only the person may do is refused to the session's own token in the routes (guard), whatever its rules file says.
const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');
const { sessionRefOf } = require('../lib/map-session-link');
const { startWithoutDefaultTerminal } = require('../lib/task-default-terminal');
const { AttentionError } = require('./attention');
const { PERSON_LIMITS } = require('./session-messages');
const rules = require('../lib/steward-rules');
const approvalRules = require('../lib/approval-rules');
const { createStewardApprovals } = require('./steward-approvals');

const KEY = 'attention_steward_v1';
const GROUP = 'attention-steward';
const TASK_TITLE = 'T-Attention steward';
const SESSION_TITLE = 'Steward';
const BRIEF_REF = 'steward:brief';
const BRIEF_TITLE = 'Daily brief';
const BRIEF_WAIT_MIN = 240;
const DEFAULT_TIME = '09:00';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MODEL = /^[A-Za-z0-9._:/[\]-]{1,100}$/;
// The permission modes of its session the person can choose. No plan mode: its wake-ups could never act.
const PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'auto', 'bypassPermissions']);
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const TEXT_MAX = 4000;
const OPEN_TASKS_MAX = 50;
const TIDY_DELAY_MS = 45_000;
const TIDY_IDS_MAX = 20;
const TIDY_PER_HOUR = 12;
const HOUR = 60 * 60 * 1000;
const FINISHED = new Set(['done', 'failed', 'cancelled']);

const fault = (code, message, statusCode = 400) => new AttentionError(code, message, statusCode);
const invalid = message => fault('VALIDATION_FAILED', message);
const object = body => (isPlainObject(body) ? body : {});

// ---- The stored value ----
function validValue(value) {
  if (!isPlainObject(value) || !Number.isSafeInteger(value.at) || value.at < 0) return null;
  const session = value.session === null || value.session === undefined ? null : sessionRefOf(value.session);
  if (value.session && !session) return null;
  const brief = object(value.brief);
  const voice = object(value.voice);
  return {
    session,
    enabled: value.enabled === true,
    tidy: value.tidy !== false,
    brief: { enabled: brief.enabled !== false, time: TIME.test(brief.time) ? brief.time : DEFAULT_TIME },
    model: typeof value.model === 'string' && MODEL.test(value.model) ? value.model : null,
    voice: { read: voice.read !== false }, permission_mode: PERMISSION_MODES.includes(value.permission_mode) ? value.permission_mode : 'default', // whether the answer to a spoken message is read aloud
    approvals: { level: approvalRules.LEVELS.includes(object(value.approvals).level) ? value.approvals.level : 'off' },
    set_up_at: typeof value.set_up_at === 'string' && value.set_up_at.length <= 40 ? value.set_up_at : null,
    at: value.at,
    by: typeof value.by === 'string' && INSTANCE_ID.test(value.by) ? value.by : '',
  };
}
const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && a.by > b.by);
const readValue = db => validValue(readState(db, KEY));

const listeners = new Set();
const announce = () => { for (const listener of [...listeners]) { try { listener({ kind: 'steward' }); } catch { /* the listener's own failure */ } } };
const onChange = listener => { listeners.add(listener); return () => { listeners.delete(listener); }; };

// ---- The settings sync group (services/settings-sync.js) ----
const exportForSync = ({ db }) => readValue(db);
function importFromSync({ db }, owner, value) {
  if (value === null) return;
  const incoming = validValue(value);
  if (!incoming) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  const mine = readValue(db);
  if (mine && !newer(incoming, mine)) return;
  writeState(db, KEY, incoming);
  if (JSON.stringify(mine) !== JSON.stringify(incoming)) announce();
}
function aheadOfSync({ db }, owner, value) {
  const incoming = validValue(value);
  const mine = readValue(db);
  return Boolean(incoming && mine && newer(mine, incoming) && JSON.stringify(mine) !== JSON.stringify(incoming));
}

// ---- The sessions of this machine, as the steward needs them (routes/terminal.js) ----
function createSessionsPort({ db, terminals = () => require('../routes/terminal'), settingsFiles = null }) {
  const t = () => terminals();
  const taskAlive = taskId => Boolean(db.prepare('SELECT 1 FROM tasks WHERE id = ? AND archived_at IS NULL').get(Number(taskId)));
  const exists = (taskId, terminalId) => taskAlive(taskId) && t().isChatRow(Number(taskId), terminalId);
  const configure = (taskId, terminalId, patch) => {
    const adapter = t().chatAdapter;
    const row = adapter.row(Number(taskId), terminalId);
    if (!row) return;
    adapter.saveSettings(Number(taskId), terminalId, { ...row.settings, ...patch });
  };
  return {
    taskAlive,
    exists,
    create: (taskId, title) => t().createTerminal(Number(taskId), { agent: 'claude', ui: 'chat', title }).terminal_id,
    configure,
    mode: (taskId, terminalId) => { const row = t().chatAdapter.row(Number(taskId), terminalId); return (row && row.settings && row.settings.permission_mode) || null; },
    async setMode(taskId, terminalId, mode) { if (exists(taskId, terminalId)) await t().chats().choosePermission(Number(taskId), terminalId, mode); },
    // Why Claude Code itself would refuse "skip permissions" here: null, 'root' or 'disabled' (its own settings turn the mode off).
    bypassBlocked(user = null) {
      if (user === 'root' || (!user && typeof process.getuid === 'function' && process.getuid() === 0)) return 'root';
      let home = null;
      try { home = t().chatAdapter.claudeHome(); } catch { home = null; }
      const files = settingsFiles || [
        '/Library/Application Support/ClaudeCode/managed-settings.json', '/etc/claude-code/managed-settings.json', ...(home ? [path.join(home, 'settings.json')] : []),
      ];
      return files.some(file => {
        try { return JSON.parse(fs.readFileSync(file, 'utf8')).permissions.disableBypassPermissionsMode === 'disable'; } catch { return false; }
      }) ? 'disabled' : null;
    },
    async setModel(taskId, terminalId, model) {
      if (!exists(taskId, terminalId)) return;
      if (model) await t().chats().settings(Number(taskId), terminalId, { model });
      else configure(taskId, terminalId, { model: null });
    },
    state(taskId, terminalId) {
      if (!exists(taskId, terminalId)) return 'missing';
      const chat = t().chats().get(Number(taskId), terminalId);
      const state = chat ? chat.state : 'none';
      if (state === 'waiting') return 'waiting';
      if (state === 'starting' || state === 'running') return 'working';
      return state === 'stopped' || state === 'error' ? 'stopped' : 'idle';
    },
  };
}

// The managed folder of the steward, in the data folder.
const defaultFolder = () => path.join(require('../lib/data-home').paths().root, 'steward');

// db, service (services/attention.js of this engine), commands() (services/attention-commands.js), assignees(), messages() (services/session-messages.js),
// main() (services/attention-main.js, or null), sessions (createSessionsPort), instance(), owner() (the person's login), folder(), and for the tests the
// clock and timers. `terminalUser()`: the user a root service starts sessions as, who must own the folder.
function createAttentionSteward({
  db, service, commands, assignees, messages, main = () => null, sessions = createSessionsPort({ db }), instance, owner, folder = defaultFolder,
  terminalUser = () => null, updates = () => null, node = process.execPath, install = path.resolve(__dirname, '..'), now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = console,
}) {
  const me = () => instance() || '';
  const read = () => readValue(db) || validValue({ at: 0 });
  const through = () => { const current = main(); return current && current.mode() === 'through' ? current : null; };
  const home = () => (through() ? through().status().instance_id : me());
  const here = state => Boolean(state.session) && state.session.instance === me();
  const bypassBlocked = () => (sessions.bypassBlocked ? sessions.bypassBlocked(terminalUser()) : null);
  // The person at the page, and the steward's own sends (which count against the limits of agents).
  const person = () => ({ owner: owner(), task_id: 0, terminal_id: 'page' });
  const asSteward = () => ({ owner: owner(), task_id: 0, terminal_id: 'steward' });

  function save(changes) {
    const before = read();
    const next = validValue({ ...before, ...changes, at: Math.max(now(), before.at + 1), by: me() });
    writeState(db, KEY, next);
    settingChanged(GROUP);
    announce();
    return next;
  }

  // ---- The folder ----
  function writeFiles() {
    const dir = folder();
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true, mode: 0o700 });
    const current = fs.existsSync(path.join(dir, 'CLAUDE.md')) ? fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8') : '';
    const fresh = current.split('\n', 1)[0] !== rules.VERSION_LINE;
    const files = [['CLAUDE.md', rules.rulesText(), 0o600, fresh], [path.join('.claude', 'settings.json'), rules.settingsJson(), 0o600, fresh || !fs.existsSync(path.join(dir, '.claude', 'settings.json'))],
      // The wrappers name the install and Node of now: written every time.
      ['t-attention', rules.wrapper({ node, script: path.join(install, 'scripts', 't-attention.js'), needs: 'TA_ATTENTION_TOKEN' }), 0o700, true],
      ['tcli', rules.wrapper({ node, script: path.join(install, 'scripts', 'tcli.js'), needs: 'TA_HOOK_URL' }), 0o700, true]];
    for (const [name, text, mode, write] of files) {
      if (!write) continue;
      fs.writeFileSync(path.join(dir, name), text, { mode });
      fs.chmodSync(path.join(dir, name), mode);
    }
    const user = terminalUser();
    if (user) for (const name of ['', '.claude', ...files.map(file => file[0])]) { try { fs.chownSync(path.join(dir, name), user.uid, user.gid); } catch { /* not root */ } }
    return dir;
  }

  function createTask(dir) {
    const login = owner();
    return db.transaction(() => {
      const info = db.prepare('INSERT INTO tasks (title, status, priority, md_path, work_dir, sort_order, user_id) VALUES (?, ?, ?, ?, ?, 0, ?)')
        .run(TASK_TITLE, 'todo', 'normal', path.join(dir, 'DESIGN.md'), dir, login);
      startWithoutDefaultTerminal(db, info.lastInsertRowid);
      return Number(info.lastInsertRowid);
    })();
  }

  // ---- The daily brief: an ordinary prompt schedule ----
  function ensureBrief() {
    const state = read();
    if (!here(state)) return;
    const { task, terminal } = state.session;
    const active = state.enabled && state.brief.enabled;
    const schedule = { kind: 'repeat', rule: { freq: 'daily', time: state.brief.time } };
    const thenAction = { kind: 'prompt', task_id: task, terminal_id: terminal, text: rules.BRIEF_PROMPT, busy_wait_min: BRIEF_WAIT_MIN };
    let item = service.getByRef(BRIEF_REF);
    if (!item) {
      if (!active) return;
      service.create({ title: BRIEF_TITLE, external_ref: BRIEF_REF, source: 'user', schedule, then_action: thenAction }, { actor: 'user', defaultSource: 'user' });
      return;
    }
    const action = item.then_action || {};
    const rule = (item.schedule && item.schedule.rule) || {};
    const patch = {
      ...(rule.freq !== 'daily' || rule.time !== state.brief.time ? { schedule } : {}),
      ...(String(action.task_id) !== String(task) || action.terminal_id !== terminal || action.kind !== 'prompt' ? { then_action: thenAction } : {}),
    };
    if (Object.keys(patch).length) item = service.update(item.id, patch, { actor: 'user' });
    if (active && item.paused_at) service.resume(item.id, { actor: 'user' });
    else if (!active && !item.paused_at) service.pause(item.id, { actor: 'user' });
  }

  // ---- The state, as the page reads it (on the home) ----
  function view() {
    const state = read();
    return {
      set_up: Boolean(state.session), session: state.session, enabled: state.enabled, tidy: state.tidy, brief: state.brief, model: state.model, voice: state.voice,
      permission_mode: state.permission_mode, bypass_blocked: bypassBlocked(),
      approvals: { level: state.approvals.level, always_ask: approvalRules.ALWAYS_ASK },
      state: here(state) ? sessions.state(state.session.task, state.session.terminal) : 'missing',
      home: home(),
    };
  }
  // The same wherever the page is: from the home when another engine holds the tasks.
  async function current() {
    const away = through();
    if (!away) return view();
    const answer = await away.handle({ method: 'GET', path: '/steward', auth: { kind: 'session' } });
    if (answer.status >= 400) throw fault((answer.body || {}).error || 'ATTENTION_MAIN_OFFLINE', (answer.body || {}).message || 'The main engine refused the request', answer.status);
    return answer.body.steward;
  }

  function readSettings(body) {
    const given = object(body);
    const out = {};
    for (const name of ['enabled', 'tidy']) {
      if (given[name] === undefined) continue;
      if (typeof given[name] !== 'boolean') throw invalid(`${name} must be true or false`);
      out[name] = given[name];
    }
    if (given.model !== undefined) {
      if (given.model !== null && given.model !== '' && (typeof given.model !== 'string' || !MODEL.test(given.model))) throw invalid('model is not a model name');
      out.model = given.model || null;
    }
    if (given.permission_mode !== undefined) {
      if (!PERMISSION_MODES.includes(given.permission_mode)) throw invalid(`permission_mode is one of: ${PERMISSION_MODES.join(', ')}`);
      if (given.permission_mode === 'bypassPermissions' && bypassBlocked()) throw fault('STEWARD_FULL_BLOCKED', 'Claude Code does not allow skipping permissions on this computer', 409);
      out.permission_mode = given.permission_mode;
    }
    if (given.voice !== undefined) {
      if (!isPlainObject(given.voice) || typeof given.voice.read !== 'boolean') throw invalid('voice is { read: true or false }');
      out.voice = { read: given.voice.read };
    }
    if (given.approvals !== undefined) {
      if (!isPlainObject(given.approvals) || !approvalRules.LEVELS.includes(given.approvals.level)) throw invalid(`approvals is { level: ${approvalRules.LEVELS.join(', ')} }`);
      out.approvals = { level: given.approvals.level };
    }
    const brief = given.brief === undefined ? {} : given.brief;
    if (!isPlainObject(brief)) throw invalid('brief is { enabled, time }');
    if (brief.enabled !== undefined && typeof brief.enabled !== 'boolean') throw invalid('brief.enabled must be true or false');
    const time = brief.time !== undefined ? brief.time : given.brief_time;
    if (time !== undefined && time !== null && !TIME.test(time)) throw invalid('The time of the daily brief is HH:MM');
    if (brief.enabled !== undefined || time !== undefined) {
      const before = read().brief;
      // `brief_time: null` (set-up) means no daily brief.
      out.brief = { enabled: brief.enabled !== undefined ? brief.enabled : time !== null, time: time || before.time };
    }
    return out;
  }

  // On the home. Does nothing while the session is there; else makes what is missing.
  async function setup(body) {
    const settings = readSettings(body);
    delete settings.enabled;
    const state = read();
    if (here(state) && sessions.exists(state.session.task, state.session.terminal)) return view();
    const dir = writeFiles();
    const task = here(state) && sessions.taskAlive(state.session.task) ? state.session.task : createTask(dir);
    const terminal = sessions.create(task, SESSION_TITLE);
    const model = settings.model !== undefined ? settings.model : state.model;
    // What the folder's settings do not list is asked, whatever the person's default for new sessions is.
    sessions.configure(task, terminal, { permission_mode: settings.permission_mode || state.permission_mode, ...(model ? { model } : {}) });
    save({ ...settings, session: { instance: me(), task, terminal }, enabled: true, model, set_up_at: new Date(now()).toISOString() });
    ensureBrief();
    return view();
  }

  async function patch(body) {
    const settings = readSettings(body);
    const state = read();
    if (!state.session) throw fault('STEWARD_NOT_SET_UP', 'The steward is not set up', 409);
    // Applied first: a session that cannot take it now keeps the stored choice as it was.
    if (settings.permission_mode !== undefined && here(state) && sessions.setMode) await sessions.setMode(state.session.task, state.session.terminal, settings.permission_mode);
    if (settings.model !== undefined && here(state)) await sessions.setModel(state.session.task, state.session.terminal, settings.model);
    save(settings);
    ensureBrief();
    return view();
  }

  // ---- The permission mode of its session ----
  // A change made inside the conversation (the chat's control, a request card's "allow and switch mode") is followed by the stored choice.
  function sessionMode(taskId, terminalId, mode) {
    const state = read();
    if (!here(state) || String(state.session.task) !== String(taskId) || state.session.terminal !== terminalId) return;
    if (PERMISSION_MODES.includes(mode) && mode !== state.permission_mode) save({ permission_mode: mode });
  }
  // Before a wake-up or a message: the choice made on another engine reaches the session here.
  async function applyMode() {
    const state = read();
    if (!here(state) || !sessions.mode || !sessions.exists(state.session.task, state.session.terminal)) return;
    const { task, terminal } = state.session;
    if ((sessions.mode(task, terminal) || 'default') === state.permission_mode) return;
    try { await sessions.setMode(task, terminal, state.permission_mode); }
    catch (error) { log.warn(`T-Attention steward: its permission mode was not applied: ${error.message}`); }
  }

  // ---- Messages into its session ----
  const targetOf = session => `${session.instance}/${session.task}:${session.terminal}`;
  async function ready() {
    const steward = await current();
    if (!steward.set_up) throw fault('STEWARD_NOT_SET_UP', 'The steward is not set up', 409);
    if (!steward.enabled) throw fault('STEWARD_OFF', 'The steward is not woken now. Turn it on in its settings.', 409);
    return steward;
  }
  function textOf(value) {
    const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim() : '';
    if (!text || text.length > TEXT_MAX) throw invalid(`text is 1 to ${TEXT_MAX} characters`);
    return text;
  }
  function viaOf(value) {
    if (value !== undefined && value !== 'text' && value !== 'voice') throw invalid("via must be 'text' or 'voice'");
  }
  // POST /steward/messages: the person's words to the steward, as they are, or about one task.
  async function message(body) {
    const given = object(body);
    const text = textOf(given.text);
    viaOf(given.via);
    const steward = await ready();
    const spoken = given.via === 'voice';
    let header = spoken ? rules.voiceHeader() : null;
    let about = null;
    if (given.about !== undefined && given.about !== null) {
      if (!Number.isSafeInteger(given.about) || given.about < 1) throw invalid('about names a task');
      header = rules.aboutHeader(await commands().items.get(given.about), { voice: spoken });
      about = { item: given.about, via: spoken ? 'voice' : 'text' };
    }
    await applyMode();
    return { run: await commands().post(person(), { target: targetOf(steward.session), header, text, about }) };
  }
  // POST /steward/auto: a text given to "Auto".
  async function auto(body) {
    const given = object(body);
    const text = textOf(given.text);
    viaOf(given.via);
    const tag = given.tag === undefined || given.tag === null || given.tag === '' ? null : given.tag;
    if (tag !== null && (typeof tag !== 'string' || tag.length > 40)) throw invalid('tag is a short text');
    const steward = await ready();
    await applyMode();
    return { run: await commands().post(person(), { target: targetOf(steward.session), header: rules.autoHeader({ tag }), text }) };
  }

  // ---- Permission requests of other sessions ----
  const approvals = createStewardApprovals({
    read, here: state => here(state) && !through(), exists: (task, terminal) => sessions.exists(task, terminal), service, updates, now, setTimer, clearTimer, log,
    assigneeName: item => ((assignees().get(String((item.context || {}).assignee || '')) || {}).name || null),
    async post(header, text, wanted) {
      const state = read();
      await applyMode();
      return wanted() ? commands().post(asSteward(), { target: targetOf(state.session), header, text }) : null;
    },
    cancel: runId => messages().cancel(asSteward(), runId),
  });
  // A request of a chat session of this engine (routes/terminal.js). A failure here leaves the request to the person.
  function offerPermission(event) {
    try { return approvals.offer(event); } catch (error) {
      log.warn(`T-Attention steward: a permission request was not offered: ${error.message}`);
      return null;
    }
  }
  function allow(auth, ref) {
    onlySteward(auth);
    return approvals.allow(ref);
  }
  function leave(auth, ref, body) {
    onlySteward(auth);
    return approvals.leave(ref, body);
  }
  const holdReport = (externalRef, body) => approvals.holdReport(externalRef, body);
  // Today's decisions, for the daily brief.
  function approvalsToday() {
    const from = new Date(now());
    from.setHours(0, 0, 0, 0);
    const rows = db.prepare(`SELECT data FROM attention_events WHERE at >= ? AND data LIKE '%"kind":"approval"%'`).all(from.toISOString());
    const count = decision => rows.filter(row => { try { return JSON.parse(row.data).decision === decision; } catch { return false; } }).length;
    return { allowed: count('allow'), left: count('leave') + count('timeout') };
  }

  // ---- The commands of the steward ----
  function isSteward(auth) {
    const tagent = auth && auth.kind === 'token' && auth.tagent;
    if (!tagent) return false;
    const { session } = read();
    return Boolean(session) && String(tagent.task_id) === String(session.task) && tagent.terminal_id === session.terminal && (tagent.instance || me()) === session.instance;
  }
  const onlySteward = auth => { if (!isSteward(auth)) throw fault('STEWARD_ONLY', 'Only the steward of T-Attention may do this', 403); };
  function assigneeOf(value) {
    const name = typeof value === 'string' ? value.trim() : '';
    const found = assignees().get(name) || assignees().list().find(entry => entry.name.toLowerCase() === name.toLowerCase());
    if (!found) throw fault('ASSIGNEE_NOT_FOUND', 'No such assignee', 404);
    const own = read().session;
    if (own && found.session.instance === own.instance && found.session.task === own.task && found.session.terminal === own.terminal) throw invalid('That assignee is the steward itself');
    return found;
  }
  // An instruction on a task that asks would be read as the answer.
  const asks = item => item.status === 'waiting_user';
  async function send(auth, body) {
    onlySteward(auth);
    const given = object(body);
    const assignee = assigneeOf(given.to);
    let into = null;
    if (given.into !== undefined && given.into !== null) {
      into = Number(given.into);
      if (!Number.isSafeInteger(into) || into < 1) throw invalid('into names a task');
      if (asks(await commands().items.get(into))) throw mayNot('answer what a task asks');
    }
    const tag = given.tag || null;
    const sent = await commands().command(asSteward(), assignee.id, { text: given.text, tag, to: into === null ? 'new' : { item: into } }, { by: 'steward' });
    return { filed: sent.filed, item: sent.item, event: sent.event, assignee: { id: assignee.id, name: assignee.name }, run: sent.run };
  }
  async function handout(auth, body) {
    onlySteward(auth);
    const given = object(body);
    const id = Number(given.id);
    if (!Number.isSafeInteger(id) || id < 1) throw invalid('id names a task');
    const assignee = assigneeOf(given.to);
    const item = await commands().items.get(id);
    if (!own(item) && (item.status === 'waiting_user' || item.status === 'review')) throw mayNot('move a task that waits for the person');
    return commands().handout(asSteward(), id, { assignee: assignee.id }, { by: 'steward' });
  }

  // GET /assignees/overview: every assignee with the state of its session and its open tasks.
  async function overview() {
    const list = assignees().list();
    const items = list.length ? await commands().items.list() : [];
    let found = { engines: [], sessions: [] };
    if (list.length) { try { found = await messages().list(person(), { all: true }); } catch (error) { log.warn(`T-Attention steward: the sessions could not be listed: ${error.message}`); } }
    const stateOf = session => {
      const entry = found.sessions.find(one => one.instance_id === session.instance && Number(one.task_id) === session.task && one.terminal_id === session.terminal);
      if (!entry) return found.engines.some(engine => engine.instance_id === session.instance && !engine.error) ? 'missing' : 'unknown';
      if (entry.state === 'busy') return entry.asking ? 'waiting' : 'working';
      return entry.state === 'deleted' ? 'missing' : entry.state;
    };
    const holder = home();
    const belongs = (item, assignee) => {
      const context = item.context || {};
      if (context.assignee) return context.assignee === assignee.id;
      const tagent = context.tagent;
      return Boolean(tagent) && String(tagent.task_id) === String(assignee.session.task) && tagent.terminal_id === assignee.session.terminal && (tagent.instance || holder) === assignee.session.instance;
    };
    const open = items.filter(item => !FINISHED.has(item.status) && !(item.context && item.context.steward));
    return {
      approvals_today: approvalsToday(),
      assignees: list.map(assignee => ({
        id: assignee.id, name: assignee.name, short: assignee.short, tags: assignee.tags, state: stateOf(assignee.session),
        tasks: open.filter(item => belongs(item, assignee)).slice(0, OPEN_TASKS_MAX).map(item => ({ id: item.id, status: item.status, title: item.title })),
      })),
    };
  }

  // ---- What the steward's token may not do ----
  const own = item => Boolean(item && item.context && (item.context.steward || item.context.steward_made));
  function mayNot(what) {
    return fault('STEWARD_MAY_NOT', `The steward may not ${what}. The person does that, on the task in T-Attention.`, 403);
  }
  const ROUTE_TASK = /^\/(\d{1,15})(?:\/([a-z-]+(?:\/[a-z]+)?))?\/?$/i;
  async function itemOf(route) {
    const byRef = /^\/by-ref\/([^/]+)\/?$/i.exec(route);
    if (byRef) { try { return service.getByRef(decodeURIComponent(byRef[1])); } catch { return null; } }
    const task = ROUTE_TASK.exec(route);
    if (!task) return null;
    try { return await commands().items.get(Number(task[1])); } catch { return null; } // the route answers that itself
  }
  // Throws 403 STEWARD_MAY_NOT for a request of the steward's token that only the person may make. { method, path (as the router reads it), body }.
  async function guard({ method, path: route, body }) {
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    const given = object(body);
    const tail = String((ROUTE_TASK.exec(route) || [])[2] || '').toLowerCase();
    if (method === 'DELETE' || tail === 'undoable-delete') throw mayNot('delete a task');
    if (/^\/copies(?:\/|$)/i.test(route)) throw mayNot('change the copy of another engine\'s task');
    if (tail === 'say' || tail === 'say/record') throw mayNot('answer for the person');
    if (tail === 'report/checks') throw mayNot('tick the steps of a report');
    if (tail === 'undo-delete') throw mayNot('bring back a deleted task');
    if (given.then_action && given.then_action.kind === 'prompt') throw mayNot('schedule a prompt for a session');
    const item = await itemOf(route);
    if (!item || own(item)) return;
    const waits = item.status === 'waiting_user';
    const inReview = item.status === 'review';
    if ((tail === 'run-now' || tail === 'resume') && item.then_action && item.then_action.kind === 'prompt') throw mayNot('send a scheduled prompt to a session');
    if ((tail === 'snooze' || tail === 'restore' || tail === 'stop-waiting' || tail === 'run-now') && (waits || inReview)) throw mayNot('move a task that waits for the person');
    if (tail === 'join') { if (waits || inReview) throw mayNot('join a task that waits for the person'); return; }
    if ('context' in given && (given.context === null || ['tagent', 'assignee', 'command', 'ask', 'report', 'pending'].some(key => key in object(given.context)))) {
      throw mayNot('change which session a task belongs to, or what it asks or reports, through its context');
    }
    if (!waits && !inReview) return;
    const status = given.status || (given.ask ? 'waiting_user' : given.report ? 'review' : null);
    if (status && status !== item.status) throw mayNot(inReview ? 'confirm or send back a report' : 'mark another agent\'s waiting task handled');
    if ((waits && given.ask === null) || (inReview && given.report === null)) throw mayNot('take away what a task asks or reports');
    if ('schedule' in given) throw mayNot('change the schedule of a task that waits for the person');
  }

  // ---- Rewriting: tasks that came to wait or to review without the stored parts ----
  const collected = new Map(); // id -> 'ask' | 'report'
  let timer = null;
  let sentTimes = [];
  let dropped = 0;
  function kindOf(item) {
    const context = item.context || {};
    if (own(item) || String(item.external_ref || '').startsWith('steward:')) return null;
    if (item.status === 'review') return context.report ? null : 'report';
    if (item.status !== 'waiting_user' || context.ask) return null;
    // A sign-in check, a restart, a schedule that failed, an error and a permission prompt are never rewritten.
    if (item.source === 'access-log' || item.source === 'restart') return null;
    const action = item.schedule_state === 'due' ? item.then_action : null;
    if (action && (action.kind === 'prompt' || action.kind === 'script')) return null;
    return !context.pending || context.pending.kind === 'question' ? 'ask' : null;
  }
  const tidying = state => here(state) && state.enabled && state.tidy && !through();
  function collect(change) {
    if (!change || !change.item || change.kind === 'deleted') return;
    const { item, previous } = change;
    if (previous && previous.status === item.status) return;
    const kind = kindOf(item);
    if (!kind || !tidying(read())) { collected.delete(item.id); return; }
    collected.set(item.id, kind);
    if (!timer) {
      timer = setTimer(() => { timer = null; flush().catch(error => log.warn(`T-Attention steward: a wake-up was not sent: ${error.message}`)); }, TIDY_DELAY_MS);
      if (timer && timer.unref) timer.unref();
    }
  }
  async function flush() {
    const ids = [...collected.keys()];
    collected.clear();
    const state = read();
    if (!tidying(state)) return;
    const entries = ids.map(id => service.get(id)).filter(Boolean).map(item => ({ id: item.id, kind: kindOf(item) })).filter(entry => entry.kind);
    if (!entries.length) return;
    sentTimes = sentTimes.filter(time => now() - time < HOUR);
    const over = sentTimes.length >= TIDY_PER_HOUR ? entries.length : Math.max(0, entries.length - TIDY_IDS_MAX);
    if (over) { dropped += over; log.warn(`T-Attention steward: ${over} task(s) not sent for rewriting, over the limit (${dropped} since the start)`); }
    if (over === entries.length) return;
    sentTimes.push(now());
    await applyMode();
    await commands().post(asSteward(), { target: targetOf(state.session), text: rules.tidyLine(entries.slice(0, TIDY_IDS_MAX)) });
  }

  // The brief's schedule keeps the prompt it was made with; a newer wording reaches it here.
  function renewBriefPrompt() {
    const item = service.getByRef(BRIEF_REF);
    const action = item && item.then_action;
    if (action && action.kind === 'prompt' && action.text !== rules.BRIEF_PROMPT) service.update(item.id, { then_action: { ...action, text: rules.BRIEF_PROMPT } }, { actor: 'user' });
  }

  let unsubscribe = null;
  let unwatch = null;
  function start() {
    if (unsubscribe) return;
    unsubscribe = service.onChange(collect);
    unwatch = onChange(() => approvals.check());
    const state = read();
    if (!here(state)) return;
    try { renewBriefPrompt(); } catch (error) { log.warn(`T-Attention steward: the daily brief was not updated: ${error.message}`); }
    try { writeFiles(); } catch (error) { log.warn(`T-Attention steward: its folder could not be written: ${error.message}`); }
    // No process runs yet: the stored settings of the session are enough.
    try { sessions.configure(state.session.task, state.session.terminal, { permission_mode: state.permission_mode }); } catch (error) { log.warn(`T-Attention steward: its permission mode was not applied: ${error.message}`); }
  }
  function stop() {
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    if (unwatch) unwatch();
    unwatch = null;
    approvals.stop();
    if (timer) clearTimer(timer);
    timer = null;
    collected.clear();
  }

  return { view, current, sessionMode, setup, patch, message, auto, send, handout, overview, offerPermission, holdReport, allow, leave, isSteward, guard, start, stop, writeFiles, onChange, limits: PERSON_LIMITS };
}

let shared = null;
function getAttentionSteward() {
  if (shared) return shared;
  const db = require('../db');
  shared = createAttentionSteward({
    db,
    service: require('./attention').defaultService(),
    commands: () => require('./attention-commands').getAttentionCommands(),
    assignees: () => require('./attention-assignees').getAttentionAssignees(),
    messages: () => require('./session-messages').getSessionMessages(),
    main: () => require('./attention-main').getAttentionMain(),
    instance: () => require('./engine-identity').getEngineIdentity().engine_id,
    owner: () => require('./single-user').ensureSingleUser(db).login,
    terminalUser: () => require('../lib/terminal-user').resolveTerminalUser().user || null,
    updates: () => require('./attention-updates').getAttentionUpdates(),
  });
  return shared;
}

module.exports = { createAttentionSteward, createSessionsPort, getAttentionSteward, validValue, exportForSync, importFromSync, aheadOfSync, KEY, GROUP, BRIEF_REF };
