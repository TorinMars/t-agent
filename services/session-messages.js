'use strict';
// `tcli session` ("tcli session" in docs/design/tcli.md): an agent session sends a message to another session of the same person, on this engine or on a linked
// one, and the session is opened when it is not running. The delivery is the scheduled prompts' own (services/prompt-delivery.js on this engine; on another engine
// its prompt host, POST /v1/attention/prompt-runs, followed by remotePrompts().deliver of services/attention-main.js), so a message waits for a busy session,
// starts a stopped one, continues a deleted one's conversation in a new terminal (or starts a new conversation with the note in front) exactly as a scheduled
// prompt does. This module adds what a message between agents needs:
//   - the target: `<task>:<terminal>`, `<engine>/<task>:<terminal>`, or a title ("task title", "task title / terminal title", a terminal title), resolved over the
//     sessions of this engine (services/session-directory.js) and of the linked engines that are online (GET /v1/tcli/sessions);
//   - the refusals: the caller's own terminal, a plain shell without `shell: true`, an archived task;
//   - the guards against loops and floods (per sender terminal and per sender -> target pair, in memory);
//   - the origin line in front of the text, so the receiving agent knows who wrote and how to answer;
//   - the record: a note on the T-Attention task of the target's conversation (the Claude listener's `ref:claude:<id>`), when there is one;
//   - the runs: a send is a run the CLI follows with a long poll and can cancel (Ctrl-C) before the text is typed.
// The caller is { owner (the login that owns the caller's task), task_id, terminal_id } of a verified terminal token (routes/tcli-session.js).
const { renameCommand } = require('../lib/chat-command-places');
const crypto = require('node:crypto');

const TEXT_MAX = 4000; // the prompt limit of the prompt host (services/attention-prompt-host.js), the origin line included
const MAP_TEXT_MAX = 20000; // a message sent from a mind map (docs/design/mind-map-session-links.md); the prompt host takes a little more for the origin line
// A person's own sends from a mind map are not a loop between agents: the same guard, with room for working through a list.
const PERSON_LIMITS = Object.freeze({ senderPerMinute: 30, senderPerHour: 300, pairPerHour: 300 });
const WAIT_DEFAULT_MIN = 10;
const WAIT_MAX_MIN = 240;
// Agents may message each other, so a ping-pong must end. A sender terminal sends at most 10 messages a minute and 60 an hour, and at most 20 an hour to one
// target. A real exchange is a turn per message (a minute or more each); a loop that answers at once hits the pair limit within the hour, and a sender that
// fans out to many sessions hits the minute limit.
const LIMITS = Object.freeze({ senderPerMinute: 10, senderPerHour: 60, pairPerHour: 20 });
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const RUN_KEEP_MS = HOUR; // an ended run is kept this long for its CLI to read
const MAX_RUNS = 200;
const MAX_WAIT_MS = 25_000;
const CANCEL_WAIT_MS = 10_000;
const LIST_TIMEOUT_MS = 10_000;
const RECORD_TIMEOUT_MS = 5_000;
const IDS = /^(\d{1,15}):([A-Za-z0-9_-]{1,64})$/;
const RUN_ID = /^sm_[0-9a-f]{16}$/;

class SessionError extends Error {
  constructor(code, message, statusCode = 400, extra = {}) { super(message); this.code = code; this.statusCode = statusCode; this.extra = extra; }
}

const oneLine = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const same = (a, b) => oneLine(a, 400).toLowerCase() === oneLine(b, 400).toLowerCase();

// The origin line typed in front of a message (not for a shell, and not with `plain`).
function originLine({ engine, taskId, terminalId, taskTitle, terminalTitle }) {
  const name = [oneLine(taskTitle, 60), oneLine(terminalTitle, 40)].filter(Boolean).join(' / ') || 'another session';
  return `[Message via tcli from "${name.replace(/"/g, "'")}" (${engine}/${taskId}:${terminalId}); answer with tcli session send if a reply is wanted]`;
}

