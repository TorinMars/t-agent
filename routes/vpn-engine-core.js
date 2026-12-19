'use strict';
// The routes of the VPN core on the main engine ("Routes" in docs/design/vpn-engine-core.md), for the Android app, behind the login (the app's web view
// cookie) and the main-engine gate of /api/android-app (middleware/phone-apps-main-only.js: an app request on another engine gets 409
// APP_MAIN_ENGINE_ONLY). An older engine has none of them: the app's call gets the login gate's 404 and the app does everything itself, as before.
//   createVpnEngineCoreRouter, mounted at /api/android-app/vpn-engine-core:
//     GET  /   the status of the VPN screen: { enabled, serves_apps, supported, has_profile, core: { state, version, percent?, error? }, twin,
//              phone_vpn_on, error, nodes, files, host_proxy }
//     PUT  /   { enabled?: boolean, proxy_enabled?: boolean, proxy_mode?: 'process' | 'system' | 'tun', proxy_subscription?: <id>, force?: boolean } (POST too: the app has no PATCH): `enabled` is the switch "Test nodes and download rule sets
//              on the main engine", shared by every engine through the vpn setting; `proxy_enabled` is the switch of the engine proxy of this engine
//              ("The engine proxy" in docs/design/vpn-engine-proxy.md, 409 VPN_PROXY_UNAVAILABLE when this engine cannot run it); the answer is the
//              status, whose `proxy` is { available, enabled, state, port, error, since, profile, subscription: { id, name, proxies, groups }, twin_paused, other, mode, system_proxy, tun }
//              (`proxy_subscription`: the subscription of the shared list this engine's proxy starts with, "The chosen subscription" in docs/design/vpn-engine-proxy.md; 404 VPN_SUBSCRIPTION_NOT_FOUND)
//              (`proxy_mode`: the computer-wide modes, "The three modes" in docs/design/vpn-engine-proxy.md: 409 VPN_PROXY_MODE_UNAVAILABLE, SYSTEM_PROXY_IN_USE
//              (kept unless `force`), SYSTEM_PROXY_AUTH, TUN_IN_USE). Needs X-Requested-With like the app's other writes.
//   createVpnPageEngineCoreRouter, mounted at /api/vpn/engine-core: the same two routes for the page (no main-engine gate).
//   createVpnFilesRouter (/api/android-app/vpn-files) and createVpnFileRouter (/api/android-app/vpn-file?name=): the twin's provider files and geo
//              databases, for the phone's mirror (services/vpn-core-files.js).
//   createVpnNodesRouter, mounted at /api/android-app/vpn-nodes:
//     GET  /   { enabled, testing, groups: { group: proxy }, at, tested_ago_s }: the choice of the engine's last test, for a VPN start and an event
//              without data. Asking counts the phone's VPN as on (services/vpn-core.js phoneVpn), so the twin starts with it.
//   createVpnInUseRouter, mounted at /api/android-app/vpn-in-use:
//     POST /   { nodes: [name] } (at most 64 names of at most 200 characters; 204): the leaf nodes the phone's core uses now. The engine pushes at once only
//              when one of them dies ("Node tests" in docs/design/vpn-engine-core.md). Needs X-Requested-With like the app's other writes.
//   createVpnNodeFailedRouter, mounted at /api/android-app/vpn-node-failed:
//     POST /   { node } (a name of at most 200 characters; 202, 429 over 10 a minute per phone): the phone's core could not dial through the node. The engine tests it
//              at once; "Node tests" in docs/design/vpn-engine-core.md. Needs X-Requested-With like the app's other writes.
//   createVpnTestNowRouter, mounted at /api/android-app/vpn-test-now:
//     POST /   (no body): a full node round and the group tests at once; answers like GET vpn-nodes plus `fresh` (200), or 202 { running: true } when the round
//              did not end within 20 s, and 200 with `fresh: false` inside the 30 s after the last forced round. Needs X-Requested-With.
const express = require('express');
const { VpnError } = require('../services/vpn');

