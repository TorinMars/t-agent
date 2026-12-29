'use strict';
// The relay of `tcli settings`, `tcli app`, `tcli system`, `tcli task` and the session commands of `tcli session new|open|rename|stop`
// (scripts/tcli-settings.js; "tcli settings" in docs/design/agent-settings.md), and the page's side of it: the record of changes and the answer to a
// request that waits for the person.
//
// The relay (/api/tcli/agent/*): the terminal's hook token (lib/terminal-relay-auth.js), from this machine only; a scheduled script's grant is refused.
// The work is services/agent-settings.js; the operations on apps, the system, tasks and sessions are requests to the page's own routes, run through it.
// The page router (/api/agent-changes, behind the login and same-origin gate of /api): GET / -> { changes }, POST /:id/undo, and
// POST /requests/:id/answer { answer: 'allow_once' | 'deny' }. No terminal token, attention token or engine link reaches it (the page of a linked engine
// has its own way, routes/setting-requests.js): it is not under /v1,
// not on the device-settings allowlist, and not one of the routes the app below runs.
const express = require('express');
const { INTERNAL } = require('../lib/internal-request');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

const JSON_LIMIT = '128kb';
const WAIT_MAX_S = 25;

// The page's routers in an app of this process. `mounts`: [[prefix, router]] as server.js mounts them. Every request of it counts as signed in.
function createAgentApp(mounts, { owner = () => require('../services/single-user').ensureSingleUser() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { req[INTERNAL] = true; req.session = { user: owner() }; next(); });
  for (const [prefix, router] of mounts) app.use(prefix, router);
  return app;
}

const problem = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });

function sendError(res, error) {
  const known = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode);
  if (!known) console.warn(`[tcli settings] a request failed: ${error && error.message}`);
  const status = known ? error.statusCode : 500;
  res.status(status).set('Cache-Control', 'no-store').json(known
    ? { error: error.code, message: String(error.message).slice(0, 400), ...(error.extra || {}) }
    : { error: 'SETTINGS_FAILED', message: 'The request failed on the server' });
}
const handle = handler => async (req, res) => {
  try {
    const answer = await handler(req);
    res.status(answer && answer.request ? 202 : 200).set('Cache-Control', 'no-store').json(answer);
  } catch (error) { sendError(res, error); }
};
const text = (value, max = 200) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

