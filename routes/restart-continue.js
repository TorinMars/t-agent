// The switch "Continue interrupted sessions after a restart" for the page's Settings ("Continuing an interrupted turn" in docs/design/terminals.md). The normal login
// and same-origin writes, like every setting. Mounted in server.js at /api/restart-continue.
//   GET /  -> { enabled }
//   PUT /  { enabled: boolean } -> { enabled }; 400 VALIDATION_FAILED otherwise. The change reaches the other engines through the settings sync (group restart-continue).
const express = require('express');

// { enabledNow(), setEnabled(value) } over this server's database.
const defaultService = () => { const service = require('../services/restart-continue'); return { enabledNow: service.enabledNow, setEnabled: value => service.setEnabled(require('../db'), value) }; };

function createRestartContinueRouter({ getService = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  router.get('/', (req, res) => res.json({ enabled: getService().enabledNow() }));
  router.put('/', (req, res) => {
    try { res.json({ enabled: getService().setEnabled(req.body && req.body.enabled) }); }
    catch (error) { res.status(error.statusCode || 500).json({ error: error.code || 'RESTART_CONTINUE_FAILED' }); }
  });
  return router;
}

module.exports = { createRestartContinueRouter };
