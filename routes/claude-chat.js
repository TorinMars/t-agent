// The API of Claude chat sessions ("HTTP API" in docs/design/claude-chat.md): /api/tasks/:id/terminals/:tid/chat/... on this machine and
// /v1/tasks/:id/terminals/:tid/chat/... on an Engine (token auth, the token's owner), with the same handlers. The page server forwards a linked
// engine's calls (routes/remote-servers.js). The work is done by services/claude-chat.js; the routes only check access and shape the answer.
const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/auth');

const HEARTBEAT_MS = 20000;
const MAX_UNSENT = 32 * 1024 * 1024;
// Ten images of 5 MiB each, as base64, and the text.
const MESSAGE_BODY_LIMIT = '72mb';

function createClaudeChatRouter({ service = null, terminal = null, authenticate = requireAuth, ownerOf = req => req.session.user.login } = {}) {
  const sessions = () => terminal || require('./terminal');
  const host = () => service || sessions().chats();
  const router = express.Router({ mergeParams: true });
  router.use(authenticate);

  const sendError = (res, error) => {
    const code = /^[A-Z0-9_]+$/.test(String(error && error.message)) ? error.message : 'CHAT_FAILED';
    if (!error.statusCode) console.warn(`[claude-chat] ${error && error.stack ? error.stack : error}`);
    res.status(error.statusCode || 500).json({ error: code, ...(error.detail ? { message: error.detail } : {}) });
  };
  // The task of the caller and a chat session of it; else the error.
  const target = req => {
    const task = db.prepare('SELECT id, archived_at FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerOf(req));
    if (!task) throw Object.assign(new Error('TASK_NOT_FOUND'), { statusCode: 404 });
    const terminalId = sessions().assertTerminal(task.id, req.params.tid);
    if (!sessions().isChatRow(task.id, terminalId)) throw Object.assign(new Error('CHAT_NOT_CHAT'), { statusCode: 409 });
    return { task, terminalId };
  };
  const handle = (run, status = 200) => async (req, res) => {
    try {
      const { task, terminalId } = target(req);
      res.status(status).set('Cache-Control', 'no-store').json(await run(task.id, terminalId, req));
    } catch (error) { sendError(res, error); }
  };
  const small = express.json({ limit: '1mb' });

  router.get('/', handle((taskId, id) => host().snapshot(taskId, id)));
  router.get('/history', handle((taskId, id, req) => host().history(taskId, id, { before: typeof req.query.before === 'string' && req.query.before ? req.query.before : null, limit: req.query.limit })));
  router.post('/messages', express.json({ limit: MESSAGE_BODY_LIMIT }), handle((taskId, id, req) => host().submit(taskId, id, req.body || {}, 'page'), 202));
  router.delete('/queue/:messageId', handle((taskId, id, req) => host().takeBack(taskId, id, req.params.messageId)));
  router.post('/interrupt', handle((taskId, id) => host().interrupt(taskId, id)));
  router.post('/requests/:requestId', small, handle((taskId, id, req) => host().answer(taskId, id, req.params.requestId, req.body || {})));
  router.post('/settings', small, handle((taskId, id, req) => host().settings(taskId, id, req.body || {})));
  router.post('/presence', small, handle((taskId, id, req) => {
    const body = req.body || {};
    if (typeof body.visible !== 'boolean') throw Object.assign(new Error('INVALID_PRESENCE'), { statusCode: 400 });
    const client = typeof body.client === 'string' && body.client ? body.client : req.sessionID || (req.engineAuth && req.engineAuth.tokenId) || 'page';
    sessions().reportChatPresence(taskId, id, String(client).slice(0, 80), body.visible);
    return { ok: true };
  }));

  // Server-Sent Events: each event's data is one JSON object with `seq` and `type`; `: ping` every 20 s.
  router.get('/events', (req, res) => {
    let unsubscribe = null;
    let heartbeat = null;
    let ended = false;
    const finish = () => {
      if (ended) return;
      ended = true;
      clearInterval(heartbeat);
      if (unsubscribe) unsubscribe();
      if (!res.writableEnded) res.end();
    };
    const write = text => {
      if (ended || res.writableEnded) return;
      // A reader that does not read is dropped; it comes back with its cursor.
      if (res.writableLength > MAX_UNSENT) { finish(); res.destroy(); return; }
      res.write(`data: ${text}\n\n`);
    };
    try {
      const { task, terminalId } = target(req);
      const stream = host().subscribe(task.id, terminalId, req.query.after, write, finish);
      unsubscribe = stream.unsubscribe;
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      for (const text of stream.replay) write(text);
    } catch (error) {
      return sendError(res, error);
    }
    heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    heartbeat.unref?.();
    res.on('close', finish);
  });

  return router;
}

module.exports = { createClaudeChatRouter };
