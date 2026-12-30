'use strict';
// The routes of the VPN log ("The VPN log" in docs/design/vpn-log.md; services/vpn-log.js):
//   createVpnLogUploadRouter, mounted at /api/android-app/vpn-log (behind the login and the main-engine gate of /api/android-app):
//     POST { events: [{ t, kind, ...fields }] } (at most 500 events and 256 KB; X-Requested-With like the app's other writes; 429 over 30 calls a minute per phone):
//     the phone's own events. Each is checked against its kind (unknown kinds, wrong types and over-long strings are rejected one by one, unknown fields are
//     dropped); the answer is { accepted, rejected }. The device label comes from the header X-T-Agent-Device.
//   createVpnLogReadRouter, mounted at /api/vpn/log (behind the page's login) and, through createVpnLogRelayRouter, at /api/tcli/vpn/log (the terminal's credential,
//     this machine only, like the other tcli relays):
//     GET ?since=24h|7d|30m|<ISO>&src=engine|phone&kind=<kind>&limit=<n, at most 20000>  ->  { lines: [...], count, since }. On an engine that does not serve the
//     phone apps the answer is 409 APP_MAIN_ENGINE_ONLY: the log is on the main engine.
const express = require('express');
const { parseSince, createUploadLimiter, LIMITS, ENGINE_KINDS, OLD_ENGINE_KINDS, PHONE_KINDS } = require('../services/vpn-log');

const defaultLog = () => require('../services/vpn-log').sharedVpnLog();
const routeLimits = require('../services/vpn-route-log');
const defaultRoutes = () => routeLimits.sharedVpnRouteLog();
const defaultRules = () => require('../services/vpn').getVpn();
const rules = require('../services/vpn-rules');
const notMain = servesApps => (servesApps() ? null : ['APP_MAIN_ENGINE_ONLY', 'The VPN log is on the main engine: run this on it']);
const appsMain = () => !require('../middleware/phone-apps-main-only').appsMain();
const resolve = value => (typeof value === 'function' ? value() : value);
const fail = (res, status, error, message) => res.status(status).set('Cache-Control', 'no-store').json({ error, message });

//     POST /routes { routes: [...] } (at most 500): the connections of the route log (services/vpn-route-log.js); DELETE /routes clears the engine's copy.
function createVpnLogUploadRouter({ log = defaultLog, routes = defaultRoutes, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'), now = Date.now, perMinute = LIMITS.uploadsPerMinute } = {}) {
  const router = express.Router();
  const allow = createUploadLimiter({ now, perMinute });
  router.use(clientOrigin, requireAuth, express.json({ limit: `${LIMITS.uploadBytes}b` }));
  router.post('/', (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const device = String(req.get('X-T-Agent-Device') || '').replace(/[\u0000-\u001f]/g, '').slice(0, 64);
      const key = `${req.session && req.session.user ? req.session.user.login : 'phone'}\u0000${device}`;
      if (!Array.isArray(body.events) || body.events.length > LIMITS.uploadEvents) return fail(res, 400, 'VPN_LOG_INVALID', `events must be a list of at most ${LIMITS.uploadEvents} events`);
      if (!allow(key)) return fail(res, 429, 'VPN_LOG_RATE', 'Too many uploads in a minute');
      const answer = resolve(log).phone(body.events, device);
      return res.status(200).set('Cache-Control', 'no-store').json(answer);
    } catch (error) {
      console.warn(`VPN log: ${error && error.message}`);
      return fail(res, 500, 'VPN_LOG_FAILED', 'The request failed');
    }
  });
  router.post('/routes', (req, res) => {
    try {
      const list = req.body && Array.isArray(req.body.routes) ? req.body.routes : null;
      const device = String(req.get('X-T-Agent-Device') || '').replace(/[\u0000-\u001f]/g, '').slice(0, 64);
      if (!list || list.length > routeLimits.LIMITS.uploadEntries) return fail(res, 400, 'VPN_LOG_INVALID', `routes must be a list of at most ${routeLimits.LIMITS.uploadEntries} entries`);
      if (!allow(`${req.session && req.session.user ? req.session.user.login : 'phone'}\u0000${device}`)) return fail(res, 429, 'VPN_LOG_RATE', 'Too many uploads in a minute');
      return res.status(200).set('Cache-Control', 'no-store').json(resolve(routes).add(list, device));
    } catch (error) {
      console.warn(`VPN route log: ${error && error.message}`);
      return fail(res, 500, 'VPN_LOG_FAILED', 'The request failed');
    }
  });
  router.delete('/routes', (req, res) => res.set('Cache-Control', 'no-store').json({ removed: resolve(routes).clear() }));
  router.use((error, req, res, next) => {
    if (error && error.type === 'entity.too.large') return fail(res, 413, 'VPN_LOG_TOO_LARGE', 'The upload is larger than 256 KB');
    if (error && error.type) return fail(res, 400, 'VPN_LOG_INVALID', 'Invalid JSON body');
    return next(error);
  });
  return router;
}

