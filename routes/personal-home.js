// The Engine route of the home of personal data ("The home of personal data" in docs/design/settings-sync.md).
//   POST /v1/personal-home { instance_id, public_key, sealed } -> { instance_id, sealed }
// Link tokens only (403 LINKED_ONLY for any other Engine token). Capability `personal:home`; 404 with the settings sync off. The request { feature, method,
// path, body } and the answer { status, body } travel only inside the sealed envelopes of services/personal-home.js (bodies hold the person's own data), and
// only an engine that is the main one answers (409 NOT_MAIN_ENGINE). The body goes through the server's global JSON parser (32 MB; a map is 8 MB at most).
const express = require('express');

const CODE = /^[A-Z0-9_]{1,64}$/;
const send = (res, error, next) => {
  const status = error && error.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 600) return res.status(status).json({ error: CODE.test(error.message || '') ? error.message : 'PERSONAL_HOME_FAILED' });
  return next(error);
};

function createEnginePersonalHomeRouter(options = {}) {
  const {
    home = () => require('../services/personal-home').getPersonalHome(),
    serviceLinks = () => require('../services/service-links').getServiceLinks(),
    requireEngineAuth = require('../middleware/engine-auth'),
    syncEnabled = () => require('../services/settings-sync').syncEnabled(),
  } = options;
  const router = express.Router();
  router.use((req, res, next) => (syncEnabled() ? next() : res.status(404).json({ error: 'NOT_FOUND' })));
  router.use(requireEngineAuth(), (req, res, next) => {
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
    req.serviceLink = link;
    next();
  });
  router.post('/', async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(await home().serve(req.serviceLink, req.body)); } catch (error) { send(res, error, next); }
  });
  return router;
}

module.exports = { createEnginePersonalHomeRouter };
