'use strict';
// Updates through the main engine ("Updates from the main engine" in docs/design/update-check-and-versions.md).
//
// Engine side (/v1/update-source, mounted in routes/engine-v1.js; capability `update:source`): link tokens only (403 LINKED_ONLY), scope `files:read`
// (it is the owner's whole source code, so no less than reading this engine's files), and only while this engine is the main one (409 NOT_MAIN_ENGINE).
//   GET /version[?archive=1] -> { instance_id, commit, branch, manifest, archive: { size, sha256 } | null }
//   GET /bundle?commit=&base= -> the Git bundle         GET /archive?commit= -> the tar.gz
//   GET /assets/:version/:name/info -> { version, name, size, sha256 }     GET /assets/:version/:name -> the file (Range), from the release store
//   GET /browser-app/:sha256/info -> { sha256, size }     GET /browser-app/:sha256 -> the file (Range), a T-Agent Browser source archive this engine holds
//     (404 BROWSER_APP_ARCHIVE_NOT_FOUND; "The app's source from a pinned t-browser release" in docs/design/browser-app-updates.md)
//
// Page side (createUpdateSourceSettingsRouter, /api/system/update-source and, for a linked device's page, /v1/device-settings/system/update-source):
//   GET -> { setting, source, note, error, engine_name }      PUT { source: 'auto' | 'main' | 'github' }
const fs = require('node:fs');
const express = require('express');
const { archiveFile } = require('../lib/browser-app-archives');
const { view } = require('../services/update-source');

const CODE = /^[A-Z0-9_]{1,64}$/;

// The errors of these routes: a code, never a message (it could hold a path of this machine).
function send(res, error) {
  const status = error && error.statusCode;
  const known = Number.isInteger(status) && status >= 400 && status < 600 && CODE.test(error.message || '');
  if (!known || status >= 500) console.error('[update-source]', error && error.message, (error && error.details) || '');
  if (res.headersSent) return res.destroy();
  return res.status(known ? status : 500).json({ error: known ? error.message : 'UPDATE_SOURCE_FAILED' });
}

function createEngineUpdateSourceRouter(options = {}) {
  const {
    serve = () => require('../services/update-serve').sharedUpdateServe(),
    store = () => require('../services/release-store').sharedReleaseStore(),
    dataRoot = () => require('../lib/data-home').paths().root,
    serviceLinks = () => require('../services/service-links').getServiceLinks(),
    mainEngine = () => require('../services/main-engine').getMainEngine(),
    requireEngineAuth = require('../middleware/engine-auth'),
    instanceId = () => require('../services/engine-identity').getEngineIdentity().engine_id,
    log = line => console.log(line),
  } = options;
  const router = express.Router();
  router.use(requireEngineAuth('files:read'), (req, res, next) => {
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
    if (!mainEngine().isMainSelf()) return res.status(409).json({ error: 'NOT_MAIN_ENGINE' });
    req.serviceLink = link;
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  // One place of the limited ones until the answer is over.
  const limited = run => async (req, res) => {
    let release;
    try {
      release = serve().acquire();
      res.once('close', release);
      await run(req, res);
    } catch (error) { send(res, error); if (release) release(); }
  };

  const sendFile = (res, file, cleanup = () => {}) => {
    res.type('application/octet-stream');
    res.sendFile(file, { dotfiles: 'allow', cacheControl: false }, error => {
      cleanup();
      if (error && !res.headersSent) send(res, new Error('UPDATE_SOURCE_FAILED'));
    });
  };

  router.get('/version', limited(async (req, res) => {
    res.json({ instance_id: instanceId(), ...(await serve().version({ withArchive: req.query.archive === '1' })) });
  }));
  router.get('/bundle', limited(async (req, res) => {
    const made = await serve().bundle(String(req.query.commit || ''), String(req.query.base || ''));
    log(`[update-source] a bundle of ${String(req.query.commit).slice(0, 8)} (${made.size} bytes) for ${req.serviceLink.name || req.serviceLink.id}`);
    sendFile(res, made.file, made.cleanup);
  }));
  router.get('/archive', limited(async (req, res) => {
    const made = await serve().archive(String(req.query.commit || ''));
    log(`[update-source] an archive of ${String(req.query.commit).slice(0, 8)} (${made.size} bytes) for ${req.serviceLink.name || req.serviceLink.id}`);
    sendFile(res, made.file, made.cleanup);
  }));

  const asset = async req => {
    const found = await store().info(req.params.version, req.params.name);
    if (!found) throw Object.assign(new Error('RELEASE_ASSET_NOT_FOUND'), { statusCode: 404 });
    return found;
  };
  router.get('/assets/:version/:name/info', limited(async (req, res) => {
    const { version, name, size, sha256 } = await asset(req);
    res.json({ version, name, size, sha256 });
  }));
  router.get('/assets/:version/:name', limited(async (req, res) => {
    const found = await asset(req);
    res.set('X-Content-Sha256', found.sha256);
    if (!req.headers.range) log(`[update-source] ${found.name} of ${found.version} (${found.size} bytes) for ${req.serviceLink.name || req.serviceLink.id}`);
    sendFile(res, found.file);
  }));
  // A held archive is named by its SHA-256, so the name is all that is asked; the asking engine checks the bytes.
  const browserArchive = req => {
    const missing = Object.assign(new Error('BROWSER_APP_ARCHIVE_NOT_FOUND'), { statusCode: 404 });
    const file = archiveFile(dataRoot(), req.params.sha256);
    let stat = null;
    try { stat = file && fs.lstatSync(file); } catch { /* not held */ }
    if (!stat || !stat.isFile()) throw missing;
    return { file, sha256: req.params.sha256, size: stat.size };
  };
  router.get('/browser-app/:sha256/info', limited(async (req, res) => {
    const { sha256, size } = browserArchive(req);
    res.json({ sha256, size });
  }));
  router.get('/browser-app/:sha256', limited(async (req, res) => {
    const found = browserArchive(req);
    res.set('X-Content-Sha256', found.sha256);
    if (!req.headers.range) log(`[update-source] a browser app source archive (${found.size} bytes) for ${req.serviceLink.name || req.serviceLink.id}`);
    sendFile(res, found.file);
  }));
  router.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
  return router;
}

function createUpdateSourceSettingsRouter({
  source = () => require('../services/update-source').createUpdateSource({ db: require('../db') }),
  background = () => require('../services/update-manager').background,
} = {}) {
  const router = express.Router();
  // "Download updates in the background" (services/update-prepare.js).
  router.get('/update-background', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(background().view()); } catch (error) { send(res, error); }
  });
  router.put('/update-background', express.json({ limit: '1kb' }), async (req, res) => {
    if (typeof (req.body && req.body.enabled) !== 'boolean') return res.status(400).json({ error: 'VALIDATION_FAILED' });
    try { res.set('Cache-Control', 'no-store').json(await background().set(req.body.enabled)); } catch (error) { send(res, error); }
  });
  router.get('/update-source', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(view(await source().resolve())); } catch (error) { send(res, error); }
  });
  router.put('/update-source', express.json({ limit: '1kb' }), async (req, res) => {
    try {
      const used = source();
      used.setSetting(req.body && req.body.source);
      res.set('Cache-Control', 'no-store').json(view(await used.resolve()));
    } catch (error) { send(res, error); }
  });
  return router;
}

module.exports = { createEngineUpdateSourceRouter, createUpdateSourceSettingsRouter };