// The handler of the read route, shared by the page's router and the tcli relay.
function readHandler({ log = defaultLog, servesApps = () => !require('../middleware/phone-apps-main-only').appsMain(), now = Date.now } = {}) {
  return (req, res) => {
    try {
      if (!servesApps()) return fail(res, 409, 'APP_MAIN_ENGINE_ONLY', 'The VPN log is on the main engine: run this on it');
      const q = req.query || {};
      const since = parseSince(q.since, now());
      if (Number.isNaN(since)) return fail(res, 400, 'VPN_LOG_INVALID', 'since is a time like 24h, 7d or 30m, or an ISO date');
      if (q.src !== undefined && !['engine', 'phone'].includes(q.src)) return fail(res, 400, 'VPN_LOG_INVALID', 'src is engine or phone');
      if (q.kind !== undefined && !(typeof q.kind === 'string' && (ENGINE_KINDS[q.kind] || PHONE_KINDS[q.kind] || OLD_ENGINE_KINDS.includes(q.kind)))) return fail(res, 400, 'VPN_LOG_INVALID', 'Unknown kind');
      const limit = q.limit === undefined ? LIMITS.readLimit : Number(q.limit);
      if (!Number.isInteger(limit) || limit < 1) return fail(res, 400, 'VPN_LOG_INVALID', 'limit is a whole number of 1 or more');
      const lines = resolve(log).read({ since, src: q.src || null, kind: q.kind || null, limit });
      return res.status(200).set('Cache-Control', 'no-store').json({ lines, count: lines.length, since: since === null ? null : new Date(since).toISOString() });
    } catch (error) {
      console.warn(`VPN log: ${error && error.message}`);
      return fail(res, 500, 'VPN_LOG_FAILED', 'The request failed');
    }
  };
}

// GET /routes ?since=&host=&app=&route=direct|proxy|reject&failed=1&limit=  -> { entries (newest first), count, since }
function routesHandler({ routes = defaultRoutes, servesApps = appsMain, now = Date.now } = {}) {
  return (req, res) => {
    try {
      const refused = notMain(servesApps);
      if (refused) return fail(res, 409, ...refused);
      const q = req.query || {};
      const since = parseSince(q.since, now());
      if (Number.isNaN(since)) return fail(res, 400, 'VPN_LOG_INVALID', 'since is a time like 24h, 7d or 30m, or an ISO date');
      if (q.route !== undefined && !routeLimits.ROUTES.includes(q.route)) return fail(res, 400, 'VPN_LOG_INVALID', 'route is direct, proxy or reject');
      const limit = q.limit === undefined ? routeLimits.LIMITS.readLimit : Number(q.limit);
      if (!Number.isInteger(limit) || limit < 1) return fail(res, 400, 'VPN_LOG_INVALID', 'limit is a whole number of 1 or more');
      const entries = resolve(routes).read({ since, host: String(q.host || ''), app: String(q.app || ''), route: q.route || '', failed: q.failed === '1', limit });
      return res.status(200).set('Cache-Control', 'no-store').json({ entries, count: entries.length, since: since === null ? null : new Date(since).toISOString() });
    } catch (error) {
      console.warn(`VPN route log: ${error && error.message}`);
      return fail(res, 500, 'VPN_LOG_FAILED', 'The request failed');
    }
  };
}

// GET /rules ?match=<host>&target=&type=&limit=  -> the whole rule set of the phone's profile with the own rules, with names, types and values only:
// { own: [...], rules: [{ index, type, value, target, source, noResolve }], total, groups: [{ name, type, members, providers }], skipped, match? }.
function rulesHandler({ vpn = defaultRules, servesApps = appsMain } = {}) {
  return (req, res) => {
    try {
      const refused = notMain(servesApps);
      if (refused) return fail(res, 409, ...refused);
      const q = req.query || {};
      const service = resolve(vpn);
      const owner = service.owner();
      const set = service.ruleSet(owner);
      if (!set) return fail(res, 404, 'VPN_PROFILE_UNAVAILABLE', 'There is no profile on this engine yet');
      const shown = row => (row.hidden ? { ...row, value: '(a node server)' } : row);
      const limit = q.limit === undefined ? 200 : Number(q.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100000) return fail(res, 400, 'VPN_LOG_INVALID', 'limit is a whole number of 1 or more');
      let rows = set.rows;
      if (q.target !== undefined) rows = rows.filter(row => row.target === String(q.target));
      if (q.type !== undefined) rows = rows.filter(row => row.type === String(q.type).toUpperCase());
      let match;
      if (q.match !== undefined) {
        const found = rules.matchHost(set.rows, String(q.match));
        if (!found) return fail(res, 400, 'VPN_LOG_INVALID', 'match is a host name or an address');
        match = { host: found.host, rule: found.rule && shown(found.rule), unknown: found.unknown.slice(0, 50).map(shown), unknown_total: found.unknown.length };
      }
      return res.status(200).set('Cache-Control', 'no-store').json({
        own: service.rulesView(owner).rules, rules: rows.slice(0, limit).map(shown), total: rows.length, groups: set.groups,
        skipped: set.skipped.map(rule => ({ type: rule.type, value: rule.value, target: rule.target })), ...(match ? { match } : {}),
      });
    } catch (error) {
      console.warn(`VPN rules: ${error && error.message}`);
      return fail(res, 500, 'VPN_LOG_FAILED', 'The request failed');
    }
  };
}

function createVpnLogReadRouter({ requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'), ...options } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/', readHandler(options));
  router.get('/routes', routesHandler(options));
  return router;
}

// /api/tcli/vpn/log: the terminal credential and this machine only; anything else is passed on untouched (it meets the login gate like every route).
function createVpnLogRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = require('../lib/terminal-relay-auth').fromThisMachine,
  grants = undefined,
  ...options
} = {}) {
  const { isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
  const router = express.Router();
  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'vpn', scope: null, what: 'tcli vpn', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      return res.status(status).json({ error: code, message });
    }
    return next();
  };
  router.get('/vpn/log', gate, readHandler(options));
  router.get('/vpn/routes', gate, routesHandler(options));
  router.delete('/vpn/routes', gate, (req, res) => res.set('Cache-Control', 'no-store').json({ removed: resolve(options.routes || defaultRoutes).clear() }));
  router.get('/vpn/rules', gate, rulesHandler(options));
  return router;
}

module.exports = { createVpnLogUploadRouter, createVpnLogReadRouter, createVpnLogRelayRouter };
