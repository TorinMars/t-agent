'use strict';
// The shared clipboard between linked engines (services/clipboard-sync.js; "Sync between engines" in docs/design/shared-clipboard.md), at /v1/clipboard:
//   GET /status, POST /pull, POST /blob, POST /poke, PUT /device. Only a token issued for a live service link gets in (403 LINKED_ONLY).
const express = require('express');

const CODE = /^[A-Z0-9_]{1,64}$/;

function createEngineClipboardRouter({
  service = () => require('../services/clipboard-sync').getClipboardSync(),
  serviceLinks = () => require('../services/service-links').getServiceLinks(),
  requireEngineAuth = require('../middleware/engine-auth'),
  enabled = () => require('../services/clipboard-sync').syncEnabled(),
} = {}) {
  const router = express.Router();
  router.use((req, res, next) => (enabled() ? next() : res.status(404).json({ error: 'NOT_FOUND' })));
  router.use(requireEngineAuth(), (req, res, next) => {
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
    req.serviceLink = link;
    next();
  });
  const handle = run => (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(run(req)); } catch (error) {
      const status = error && error.statusCode;
      if (Number.isInteger(status) && status >= 400 && status < 500) return res.status(status).json({ error: CODE.test(error.code || '') ? error.code : CODE.test(error.message || '') ? error.message : 'INVALID_CLIPBOARD_SYNC' });
      return next(error);
    }
  };
  router.get('/status', handle(req => service().engineStatus(req.serviceLink)));
  router.post('/pull', handle(req => service().enginePull(req.serviceLink, req.body)));
  router.post('/blob', handle(req => service().engineBlob(req.serviceLink, req.body)));
  router.post('/poke', handle(req => service().enginePoke(req.serviceLink, req.body)));
  router.put('/device', handle(req => service().engineDevice(req.serviceLink, req.body)));
  return router;
}

module.exports = { createEngineClipboardRouter };
