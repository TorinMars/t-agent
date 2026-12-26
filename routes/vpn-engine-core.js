'use strict';
// The route of the engine's mihomo core for the page ("Routes" in docs/design/vpn-engine-core.md), mounted at /api/vpn/engine-core behind the page's login
// (no main-engine gate: any engine runs its own proxy).
//   GET  /   the status: { supported, core: { state, version, percent?, error? }, twin, error, proxy }, whose `proxy` is { available, enabled, state, port,
//            error, since, profile, subscription: { id, name, proxies, groups }, twin_paused, other, mode, system_proxy, tun }
//   PUT  /   { proxy_enabled?: boolean, proxy_mode?: 'process' | 'system' | 'tun', proxy_subscription?: <id>, force?: boolean } (POST too): `proxy_enabled`
//            is the switch of the engine proxy of this engine ("The engine proxy" in docs/design/vpn-engine-proxy.md, 409 VPN_PROXY_UNAVAILABLE when this
//            engine cannot run it); `proxy_subscription`: the subscription of the shared list this engine's proxy starts with ("The chosen subscription"
//            there; 404 VPN_SUBSCRIPTION_NOT_FOUND); `proxy_mode`: the computer-wide modes ("The three modes" there: 409 VPN_PROXY_MODE_UNAVAILABLE,
//            SYSTEM_PROXY_IN_USE (kept unless `force`), SYSTEM_PROXY_AUTH, TUN_IN_USE). A body with none of the three is 400 VPN_PROXY_INVALID. The answer is
//            the status. Needs X-Requested-With like the page's other writes.
const express = require('express');
const { VpnError } = require('../services/vpn');

const defaultCore = () => require('../services/vpn-core').sharedVpnCore();

function sendError(res, error) {
  const known = error instanceof VpnError;
  if (!known) console.warn(`VPN core: ${error && error.message}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({
    error: known ? error.code : 'VPN_CORE_FAILED', message: known ? error.message : 'The request failed',
  });
}

const resolve = value => (typeof value === 'function' ? value() : value);

function saveEngineCore(req, core) {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const modeGiven = body.proxy_mode !== undefined;
  const subscriptionGiven = body.proxy_subscription !== undefined;
  if (!(body.proxy_enabled !== undefined || modeGiven || subscriptionGiven) || (body.proxy_enabled !== undefined && typeof body.proxy_enabled !== 'boolean')) {
    throw new VpnError('VPN_PROXY_INVALID', 'proxy_enabled must be true or false');
  }
  if (modeGiven && !['process', 'system', 'tun'].includes(body.proxy_mode)) throw new VpnError('VPN_PROXY_INVALID', 'proxy_mode must be process, system or tun');
  if (subscriptionGiven && typeof body.proxy_subscription !== 'string') throw new VpnError('VPN_PROXY_INVALID', 'proxy_subscription must be the id of a subscription');
  if (body.force !== undefined && typeof body.force !== 'boolean') throw new VpnError('VPN_PROXY_INVALID', 'force must be true or false');
  const running = resolve(core);
  try { running.setProxy({ enabled: body.proxy_enabled, mode: body.proxy_mode, force: body.force === true, subscription: body.proxy_subscription }); } catch (error) {
    if (error && /^(VPN_PROXY_|VPN_SUBSCRIPTION_|SYSTEM_PROXY_|TUN_)/.test(error.code || '')) throw new VpnError(error.code, error.message, error.statusCode || 400);
    throw error;
  }
  running.tick().catch(() => {});
  return running.status();
}

function createVpnPageEngineCoreRouter({ core = defaultCore, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '4kb' }));
  const respond = (res, work) => Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  router.get('/', (req, res) => respond(res, () => resolve(core).status()));
  router.put('/', (req, res) => respond(res, () => saveEngineCore(req, core)));
  router.post('/', (req, res) => respond(res, () => saveEngineCore(req, core)));
  router.use((error, req, res, next) => {
    if (error && error.type) return sendError(res, new VpnError('VPN_INVALID_REQUEST', 'Invalid JSON body'));
    return next(error);
  });
  return router;
}

module.exports = { createVpnPageEngineCoreRouter };
