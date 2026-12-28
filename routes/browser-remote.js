// The routes of "another computer's browser" under /v1/browser-remote ("Another computer's browser" in docs/design/browser-app-remote.md). Link
// tokens only: who is calling is the service link of the token (its instance id and name), never a value of the body.
//  The browser computer (the one with T-Agent Browser; services/browser-bridge.js runs the command):
//   GET  /info                       { exists, allowed, browsers? }: with the switch off only whether there is a browser
//   POST /cmd                        { method, params, timeout_ms, session: { task_id, terminal_id, grant_id?, name, task_title, agent } }
//   GET  /cmd/:wait_id?wait_ms=&task_id=&terminal_id=
//        both answer { done: true, result } or { done: false, pending: { wait_id, approval }, request? } (the person is asked), or an error
//   GET  /approvals/:id              { state, outcome, scope, by } of a question of a session of the calling computer
//   POST /approvals/:id/answer       { answer }
//   POST /ended                      { what: 'turn' | 'terminal', task_id, terminal_id }: the tab care
//  The session computer:
//   POST /interrupt                  { task_id, terminal_id }: "Interrupt the session" pressed in the other computer's browser
// Params, results and page content are never logged.
const express = require('express');
const rules = require('../lib/browser-remote-rules');
const { createBrowserWaits } = require('../lib/browser-waits');

const TASK = /^\d{1,12}$/;
const TERMINAL = /^[a-zA-Z0-9_-]{1,64}$/;
const GRANT = /^g_[0-9a-f]{16}$/;
const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const fail = (code, message, status) => Object.assign(new Error(message), { code, status });

function sendError(res, error) {
  const status = Number.isInteger(error && error.status) ? error.status : 500;
  const code = error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(error.code) ? error.code : 'INTERNAL_ERROR';
  res.status(status).set('Cache-Control', 'no-store').json({ error: code, message: code === 'INTERNAL_ERROR' ? 'Internal error' : String(error.message) });
}

