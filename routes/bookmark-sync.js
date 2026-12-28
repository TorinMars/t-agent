// The bookmarks of T-Agent Browser between linked engines (services/bookmark-chunk-sync.js; "Bookmark sync" in docs/design/browser-app-data.md).
// GET /v1/browser-bookmarks?public_key= -> { instance_id, public_key, sealed }, POST /v1/browser-bookmarks/exchange { instance_id, public_key,
// sealed } -> { instance_id, sealed }. Only a token of a live service link gets in, like settings sync; off with it.
const express = require('express');

const CODE = /^[A-Z0-9_]{1,64}$/;
function send(res, error, next) {
  const status = error && error.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 500) return res.status(status).json({ error: CODE.test(error.message || '') ? error.message : 'INVALID_BOOKMARK_SYNC' });
  return next(error);
}

function createEngineBookmarkSyncRouter({
  service = null,
  serviceLinks = require('../services/service-links').getServiceLinks(),
  requireEngineAuth = require('../middleware/engine-auth'),
} = {}) {
  const router = express.Router();
  const sync = () => service || require('../services/bookmark-chunk-sync').getBookmarkChunkSync();
  router.use((req, res, next) => (require('../services/settings-sync').syncEnabled() ? next() : res.status(404).json({ error: 'NOT_FOUND' })));
  router.use(requireEngineAuth(), (req, res, next) => {
    const link = serviceLinks.linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
    req.serviceLink = link;
    next();
  });
  router.get('/', (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(sync().engineDigests(req.serviceLink, req.query.public_key)); }
    catch (error) { send(res, error, next); }
  });
  router.post('/exchange', (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(sync().engineExchange(req.serviceLink, req.body)); }
    catch (error) { send(res, error, next); }
  });
  return router;
}

module.exports = { createEngineBookmarkSyncRouter };