// ---- Operations: apps, the system, tasks, sessions ----
function createOperations(service, { terminal = () => require('./terminal') } = {}) {
  const call = service.call;
  // A thing that is done, not a setting: recorded, never undone. `confirm`: ask the person first. `title`: the action in the page's English words.
  // It is recorded as `started` before it runs, then `applied` or `failed`. `ends` (restart, update): what it starts happens later and may end this
  // process, so it stays `started`.
  async function operate(caller, { title, subject = '', engine = null, confirm = false, ends = false, run }) {
    const base = { kind: 'operation', title, subject, engine, ...service.who(caller), level: confirm ? 'confirm' : 'normal', undoable: false };
    const done = async extra => {
      // Recorded first: a restart or update can end this process before anything comes back.
      const change = service.record({ ...base, ...extra, result: 'started' });
      let result;
      try { result = await run(); }
      catch (error) { service.outcome(change.id, 'failed'); throw error; }
      if (!ends) service.outcome(change.id, 'applied');
      return { done: true, change_id: change.id, ...(result === undefined ? {} : { result }) };
    };
    if (!confirm) return done();
    return { request: service.ask(caller, { what: 'operation', title, new_text: subject, engine_label: engine || '', run: done, refused: (result, extra) => service.record({ ...base, result, ...extra }) }) };
  }

  // ---- Apps ----
  async function apps() {
    const view = await call('GET', '/apps', undefined);
    return { apps: (view.apps || []).map(({ id, title, summary, kind, on, pinned, pinnable, can_disable: canDisable }) => ({ id, title, summary, kind, on, pinned, pinnable, can_disable: canDisable })), pins: view.pins };
  }
  async function app(caller, id, action) {
    const entry = require('../lib/apps-registry.mjs').findApp(String(id));
    if (!entry) throw problem('APP_UNKNOWN', 'There is no app with that id; see tcli app list', 404);
    if (action === 'on' || action === 'off') {
      if (!entry.canDisable) throw problem('APP_CORE', `${entry.title} is part of T-Agent and cannot be turned off`);
      return service.set(caller, `app.${entry.id}`, action === 'on', { json: true });
    }
    if (action === 'pin' || action === 'unpin') {
      if (!entry.pinnable) throw problem('APP_NOT_PINNABLE', `${entry.title} cannot be pinned`);
      return service.set(caller, `app.${entry.id}.pinned`, action === 'pin', { json: true });
    }
    throw problem('UNKNOWN_ACTION', 'The action is on, off, pin or unpin');
  }

  // ---- The system ----
  async function system(engine) {
    const device = await service.target(engine);
    if (device) return { engine: device.name, update: await call('GET', `/remote-servers/${device.id}/update-status`) };
    const [version, update] = await Promise.all([call('GET', '/system/version'), call('GET', '/system/update-status')]);
    return { engine: null, version: version.app_version, restart: version.restart, update };
  }
  async function systemAction(caller, action, engine) {
    const device = await service.target(engine);
    if (device) service.mayManage();
    const name = device ? device.name : null;
    if (action === 'check-update') return { engine: name, update: await call('POST', device ? `/remote-servers/${device.id}/check-update` : '/system/check-update', {}) };
    if (action === 'update') {
      return operate(caller, {
        title: 'Update T-Agent when it is idle', engine: name, confirm: true, ends: true,
        run: () => call('POST', device ? `/remote-servers/${device.id}/update-when-idle` : '/system/update-when-idle', { confirm: true }),
      });
    }
    if (action === 'restart') {
      if (device) throw problem('SETTING_LOCAL_ONLY', `${device.name} is restarted on its own page`);
      return operate(caller, { title: 'Restart T-Agent (every terminal ends)', confirm: true, ends: true, run: () => call('POST', '/system/restart', { confirm: true }) });
    }
    throw problem('UNKNOWN_ACTION', 'The action is check-update, update or restart');
  }

  // ---- Tasks ----
  const view = task => ({ id: Number(task.id), title: task.title, status: task.status, work_dir: task.work_dir || null, archived: Boolean(task.archived_at) });
  async function tasks({ archived = false } = {}) {
    const list = await call('GET', '/tasks', undefined, { query: archived ? '?archived=1' : '' });
    return { tasks: list.map(view) };
  }
  // A task by its id or its whole title (any case).
  async function findTask(given) {
    const wanted = String(given ?? '').trim();
    if (!wanted) throw problem('TASK_REQUIRED', 'Name the task by its id or title');
    const lists = await Promise.all([call('GET', '/tasks'), call('GET', '/tasks', undefined, { query: '?archived=1' })]);
    const all = lists.flat();
    const found = /^\d+$/.test(wanted) ? all.filter(task => String(task.id) === wanted) : all.filter(task => String(task.title).toLowerCase() === wanted.toLowerCase());
    if (!found.length) throw problem('TASK_NOT_FOUND', 'There is no such task; see tcli task list', 404);
    if (found.length > 1) throw problem('TASK_AMBIGUOUS', `Several tasks have that title: use an id (${found.map(task => task.id).join(', ')})`, 409);
    return found[0];
  }
  async function createTask(caller, body) {
    const title = text(body.title);
    if (!title) throw problem('TITLE_REQUIRED', 'A title is required');
    let created = null;
    const done = await operate(caller, {
      title: 'Create a task', subject: title,
      run: async () => { created = await call('POST', '/tasks', { title, ...(text(body.work_dir, 1024) ? { work_dir: text(body.work_dir, 1024) } : {}) }); },
    });
    return { ...done, task: view(created) };
  }
  async function taskAction(caller, id, action, body) {
    const task = await findTask(id);
    const subject = `#${task.id} ${task.title}`;
    if (action === 'rename') {
      const title = text(body.title);
      if (!title) throw problem('TITLE_REQUIRED', 'A title is required');
      return operate(caller, { title: 'Rename a task', subject: `${subject} -> ${title}`, run: async () => view(await call('PUT', `/tasks/${task.id}`, { title })) });
    }
    if (action === 'move') {
      const name = text(body.group);
      const groups = await call('GET', '/task-groups');
      const group = groups.find(item => item.name.toLowerCase() === String(name || '').toLowerCase() || item.key === name);
      if (!group) throw problem('TASK_GROUP_NOT_FOUND', `Groups: ${groups.map(item => item.name).join(', ')}`, 404);
      return operate(caller, { title: 'Move a task to another group', subject: `${subject} -> ${group.name}`, run: async () => view(await call('PUT', `/tasks/${task.id}`, { status: group.key })) });
    }
    if (action === 'archive') {
      const running = terminal().liveTerminalIds(task.id).length > 0;
      return operate(caller, { title: running ? 'Archive a task and end its running sessions' : 'Archive a task', subject, confirm: running, run: async () => view(await call('POST', `/tasks/${task.id}/archive`, {})) });
    }
    if (action === 'restore') return operate(caller, { title: 'Restore a task', subject, run: async () => view(await call('POST', `/tasks/${task.id}/restore`, {})) });
    throw problem('UNKNOWN_ACTION', 'The action is rename, move, archive or restore');
  }

  // ---- The web links of a task ("tcli" in docs/design/task-links.md) ----
  // `given` empty: the task of the session that asks.
  const linkTask = (caller, given) => findTask(text(given) || String(caller.task_id));
  async function taskLinks(caller, given) {
    const task = await linkTask(caller, given);
    const { links } = await call('GET', `/tasks/${task.id}/links`);
    return { task: view(task), links };
  }
  async function taskLinkAction(caller, body) {
    const task = await linkTask(caller, body.task);
    const action = body.action;
    const { links } = await call('GET', `/tasks/${task.id}/links`);
    const at = `#${task.id} ${task.title}`;
    if (action === 'add') {
      const url = typeof body.url === 'string' ? body.url.trim() : '';
      if (!url) throw problem('URL_REQUIRED', 'A link address is required');
      const program = terminal().terminalProgram(caller.task_id, caller.terminal_id);
      const addedBy = program === 'claude' || program === 'codex' ? program : 'agent';
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const shown = name || require('../public/js/task-link').defaultName(url);
      return operate(caller, {
        title: 'Add a link to a task', subject: `${at} -> ${shown}`,
        run: async () => {
          const answer = await call('POST', `/tasks/${task.id}/links`, { links: [{ url, name, added_by: addedBy }] });
          return answer.links[answer.links.length - 1];
        },
      });
    }
    if (['rm', 'edit', 'move'].includes(action)) {
      const wanted = String(body.link ?? '').trim();
      const clean = require('../public/js/task-link').clean(wanted);
      let found = links.filter(link => String(link.id) === wanted);
      if (!found.length) found = links.filter(link => link.url === wanted || (clean && link.url === clean));
      if (!found.length) found = links.filter(link => link.name.toLowerCase() === wanted.toLowerCase());
      if (!found.length) throw problem('NOT_FOUND', 'There is no such link; see tcli task link list', 404);
      if (found.length > 1) throw problem('LINK_AMBIGUOUS', `Several links match: use an id (${found.map(link => link.id).join(', ')})`, 409);
      const link = found[0];
      const path = `/tasks/${task.id}/links/${link.id}`;
      if (action === 'rm') {
        return operate(caller, {
          title: 'Remove a link from a task', subject: `${at} -> ${link.name}`,
          run: async () => { await call('DELETE', path); return link; },
        });
      }
      if (action === 'edit') {
        const change = {};
        if (typeof body.url === 'string') change.url = body.url.trim();
        if (typeof body.name === 'string') change.name = body.name.trim();
        if (!Object.keys(change).length) throw problem('NOTHING_TO_CHANGE', 'Give a new address or a new name');
        const wantedChange = [change.url === undefined ? null : `${link.url} -> ${change.url}`, change.name === undefined ? null : `name "${link.name}" -> "${change.name}"`].filter(Boolean).join(', ');
        return operate(caller, {
          title: 'Edit a link of a task', subject: `${at} -> ${link.name}: ${wantedChange}`,
          run: async () => { const answer = await call('PATCH', path, change); return { before: answer.before, link: answer.link }; },
        });
      }
      const position = body.position;
      if (!Number.isInteger(position) || position < 1) throw problem('INVALID_POSITION', 'The position is a whole number from 1');
      const from = links.findIndex(item => item.id === link.id) + 1;
      return operate(caller, {
        title: 'Move a link of a task', subject: `${at} -> ${link.name}: ${from} -> ${Math.min(position, links.length)}`,
        run: async () => { const answer = await call('PATCH', path, { at: position - 1 }); return { link: answer.link, from: answer.before.at + 1, to: answer.at + 1 }; },
      });
    }
    throw problem('UNKNOWN_ACTION', 'The action is add, edit, move or rm');
  }

  // ---- Sessions ----
  const sessionTarget = async value => {
    const match = /^(\d{1,12}):([A-Za-z0-9_-]{1,64})$/.exec(String(value || ''));
    if (!match) throw problem('INVALID_TARGET', 'Name the session as <task id>:<terminal id> (tcli session list)');
    const list = await call('GET', `/tasks/${match[1]}/terminals`);
    const found = (Array.isArray(list) ? list : list.terminals || []).find(item => item.terminal_id === match[2]);
    if (!found) throw problem('SESSION_NOT_FOUND', 'There is no such session', 404);
    return { task: Number(match[1]), terminal: match[2], label: `${found.title || match[2]} (${value})` };
  };
  async function session(caller, action, body) {
    if (action === 'new') {
      const task = await findTask(body.task);
      const agent = body.shell === true ? undefined : 'claude';
      const title = text(body.title, 60);
      let created = null;
      const done = await operate(caller, {
        title: 'Start a new session', subject: `#${task.id} ${task.title}`,
        run: async () => {
          created = await call('POST', `/tasks/${task.id}/terminals`, { ...(agent ? { agent } : {}), ...(title ? { title } : {}) });
          terminal().deliverySessions.startTerminal(task.id, created.terminal_id);
        },
      });
      return { ...done, session: { target: `${task.id}:${created.terminal_id}`, title: created.title } };
    }
    const found = await sessionTarget(body.target);
    const live = () => terminal().liveTerminalIds(found.task).includes(found.terminal);
    if (action === 'open') {
      if (live()) return { done: false, already: true };
      return operate(caller, { title: 'Open a session', subject: found.label, run: async () => { terminal().deliverySessions.startTerminal(found.task, found.terminal); } });
    }
    if (action === 'rename') {
      const title = text(body.title, 60);
      if (!title) throw problem('TITLE_REQUIRED', 'A title is required');
      return operate(caller, { title: 'Rename a session', subject: `${found.label} -> ${title}`, run: () => call('PATCH', `/tasks/${found.task}/terminals/${found.terminal}`, { title }) });
    }
    if (action === 'stop') {
      if (!live()) return { done: false, already: true };
      return operate(caller, {
        title: 'Stop a running session', subject: found.label, confirm: true,
        run: () => call('POST', `/tasks/${found.task}/terminal/control`, { action: 'close', terminal_id: found.terminal }),
      });
    }
    if (action === 'view') {
      // Which way the session runs, for every device ("Switching between terminal and chat" in docs/design/claude-chat.md). Nothing is remembered per device.
      if (!['terminal', 'chat'].includes(body.ui)) throw problem('INVALID_SESSION_UI', 'The view is terminal or chat');
      if (Number(caller.task_id) === found.task && String(caller.terminal_id) === found.terminal) throw problem('SESSION_SELF', 'This is your own session: switching it would end you', 409);
      let answer = null;
      const done = await operate(caller, {
        title: body.ui === 'chat' ? 'Switch a session to chat' : 'Switch a session to terminal', subject: found.label,
        run: async () => {
          try { answer = await terminal().switchSessionUi(found.task, found.terminal, { ui: body.ui, force: body.force === true }); }
          catch (error) {
            const code = /^[A-Z0-9_]+$/.test(String(error.message)) ? error.message : 'CHAT_SWITCH_FAILED';
            throw problem(code, error.detail || 'The session could not be switched', error.statusCode || 500);
          }
        },
      });
      return { ...done, switched: answer };
    }
    throw problem('UNKNOWN_ACTION', 'The action is new, open, rename, stop or view');
  }

  return { apps, app, system, systemAction, tasks, createTask, taskAction, taskLinks, taskLinkAction, session, operate };
}

