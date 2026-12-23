'use strict';
// The routes of the diagnostics of T-Agent Browser ("Diagnostics" in docs/design/browser-app-diagnostics.md; services/browser-diag.js).
//   createBrowserDiagHomeRouter: NOT a route of the web server. It is mounted only in the inner app of routes/main-settings.js, which the main
//     engine runs for a linked engine through POST /v1/personal-home (a link token, sealed). The browser of this computer sends over its bridge
//     (the request `diag.upload`), so no HTTP client can add events.
//       POST /browser-diag/events { engine: { id, name }, events: [at most 100, 64 KB] } -> { accepted, rejected }
//       POST /browser-diag/query  { what: 'list' | 'show' | 'summary', query: { since, engine, source, kind, limit, id } }
//   createBrowserDiagRelayRouter: `tcli browser diag`, at /api/tcli (the terminal's credential, this machine only, like the other tcli relays):
//       GET /browser/diag/list | show | summary ?since=&engine=&source=&kind=&limit=&id=
//     On an engine that is not the main one the main one is asked (502 DIAG_MAIN_UNREACHABLE when it cannot be).
const express = require('express');

const defaultService = () => require('../services/browser-diag').sharedBrowserDiag();
const fail = (res, status, error, message) => res.status(status).set('Cache-Control', 'no-store').json({ error, message });
const answered = handler => async (req, res) => {
  try {
    const body = await handler(req);
    return res.status(200).set('Cache-Control', 'no-store').json(body);
  } catch (error) {
    if (error && error.statusCode >= 400 && error.statusCode < 600 && error.code) return fail(res, error.statusCode, error.code, error.message);
    console.warn(`Browser diagnostics: ${error && error.message}`);
    return fail(res, 500, 'DIAG_FAILED', 'The request failed');
  }
};
const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function createBrowserDiagHomeRouter({ service = defaultService } = {}) {
  const router = express.Router();
  router.use(express.json({ limit: '128kb' }));
  router.post('/events', answered(req => {
    const body = object(req.body);
    return service().store.add(body.events, { engine: object(body.engine) });
  }));
  router.post('/query', answered(req => {
    const body = object(req.body);
    if (!['list', 'show', 'summary'].includes(body.what)) throw Object.assign(new Error('what is list, show or summary'), { code: 'DIAG_INVALID', statusCode: 400 });
    return service().readHere(body.what, object(body.query));
  }));
  return router;
}

function createBrowserDiagRelayRouter({
  service = defaultService,
  db = null,
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = require('../lib/terminal-relay-auth').fromThisMachine,
  grants = undefined,
} = {}) {
  const { isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
  const router = express.Router();
  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db: db || require('../db'), verifyToken, relay: 'browser', scope: 'browser', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      return res.status(status).json({ error: code, message });
    }
    return next();
  };
  for (const what of ['list', 'show', 'summary']) {
    router.get(`/browser/diag/${what}`, gate, answered(req => {
      const query = {};
      for (const name of ['since', 'engine', 'source', 'kind', 'limit', 'id']) if (typeof req.query[name] === 'string') query[name] = req.query[name].slice(0, 100);
      return service().read(what, query);
    }));
  }
  return router;
}

module.exports = { createBrowserDiagHomeRouter, createBrowserDiagRelayRouter };
