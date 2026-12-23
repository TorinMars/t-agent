'use strict';
// The sessions of mind map topics (docs/design/mind-map-session-links.md): the list a topic can be bound to and the sending of a topic into one. One router,
// mounted twice over the message service of `tcli session` (services/session-messages.js), so a send waits for a busy session, starts a stopped one and goes
// through the chat host for a conversation exactly as `tcli session send` does, and never types into a plain shell:
// - /api/mindmap-sessions for the page, after the session, access and login gates and the same-origin rule for mutations;
// - /api/tcli/mindmap-sessions for `tcli mindmap topic bind|send` (routes/tcli-mindmap.js), after the terminal credential check (the caller is that terminal).
//   GET    /sessions                 -> { sessions, engines }: the agent sessions of this engine and the linked ones
//   GET    /resolve?target=<t>       -> { instance, task, terminal, name, task_title, engine }: the target forms of `tcli session`
//   POST   /send                     { target: { instance, task, terminal }, text, map_title, topic_text } -> 202 { run_id, state, reason?, target }
//   GET    /runs/:id?wait=<s>        -> the run (a long poll, at most 25 s)
//   DELETE /runs/:id                 -> the run after the cancel
const express = require('express');
const { sessionRefOf, mapOriginLine } = require('../lib/map-session-link');

const BODY_LIMIT = '256kb';
const SEND_WAIT_MS = 2000; // an idle session has the text by then; anything else is followed with GET /runs/:id

function sendError(res, error) {
  const known = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode);
  if (!known) console.warn(`[mind map sessions] a request failed: ${error && error.message}`);
  const body = known ? { error: error.code, message: String(error.message).slice(0, 400), ...(error.extra || {}) } : { error: 'SESSION_FAILED', message: 'The request failed on the server' };
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json(body);
}
const text = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 400) : null);

// messages(): services/session-messages.js; caller(req) -> { owner, task_id, terminal_id }; person: the page's own sends (the looser limit).
function createMindmapSessionRouter({ messages = () => require('../services/session-messages').getSessionMessages(), caller, person = false } = {}) {
  if (typeof caller !== 'function') throw new Error('createMindmapSessionRouter needs the caller');
  const router = express.Router();
  const service = () => (typeof messages === 'function' ? messages() : messages);
  const wrap = handler => async (req, res) => {
    try {
      const answer = await handler(req, res);
      if (!res.headersSent) res.set('Cache-Control', 'no-store').json(answer);
    } catch (error) { sendError(res, error); }
  };

  router.get('/sessions', wrap(async req => {
    const answer = await service().list(caller(req), {});
    return {
      engines: answer.engines,
      sessions: answer.sessions.filter(entry => entry.agent === 'claude' && entry.state !== 'deleted').map(entry => ({
        instance: entry.instance_id, task: Number(entry.task_id), terminal: entry.terminal_id, engine: entry.engine,
        task_title: entry.task_title || '', title: entry.title || '', state: entry.state, ui: entry.ui === 'chat' ? 'chat' : 'terminal',
        asking: entry.asking === true, last_activity: entry.last_activity || null,
      })),
    };
  }));
  router.get('/resolve', wrap(async req => {
    const found = await service().resolve(caller(req), text(req.query.target) || '', { allowSelf: true });
    const { engine, entry } = found;
    const { SessionError } = require('../services/session-messages');
    if (entry.agent !== 'claude') throw new SessionError('SESSION_SHELL', 'That session is a plain shell; a topic is bound to an agent session', 409);
    if (entry.state === 'deleted') throw new SessionError('SESSION_NOT_FOUND', 'Session not found', 404);
    const ref = sessionRefOf({ instance: engine.instance_id, task: Number(entry.task_id), terminal: entry.terminal_id });
    if (!ref) throw new SessionError('ENGINE_NEEDS_UPDATE', `${engine.name} needs an update of T-Agent`, 501);
    return { ...ref, engine: engine.name, task_title: entry.task_title || '', name: entry.title || '' };
  }));
  router.post('/send', express.json({ limit: BODY_LIMIT }), wrap(async (req, res) => {
    const { SessionError, MAP_TEXT_MAX, PERSON_LIMITS } = require('../services/session-messages');
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ref = sessionRefOf(body.target);
    if (!ref) throw new SessionError('INVALID_TARGET', 'Name the session to send to', 400);
    const messaging = service();
    const who = caller(req);
    const run = await messaging.send(who, { target: `${ref.instance}/${ref.task}:${ref.terminal}`, text: body.text }, {
      origin: mapOriginLine(body), note: 'Message from a mind map', textMax: MAP_TEXT_MAX, live: true, ...(person ? { limits: PERSON_LIMITS } : {}),
    });
    let status = null;
    try { status = await messaging.status(who, run.run_id, SEND_WAIT_MS); } catch { status = null; }
    res.status(202);
    return { run_id: run.run_id, state: status ? status.state : run.state, ...(status && status.reason ? { reason: status.reason } : {}), target: run.target };
  }));
  const found = run => {
    if (run) return run;
    const { SessionError } = require('../services/session-messages');
    throw new SessionError('RUN_NOT_FOUND', 'No such message run (it ended more than an hour ago, or T-Agent restarted)', 404);
  };
  router.get('/runs/:id', wrap(async req => found(await service().status(caller(req), req.params.id, Math.max(0, Math.min(25, Number.parseInt(req.query.wait, 10) || 0)) * 1000))));
  router.delete('/runs/:id', wrap(async req => found(await service().cancel(caller(req), req.params.id))));
  return router;
}

module.exports = { createMindmapSessionRouter };
