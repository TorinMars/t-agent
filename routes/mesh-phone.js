'use strict';
// The routes of the Android app for the private network ("The phone as a member" in docs/design/private-network.md), mounted at /api/android-app/mesh behind the login (the app's
// web view cookie) and the main-engine gate of /api/android-app (middleware/phone-apps-main-only.js):
//   POST /join   { device_id, name?, public_key }  registers the phone's public key on the hub; { member, subnet, mtu, keepalive, hub: { endpoint, public_key }, routes }
//   POST /state  { device_id, state, reason?, request?, via? }  what the phone says about its tunnel (an answer to a wake request carries its `request`; `via`
//                 is `system` or `vpn` with the state `up`: which way it is up); { ok }
//   GET  /       { enabled }  whether the app Private network is on at this engine (the phone shows its screen accordingly)
// Errors: { error, message } with the code of services/mesh.js (404 MESH_NO_MEMBER tells the phone that it was removed).
const express = require('express');
const { MeshError } = require('../services/mesh');
const { HubError } = require('../services/mesh-hub');

const defaultPhone = () => require('../services/mesh-phone').sharedMeshPhone();
const defaultEnabled = () => !require('../lib/data-home').runningTests() && require('../services/apps-enabled').isOn(require('../db'), 'mesh');

function sendError(res, error) {
  const known = error instanceof MeshError || error instanceof HubError;
  if (!known) console.warn(`Mesh phone: ${error && error.message}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({ error: known ? error.code : 'MESH_FAILED', message: known ? error.message : 'The request failed' });
}

function createMeshAppRouter({ phone = defaultPhone, enabled = defaultEnabled, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  const service = () => (typeof phone === 'function' ? phone() : phone);
  const respond = (res, work) => Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
  router.get('/', (req, res) => res.set('Cache-Control', 'no-store').json({ enabled: Boolean(enabled()) }));
  router.post('/join', (req, res) => respond(res, () => service().join({ deviceId: body(req).device_id, name: body(req).name, publicKey: body(req).public_key })));
  router.post('/state', (req, res) => respond(res, () => service().report({ deviceId: body(req).device_id, state: body(req).state, reason: body(req).reason, request: body(req).request, via: body(req).via })));
  router.use((error, req, res, next) => (error && error.type ? sendError(res, new MeshError('MESH_INVALID_REQUEST', 'Invalid JSON body')) : next(error)));
  return router;
}

module.exports = { createMeshAppRouter };
