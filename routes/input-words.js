'use strict';
// T-Input's synced words ("Word sync" in docs/design/input-t-agent.md). One router, used by the phone (/api/android-app/words, behind the login and the
// main-engine gate), by this computer's input method (/api/input/words, routes/input.js) and by the main engine for another engine's input method
// (feature `input-words` of services/personal-home.js). A request and an answer carry the person's words: nothing of them is logged.
const express = require('express');

const FEATURE = 'input-words';
const PATHS = /^\/input-words(?:\/?|\/devices\/[a-f0-9]{16,64}(?:\/snapshot)?)$/;
const allowsHomeRequest = (method, path) => ['GET', 'PUT', 'DELETE'].includes(method) && typeof path === 'string' && PATHS.test(path);

// Words travel only over HTTPS, the private network or loopback ("Transport" in docs/design/input-privacy.md). A tunnel or a reverse proxy that ends
// HTTPS reaches this computer over loopback.
function securedTransport(req) {
  const { clientAddress } = require('../lib/client-ip');
  if (req.socket && req.socket.encrypted) return true;
  const { via, ip } = clientAddress(req);
  if (via !== 'direct') return true;
  const meshNet = require('../lib/mesh-net');
  let subnet = meshNet.DEFAULT_SUBNET;
  try {
    const { cleanState, STATE_KEY } = require('../services/mesh');
    subnet = cleanState(require('../services/settings-sync-store').readState(require('../db'), STATE_KEY)).subnet;
  } catch { /* no private network set up here */ }
  return meshNet.hostOf(subnet, ip) !== null;
}

function createInputWordsRouter({ store = () => require('../services/input-words').sharedInputWords(), allowed = null } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (allowed && !allowed(req)) return res.status(403).json({ error: 'INPUT_WORDS_INSECURE' });
    return next();
  });
  router.use(express.json({ limit: '10mb' }));
  const answer = action => (req, res) => {
    try {
      return res.json(action(store(), req));
    } catch (error) {
      if (error.statusCode && /^INPUT_WORDS_/.test(error.code || '')) return res.status(error.statusCode).json({ error: error.code });
      // Only the kind of failure: a message could carry a path.
      console.error(`Input words: storage failed (${error.code || error.name})`);
      return res.status(500).json({ error: 'INPUT_WORDS_FAILED' });
    }
  };
  router.get('/', answer(words => words.view()));
  router.delete('/', answer(words => words.removeAll()));
  router.put('/devices/:id', answer((words, req) => words.register(req.params.id, req.body)));
  router.delete('/devices/:id', answer((words, req) => words.remove(req.params.id)));
  router.put('/devices/:id/snapshot', answer((words, req) => words.put(req.params.id, req.body)));
  router.get('/devices/:id/snapshot', answer((words, req) => words.get(req.params.id)));
  return router;
}

// The requests of this computer's input method: on the main engine, or with no main engine marked, this engine's store; else the main engine's.
function createHomeWordsHandler({ local, home = () => require('../services/personal-home').getPersonalHome() }) {
  return async function homeWords(req, res, next) {
    const where = home().home();
    if (where.mode !== 'other') return local(req, res, next);
    res.set('Cache-Control', 'no-store');
    try {
      const suffix = req.path === '/' ? '' : req.path;
      const result = await home().call(FEATURE, { method: req.method, path: `/input-words${suffix}`, body: ['GET', 'DELETE'].includes(req.method) ? undefined : req.body });
      // An older main engine does not allow the feature.
      if (result.body && result.body.error === 'PERSONAL_HOME_NOT_ALLOWED') return res.status(501).json({ error: 'INPUT_WORDS_MAIN_OLD' });
      return res.status(result.status).json(result.body);
    } catch (error) {
      const old = error.message === 'PERSONAL_HOME_UNSUPPORTED';
      return res.status(old ? 501 : 503).json({ error: old ? 'INPUT_WORDS_MAIN_OLD' : 'INPUT_WORDS_MAIN_OFFLINE' });
    }
  };
}

module.exports = { createInputWordsRouter, createHomeWordsHandler, securedTransport, allowsHomeRequest, FEATURE };
