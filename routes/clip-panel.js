'use strict';
// The routes of the clipboard history panel of the Mac, mounted by routes/attention-widget.js at /api/attention/widget/history behind the desktop
// window's credential ("The API of the panel" in docs/design/shared-clipboard.md; services/clip-panel.js). Errors are { error, message }.
const express = require('express');
const { ClipboardError } = require('../services/clipboard-store');

const ENTRY_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SEQ = /^(0|[1-9]\d{0,15})$/;
// The errors of the Undo record (services/undo-deletes.js): their code is the message.
const UNDO_ERRORS = { DELETE_NOT_UNDOABLE: 'This entry cannot be restored', UNDO_EXPIRED: 'The time to restore it has passed', INVALID_UNDO_REF: 'This is not an entry' };

function createClipPanelRouter({ panel, maxWaitS }) {
  const router = express.Router();
  const json = express.json({ limit: '4kb' });
  const handle = work => (req, res) => Promise.resolve().then(() => work(req, res)).then(value => { if (value !== undefined && !res.destroyed) res.json(value); }).catch(error => {
    const known = error instanceof ClipboardError;
    const undo = !known && error && UNDO_ERRORS[error.message];
    if (known) return res.status(error.statusCode).json({ error: error.code, message: error.message });
    if (undo) return res.status(error.statusCode).json({ error: error.message, message: undo });
    console.error(`Clipboard panel: ${error && error.message}`);
    return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'The request failed' });
  });
  const invalid = message => new ClipboardError('VALIDATION_FAILED', message);
  const withId = work => (req, res) => {
    if (!ENTRY_ID.test(req.params.id)) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such entry', 404);
    return work(req.params.id, req, res);
  };

  router.get('/', handle(req => panel().list(req.query)));
  router.get('/changes', handle((req, res) => {
    const { after, current } = req.query;
    if (after !== undefined && (typeof after !== 'string' || !SEQ.test(after))) throw invalid('after must be a whole number of at least 0');
    const wait = Math.min(maxWaitS, Math.max(0, Number(req.query.wait) || 0));
    return panel().next({ after: after === undefined ? undefined : Number(after), current: typeof current === 'string' ? current : '' }, wait * 1000, gone => res.on('close', gone));
  }));
  router.get('/entries/:id', handle(withId(id => panel().entry(id))));
  router.get('/entries/:id/image', handle(withId((id, req, res) => {
    const { mime, bytes } = panel().image(id);
    res.set('X-Content-Type-Options', 'nosniff').type(mime).send(bytes);
  })));
  router.post('/entries/:id/copy', handle(withId(id => panel().copy(id))));
  router.put('/entries/:id/pin', json, handle(withId((id, req) => panel().pin(id, req.body ? req.body.pinned : undefined))));
  router.delete('/entries/:id', handle(withId(id => panel().remove(id))));
  router.post('/entries/:id/restore', handle(withId(id => panel().restore(id))));
  // Only the unpinned entries: the panel never removes pins, and a call without `keep` removes nothing.
  router.delete('/', handle(req => {
    if (req.query.keep !== 'pins') throw invalid('keep must be pins');
    return panel().clearUnpinned();
  }));
  return router;
}

module.exports = { createClipPanelRouter };
