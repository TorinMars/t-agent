'use strict';
// The Android app's side of its settings for agent sessions ("Phone settings" in docs/design/phone-settings.md), mounted at /api/android-app/config behind
// the login (the app's web view cookie), the same-origin rule and the main-engine gate of the app routes:
//   PUT  /snapshot          { phone, name, app_version, allow_changes, settings: [{ id, value, needs? }] }   (POST too: the app has no PUT everywhere)
//   GET  /changes?phone=    { changes: [{ id, setting, value, expires_at }] }, each given out once
//   POST /results           { phone, results: [{ id, ok, value?, needs?, code? }], snapshot? }
// No terminal token or engine link reaches these; agent sessions use /api/tcli/agent/phone (routes/tcli-settings.js).
const express = require('express');
const { PhoneConfigError } = require('../services/phone-config');

function createPhoneConfigRouter({
  service = () => require('../services/phone-config').getPhoneConfig(),
  requireAuth = require('../middleware/auth'),
  clientOrigin = require('../middleware/client-origin'),
} = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '256kb' }));
  const s = () => (typeof service === 'function' ? service() : service);
  const respond = (res, work) => Promise.resolve().then(work)
    .then(value => res.set('Cache-Control', 'no-store').json(value))
    .catch(error => {
      const known = error instanceof PhoneConfigError;
      if (!known) console.warn(`Phone settings: ${error && error.message}`);
      res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({ error: known ? error.code : 'PHONE_CONFIG_FAILED', message: known ? error.message : 'The request failed' });
    });
  const snapshot = (req, res) => respond(res, () => s().saveSnapshot(req.body || {}));
  router.route('/snapshot').put(snapshot).post(snapshot);
  router.get('/changes', (req, res) => respond(res, () => s().takeChanges(String(req.query.phone || ''))));
  router.post('/results', (req, res) => respond(res, () => s().saveResults(req.body || {})));
  router.use((error, req, res, next) => {
    if (error && error.type) return res.status(400).json({ error: 'INVALID_REQUEST', message: error.type === 'entity.too.large' ? 'The request is too large' : 'Invalid JSON body' });
    return next(error);
  });
  return router;
}

module.exports = { createPhoneConfigRouter };
