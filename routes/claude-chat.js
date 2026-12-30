// The API of Claude chat sessions ("HTTP API" in docs/design/claude-chat.md): /api/tasks/:id/terminals/:tid/chat/... on this machine and
// /v1/tasks/:id/terminals/:tid/chat/... on an Engine (token auth, the token's owner), with the same handlers. The page server forwards a linked
// engine's calls (routes/remote-servers.js). The work is done by services/claude-chat.js; the routes only check access and shape the answer.
const express = require('express');
const compression = require('compression');
const db = require('../db');
const requireAuth = require('../middleware/auth');

const HEARTBEAT_MS = 20000;
const MAX_UNSENT = 32 * 1024 * 1024;
// Ten attachments, 30 MiB together (an image at most 5 MiB as base64, lib/chat-attachments.js), as base64, and the text.
const MESSAGE_BODY_LIMIT = '72mb';

function createClaudeChatRouter({ service = null, terminal = null, authenticate = requireAuth, ownerOf = req => req.session.user.login } = {}) {
  const sessions = () => terminal || require('./terminal');
  const host = () => service || sessions().chats();
  const router = express.Router({ mergeParams: true });
  router.use(authenticate);

  const sendError = (res, error) => {
    const code = /^[A-Z0-9_]+$/.test(String(error && error.message)) ? error.message : 'CHAT_FAILED';
    if (!error.statusCode) console.warn(`[claude-chat] ${error && error.stack ? error.stack : error}`);
    res.status(error.statusCode || 500).json({ error: code, ...(error.detail ? { message: error.detail } : {}), ...(error.extra || {}) });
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

  // The two answers that can be large are compressed. Only these: the event stream must never be buffered.
  const compressed = compression();
  router.get('/', compressed, handle((taskId, id) => host().snapshot(taskId, id)));
  router.get('/history', compressed, handle((taskId, id, req) => host().history(taskId, id, {
    before: typeof req.query.before === 'string' && req.query.before ? req.query.before : null, limit: req.query.limit, fill: req.query.fill === '1',
    around: typeof req.query.around === 'string' && req.query.around ? req.query.around : null,
  })));
  // The bytes of one picture of the person's message ("Pictures of the person's messages" in docs/design/claude-chat.md). A message's picture never
  // changes; an error is not cached.
  router.get('/pictures/:messageId/:index', async (req, res) => {
    try {
      const { task, terminalId } = target(req);
      const found = await host().picture(task.id, terminalId, req.params.messageId, req.params.index);
      res.set({ 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Type': found.type, 'X-Content-Type-Options': 'nosniff' });
      res.send(found.body);
    } catch (error) { res.set('Cache-Control', 'no-store'); sendError(res, error); }
  });
  router.post('/messages', express.json({ limit: MESSAGE_BODY_LIMIT }), handle((taskId, id, req) => host().submit(taskId, id, req.body || {}, 'page'), 202));
  router.delete('/queue/:messageId', handle((taskId, id, req) => host().takeBack(taskId, id, req.params.messageId)));
  router.post('/queue/:messageId/now', handle((taskId, id, req) => host().sendNow(taskId, id, req.params.messageId)));
  // `!` commands ("Shell commands" in docs/design/claude-chat-commands.md).
  router.post('/shell', small, handle((taskId, id, req) => host().runCommand(taskId, id, req.body || {}), 202));
  router.post('/shell/:runId/stop', small, handle((taskId, id, req) => host().stopCommand(taskId, id, req.params.runId)));
  // MCP servers ("MCP servers" in docs/design/claude-chat-commands.md).
  router.get('/mcp', handle((taskId, id) => host().mcpList(taskId, id)));
  router.post('/mcp/:name/:action', small, handle((taskId, id, req) => host().mcpDo(taskId, id, req.params.name, req.params.action, req.body || {})));
  // The screens of commands ("Command screens" in docs/design/claude-chat-commands.md).
  router.get('/screen/:name', handle((taskId, id, req) => host().screenOf(taskId, id, req.params.name)));
  router.post('/permissions', small, handle((taskId, id, req) => host().permissionRule(taskId, id, req.body || {})));
  router.post('/config', small, handle((taskId, id, req) => host().configChange(taskId, id, req.body || {})));
  router.post('/login', small, handle((taskId, id) => host().loginStart(taskId, id)));
  router.post('/login/code', small, handle((taskId, id, req) => host().loginCode(taskId, id, req.body || {})));
  // Decisions that wait for the person (docs/design/claude-chat-decisions.md).
  router.post('/decisions/:decisionId/answer', small, handle((taskId, id, req) => host().answerDecision(taskId, id, req.params.decisionId, req.body || {}), 202));
  router.post('/decisions/:decisionId/drop', small, handle((taskId, id, req) => host().dropDecision(taskId, id, req.params.decisionId)));
  router.post('/decisions/:decisionId/reopen', small, handle((taskId, id, req) => host().reopenDecision(taskId, id, req.params.decisionId)));
  // Rewind and fork ("Rewind" in docs/design/claude-chat-history.md).
  router.post('/rewind/preview', small, handle((taskId, id, req) => host().rewindPreview(taskId, id, req.body || {})));
  router.post('/rewind', small, handle((taskId, id, req) => host().rewind(taskId, id, req.body || {})));
  router.post('/rewind/edit', small, handle((taskId, id, req) => host().editMessage(taskId, id, req.body || {})));
  router.delete('/rewind', handle((taskId, id) => host().undoRewind(taskId, id)));
  router.post('/fork', small, handle((taskId, id, req) => host().fork(taskId, id, req.body || {}), 201));
  router.post('/suggestion/dismiss', small, handle((taskId, id, req) => host().dismissSuggestion(taskId, id, req.body || {})));
  router.post('/interrupt', handle((taskId, id) => host().interrupt(taskId, id)));
  router.post('/requests/:requestId', small, handle((taskId, id, req) => host().answer(taskId, id, req.params.requestId, req.body || {})));
  // A page's answer to the `open-link` event of the stream ("Links opened by programs" in docs/design/open-links.md): { id, shown } -> { taken }.
  router.post('/open-link-result', small, handle((taskId, id, req) => host().linkResult(taskId, id, req.body || {})));
  router.post('/settings', small, handle((taskId, id, req) => host().settings(taskId, id, req.body || {})));
  router.get('/commands', handle((taskId, id) => host().commands(taskId, id)));
  router.get('/search', handle((taskId, id, req) => host().search(taskId, id, {
    q: req.query.q, limit: req.query.limit, before: typeof req.query.before === 'string' && req.query.before ? req.query.before : null,
    kind: typeof req.query.kind === 'string' && req.query.kind ? req.query.kind : null,
  })));
  router.get('/tasks/:agentTaskId/output', handle((taskId, id, req) => host().taskOutput(taskId, id, req.params.agentTaskId)));
  router.post('/tasks/:agentTaskId/stop', small, handle((taskId, id, req) => host().stopTask(taskId, id, req.params.agentTaskId)));
  router.get('/export', async (req, res) => {
    try {
      const { task, terminalId } = target(req);
      const file = await host().exportAs(task.id, terminalId, { format: req.query.format === undefined ? 'md' : String(req.query.format), thinking: req.query.thinking === '1' });
      res.set({
        'Cache-Control': 'no-store', 'Content-Type': file.type, 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${file.filename.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      });
      res.send(file.body);
    } catch (error) { sendError(res, error); }
  });
  // Works on a session either way, so it has its own check of the target.
  router.post('/switch', small, async (req, res) => {
    try {
      const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerOf(req));
      if (!task) throw Object.assign(new Error('TASK_NOT_FOUND'), { statusCode: 404 });
      const terminalId = sessions().assertTerminal(task.id, req.params.tid);
      res.set('Cache-Control', 'no-store').json(await sessions().switchSessionUi(task.id, terminalId, req.body || {}));
    } catch (error) { sendError(res, error); }
  });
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
      // The end of the replay. It has no `seq` and is not part of the log ("Events" in docs/design/claude-chat.md).
      write(JSON.stringify({ type: 'caught-up', last_seq: stream.lastSeq }));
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
