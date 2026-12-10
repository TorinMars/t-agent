'use strict';
// The relay of `tcli proto` (scripts/tcli-proto.js; "tcli proto" in docs/design/tcli.md): /api/tcli/prototypes, for a program in a T-Agent terminal. The gate is
// the one of the other relays: the terminal credential (X-T-Agent-Task, X-T-Agent-Terminal, X-T-Agent-Token) and this machine only; a request without those
// headers, or from another machine, is passed on untouched (`next('router')`), so it meets the login gate like every route. A scheduled script's grant is
// refused (403 TCLI_GRANT_SCOPE): designing prototypes is a session's work, not a script's.
// After the gate it is the page's own router (routes/prototype.js, `actor: 'agent'`) over the SAME backend as /api/prototypes, so everything is as it is for the
// page: with a main engine the prototypes are on it (or 503 PROTOTYPE_MAIN_OFFLINE), a prototype made here is marked as made by the session of the terminal
// (`createdBy`: this engine's instance id, the task and the terminal), a reply or a resolve is by the agent. Answers carry the page `link`. server.js mounts
// this before the body parsers and the gates; the router reads its own bodies, after the credential check.
const express = require('express');
const { createPrototypeRouter } = require('./prototype');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

function createPrototypeRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  backend,
  getBackend = () => require('../services/prototype-home').getPrototypeBackend(),
  instanceId = () => require('../services/engine-identity').getEngineIdentity().engine_id,
  publicBase = null,
  grants = undefined,
} = {}) {
  const router = express.Router();

  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'prototype', scope: null, what: 'tcli proto', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.prototypeBy = { instanceId: instanceId(), taskId: Number(checked.task.id), terminalId: String(checked.terminalId) };
    return next();
  };

  router.use('/prototypes', gate, createPrototypeRouter({ backend, getBackend, actor: 'agent', links: true, publicBase }), (req, res) => {
    res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such prototype route; update tcli or T-Agent' });
  });
  return router;
}

module.exports = { createPrototypeRelayRouter };