function createSessionMessages({
  directory, delivery, remote, peers = () => [], request, identity, record = null, senderNames = () => ({ task_title: '', title: '' }),
  now = () => Date.now(), limits = LIMITS, randomId = () => `sm_${crypto.randomBytes(8).toString('hex')}`, log = console,
} = {}) {
  const get = value => (typeof value === 'function' ? value() : value);
  const runs = new Map(); // run id -> { owner, target, view, handle, endedAt, waiters: Set }
  const hits = new Map(); // limiter key -> [ms]

  // ---- Engines ----
  function engines(owner) {
    const me = identity();
    let linked = [];
    try { linked = peers(owner) || []; } catch { linked = []; }
    return [{ local: true, name: me.name, instance_id: me.instance_id, online: true }, ...linked.map(peer => ({ local: false, name: peer.name, instance_id: peer.instanceId || null, online: Boolean(peer.online), peer }))];
  }
  function namedEngine(list, name) {
    const found = list.filter(engine => same(engine.name, name) || (engine.instance_id && engine.instance_id === name));
    if (found.length > 1) throw new SessionError('ENGINE_AMBIGUOUS', `Several linked engines are named "${oneLine(name, 80)}"; use the engine's instance id`, 409, { candidates: found.map(engine => ({ name: engine.name, instance_id: engine.instance_id })) });
    return found[0] || null;
  }
  async function sessionsOf(engine, owner, { all = false, taskId = null } = {}) {
    if (engine.local) return directory.list({ owner, all, taskId });
    if (!engine.online) throw new SessionError('ENGINE_OFFLINE', `${engine.name} is offline`, 503, { engine: engine.name });
    const query = new URLSearchParams();
    if (all) query.set('all', '1');
    if (taskId !== null && taskId !== undefined) query.set('task', String(taskId));
    const text = query.toString();
    try {
      const answer = await request(engine.peer.baseUrl, `/v1/tcli/sessions${text ? `?${text}` : ''}`, engine.peer.token, { timeoutMs: LIST_TIMEOUT_MS });
      return Array.isArray(answer && answer.sessions) ? answer.sessions : [];
    } catch (error) {
      const status = error && error.statusCode;
      if (status === 404 || status === 405) throw new SessionError('ENGINE_NEEDS_UPDATE', `${engine.name} needs an update of T-Agent for tcli session`, 501, { engine: engine.name });
      if (status === 401 || status === 403) throw new SessionError('ENGINE_UNAUTHORIZED', `${engine.name} refused the service link`, 502, { engine: engine.name });
      throw new SessionError('ENGINE_OFFLINE', `${engine.name} cannot be reached`, 503, { engine: engine.name });
    }
  }
  const describe = (engine, entry, caller) => ({
    engine: engine.name, instance_id: engine.instance_id, target: `${engine.name}/${entry.task_id}:${entry.terminal_id}`, ...entry,
    ...(engine.local && Number(entry.task_id) === Number(caller.task_id) && entry.terminal_id === caller.terminal_id ? { self: true } : {}),
  });

  // ---- List ----
  // { all, engine (a name or instance id), task (an id, or a part of a title, any case) } -> { engines: [{ name, instance_id, local, online, error?, message? }], sessions }
  async function list(caller, { all = false, engine: engineName = null, task = null } = {}) {
    const known = engines(caller.owner);
    let asked = known;
    if (engineName) {
      const one = namedEngine(known, engineName);
      if (!one) throw new SessionError('ENGINE_NOT_FOUND', `No linked engine is named "${oneLine(engineName, 80)}"`, 404);
      asked = [one];
    }
    const taskText = task === null || task === undefined ? '' : String(task).trim();
    const taskId = /^\d{1,15}$/.test(taskText) ? Number(taskText) : null;
    const results = await Promise.all(asked.map(async engine => {
      try { return { engine, sessions: await sessionsOf(engine, caller.owner, { all, taskId }) }; } catch (error) { return { engine, error }; }
    }));
    const sessions = [];
    const enginesOut = [];
    for (const { engine, sessions: found, error } of results) {
      enginesOut.push({ name: engine.name, instance_id: engine.instance_id, local: engine.local, online: engine.online, ...(error ? { error: error.code || 'ENGINE_OFFLINE', message: error.message } : {}) });
      for (const entry of found || []) {
        if (!all && (entry.state === 'deleted' || entry.task_archived)) continue;
        if (taskText && taskId === null && !oneLine(entry.task_title, 400).toLowerCase().includes(taskText.toLowerCase())) continue;
        sessions.push(describe(engine, entry, caller));
      }
    }
    return { engines: enginesOut, sessions };
  }

  // ---- Resolve ----
  async function resolve(caller, target, { allowSelf = false } = {}) {
    const text = oneLine(target, 400);
    if (!text) throw new SessionError('INVALID_TARGET', 'Name the session: <task>:<terminal>, <engine>/<task>:<terminal>, or a title (tcli session list)', 400);
    const known = engines(caller.owner);
    let engine = null;
    let rest = text;
    const slash = text.indexOf('/');
    if (slash > 0 && text[slash - 1] !== ' ') {
      const named = namedEngine(known, text.slice(0, slash));
      if (named) { engine = named; rest = text.slice(slash + 1).trim(); }
    }
    const ids = IDS.exec(rest);
    if (ids) {
      const where = engine || known[0];
      const found = (await sessionsOf(where, caller.owner, { taskId: Number(ids[1]) })).find(entry => entry.terminal_id === ids[2]);
      if (!found) throw new SessionError('SESSION_NOT_FOUND', `No session ${where.name}/${ids[1]}:${ids[2]} (tcli session list --all shows the sessions)`, 404);
      return { engine: where, entry: found };
    }
    const asked = engine ? [engine] : known.filter(candidate => candidate.online);
    const skipped = engine ? [] : known.filter(candidate => !candidate.online).map(candidate => candidate.name);
    const lists = await Promise.all(asked.map(async where => {
      try { return { where, sessions: await sessionsOf(where, caller.owner, {}) }; } catch (error) { if (engine) throw error; skipped.push(where.name); return { where, sessions: [] }; }
    }));
    const all = [];
    for (const { where, sessions } of lists) for (const entry of sessions) if (entry.state !== 'deleted' && !entry.task_archived) all.push({ engine: where, entry });
    const isSelf = ({ engine: where, entry }) => !allowSelf && where.local && Number(entry.task_id) === Number(caller.task_id) && entry.terminal_id === caller.terminal_id;
    // "task title / terminal title" (any " / " may be the split), then a task title or a terminal title.
    let found = [];
    for (let at = rest.indexOf(' / '); at >= 0 && !found.length; at = rest.indexOf(' / ', at + 1)) {
      const taskPart = rest.slice(0, at);
      const terminalPart = rest.slice(at + 3);
      found = all.filter(({ entry }) => same(entry.task_title, taskPart) && same(entry.title, terminalPart));
    }
    if (!found.length) {
      const byTask = all.filter(({ entry }) => same(entry.task_title, rest));
      const byTerminal = all.filter(({ entry }) => same(entry.title, rest));
      // A task title names the task's agent session when it has one (a message is for an agent; a shell is named by its own title).
      const agents = byTask.filter(item => item.entry.agent === 'claude' && !isSelf(item));
      found = [...(agents.length ? agents : byTask), ...byTerminal.filter(item => !byTask.some(other => other.entry === item.entry))];
    }
    const others = found.filter(item => !isSelf(item));
    if (found.length && !others.length) throw new SessionError('SESSION_SELF', 'That is this session itself: a message to it would be typed into your own conversation', 409);
    const offline = skipped.length ? ` (not searched: ${skipped.join(', ')} ${skipped.length === 1 ? 'is' : 'are'} offline)` : '';
    if (!others.length) throw new SessionError('SESSION_NOT_FOUND', `No session matches "${oneLine(rest, 120)}"${offline}; see tcli session list`, 404);
    if (others.length > 1) {
      throw new SessionError('SESSION_AMBIGUOUS', `${others.length} sessions match "${oneLine(rest, 120)}"; name one by its id`, 409, {
        candidates: others.slice(0, 20).map(({ engine: where, entry }) => ({ target: `${where.name}/${entry.task_id}:${entry.terminal_id}`, task_title: entry.task_title, title: entry.title, agent: entry.agent, state: entry.state })),
      });
    }
    return others[0];
  }

  // ---- Guards ----
  function recent(key, windowMs) {
    const at = now();
    const list = (hits.get(key) || []).filter(time => at - time < windowMs);
    if (list.length) hits.set(key, list); else hits.delete(key);
    return list;
  }
  function checkLimits(senderKey, pairKey, limits) {
    const rules = [[`s|${senderKey}`, limits.senderPerMinute, MINUTE, 'a minute'], [`s|${senderKey}`, limits.senderPerHour, HOUR, 'an hour'], [`p|${pairKey}`, limits.pairPerHour, HOUR, 'an hour to one session']];
    for (const [key, limit, windowMs, what] of rules) {
      const list = recent(key, windowMs);
      if (list.length >= limit) {
        const retryAfter = Math.max(1, Math.ceil((list[0] + windowMs - now()) / 1000));
        throw new SessionError('SESSION_RATE_LIMITED', `This session sent ${limit} messages in ${what} (the limit against loops between agents); wait ${retryAfter} s, and do not answer an answer in a loop`, 429, { retry_after: retryAfter, limit, window: what });
      }
    }
  }
  function noteHit(senderKey, pairKey) {
    const at = now();
    for (const key of [`s|${senderKey}`, `p|${pairKey}`]) hits.set(key, [...(hits.get(key) || []), at]);
    if (hits.size > 5000) for (const key of [...hits.keys()].slice(0, 1000)) hits.delete(key);
  }

  // ---- Runs ----
  function prune() {
    const at = now();
    for (const [id, run] of runs) if (run.endedAt && at - run.endedAt > RUN_KEEP_MS) runs.delete(id);
    for (const [id, run] of runs) { if (runs.size <= MAX_RUNS) break; if (run.endedAt) runs.delete(id); }
  }
  const wakeAll = run => { for (const wake of [...run.waiters]) wake(); run.waiters.clear(); };
  const waitFor = (run, ms) => new Promise(resolve => {
    if (run.endedAt || ms <= 0) { resolve(); return; }
    const timer = setTimeout(done, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
    function done() { clearTimeout(timer); run.waiters.delete(done); resolve(); }
    run.waiters.add(done);
  });
  const viewOf = (id, run) => ({ id, ...run.view, target: run.target });

  async function writeRecord(conversation, note) {
    if (!record || !conversation) return false;
    try {
      return Boolean(await Promise.race([Promise.resolve(record({ conversation, text: note })), new Promise(resolve => { const timer = setTimeout(() => resolve(false), RECORD_TIMEOUT_MS); if (timer.unref) timer.unref(); })]));
    } catch (error) { log.warn(`[tcli session] the message was not recorded on the session's task: ${error.message}`); return false; }
  }

  // body: { target, text, wait_min?, open? (default true), shell?, plain? } -> { run_id, state: 'waiting', target }
  // `options` is for the server's own callers, never the request: { origin (the line in front of the text instead of the one of tcli), note (the record's first
  // words), textMax, limits, live (a deleted session is not continued), onEnd(view) (told when the run ends, before status() answers it) }.
  // Everything send() refuses before it starts a delivery: the body, the target and the limits.
  async function prepare(caller, body, options) {
    const textMax = options.textMax || TEXT_MAX;
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    if (typeof given.text !== 'string' || !given.text.trim()) throw new SessionError('TEXT_REQUIRED', 'The message is empty', 400);
    if (given.text.length > textMax) throw new SessionError('TEXT_TOO_LONG', `The message is at most ${textMax} characters`, 400);
    let wait = WAIT_DEFAULT_MIN;
    if (given.wait_min !== undefined && given.wait_min !== null) {
      if (!Number.isInteger(given.wait_min) || given.wait_min < 0 || given.wait_min > WAIT_MAX_MIN) throw new SessionError('INVALID_WAIT', `The wait is 0 to ${WAIT_MAX_MIN} minutes`, 400);
      wait = given.wait_min;
    }
    const { engine, entry } = await resolve(caller, given.target);
    if (options.live && entry.state === 'deleted') throw new SessionError('SESSION_NOT_FOUND', 'Session not found', 404);
    if (engine.local && Number(entry.task_id) === Number(caller.task_id) && entry.terminal_id === caller.terminal_id) throw new SessionError('SESSION_SELF', 'That is this session itself: a message to it would be typed into your own conversation', 409);
    if (entry.task_archived) throw new SessionError('SESSION_TASK_ARCHIVED', `The task "${oneLine(entry.task_title, 80)}" is archived; restore it first. tcli never makes a new task`, 409);
    if (entry.agent !== 'claude' && given.shell !== true) throw new SessionError('SESSION_SHELL', 'That session is a plain shell: the text would run as a command. Add --shell only when the user asked for a command there', 409);
    const me = identity();
    const senderKey = `${me.instance_id}|${caller.task_id}|${caller.terminal_id}`;
    const pairKey = `${senderKey}>${engine.instance_id}|${entry.task_id}|${entry.terminal_id}`;
    checkLimits(senderKey, pairKey, options.limits || limits);
    return { given, wait, engine, entry, me, senderKey, pairKey };
  }
  // Whether send() would be refused now; nothing is sent or counted.
  const check = async (caller, body = {}, options = {}) => { await prepare(caller, body, options); };
  async function send(caller, body = {}, options = {}) {
    const { given, wait, engine, entry, me, senderKey, pairKey } = await prepare(caller, body, options);
    let names = { task_title: '', title: '' };
    try { names = senderNames(caller.task_id, caller.terminal_id) || names; } catch { /* the ids are enough */ }
    // `/rename <name>` is a command for the session, not a message: it goes as typed, so it renames.
    const origin = given.plain === true || entry.agent !== 'claude' || renameCommand(given.text)?.name ? '' : `${options.origin || originLine({ engine: me.name, taskId: caller.task_id, terminalId: caller.terminal_id, taskTitle: names.task_title, terminalTitle: names.title })}\n`;
    const text = `${origin}${given.text}`;
    if (!options.textMax && text.length > TEXT_MAX) throw new SessionError('TEXT_TOO_LONG', `The message is ${text.length} characters with its origin line; at most ${TEXT_MAX} (shorten it, or add --plain)`, 400);
    const target = { engine: engine.name, instance_id: engine.instance_id, task_id: Number(entry.task_id), task_title: entry.task_title, terminal_id: entry.terminal_id, title: entry.title, agent: entry.agent, state: entry.state };
    const order = {
      task_id: Number(entry.task_id), terminal_id: entry.terminal_id, text, busy_wait_min: wait, title: oneLine(entry.title, 40) || null,
      agent_session: entry.conversation ? { agent: 'claude', id: String(entry.conversation) } : null, ...(given.open === false ? { open: false } : {}),
    };
    prune();
    const id = randomId();
    const run = { owner: senderKey, target, view: { state: 'waiting', terminal_id: entry.terminal_id, rebound: false, resumed: false, started: false, wait_until: null }, handle: null, endedAt: 0, waiters: new Set() };
    runs.set(id, run);
    const note = `${options.note || `Message from ${oneLine([names.task_title, names.title].filter(Boolean).join(' / '), 120) || 'another session'} (${me.name}/${caller.task_id}:${caller.terminal_id}) via tcli`}: ${oneLine(given.text, 200)}`;
    const hooks = {
      onProgress: info => {
        run.view = { ...run.view, wait_until: info.wait_until || run.view.wait_until, terminal_id: info.terminal_id || run.view.terminal_id, ...(info.rebound_from ? { rebound: true, rebound_from: info.rebound_from, resumed: info.resumed === true } : {}) };
        wakeAll(run);
      },
      onEnd: result => {
        const view = {
          state: result.state === 'sent' ? 'sent' : result.state === 'cancelled' || result.reason === 'cancelled' ? 'cancelled' : 'failed',
          terminal_id: result.terminal_id || run.view.terminal_id, rebound: Boolean(result.rebound), rebound_from: result.rebound_from || null, resumed: Boolean(result.resumed), started: Boolean(result.started),
          agent_session: result.agent_session || null, wait_until: result.wait_until || run.view.wait_until,
          ...(result.state === 'sent' ? {} : { reason: result.reason || 'open_failed', ...(result.minutes ? { minutes: result.minutes } : {}), ...(result.message ? { message: oneLine(result.message, 200) } : {}) }),
        };
        const finish = recorded => {
          run.view = { ...view, ...(view.state === 'sent' ? { recorded } : {}) };
          const end = () => { run.endedAt = now(); wakeAll(run); };
          const failed = error => { log.warn(`[tcli session] the end of a message was not handled: ${error.message}`); end(); };
          let after = null;
          try { after = options.onEnd ? options.onEnd(run.view) : null; } catch (error) { failed(error); return; }
          if (after && typeof after.then === 'function') after.then(end, failed); else end();
        };
        if (view.state !== 'sent') { finish(false); return; }
        const conversation = (view.agent_session && view.agent_session.id) || entry.conversation;
        writeRecord(conversation, note).then(finish, () => finish(false));
      },
    };
    noteHit(senderKey, pairKey);
    if (engine.local) run.handle = get(delivery).start(order, hooks);
    else run.handle = get(remote).deliver({ instance: engine.instance_id, task_id: Number(entry.task_id), terminal_id: entry.terminal_id, text }, order, hooks);
    return { run_id: id, state: 'waiting', target };
  }

  // The state of a run of this caller, waiting up to waitMs for its end; null when it is not known (or another terminal's).
  async function status(caller, id, waitMs = 0) {
    const run = RUN_ID.test(String(id)) ? runs.get(String(id)) : null;
    const me = identity();
    if (!run || run.owner !== `${me.instance_id}|${caller.task_id}|${caller.terminal_id}`) return null;
    if (!run.endedAt) await waitFor(run, Math.min(MAX_WAIT_MS, Math.max(0, Number(waitMs) || 0)));
    return viewOf(String(id), run);
  }
  // Cancels a run that has not typed yet and waits for its end: the answer says 'cancelled', or 'sent' when the text was typed first, or still 'waiting' with
  // cancel_requested when another engine did not confirm in time.
  async function cancel(caller, id) {
    const run = RUN_ID.test(String(id)) ? runs.get(String(id)) : null;
    const me = identity();
    if (!run || run.owner !== `${me.instance_id}|${caller.task_id}|${caller.terminal_id}`) return null;
    if (!run.endedAt && run.handle) {
      try { run.handle.cancel(); } catch { /* it ends by itself */ }
      await waitFor(run, CANCEL_WAIT_MS);
    }
    return { ...viewOf(String(id), run), ...(run.endedAt ? {} : { cancel_requested: true }) };
  }

  return { list, resolve, check, send, status, cancel, engines, size: () => runs.size };
}

// ---- This server's instance ----
let shared = null;
function getSessionMessages() {
  if (shared) return shared;
  const links = () => require('./service-links').getServiceLinks();
  const request = (...args) => require('./remote-client').request(...args);
  const identity = () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; };
  let remote = null;
  shared = createSessionMessages({
    directory: require('./session-directory').getSessionDirectory(),
    delivery: () => require('./prompt-delivery').getPromptDelivery(),
    remote: () => {
      if (!remote) remote = require('./attention-main').remotePrompts({ serviceLinks: links(), request, instance: () => identity().instance_id }).adapter;
      return remote;
    },
    // The linked engines of the person who owns the caller's task: their own service links only (a shared engine never lends one person's link to another).
    peers: owner => { const service = links(); const own = new Set(service.list(owner).map(link => link.id)); return service.peers().filter(peer => own.has(peer.id)); },
    request,
    identity,
    record: recordOnSessionTask(),
    senderNames: (taskId, terminalId) => {
      const db = require('../db');
      const task = db.prepare('SELECT title FROM tasks WHERE id = ?').get(Number(taskId));
      let title = '';
      try { const row = require('../routes/terminal').listTerminals(Number(taskId)).find(entry => entry.terminal_id === terminalId); title = row ? row.title : ''; } catch { title = ''; }
      return { task_title: task ? task.title : '', title };
    },
  });
  return shared;
}

