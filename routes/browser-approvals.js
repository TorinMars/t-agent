// The routes of the browser requests ("Approvals on the server: requests, rules, the page API" in docs/design/browser-permissions.md): the page's
// list and answer (behind the /api login and origin gate of server.js, which also parses the JSON body), the same for a linked engine, and the proxy
// of this machine's page to a linked engine.
const express = require('express');
const { CAPABILITY } = require('../services/browser-approvals');

const notFound = () => Object.assign(new Error('There is no such request'), { code: 'APPROVAL_NOT_FOUND', status: 404 });
const numbers = values => new Set((Array.isArray(values) ? values : []).map(value => Number(value)).filter(value => Number.isFinite(value)));

// The one error shape of all three routers: { error: <code>, message }, never cached.
function sendError(res, error) {
  res.status((error && error.status) || 500).set('Cache-Control', 'no-store')
    .json({ error: (error && error.code) || 'INTERNAL_ERROR', message: error && error.message });
}

// The page (behind the login): GET / and POST /:id/answer, for the tasks of the signed-in owner.
function createBrowserApprovalsPageRouter({
  approvals = () => require('../services/browser-approvals').getBrowserApprovals(),
  taskIds = req => require('../services/task-archive').activeTaskIds(require('../db'), req.session.user.login),
} = {}) {
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', (req, res) => {
    try { res.json({ requests: approvals().list(taskIds(req)) }); } catch (error) { sendError(res, error); }
  });
  router.post('/:id/answer', async (req, res) => {
    try {
      const id = req.params.id;
      const found = approvals().get(id);
      // A request of another task is not there for this person (the same answer as an unknown id).
      if (found && found.state === 'open' && !numbers(taskIds(req)).has(Number(found.request.task_id))) throw notFound();
      res.json(await approvals().answer(id, String((req.body || {}).answer)));
    } catch (error) { sendError(res, error); }
  });
  return router;
}

// A linked engine: GET /browser/approvals and POST /browser/approvals/:id/answer on the /v1 router.
// deps: { requireEngineAuth, visibleTo(req, items, idOf), activeTaskIds(req) }.
function mountEngineRoutes(router, { requireEngineAuth, visibleTo, activeTaskIds }) {
  const visibleIds = req => numbers(visibleTo(req, activeTaskIds(req)));
  router.get('/browser/approvals', requireEngineAuth('terminal:execute'), (req, res) => {
    try { res.json({ requests: require('../services/browser-approvals').getBrowserApprovals().list([...visibleIds(req)]) }); }
    catch (error) { sendError(res, error); }
  });
  router.post('/browser/approvals/:id/answer', requireEngineAuth('terminal:execute'), express.json({ limit: '16kb' }), async (req, res) => {
    try {
      const approvals = require('../services/browser-approvals').getBrowserApprovals();
      const id = req.params.id;
      const found = approvals.get(id);
      // A request of a task this link may not see is not there for it (the same answer as an unknown id).
      if (found && found.state === 'open' && !visibleIds(req).has(Number(found.request.task_id))) throw notFound();
      res.json(await approvals.answer(id, String((req.body || {}).answer)));
    } catch (error) { sendError(res, error); }
  });
}

// The proxy of this machine's page to a linked engine: POST /:id/browser-approvals/:approvalId/answer.
// deps: { remoteTarget(req, res), remoteHas(target, res, capability), request, safeError }.
function mountProxyRoutes(router, { remoteTarget, remoteHas, request, safeError }) {
  router.post('/:id/browser-approvals/:approvalId/answer', async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    const supported = await remoteHas(target, res, CAPABILITY);
    if (supported === null) return;
    if (!supported) {
      return res.status(501).set('Cache-Control', 'no-store').json({
        error: 'BROWSER_APPROVALS_UNSUPPORTED', message: 'This device runs an older version without browser requests; update it first',
      });
    }
    try {
      const result = await request(target.row.base_url, `/v1/browser/approvals/${encodeURIComponent(req.params.approvalId)}/answer`, target.token, {
        method: 'POST', body: { answer: (req.body || {}).answer },
      });
      res.json(result);
    } catch (error) { res.status(error.statusCode || 502).set('Cache-Control', 'no-store').json({ error: safeError(error) }); }
  });
}

module.exports = { createBrowserApprovalsPageRouter, mountEngineRoutes, mountProxyRoutes };
