'use strict';
// The relay of the clipboard shims for a program that has no terminal ("Copies and links of a chat session" in docs/design/claude-chat.md): the commands of a
// Claude chat session have no /dev/tty, so the shim sends the copied text here (scripts/clipboard-shims/osc52-lib.sh ta_copy_to_server) and the pages
// that show the session offer it in the copy bar.
//  - POST /api/tcli/clipboard-copy <the text, UTF-8> -> 200 { delivered: true } when a page reads the session; 200 { delivered: false } otherwise
//    (also for a session that is a terminal: its copies go out as OSC 52); 400 { error: 'INVALID_TEXT' }; 413; 429 { error: 'TOO_MANY_COPIES' }.
// The credential is the terminal's hook token (lib/terminal-relay-auth.js), taken only from this machine; server.js mounts it with the other tcli
// relays, before the body parsers, the session and the gates. The text is never logged or stored.
const express = require('express');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
const { createRateLimit } = require('./open-link');

const MAX_BYTES = 65536;
const RATE_MAX = 10;
const RATE_WINDOW_MS = 10_000;

// options: db, verifyToken, isLocal, offer(taskId, terminalId, text) -> { delivered } (routes/terminal.js offerCopy), allow (the rate limit).
function createClipboardCopyRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  offer = (...args) => require('./terminal').offerCopy(...args),
  allow = createRateLimit({ max: RATE_MAX, windowMs: RATE_WINDOW_MS }),
  grants = undefined,
} = {}) {
  const router = express.Router();
  router.use('/clipboard-copy', (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    res.set('Cache-Control', 'no-store');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'clipboard-copy', scope: null, what: 'the clipboard of the page', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.copyTerminal = { taskId: checked.task.id, terminalId: checked.terminalId };
    return next();
  });
  const routes = express.Router();
  routes.post('/', express.raw({ type: () => true, limit: MAX_BYTES }), (req, res) => {
    let text = '';
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)); } catch { text = ''; }
    if (!text) return res.status(400).json({ error: 'INVALID_TEXT', message: 'Send the copied text as UTF-8' });
    const { taskId, terminalId } = req.copyTerminal;
    if (!allow(`${taskId}:${terminalId}`)) return res.status(429).json({ error: 'TOO_MANY_COPIES', message: 'Too many copies from this session; try again in a few seconds' });
    try { return res.json({ delivered: Boolean(offer(taskId, terminalId, text)?.delivered) }); } catch { return res.json({ delivered: false }); }
  });
  routes.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'Use POST /api/tcli/clipboard-copy' }));
  routes.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'The request is too large' });
    return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Internal error' });
  });
  router.use('/clipboard-copy', routes);
  return router;
}

module.exports = { createClipboardCopyRelayRouter, MAX_BYTES, RATE_MAX, RATE_WINDOW_MS };
