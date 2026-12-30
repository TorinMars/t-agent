'use strict';
// The routes of the VPN profile of the Android app ("Server side" in docs/design/android-vpn.md).
//   createVpnRouter, mounted at /api/vpn behind the login (the page's session; the page's card left the page, the routes stay for older pages and tcli):
//     GET    /config      { has_subscription, subscription_hint, update_hours, profile: { updated_at, proxies, groups, error, changes }, token: { has_token, created_at } }
//                    (`changes`: the last 20 changes of the profile's content as counts, never a name or a server: "What changed" in docs/design/android-vpn.md)
//     PUT    /config      { subscription_url?, update_hours? }  an empty address clears the subscription; a new address is fetched before the answer
//     POST   /refresh     fetch the profile now (the answer is the same as GET /config; a failed fetch is in profile.error)
//     POST   /token       a new token for the profile address of another Clash app: { token, created_at } (shown once; the old token stops working)
//     DELETE /token       removes the token
//     GET    /subscriptions           { subscriptions: [{ id, name, default, has_url, hint, update_hours, profile: { updated_at, proxies, groups, error } }], max }: the default first
//     POST   /subscriptions       { name, url, update_hours? } -> the new subscription's view (VPN_SUBSCRIPTION_LIMIT 409 at 20, VPN_SUBSCRIPTION_NAME_INVALID, VPN_URL_INVALID)
//     PUT    /subscriptions/:id   { name?, url?, update_hours? } -> the view (the default cannot be renamed: 409 VPN_SUBSCRIPTION_DEFAULT; 404 VPN_SUBSCRIPTION_NOT_FOUND)
//     DELETE /subscriptions/:id   -> the list (the default cannot be deleted: 409 VPN_SUBSCRIPTION_DEFAULT)
//     POST   /subscriptions/:id/refresh   fetch that subscription now -> its view ("Several subscriptions" in docs/design/android-vpn.md)
//   The address and the profile never go to the page; `apps` is { mode, count } (the list itself is edited on the phone: createVpnAppsRouter below).
//   createVpnProfileRouter, mounted at /api/android-app/vpn-profile BEFORE the login gate of server.js (it does its own checks):
//     GET ?token=<64 hex>   the profile of this engine, for a Clash app that was given this address
//     GET (the login cookie of the Android app, or of the page)  the same; `?refresh=1` asks the address first (at most every 30 s)
//     200 text/yaml with ETag (the SHA-256 of the profile) and If-None-Match -> 304; 404 { error } without a subscription; 502 { error, message } when the
//     address could not be fetched and there is no copy; 401 for a wrong token, the login gate's 404 without a token or a login; 429 after too many failed tries from one address.
const express = require('express');
const { VpnError } = require('../services/vpn');
const { sendNotFound } = require('../lib/login-gate');

const defaultService = () => require('../services/vpn').getVpn();

