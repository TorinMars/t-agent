// The routes of the files a computer keeps ("Files on a computer" in docs/design/upload-local.md):
//   - GET / HEAD /files/<date>/<name>: a signed-in person, or anyone with a valid signature (`?e=&s=`). Before the login gate.
//   - /api/files (the page, behind the login): POST /upload (the raw bytes), GET /links, GET /status, POST /backup.
//   - /v1/uploaded-files (a linked engine, link tokens only): the same for the computer that keeps the files.
// A file is served from the app's own address, so only pictures, PDF, audio and video are shown in the page; everything else is a download.
'use strict';
const express = require('express');
const { attachment } = require('../services/oss-images');
const { isKey, UploadError } = require('../services/file-store');
const { sendNotFound } = require('../lib/login-gate');
const { ENGINE_BASE } = require('../services/uploads');

const INLINE = /^(?:image\/(?:png|jpeg|gif|webp)|application\/pdf|(?:audio|video)\/[a-z0-9.+-]+)$/;
// Chrome does not show a PDF that is sandboxed, so a PDF has every source closed instead (as for the raw PDF of the file viewer).
const PDF_POLICY = "default-src 'none'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'";
const SAFE_POLICY = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox";
const PASSED = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

const originOf = req => `${req.protocol}://${req.get('host')}`;
function securityHeaders(res, type) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': type === 'application/pdf' ? PDF_POLICY : SAFE_POLICY,
    'Cache-Control': 'private, max-age=3600',
    'Referrer-Policy': 'no-referrer',
  });
}
function dispositionFor(type, name) {
  const value = attachment(name);
  return INLINE.test(type) ? value.replace(/^attachment/, 'inline') : value;
}

function sendStored(res, file) {
  const type = INLINE.test(file.type) ? file.type : 'application/octet-stream';
  securityHeaders(res, type);
  res.set({ 'Content-Type': type, 'Content-Disposition': dispositionFor(type, file.name) });
  res.sendFile(file.file, { cacheControl: false, dotfiles: 'allow' }, error => {
    if (error && !res.headersSent) res.status(error.status || 500).end();
  });
}

// The file of the computer that keeps it, passed on. The security headers are set here, not taken from the answer.
async function proxy(uploads, at, req, res, key, access) {
  if (!at.peer || !at.peer.online) return res.status(502).type('text').send('The computer that keeps this file cannot be reached');
  const query = new URLSearchParams(access);
  let response;
  let upstream;
  try {
    const call = uploads.open(at.peer, req.method, `${ENGINE_BASE}/file/${key}?${query}`, req.headers.range ? { Range: req.headers.range } : {}, 20_000);
    upstream = call.upstream;
    upstream.end();
    response = await call.response;
  } catch { return res.status(502).type('text').send('The computer that keeps this file cannot be reached'); }
  if (![200, 206, 304, 416].includes(response.statusCode)) { response.resume(); return sendNotFound(req, res); }
  upstream.setTimeout(IDLE_MS);
  const declared = String(response.headers['content-type'] || '').split(';')[0].trim();
  const type = INLINE.test(declared) ? declared : 'application/octet-stream';
  res.status(response.statusCode);
  securityHeaders(res, type);
  for (const name of PASSED) if (response.headers[name]) res.set(name, response.headers[name]);
  res.set('Content-Type', type);
  const disposition = String(response.headers['content-disposition'] || '');
  res.set('Content-Disposition', disposition && (INLINE.test(type) || disposition.startsWith('attachment')) ? disposition : 'attachment');
  res.on('close', () => upstream.destroy());
  response.on('error', () => res.destroy());
  response.pipe(res);
}
const IDLE_MS = 10 * 60_000;

// GET /files/<date>/<name>. Anything else under /files, and anyone without the right, gets the login gate's 404.
function createFileServeRouter({ uploads, isAuthenticated }) {
  const router = express.Router({ strict: true });
  router.use((req, res, next) => {
    const key = req.path.slice(1);
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !isKey(key)) return sendNotFound(req, res);
    const service = uploads();
    const signedIn = isAuthenticated(req.session);
    const { e, s } = req.query;
    const file = service.store.get(key);
    if (file && (signedIn || service.validSignature(key, e, s))) return sendStored(res, file);
    const at = service.where();
    if (at.self || (!signedIn && !(typeof e === 'string' && typeof s === 'string'))) return sendNotFound(req, res);
    return proxy(service, at, req, res, key, signedIn ? { access: 'session' } : { access: 'link', e, s }).catch(next);
  });
  return router;
}

function errors(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (!req.complete) { res.set('Connection', 'close'); req.resume(); }
  if (error instanceof UploadError || error.statusCode === 409) return res.status(error.statusCode).json({ error: error.message });
  return res.status(500).json({ error: 'The file storage is temporarily unavailable' });
}
const answer = run => async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json(await run(req)); } catch (error) { next(error); }
};

function createFilesApiRouter({ uploads, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') }) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.post('/upload', answer(req => uploads().upload(req, { name: req.query.name, type: req.query.type, origin: originOf(req) })));
  router.get('/links', answer(() => uploads().links()));
  router.get('/status', answer(() => uploads().status()));
  router.post('/backup', answer(() => uploads().backupNow()));
  router.use(errors);
  return router;
}

function createFilesEngineRouter({ uploads, requireEngineAuth = require('../middleware/engine-auth'), serviceLinks = () => require('../services/service-links').getServiceLinks() }) {
  const router = express.Router();
  router.use(requireEngineAuth(), (req, res, next) => {
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
    next();
  });
  // This computer's own store only: a request never goes on to a third one.
  router.post('/', answer(req => {
    let origin;
    try { origin = new URL(String(req.query.origin)); } catch { throw new UploadError('Invalid upload request'); }
    if (!/^https?:$/.test(origin.protocol)) throw new UploadError('Invalid upload request');
    const service = uploads();
    return service.store.save(req, { name: req.query.name, type: req.query.type, declaredLength: Number(req.headers['content-length']) })
      .then(saved => ({ ...service.linkFor(saved.key, origin.origin), image: saved.image }));
  }));
  router.get('/index', answer(() => uploads().index()));
  router.get('/status', answer(() => uploads().localStatus()));
  router.post('/backup', answer(() => {
    const service = uploads();
    if (!service.backup.status().available) throw new UploadError('A backup needs files stored on a computer and a cloud storage service that is set up', 409);
    void service.backup.run();
    return service.localStatus();
  }));
  router.get('/file/:date/:name', (req, res) => {
    const key = `${req.params.date}/${req.params.name}`;
    const service = uploads();
    const allowed = req.query.access === 'session' || (req.query.access === 'link' && service.validSignature(key, req.query.e, req.query.s));
    const file = allowed && service.store.get(key);
    if (!file) return res.status(404).json({ error: 'NOT_FOUND' });
    sendStored(res, file);
  });
  router.use(errors);
  return router;
}

module.exports = { createFileServeRouter, createFilesApiRouter, createFilesEngineRouter, INLINE };
