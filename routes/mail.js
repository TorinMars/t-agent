'use strict';
// The mail reader's HTTP API ("Routes" in docs/design/mail.md). One router, mounted three times over the same backend (services/mail-home.js):
// - /api/mail for the page, after the session, access and login gates and the same-origin rule for mutations (`agent` off: it also manages the accounts);
// - /api/tcli/mail for `tcli mail` (routes/tcli-mail.js), after the terminal credential check: `agent` on, which leaves out everything that adds, changes or
//   removes an account or the switch, and the move back that only the page's Undo uses; an agent can read, search, mark and archive and never sees a code;
// - /mail in the second copy of the page's routers (`trustForwarded`: the request comes from another engine's page or relay through the main engine's home
//   route, services/personal-home.js; /import hands accounts over).
// Errors are { error: CODE, message }; the answers never hold a password (an account has `password: { set: true }`).
//   GET    /presets                          -> { presets, unsupported }
//   GET    /status                           -> { enabled, accounts, where }
//   PUT    /enabled                  (page)  { enabled } -> { enabled }
//   GET    /accounts                         -> { enabled, accounts, where }
//   POST   /accounts                 (page)  { preset, address, password, label?, host?, port?, security?, username? } -> 201 { account, test }
//   PATCH  /accounts/:id             (page)  { label?, password?, host?, port?, security?, username?, preset? } -> { account, test }
//   DELETE /accounts/:id             (page)  -> 204
//   GET    /folders?account=                 -> { account, folders: [{ path, name, kind, messages?, unseen? }] }
//   GET    /messages?account=&folder=&limit=&cursor=&unread=1&q=&from=&to=&subject=&since=&before=
//                                            -> { messages: [summary], nextCursor, errors, unread? } (unread: the folder's count, with the first page)  (no account: the inbox of every account, merged)
//   GET    /messages/:id                     -> the message (text, sanitized html, attachments)
//   GET    /messages/:id/attachments/:name   the attachment (a name or its number), as a download
//   POST   /messages/mark-all        (page)  { account?, folder?, q?, from?, to?, subject?, since?, before? } -> { ids, limit, capped, errors }
//   POST   /messages/mark-many       (page)  { ids, read } -> { ids, errors }   (the Undo of mark-all)
//   POST   /messages/:id/mark                { read: boolean } -> { id, unread }
//   POST   /messages/:id/archive             -> { id, folder, from, archived }
//   POST   /messages/:id/unarchive   (page)  { folder? } -> { id, folder, from, archived: false }   (the Undo of an archive)
const express = require('express');
const { VIA_ATTACHMENT_BYTES } = require('../services/mail-home');

