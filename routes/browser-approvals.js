// Routes of the browser requests ("Approvals on the server: requests, rules, the page API" in docs/design/browser-permissions.md). A base stub of
// Release 2: package X2 builds the three functions; the mounts in server.js, routes/engine-v1.js and routes/remote-servers.js are base lines.
const express = require('express');

// The page (behind the login): GET / and POST /:id/answer, for the tasks of the signed-in owner.
function createBrowserApprovalsPageRouter({ approvals = () => require('../services/browser-approvals').getBrowserApprovals() } = {}) {
  void approvals;
  return express.Router();
}
// A linked engine: GET /browser/approvals and POST /browser/approvals/:id/answer on the /v1 router.
// deps: { requireEngineAuth, visibleTo(req, items, idOf), activeTaskIds(req) }.
function mountEngineRoutes(router, deps) { void router; void deps; }
// The proxy of this machine's page to a linked engine: POST /:id/browser-approvals/:approvalId/answer.
// deps: { remoteTarget(req, res), remoteHas(target, res, capability), request, safeError }.
function mountProxyRoutes(router, deps) { void router; void deps; }

module.exports = { createBrowserApprovalsPageRouter, mountEngineRoutes, mountProxyRoutes };