// The record of a delivered message: a note on the T-Attention task of the target's conversation (the Claude listener keeps one per conversation, external_ref
// `claude:<id>`), on the main engine when the tasks live there. No task: nothing is made (the message itself, with its origin line, is in the conversation).
// main(): services/attention-main.js (the tasks on the main engine), service(): the attention service of this engine; both injectable for the tests.
function recordOnSessionTask({ main = () => require('./attention-main').getAttentionMain(), service = () => require('./attention').defaultService() } = {}) {
  return async ({ conversation, text }) => {
    const ref = `claude:${conversation}`;
    const body = { activity: { kind: 'note', text } };
    const home = main();
    if (home && home.mode() === 'through') {
      const found = await home.handle({ method: 'GET', path: `/by-ref/${encodeURIComponent(ref)}` });
      const item = found && found.status === 200 && found.body && found.body.item;
      if (!item) return false;
      const answer = await home.handle({ method: 'PATCH', path: `/${item.id}`, body });
      return Boolean(answer && answer.status < 300);
    }
    const items = service();
    const item = items.getByRef(ref);
    if (!item) return false;
    items.update(item.id, body, { actor: 'tcli' });
    return true;
  };
}

module.exports = { createSessionMessages, getSessionMessages, recordOnSessionTask, originLine, SessionError, LIMITS, PERSON_LIMITS, TEXT_MAX, MAP_TEXT_MAX, WAIT_DEFAULT_MIN, WAIT_MAX_MIN, RUN_ID };