const BODY_LIMIT = '256kb';
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function sendError(res, status, code, message, extra = {}) {
  return res.status(status).set('Cache-Control', 'no-store').json({ ...extra, error: code, message });
}
const fileName = name => String(name || 'attachment').replace(/[\r\n"\\/\u0000-\u001f]+/g, '_').slice(0, 200) || 'attachment';
const asciiName = name => fileName(name).replace(/[^\x20-\x7e]/g, '_');

// options: backend / getBackend (the backend of services/mail-home.js, or a function that gives it); agent (the relay: no account management);
// trustForwarded (the main engine's copy for other engines); authenticate (a middleware the relay's gate has done already: none here).
function createMailRouter({ backend, getBackend, agent = false, trustForwarded = false, authenticate = null } = {}) {
  if (!backend && !getBackend) throw new Error('createMailRouter needs the backend');
  const store = () => backend || getBackend();
  const router = express.Router();
  if (authenticate) router.use(authenticate);
  const json = express.json({ limit: BODY_LIMIT });
  const parseBody = (req, res, next) => {
    if (req.body !== undefined && req._body) return next();
    if (req.is('application/json') === false) return sendError(res, 400, 'MAIL_INVALID', 'The request is not valid JSON');
    return json(req, res, error => (error ? sendError(res, 400, 'MAIL_INVALID', 'The request is not valid JSON') : next()));
  };
  const pageOnly = (req, res, next) => (agent ? sendError(res, 403, 'MAIL_PAGE_ONLY', 'Managing mail accounts is done in the T-Agent page: Settings, Apps and plugins, Mail') : next());

  const wrap = handler => async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) && Number.isInteger(error.statusCode)) {
        return sendError(res, error.statusCode, error.code, error.message, error.extra || {});
      }
      // Only the kind of failure: an error message could carry an address or a code.
      console.error(`Mail: a request failed (${error && (error.code || error.name)})`);
      return sendError(res, 500, 'MAIL_SERVER_ERROR', 'The mail request failed');
    }
    return undefined;
  };
  const reply = (res, value, status = 200) => res.status(status).set('Cache-Control', 'no-store').json(value);
  const textOf = value => (typeof value === 'string' ? value : undefined);

  router.get('/presets', wrap(async (req, res) => { reply(res, store().presetList()); }));
  router.get('/status', wrap(async (req, res) => { reply(res, await store().status()); }));
  router.get('/accounts', wrap(async (req, res) => { reply(res, await store().status()); }));
  router.put('/enabled', pageOnly, parseBody, wrap(async (req, res) => {
    reply(res, await store().setEnabled(isObject(req.body) ? req.body.enabled : undefined));
  }));
  router.post('/accounts', pageOnly, parseBody, wrap(async (req, res) => { reply(res, await store().addAccount(req.body), 201); }));
  router.patch('/accounts/:id', pageOnly, parseBody, wrap(async (req, res) => { reply(res, await store().updateAccount(req.params.id, req.body)); }));
  router.delete('/accounts/:id', pageOnly, wrap(async (req, res) => { await store().removeAccount(req.params.id); res.status(204).end(); }));
  if (trustForwarded) router.post('/import', parseBody, wrap(async (req, res) => { reply(res, await store().importAccounts(isObject(req.body) ? req.body.accounts : null), 201); }));

  router.get('/folders', wrap(async (req, res) => { reply(res, await store().folders({ account: textOf(req.query.account) })); }));
  router.post('/folders', parseBody, wrap(async (req, res) => { reply(res, await store().folders({ account: isObject(req.body) ? textOf(req.body.account) : undefined })); }));
  // The list and the search: the page and the relay use GET with a query; another engine's call to the main engine sends the same fields as a body.
  const listing = input => store().messages(input);
  router.get('/messages', wrap(async (req, res) => { reply(res, await listing(req.query)); }));
  router.post('/messages/list', parseBody, wrap(async (req, res) => { reply(res, await listing(isObject(req.body) ? req.body : {})); }));

  router.get('/messages/:id', wrap(async (req, res) => { reply(res, await store().message(req.params.id)); }));
  router.get('/messages/:id/attachments/:selector/base64', wrap(async (req, res) => {
    await store().attachment(req.params.id, req.params.selector, async file => {
      if (file.size > VIA_ATTACHMENT_BYTES) { file.stream.destroy(); throw Object.assign(new Error('too large'), { code: 'MAIL_ATTACHMENT_TOO_LARGE', statusCode: 413, message: 'This attachment is too large to pass between engines: open the mail on the main engine to download it' }); }
      const chunks = [];
      for await (const chunk of file.stream) chunks.push(chunk);
      const data = Buffer.concat(chunks);
      reply(res, { filename: file.filename, contentType: file.contentType, size: data.length, data: data.toString('base64') });
    });
  }));
  router.get('/messages/:id/attachments/:selector', wrap(async (req, res) => {
    await store().attachment(req.params.id, req.params.selector, async file => {
      res.status(200).set({
        'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${asciiName(file.filename)}"; filename*=UTF-8''${encodeURIComponent(fileName(file.filename))}`,
        'X-Mail-Content-Type': String(file.contentType).slice(0, 100), // no Content-Length: the size of a part is an estimate
      });
      await new Promise((resolve, reject) => {
        file.stream.on('error', reject);
        res.on('close', resolve);
        res.on('finish', resolve);
        file.stream.pipe(res);
      });
    });
  }));
  router.post('/messages/mark-all', pageOnly, parseBody, wrap(async (req, res) => { reply(res, await store().markAll(isObject(req.body) ? req.body : {})); }));
  router.post('/messages/mark-many', pageOnly, parseBody, wrap(async (req, res) => { reply(res, await store().markMany(isObject(req.body) ? req.body.ids : null, isObject(req.body) ? req.body.read : undefined)); }));
  router.post('/messages/:id/mark', parseBody, wrap(async (req, res) => { reply(res, await store().mark(req.params.id, isObject(req.body) ? req.body.read : undefined)); }));
  router.post('/messages/:id/archive', parseBody, wrap(async (req, res) => { reply(res, await store().archive(req.params.id)); }));
  router.post('/messages/:id/unarchive', pageOnly, parseBody, wrap(async (req, res) => { reply(res, await store().unarchive(req.params.id, isObject(req.body) ? textOf(req.body.folder) : undefined)); }));

  return router;
}

module.exports = { createMailRouter, sendError };
