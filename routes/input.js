'use strict';
// POST /api/input/speech-token: a short-lived speech token for the input method of this computer ("Voice input" in docs/design/input.md). There is no
// login: the request must come straight from this computer (no proxy or tunnel headers, a loopback Host) with the token of services/input-local.js.
// Anything else gets the same 404 as a route that does not exist.
const express = require('express');
const { clientAddress, isLoopbackHost } = require('../lib/client-ip');
const { isInputToken } = require('../services/input-local');
const { sendNotFound } = require('../lib/login-gate');
const { createSpeechRouter } = require('./speech');
const { ensureSingleUser } = require('../services/single-user');

const HEADER = 'x-ta-input-token';

function createInputRouter(options = {}) {
  const allowed = req => clientAddress(req).via === 'loopback' && isLoopbackHost(req.get('host')) && isInputToken(req.get(HEADER));
  const speech = createSpeechRouter({
    ...options, tokenOnly: true,
    requireAuth: (req, res, next) => { req.session = req.session || {}; req.session.user = (options.user || ensureSingleUser)(); next(); },
  });
  const router = express.Router();
  router.post('/speech-token', (req, res, next) => {
    if (!allowed(req)) return sendNotFound(req, res);
    req.url = '/token';
    return speech(req, res, next);
  });
  return router;
}

module.exports = { createInputRouter, HEADER };
