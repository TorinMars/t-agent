'use strict';
// The routes of the news reader, /api/news ("The API" in docs/design/news.md). The same router answers the other engines on the main engine
// (server.js, services/news-home.js `allowsHomeRequest`).
const express = require('express');

const BODY_LIMIT = '1mb';
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const sendError = (res, status, code, message) => res.status(status).set('Cache-Control', 'no-store').json({ error: code, message });

function createNewsRouter({ backend, getBackend } = {}) {
  if (!backend && !getBackend) throw new Error('createNewsRouter needs the backend');
  const store = () => backend || getBackend();
  const router = express.Router();
  const json = express.json({ limit: BODY_LIMIT });
  const parseBody = (req, res, next) => {
    if (req.body !== undefined && req._body) return next();
    if (req.is('application/json') === false) return sendError(res, 400, 'NEWS_INVALID', 'The request is not valid');
    return json(req, res, error => (error ? sendError(res, 400, 'NEWS_INVALID', 'The request is not valid') : next()));
  };
  const route = (handler, status = 200) => async (req, res) => {
    try {
      const value = await handler(req, isObject(req.body) ? req.body : {});
      if (value === undefined) res.status(204).end();
      else res.status(status).set('Cache-Control', 'no-store').json(value);
    } catch (error) {
      if (error && /^[A-Z0-9_]+$/.test(String(error.code)) && Number.isInteger(error.statusCode)) { sendError(res, error.statusCode, error.code, error.message); return; }
      console.error(`News: a request failed (${error && (error.code || error.name)})`);
      sendError(res, 500, 'NEWS_SERVER_ERROR', 'The news request failed');
    }
  };
  router.get('/feeds', route(() => store().feeds()));
  router.post('/feeds', parseBody, route((req, body) => store().addFeed(body), 201));
  router.patch('/feeds/:id', parseBody, route((req, body) => store().updateFeed(req.params.id, body)));
  router.delete('/feeds/:id', route(async req => { await store().removeFeed(req.params.id); }));
  router.post('/feeds/:id/restore', parseBody, route(req => store().restoreFeed(req.params.id)));
  router.post('/articles/list', parseBody, route((req, body) => store().list(body)));
  router.post('/articles/mark-all', parseBody, route((req, body) => store().markAll(body)));
  router.post('/articles/mark-many', parseBody, route((req, body) => store().markMany(body.ids, body.read)));
  router.get('/articles/:id', route(req => store().article(req.params.id)));
  router.post('/articles/:id/mark', parseBody, route((req, body) => store().mark(req.params.id, body.read)));
  router.post('/refresh', parseBody, route((req, body) => store().refresh({ force: body.force === true })));
  return router;
}

module.exports = { createNewsRouter };
