'use strict';
// The relay of `tcli mindmap` (scripts/tcli-mindmap.js; "Mind maps (tcli mindmap)" in docs/design/tcli.md): /api/tcli/mindmaps, for a program in a T-Agent
// terminal. The gate is the one of the site relay: the terminal credential (X-T-Agent-Task, X-T-Agent-Terminal, X-T-Agent-Token) and this machine only; a
// request without those headers, or from another machine, is passed on untouched (`next('router')`), so it meets the login gate like every route.
// After the gate it is the page's own router (createMindmapRouter of routes/mindmap.js) over the SAME service instance and the SAME sync function as
// /api/mindmaps, so everything is as it is for the page: with a main engine the maps are on it (or 503 MINDMAP_HOME_OFFLINE), a save carries the revision
// it read (409 MINDMAP_CONFLICT with `current_revision`), a body is at most 8 MB. server.js mounts this before the body parsers and the gates; the
// router reads its own bodies, after the credential check.
// One route of its own, /api/tcli/mindmap-task, for `--task` (docs/design/mind-map-task-links.md): GET ?ref=<id|instance:id> names the task's engine, and
// POST { op: 'link' | 'unlink', task, map } writes the way back in the task's `meta.mindmap`. Tasks are the ones this machine's page shows as its own:
// the main engine's when there is one.
const express = require('express');
const { createMindmapRouter } = require('./mindmap');
const { createMindmapSessionRouter } = require('./mindmap-sessions');
const { cleanMapRef, withMapRef, withoutMapRef, parseTaskArg } = require('../lib/map-task-link');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

function createMindmapRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  service,
  getService = () => require('../services/mindmap').getMindmapService(),
  sync = () => null,
  grants = undefined,
  messages = undefined,
  // { owner(): the instance id of the engine that owns this machine's tasks, self(): this engine's own, get(id), update(id, body) }.
  tasks = () => defaultTasks(),
} = {}) {
  const router = express.Router();

  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'mindmap', scope: 'mindmap', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    return next();
  };

  const fail = (res, status, code, message) => res.status(status).json({ error: code, message });
  // The task, or null when its engine has none with this id; anything else (the main engine away) throws.
  const readTask = async (source, id) => {
    try { return (await source.get(id)) || null; } catch (error) {
      if ((error.statusCode || error.status) === 404) return null;
      throw error;
    }
  };

  router.get('/mindmap-task', gate, async (req, res) => {
    const parsed = parseTaskArg(typeof req.query.ref === 'string' ? req.query.ref : '');
    if (!parsed) return fail(res, 400, 'INVALID_TASK', '--task must be <id> or <instance>:<id>');
    try {
      const source = tasks();
      const owner = source.owner();
      const instance = parsed.instance || owner;
      const mapInstance = source.self();
      // A task of another engine cannot be read from here: the link is written as given.
      if (instance !== owner) return res.json({ instance, id: parsed.id, here: false, map_instance: mapInstance });
      let task;
      try { task = await readTask(source, parsed.id); } catch { return res.json({ instance, id: parsed.id, here: true, map_instance: mapInstance }); }
      if (!task) return fail(res, 404, 'TASK_NOT_FOUND', `Task ${parsed.id} not found (tcli attention list)`);
      return res.json({ instance, id: parsed.id, here: true, title: String(task.title || ''), map_instance: mapInstance });
    } catch (error) {
      console.error(`tcli mindmap: the task could not be named (${error.code || error.name})`);
      return fail(res, 500, 'MINDMAP_TASK_FAILED', 'The task could not be read');
    }
  });

  router.post('/mindmap-task', gate, express.json({ limit: '8kb' }), async (req, res) => {
    const body = req.body || {};
    const ref = cleanMapRef(body.map);
    const task = body.task || {};
    if (!['link', 'unlink'].includes(body.op) || !ref || !Number.isSafeInteger(task.id) || task.id <= 0 || typeof task.instance !== 'string') return fail(res, 400, 'INVALID_TASK', 'Not a task link');
    try {
      const source = tasks();
      if (task.instance !== source.owner()) return fail(res, 409, 'TASK_ELSEWHERE', 'the task is on another device');
      const item = await readTask(source, task.id);
      if (!item) return fail(res, 404, 'TASK_NOT_FOUND', 'Task not found');
      const meta = body.op === 'link' ? withMapRef(item.meta, ref) : withoutMapRef(item.meta, ref);
      if (meta !== undefined) await source.update(task.id, { meta });
      return res.json({ ok: true });
    } catch (error) {
      // The service's own sentence (the 8 KiB limit of meta, the main engine away), never a stack.
      const message = (error && error.data && error.data.message) || (error && error.name === 'AttentionError' ? error.message : 'the task could not be changed');
      return fail(res, 502, 'MINDMAP_TASK_FAILED', message);
    }
  });

  // `topic bind` and `topic send` (routes/mindmap-sessions.js). The gate of `tcli session`: a scheduled script's grant cannot reach a session.
  const sessionGate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'session', scope: null, what: 'tcli mindmap topic send', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.tcliCaller = { owner: checked.task.user_id, task_id: Number(checked.task.id), terminal_id: String(checked.terminalId) };
    return next();
  };
  router.use('/mindmap-sessions', sessionGate, createMindmapSessionRouter({ messages, caller: req => req.tcliCaller }), (req, res) => {
    res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such mind map route; update tcli or T-Agent' });
  });

  router.use('/mindmaps', gate, createMindmapRouter({ service, getService, sync }), (req, res) => {
    res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such mind map route; update tcli or T-Agent' });
  });
  return router;
}

function defaultTasks() {
  const main = require('../services/attention-main').getAttentionMain();
  const service = main.reader(require('../services/attention').defaultService());
  const self = () => require('../services/engine-identity').getEngineIdentity().engine_id;
  return {
    self,
    owner: () => (main.mode() === 'through' ? main.status().instance_id : self()),
    get: id => service.get(id),
    update: (id, body) => service.update(id, body, { actor: 'agent' }),
  };
}

module.exports = { createMindmapRelayRouter };
