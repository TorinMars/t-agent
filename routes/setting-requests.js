// The person's answer to a waiting request of `tcli settings` given on the page of a linked engine ("Answering from a linked engine" in
// docs/design/agent-settings.md), and the switch for it. Two hops:
//   POST /api/remote-servers/:id/setting-requests/:requestId/answer   the answering engine's own page (signed in, same origin) -> its server
//   POST /v1/setting-requests/:requestId/answer                       its server -> the engine that holds the request, with the service link's token
// The holding engine accepts a link token only and answers only requests it holds itself; nothing is passed on a second time.
const express = require('express');
const { INTERNAL } = require('../lib/internal-request');
const { CAPABILITY } = require('../services/linked-answers');

// The one error shape: { error: <code>, message }, never cached.
function sendError(res, error) {
  const known = error && /^[A-Z0-9_]+$/.test(error.code || '') && Number.isInteger(error.statusCode);
  if (!known) console.warn(`[setting requests] a request failed: ${error && error.message}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store')
    .json(known ? { error: error.code, message: String(error.message).slice(0, 400) } : { error: 'SETTINGS_FAILED', message: 'The request failed on the server' });
}
const fail = (code, message, statusCode) => Object.assign(new Error(message), { code, statusCode });
const notFound = () => fail('APPROVAL_NOT_FOUND', 'There is no such request', 404);

// The holding engine: POST /:id/answer under /v1/setting-requests. The name and instance id that are recorded come from the link record, not the request.
function createEngineSettingRequestsRouter({
  service = () => require('../services/agent-settings').getAgentSettings(),
  serviceLinks = () => require('../services/service-links').getServiceLinks(),
  requireEngineAuth = require('../middleware/engine-auth'),
  visibility = () => require('../services/task-visibility').getTaskVisibility(),
  enabled = () => require('../services/linked-answers').enabledNow(),
} = {}) {
  const router = express.Router();
  router.use(requireEngineAuth(), (req, res, next) => {
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).set('Cache-Control', 'no-store').json({ error: 'LINKED_ONLY' });
    req.link = link;
    next();
  });
  router.post('/:id/answer', express.json({ limit: '4kb' }), async (req, res) => {
    try {
      if (!enabled()) throw fail('LINKED_ANSWERS_OFF', 'This device takes answers on its own page only', 403);
      const task = service().taskOf(req.params.id);
      // A request of a task this link may not see is not there for it (the same answer as an unknown id).
      if (task === null || !visibility().visible(req.link.id, [task], id => id).length) throw notFound();
      const from = { name: String(req.link.name || '').slice(0, 80), instance_id: req.link.peer_instance_id || null };
      res.set('Cache-Control', 'no-store').json(await service().answer(req.params.id, (req.body || {}).answer, { from }));
    } catch (error) { sendError(res, error); }
  });
  return router;
}

// The answering engine: POST /:id/setting-requests/:requestId/answer under /api/remote-servers. Only the signed-in person's own page: the request of a
// route run inside this process for an agent session (lib/internal-request.js) is refused, and no token is a sign-in.
// deps: { remoteTarget(req, res), remoteHas(target, res, capability), request, safeError }.
function mountProxyRoutes(router, { remoteTarget, remoteHas, request, safeError, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') }) {
  const personOnly = (req, res, next) => (req[INTERNAL]
    ? res.status(403).set('Cache-Control', 'no-store').json({ error: 'PERSON_ONLY', message: 'Only the signed-in person answers a request' })
    : next());
  router.post('/:id/setting-requests/:requestId/answer', personOnly, clientOrigin, requireAuth, express.json({ limit: '4kb' }), async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    if (!/^sr_[0-9a-f]{1,32}$/.test(req.params.requestId)) return sendError(res, notFound());
    const supported = await remoteHas(target, res, CAPABILITY);
    if (supported === null) return;
    if (!supported) return sendError(res, fail('SETTING_REQUESTS_UNSUPPORTED', 'This device runs an older version: answer on its own page', 501));
    try {
      res.set('Cache-Control', 'no-store').json(await request(target.row.base_url, `/v1/setting-requests/${req.params.requestId}/answer`, target.token, {
        method: 'POST', body: { answer: (req.body || {}).answer },
        timeoutMs: 60_000, // an allowed change is applied before the holding engine answers
      }));
    } catch (error) { res.status(error.statusCode || 502).set('Cache-Control', 'no-store').json({ error: safeError(error) }); }
  });
}

// The page's switch (/api/linked-answers, behind the login and the same-origin gate): GET / -> { enabled }, PUT / { enabled } -> { enabled }.
function createLinkedAnswersRouter({
  getService = () => { const service = require('../services/linked-answers'); return { enabledNow: service.enabledNow, setEnabled: value => service.setEnabled(require('../db'), value) }; },
  requireAuth = require('../middleware/auth'),
  clientOrigin = require('../middleware/client-origin'),
} = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  router.get('/', (req, res) => res.json({ enabled: getService().enabledNow() }));
  router.put('/', (req, res) => {
    try { res.json({ enabled: getService().setEnabled(req.body && req.body.enabled) }); }
    catch (error) { sendError(res, error); }
  });
  return router;
}

module.exports = { createEngineSettingRequestsRouter, mountProxyRoutes, createLinkedAnswersRouter };
