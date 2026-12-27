// The main engine's side of "Tasks on the main engine" (services/attention-main.js): the requests another engine's page, command and listener send
// through the service link (POST /v1/personal-home, feature `attention`) run here, through the second copy of the page's routers (server.js
// `createInnerApp`, mounted at /attention-home). They reach the same item routes as /api/attention, with
//   - the caller's identity from `_via` (a token's name and its terminal, with the engine that the terminal is on), so the actor and the session
//     of a task are the same as when the caller wrote it here;
//   - an old id given as `<instance id>:<old id>` (in the path, or as parent_id / before / after) turned into the task's id now (the alias table);
//   - three routes of its own: GET /changes (the change feed other engines follow), POST /import and POST /import/commit (tasks that move here).
// Nothing here is reachable from a browser or a token: the app these routers are in has no socket.
const ALIAS = /^([A-Za-z0-9-]{1,64}):(\d{1,15})$/;
const express = require('express');

function createAttentionHomeRouter({ items, main }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const url = new URL(req.url, 'http://inner.invalid');
    let via = null;
    try { via = url.searchParams.get('_via') ? JSON.parse(Buffer.from(url.searchParams.get('_via'), 'base64url').toString('utf8')) : null; } catch { via = null; }
    url.searchParams.delete('_via');
    url.searchParams.delete('_tmp');
    // An alias in the path.
    const parts = url.pathname.split('/');
    if (parts[1] && ALIAS.test(parts[1])) {
      const id = main.resolve(parts[1]);
      if (id === null) return res.status(404).json({ error: 'NOT_FOUND', message: 'Task not found' });
      parts[1] = String(id);
      url.pathname = parts.join('/');
    }
    req.url = `${url.pathname}${url.search}`;
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      for (const key of ['parent_id', 'before', 'after', 'into']) {
        if (typeof req.body[key] === 'string' && ALIAS.test(req.body[key])) {
          const id = main.resolve(req.body[key]);
          if (id === null) return res.status(404).json({ error: 'NOT_FOUND', message: 'Task not found' });
          req.body = { ...req.body, [key]: id };
        }
      }
    }
    if (via && via.k === 'token') {
      const tagent = via.t && typeof via.t === 'object' && via.t.task_id && via.t.terminal_id ? { task_id: String(via.t.task_id), terminal_id: String(via.t.terminal_id), ...(via.t.instance ? { instance: String(via.t.instance) } : {}) } : null;
      req.attentionAuth = { kind: 'token', id: 0, name: String(via.n || 'cli').slice(0, 80), scopes: [], tagent };
    } else req.attentionAuth = { kind: 'session' };
    return next();
  });
  const fail = (res, error) => {
    const status = Number(error && error.statusCode);
    return res.status(status >= 400 && status < 600 ? status : 500).json({ error: /^[A-Z0-9_]{1,64}$/.test((error && error.message) || '') ? error.message : 'ATTENTION_HOME_FAILED' });
  };
  router.get('/changes', async (req, res) => {
    try { res.json(await main.changes({ after: req.query.after, epoch: req.query.epoch, waitS: Math.min(20, Number(req.query.wait) || 0) })); } catch (error) { fail(res, error); }
  });
  router.post('/import', (req, res) => {
    try { res.json(main.importBatch(req.body)); } catch (error) { fail(res, error); }
  });
  router.post('/import/commit', (req, res) => {
    try { res.json(main.commit(req.body || {})); } catch (error) { fail(res, error); }
  });
  router.use((req, res, next) => items()(req, res, next));
  return router;
}

module.exports = { createAttentionHomeRouter };
