// The settings of the agent backends (services/agent-backends.js, "Agent backends" in docs/design/agent-backends.md):
//   GET /api/agent-backends/settings -> { backends: { deepseek: {...}, glm: {...} } }
//   PUT /api/agent-backends/settings { backend, api_key?, clear?, region?, claude_model?, claude_small_model?, codex_model? } -> the same answer
// Status only: a key is never in an answer. The settings are one shared setting (settings sync, groups agent-backends and claude-backends), so there is no /v1
// route and nothing in the device-settings allowlist; a linked engine gets them through the sync.
const express = require('express');
const clientOrigin = require('../middleware/client-origin');
const { AgentBackendError } = require('../services/agent-backends');
const { ClaudeBackendError } = require('../services/claude-backends');

function createAgentBackendsRouter(options = {}) {
  const service = options.service || require('../services/agent-backends').createAgentBackends({ db: require('../db'), sessionSecret: require('../config').sessionSecret });
  const router = express.Router();
  router.use(clientOrigin, options.requireAuth || require('../middleware/auth'), express.json({ limit: '16kb' }));
  const owner = req => req.session.user.login;
  router.get('/settings', (req, res) => { res.set('Cache-Control', 'no-store'); res.json(service.view(owner(req))); });
  router.put('/settings', (req, res) => { res.set('Cache-Control', 'no-store'); res.json(service.save(owner(req), req.body)); });
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof AgentBackendError || error instanceof ClaudeBackendError) return res.status(error.statusCode).json({ error: error.message });
    return res.status(error.statusCode || 500).json({ error: 'The settings could not be saved' });
  });
  return router;
}

module.exports = { createAgentBackendsRouter };
