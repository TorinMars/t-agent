'use strict';
// The relay of `tcli session` (scripts/tcli-session.js; "tcli session" in docs/design/tcli.md): an agent session lists the person's sessions and sends one of
// them a message, opening it when it is not running. The work is services/session-messages.js.
//  - GET    /api/tcli/sessions?all=1&engine=<name>&task=<id|title>  -> { engines: [...], sessions: [...] }
//  - POST   /api/tcli/sessions/send { target, text, wait_min?, open?, shell?, plain? } -> 202 { run_id, state: 'waiting', target }
//  - GET    /api/tcli/sessions/runs/:id?wait=<s>  -> { id, state: 'waiting' | 'sent' | 'failed' | 'cancelled', reason?, target, ... } (a long poll, at most 25 s)
//  - DELETE /api/tcli/sessions/runs/:id           -> the run after the cancel (cancelled, or sent when the text was typed first)
// The credential is the terminal's hook token (lib/terminal-relay-auth.js), taken only from this machine; a request without the X-T-Agent-* headers is passed on
// untouched. A scheduled script's grant is refused (403 TCLI_GRANT_SCOPE): a schedule that types into a session is a prompt schedule the person made, not a script.
// server.js mounts it with the other tcli relays, before the body parsers, the session and the gates. Errors are JSON { error, message, ...detail }.
const express = require('express');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

const JSON_LIMIT = '32kb';

function sendError(res, error) {
  const known = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode);
  if (!known) console.warn(`[tcli session] a request failed: ${error && error.message}`);
  const status = known ? error.statusCode : 500;
  const body = known ? { error: error.code, message: String(error.message).slice(0, 400), ...(error.extra || {}) } : { error: 'SESSION_FAILED', message: 'The request failed on the server' };
  res.status(status).set('Cache-Control', 'no-store').json(body);
}

// options: db, verifyToken (routes/terminal.js verifyHookToken), isLocal, messages() -> services/session-messages.js, grants (the schedule grants service, tests).
function createSessionRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  messages = () => require('../services/session-messages').getSessionMessages(),
  grants = undefined,
} = {}) {
  const router = express.Router();
  const service = () => (typeof messages === 'function' ? messages() : messages);

  router.use('/sessions', (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'session', scope: null, what: 'tcli session', grants });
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
  routes.get('/', async (req, res) => {
    try {
      const text = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 400) : null);
      res.set('Cache-Control', 'no-store').json(await service().list(req.tcliCaller, { all: req.query.all === '1', engine: text(req.query.engine), task: text(req.query.task) }));
    } catch (error) { sendError(res, error); }
  });
  routes.post('/send', async (req, res) => {
    try { res.status(202).set('Cache-Control', 'no-store').json(await service().send(req.tcliCaller, req.body)); }
    catch (error) { sendError(res, error); }
  });
  routes.get('/runs/:id', async (req, res) => {
    try {
      const waitS = Math.max(0, Math.min(25, Number.parseInt(req.query.wait, 10) || 0));
      const run = await service().status(req.tcliCaller, req.params.id, waitS * 1000);
      if (!run) return res.status(404).json({ error: 'RUN_NOT_FOUND', message: 'No such message run (it ended more than an hour ago, or T-Agent restarted)' });
      return res.set('Cache-Control', 'no-store').json(run);
    } catch (error) { return sendError(res, error); }
  });
  routes.delete('/runs/:id', async (req, res) => {
    try {
      const run = await service().cancel(req.tcliCaller, req.params.id);
      if (!run) return res.status(404).json({ error: 'RUN_NOT_FOUND', message: 'No such message run (it ended more than an hour ago, or T-Agent restarted)' });
      return res.set('Cache-Control', 'no-store').json(run);
    } catch (error) { return sendError(res, error); }
  });
  routes.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such session route; update tcli or T-Agent' }));
  routes.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'The request is too large (at most 32 KB)' });
    if (error && error.type) return res.status(400).json({ error: 'INVALID_REQUEST', message: 'Invalid JSON body' });
    return sendError(res, error);
  });
  router.use('/sessions', routes);
  return router;
}

module.exports = { createSessionRelayRouter };
