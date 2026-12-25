'use strict';
// The HTTP side of the updates (services/attention-updates.js, "Routes" in docs/design/attention-updates.md).
//  - `addUpdateRoutes(router, updates)`: GET /updates and POST /updates/read, on the router of /api/attention (routes/attention.js).
//  - `createUpdatesHomeRouter(updates)`: what the main engine runs for another engine (mounted at /attention-updates in the inner app of server.js).
const express = require('express');

const send = (res, error) => {
  const status = Number.isInteger(error && error.statusCode) && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (status === 500) console.error(`T-Attention updates: ${error && (error.stack || error.message)}`);
  const code = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && status !== 500 ? error.code : 'INTERNAL_ERROR';
  return res.status(status).json({ error: code, message: status === 500 ? 'The attention service failed' : String(error.message).slice(0, 300) });
};
const answer = fn => (req, res) => Promise.resolve().then(() => fn(req)).then(body => res.set('Cache-Control', 'no-store').json(body)).catch(error => send(res, error));

function addUpdateRoutes(router, updates, parse = (req, res, next) => next()) {
  const service = () => (typeof updates === 'function' ? updates() : updates);
  router.get('/updates', answer(req => service().list(req.query)));
  router.post('/updates/read', parse, answer(req => service().markRead(req.body)));
  return router;
}

function createUpdatesHomeRouter(updates) {
  const service = () => (typeof updates === 'function' ? updates() : updates);
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));
  router.get('/', answer(req => service().homeList(req.query)));
  router.post('/read', answer(req => service().homeRead(req.body)));
  router.post('/add', answer(req => service().homeAdd(req.body)));
  return router;
}

module.exports = { addUpdateRoutes, createUpdatesHomeRouter };
