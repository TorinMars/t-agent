'use strict';
// The spoken message of the Recent row ("Recent row" in docs/design/session-switcher.md): the person holds a session's tile, speaks, and the words are
// sent to that session without switching to it. One router over the message service of `tcli session` (services/session-messages.js), mounted at
// /api/session-voice after the session, access and login gates and the same-origin rule for mutations, so it waits for a busy session (one that waits for
// the person's answer is busy too), starts a stopped one, reaches a linked engine and never types into a plain shell. The text is the person's own message:
// it goes exactly as spoken, without the origin line of an agent's message (`plain`).
//   POST /send            { target: '<task>:<terminal>' | '<instance>/<task>:<terminal>', text } -> 202 { run_id, state, reason?, target }
//   GET  /runs/:id?wait=  -> the run (a long poll, at most 25 s)
const express = require('express');

const SEND_WAIT_MS = 2000; // an idle session has the text by then; anything else is followed with GET /runs/:id
const TARGET = /^(?:[A-Za-z0-9_-]{1,64}\/)?\d{1,15}:[A-Za-z0-9_-]{1,64}$/;

function sendError(res, error) {
  const known = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode);
  if (!known) console.warn(`[session voice] a request failed: ${error && error.message}`);
  const body = known ? { error: error.code, message: String(error.message).slice(0, 400) } : { error: 'SESSION_FAILED', message: 'The request failed on the server' };
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json(body);
}

// messages(): services/session-messages.js; caller(req) -> { owner, task_id, terminal_id }.
function createSessionVoiceRouter({ messages = () => require('../services/session-messages').getSessionMessages(), caller } = {}) {
  if (typeof caller !== 'function') throw new Error('createSessionVoiceRouter needs the caller');
  const router = express.Router();
  const service = () => (typeof messages === 'function' ? messages() : messages);
  const wrap = handler => async (req, res) => {
    try {
      const answer = await handler(req, res);
      if (!res.headersSent) res.set('Cache-Control', 'no-store').json(answer);
    } catch (error) { sendError(res, error); }
  };
  const answer = run => ({ run_id: run.id || run.run_id, state: run.state, ...(run.reason ? { reason: run.reason } : {}), target: run.target });

  router.post('/send', express.json({ limit: '64kb' }), wrap(async (req, res) => {
    const { SessionError, PERSON_LIMITS, WAIT_MAX_MIN } = require('../services/session-messages');
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof body.target !== 'string' || !TARGET.test(body.target)) throw new SessionError('INVALID_TARGET', 'Name the session to send to', 400);
    const messaging = service();
    const who = caller(req);
    const run = await messaging.send(who, { target: body.target, text: body.text, plain: true, wait_min: WAIT_MAX_MIN }, {
      note: 'Spoken message from the user', live: true, limits: PERSON_LIMITS,
    });
    let status = null;
    try { status = await messaging.status(who, run.run_id, SEND_WAIT_MS); } catch { status = null; }
    res.status(202);
    return answer(status || run);
  }));
  router.get('/runs/:id', wrap(async req => {
    const run = await service().status(caller(req), req.params.id, Math.max(0, Math.min(25, Number.parseInt(req.query.wait, 10) || 0)) * 1000);
    if (run) return answer(run);
    const { SessionError } = require('../services/session-messages');
    throw new SessionError('RUN_NOT_FOUND', 'No such message run (it ended more than an hour ago, or T-Agent restarted)', 404);
  }));
  return router;
}

module.exports = { createSessionVoiceRouter };
