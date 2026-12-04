'use strict';
// Writing a core setting on the main engine ("Main engine" in docs/design/settings-sync.md).
//
// Two sides:
//  - The page's engine: `ANY /api/main-settings/<path>` (behind the session and same-origin gates of /api, mounted in server.js). <path> is the page's own
//    path without `/api`, for a route of lib/main-settings-routes.js (404 MAIN_SETTING_NOT_ALLOWED for any other). On the main engine it runs through the
//    page's own routers; on another engine it goes to the main engine through the service link, sealed (services/main-engine.js). 409 MAIN_ENGINE_NOT_SET
//    (no main marked), 409 MAIN_ENGINE_NOT_LINKED (no live link to it), 502 REMOTE_OFFLINE / REMOTE_TIMEOUT / ENGINE_OFFLINE / ENGINE_UNAUTHORIZED
//    (the link), 501 MAIN_ENGINE_UNSUPPORTED (an older main engine). The main engine's own answer keeps its status and body.
//  - The main engine: `POST /v1/main-settings { instance_id, public_key, sealed }` (mounted in routes/engine-v1.js, capability `settings:main`). Link tokens
//    only (403 LINKED_ONLY for any other Engine token). The request { method, path, body } and the answer { status, body } carry secrets, so they travel
//    only inside AES-256-GCM envelopes; no body is ever logged.
//
// The requests run through a second copy of the page's routers (`createInnerApp`), made in server.js with their session and same-origin checks replaced:
// the request came from the page of a linked engine, whose person is the one this engine's single user. They are run in this process, with a request and
// a response object that no socket belongs to.
const express = require('express');
const { IncomingMessage, ServerResponse } = require('http');
const { Socket } = require('net');
const table = require('../lib/main-settings-routes');

const CODE = /^[A-Z0-9_]{1,64}$/;
const LOCAL_TIMEOUT_MS = 30_000;

// ---- The page's routers, run in this process ----
let innerApp = null;
// `mounts`: [[prefix, router]] in the order server.js mounts them. The routers must not hold a session check of their own (pass `requireAuth` a function that
// calls next()); this app sets the session user and the headers the same-origin check wants.
function createInnerApp(mounts, { owner = () => require('../services/single-user').ensureSingleUser() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { req.session = { user: owner() }; next(); });
  for (const [prefix, router] of mounts) app.use(prefix, router);
  return app;
}
function registerApp(app) { innerApp = app; }

// Runs one request through the app and answers { status, body } (body: the parsed JSON, or null). Never rejects.
function dispatch(app, { method, path, query = '', body }, { timeoutMs = LOCAL_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = `${path}${typeof query === 'string' && query.startsWith('?') ? query : ''}`;
    req.headers = { host: 'localhost', accept: 'application/json', 'x-requested-with': 'XMLHttpRequest', ...(body === undefined || body === null ? {} : { 'content-type': 'application/json' }) };
    // The body is parsed already: the routers' own parsers leave a request with `_body` alone.
    req.body = body === undefined || body === null ? {} : body;
    req._body = true;
    const res = new ServerResponse(req);
    const chunks = [];
    let finished = false;
    const finish = (status, answer) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ status, body: answer });
    };
    const timer = setTimeout(() => finish(504, { error: 'MAIN_SETTING_TIMEOUT' }), timeoutMs);
    if (timer.unref) timer.unref();
    res.write = (chunk, encoding) => { if (chunk) chunks.push(Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined)); return true; };
    res.end = (chunk, encoding) => {
      if (typeof chunk === 'function') chunk = undefined;
      if (chunk) res.write(chunk, encoding);
      const text = Buffer.concat(chunks).toString('utf8');
      let parsed = null;
      if (text) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
      finish(res.statusCode, parsed);
      return res;
    };
    try {
      app.handle(req, res, error => {
        // Nothing answered: no route for the path, or an error nobody handled (only its code, never its text).
        if (error) return finish(500, { error: 'MAIN_SETTING_FAILED' });
        return finish(404, { error: 'MAIN_SETTING_NOT_ALLOWED' });
      });
    } catch { finish(500, { error: 'MAIN_SETTING_FAILED' }); }
  });
}

// The request of this engine's own routers: for `services/main-engine.js` (the main engine runs what a linked engine sent, or what its own page forwarded).
async function runLocal(call) {
  if (!innerApp) return { status: 503, body: { error: 'MAIN_SETTINGS_UNAVAILABLE' } };
  return dispatch(innerApp, { method: call.method, path: call.path, body: call.body }, call.timeoutMs ? { timeoutMs: call.timeoutMs } : undefined);
}

const send = (res, error, next) => {
  const status = error && error.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 600) return res.status(status).json({ error: CODE.test(error.message || '') ? error.message : 'MAIN_SETTING_FAILED' });
  return next(error);
};

// ---- The page's engine: /api/main-settings ----
function createMainSettingsRouter(options = {}) {
  const { mainEngine = () => require('../services/main-engine').getMainEngine(), syncEnabled = () => require('../services/settings-sync').syncEnabled() } = options;
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.all(/^\/.+$/, async (req, res, next) => {
    try {
      const path = req.path;
      const entry = table.find(req.method, path);
      if (!entry) return res.status(404).json({ error: 'MAIN_SETTING_NOT_ALLOWED' });
      const service = mainEngine();
      if (!syncEnabled() || !service.mark()) return res.status(409).json({ error: 'MAIN_ENGINE_NOT_SET' });
      const answer = await service.forward({ method: req.method, path, query: table.queryFor(entry, req.query), body: table.bodyFor(entry, req.body) });
      if (answer.body === null || answer.body === undefined) return res.status(answer.status).end();
      return res.status(answer.status).json(answer.body);
    } catch (error) { send(res, error, next); }
  });
  return router;
}

// ---- The main engine: /v1/main-settings ----
function createEngineMainSettingsRouter(options = {}) {
  const {
    mainEngine = () => require('../services/main-engine').getMainEngine(),
    serviceLinks = () => require('../services/service-links').getServiceLinks(),
    requireEngineAuth = require('../middleware/engine-auth'),
    syncEnabled = () => require('../services/settings-sync').syncEnabled(),
  } = options;
  const router = express.Router();
  router.use((req, res, next) => (syncEnabled() ? next() : res.status(404).json({ error: 'NOT_FOUND' })));
  router.use(requireEngineAuth(), (req, res, next) => {
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
    req.serviceLink = link;
    next();
  });
  router.post('/', async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(await mainEngine().serve(req.serviceLink, req.body, { table: table.find, bodyFor: table.bodyFor, queryFor: table.queryFor })); }
    catch (error) { send(res, error, next); }
  });
  return router;
}

module.exports = { createInnerApp, registerApp, dispatch, runLocal, createMainSettingsRouter, createEngineMainSettingsRouter };
