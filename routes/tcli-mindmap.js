'use strict';
// The relay of `tcli mindmap` (scripts/tcli-mindmap.js; "Mind maps (tcli mindmap)" in docs/design/tcli.md): /api/tcli/mindmaps, for a program in a T-Agent
// terminal. The gate is the one of the site relay: the terminal credential (X-T-Agent-Task, X-T-Agent-Terminal, X-T-Agent-Token) and this machine only; a
// request without those headers, or from another machine, is passed on untouched (`next('router')`), so it meets the login gate like every route.
// After the gate it is the page's own router (createMindmapRouter of routes/mindmap.js) over the SAME service instance and the SAME sync function as
// /api/mindmaps, so everything is as it is for the page: with a main engine the maps are on it (or 503 MINDMAP_HOME_OFFLINE), a save carries the revision
// it read (409 MINDMAP_CONFLICT with `current_revision`), a body is at most 8 MB. server.js mounts this before the body parsers and the gates; the
// router reads its own bodies, after the credential check.
const express = require('express');
const { createMindmapRouter } = require('./mindmap');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

function createMindmapRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  service,
  getService = () => require('../services/mindmap').getMindmapService(),
  sync = () => null,
  grants = undefined,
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

  router.use('/mindmaps', gate, createMindmapRouter({ service, getService, sync }), (req, res) => {
    res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such mind map route; update tcli or T-Agent' });
  });
  return router;
}

module.exports = { createMindmapRelayRouter };
