'use strict';
// The routes of the steward ("Routes" in docs/design/attention-steward.md), added to the /api/attention router by routes/attention.js. What the
// steward's token may not do is checked before every route. The messages and the steward's commands are this engine's own (its message runs), so they
// come before the forwarding to the main engine; the state and a note are where the tasks are, so they come after it.
const { AttentionError } = require('../services/attention');

function sendError(res, error) {
  const known = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode);
  if (!known) console.warn(`T-Attention steward: ${error && (error.stack || error.message)}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store')
    .json(known ? { error: error.code, message: String(error.message).slice(0, 400) } : { error: 'INTERNAL_ERROR', message: 'The attention service failed' });
}
const route = (status, handler) => async (req, res) => {
  try { res.status(status).json(await handler(req)); } catch (error) { sendError(res, error); }
};

// steward(): services/attention-steward.js.
function addStewardRoutes(router, { steward, sessionOnly }) {
  router.use((req, res, next) => {
    const auth = req.attentionAuth;
    if (auth.kind !== 'token' || !auth.tagent) return next();
    const service = steward();
    if (!service.isSteward(auth)) return next();
    req.stewardCall = true;
    return service.guard({ method: req.method, path: req.path, body: req.body }).then(next, error => sendError(res, error));
  });
  router.get('/assignees/overview', route(200, () => steward().overview()));
  router.post('/steward/messages', sessionOnly, route(202, req => steward().message(req.body)));
  router.post('/steward/auto', sessionOnly, route(202, req => steward().auto(req.body)));
  router.post('/steward/send', route(202, req => steward().send(req.attentionAuth, req.body)));
  router.post('/steward/handout', route(202, req => steward().handout(req.attentionAuth, req.body)));
  // A permission request of another session on this engine, by the ref of its offer.
  router.post('/steward/approvals/:ref/allow', route(200, req => steward().allow(req.attentionAuth, req.params.ref)));
  router.post('/steward/approvals/:ref/leave', route(200, req => steward().leave(req.attentionAuth, req.params.ref, req.body)));
}

// service: the attention service of this engine.
function addStewardHomeRoutes(router, { steward, service, sessionOnly, actor }) {
  router.get('/steward', sessionOnly, route(200, () => ({ steward: steward().view() })));
  router.patch('/steward', sessionOnly, route(200, async req => ({ steward: await steward().patch(req.body) })));
  router.post('/steward/setup', sessionOnly, route(200, async req => ({ steward: await steward().setup(req.body) })));
  router.post('/:id/note', route(200, req => {
    if (!/^\d{1,15}$/.test(req.params.id)) throw new AttentionError('ITEM_NOT_FOUND', 'Task not found', 404);
    return service.addNote(Number(req.params.id), req.body, { actor: actor(req), by: req.stewardCall ? 'steward' : null });
  }));
}

module.exports = { addStewardRoutes, addStewardHomeRoutes };
