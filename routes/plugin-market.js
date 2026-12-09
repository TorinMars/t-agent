'use strict';
// "Plugins on every device" for the page (services/plugins-everywhere.js; "Plugins on every device" in docs/design/plugin-market.md). Mounted in server.js at
// /api/plugin-market, behind the session and same-origin gates of /api, like every setting.
//   GET  /installed                     -> { configured, plugins: { <name>: entry }, seeded }   the shared list (core group plugins-installed)
//   PUT  /installed { plugins: { <name>: { installed, kind?, source?, version?, commit? } } } -> the same, once the entries are stored (this engine applies them next)
//   POST /installed/seed { plugins }    -> the same: adds only the names the list does not hold yet (the first-run start of an engine that is not the main one)
//   GET  /status                        -> this engine's plugins and the outcome of its last reconcile (also read through /api/device-settings/<id>/plugin-market/status)
//   POST /retry/:name                   -> the same, after the plugin's reconcile was started again on this engine
// The three /installed routes are core routes (lib/main-settings-routes.js): once a main engine is marked the page sends them there. A bad body is 400
// PLUGINS_INSTALLED_INVALID, a built-in name 400 PLUGIN_BUILT_IN.
const express = require('express');

const defaultService = () => require('../services/plugins-everywhere').getPluginsEverywhere();

function sendError(res, error) {
  if (error && error.statusCode === 400 && typeof error.code === 'string') return res.status(400).json({ error: error.code, message: error.message });
  console.error('[plugins]', error && error.message);
  return res.status(500).json({ error: 'PLUGINS_FAILED', message: 'The plugins of every device could not be changed' });
}
const handle = handler => async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(await handler(req)); } catch (error) { sendError(res, error); }
};

function createPluginMarketRouter({ getService = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/installed', handle(() => getService().view()));
  router.put('/installed', handle(req => getService().save(req.body && req.body.plugins)));
  router.post('/installed/seed', handle(req => getService().addSeed(req.body && req.body.plugins)));
  router.get('/status', handle(() => getService().status()));
  router.post('/retry/:name', handle(req => getService().retry(req.params.name)));
  return router;
}

module.exports = { createPluginMarketRouter };
