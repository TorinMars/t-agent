'use strict';
// The routes of the Android app's rule sets ("Rule files" in docs/design/android-skip-ads.md), mounted at /api/android-app/skip-rules behind the login (the
// session of the page, or the cookie of the Android app, like GET /api/system/android-app). The rules are edited in the Android app (Settings › Skip ads; the
// page's card left the page); every route stays for that app, which has no PATCH, so each PATCH also answers POST. Errors are JSON { error, message, errors? }.
//   GET    /                      the merged rules for the phone (a rule file of our format with `builtin`, `off_apps` and `stamp`) and the page's view
//                                 (`sets`, `limits`); `?summary=1` leaves the rules out
//   POST   /import                { url } | { content, file_name? } | { content, converted: { url?, summary? }, file_name? } -> the new set
//   POST   /convert               { url } | { content, file_name? } -> { rules, summary }; stores nothing
//   PATCH  /sets/:id              { enabled?, name? } (POST too)
//   DELETE /sets/:id
//   POST   /sets/:id/refresh      fetch an address set again
//   GET    /sets/:id/export       the set as a rule file (download)
//   PATCH  /builtin               { enabled }: the built-in rules (POST too)
//   PATCH  /off-apps              { add?: [package], remove?: [package] } (POST too: the Android app has no PATCH)
const express = require('express');
const { SkipRulesError } = require('../services/android-skip-rules');

const JSON_LIMIT = '3mb'; // a file of 1 MB, wrapped in JSON text
const defaultRules = () => require('../services/android-skip-rules').getAndroidSkipRules();

function sendError(res, error) {
  const known = error instanceof SkipRulesError;
  if (!known) console.warn(`Skip rules: ${error && error.message}`);
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({
    error: known ? error.code : 'SKIP_RULES_FAILED', message: known ? error.message : 'The request failed', ...(known && error.errors ? { errors: error.errors } : {}),
  });
}

function createAndroidSkipRulesRouter({ rules = defaultRules } = {}) {
  const router = express.Router();
  router.use(express.json({ limit: JSON_LIMIT }));
  const service = () => rules();
  const respond = (res, work) => {
    Promise.resolve().then(work).then(value => res.set('Cache-Control', 'no-store').json(value)).catch(error => sendError(res, error));
  };
  const bad = message => new SkipRulesError('SKIP_RULES_INVALID_REQUEST', message, 400);
  const text = value => (typeof value === 'string' ? value : null);
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  router.get('/', (req, res) => respond(res, () => {
    const view = service().view();
    if (req.query.summary === '1') return view;
    return { ...service().bundle(), sets: view.sets, limits: view.limits };
  }));
  router.post('/import', (req, res) => respond(res, async () => {
    const input = body(req);
    if (text(input.url) !== null) return { set: await service().importUrl(input.url) };
    if (text(input.content) === null) throw bad('Send { url } or { content }');
    const fileName = text(input.file_name) || '';
    if (input.converted && typeof input.converted === 'object') {
      return { set: service().importConverted(input.content, { url: text(input.converted.url) || '', fileName, summary: input.converted.summary }) };
    }
    return { set: service().importFile(input.content, { fileName }) };
  }));
  router.post('/convert', (req, res) => respond(res, async () => {
    const input = body(req);
    if (text(input.url) !== null) return service().convert({ url: input.url });
    if (text(input.content) === null) throw bad('Send { url } or { content }');
    return service().convert({ text: input.content, fileName: text(input.file_name) || '' });
  }));
  // POST does the same as PATCH: the Android app's HttpURLConnection has no PATCH (the app edits the rules itself: Settings › Skip ads).
  router.route('/builtin').patch((req, res) => respond(res, () => service().patchBuiltin(body(req)))).post((req, res) => respond(res, () => service().patchBuiltin(body(req))));
  router.route('/off-apps').patch((req, res) => respond(res, () => service().patchOffApps(body(req)))).post((req, res) => respond(res, () => service().patchOffApps(body(req))));
  const patchSet = (req, res) => respond(res, () => ({ set: service().patch(req.params.id, body(req)) }));
  router.route('/sets/:id').patch(patchSet).post(patchSet);
  router.delete('/sets/:id', (req, res) => respond(res, () => service().remove(req.params.id)));
  router.post('/sets/:id/refresh', (req, res) => respond(res, async () => ({ set: await service().refresh(req.params.id) })));
  router.get('/sets/:id/export', (req, res) => {
    try {
      const file = service().exportSet(req.params.id);
      res.set('Cache-Control', 'no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Type', 'application/json; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="t-agent-skip-rules.json"');
      res.send(`${JSON.stringify(file, null, 2)}\n`);
    } catch (error) { sendError(res, error); }
  });
  router.use((error, req, res, next) => { // a body the JSON parser refused
    if (error && error.type) return sendError(res, bad(error.type === 'entity.too.large' ? 'The request is too large' : 'Invalid JSON body'));
    return next(error);
  });
  return router;
}

module.exports = { createAndroidSkipRulesRouter };