const defaultCore = () => require('../services/vpn-core').sharedVpnCore();
const defaultVpn = () => require('../services/vpn').getVpn();

function sendError(res, error) {
  const known = error instanceof VpnError;
  if (!known) console.warn(`VPN core: ${error && error.message}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({
    error: known ? error.code : 'VPN_CORE_FAILED', message: known ? error.message : 'The request failed',
  });
}

const resolve = value => (typeof value === 'function' ? value() : value);

// The body of the switch: `{ enabled }` (the twin's tests; the app's) and/or `{ proxy_enabled }` (the engine proxy; the page's). A body with neither is
// the twin's switch with no value, which is refused as before. The answer is the status, with the engine proxy in `proxy`.
function saveEngineCore(req, core, service) {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const twinGiven = body.enabled !== undefined;
  const modeGiven = body.proxy_mode !== undefined;
  const subscriptionGiven = body.proxy_subscription !== undefined;
  const proxyGiven = body.proxy_enabled !== undefined || modeGiven || subscriptionGiven;
  if (body.proxy_enabled !== undefined && typeof body.proxy_enabled !== 'boolean') throw new VpnError('VPN_PROXY_INVALID', 'proxy_enabled must be true or false');
  if (modeGiven && !['process', 'system', 'tun'].includes(body.proxy_mode)) throw new VpnError('VPN_PROXY_INVALID', 'proxy_mode must be process, system or tun');
  if (subscriptionGiven && typeof body.proxy_subscription !== 'string') throw new VpnError('VPN_PROXY_INVALID', 'proxy_subscription must be the id of a subscription');
  if (body.force !== undefined && typeof body.force !== 'boolean') throw new VpnError('VPN_PROXY_INVALID', 'force must be true or false');
  const twin = resolve(core);
  if (twinGiven || !proxyGiven) resolve(service).setEngineCore(req.session.user.login, body.enabled);
  if (proxyGiven) {
    try { twin.setProxy({ enabled: body.proxy_enabled, mode: body.proxy_mode, force: body.force === true, subscription: body.proxy_subscription }); } catch (error) {
      if (error && /^(VPN_PROXY_|VPN_SUBSCRIPTION_|SYSTEM_PROXY_|TUN_)/.test(error.code || '')) throw new VpnError(error.code, error.message, error.statusCode || 400);
      throw error;
    }
  }
  twin.tick().catch(() => {});
  return twin.status();
}

function createVpnEngineCoreRouter({ core = defaultCore, service = defaultVpn, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  const respond = (res, work) => Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  router.get('/', (req, res) => respond(res, () => resolve(core).status()));
  router.put('/', (req, res) => respond(res, () => saveEngineCore(req, core, service)));
  router.post('/', (req, res) => respond(res, () => saveEngineCore(req, core, service)));
  router.use((error, req, res, next) => {
    if (error && error.type) return sendError(res, new VpnError('VPN_INVALID_REQUEST', 'Invalid JSON body'));
    return next(error);
  });
  return router;
}

function createVpnNodesRouter({ core = defaultCore, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/', (req, res) => {
    try {
      const twin = resolve(core);
      // Asked at a start of the phone's VPN (and for an event without data): the twin starts at once instead of at the phone's next poll.
      twin.phoneVpn();
      res.set('Cache-Control', 'no-store').json(twin.nodes());
    } catch (error) { sendError(res, error); }
  });
  return router;
}

function createVpnInUseRouter({ core = defaultCore, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '32kb' }));
  router.post('/', (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const key = req.session && req.session.user ? req.session.user.login : 'phone';
      const device = typeof body.device === 'string' ? body.device.slice(0, 64) : '';
      if (!resolve(core).setInUse(`${key}\u0000${device}`, body.nodes)) {
        return res.status(400).set('Cache-Control', 'no-store').json({ error: 'VPN_IN_USE_INVALID', message: 'nodes must be a list of at most 64 names of at most 200 characters' });
      }
      return res.status(204).set('Cache-Control', 'no-store').end();
    } catch (error) { return sendError(res, error); }
  });
  router.use((error, req, res, next) => {
    if (error && error.type) return res.status(400).json({ error: 'VPN_IN_USE_INVALID', message: 'Invalid JSON body' });
    return next(error);
  });
  return router;
}

function createVpnNodeFailedRouter({ core = defaultCore, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'), now = Date.now, perMinute = 10 } = {}) {
  const router = express.Router();
  const seen = new Map(); // phone key -> [ms] of the reports in the last minute (memory only)
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  router.post('/', (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const key = `${req.session && req.session.user ? req.session.user.login : 'phone'}\u0000${typeof body.device === 'string' ? body.device.slice(0, 64) : ''}`;
      if (typeof body.node !== 'string' || !body.node || body.node.length > 200) {
        return res.status(400).set('Cache-Control', 'no-store').json({ error: 'VPN_NODE_FAILED_INVALID', message: 'node must be a node name of at most 200 characters' });
      }
      const t = now();
      const recent = (seen.get(key) || []).filter(at => t - at < 60_000);
      if (recent.length >= perMinute) {
        seen.set(key, recent);
        return res.status(429).set('Cache-Control', 'no-store').json({ error: 'VPN_NODE_FAILED_RATE', message: 'Too many reports in a minute' });
      }
      recent.push(t);
      seen.set(key, recent);
      for (const [other, list] of seen) if (!list.some(at => t - at < 60_000)) seen.delete(other);
      Promise.resolve(resolve(core).nodeFailed(body.node)).catch(() => {}); // the test takes seconds: answered at once
      return res.status(202).set('Cache-Control', 'no-store').end();
    } catch (error) { return sendError(res, error); }
  });
  router.use((error, req, res, next) => {
    if (error && error.type) return res.status(400).json({ error: 'VPN_NODE_FAILED_INVALID', message: 'Invalid JSON body' });
    return next(error);
  });
  return router;
}

function createVpnTestNowRouter({ core = defaultCore, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.post('/', (req, res) => {
    Promise.resolve().then(() => { const twin = resolve(core); twin.phoneVpn(); return twin.testNow(); }).then(answer => {
      res.status(answer && answer.running ? 202 : 200).set('Cache-Control', 'no-store').json(answer);
    }).catch(error => sendError(res, error));
  });
  return router;
}

// GET /api/android-app/vpn-files: { files: [{ name, kind, key, sha256, size }] }, the provider files and geo databases of the twin's folder.
function createVpnFilesRouter({ core = defaultCore, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json({ files: resolve(core).files() }); } catch (error) { sendError(res, error); }
  });
  return router;
}

// GET /api/android-app/vpn-file?name=<name from the list>: the file, with Range support and its SHA-256 as the ETag; any other name is 404.
function createVpnFileRouter({ core = defaultCore, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/', (req, res) => {
    let entry;
    try { entry = resolve(core).file(typeof req.query.name === 'string' ? req.query.name : ''); } catch (error) { return sendError(res, error); }
    if (!entry) return sendError(res, new VpnError('VPN_FILE_NOT_FOUND', 'No such file', 404));
    res.set({ 'Cache-Control': 'no-store', ETag: `"${entry.sha256}"`, 'Content-Type': 'application/octet-stream' });
    return res.sendFile(entry.path, { etag: false, lastModified: false, dotfiles: 'allow' }, error => {
      if (error && !res.headersSent) sendError(res, new VpnError('VPN_FILE_NOT_FOUND', 'No such file', 404));
    });
  });
  return router;
}

// The same status and switch for the page: GET and PUT /api/vpn/engine-core behind the page's login. Any engine answers (the page may be on an engine that
// is not the main one: `proxy.available` is then false); unlike the app's route it has no main-engine gate.
function createVpnPageEngineCoreRouter(options = {}) {
  return createVpnEngineCoreRouter(options);
}

module.exports = { createVpnPageEngineCoreRouter, createVpnEngineCoreRouter, createVpnNodesRouter, createVpnInUseRouter, createVpnNodeFailedRouter, createVpnTestNowRouter, createVpnFilesRouter, createVpnFileRouter };
