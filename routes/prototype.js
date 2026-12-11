'use strict';
// Prototypes HTTP API ("Routes" in docs/design/prototypes.md). One router, mounted three times over the same backend (services/prototype-home.js):
// - /api/prototypes for the page, after the session, access and login gates and the same-origin rule for mutations (`page` on: it also has /sessions and
//   /:id/revise, which send a message into a session);
// - /api/tcli/prototypes for `tcli proto` (routes/tcli-prototype.js), after the terminal credential check: `actor: 'agent'`, the session of the terminal is
//   `req.prototypeBy`, and answers carry the page link (`links`);
// - /prototypes in the second copy of the page's routers (`trustForwarded`: the request comes from another engine through the main engine's home route; the
//   caller's author and session travel in the body as `_actor`, and /import is open), see services/personal-home.js.
// The router reads its own JSON bodies (server.js keeps the global parser off these paths), so a body is read only after the gates have let it through.
//   GET    /                          -> { prototypes: [summary], where }
//   POST   /                          { title, description?, device?, createdBy? } -> 201 prototype
//   GET    /:id                       -> prototype (screens, css, comments, versions)
//   GET    /:id/head                  -> { id, title, version, updatedAt, comments: { open, total }, commentsAt }
//   PUT    /:id                       { screens, css?, start?, message?, title?, description?, device?, baseVersion? } -> prototype (a new version)
//   PATCH  /:id                       { title?, description?, device? } -> prototype
//   DELETE /:id                       -> 204
//   GET    /:id/versions              -> { versions: [{ n, at, message, by, bytes }] }
//   GET    /:id/versions/:n           -> the snapshot of version n
//   POST   /:id/versions/:n/restore  { baseVersion? } -> prototype (version n pushed again as a new version, message "Restored version n"; 409 PROTOTYPE_CONFLICT)
//   POST   /:id/comments              { screen, x, y, text, device? } -> 201 comment
//   POST   /:id/comments/:cid/replies { text } -> 201 comment
//   PATCH  /:id/comments/:cid         { status: 'open' | 'resolved', note? } -> comment
//   GET    /sessions                  (page) -> { sessions } the person's agent sessions, for "Made in" and the session picker
//   POST   /:id/revise                (page) { target? } -> { state, target, count }
const express = require('express');
const { PrototypeError, LIMITS } = require('../services/prototype');
const { appFirstLink } = require('../lib/app-first-link');

// The service refuses a prototype over 4 MB; the body carries the screens as text, so JSON escaping can add a little.
const BODY_LIMIT = LIMITS.prototypeBytes + 512 * 1024;
const REVISE_WAIT_MS = 6000;

function sendError(res, status, code, message, extra = {}) {
  return res.status(status).set('Cache-Control', 'no-store').json({ error: code, message, ...extra });
}
const sendInvalid = res => sendError(res, 400, 'INVALID_PROTOTYPE', 'The request is not a valid prototype');
const sendTooLarge = res => sendError(res, 413, 'PROTOTYPE_TOO_LARGE', 'The prototype is too large (limit: 4 MB)');