function sendError(res, error) {
  const known = error instanceof VpnError;
  if (!known) console.warn(`VPN: ${error && error.message}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({
    error: known ? error.code : 'VPN_FAILED', message: known ? error.message : 'The request failed',
  });
}

function createVpnRouter({ service = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '16kb' }));
  const vpn = () => (typeof service === 'function' ? service() : service);
  const owner = req => req.session.user.login;
  const respond = (res, work) => Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  router.get('/config', (req, res) => respond(res, () => vpn().view(owner(req))));
  router.put('/config', (req, res) => respond(res, () => vpn().save(owner(req), req.body)));
  router.post('/refresh', (req, res) => respond(res, () => vpn().refresh(owner(req))));
  router.post('/token', (req, res) => respond(res, () => vpn().makeToken(owner(req))));
  router.delete('/token', (req, res) => respond(res, () => vpn().removeToken(owner(req))));
  // The subscriptions of the shared list. The answers carry a hint of each address (its scheme, host and last 4 characters), never the address.
  router.get('/subscriptions', (req, res) => respond(res, () => vpn().list(owner(req))));
  router.post('/subscriptions', (req, res) => respond(res, () => vpn().addSubscription(owner(req), req.body)));
  router.put('/subscriptions/:id', (req, res) => respond(res, () => vpn().updateSubscription(owner(req), String(req.params.id), req.body)));
  router.delete('/subscriptions/:id', (req, res) => respond(res, () => vpn().removeSubscription(owner(req), String(req.params.id))));
  router.post('/subscriptions/:id/refresh', (req, res) => respond(res, () => vpn().refreshSubscription(owner(req), String(req.params.id))));
  ruleRoutes(router, { vpn, owner, respond });
  router.use((error, req, res, next) => { // a body the JSON parser refused
    if (error && error.type) return sendError(res, new VpnError('VPN_INVALID_REQUEST', 'Invalid JSON body'));
    return next(error);
  });
  return router;
}

// The person's own routing rules ("Own rules" in docs/design/android-vpn.md), on both routers:
//   GET    /rules        { rules: [{ id, type: 'host' | 'suffix' | 'ip', value, target, at, applied }], groups: [name of the profile in use], max }
//   POST   /rules        { type, value, target } (target DIRECT, REJECT or a group) -> the same plus `id`; a rule for the same match is replaced
//   POST   /rules/:id    { target } (PUT too) -> the same;   DELETE /rules/:id -> the list
function ruleRoutes(router, { vpn, owner, respond }) {
  router.get('/rules', (req, res) => respond(res, () => vpn().rulesView(owner(req))));
  router.post('/rules', (req, res) => respond(res, () => vpn().addRule(owner(req), req.body)));
  const change = (req, res) => respond(res, () => vpn().updateRule(owner(req), String(req.params.id), req.body));
  router.post('/rules/:id', change);
  router.put('/rules/:id', change);
  router.delete('/rules/:id', (req, res) => respond(res, () => vpn().removeRule(owner(req), String(req.params.id))));
}

// The apps the VPN carries, mounted at /api/android-app/vpn-apps behind the login (the cookie of the Android app, or of the page):
//   GET  /    { mode: 'all' | 'allow' | 'deny', packages: [name] }
//   PUT  /    { mode, packages } -> the stored setting (POST does the same). 400 { error: 'VPN_APPS_INVALID', message }; at most 500 packages.
function createVpnAppsRouter({ service = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '128kb' }));
  const vpn = () => (typeof service === 'function' ? service() : service);
  const respond = (res, work) => Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  router.get('/', (req, res) => respond(res, () => vpn().getApps(req.session.user.login)));
  const save = (req, res) => respond(res, () => vpn().saveApps(req.session.user.login, req.body));
  router.put('/', save);
  router.post('/', save);
  router.use((error, req, res, next) => {
    if (error && error.type) return sendError(res, new VpnError('VPN_INVALID_REQUEST', error.type === 'entity.too.large' ? 'The request is too large' : 'Invalid JSON body'));
    return next(error);
  });
  return router;
}

// The subscription as the Android app edits it ("The subscription in the app" in docs/design/android-vpn.md), mounted at /api/android-app/vpn-config behind the
// login (the app's web view cookie) and behind the main-engine gate of the app routes (middleware/phone-apps-main-only.js: an app request on a non-main
// engine gets 409 APP_MAIN_ENGINE_ONLY). The page's card left the page: the subscription is edited only in the app (Settings › VPN).
//   GET    /         the view of GET /api/vpn/config plus `subscription_url` (the whole address: the app shows it masked, with a reveal toggle, and echoes it
//                    in its edit form; '' while none is set)
//   PUT    /         { subscription_url?, update_hours? } (POST too) -> the same answer; a bad address is 400 VPN_URL_INVALID with the reason in `message`
//   POST   /refresh  fetch the profile now -> the same answer
//   POST   /token    { token, created_at }: the profile address for another Clash app (shown once);  DELETE /token removes it -> the same answer as GET
// Every answer of the view also has the list ("Several subscriptions" in docs/design/android-vpn.md): `subscriptions: [{ id, name, default, has_url, hint,
// update_hours, in_use, profile }]` (no address), `app_subscription` (the id in use), `app_subscription_missing`, `max`, `app_changes` (of the one in use).
//   POST   /subscriptions            { name, url, update_hours? } -> the view (PUT too)
//   GET    /subscriptions/:id        { id, name, default, url, update_hours }: the whole address, for the edit form
//   POST   /subscriptions/:id        { name?, url?, update_hours? } -> the view (PUT too)
//   DELETE /subscriptions/:id        -> the view
//   POST   /subscriptions/:id/refresh  fetch that one now -> the view
//   POST   /use                      { id }: the subscription the phones use -> the view
// The address is never logged: an unexpected error logs only its message (sendError), and no message of services/vpn.js contains the address.
function createVpnAppConfigRouter({ service = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '16kb' }));
  const vpn = () => (typeof service === 'function' ? service() : service);
  const owner = req => req.session.user.login;
  const full = (name, view) => ({ ...view, subscription_url: vpn().subscriptionUrl(name), ...vpn().appList(name) });
  const current = name => full(name, vpn().view(name));
  const respond = (res, work) => Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  router.get('/', (req, res) => respond(res, () => current(owner(req))));
  const save = (req, res) => respond(res, async () => full(owner(req), await vpn().save(owner(req), req.body)));
  router.put('/', save);
  router.post('/', save);
  router.post('/refresh', (req, res) => respond(res, async () => full(owner(req), await vpn().refresh(owner(req)))));
  router.post('/token', (req, res) => respond(res, () => vpn().makeToken(owner(req))));
  router.delete('/token', (req, res) => respond(res, () => full(owner(req), vpn().removeToken(owner(req)))));
  const id = req => String(req.params.id);
  const add = (req, res) => respond(res, async () => { await vpn().addSubscription(owner(req), req.body); return current(owner(req)); });
  router.post('/subscriptions', add);
  router.put('/subscriptions', add);
  router.get('/subscriptions/:id', (req, res) => respond(res, () => vpn().subscriptionDetail(owner(req), id(req))));
  const edit = (req, res) => respond(res, async () => { await vpn().updateSubscription(owner(req), id(req), req.body); return current(owner(req)); });
  router.post('/subscriptions/:id', edit);
  router.put('/subscriptions/:id', edit);
  router.delete('/subscriptions/:id', (req, res) => respond(res, () => { vpn().removeSubscription(owner(req), id(req)); return current(owner(req)); }));
  router.post('/subscriptions/:id/refresh', (req, res) => respond(res, async () => {
    if (!await vpn().refreshSubscription(owner(req), id(req))) throw new VpnError('VPN_SUBSCRIPTION_NOT_FOUND', 'No such subscription', 404);
    return current(owner(req));
  }));
  router.post('/use', (req, res) => respond(res, async () => { await vpn().useSubscription(owner(req), req.body && req.body.id); return current(owner(req)); }));
  ruleRoutes(router, { vpn, owner, respond });
  router.use((error, req, res, next) => { // a body the JSON parser refused
    if (error && error.type) return sendError(res, new VpnError('VPN_INVALID_REQUEST', error.type === 'entity.too.large' ? 'The request is too large' : 'Invalid JSON body'));
    return next(error);
  });
  return router;
}

// At most `max` failed tries per address in `windowMs`, and `maxAll` requests of any kind per address in a minute.
function createLimiter({ max = 20, windowMs = 10 * 60 * 1000, maxAll = 120, now = Date.now } = {}) {
  const fails = new Map();
  const all = new Map();
  const trim = (map, span, at) => {
    for (const [key, times] of map) {
      const kept = times.filter(time => at - time < span);
      if (kept.length) map.set(key, kept); else map.delete(key);
    }
  };
  let swept = 0;
  const sweep = at => { if (at - swept > 60_000) { swept = at; trim(fails, windowMs, at); trim(all, 60_000, at); } };
  const recent = (map, key, span, at) => (map.get(key) || []).filter(time => at - time < span);
  return {
    // Whether a request from `key` may go on (it is counted).
    allow(key) {
      const at = now();
      sweep(at);
      const times = recent(all, key, 60_000, at);
      if (times.length >= maxAll || recent(fails, key, windowMs, at).length >= max) return false;
      times.push(at);
      all.set(key, times);
      return true;
    },
    fail(key) { const at = now(); const times = recent(fails, key, windowMs, at); times.push(at); fails.set(key, times); },
  };
}

// `authenticated(req)` says whether the request has the login of the page or of the app (the session cookie).
function createVpnProfileRouter({
  service = defaultService,
  authenticated = req => require('../services/client-auth').getClientAuth().authenticated(req.session),
  limiter = createLimiter(),
  clientAddress = req => require('../lib/client-ip').clientAddress(req),
} = {}) {
  const router = express.Router();
  const vpn = () => (typeof service === 'function' ? service() : service);
  const ownerOf = () => vpn().owner();
  router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const key = String(clientAddress(req) || req.ip || '');
    if (!limiter.allow(key)) return res.status(429).json({ error: 'VPN_RATE_LIMITED', message: 'Too many requests' });
    try {
      const token = typeof req.query.token === 'string' ? req.query.token : '';
      let allowed = false;
      if (token) {
        allowed = vpn().checkToken(ownerOf(), token);
        if (!allowed) limiter.fail(key);
      } else {
        allowed = Boolean(authenticated(req));
      }
      // Without a token the login gate's answer (the same 404 as a route that does not exist); with a wrong one 401.
      if (!allowed && !token) return sendNotFound(req, res);
      if (!allowed) return res.status(401).json({ error: 'VPN_UNAUTHORIZED', message: 'The profile address is not valid' });
      const profile = await vpn().profile(ownerOf(), { refresh: !token && req.query.refresh === '1', taken: !token });
      const etag = `"${profile.sha256}"`;
      // Which subscription the profile is of, so the phone keeps what it chose in one list apart from another ("The profile on the phone" in docs/design/android-vpn.md).
      res.set({ ETag: etag, 'X-Vpn-Subscription': profile.subscription, 'Content-Type': 'text/yaml; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      const given = String(req.get('If-None-Match') || '').split(',').map(part => part.trim().replace(/^W\//, ''));
      if (given.includes(etag) || given.includes('*')) return res.status(304).end();
      return res.status(200).send(profile.text);
    } catch (error) { return sendError(res, error); }
  });
  return router;
}

module.exports = { createVpnRouter, createVpnAppsRouter, createVpnAppConfigRouter, createVpnProfileRouter, createLimiter };