function createBrowserRemoteEngineRouter({
  bridge = () => require('../services/browser-bridge').getBrowserBridge(),
  access = () => require('../services/browser-remote-access').getBrowserRemoteAccess(),
  approvals = () => require('../services/browser-approvals').getBrowserApprovals(),
  client = () => require('../services/browser-remote-client').getBrowserRemoteClient(),
  terminal = () => require('./terminal'),
  serviceLinks = () => require('../services/service-links').getServiceLinks(),
  requireEngineAuth = require('../middleware/engine-auth'),
  log = message => console.log(message),
} = {}) {
  const router = express.Router();
  const waits = createBrowserWaits();

  // Before any body is read.
  router.use(requireEngineAuth('terminal:execute'), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY', message: 'Only a linked computer can use this' });
    if (typeof link.peer_instance_id !== 'string' || !/^[^|\s]{1,64}$/.test(link.peer_instance_id)) {
      return res.status(409).json({ error: 'REMOTE_UNKNOWN_COMPUTER', message: 'This link does not say which computer it is; unlink and link the two computers again' });
    }
    req.computer = { instance_id: link.peer_instance_id, name: cleanText(link.name, 40) || 'a linked computer' };
    return next();
  });
  const json = limit => express.json({ limit });
  const appBrowsers = () => (bridge().status().browsers || []).filter(browser => browser.kind === 'app');
  const notAllowed = () => fail('REMOTE_NOT_ALLOWED', rules.notAllowedMessage(bridge().engineInfo() ? bridge().engineInfo().name : 'The browser computer'), 403);
  const allowedOnly = (req, res, next) => (access().enabled() ? next() : sendError(res, notAllowed()));

  router.get('/info', (req, res) => {
    const browsers = appBrowsers();
    if (!browsers.length) return res.json({ exists: false, allowed: false });
    if (!access().enabled()) return res.json({ exists: true, allowed: false });
    return res.json({
      exists: true, allowed: true,
      browsers: browsers.map(browser => ({ browser_id: browser.browser_id, name: browser.name, version: browser.version, online: browser.online })),
    });
  });

  // The session of a call: the ids it names, inside the calling computer's space.
  function sessionOf(body) {
    const given = isPlainObject(body) ? body : {};
    const task = String(given.task_id);
    const terminalId = String(given.terminal_id);
    if (!TASK.test(task) || !TERMINAL.test(terminalId) || (given.grant_id !== undefined && !GRANT.test(String(given.grant_id)))) throw fail('BAD_PARAMS', 'session needs a task_id and a terminal_id', 400);
    return {
      task_id: task, terminal_id: terminalId, ...(given.grant_id !== undefined ? { grant_id: String(given.grant_id) } : {}),
      labels: { name: cleanText(given.name, 60), task_title: cleanText(given.task_title, 80), agent: given.agent === 'claude' ? 'claude' : null },
    };
  }
  const ownerOf = (computer, session) => `${computer.instance_id}|${session.task_id}|${session.terminal_id}`;
  const pendingAnswer = wait => {
    const pending = waits.pendingOf(wait);
    let request = null;
    if (pending.approval) {
      const found = approvals().get(pending.approval.id);
      if (found && found.state === 'open') request = found.request;
    }
    return { done: false, pending, ...(request ? { request } : {}) };
  };

  router.post('/cmd', allowedOnly, json('8mb'), (req, res) => {
    const body = req.body || {};
    let session;
    try { session = sessionOf(body.session); } catch (error) { return sendError(res, error); }
    const params = body.params === undefined ? {} : body.params;
    const word = rules.unsupportedWord(body.method, isPlainObject(params) ? params : {});
    const here = bridge().engineInfo();
    if (word) return sendError(res, fail('REMOTE_UNSUPPORTED', rules.unsupportedMessage(word, here ? here.name : 'the browser computer'), 400));
    const timeoutMs = Number.isFinite(body.timeout_ms) ? body.timeout_ms : undefined;
    const context = {
      task_id: session.task_id, terminal_id: session.terminal_id, ...(session.grant_id ? { grant_id: session.grant_id } : {}),
      remote: { instance_id: req.computer.instance_id, name: req.computer.name, labels: session.labels },
    };
    access().noteUse({ computer: req.computer.name, session: session.labels.name || session.terminal_id });
    log(`[browser-remote] ${String(body.method)} from ${req.computer.name}, session ${session.task_id}:${session.terminal_id}`);
    const owner = ownerOf(req.computer, session);
    let answered = false;
    let wait = null;
    const promise = bridge().command(body.method, params, {
      timeoutMs, context,
      onHeld: held => {
        if (wait) { waits.setHeld(wait, held); return; }
        if (answered) return;
        wait = waits.add(owner, promise, held);
        if (!wait) return;
        answered = true;
        res.json(pendingAnswer(wait));
      },
      onResumed: () => { if (wait) waits.setHeld(wait, null); },
    });
    promise.then(result => { if (!answered) { answered = true; res.json({ done: true, result }); } }, error => { if (!answered) { answered = true; sendError(res, error); } });
    return undefined;
  });

  router.get('/cmd/:waitId', allowedOnly, async (req, res) => {
    const waitMs = /^\d{1,5}$/.test(String(req.query.wait_ms)) ? Math.min(Number(req.query.wait_ms), 30_000) : 25_000;
    const wait = waits.get(req.params.waitId, `${req.computer.instance_id}|${req.query.task_id}|${req.query.terminal_id}`);
    if (!wait) return sendError(res, fail('WAIT_NOT_FOUND', 'There is no such waiting command of this session', 404));
    const done = await waits.settled(wait, waitMs);
    if (!done) return res.json(pendingAnswer(wait));
    if (wait.ok) return res.json({ done: true, result: wait.result });
    return sendError(res, wait.error);
  });

  // How a question of the calling computer's session stands: for one answered in the browser here.
  router.get('/approvals/:id', allowedOnly, (req, res) => {
    if (approvals().remoteOwner(req.params.id) !== req.computer.instance_id) return sendError(res, fail('APPROVAL_NOT_FOUND', 'There is no such request', 404));
    const found = approvals().get(req.params.id);
    return res.json({ state: found.state, outcome: found.outcome, scope: found.scope, by: found.by });
  });

  router.post('/approvals/:id/answer', allowedOnly, json('16kb'), async (req, res) => {
    try {
      if (approvals().remoteOwner(req.params.id) !== req.computer.instance_id) throw fail('APPROVAL_NOT_FOUND', 'There is no such request', 404);
      res.json(await approvals().answer(req.params.id, String((req.body || {}).answer)));
    } catch (error) { sendError(res, error); }
  });

  // Accepted whether or not the switch is on (it only closes tabs sooner), and says nothing.
  router.post('/ended', json('4kb'), (req, res) => {
    try {
      const session = sessionOf(req.body);
      const context = { task_id: session.task_id, terminal_id: session.terminal_id, remote: { instance_id: req.computer.instance_id } };
      if (req.body.what === 'terminal') bridge().terminalEnded(context);
      else bridge().turnEnded(context);
      res.json({ ok: true });
    } catch (error) { sendError(res, error); }
  });

  router.post('/interrupt', json('4kb'), (req, res) => {
    try {
      const { task_id: task, terminal_id: terminalId } = sessionOf(req.body);
      // Only a session that used that computer's browser.
      if (!client().usedBy(req.computer.instance_id, task, terminalId) || !terminal().interruptTerminal(Number(task), terminalId)) {
        throw fail('SESSION_NOT_FOUND', 'The session is gone; nothing to interrupt', 404);
      }
      log(`[browser-remote] session ${task}:${terminalId} interrupted from ${req.computer.name}`);
      res.json({ interrupted: true });
    } catch (error) { sendError(res, error); }
  });

  router.use((error, req, res, next) => {
    if (error && error.type) return res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'BAD_PARAMS', message: 'The request body is too large or not JSON' });
    return next(error);
  });
  return router;
}

module.exports = { createBrowserRemoteEngineRouter };