function createPrototypeBodyParser() {
  const json = express.json({ limit: BODY_LIMIT });
  return function parsePrototypeBody(req, res, next) {
    if (req.is('application/json') === false) return sendInvalid(res);
    return json(req, res, error => {
      if (!error) return next();
      if (error.type === 'entity.too.large') return sendTooLarge(res);
      return sendInvalid(res);
    });
  };
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// The text sent into a session by "Ask the agent to revise" (and the same on the person's side of the page: the first sentence is what the agent reads).
function reviseText({ count, title, id }) {
  const many = count === 1 ? '1 open comment' : `${count} open comments`;
  return `The person left ${many} on the prototype "${String(title).replace(/"/g, "'")}" (${id}). Read them with: tcli proto comments ${id} --open. Revise the screens, push a new version with a message that answers them, and reply to or resolve each comment.`;
}

// options:
//   backend / getBackend  the backend of services/prototype-home.js (or a function that gives it, made on first use)
//   actor                 'person' (the page, the default) or 'agent' (the tcli relay)
//   links                 true: answers for the relay carry `link`, the app-first link of the prototype (`/open?to=...`), and `pageLink`, its plain page address
//   publicBase            (req) => the address the links start with (the engine's public address, else the address of the request)
//   trustForwarded        the request comes from another engine's page or relay through the main engine: _actor of the body is the caller, /import is open
//   page                  { messages, owner } the session messages service (services/session-messages.js) and the owner's login: turns on /sessions and /:id/revise
function createPrototypeRouter({ backend, getBackend, actor = 'person', links = false, publicBase = null, trustForwarded = false, page = null, authenticate = null } = {}) {
  if (!backend && !getBackend) throw new Error('createPrototypeRouter needs the backend');
  const store = () => backend || getBackend();
  const router = express.Router();
  if (authenticate) router.use(authenticate);
  const parseBody = createPrototypeBodyParser();

  const base = req => {
    if (publicBase) return publicBase(req);
    try { const address = require('../services/public-address').getPublicAddress().read(); if (address && address.address) return address.address; } catch { /* the address of the request */ }
    return `${req.protocol}://${req.get('host')}`;
  };
  // `pageLink` is the page's own address; `link` is the app-first link (lib/app-first-link.js: opens the T-Agent Android app when the phone has it, else the page).
  const pageLinkOf = (req, id) => `${base(req)}/h5?proto=${id}`;
  const withLink = (req, value) => {
    if (!links || !isObject(value) || typeof value.id !== 'string') return value;
    const pageLink = pageLinkOf(req, value.id);
    return { ...value, link: appFirstLink(pageLink), pageLink };
  };

  // Who is calling: the author of comments and the session of a push. A forwarded request carries it in the body.
  function context(req) {
    let author = actor;
    let by = req.prototypeBy || null;
    if (trustForwarded && isObject(req.body) && isObject(req.body._actor)) {
      const given = req.body._actor;
      if (given.author === 'person' || given.author === 'agent') author = given.author;
      by = isObject(given.by) ? given.by : null;
      delete req.body._actor;
    }
    return { author, by };
  }

  const wrap = handler => async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode)) {
        return sendError(res, error.statusCode, error.code, error.message, error.extra || {});
      }
      // Only the kind of failure: an error message could carry a path or content.
      console.error(`Prototypes: storage failed (${error && (error.code || error.name)})`);
      return sendError(res, 500, 'PROTOTYPE_STORAGE_FAILED', 'The prototype storage failed');
    }
    return undefined;
  };
  const reply = (res, value, status = 200) => res.status(status).set('Cache-Control', 'no-store').json(value);

  router.get('/', wrap(async (req, res) => {
    const answer = await store().list();
    reply(res, { ...answer, prototypes: answer.prototypes.map(entry => withLink(req, entry)) });
  }));

  if (page) {
    const caller = () => ({ owner: page.owner(), task_id: 0, terminal_id: 'page' });
    router.get('/sessions', wrap(async (req, res) => {
      const answer = await page.messages().list(caller(), {});
      const sessions = answer.sessions.filter(entry => entry.agent === 'claude' && entry.state !== 'deleted').map(entry => ({
        target: entry.target, engine: entry.engine, instance_id: entry.instance_id, task_id: Number(entry.task_id), terminal_id: entry.terminal_id,
        task_title: entry.task_title || '', title: entry.title || '', state: entry.state || '',
      }));
      reply(res, { sessions, engines: answer.engines.map(engine => ({ name: engine.name, instance_id: engine.instance_id, online: engine.online })) });
    }));
    // "Ask the agent to revise": one message into the session that made the prototype, or the one the person chose, through the delivery of `tcli session send`
    // (it waits for a busy session, starts a stopped one and opens a closed one). The answer says how it went within a few seconds.
    router.post('/:id/revise', parseBody, wrap(async (req, res) => {
      const prototype = await store().get(req.params.id);
      const open = prototype.comments.filter(comment => comment.status === 'open');
      if (!open.length) throw new PrototypeError(409, 'PROTOTYPE_NO_OPEN_COMMENTS', 'There is no open comment to send');
      const given = isObject(req.body) && typeof req.body.target === 'string' ? req.body.target.trim() : '';
      const session = prototype.createdBy;
      const target = given || (session ? `${session.instanceId}/${session.taskId}:${session.terminalId}` : '');
      if (!target) throw new PrototypeError(409, 'PROTOTYPE_NO_SESSION', 'This prototype was not made in a session; choose the session to ask');
      const messages = page.messages();
      const who = caller();
      const run = await messages.send(who, { target, text: reviseText({ count: open.length, title: prototype.title, id: prototype.id }), plain: true });
      let state = 'waiting';
      let reason = null;
      try {
        const status = await messages.status(who, run.run_id, REVISE_WAIT_MS);
        if (status) { state = status.state; reason = status.reason || null; }
      } catch { /* it goes on in the background */ }
      reply(res, { state, reason, target: run.target, count: open.length, run_id: run.run_id });
    }));
  }

  router.post('/', parseBody, wrap(async (req, res) => {
    const who = context(req);
    const input = isObject(req.body) ? { ...req.body } : {};
    if (!input.createdBy && who.by) input.createdBy = who.by;
    reply(res, withLink(req, await store().create(input, who)), 201);
  }));
  if (trustForwarded) router.post('/import', parseBody, wrap(async (req, res) => { reply(res, await store().importRecord(req.body), 201); }));
  router.get('/:id', wrap(async (req, res) => { reply(res, withLink(req, await store().get(req.params.id))); }));
  router.get('/:id/head', wrap(async (req, res) => { reply(res, await store().head(req.params.id)); }));
  router.put('/:id', parseBody, wrap(async (req, res) => {
    const who = context(req);
    reply(res, withLink(req, await store().push(req.params.id, req.body, who)));
  }));
  router.patch('/:id', parseBody, wrap(async (req, res) => { reply(res, withLink(req, await store().update(req.params.id, req.body))); }));
  router.delete('/:id', wrap(async (req, res) => { await store().remove(req.params.id); res.status(204).end(); }));
  router.get('/:id/versions', wrap(async (req, res) => { reply(res, await store().versions(req.params.id)); }));
  router.get('/:id/versions/:n', wrap(async (req, res) => { reply(res, await store().getVersion(req.params.id, req.params.n)); }));
  router.post('/:id/versions/:n/restore', parseBody, wrap(async (req, res) => {
    const who = context(req);
    reply(res, withLink(req, await store().restore(req.params.id, req.params.n, req.body, who)));
  }));
  router.post('/:id/comments', parseBody, wrap(async (req, res) => { const who = context(req); reply(res, await store().addComment(req.params.id, req.body, who), 201); }));
  router.post('/:id/comments/:cid/replies', parseBody, wrap(async (req, res) => { const who = context(req); reply(res, await store().addReply(req.params.id, req.params.cid, req.body, who), 201); }));
  router.patch('/:id/comments/:cid', parseBody, wrap(async (req, res) => { const who = context(req); reply(res, await store().setStatus(req.params.id, req.params.cid, req.body, who)); }));

  return router;
}

module.exports = { createPrototypeRouter, createPrototypeBodyParser, reviseText, sendError, BODY_LIMIT };
