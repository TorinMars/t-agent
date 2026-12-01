// The settings of the backends of Claude terminals (services/claude-backends.js, "Claude backends" in docs/design/claude-backends.md):
//   GET /api/claude-backends/settings -> { deepseek: { keySet, keySource: 'own' | 'translator' | null, model, small_model, default_model, default_small_model } }
//   PUT /api/claude-backends/settings { backend?: 'deepseek', api_key?, model?, small_model?, clear? } -> the same answer
// Status only: the key is never in an answer. The key and the models are one shared setting (settings sync, group claude-backends), so there is no
// /v1 route and nothing in the device-settings allowlist; a linked engine gets them through the sync.
const express = require('express');
const clientOrigin = require('../middleware/client-origin');
const { ClaudeBackendError } = require('../services/claude-backends');

function createClaudeBackendsRouter(options = {}) {
  const service = options.service || require('../services/claude-backends').createClaudeBackends({ db: require('../db'), sessionSecret: require('../config').sessionSecret });
  const router = express.Router();
  router.use(clientOrigin, options.requireAuth || require('../middleware/auth'), express.json({ limit: '16kb' }));
  const owner = req => req.session.user.login;
  router.get('/settings', (req, res) => { res.set('Cache-Control', 'no-store'); res.json(service.view(owner(req))); });
  router.put('/settings', (req, res) => { res.set('Cache-Control', 'no-store'); res.json(service.save(owner(req), req.body)); });
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof ClaudeBackendError) return res.status(error.statusCode).json({ error: error.message });
    return res.status(error.statusCode || 500).json({ error: 'The settings could not be saved' });
  });
  return router;
}

module.exports = { createClaudeBackendsRouter };
