'use strict';
// The routes of the private network ("The engine" in docs/design/private-network.md), for the page and for `tcli mesh`.
//   createMeshRouter, mounted at /api/mesh (behind the login):
//     GET  /        the status: { enabled, supported, state, error, subnet, hub, self: { id, address, gatewayRoutes, proxy, proxyPort, lastHandshake, rxBytes, txBytes, flows }, binary, has_control_key, members }
//     PUT  /        { gateway_routes?: [cidr], proxy_port?: number }: the settings of this computer's member; answers the status
//     POST /ping    { address, count? }: ICMP echo through the mesh from this computer's helper; { rtts: [ms, 0 = lost] }
//   createMeshRelayRouter, mounted at /api/tcli/mesh (the terminal credential, this machine only): GET / and POST /ping, the same answers.
// The switch is the app switch (apps_enabled_v1), not a route of its own.
const express = require('express');
const { MeshError } = require('../services/mesh');
const { HubError } = require('../services/mesh-hub');

const defaultMesh = () => require('../services/mesh').sharedMesh();
const resolve = value => (typeof value === 'function' ? value() : value);

function sendError(res, error) {
  const known = error instanceof MeshError || error instanceof HubError;
  if (!known) console.warn(`Mesh: ${error && error.message}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({ error: known ? error.code : 'MESH_FAILED', message: known ? error.message : 'The request failed' });
}

function handlers(mesh) {
  const respond = (res, work) => Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  return {
    get: (req, res) => respond(res, () => resolve(mesh).status()),
    put: (req, res) => respond(res, () => {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      if (body.gateway_routes !== undefined && !Array.isArray(body.gateway_routes)) throw new MeshError('MESH_BAD_ROUTE', 'gateway_routes must be a list of networks');
      return resolve(mesh).configure({ gatewayRoutes: body.gateway_routes, proxyPort: body.proxy_port });
    }),
    ping: (req, res) => respond(res, () => {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const count = body.count === undefined ? 3 : Number(body.count);
      if (!Number.isInteger(count) || count < 1 || count > 10) throw new MeshError('MESH_BAD_COUNT', 'count is a whole number from 1 to 10');
      return resolve(mesh).ping(String(body.address || ''), count);
    }),
  };
}

function createMeshRouter({ mesh = defaultMesh, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  const h = handlers(mesh);
  router.get('/', h.get);
  router.put('/', h.put);
  router.post('/ping', h.ping);
  router.use((error, req, res, next) => (error && error.type ? sendError(res, new MeshError('MESH_INVALID_REQUEST', 'Invalid JSON body')) : next(error)));
  return router;
}

function createMeshRelayRouter({
  mesh = defaultMesh, db = require('../db'), verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = require('../lib/terminal-relay-auth').fromThisMachine, grants = undefined,
} = {}) {
  const { isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
  const router = express.Router();
  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'mesh', scope: null, what: 'tcli mesh', grants });
    if (checked.error) { const { status, code, message } = refusal(checked); return res.status(status).json({ error: code, message }); }
    return next();
  };
  const h = handlers(mesh);
  router.get('/mesh', gate, h.get);
  router.post('/mesh/ping', gate, express.json({ limit: '4kb' }), h.ping);
  return router;
}

module.exports = { createMeshRouter, createMeshRelayRouter };
