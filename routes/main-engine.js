'use strict';
// The main engine of the linked engines, chosen on the page ("Main engine" in docs/design/settings-sync.md). Behind the browser session and the
// same-origin gate of /api, like every setting.
//   GET /api/main-engine -> { main: { instance_id, name, self, online, linked, supported } | null,
//     candidates: [{ instance_id, name, self, online, supported, company_computer, reason }] }
//     `candidates` are this engine and the linked devices. `supported`: the engine lists `settings:main` (null: not known, it is offline and was never
//     read). `reason`: null, or why it cannot be chosen (`company_computer`, `unsupported`); an offline engine can be chosen.
//   PUT /api/main-engine { instance_id } -> the same answer. 400 VALIDATION_FAILED (not one of the candidates), 400 MAIN_ENGINE_COMPANY (a company
//     computer cannot be the main engine), 400 MAIN_ENGINE_UNSUPPORTED (an engine without `settings:main`). There is no way to unmark from the page:
//     another engine is chosen instead.
const express = require('express');

const CODE = /^[A-Z0-9_]{1,64}$/;
const send = (res, error, next) => {
  const status = error && error.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 500) return res.status(status).json({ error: CODE.test(error.message || '') ? error.message : 'VALIDATION_FAILED' });
  return next(error);
};

function createMainEngineRouter(options = {}) {
  const { mainEngine = () => require('../services/main-engine').getMainEngine() } = options;
  const router = express.Router();
  router.get('/', async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(await mainEngine().view()); } catch (error) { send(res, error, next); }
  });
  router.put('/', async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(await mainEngine().choose(req.body && req.body.instance_id)); } catch (error) { send(res, error, next); }
  });
  return router;
}

module.exports = { createMainEngineRouter };
