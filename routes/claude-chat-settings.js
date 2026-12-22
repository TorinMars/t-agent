// The limit of running Claude chat processes of this computer (docs/design/claude-chat.md), with the normal login and same-origin writes like every
// setting. Mounted in server.js at /api/claude-chat-settings; `tcli settings` reads and writes it through this route.
//   GET /  -> { max_live }
//   PUT /  { max_live: 1..32 } -> { max_live }; 400 VALIDATION_FAILED otherwise.
const express = require('express');

const defaultService = () => require('../services/claude-chat-settings').createClaudeChatSettings({ db: require('../db') });

function createClaudeChatSettingsRouter({ getService = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  router.get('/', (req, res) => res.json(getService().get()));
  router.put('/', (req, res) => {
    try { res.json(getService().set(req.body && req.body.max_live)); }
    catch (error) { res.status(error.statusCode || 500).json({ error: error.code || 'CHAT_SETTINGS_FAILED' }); }
  });
  return router;
}

module.exports = { createClaudeChatSettingsRouter };
