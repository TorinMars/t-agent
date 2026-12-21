'use strict';
// The crash store of the Android app for `tcli crash` ("The crash store" in docs/design/android-crash-reports.md; services/android-crashes.js), through the relay
// /api/tcli (the terminal credential, this machine only, like `tcli vpn`):
//   GET  /crash/list?since=7d|24h|<ISO>   { crashes: [...], count, since, alerts }   the signatures seen since then, the newest first
//   GET  /crash/show?id=<id>              the entry with its newest record and the stack put back to source names (404 CRASH_NOT_FOUND)
//   POST /crash/fixed   { id, version? }  marks a signature fixed in a version: seen again in a newer one it alerts again
//   POST /crash/alerts  { enabled }       the switch of the T-Attention alert (on by default); GET /crash/alerts reads it
// The store is on the main engine: an engine that does not serve the phone apps answers 409 APP_MAIN_ENGINE_ONLY. Errors are JSON { error, message }.
const express = require('express');
const { parseSince } = require('../services/vpn-log');

const defaultStore = () => require('../services/android-crashes').sharedAndroidCrashes();
const resolve = value => (typeof value === 'function' ? value() : value);
const fail = (res, status, error, message) => res.status(status).set('Cache-Control', 'no-store').json({ error, message });

function createCrashRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = require('../lib/terminal-relay-auth').fromThisMachine,
  grants = undefined,
  store = defaultStore,
  servesApps = () => !require('../middleware/phone-apps-main-only').appsMain(),
  now = Date.now,
} = {}) {
  const { isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
  const router = express.Router();
  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'crash', scope: null, what: 'tcli crash', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      return res.status(status).json({ error: code, message });
    }
    if (!servesApps()) return fail(res, 409, 'APP_MAIN_ENGINE_ONLY', 'The crash store is on the main engine: run this on it');
    return next();
  };
  const guarded = handler => async (req, res) => {
    try { await handler(req, res); } catch (error) {
      if (error && error.statusCode === 400) return fail(res, 400, 'CRASH_INVALID', error.message);
      console.warn(`Android crashes: ${error && error.message}`);
      return fail(res, 500, 'CRASH_FAILED', 'The request failed');
    }
  };

  router.get('/crash/list', gate, guarded((req, res) => {
    const since = parseSince(req.query.since === undefined ? '7d' : req.query.since, now());
    if (Number.isNaN(since)) return fail(res, 400, 'CRASH_INVALID', 'since is a time like 24h, 7d or 30m, or an ISO date');
    const crashes = resolve(store).list({ sinceMs: since });
    return res.set('Cache-Control', 'no-store').json({ crashes, count: crashes.length, since: since === null ? null : new Date(since).toISOString(), alerts: resolve(store).alertsEnabled() });
  }));
  router.get('/crash/show', gate, guarded(async (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!/^[0-9a-f]{8}$/.test(id)) return fail(res, 400, 'CRASH_INVALID', 'id is the 8 characters of tcli crash list');
    const entry = await resolve(store).show(id);
    if (!entry) return fail(res, 404, 'CRASH_NOT_FOUND', 'No crash has this id (entries are kept 30 days)');
    return res.set('Cache-Control', 'no-store').json(entry);
  }));
  router.get('/crash/alerts', gate, guarded((req, res) => res.set('Cache-Control', 'no-store').json({ enabled: resolve(store).alertsEnabled() })));
  router.post('/crash/alerts', gate, express.json({ limit: '4kb' }), guarded((req, res) => {
    const enabled = resolve(store).setAlerts(req.body && req.body.enabled);
    return res.set('Cache-Control', 'no-store').json({ enabled });
  }));
  router.post('/crash/fixed', gate, express.json({ limit: '4kb' }), guarded((req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const entry = resolve(store).markFixed(String(body.id || ''), body.version === undefined ? null : String(body.version));
    if (!entry) return fail(res, 404, 'CRASH_NOT_FOUND', 'No crash has this id');
    return res.set('Cache-Control', 'no-store').json(entry);
  }));
  return router;
}

module.exports = { createCrashRelayRouter };
