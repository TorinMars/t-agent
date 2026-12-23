// The switch "Continue interrupted sessions after a restart" for the page's Settings ("Continuing an interrupted turn" in docs/design/terminals.md). The normal login
// and same-origin writes, like every setting. Mounted in server.js at /api/restart-continue.
//   GET /  -> { enabled }
//   PUT /  { enabled: boolean } -> { enabled }; 400 VALIDATION_FAILED otherwise. The change reaches the other engines through the settings sync (group restart-continue).
//   GET /report  -> what the last restart interrupted, session by session ({ boot_id, done, sessions: [...] }, sessions empty when nothing was).
//   POST /report/continue { task_id, terminal_id } -> { success: true }; 409 { error } when the session is not typed into (BUSY, SHELL_PROMPT, NOT_RUNNING,
//                    GONE, NOT_INTERRUPTED).
const express = require('express');

// { enabledNow(), setEnabled(value) } over this server's database.
const defaultService = () => { const service = require('../services/restart-continue'); return { enabledNow: service.enabledNow, setEnabled: value => service.setEnabled(require('../db'), value) }; };

// The list of interrupted sessions, shared with the engine route of the same name (routes/engine-v1.js).
function reportHandlers(terminals = () => require('./terminal')) {
  return {
    detail(req, res) {
      res.set('Cache-Control', 'no-store');
      try { res.json(terminals().restartDetail(req.restartTaskIds || null)); } // a linked engine sees only its visible tasks (routes/engine-v1.js)
      catch (error) { console.warn(`[restart-continue] the list could not be read: ${error.message}`); res.status(500).json({ error: 'RESTART_REPORT_FAILED' }); }
    },
    resume(req, res) {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      try {
        const result = terminals().continueInterrupted(body.task_id, body.terminal_id);
        if (result.ok) return res.json({ success: true });
        return res.status(409).json({ error: result.code });
      } catch (error) { console.warn(`[restart-continue] a session could not be continued: ${error.message}`); return res.status(error.statusCode || 500).json({ error: 'RESTART_CONTINUE_FAILED' }); }
    },
  };
}

function createRestartContinueRouter({ getService = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'), terminals } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  const report = reportHandlers(terminals);
  router.get('/report', report.detail);
  router.post('/report/continue', report.resume);
  router.get('/', (req, res) => res.json({ enabled: getService().enabledNow() }));
  router.put('/', (req, res) => {
    try { res.json({ enabled: getService().setEnabled(req.body && req.body.enabled) }); }
    catch (error) { res.status(error.statusCode || 500).json({ error: error.code || 'RESTART_CONTINUE_FAILED' }); }
  });
  return router;
}

module.exports = { createRestartContinueRouter, reportHandlers, REPORT_CAPABILITY: 'terminal:restart-report' };
