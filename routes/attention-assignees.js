'use strict';
// The routes of assignees and commands ("Routes" in docs/design/attention-assignees.md), added to the /api/attention router by
// routes/attention.js before its item routes and before the forwarding to the main engine. The list and the sending are this engine's own (its
// store, its message runs); what touches a task goes through services/attention-commands.js, which reaches the main engine when there is one.
// Everything that sends text into a session or manages assignees is for the browser session only; `join` is also for tokens (`t-attention join`).
const ID = /^(\d{1,15})$/;

function sendError(res, error) {
  const known = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode);
  if (!known) console.warn(`T-Attention assignees: ${error && (error.stack || error.message)}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store')
    .json(known ? { error: error.code, message: String(error.message).slice(0, 400), ...(error.extra || {}) } : { error: 'INTERNAL_ERROR', message: 'The attention service failed' });
}

// assignees, commands: the services, or functions that make them on first use.
function addAssigneeRoutes(router, { assignees, commands, sessionOnly }) {
  const store = () => (typeof assignees === 'function' ? assignees() : assignees);
  const work = () => (typeof commands === 'function' ? commands() : commands);
  const route = (status, handler) => async (req, res) => {
    try {
      const answer = await handler(req);
      res.status(status).json(answer);
    } catch (error) { sendError(res, error); }
  };
  const who = req => ({ owner: req.session.user.login, task_id: 0, terminal_id: 'page' });
  const actor = req => (req.attentionAuth.kind === 'token' ? req.attentionAuth.name : 'user');
  const itemId = value => {
    if (!ID.test(String(value))) throw Object.assign(new Error('Task not found'), { code: 'ITEM_NOT_FOUND', statusCode: 404 });
    return Number(value);
  };

  router.get('/assignees', sessionOnly, route(200, () => ({ assignees: store().list(), limits: store().limits })));
  router.post('/assignees', sessionOnly, route(201, req => ({ assignee: store().add(req.body) })));
  router.post('/assignees/order', sessionOnly, route(200, req => ({ assignees: store().order(req.body) })));
  router.post('/assignees/commands/undo', sessionOnly, route(200, req => work().undo(who(req), req.body)));
  router.get('/assignees/runs/:runId', sessionOnly, route(200, req => work().run(who(req), req.params.runId, Math.max(0, Math.min(25, Number.parseInt(req.query.wait, 10) || 0)))));
  router.post('/assignees/:id/commands', sessionOnly, route(202, req => work().command(who(req), req.params.id, req.body)));
  router.patch('/assignees/:id', sessionOnly, route(200, req => ({ assignee: store().update(req.params.id, req.body) })));
  router.delete('/assignees/:id', sessionOnly, route(200, req => { store().remove(req.params.id); return { ok: true }; }));

  router.post('/:id/join', route(200, req => work().join(itemId(req.params.id), req.body, actor(req))));
  router.post('/:id/split', route(200, req => work().split(itemId(req.params.id), req.body, actor(req))));
  router.post('/:id/command/send', sessionOnly, route(202, req => work().resend(who(req), itemId(req.params.id))));
  // The desk ("Say and hand out" in docs/design/attention-desk.md).
  router.post('/:id/say', sessionOnly, route(202, req => work().say(who(req), itemId(req.params.id), req.body)));
  router.post('/:id/handout', sessionOnly, route(202, req => work().handout(who(req), itemId(req.params.id), req.body)));
  router.post('/:id/say/record', sessionOnly, route(200, req => work().items.say(itemId(req.params.id), req.body || {})));
  router.post('/:id/handout/record', sessionOnly, route(200, req => work().items.handout(itemId(req.params.id), req.body || {})));
  router.post('/:id/handout/record/remove', sessionOnly, route(200, req => work().items.undoHandout(itemId(req.params.id), (req.body || {}).undo)));
  // The timeline writes of a command, used by an engine whose tasks are on this one (services/attention-commands.js).
  router.post('/:id/instructions', sessionOnly, route(200, req => work().items.addInstruction(itemId(req.params.id), req.body || {})));
  router.post('/:id/instructions/:event', sessionOnly, route(200, req => work().items.setInstructionSent(itemId(req.params.id), Number(req.params.event), (req.body || {}).sent_at)));
  router.post('/:id/instructions/:event/remove', sessionOnly, route(200, req => work().items.removeInstruction(itemId(req.params.id), Number(req.params.event), (req.body || {}).undo)));
}

module.exports = { addAssigneeRoutes };
