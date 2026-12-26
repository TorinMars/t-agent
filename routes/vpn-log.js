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
const resolve = value => (typeof value === 'function' ? value() : value);
const fail = (res, status, error, message) => res.status(status).set('Cache-Control', 'no-store').json({ error, message });

function createVpnLogUploadRouter({ log = defaultLog, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'), now = Date.now, perMinute = LIMITS.uploadsPerMinute } = {}) {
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

function createVpnLogReadRouter({ requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'), ...options } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/', readHandler(options));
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
  return router;
}

module.exports = { createVpnLogUploadRouter, createVpnLogReadRouter, createVpnLogRelayRouter };
