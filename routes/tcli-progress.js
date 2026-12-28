'use strict';
// The relay of `tcli progress` and scripts/progress-report.js ("Progress of a long command" in docs/design/claude-chat.md): a command that runs in the
// background of an agent session says how far it is.
//  - POST /api/tcli/progress { id, done, total, failed?, eta_seconds?, label?, fails?, running? } -> { shown }. `id` is Claude Code's id of the background
//    command; `shown` is false when no chat of this session takes it (a terminal session, say), which is no error.
// The credential is the terminal's hook token (lib/terminal-relay-auth.js), taken only from this machine; a request without the X-T-Agent-* headers is
// passed on untouched. The task and the terminal come from the verified token, never from the body. A schedule grant is refused.
const express = require('express');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

const JSON_LIMIT = '16kb';

function createProgressRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  take = (...args) => require('./terminal').chatProgress(...args),
  grants = undefined,
} = {}) {
  const router = express.Router();
  router.post('/progress', (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'progress', scope: null, what: 'tcli progress', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.tcliTerminal = { task_id: checked.task.id, terminal_id: checked.terminalId };
    next();
  }, express.json({ limit: JSON_LIMIT }), (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const shown = take(req.tcliTerminal.task_id, req.tcliTerminal.terminal_id, body.id, body);
    res.set('Cache-Control', 'no-store').json({ shown: Boolean(shown) });
  });
  return router;
}

module.exports = { createProgressRelayRouter };
