'use strict';
// The relay of `tcli phrases` (scripts/tcli-phrases.js; "Quick phrases" in docs/design/claude-chat-composer.md and "tcli phrases" in docs/design/tcli.md):
// an agent session reads and changes the person's quick phrases of the chat view, which are part of the shared page state (services/page-state.js), so
// every device and linked engine gets them. It works on phrases only.
//  - GET  /api/tcli/phrases/list                                   -> { phrases: [{ id, text, scope: 'all' | 'task', task, here, order }] }
//  - POST /api/tcli/phrases/add { text, here? }                    -> { phrase }
//  - POST /api/tcli/phrases/edit { id, text?, here?, all? }        -> { phrase }
//  - POST /api/tcli/phrases/rm { id }                              -> { removed, id }
//  - POST /api/tcli/phrases/move { id, where: up|down|top|bottom|<position> } -> { phrase }
// The credential is the terminal's hook token (lib/terminal-relay-auth.js), taken only from this machine; a request without the X-T-Agent-* headers is
// passed on untouched. `here` is the calling session's task (this engine's instance id and the task id of the verified token, never of the body).
// Errors are JSON { error, message }. A phrase's text is never logged.
const crypto = require('crypto');
const express = require('express');
const merge = require('../services/page-state-merge');
const { phraseOrder, sameScope, sortPhrases } = require('../public/js/page-state');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

class PhraseError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.code = code; this.statusCode = statusCode; }
}

const MESSAGES = {
  PHRASE_LIMIT: `There are already ${merge.PHRASE_MAX} quick phrases; remove one first`,
  INVALID_PAGE_STATE: `A phrase is 1 to ${merge.PHRASE_TEXT_MAX} characters`,
};
function sendError(res, error) {
  const known = error instanceof PhraseError || MESSAGES[error && error.message];
  const status = known ? error.statusCode || 400 : 500;
  res.status(status).set('Cache-Control', 'no-store').json({
    error: known ? error.code || error.message : 'INTERNAL', message: error instanceof PhraseError ? error.message : MESSAGES[error && error.message] || 'The request failed',
  });
}

function createPhraseRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  service = () => require('../services/page-state').getPageState(),
  owner = () => require('../services/single-user').ensureSingleUser().login,
  instance = () => require('../services/engine-identity').getEngineIdentity().engine_id,
  grants = undefined,
} = {}) {
  const router = express.Router();

  router.use('/phrases', (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'phrases', scope: null, what: 'tcli phrases', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.tcliTerminal = { task_id: checked.task.id };
    next();
  });

  const list = () => service().read(owner()).phrases || [];
  const shown = (phrase, taskId) => ({
    id: phrase.id, text: phrase.text, scope: phrase.task ? 'task' : 'all', task: phrase.task || null,
    here: phrase.task ? phrase.instance === instance() && phrase.task === String(taskId) : false, order: phrase.order,
  });
  const scopeOf = (here, taskId) => (here ? { instance: instance(), task: String(taskId) } : { instance: '', task: '' });
  const find = (all, id) => {
    const hit = all.find(phrase => phrase.id === id);
    if (!hit) throw new PhraseError('PHRASE_NOT_FOUND', `No phrase ${String(id).slice(0, 40)}`, 404);
    return hit;
  };
  const textOf = value => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text || [...text].length > merge.PHRASE_TEXT_MAX) throw new PhraseError('INVALID_PHRASE', MESSAGES.INVALID_PAGE_STATE);
    return text;
  };
  const save = (change, taskId) => {
    service().change(owner(), { phrases: [change] });
    return change.gone ? null : shown(change, taskId);
  };

  const routes = express.Router();
  routes.use(express.json({ limit: '16kb' }));
  const answer = run => (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(run(req, req.tcliTerminal.task_id)); }
    catch (error) { if (!req.complete) res.set('Connection', 'close'); sendError(res, error); }
  };
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  routes.get('/list', answer((req, taskId) => ({ phrases: sortPhrases(list()).map(phrase => shown(phrase, taskId)) })));
  routes.post('/add', answer((req, taskId) => {
    const b = body(req);
    const text = textOf(b.text);
    const all = list();
    if (all.length >= merge.PHRASE_MAX) throw new PhraseError('PHRASE_LIMIT', MESSAGES.PHRASE_LIMIT);
    const scope = scopeOf(b.here === true, taskId);
    const same = all.find(phrase => phrase.text === text && sameScope(phrase, scope));
    if (same) return { phrase: shown(same, taskId), existed: true };
    const order = all.reduce((most, phrase) => Math.max(most, phrase.order), 0) + 1;
    return { phrase: save({ id: `p-${crypto.randomBytes(5).toString('hex')}`, text, ...scope, order }, taskId) };
  }));
  routes.post('/edit', answer((req, taskId) => {
    const b = body(req);
    const phrase = find(list(), b.id);
    if (b.here === true && b.all === true) throw new PhraseError('INVALID_PHRASE', 'Give --here or --all, not both');
    const scope = b.here === true || b.all === true ? scopeOf(b.here === true, taskId) : { instance: phrase.instance, task: phrase.task };
    const text = b.text === undefined ? phrase.text : textOf(b.text);
    return { phrase: save({ id: phrase.id, text, ...scope, order: phrase.order }, taskId) };
  }));
  routes.post('/rm', answer(req => {
    const phrase = find(list(), body(req).id);
    save({ id: phrase.id, gone: true });
    return { removed: true, id: phrase.id };
  }));
  routes.post('/move', answer((req, taskId) => {
    const b = body(req);
    const all = list();
    const phrase = find(all, b.id);
    const where = String(b.where || '');
    if (!/^(up|down|top|bottom|[1-9]\d{0,2})$/.test(where)) throw new PhraseError('INVALID_PHRASE', 'Move where: up, down, top, bottom or a position');
    const order = phraseOrder(all, phrase.id, where);
    if (order === null) return { phrase: shown(phrase, taskId), moved: false };
    return { phrase: save({ id: phrase.id, text: phrase.text, instance: phrase.instance, task: phrase.task, order }, taskId), moved: true };
  }));
  routes.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such phrases route; update tcli or T-Agent' }));
  routes.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error && error.type) return res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'INVALID_PHRASE', message: 'Invalid JSON body' });
    return sendError(res, error);
  });
  router.use('/phrases', routes);
  return router;
}

module.exports = { createPhraseRelayRouter };
