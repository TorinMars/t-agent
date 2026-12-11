'use strict';
// The apps of the page: which are on and which are pinned ("Server state" and "Migration" step 3 in docs/design/apps-and-navigation.md;
// services/apps-enabled.js). Mounted in server.js at /api/apps, behind the session and same-origin gates of /api, like every setting.
//   GET /api/apps?platform=web|android|ios|mac[,...] -> { platform, apps: [{ id, title, summary, icon, kind, platforms, default, on, can_disable, pinnable, pinned }],
//         pins: { order, bar, rail, max_bar, max_rail } }   the entries of the registry that have a screen on the platform (web by default; several joined by commas give the union, the page of the Android app asks `web,android`), core ones always on;
//         `pins`: the pinned apps that count, in the order of their pin time, `bar` the one of the phone bar, `rail` the (up to three) of the wide rail
//   PUT /api/apps/:id { on: true | false }                    -> { changed, ...the same }   turn an app on or off for every engine (a core app: 400 APP_CORE)
//   PUT /api/apps/:id { pinned: true | false, replace?: <id> } -> { changed, ...the same }   pin or unpin (the shared page state key h5-apps-pinned); pinning
//         with every place taken is 409 APP_PINS_FULL { pins } unless `replace` names the pinned app to drop; 409 APP_OFF for an app that is off;
//         400 APP_NOT_PINNABLE for an app that cannot be pinned; 404 APP_UNKNOWN; 400 VALIDATION_FAILED unless exactly one of `on` and `pinned` is sent
// A PUT with `on` is a core route (lib/main-settings-routes.js): once a main engine is marked the page sends it there. A PUT with `pinned` is not (the
// pins are the shared page state, which every engine syncs on its own), nor is the read of this engine's copy besides the one the page asks the main engine.
const express = require('express');

const defaultService = () => require('../services/apps-enabled').getAppsEnabled();

function sendError(res, error) {
  if (error && Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 500 && typeof error.code === 'string') {
    return res.status(error.statusCode).json({ error: error.code, message: error.message, ...(error.pins ? { pins: error.pins } : {}) });
  }
  console.error('[apps]', error && error.message);
  return res.status(500).json({ error: 'APPS_FAILED', message: 'The apps could not be changed' });
}
const handle = handler => (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(handler(req)); } catch (error) { sendError(res, error); }
};

function createAppsRouter({ getService = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  const owner = req => req.session.user.login;
  router.get('/', handle(req => getService().view(owner(req), req.query.platform)));
  router.put('/:id', handle(req => getService().change(owner(req), req.params.id, req.body, req.query.platform)));
  return router;
}

module.exports = { createAppsRouter };