// ---- The relay: /api/tcli/agent ----
function createAgentRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  service = () => require('../services/agent-settings').getAgentSettings(),
  operations = null,
  grants = undefined,
  phoneConfig = () => require('../services/phone-config').getPhoneConfig(),
} = {}) {
  const router = express.Router();
  const s = () => (typeof service === 'function' ? service() : service);
  let made = operations;
  const ops = () => { made = made || createOperations(s()); return made; };

  router.use('/agent', (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'settings', scope: null, what: 'tcli settings', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.tcliCaller = { owner: checked.task.user_id, task_id: Number(checked.task.id), terminal_id: String(checked.terminalId) };
    next();
  });

  const routes = express.Router();
  routes.use(express.json({ limit: JSON_LIMIT }));
  const engineOf = req => text(req.query.engine || object(req.body).engine, 100);
  routes.get('/settings', handle(req => s().list({ group: text(req.query.group), q: text(req.query.q), engine: engineOf(req) })));
  routes.get('/settings/:id', handle(req => s().get(req.params.id, { engine: engineOf(req) })));
  routes.post('/settings/:id', handle(req => {
    const body = object(req.body);
    if (!Object.hasOwn(body, 'value')) throw problem('INVALID_VALUE', 'A value is required');
    return s().set(req.tcliCaller, req.params.id, body.value, { json: body.json === true, engine: engineOf(req) });
  }));
  routes.get('/history', handle(req => s().history({ limit: req.query.limit })));
  routes.post('/undo', handle(req => s().undo(req.tcliCaller, text(object(req.body).id, 40))));
  routes.get('/requests/:id', handle(req => s().status(req.tcliCaller, req.params.id, Math.max(0, Math.min(WAIT_MAX_S, Number.parseInt(req.query.wait, 10) || 0)) * 1000)));
  routes.delete('/requests/:id', handle(req => s().cancel(req.tcliCaller, req.params.id)));
  // The settings of the Android app (services/phone-config.js). The person's answer to a `confirm` change is the one of /requests.
  const phone = () => (typeof phoneConfig === 'function' ? phoneConfig() : phoneConfig);
  const phoneOf = req => text(req.query.phone || object(req.body).phone, 80);
  routes.get('/phone/phones', handle(() => phone().phones()));
  routes.get('/phone/config', handle(req => phone().view(phoneOf(req), { q: text(req.query.q) })));
  routes.get('/phone/config/:id', handle(req => phone().view(phoneOf(req), { id: req.params.id })));
  routes.post('/phone/config/:id', handle(req => {
    const body = object(req.body);
    const action = body.action === undefined ? 'set' : body.action;
    if (action === 'set') {
      if (!Object.hasOwn(body, 'value')) throw problem('INVALID_VALUE', 'A value is required');
      return phone().set(req.tcliCaller, req.params.id, body.value, { phone: phoneOf(req) });
    }
    if (action !== 'add' && action !== 'rm') throw problem('UNKNOWN_ACTION', 'The action is set, add or rm');
    return phone().edit(req.tcliCaller, action, req.params.id, body.item, { phone: phoneOf(req) });
  }));
  routes.get('/apps', handle(() => ops().apps()));
  routes.post('/apps/:id', handle(req => ops().app(req.tcliCaller, req.params.id, object(req.body).action)));
  routes.get('/system', handle(req => ops().system(engineOf(req))));
  routes.post('/system/:action', handle(req => ops().systemAction(req.tcliCaller, req.params.action, engineOf(req))));
  routes.get('/tasks', handle(req => ops().tasks({ archived: req.query.archived === '1' })));
  routes.post('/tasks', handle(req => ops().createTask(req.tcliCaller, object(req.body))));
  routes.post('/tasks/:id/:action', handle(req => ops().taskAction(req.tcliCaller, req.params.id, req.params.action, object(req.body))));
  routes.get('/task-links', handle(req => ops().taskLinks(req.tcliCaller, req.query.task)));
  routes.post('/task-links', handle(req => ops().taskLinkAction(req.tcliCaller, object(req.body))));
  routes.post('/sessions/:action', handle(req => ops().session(req.tcliCaller, req.params.action, object(req.body))));
  routes.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such route; update tcli or T-Agent' }));
  routes.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'The request is too large' });
    if (error && error.type) return res.status(400).json({ error: 'INVALID_REQUEST', message: 'Invalid JSON body' });
    return sendError(res, error);
  });
  router.use('/agent', routes);
  return router;
}

// ---- The page: /api/agent-changes (behind the login and the same-origin gate) ----
function createAgentChangesPageRouter({
  service = () => require('../services/agent-settings').getAgentSettings(),
  taskIds = req => require('../services/task-archive').activeTaskIds(require('../db'), req.session.user.login),
  requireAuth = require('../middleware/auth'),
  clientOrigin = require('../middleware/client-origin'),
} = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  const s = () => (typeof service === 'function' ? service() : service);
  router.get('/', handle(req => s().history({ limit: req.query.limit })));
  router.post('/:id/undo', handle(req => s().undo(null, req.params.id)));
  router.post('/requests/:id/answer', handle(async req => {
    const task = s().taskOf(req.params.id);
    // A request of another person's task is not there for this one (the same answer as an unknown id).
    if (task === null || !taskIds(req).map(Number).includes(task)) throw problem('APPROVAL_NOT_FOUND', 'There is no such request', 404);
    return s().answer(req.params.id, object(req.body).answer);
  }));
  return router;
}

module.exports = { createAgentApp, createOperations, createAgentRelayRouter, createAgentChangesPageRouter };
