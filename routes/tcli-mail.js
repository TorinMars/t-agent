'use strict';
// The relay of `tcli mail` (scripts/tcli-mail.js; "tcli mail" in docs/design/tcli.md): /api/tcli/mail, for a program in a T-Agent terminal. The gate is the
// one of the other relays: the terminal credential (X-T-Agent-Task, X-T-Agent-Terminal, X-T-Agent-Token) and this machine only; a request without those
// headers, or from another machine, is passed on untouched (`next('router')`), so it meets the login gate like every route. A scheduled script's grant is
// refused (403 TCLI_GRANT_SCOPE): reading the person's mail is a session's work, not a script's.
// After the gate it is the mail router of routes/mail.js with `agent: true` over the SAME backend as /api/mail (services/mail-home.js), so with a main engine
// the mailboxes are on it (or 503 MAIL_MAIN_OFFLINE). It reads, searches, marks and archives; it cannot add or remove an account, change the switch or move a
// message back, and it never sees an authorization code. server.js mounts this before the body parsers and the gates; the router reads its own bodies.
const express = require('express');
const { createMailRouter } = require('./mail');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

function createMailRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  backend,
  getBackend = () => require('../services/mail-home').getMailBackend(),
  grants = undefined,
} = {}) {
  const router = express.Router();
  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'mail', scope: null, what: 'tcli mail', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    return next();
  };
  router.use('/mail', gate, createMailRouter({ backend, getBackend, agent: true }), (req, res) => {
    res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such mail route; update tcli or T-Agent' });
  });
  return router;
}

module.exports = { createMailRelayRouter };
