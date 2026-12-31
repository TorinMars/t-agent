'use strict';
// The relay by which `scripts/release-publish.js`, run in a T-Agent terminal of this machine, puts the assets of a release into the release store
// (services/release-store.js; "The release store" in docs/design/update-check-and-versions.md).
//   POST /api/tcli/release/asset?version=&name=&tree= (the file as the body) -> { version, name, size, sha256 }
// The credential is the terminal's hook token, taken only from this machine (lib/terminal-relay-auth.js); a scheduled script is refused. Only the main
// engine, or an engine without a main, takes assets (409 NOT_MAIN_ENGINE). `tree` is the release's working tree: its VERSION.json names `version` as
// `app_version`, `android_version` or `mesh_version`.
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
const { androidVersion, meshVersion } = require('../lib/product-version');

const CODE = /^[A-Z0-9_]{1,64}$/;

function createReleaseRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  store = () => require('../services/release-store').sharedReleaseStore(),
  mainEngine = () => require('../services/main-engine').getMainEngine(),
  grants = undefined,
} = {}) {
  const router = express.Router();
  router.use('/release', (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const refuse = (status, error, message) => { if (!req.complete) res.set('Connection', 'close'); return res.status(status).json({ error, message }); };
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'release', scope: null, what: 'the release store', grants });
    if (checked.error) { const { status, code, message } = refusal(checked); return refuse(status, code, message); }
    const main = mainEngine();
    if (main.mark() && !main.isMainSelf()) return refuse(409, 'NOT_MAIN_ENGINE', 'Release assets are kept by the main engine; run the release on it');
    next();
  });
  router.post('/release/asset', async (req, res) => {
    const { version = '', name = '', tree = '' } = req.query;
    try {
      let built = [];
      if (typeof tree === 'string' && path.isAbsolute(tree)) {
        try {
          const info = JSON.parse(fs.readFileSync(path.join(tree, 'VERSION.json'), 'utf8'));
          built = [info.app_version, androidVersion(info), meshVersion(info)];
        } catch { /* refused below */ }
      }
      if (!version || !built.includes(version)) throw Object.assign(new Error('RELEASE_VERSION_MISMATCH'), { statusCode: 409 });
      res.set('Cache-Control', 'no-store').json(await store().put(String(version), String(name), req));
    } catch (error) {
      const known = Number.isInteger(error.statusCode) && CODE.test(error.message || '');
      if (!known) console.error('[release-store]', error.message);
      if (!req.complete) res.set('Connection', 'close');
      if (!res.headersSent && !res.destroyed) res.status(known ? error.statusCode : 500).json({ error: known ? error.message : 'RELEASE_STORE_FAILED' });
    }
  });
  return router;
}

module.exports = { createReleaseRelayRouter };
