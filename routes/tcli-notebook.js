'use strict';
// The relay of `tcli notebook` (scripts/tcli-notebook.js; "tcli notebook" in docs/design/shell-notebook.md): /api/tcli/notebooks, for a program in a
// T-Agent terminal. The gate is the one of the other relays: the terminal credential and this machine only; a request without the X-T-Agent-* headers, or
// from another machine, is passed on untouched (`next('router')`), so it meets the login gate like every route. A scheduled script's grant is refused.
// After the gate a notebook is served by the page's own router (routes/notebooks.js) over the same kernels, so every limit, error code and event is
// the page's; what is added here finds a notebook by a name, makes, renames and removes one (the terminal module's own functions), refuses a write to
// an archived or moving task, marks the operations with the sender's `client`, and refuses a run that would wait for itself. This engine's tasks only:
// running a cell is running a command, and on a linked engine that goes through `tcli engine`, which has its own switch.
//  - GET    /api/tcli/notebooks/list?task=&files=1         -> { task, notebooks, files? }
//  - GET    /api/tcli/notebooks/resolve?task=&ref=         -> { task_id, id, title, path }
//  - POST   /api/tcli/notebooks/new { task?, title?, file? } -> 201 { task_id, id, title, path, existing, link, page_link }
//  - PATCH  /api/tcli/notebooks/t/:id/:tid { title }        -> { id, title }
//  - DELETE /api/tcli/notebooks/t/:id/:tid                  -> { id, title, path, file }
//  - GET | POST /api/tcli/notebooks/t/:id/:tid[/ops|run|interrupt|restart|stop|input|clear|events] : routes/notebooks.js
const path = require('node:path');
const express = require('express');
const { createNotebookRouter } = require('./notebooks');
const { appFirstLink } = require('../lib/app-first-link');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

const JSON_LIMIT = '6mb'; // above the notebook API's 5 MB of operations, so its own limit is the one that answers
const WRITES = new Set(['ops', 'run', 'restart', 'clear']);

const problem = (code, message, statusCode = 400, extra = {}) => Object.assign(new Error(message), { code, statusCode, extra });

function sendError(res, error) {
  const text = String((error && error.message) || '');
  if (error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode)) {
    return res.status(error.statusCode).json({ error: error.code, message: text.slice(0, 400), ...(error.extra || {}) });
  }
  // The terminal module and the notebook files refuse with the code as the message (the command has the sentences).
  if (error && Number.isInteger(error.statusCode) && /^[A-Z0-9_]+$/.test(text)) return res.status(error.statusCode).json({ error: text });
  console.warn(`[tcli notebook] a request failed: ${text}`);
  return res.status(500).json({ error: 'NOTEBOOK_FAILED' });
}

function createNotebookRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  terminal = () => require('./terminal'),
  isMoving = id => require('../services/task-move').isMoving(id),
  publicAddress = () => require('../services/public-address').getPublicAddress().read(),
  grants = undefined,
} = {}) {
  const router = express.Router();

  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'notebook', scope: null, what: 'tcli notebook', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.tcliCaller = { owner: checked.task.user_id, task_id: Number(checked.task.id), terminal_id: String(checked.terminalId) };
    return next();
  };

  const TASK_COLUMNS = 'id, title, work_dir, md_path, archived_at';
  // The task the command means: the caller's own, or one of the person's named by id or whole title (any case).
  function findTask(caller, given) {
    const wanted = String(given ?? '').trim();
    const rows = !wanted || /^\d{1,12}$/.test(wanted)
      ? db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ? AND user_id = ?`).all(wanted ? Number(wanted) : caller.task_id, caller.owner)
      : db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks WHERE user_id = ?`).all(caller.owner).filter(task => String(task.title || '').toLowerCase() === wanted.toLowerCase());
    if (!rows.length) throw problem('TASK_NOT_FOUND', 'There is no such task; see tcli task list', 404);
    if (rows.length > 1) throw problem('TASK_AMBIGUOUS', `Several tasks have that title: use an id (${rows.map(task => task.id).join(', ')})`, 409);
    return rows[0];
  }
  const taskView = task => ({ id: Number(task.id), title: task.title });
  const notebooksOf = task => terminal().listTerminals(task.id).filter(row => row.agent === 'notebook');

  function assertWritable(task) {
    if (task.archived_at) throw problem('TASK_ARCHIVED', 'The task is archived: restore it first', 409);
    if (isMoving(task.id)) throw problem('TASK_MOVING', 'The task is moving to another machine', 409);
  }

  // A notebook by its terminal id, its file path (relative, or absolute) or its whole title (any case).
  function findNotebook(task, ref) {
    const wanted = String(ref ?? '').trim();
    if (!wanted) throw problem('NOTEBOOK_REQUIRED', 'Name the notebook by its id, title or file path', 400);
    const rows = notebooksOf(task);
    const relative = wanted.replace(/^\.\//, '');
    let found = rows.filter(row => row.terminal_id === wanted);
    if (!found.length) {
      found = rows.filter(row => row.notebook === relative
        || (path.isAbsolute(wanted) && row.work_dir && path.resolve(row.work_dir, row.notebook) === path.resolve(wanted)));
    }
    if (!found.length) found = rows.filter(row => String(row.title || '').toLowerCase() === wanted.toLowerCase());
    if (!found.length) throw problem('NOTEBOOK_NOT_FOUND', `No notebook of task ${task.id} is named "${wanted.slice(0, 120)}"; see tcli notebook list (--task for another task)`, 404);
    if (found.length > 1) {
      throw problem('NOTEBOOK_AMBIGUOUS', 'Several notebooks match; name one by its id', 409,
        { candidates: found.map(row => ({ id: row.terminal_id, title: row.title, path: row.notebook })) });
    }
    return found[0];
  }

  const linkOf = (req, taskId, terminalId) => {
    let base = '';
    try { const saved = publicAddress(); if (saved && saved.address) base = saved.address; } catch { /* the address of the request */ }
    const pageLink = `${base || `${req.protocol}://${req.get('host')}`}/h5?openTerminal=local:${taskId}:${terminalId}`;
    return { link: appFirstLink(pageLink), page_link: pageLink };
  };

  const handle = (run, status = 200) => (req, res) => {
    try { res.status(status).set('Cache-Control', 'no-store').json(run(req)); } catch (error) { sendError(res, error); }
  };
  const query = value => (typeof value === 'string' ? value.slice(0, 1024) : '');

  const routes = express.Router();
  routes.use(express.json({ limit: JSON_LIMIT }));

  routes.get('/list', handle(req => {
    const task = findTask(req.tcliCaller, query(req.query.task));
    const rows = notebooksOf(task);
    const notebooks = rows.map(row => {
      const base = { id: row.terminal_id, title: row.title, path: row.notebook };
      try {
        const doc = require('../services/notebook-kernels').getNotebookKernels().get(task, row.terminal_id);
        return { ...base, kernel: doc.kernel.state, cells: doc.cells.length };
      } catch (error) {
        return { ...base, error: /^[A-Z0-9_]+$/.test(String(error.message)) ? error.message : 'NOTEBOOK_FAILED' };
      }
    });
    const answer = { task: taskView(task), notebooks };
    if (req.query.files === '1') {
      const open = new Set(rows.map(row => row.notebook));
      answer.files = terminal().listAgentSessions(task, 'notebook').map(file => file.id).filter(file => !open.has(file));
    }
    return answer;
  }));

  routes.get('/resolve', handle(req => {
    const task = findTask(req.tcliCaller, query(req.query.task));
    const row = findNotebook(task, query(req.query.ref));
    return { task_id: Number(task.id), id: row.terminal_id, title: row.title, path: row.notebook };
  }));

  routes.post('/new', handle(req => {
    const body = req.body || {};
    const task = findTask(req.tcliCaller, typeof body.task === 'string' ? body.task : '');
    assertWritable(task);
    const made = terminal().createTerminal(task.id, {
      agent: 'notebook',
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.file === 'string' && body.file ? { session_id: body.file } : {}),
    });
    return { task_id: Number(task.id), id: made.terminal_id, title: made.title, path: made.notebook, existing: Boolean(made.existing), ...linkOf(req, task.id, made.terminal_id) };
  }, 201));

  // The task of /t/:id is the person's (a task of someone else is not there).
  const taskOfRoute = (req, res, next) => {
    try { req.notebookTask = findTask(req.tcliCaller, String(req.params.id)); } catch (error) { return sendError(res, error); }
    return next();
  };

  routes.patch('/t/:id/:tid', taskOfRoute, handle(req => {
    assertWritable(req.notebookTask);
    const row = findNotebook(req.notebookTask, req.params.tid);
    const made = terminal().patchTerminal(req.notebookTask.id, row.terminal_id, { title: (req.body || {}).title });
    return { id: made.terminal_id, title: made.title, path: row.notebook };
  }));

  routes.delete('/t/:id/:tid', taskOfRoute, handle(req => {
    assertWritable(req.notebookTask);
    const row = findNotebook(req.notebookTask, req.params.tid);
    terminal().controlSession(req.notebookTask.id, 'delete', row.terminal_id);
    return { id: row.terminal_id, title: row.title, path: row.notebook, file: row.work_dir ? path.join(row.work_dir, row.notebook) : row.notebook };
  }));

  routes.post('/t/:id/:tid/:action', taskOfRoute, (req, res, next) => {
    const { action, id, tid } = req.params;
    const caller = req.tcliCaller;
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    try {
      if (WRITES.has(action)) assertWritable(req.notebookTask);
      // A cell's shell has the credential of its notebook: waiting there for a run of the same notebook would wait for itself.
      if (action === 'run' && body.wait === true && Number(id) === caller.task_id && tid === caller.terminal_id) {
        throw problem('NOTEBOOK_SELF_WAIT', 'This command runs in that notebook\'s own shell: waiting would wait for itself. Run it without --wait', 409);
      }
    } catch (error) { return sendError(res, error); }
    if (action === 'ops' || action === 'run') req.body = { ...body, client: `tcli:${caller.terminal_id}` };
    return next();
  });

  routes.use('/t/:id', taskOfRoute, createNotebookRouter({
    authenticate: (req, res, next) => next(),
    ownerOf: req => req.tcliCaller.owner,
  }));

  routes.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such notebook route; update tcli or T-Agent' }));
  routes.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'The request is too large' });
    if (error && error.type) return res.status(400).json({ error: 'INVALID_REQUEST', message: 'Invalid JSON body' });
    return sendError(res, error);
  });
  router.use('/notebooks', gate, routes);
  return router;
}

module.exports = { createNotebookRelayRouter };
