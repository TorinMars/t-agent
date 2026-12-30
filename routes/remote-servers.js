const express = require('express');
const compression = require('compression');
const db = require('../db');
const config = require('../config');
const requireAuth = require('../middleware/auth');
const { decryptToken, encryptToken } = require('../lib/token-crypto');
const { normalizeBaseUrl, request, assertRemoteTerminal } = require('../services/remote-client');
const { capabilityOf, isBackend, AGENTS_WITH_BACKENDS } = require('../lib/agent-backends');
const { inspectRemoteAddress, persistRemoteServerEdit } = require('../services/remote-server-settings');
const remoteUpdates = require('../services/remote-engine-updates');
const { streamRemote } = require('../services/remote-stream');
const { getServiceLinks } = require('../services/service-links');
const { isMindmapId, LIMITS: MINDMAP_LIMITS } = require('../services/mindmap');
const { createMindmapBodyParser, sendNotFound: sendMindmapNotFound, sendTooLarge: sendMindmapTooLarge, BODY_LIMIT: MINDMAP_BODY_LIMIT } = require('./mindmap');
const { getRemoteInfo, readRemoteInfo } = require('../services/remote-info');
const engineNames = require('../services/engine-name');
const { getRemoteAttention, RemoteAttentionError } = require('../services/remote-attention');

const router = express.Router();
router.use(requireAuth);

const owner = req => req.session.user.login;
const safeError = error => (/^[A-Z0-9_]+$/.test(error.message || '') ? error.message : 'REMOTE_CONNECTION_FAILED');

// `name_source` is 'engine' when the name is the one the Engine keeps itself (services/engine-name.js), 'local' when it was typed here.
// Every row can be renamed (PUT /:id/name), linked rows too. `instance_id` is the Engine's own identity (the first part of its keys in the shared task
// order, services/task-order.js): what its /v1/info last reported, else the peer's id in the link record, else null.
function instanceIdOf(row, instances) {
  if (instances.has(Number(row.id))) return instances.get(Number(row.id));
  const link = getServiceLinks().linkForServer(row.id);
  return link && engineNames.reportedInstanceId({ instance_id: link.peer_instance_id }) || null;
}
function publicServer(row, named = engineNames.engineNamedIds(db), instances = engineNames.remoteInstanceIds(db)) {
  return {
    id: row.id, name: row.name, base_url: row.base_url, enabled: Boolean(row.enabled),
    status: row.status, remote_version: row.remote_version, last_checked_at: row.last_checked_at,
    last_error: row.last_error, created_at: row.created_at,
    name_source: engineNames.nameSource(row.id, named), can_rename: true,
    instance_id: instanceIdOf(row, instances),
  };
}

const serverById = id => db.prepare('SELECT * FROM remote_servers WHERE id = ?').get(id);
// Every /v1/info read of a saved row goes through services/remote-info.js, which keeps the row's name in step with the Engine's.
const readInfo = (row, token = decryptToken(row.token_cipher, config.sessionSecret)) => readRemoteInfo({ baseUrl: row.base_url, token, serverId: row.id });

function getServer(req) {
  return db.prepare('SELECT * FROM remote_servers WHERE id = ? AND owner_id = ?').get(req.params.id, owner(req));
}

async function checkServer(row) {
  const token = decryptToken(row.token_cipher, config.sessionSecret);
  try {
    const capabilities = await readInfo(row, token);
    db.prepare(`UPDATE remote_servers SET status = 'online', remote_version = ?, last_checked_at = CURRENT_TIMESTAMP,
      last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(capabilities.engine_version || capabilities.app_version || null, row.id);
    return capabilities;
  } catch (error) {
    const code = safeError(error);
    db.prepare(`UPDATE remote_servers SET status = ?, last_checked_at = CURRENT_TIMESTAMP, last_error = ?,
      updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(error.statusCode === 401 ? 'unauthorized' : 'offline', code, row.id);
    if (error.statusCode === 401) getServiceLinks().noteUnauthorized(row.id);
    throw error;
  }
}

async function assertFilesSupported(row, token) {
  let info;
  try { info = await readInfo(row, token); }
  catch (error) {
    if (error.statusCode === 404) throw Object.assign(new Error('FILES_UNSUPPORTED'), { statusCode: 501 });
    throw error;
  }
  if (!info || !Array.isArray(info.capabilities) || !info.capabilities.includes('files:read')) {
    throw Object.assign(new Error('FILES_UNSUPPORTED'), { statusCode: 501 });
  }
}

function remoteFilesPath(req, suffix = '') {
  const query = new URLSearchParams();
  for (const key of ['path', 'offset', 'hidden', 'terminal']) {
    if (req.query[key] !== undefined) query.set(key, String(req.query[key]));
  }
  const search = query.toString();
  return `/v1/tasks/${encodeURIComponent(req.params.taskId)}/files${suffix}${search ? `?${search}` : ''}`;
}

function proxyFiles(method, suffix = '') {
  return async (req, res) => {
    const row = getServer(req);
    if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
    const token = decryptToken(row.token_cipher, config.sessionSecret);
    try {
      await assertFilesSupported(row, token);
      const result = await request(row.base_url, remoteFilesPath(req, suffix), token, {
        method,
        maxBytes: 32 * 1024 * 1024,
        ...(method === 'GET' ? {} : { body: req.body || {} }),
      });
      res.status(method === 'POST' ? 201 : 200).json(result);
    } catch (error) {
      res.status(error.statusCode || 502).json({ error: safeError(error) });
    }
  };
}

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM remote_servers WHERE owner_id = ? ORDER BY created_at ASC').all(owner(req));
  const named = engineNames.engineNamedIds(db);
  const instances = engineNames.remoteInstanceIds(db);
  res.json(rows.map(row => publicServer(row, named, instances)));
  // After the answer: names of rows not read in the last minute are refreshed for the next read.
  getRemoteInfo().refreshStale(rows, row => ({ baseUrl: row.base_url, token: decryptToken(row.token_cipher, config.sessionSecret) }));
});

router.post('/test', async (req, res) => {
  try {
    const baseUrl = normalizeBaseUrl(req.body.url, req.body.port);
    const credential = typeof req.body.token === 'string' ? req.body.token.trim() : '';
    if (!credential) return res.status(400).json({ error: 'TOKEN_REQUIRED' });
    if (/^TA-/i.test(credential)) {
      const health = await request(baseUrl, '/v1/health', null);
      return res.json({ success: true, base_url: baseUrl, pairing_code: true, engine: health });
    }
    const capabilities = await readRemoteInfo({ baseUrl, token: credential });
    res.json({ success: true, base_url: baseUrl, capabilities });
  } catch (error) { res.status(400).json({ error: safeError(error) }); }
});

router.post('/', async (req, res) => {
  try {
    const baseUrl = normalizeBaseUrl(req.body.url, req.body.port);
    const credential = typeof req.body.token === 'string' ? req.body.token.trim() : '';
    if (!credential) return res.status(400).json({ error: 'TOKEN_REQUIRED' });
    let token = credential;
    if (/^TA-/i.test(credential)) {
      const paired = await request(baseUrl, '/v1/pair', null, {
        method: 'POST',
        body: { code: credential, client_name: `T-Agent Client (${owner(req)})` },
      });
      token = paired.access_token;
    }
    const capabilities = await readRemoteInfo({ baseUrl, token });
    // An Engine that keeps its own name is saved under it; the form's name is for one that does not.
    const name = engineNames.reportedName(capabilities) || (typeof req.body.name === 'string' && req.body.name.trim()) || new URL(baseUrl).hostname;
    const result = db.prepare(`INSERT INTO remote_servers
      (owner_id, name, base_url, token_cipher, status, remote_version, last_checked_at)
      VALUES (?, ?, ?, ?, 'online', ?, CURRENT_TIMESTAMP)`).run(owner(req), name.slice(0, 80), baseUrl, encryptToken(token, config.sessionSecret), capabilities.engine_version || capabilities.app_version || null);
    getServiceLinks().syncEngineInfo(result.lastInsertRowid, capabilities);
    res.status(201).json(publicServer(serverById(result.lastInsertRowid)));
  } catch (error) {
    const code = error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 'REMOTE_ALREADY_EXISTS' : safeError(error);
    res.status(400).json({ error: code });
  }
});

// The address and credential of a linked peer belong to the link: only unlinking and joining again can change them.
function refuseLinked(req, res, next) {
  if (getServiceLinks().linkForServer(req.params.id)) return res.status(409).json({ error: 'LINK_MANAGED' });
  next();
}

router.post('/:id/test', refuseLinked, async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    const { baseUrl, capabilities } = await inspectRemoteAddress(row, req.body, config.sessionSecret);
    res.json({ success: true, base_url: baseUrl, capabilities });
  } catch (error) {
    res.status(400).json({ error: safeError(error) });
  }
});

router.put('/:id', refuseLinked, async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    // When verifying a new address, reuse the encrypted saved Token; it is only persisted after the remote authenticates successfully.
    const { baseUrl, capabilities } = await inspectRemoteAddress(row, req.body, config.sessionSecret);
    persistRemoteServerEdit(db, row, owner(req), req.body, baseUrl, capabilities);
    // The saved address is now this row's Engine, so its name source follows the answer (inspectRemoteAddress synced only an unchanged address).
    getServiceLinks().syncEngineInfo(row.id, capabilities);
    res.json(publicServer(serverById(row.id)));
  } catch (error) {
    const code = error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 'REMOTE_ALREADY_EXISTS' : safeError(error);
    res.status(400).json({ error: code });
  }
});

// Rename a remote Engine. One with the capability `engine-name` is renamed there (PUT /v1/engine-name), and the row takes the name it answers; for
// one without it only this row is renamed. Allowed on linked rows: the name is not part of what a link manages (refuseLinked is not used here).
router.put('/:id/name', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  let name;
  try { name = engineNames.nameFromBody(req.body); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const token = decryptToken(row.token_cipher, config.sessionSecret);
  let info;
  try { info = await readInfo(row, token); }
  catch (error) { return res.status(error.statusCode || 502).json({ error: safeError(error) }); }
  if (engineNames.hasCapability(info)) {
    let answer;
    try { answer = await request(row.base_url, '/v1/engine-name', token, { method: 'PUT', body: { name } }); }
    catch (error) { return res.status(error.statusCode || 502).json({ error: safeError(error) }); }
    // The answer is synced like an info read, so a name the Engine answers that does not pass the rules here leaves the row as it was.
    getServiceLinks().syncEngineInfo(row.id, { capabilities: info.capabilities, name: answer && answer.name });
  } else {
    // Nothing to reset to: an Engine without the capability has no default name to report.
    if (name === null) return res.status(400).json({ error: 'INVALID_ENGINE_NAME' });
    db.prepare('UPDATE remote_servers SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(name, row.id);
  }
  res.json(publicServer(serverById(row.id)));
});

router.delete('/:id', async (req, res) => {
  const row = getServer(req);
  const link = row && getServiceLinks().linkForServer(row.id);
  if (link) {
    try { await getServiceLinks().unlink(link.id); }
    catch (error) { return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'LINK_UNLINK_FAILED' }); }
    return res.json({ success: true });
  }
  const result = db.prepare('DELETE FROM remote_servers WHERE id = ? AND owner_id = ?').run(req.params.id, owner(req));
  if (!result.changes) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  res.json({ success: true });
});

// Remove with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md; kind `connection`): a connection that is not a service link is removed at
// once and kept as it was (its address, name and encrypted token) for the window; undo-delete puts the same row back. A service link answers 409
// DELETE_UNDO_UNSUPPORTED: unlinking revokes its tokens on both sides, which cannot be put back, so the page keeps its question.
const undoDeletes = () => require('../services/undo-deletes').getUndoDeletes();
let connectionKind = false;
function registerConnectionUndo() {
  if (connectionKind) return;
  connectionKind = true;
  undoDeletes().register('connection', {
    restore: snapshot => {
      const row = snapshot && snapshot.row;
      if (!row || !Number.isSafeInteger(Number(row.id))) throw Object.assign(new Error('REMOTE_NOT_FOUND'), { statusCode: 404 });
      if (serverById(row.id)) return { restored: false, server: publicServer(serverById(row.id)) };
      // The same address added again meanwhile: that connection stays.
      const again = db.prepare('SELECT * FROM remote_servers WHERE owner_id = ? AND base_url = ?').get(row.owner_id, row.base_url);
      if (again) return { restored: false, server: publicServer(again) };
      require('../services/undo-deletes').putRows(db, 'remote_servers', [row]);
      return { restored: true, server: publicServer(serverById(row.id)) };
    },
  });
}
router.post('/:id/undoable-delete', (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  if (getServiceLinks().linkForServer(row.id)) return res.status(409).json({ error: 'DELETE_UNDO_UNSUPPORTED', reason: 'link' });
  registerConnectionUndo();
  const kept = db.transaction(() => {
    const mark = undoDeletes().keep('connection', String(row.id), { row });
    db.prepare('DELETE FROM remote_servers WHERE id = ? AND owner_id = ?').run(row.id, owner(req));
    return mark;
  })();
  return res.json({ success: true, undo: require('../services/undo-deletes').undoJson(kept) });
});
router.post('/:id/undo-delete', (req, res) => {
  registerConnectionUndo();
  const kept = undoDeletes().peek('connection', String(req.params.id));
  if (kept && kept.snapshot && kept.snapshot.row && kept.snapshot.row.owner_id !== owner(req)) return res.status(404).json({ error: 'DELETE_NOT_UNDOABLE' });
  try { return res.json(undoDeletes().restore('connection', String(req.params.id))); } catch (error) {
    const code = /^[A-Z0-9_]+$/.test(error.message || '') ? error.message : 'REMOTE_RESTORE_FAILED';
    return res.status(error.statusCode || 500).json({ error: code });
  }
});

router.post('/:id/check', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try { await checkServer(row); res.json(publicServer(serverById(row.id))); }
  catch (error) { res.status(502).json({ error: safeError(error), server: publicServer(serverById(row.id)) }); }
});

router.get('/:id/update-status', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    const status = await remoteUpdates.getStatus(row, config.sessionSecret);
    remoteUpdates.syncServerVersion(db, row.id, status);
    res.json(status);
  } catch (error) {
    res.status(error.statusCode || 502).json({ error: safeError(error) });
  }
});

router.post('/:id/check-update', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    const status = await remoteUpdates.check(row, config.sessionSecret);
    remoteUpdates.syncServerVersion(db, row.id, status);
    res.json(status);
  } catch (error) {
    // A check that failed on the engine (UPDATE_CHECK_NETWORK, UPDATE_CHECK_FAILED, or the code of an older engine) comes with the status it kept: the page shows
    // its last good result next to the failure.
    const kept = error.peerBody && error.peerBody.status && typeof error.peerBody.status === 'object' ? error.peerBody.status : null;
    res.status(error.statusCode || 502).json({ error: safeError(error), ...(kept ? { status: kept } : {}) });
  }
});

router.post('/:id/apply-update', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.status(202).json(await remoteUpdates.apply(row, config.sessionSecret));
  } catch (error) {
    res.status(error.statusCode || 502).json({ error: safeError(error) });
  }
});

router.post('/:id/restart-update', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.status(202).json(await remoteUpdates.restart(row, config.sessionSecret));
  } catch (error) {
    res.status(error.statusCode || 502).json({ error: safeError(error) });
  }
});

router.post('/:id/update-when-idle', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    const status = await remoteUpdates.updateWhenIdle(row, config.sessionSecret);
    remoteUpdates.syncServerVersion(db, row.id, status);
    res.json(status);
  } catch (error) {
    res.status(error.statusCode || 502).json({ error: safeError(error), ...(error.peerBody && /^[A-Z0-9_]{1,64}$/.test(error.peerBody.reason || '') ? { reason: error.peerBody.reason } : {}) });
  }
});

// ── Passthrough endpoints aligned with the local /api/tasks: an Engine's capabilities match the Client's ──
// Returns { row, token }; if the connection is not found the 404 has already been sent.
function remoteTarget(req, res) {
  const row = getServer(req);
  if (!row) { res.status(404).json({ error: 'REMOTE_NOT_FOUND' }); return null; }
  return { row, token: decryptToken(row.token_cipher, config.sessionSecret) };
}

// Forward the JSON request to the Engine unchanged; upstream is built from validated path parameters.
function forwardJson(method, upstream, { success = 200 } = {}) {
  return async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    try {
      const body = ['GET', 'DELETE'].includes(method) ? undefined : (req.body ?? {});
      const result = await request(target.row.base_url, upstream(req), target.token, { method, ...(body === undefined ? {} : { body }) });
      res.status(success).json(result);
    } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
  };
}

const taskPath = req => `/v1/tasks/${encodeURIComponent(req.params.taskId)}`;
const documentKindOk = (req, res, next) => (['technical', 'readme', 'agent'].includes(req.params.kind)
  ? next() : res.status(400).json({ error: 'INVALID_DOCUMENT_KIND' }));

// Capabilities and role of the connection, which the frontend uses to enable/disable features (capabilities missing from an old Engine are disabled).
router.get('/:id/info', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  try { res.json(await readInfo(target.row, target.token)); }
  catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

// "reorder" and "validate-path" must be registered before /:id/tasks/:taskId.
router.put('/:id/tasks/reorder', forwardJson('PUT', () => '/v1/tasks/reorder'));
router.post('/:id/tasks/validate-path', forwardJson('POST', () => '/v1/tasks/validate-path'));

router.post('/:id/tasks/:taskId/document/:kind', documentKindOk,
  forwardJson('POST', req => `${taskPath(req)}/document/${req.params.kind}`, { success: 201 }));

router.post('/:id/tasks/:taskId/todos', forwardJson('POST', req => `${taskPath(req)}/todos`, { success: 201 }));
router.put('/:id/tasks/:taskId/todos/:todoId', forwardJson('PUT', req => `${taskPath(req)}/todos/${encodeURIComponent(req.params.todoId)}`));
router.delete('/:id/tasks/:taskId/todos/:todoId', forwardJson('DELETE', req => `${taskPath(req)}/todos/${encodeURIComponent(req.params.todoId)}`));

// Shell notebooks run on the Engine of their task (routes/notebooks.js there); the page reaches them through these lines. A notebook can be large (its
// outputs), so its GET may answer up to 32 MB.
const notebookPath = req => `${taskPath(req)}/notebooks/${encodeURIComponent(req.params.tid)}`;
router.get('/:id/tasks/:taskId/notebooks/:tid', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  try { res.set('Cache-Control', 'no-store').json(await request(target.row.base_url, notebookPath(req), target.token, { maxBytes: 32 * 1024 * 1024, timeoutMs: 30_000 })); }
  catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});
for (const action of ['ops', 'run', 'interrupt', 'restart', 'stop', 'input', 'clear']) {
  router.post(`/:id/tasks/:taskId/notebooks/:tid/${action}`, forwardJson('POST', req => `${notebookPath(req)}/${action}`));
}
router.get('/:id/tasks/:taskId/notebooks/:tid/events', (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  streamRemote(req, res, target.row.base_url, target.token, `${notebookPath(req)}/events`, { sse: true });
});

// Claude chat sessions run on the Engine of their task (routes/claude-chat.js there). Every call is refused for an Engine without the capability.
const chatPath = req => `${taskPath(req)}/terminals/${encodeURIComponent(req.params.terminalId)}/chat`;
const CHAT_ROUTE = '/:id/tasks/:taskId/terminals/:terminalId/chat';
async function chatTarget(req, res, capability = 'terminal:claude-chat') {
  const target = remoteTarget(req, res);
  if (!target) return null;
  const supported = await remoteHas(target, res, capability);
  if (supported === null) return null;
  if (!supported) { res.status(501).json({ error: 'CHAT_UNSUPPORTED' }); return null; }
  return target;
}
function forwardChat(upstream, { success = 200, capability } = {}) {
  return async (req, res) => {
    const target = await chatTarget(req, res, capability);
    if (!target) return;
    try {
      const write = req.method === 'POST';
      // History and the snapshot can be large (tool results), and so can a message with images, which also takes longer to send.
      const result = await request(target.row.base_url, upstream(req), target.token, { method: req.method, maxBytes: 80 * 1024 * 1024, timeoutMs: 60_000, ...(write ? { body: req.body ?? {} } : {}) });
      res.status(success).set('Cache-Control', 'no-store').json(result);
    } catch (error) {
      const message = error.peerBody && typeof error.peerBody.message === 'string' ? error.peerBody.message.slice(0, 300) : null;
      res.status(error.statusCode || 502).json({ error: safeError(error), ...(message ? { message } : {}), ...busyOf(error), ...decisionOfError(error) });
    }
  };
}
// A refused answer of a decision carries the decision as it is now.
const decisionOfError = error => (/^DECISION_NOT_(OPEN|DROPPED)$/.test(error.message) && error.peerBody?.decision ? { decision: error.peerBody.decision } : {});
// What the page's question shows when the Engine refused a switch of a busy session ("One kind, two views" in docs/design/claude-chat-page.md).
function busyOf(error) {
  if (error.message !== 'CHAT_SESSION_BUSY' || !error.peerBody) return {};
  const body = error.peerBody;
  const out = {};
  if (body.state === null || ['running', 'waiting', 'background', 'unknown'].includes(body.state)) out.state = body.state;
  for (const name of ['queued', 'attached', 'subagents', 'shells', 'background']) if (Number.isSafeInteger(body[name]) && body[name] >= 0) out[name] = body[name];
  return out;
}
const smallBody = express.json({ limit: '1mb' });
// The snapshot and the history are compressed towards the browser. Towards the Engine no Accept-Encoding is sent (a service link's tunnel refuses the
// header), so it answers as it is.
const compressed = compression();
router.get(CHAT_ROUTE, compressed, forwardChat(chatPath));
router.get(`${CHAT_ROUTE}/history`, compressed, forwardChat(req => {
  const query = new URLSearchParams();
  for (const name of ['before', 'limit', 'fill', 'around']) if (typeof req.query[name] === 'string' && req.query[name]) query.set(name, req.query[name]);
  return `${chatPath(req)}/history${query.size ? `?${query}` : ''}`;
}));
router.get(`${CHAT_ROUTE}/events`, async (req, res) => {
  const target = await chatTarget(req, res);
  if (!target || req.destroyed) return;
  const after = typeof req.query.after === 'string' && /^\d{1,20}$/.test(req.query.after) ? `?after=${req.query.after}` : '';
  streamRemote(req, res, target.row.base_url, target.token, `${chatPath(req)}/events${after}`, { sse: true });
});
// A picture of a message: bytes, piped as they come, with the Engine's cache header.
router.get(`${CHAT_ROUTE}/pictures/:messageId/:index`, async (req, res) => {
  const { messageId, index } = req.params;
  // Checked here too: they become parts of the path on the Engine.
  if (!/^[\w-]{1,100}$/.test(messageId) || !/^\d{1,2}$/.test(index)) return res.status(404).json({ error: 'CHAT_PICTURE_NOT_FOUND' });
  const target = await chatTarget(req, res, 'terminal:claude-chat-pictures');
  if (!target || req.destroyed) return;
  streamRemote(req, res, target.row.base_url, target.token, `${chatPath(req)}/pictures/${messageId}/${index}`, { sandbox: true, keep: ['cache-control'] });
});
router.post(`${CHAT_ROUTE}/messages`, express.json({ limit: '72mb' }), forwardChat(req => `${chatPath(req)}/messages`, { success: 202 }));
router.delete(`${CHAT_ROUTE}/queue/:messageId`, forwardChat(req => `${chatPath(req)}/queue/${encodeURIComponent(req.params.messageId)}`));
router.post(`${CHAT_ROUTE}/queue/:messageId/now`, smallBody, forwardChat(req => `${chatPath(req)}/queue/${encodeURIComponent(req.params.messageId)}/now`));
for (const [action, success] of [['answer', 202], ['drop', 200], ['reopen', 200]]) {
  router.post(`${CHAT_ROUTE}/decisions/:decisionId/${action}`, smallBody,
    forwardChat(req => `${chatPath(req)}/decisions/${encodeURIComponent(req.params.decisionId)}/${action}`, { success, capability: 'terminal:claude-chat-decisions' }));
}
router.get(`${CHAT_ROUTE}/screen/:name`, forwardChat(req => `${chatPath(req)}/screen/${encodeURIComponent(req.params.name)}`, { capability: 'terminal:claude-chat-screens' }));
router.post(`${CHAT_ROUTE}/permissions`, smallBody, forwardChat(req => `${chatPath(req)}/permissions`, { capability: 'terminal:claude-chat-screens' }));
router.post(`${CHAT_ROUTE}/config`, smallBody, forwardChat(req => `${chatPath(req)}/config`, { capability: 'terminal:claude-chat-screens' }));
router.post(`${CHAT_ROUTE}/login`, smallBody, forwardChat(req => `${chatPath(req)}/login`, { capability: 'terminal:claude-chat-screens' }));
router.post(`${CHAT_ROUTE}/login/code`, smallBody, forwardChat(req => `${chatPath(req)}/login/code`, { capability: 'terminal:claude-chat-screens' }));
router.get(`${CHAT_ROUTE}/mcp`, forwardChat(req => `${chatPath(req)}/mcp`, { capability: 'terminal:claude-chat-mcp' }));
router.post(`${CHAT_ROUTE}/mcp/:name/:action`, smallBody, forwardChat(req => `${chatPath(req)}/mcp/${encodeURIComponent(req.params.name)}/${encodeURIComponent(req.params.action)}`, { capability: 'terminal:claude-chat-mcp' }));
router.post(`${CHAT_ROUTE}/shell`, smallBody, forwardChat(req => `${chatPath(req)}/shell`, { success: 202, capability: 'terminal:claude-chat-shell' }));
router.post(`${CHAT_ROUTE}/shell/:runId/stop`, smallBody, forwardChat(req => `${chatPath(req)}/shell/${encodeURIComponent(req.params.runId)}/stop`, { capability: 'terminal:claude-chat-shell' }));
for (const [method, suffix, success, capability] of [['post', '/rewind/preview', 200, 'rewind'], ['post', '/rewind', 200, 'rewind'], ['post', '/rewind/edit', 200, 'edit'], ['delete', '/rewind', 200, 'rewind'], ['post', '/fork', 201, 'fork']]) {
  router[method](`${CHAT_ROUTE}${suffix}`, smallBody, forwardChat(req => `${chatPath(req)}${suffix}`, { success, capability: `terminal:claude-chat-${capability}` }));
}
router.post(`${CHAT_ROUTE}/suggestion/dismiss`, smallBody, forwardChat(req => `${chatPath(req)}/suggestion/dismiss`, { capability: 'terminal:claude-chat-suggestion' }));
router.post(`${CHAT_ROUTE}/interrupt`, smallBody, forwardChat(req => `${chatPath(req)}/interrupt`));
router.post(`${CHAT_ROUTE}/requests/:requestId`, smallBody, forwardChat(req => `${chatPath(req)}/requests/${encodeURIComponent(req.params.requestId)}`));
router.post(`${CHAT_ROUTE}/open-link-result`, smallBody, forwardChat(req => `${chatPath(req)}/open-link-result`));
router.post(`${CHAT_ROUTE}/settings`, smallBody, forwardChat(req => `${chatPath(req)}/settings`));
// The Engine tells pages apart by `client`, so two browsers of this server do not overwrite each other's presence.
const namePage = (req, res, next) => {
  if (req.body && !req.body.client && req.sessionID) req.body = { ...req.body, client: require('crypto').createHash('sha256').update(req.sessionID).digest('hex').slice(0, 16) };
  next();
};
const passQuery = (req, names) => {
  const query = new URLSearchParams();
  for (const name of names) if (typeof req.query[name] === 'string' && req.query[name]) query.set(name, req.query[name]);
  return query.size ? `?${query}` : '';
};
router.post(`${CHAT_ROUTE}/switch`, smallBody, forwardChat(req => `${chatPath(req)}/switch`, { capability: 'terminal:claude-chat-switch' }));
router.get(`${CHAT_ROUTE}/commands`, forwardChat(req => `${chatPath(req)}/commands`, { capability: 'terminal:claude-chat-commands' }));
router.get(`${CHAT_ROUTE}/search`, forwardChat(req => `${chatPath(req)}/search${passQuery(req, ['q', 'limit', 'before', 'kind'])}`, { capability: 'terminal:claude-chat-search' }));
router.get(`${CHAT_ROUTE}/tasks/:agentTaskId/output`, forwardChat(req => `${chatPath(req)}/tasks/${encodeURIComponent(req.params.agentTaskId)}/output`, { capability: 'terminal:claude-chat-progress' }));
router.post(`${CHAT_ROUTE}/tasks/:agentTaskId/stop`, smallBody, forwardChat(req => `${chatPath(req)}/tasks/${encodeURIComponent(req.params.agentTaskId)}/stop`, { capability: 'terminal:claude-chat-stop-task' }));
router.get(`${CHAT_ROUTE}/export`, async (req, res) => {
  const target = await chatTarget(req, res, 'terminal:claude-chat-export');
  if (!target || req.destroyed) return;
  streamRemote(req, res, target.row.base_url, target.token, `${chatPath(req)}/export${passQuery(req, ['format', 'thinking'])}`);
});
router.post(`${CHAT_ROUTE}/presence`, smallBody, namePage, forwardChat(req => `${chatPath(req)}/presence`));

// `?kinds=1` is passed on; an older Engine ignores it and answers the bare activity, which the page also reads.
router.get('/:id/terminal-activity', forwardJson('GET', req => `/v1/terminal-activity${req.query.kinds === '1' ? '?kinds=1' : ''}`));
router.get('/:id/terminal-subagents', forwardJson('GET', () => '/v1/terminal-subagents'));
// Piped unbuffered; an Engine older than the stream answers 404, which reaches the page as is (it then polls).
router.get('/:id/terminal-activity/stream', (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  streamRemote(req, res, target.row.base_url, target.token, '/v1/terminal-activity/stream', { sse: true });
});
router.post('/:id/tasks/:taskId/terminal/ack', forwardJson('POST', req => `${taskPath(req)}/terminal/ack`));
// A base line of Release 2 (browser requests).
require('./browser-approvals').mountProxyRoutes(router, { remoteTarget, remoteHas, request, safeError });
// The person's answer to a request of `tcli settings` that a linked engine holds (routes/setting-requests.js).
require('./setting-requests').mountProxyRoutes(router, { remoteTarget, remoteHas, request, safeError });

// Relative files referenced from documents (images etc.) and the document change event stream: not buffered, forwarded directly.
router.get('/:id/tasks/:taskId/file', (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const query = new URLSearchParams();
  if (req.query.terminal !== undefined) query.set('terminal', String(req.query.terminal));
  if (req.query.path !== undefined) query.set('path', String(req.query.path));
  streamRemote(req, res, target.row.base_url, target.token, `${taskPath(req)}/file?${query}`, { sandbox: true });
});

router.get('/:id/tasks/:taskId/document/:kind/watch', documentKindOk, (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  streamRemote(req, res, target.row.base_url, target.token, `${taskPath(req)}/document/${req.params.kind}/watch`, { sse: true });
});

// Archive and restore, on an Engine that advertises 'tasks:archive'. The capability is checked first: an older Engine has no archive routes and it would
// ignore `?archived=1` and answer its whole list as if every task were archived.
async function proxyArchive(req, res, upstream, options) {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'tasks:archive');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'ARCHIVE_UNSUPPORTED' });
  try { res.json(await request(target.row.base_url, upstream, target.token, options)); }
  catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
}

for (const action of ['archive', 'restore']) {
  router.post(`/:id/tasks/:taskId/${action}`, (req, res) => proxyArchive(req, res, `${taskPath(req)}/${action}`, { method: 'POST', body: {} }));
}

// The web links of a task of an Engine that advertises 'tasks:links' (routes/task-links.js there); an older one answers 501 LINKS_UNSUPPORTED before
// anything is sent. A refusal of the Engine keeps its sentence, code and index.
async function proxyLinks(req, res, suffix = '') {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'tasks:links');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'That device runs an older version that has no task links. Update it first', code: 'LINKS_UNSUPPORTED' });
  const body = ['GET', 'DELETE'].includes(req.method) ? {} : { body: req.body ?? {} };
  try { res.json(await request(target.row.base_url, `${taskPath(req)}/links${suffix}`, target.token, { method: req.method, ...body })); }
  catch (error) {
    const peer = error.peerBody;
    const own = peer && typeof peer.error === 'string' && /^[A-Z0-9_]{1,64}$/.test(peer.code || '');
    res.status(error.statusCode || 502).json(own
      ? { error: peer.error.slice(0, 400), code: peer.code, ...(Number.isInteger(peer.index) ? { index: peer.index } : {}) }
      : { error: safeError(error) });
  }
}
router.get('/:id/tasks/:taskId/links', (req, res) => proxyLinks(req, res));
router.post('/:id/tasks/:taskId/links', (req, res) => proxyLinks(req, res));
router.put('/:id/tasks/:taskId/links', (req, res) => proxyLinks(req, res));
router.delete('/:id/tasks/:taskId/links/:linkId', (req, res) => proxyLinks(req, res, `/${encodeURIComponent(req.params.linkId)}`));

// Move a task of an Engine to another machine (routes/task-move.js) on an Engine that advertises 'tasks:move' (an older one: 501 MOVE_UNSUPPORTED,
// nothing sent). The Engine checks that this token is its link's. A refusal keeps its status, code and reason.
async function proxyMove(req, res, suffix, method) {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'tasks:move');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'MOVE_UNSUPPORTED' });
  const body = req.body || {};
  const forwarded = method === 'POST' && !suffix ? { target: typeof body.target === 'string' ? body.target : '', tier_ack: body.tier_ack === true } : {};
  try { res.status(method === 'POST' && !suffix ? 202 : 200).json(await request(target.row.base_url, `${taskPath(req)}/move${suffix}`, target.token, { method, ...(method === 'POST' ? { body: forwarded } : {}), timeoutMs: 30_000 })); }
  catch (error) {
    const peer = error.peerBody || {};
    res.status(error.statusCode || 502).json({ error: safeError(error), ...(typeof peer.reason === 'string' ? { reason: peer.reason } : {}) });
  }
}
router.get('/:id/tasks/:taskId/move', (req, res) => proxyMove(req, res, '', 'GET'));
router.post('/:id/tasks/:taskId/move', (req, res) => proxyMove(req, res, '', 'POST'));
router.get('/:id/tasks/:taskId/move/progress', (req, res) => proxyMove(req, res, '/progress', 'GET'));
router.post('/:id/tasks/:taskId/move/cancel', (req, res) => proxyMove(req, res, '/cancel', 'POST'));

// The plan usage bars (docs/design/plan-usage.md) of an Engine that advertises 'agent-usage:read' (an older one: 501 AGENT_USAGE_UNSUPPORTED, nothing
// sent). The answer is passed on with only its known fields (services/agent-usage.js `cleanAnswer`).
async function proxyAgentUsage(req, res, suffix) {
  const target = remoteTarget(req, res);
  if (!target) return;
  const { CAPABILITY, cleanAnswer } = require('../services/agent-usage');
  const supported = await remoteHas(target, res, CAPABILITY);
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'AGENT_USAGE_UNSUPPORTED' });
  const method = suffix ? 'POST' : 'GET';
  res.set('Cache-Control', 'no-store');
  try { res.json(cleanAnswer(await request(target.row.base_url, `/v1/agent-usage${suffix}`, target.token, { method, ...(suffix ? { body: {}, timeoutMs: 30_000 } : {}) }))); }
  catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
}
// The sessions a restart of an Engine interrupted ('terminal:restart-report'; "The list and the reminder" in docs/design/terminals.md). An older Engine: 501.
async function proxyRestartReport(req, res, suffix, method) {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, require('./restart-continue').REPORT_CAPABILITY);
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'RESTART_REPORT_UNSUPPORTED' });
  res.set('Cache-Control', 'no-store');
  try { res.json(await request(target.row.base_url, `/v1/restart-report${suffix}`, target.token, { method, ...(method === 'POST' ? { body: req.body ?? {} } : {}) })); }
  catch (error) {
    const code = error.peerBody && typeof error.peerBody.error === 'string' && /^[A-Z_]{1,40}$/.test(error.peerBody.error) ? error.peerBody.error : safeError(error);
    res.status(error.statusCode || 502).json({ error: code });
  }
}
router.get('/:id/restart-report', (req, res) => proxyRestartReport(req, res, '', 'GET'));
router.post('/:id/restart-report/continue', (req, res) => proxyRestartReport(req, res, '/continue', 'POST'));
router.get('/:id/agent-usage', (req, res) => proxyAgentUsage(req, res, ''));
router.post('/:id/agent-usage/refresh', (req, res) => proxyAgentUsage(req, res, '/refresh'));

// The browser workflows (docs/design/browser-workflows.md "Routes") of an Engine that advertises 'browser:workflows': its run targets and "run this
// workflow in one of its sessions". An older Engine: 501 BROWSER_WORKFLOWS_UNSUPPORTED before anything is sent. A refusal of the Engine keeps its
// status, code and message. The run adds this engine's `updated_at` of the workflow, so the Engine can tell that it does not have this version yet.
async function proxyWorkflows(req, res, suffix, method) {
  const target = remoteTarget(req, res);
  if (!target) return;
  const { CAPABILITY } = require('../services/browser-workflows');
  const { WORKFLOW_ID, WorkflowError, ERRORS } = require('../lib/browser-workflow-schema');
  const fail = (status, code, message) => res.status(status).json({ error: code, message });
  res.set('Cache-Control', 'no-store');
  let body;
  if (method === 'POST') {
    if (!WORKFLOW_ID.test(String(req.params.workflowId))) return fail(400, 'BAD_WORKFLOW_ID', ERRORS.BAD_WORKFLOW_ID.message);
    let workflow;
    try { workflow = require('../services/browser-workflows').getBrowserWorkflows().get(req.params.workflowId); } catch (error) {
      return error instanceof WorkflowError ? fail(error.status, error.code, error.message) : fail(500, 'INTERNAL_ERROR', 'Internal error');
    }
    const given = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    body = { task_id: given.task_id, terminal_id: given.terminal_id, vars: given.vars, updated_at: workflow.updated_at };
  }
  const supported = await remoteHas(target, res, CAPABILITY);
  if (supported === null) return;
  if (!supported) return fail(501, 'BROWSER_WORKFLOWS_UNSUPPORTED', ERRORS.BROWSER_WORKFLOWS_UNSUPPORTED.message);
  try { res.json(await request(target.row.base_url, `/v1/browser/workflows${suffix}`, target.token, { method, ...(body ? { body, timeoutMs: 30_000 } : {}) })); }
  catch (error) {
    const peer = error.peerBody || {};
    if (typeof peer.error === 'string' && /^[A-Z][A-Z0-9_]+$/.test(peer.error)) return fail(error.statusCode || 502, peer.error, typeof peer.message === 'string' ? peer.message.slice(0, 300) : peer.error);
    return res.status(error.statusCode || 502).json({ error: safeError(error) });
  }
}
router.get('/:id/browser-workflows/targets', (req, res) => proxyWorkflows(req, res, '/targets', 'GET'));
router.post('/:id/browser-workflows/:workflowId/run', (req, res) => proxyWorkflows(req, res, `/${req.params.workflowId}/run`, 'POST'));

// Rename a task's folder on an Engine that advertises 'tasks:rename-folder' (an older one answers 501 RENAME_FOLDER_UNSUPPORTED before anything is sent).
// A refusal keeps its status and code, and the reason, the live terminal ids and the clashing path that the Engine gave, so the page can offer to close them.
router.post('/:id/tasks/:taskId/rename-folder', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'tasks:rename-folder');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'RENAME_FOLDER_UNSUPPORTED' });
  const body = req.body || {};
  const forwarded = { name: body.name, ...(body.title !== undefined ? { title: body.title } : {}) };
  try { res.json(await request(target.row.base_url, `${taskPath(req)}/rename-folder`, target.token, { method: 'POST', body: forwarded, timeoutMs: 60_000 })); }
  catch (error) {
    const peer = error.peerBody || {};
    res.status(error.statusCode || 502).json({
      error: safeError(error),
      ...(typeof peer.reason === 'string' ? { reason: peer.reason } : {}),
      ...(Array.isArray(peer.terminals) ? { terminals: peer.terminals.filter(id => typeof id === 'string') } : {}),
      ...(typeof peer.path === 'string' ? { path: peer.path } : {}),
    });
  }
});

// For a linked engine, the list that passed is kept in short (services/linked-last-tasks.js) and a failed read carries it as `last_known` { at, tasks },
// so the page lists that engine's tasks, dimmed, while it is offline ("Tasks of an offline engine" in docs/design/failover-and-one-login.md).
router.get('/:id/tasks', async (req, res) => {
  if (req.query.archived === '1') return proxyArchive(req, res, '/v1/tasks?archived=1');
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  const linked = Boolean(getServiceLinks().linkForServer(row.id));
  const lastTasks = () => require('../services/linked-last-tasks').getLinkedLastTasks();
  let list;
  try { list = await request(row.base_url, '/v1/tasks', decryptToken(row.token_cipher, config.sessionSecret)); }
  catch (error) {
    let lastKnown = null;
    if (linked) { try { lastKnown = lastTasks().lastKnown(row.id); } catch { lastKnown = null; } }
    return res.status(502).json({ error: safeError(error), ...(lastKnown ? { last_known: lastKnown } : {}) });
  }
  if (linked && Array.isArray(list)) { try { lastTasks().remember(row.id, list); } catch { /* the next read keeps it */ } }
  res.json(list);
});

router.get('/:id/task-groups', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try { res.json(await request(row.base_url, '/v1/task-groups', decryptToken(row.token_cipher, config.sessionSecret))); }
  catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.post('/:id/task-groups', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    const group = await request(row.base_url, '/v1/task-groups', decryptToken(row.token_cipher, config.sessionSecret), { method: 'POST', body: req.body });
    res.status(201).json(group);
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.put('/:id/task-groups/:groupId', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.json(await request(row.base_url, `/v1/task-groups/${encodeURIComponent(req.params.groupId)}`, decryptToken(row.token_cipher, config.sessionSecret), { method: 'PUT', body: req.body }));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.delete('/:id/task-groups/:groupId', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.json(await request(row.base_url, `/v1/task-groups/${encodeURIComponent(req.params.groupId)}`, decryptToken(row.token_cipher, config.sessionSecret), { method: 'DELETE' }));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.get('/:id/tasks/:taskId/document/:kind', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  if (!['technical', 'readme', 'agent'].includes(req.params.kind)) return res.status(400).json({ error: 'INVALID_DOCUMENT_KIND' });
  try {
    const text = await request(row.base_url, `/v1/tasks/${encodeURIComponent(req.params.taskId)}/documents/${req.params.kind}`, decryptToken(row.token_cipher, config.sessionSecret), { expectText: true });
    res.type('text/plain').send(text);
  } catch (error) { res.status(error.statusCode === 404 ? 404 : 502).json({ error: safeError(error) }); }
});

// Whether the Engine advertises a capability in /v1/info; false (after sending the error) when /v1/info cannot be read.
async function remoteHas(target, res, capability) {
  let info;
  try { info = await readInfo(target.row, target.token); }
  catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); return null; }
  return Boolean(info && Array.isArray(info.capabilities) && info.capabilities.includes(capability));
}

// A file at any path on the Engine (read only), piped unbuffered with the Engine's status and error body. An Engine without the capability
// 'fs:read-any' answers 501 FS_READ_UNSUPPORTED here. Remote answers keep `Content-Security-Policy: sandbox`, as every remote file.
for (const kind of ['content', 'image']) {
  router.get(`/:id/fs/${kind}`, async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    const supported = await remoteHas(target, res, 'fs:read-any');
    if (supported === null) return;
    if (!supported) return res.status(501).json({ error: 'FS_READ_UNSUPPORTED' });
    const query = new URLSearchParams();
    if (typeof req.query.path === 'string') query.set('path', req.query.path);
    streamRemote(req, res, target.row.base_url, target.token, `/v1/fs/${kind}?${query}`, { sandbox: true });
  });
}

// A PDF, audio or video file (task file or any path), streamed with the Range header passed both ways. An Engine without the capability
// 'files:raw' answers 501 RAW_UNSUPPORTED. The sandbox is kept for everything except an application/pdf answer (services/remote-stream.js).
router.get('/:id/fs/raw', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'files:raw');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'RAW_UNSUPPORTED' });
  const query = new URLSearchParams();
  if (typeof req.query.path === 'string') query.set('path', req.query.path);
  streamRemote(req, res, target.row.base_url, target.token, `/v1/fs/raw?${query}`, { sandbox: true, raw: true });
});
router.get('/:id/tasks/:taskId/files/raw', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'files:raw');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'RAW_UNSUPPORTED' });
  const query = new URLSearchParams();
  for (const key of ['path', 'terminal']) if (req.query[key] !== undefined) query.set(key, String(req.query[key]));
  streamRemote(req, res, target.row.base_url, target.token, `${taskPath(req)}/files/raw?${query}`, { sandbox: true, raw: true });
});

// The editor's routes (docs/design/file-editor-api.md). An Engine without the capability answers 501 here and is sent nothing.
function proxyEditor(method, suffix, capability, unsupported, keys = []) {
  return async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    const supported = await remoteHas(target, res, capability);
    if (supported === null) return;
    if (!supported) return res.status(501).json({ error: unsupported });
    const query = new URLSearchParams();
    for (const key of [...keys, 'terminal']) if (req.query[key] !== undefined) query.set(key, String(req.query[key]));
    const search = query.toString();
    try {
      res.json(await request(target.row.base_url, `${taskPath(req)}/files${suffix}${search ? `?${search}` : ''}`, target.token, {
        method, timeoutMs: 30_000, maxBytes: 32 * 1024 * 1024, ...(method === 'GET' ? {} : { body: req.body || {} }),
      }));
    } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
  };
}
router.post('/:id/tasks/:taskId/files/stat', proxyEditor('POST', '/stat', 'files:stat', 'FILE_STAT_UNSUPPORTED'));
router.get('/:id/tasks/:taskId/files/names', proxyEditor('GET', '/names', 'files:names', 'FILE_NAMES_UNSUPPORTED', ['q', 'limit']));
router.get('/:id/tasks/:taskId/files/search', proxyEditor('GET', '/search', 'files:search', 'FILE_SEARCH_UNSUPPORTED', ['q', 'regex', 'case', 'word', 'include', 'exclude', 'limit']));
router.post('/:id/tasks/:taskId/files/definition', proxyEditor('POST', '/definition', 'files:java-definition', 'JAVA_DEFINITION_UNSUPPORTED'));
router.get('/:id/tasks/:taskId/files/git/status', proxyEditor('GET', '/git/status', 'files:git', 'FILE_GIT_UNSUPPORTED'));
router.get('/:id/tasks/:taskId/files/git/base', proxyEditor('GET', '/git/base', 'files:git', 'FILE_GIT_UNSUPPORTED', ['path']));
router.post('/:id/tasks/:taskId/files/restore', proxyEditor('POST', '/restore', 'files:trash', 'FILE_TRASH_UNSUPPORTED'));

router.get('/:id/tasks/:taskId/files/content', proxyFiles('GET', '/content'));
// An image of the working directory, not buffered: the Engine checks the path and the type (an older Engine answers 404, the page shows the alt text).
router.get('/:id/tasks/:taskId/files/image', (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const query = new URLSearchParams();
  for (const key of ['path', 'terminal']) if (req.query[key] !== undefined) query.set(key, String(req.query[key]));
  streamRemote(req, res, target.row.base_url, target.token, `${taskPath(req)}/files/image?${query}`, { sandbox: true });
});
router.put('/:id/tasks/:taskId/files/content', proxyFiles('PUT', '/content'));
router.get('/:id/tasks/:taskId/files', proxyFiles('GET'));
router.post('/:id/tasks/:taskId/files', proxyFiles('POST'));
router.patch('/:id/tasks/:taskId/files', proxyFiles('PATCH'));
// A deletion to the trash must never reach an older Engine: it would not know `trash` and would delete for good.
const trashed = proxyEditor('DELETE', '', 'files:trash', 'FILE_TRASH_UNSUPPORTED');
const deleted = proxyFiles('DELETE');
router.delete('/:id/tasks/:taskId/files', (req, res) => (req.body && req.body.trash ? trashed(req, res) : deleted(req, res)));

router.get('/:id/tasks/:taskId/todos', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try { res.json(await request(row.base_url, `/v1/tasks/${encodeURIComponent(req.params.taskId)}/todos`, decryptToken(row.token_cipher, config.sessionSecret))); }
  catch (error) { res.status(error.statusCode === 404 ? 404 : 502).json({ error: safeError(error) }); }
});

router.post('/:id/tasks', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    const task = await request(row.base_url, '/v1/tasks', decryptToken(row.token_cipher, config.sessionSecret), { method: 'POST', body: req.body });
    res.status(201).json(task);
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

// Only the agent kind, session id, name and initial command are forwarded when a terminal is created.
// The answer of an Engine's refusal with its code and the fields that explain it (`message`, `reason`, `state`: the sentence of a missing key, the cause of
// an unavailable pair, the state of a busy agent). Nothing else of the Engine's body is passed on.
const backendFailure = (res, error) => {
  const peer = error.peerBody && typeof error.peerBody === 'object' ? error.peerBody : {};
  const text = key => (typeof peer[key] === 'string' && peer[key].length <= 500 ? { [key]: peer[key] } : {});
  res.status(error.statusCode || 502).json({ error: safeError(error), ...(error.statusCode ? { ...text('message'), ...text('reason'), ...text('state') } : {}) });
};

const terminalOptions = body => {
  const out = {};
  if (body && typeof body.agent === 'string') out.agent = body.agent;
  if (body && body.ui !== undefined && body.ui !== null) out.ui = body.ui; // a Claude chat; the Engine checks it (INVALID_SESSION_UI)
  if (body && typeof body.session_id === 'string') out.session_id = body.session_id;
  if (body && typeof body.title === 'string') out.title = body.title;
  if (body && body.backend !== undefined && body.backend !== null) out.backend = body.backend; // the Engine checks it (INVALID_BACKEND, ...)
  if (body && typeof body.fork_from === 'string') out.fork_from = body.fork_from; // the Engine checks it (INVALID_FORK, NOTHING_TO_FORK, ...)
  if (body && body.command !== undefined && body.command !== null) out.command = body.command; // the Engine checks it (INVALID_INITIAL_COMMAND, ...)
  return out;
};

router.get('/:id/tasks/:taskId/agent-sessions', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.json(await request(row.base_url,
      `/v1/tasks/${encodeURIComponent(req.params.taskId)}/agent-sessions?agent=${encodeURIComponent(req.query.agent || '')}`,
      decryptToken(row.token_cipher, config.sessionSecret)));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

// Creating a terminal: the capability checks below refuse a request an older Engine would quietly turn into a plain shell, before anything is created.
for (const method of ['get', 'post']) {
  router[method]('/:id/tasks/:taskId/terminals', async (req, res) => {
    const row = getServer(req);
    if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
    // A terminal on a backend only on an Engine that advertises the pair's capability (lib/agent-backends.js capabilityOf): an older one would ignore `backend`
    // and quietly start the official CLI, so it is refused before anything is created. Claude + DeepSeek keeps 501 CLAUDE_BACKEND_UNSUPPORTED.
    if (method === 'post' && req.body && req.body.backend !== undefined && req.body.backend !== null && req.body.backend !== '' && req.body.backend !== 'official') {
      const agent = typeof req.body.agent === 'string' && req.body.agent ? req.body.agent : 'claude';
      // An unknown backend or an agent without backends is the Engine's to refuse (400 INVALID_BACKEND); it still needs an Engine that knows the field.
      const known = isBackend(req.body.backend) && AGENTS_WITH_BACKENDS.includes(agent);
      const capability = known ? capabilityOf(agent, req.body.backend) : 'terminal:claude-backend';
      const supported = await remoteHas({ row, token: decryptToken(row.token_cipher, config.sessionSecret) }, res, capability);
      if (supported === null) return;
      if (!supported) return res.status(501).json({ error: capability === 'terminal:claude-backend' ? 'CLAUDE_BACKEND_UNSUPPORTED' : 'BACKEND_UNSUPPORTED' });
    }
    // A fork only on an Engine that advertises 'terminal:fork': an older one would ignore `fork_from` and start a new, empty session.
    if (method === 'post' && req.body && typeof req.body.fork_from === 'string') {
      const supported = await remoteHas({ row, token: decryptToken(row.token_cipher, config.sessionSecret) }, res, 'terminal:fork');
      if (supported === null) return;
      if (!supported) return res.status(501).json({ error: 'FORK_UNSUPPORTED' });
    }
    // A Shell notebook likewise only on an Engine that advertises 'terminal:notebook' (an older one would make a plain shell).
    if (method === 'post' && req.body && req.body.agent === 'notebook') {
      const supported = await remoteHas({ row, token: decryptToken(row.token_cipher, config.sessionSecret) }, res, 'terminal:notebook');
      if (supported === null) return;
      if (!supported) return res.status(501).json({ error: 'NOTEBOOK_UNSUPPORTED' });
    }
    // A Claude chat only on an Engine that advertises it (an older one would make a Claude terminal).
    if (method === 'post' && req.body && req.body.ui === 'chat') {
      const supported = await remoteHas({ row, token: decryptToken(row.token_cipher, config.sessionSecret) }, res, 'terminal:claude-chat');
      if (supported === null) return;
      if (!supported) return res.status(501).json({ error: 'CHAT_UNSUPPORTED' });
    }
    // A start command requires persistence. An older Engine may only run it once.
    if (method === 'post' && req.body && typeof req.body.command === 'string' && req.body.command.trim()) {
      const supported = await remoteHas({ row, token: decryptToken(row.token_cipher, config.sessionSecret) }, res, 'terminal:start-command');
      if (supported === null) return;
      if (!supported) return res.status(501).json({ error: 'INITIAL_COMMAND_UNSUPPORTED' });
    }
    try {
      const result = await request(row.base_url,
        `/v1/tasks/${encodeURIComponent(req.params.taskId)}/terminals`,
        decryptToken(row.token_cipher, config.sessionSecret),
        { method: method.toUpperCase(), ...(method === 'post' ? { body: terminalOptions(req.body) } : {}) });
      res.status(method === 'post' ? 201 : 200).json(result);
    } catch (error) { backendFailure(res, error); }
  });
}

// The order of a task's terminals, on an Engine that advertises 'terminals:order' (an older one answers 501 TERMINAL_ORDER_UNSUPPORTED before anything is
// sent: it has no such route). Only `order` is forwarded; the Engine checks it.
router.put('/:id/tasks/:taskId/terminals/order', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'terminals:order');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'TERMINAL_ORDER_UNSUPPORTED' });
  try { res.json(await request(target.row.base_url, `${taskPath(req)}/terminals/order`, target.token, { method: 'PUT', body: { order: req.body ? req.body.order : undefined } })); }
  catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

const remoteTerminalPath = req => `${taskPath(req)}/terminals/${encodeURIComponent(req.params.terminalId)}`;

router.patch('/:id/tasks/:taskId/terminals/:terminalId', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const body = { title: req.body?.title };
  if (Object.hasOwn(req.body ?? {}, 'start_command')) {
    const supported = await remoteHas(target, res, 'terminal:start-command');
    if (supported === null) return;
    if (!supported) return res.status(501).json({ error: 'INITIAL_COMMAND_UNSUPPORTED' });
    body.start_command = req.body.start_command;
  }
  try {
    res.json(await request(target.row.base_url, remoteTerminalPath(req), target.token, { method: 'PATCH', body }));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

// What a running Claude session can run on, and the switch. Both need `terminal:backend-switch` (501 BACKEND_SWITCH_UNSUPPORTED before anything is
// sent); a switch to a provider also needs the capability of the pair, and the Engine's agent is only known to the Engine, so that check is the Engine's own
// (cleanBackend, 400 INVALID_BACKEND). Only `backend` and `force` are forwarded.
router.get('/:id/tasks/:taskId/terminals/:terminalId/backends', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'terminal:backend-switch');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'BACKEND_SWITCH_UNSUPPORTED' });
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await request(target.row.base_url, `${remoteTerminalPath(req)}/backends`, target.token));
  } catch (error) { backendFailure(res, error); }
});

router.post('/:id/tasks/:taskId/terminals/:terminalId/backend', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'terminal:backend-switch');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'BACKEND_SWITCH_UNSUPPORTED' });
  // A switch to a provider also needs the pair's capability, and the agent of the terminal is read from the Engine's own list.
  if (req.body && isBackend(req.body.backend)) {
    try {
      const rows = await request(target.row.base_url, `${taskPath(req)}/terminals`, target.token);
      const agent = Array.isArray(rows) ? (rows.find(row => row.terminal_id === req.params.terminalId) || {}).agent : undefined;
      if (AGENTS_WITH_BACKENDS.includes(agent) && !(await readInfo(target.row, target.token)).capabilities.includes(capabilityOf(agent, req.body.backend))) {
        return res.status(501).json({ error: capabilityOf(agent, req.body.backend) === 'terminal:claude-backend' ? 'CLAUDE_BACKEND_UNSUPPORTED' : 'BACKEND_UNSUPPORTED' });
      }
    } catch (error) { return backendFailure(res, error); }
  }
  const body = {};
  if (req.body && Object.hasOwn(req.body, 'backend')) body.backend = req.body.backend;
  if (req.body && Object.hasOwn(req.body, 'force')) body.force = req.body.force;
  try {
    res.json(await request(target.row.base_url, `${remoteTerminalPath(req)}/backend`, target.token, { method: 'POST', body }));
  } catch (error) { backendFailure(res, error); }
});

router.get('/:id/tasks/:taskId/terminals/:terminalId/start-command', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const supported = await remoteHas(target, res, 'terminal:start-command');
  if (supported === null) return;
  if (!supported) return res.status(501).json({ error: 'INITIAL_COMMAND_UNSUPPORTED' });
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await request(target.row.base_url, `${remoteTerminalPath(req)}/start-command`, target.token));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.get('/:id/tasks/:taskId/terminals/:terminalId/cwd', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.json(await request(row.base_url,
      `/v1/tasks/${encodeURIComponent(req.params.taskId)}/terminals/${encodeURIComponent(req.params.terminalId)}/cwd`,
      decryptToken(row.token_cipher, config.sessionSecret)));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

// A plugin of kind vscode into the VS Code of a linked engine (capability attention:vscode-install, "Installing into VS Code" in
// docs/design/attention-cli-and-listener.md): that engine's GET|POST /v1/attention/market/plugins/:name/vscode with its token. An engine without
// the capability answers 501 VSCODE_INSTALL_UNSUPPORTED here.
for (const method of ['get', 'post']) {
  router[method]('/:id/attention/market/plugins/:name/vscode', async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(req.params.name)) return res.status(404).json({ error: 'VSCODE_PLUGIN_NOT_FOUND' });
    const supported = await remoteHas(target, res, require('../services/vscode-extension-install').CAPABILITY);
    if (supported === null) return;
    if (!supported) return res.status(501).json({ error: 'VSCODE_INSTALL_UNSUPPORTED', message: 'This device runs an older version without VS Code extension install; update it first' });
    res.set('Cache-Control', 'no-store');
    try {
      const body = method === 'get' ? undefined : { target: req.body && typeof req.body.target === 'string' ? req.body.target : undefined };
      res.json(await request(target.row.base_url, `/v1/attention/market/plugins/${encodeURIComponent(req.params.name)}/vscode`, target.token, { method: method.toUpperCase(), ...(body === undefined ? {} : { body }) }));
    } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
  });
}

router.post('/:id/tasks/:taskId/terminal/control', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    // `undo-delete` names a session that is hidden from the engine's lists, so the list check would refuse it; the engine checks it itself.
    if (!req.body || req.body.action !== 'undo-delete') await assertRemoteTerminal(row.base_url, decryptToken(row.token_cipher, config.sessionSecret), req.params.taskId, req.body && req.body.terminal_id);
    res.json(await request(
      row.base_url,
      `/v1/terminal-sessions/${encodeURIComponent(req.params.taskId)}/control`,
      decryptToken(row.token_cipher, config.sessionSecret),
      { method: 'POST', body: req.body },
    ));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.patch('/:id/tasks/:taskId', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.json(await request(row.base_url, `/v1/tasks/${encodeURIComponent(req.params.taskId)}`, decryptToken(row.token_cipher, config.sessionSecret), { method: 'PATCH', body: req.body }));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.put('/:id/tasks/:taskId', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.json(await request(row.base_url, `/v1/tasks/${encodeURIComponent(req.params.taskId)}`, decryptToken(row.token_cipher, config.sessionSecret), { method: 'PUT', body: req.body }));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

router.delete('/:id/tasks/:taskId', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  try {
    res.json(await request(row.base_url, `/v1/tasks/${encodeURIComponent(req.params.taskId)}${req.query.delete_directory === '1' ? '?delete_directory=1' : ''}`, decryptToken(row.token_cipher, config.sessionSecret), { method: 'DELETE' }));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

// ── Mind maps of a connected service: the same API as /api/mindmaps, forwarded to its /v1/mindmaps. The map stays on that service; nothing is copied here. ──
// The body is parsed by the mind map parser itself (server.js keeps the global parser off this path) and the size of `data` is checked against the same
// limit, so the proxy accepts what the owning service accepts and answers 400 / 413 the same way before anything is forwarded. A bad map id is "not found"
// here, as it is there, without a request.
// An Engine without the capability 'mindmaps' answers 501 MINDMAPS_UNSUPPORTED; an offline one 502 with the code `request` gives (REMOTE_OFFLINE through a
// tunnel, REMOTE_CONNECTION_FAILED or REMOTE_TIMEOUT otherwise). An error of the owning service keeps its status, code, message and current_revision.
const parseMindmapBody = createMindmapBodyParser();
// A full map answer is its data (at most 8 MiB serialised) and a few fields; the list is at most 2000 short summaries.
const MINDMAP_MAX_BYTES = MINDMAP_BODY_LIMIT + 1024 * 1024;
// An idle limit, not a total one (http and the tunnel both restart it on progress): room for an 8 MB map over a slow link and a slow disk on the far side.
const MINDMAP_TIMEOUT_MS = 60_000;

function checkMindmapId(req, res, next) {
  return isMindmapId(req.params.mapId) ? next() : sendMindmapNotFound(res);
}

// The service's own limit on the serialised `data`, checked here too, so that a map over 8 MiB is refused before it is forwarded. Anything else about the
// body (its shape, the title, the revision) is left to the owning service, which answers it as /api/mindmaps does.
function checkMindmapSize(req, res, next) {
  const data = req.body && typeof req.body === 'object' ? req.body.data : undefined;
  if (data && typeof data === 'object') {
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(data), 'utf8'); } catch { bytes = 0; }
    if (bytes > MINDMAP_LIMITS.dataBytes) return sendMindmapTooLarge(res);
  }
  return next();
}

function proxyMindmaps(method, upstream, { success = 200 } = {}) {
  return async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    const supported = await remoteHas(target, res, 'mindmaps');
    if (supported === null) return;
    if (!supported) return res.status(501).json({ error: 'MINDMAPS_UNSUPPORTED' });
    try {
      const result = await request(target.row.base_url, upstream(req), target.token, {
        method,
        ...(['POST', 'PUT'].includes(method) ? { body: req.body ?? {} } : {}),
        // DELETE answers 204 with no body.
        ...(method === 'DELETE' ? { expectText: true } : {}),
        maxBytes: MINDMAP_MAX_BYTES,
        timeoutMs: MINDMAP_TIMEOUT_MS,
      });
      if (method === 'DELETE') return res.status(204).end();
      res.status(success).json(result);
    } catch (error) {
      const peer = error.peerBody || {};
      res.status(error.statusCode || 502).json({
        error: safeError(error),
        ...(typeof peer.message === 'string' ? { message: peer.message } : {}),
        ...(Number.isSafeInteger(peer.current_revision) ? { current_revision: peer.current_revision } : {}),
      });
    }
  };
}

const mindmapPath = req => `/v1/mindmaps/${encodeURIComponent(req.params.mapId)}`;
router.get('/:id/mindmaps', proxyMindmaps('GET', () => '/v1/mindmaps'));
router.post('/:id/mindmaps', parseMindmapBody, checkMindmapSize, proxyMindmaps('POST', () => '/v1/mindmaps', { success: 201 }));
router.get('/:id/mindmaps/:mapId', checkMindmapId, proxyMindmaps('GET', mindmapPath));
router.put('/:id/mindmaps/:mapId', checkMindmapId, parseMindmapBody, checkMindmapSize, proxyMindmaps('PUT', mindmapPath));
router.delete('/:id/mindmaps/:mapId', checkMindmapId, proxyMindmaps('DELETE', mindmapPath));

// ── T-Attention items of a connected service: the item routes of /api/attention, forwarded to its /v1/attention through services/remote-attention.js
// (the capability check, the error mapping; the desktop window's merged list uses the same helper). An item stays on that service; nothing is copied
// here, and its notifiers and reminders stay there too. Per-task visibility does not apply (items are not tasks). A bad item id is "not found" here, as
// it is there, without a request.
const ATTENTION_LIST_QUERY = ['status', 'q', 'limit', 'include_done', 'parent'];

function checkAttentionId(req, res, next) {
  return /^\d{1,15}$/.test(req.params.itemId) ? next() : res.status(404).json({ error: 'NOT_FOUND', message: 'Task not found' });
}

const sendRemoteAttentionError = (res, error) => {
  if (error instanceof RemoteAttentionError) return res.status(error.statusCode).json(error.body);
  return res.status(error.statusCode || 502).json({ error: safeError(error) });
};

// Resolves the row and the capability; null when an answer has been sent.
async function attentionTarget(req, res) {
  const target = remoteTarget(req, res);
  if (!target) return null;
  try {
    if (!(await getRemoteAttention().supported(target.row, target.token))) { res.status(501).json({ error: 'ATTENTION_REMOTE_UNSUPPORTED' }); return null; }
  } catch (error) { sendRemoteAttentionError(res, error); return null; }
  return target;
}

// A linked engine whose items this one keeps a read copy of (services/attention-copy.js, docs/design/attention-copies.md): while it is offline, or when
// the request does not reach it, the copy answers instead (a read, a queued change, or a clear refusal); a write that reached it brings the copies up to
// date at once.
const attentionCopy = () => require('../services/attention-copy').sharedCopy();
const cannotReach = error => !(error instanceof RemoteAttentionError) || error.statusCode >= 502 || /OFFLINE|CONNECTION|TIMEOUT/.test(String(error.message || ''));
function answerFromCopy(res, copy, target, method, req, sub) {
  const itemId = req.params.itemId === undefined ? null : Number(req.params.itemId);
  const answer = copy.offline({ serverId: target.row.id, method, itemId, sub, body: req.body });
  if (!answer) return false;
  res.set('Cache-Control', 'no-store');
  res.status(answer.status).json(answer.body);
  return true;
}

function proxyAttention(method, upstream, { success = 200, sub = () => '' } = {}) {
  return async (req, res) => {
    const target = remoteTarget(req, res);
    if (!target) return;
    const copy = attentionCopy();
    const covered = Boolean(copy && copy.covers(target.row.id));
    if (covered && !copy.peerOnline(target.row.id) && answerFromCopy(res, copy, target, method, req, sub(req))) return;
    try {
      const result = await getRemoteAttention().call(target.row, { method, path: upstream(req), body: req.body, token: target.token });
      if (covered && method !== 'GET') copy.nudge(target.row.id);
      if (method === 'DELETE') return res.status(204).end();
      res.set('Cache-Control', 'no-store');
      res.status(success).json(result);
    } catch (error) {
      if (covered && cannotReach(error) && answerFromCopy(res, copy, target, method, req, sub(req))) return;
      sendRemoteAttentionError(res, error);
    }
  };
}

const attentionItemPath = req => `/${encodeURIComponent(req.params.itemId)}`;
function attentionListPath(req) {
  const query = new URLSearchParams();
  for (const key of ATTENTION_LIST_QUERY) if (typeof req.query[key] === 'string') query.set(key, req.query[key]);
  const search = query.toString();
  return search ? `?${search}` : '';
}
// The owner's change stream, piped unbuffered (through the tunnel too). It ends when the owner ends it (its token revoked, the link removed) or the
// connection drops; the page reconnects.
router.get('/:id/attention/stream', async (req, res) => {
  const target = await attentionTarget(req, res);
  if (!target) return;
  streamRemote(req, res, target.row.base_url, target.token, '/v1/attention/stream', { sse: true });
});
router.get('/:id/attention', proxyAttention('GET', attentionListPath));
router.post('/:id/attention', proxyAttention('POST', () => '', { success: 201 }));
// The prompt schedules bound to some sessions or tasks of that engine (capability attention:bound): asked before the page deletes a session or a task. There is no
// copy of it: an engine that cannot be reached answers an error, and the page says it could not check.
router.get('/:id/attention/bound', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const query = new URLSearchParams();
  for (const key of ['sessions', 'tasks']) if (typeof req.query[key] === 'string') query.set(key, req.query[key]);
  try {
    await getRemoteAttention().supported(target.row, target.token);
    if (!(await getRemoteAttention().has(target.row, require('../services/attention-schedule').BOUND_CAPABILITY, target.token))) return res.status(501).json({ error: 'ATTENTION_BOUND_UNSUPPORTED', message: 'This device runs an older version that cannot list the scheduled tasks of a session; update it first' });
    res.set('Cache-Control', 'no-store');
    return res.json(await getRemoteAttention().call(target.row, { method: 'GET', path: `/bound?${query.toString()}`, token: target.token }));
  } catch (error) { return sendRemoteAttentionError(res, error); }
});
router.get('/:id/attention/:itemId', checkAttentionId, proxyAttention('GET', attentionItemPath));
router.patch('/:id/attention/:itemId', checkAttentionId, proxyAttention('PATCH', attentionItemPath));
// ?children=lift|delete is passed on (capability attention:delete-children; an older engine ignores it and keeps answering 409 HAS_CHILDREN).
router.delete('/:id/attention/:itemId', checkAttentionId, proxyAttention('DELETE', req => `${attentionItemPath(req)}${typeof req.query.children === 'string' && ['lift', 'delete'].includes(req.query.children) ? `?children=${req.query.children}` : ''}`));
router.post('/:id/attention/:itemId/move', checkAttentionId, proxyAttention('POST', req => `${attentionItemPath(req)}/move`, { sub: () => '/move' }));
router.post('/:id/attention/:itemId/summarize', checkAttentionId, proxyAttention('POST', req => `${attentionItemPath(req)}/summarize`, { success: 202, sub: () => '/summarize' }));

// Schedules (capability attention:schedule, "Scheduled and recurring tasks" in docs/design/attention-schedules.md). An engine without it answers 501
// ATTENTION_SCHEDULE_UNSUPPORTED (it would ignore a schedule it is sent). Run now is refused while the owner is offline (the copies' rule: it acts on
// the owner's session); the preview is worked out here then, in the schedule's own zone (or this engine's), and says `local: true`.
const SCHEDULE_CAPABILITY = require('../services/attention-schedule').CAPABILITY;
const scheduleUnsupported = res => res.status(501).json({ error: 'ATTENTION_SCHEDULE_UNSUPPORTED', message: 'This device runs an older version without scheduled tasks; update it first' });
async function scheduleCapable(req, res, next) {
  const target = remoteTarget(req, res);
  if (!target) return;
  const copy = attentionCopy();
  if (copy && copy.covers(target.row.id) && !copy.peerOnline(target.row.id)) return next();
  try { await getRemoteAttention().supported(target.row, target.token); } catch { return next(); } // not reached: the proxy answers (from the copy)
  if (!(await getRemoteAttention().has(target.row, SCHEDULE_CAPABILITY, target.token))) return scheduleUnsupported(res);
  return next();
}
router.post('/:id/attention/:itemId/run-now', checkAttentionId, scheduleCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/run-now`, { sub: () => '/run-now' }));
// Later and Undo (capabilities attention:snooze and attention:restore): the owner's POST /:id/snooze and /:id/restore. An engine without the capability
// answers 501 (it would not know the route); the copies of an offline owner answer the same refusal as run now (the action acts on the owner).
const capableFor = (capability, error, message) => async (req, res, next) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  const copy = attentionCopy();
  if (copy && copy.covers(target.row.id) && !copy.peerOnline(target.row.id)) return next();
  try { await getRemoteAttention().supported(target.row, target.token); } catch { return next(); }
  if (!(await getRemoteAttention().has(target.row, capability, target.token))) return res.status(501).json({ error, message });
  return next();
};
const snoozeCapable = capableFor(require('../services/attention-schedule').SNOOZE_CAPABILITY, 'ATTENTION_SNOOZE_UNSUPPORTED', 'This device runs an older version without Later; update it first');
const restoreCapable = capableFor(require('../services/attention-schedule').RESTORE_CAPABILITY, 'ATTENTION_RESTORE_UNSUPPORTED', 'This device runs an older version without Undo for scheduled tasks; update it first');
router.post('/:id/attention/:itemId/snooze', checkAttentionId, snoozeCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/snooze`, { sub: () => '/snooze' }));
// Pause and resume (capability attention:pause), and stopping the wait of a prompt for its session: the owner's POST /:id/pause, /resume and /stop-waiting.
const pauseCapable = capableFor(require('../services/attention-schedule').PAUSE_CAPABILITY, 'ATTENTION_PAUSE_UNSUPPORTED', 'This device runs an older version without pause; update it first');
router.post('/:id/attention/:itemId/pause', checkAttentionId, pauseCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/pause`, { sub: () => '/pause' }));
router.post('/:id/attention/:itemId/resume', checkAttentionId, pauseCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/resume`, { sub: () => '/resume' }));
router.post('/:id/attention/:itemId/stop-waiting', checkAttentionId, pauseCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/stop-waiting`, { sub: () => '/stop-waiting' }));
router.post('/:id/attention/:itemId/restore', checkAttentionId, restoreCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/restore`, { sub: () => '/restore' }));
// Delete with Undo (capability delete:undo:attention-task, "Deleting and undo" in docs/design/deleting-and-undo.md): only on an owner that is online and
// lists it. Otherwise 409 DELETE_UNDO_UNSUPPORTED and nothing is deleted: the page asks and sends the plain DELETE (which the copies queue while the
// owner is away), so an older engine never deletes for good what the page offered to undo.
const undoDeleteCapable = async (req, res, next) => {
  const target = remoteTarget(req, res);
  if (!target) return undefined;
  const refuse = reason => res.status(409).json({ error: 'DELETE_UNDO_UNSUPPORTED', message: 'Ask before this delete', reason });
  const copy = attentionCopy();
  if (copy && copy.covers(target.row.id) && !copy.peerOnline(target.row.id)) return refuse('offline');
  try { await getRemoteAttention().supported(target.row, target.token); } catch { return refuse('offline'); }
  if (!(await getRemoteAttention().has(target.row, 'delete:undo:attention-task', target.token))) return refuse('older');
  return next();
};
router.post('/:id/attention/:itemId/undoable-delete', checkAttentionId, undoDeleteCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/undoable-delete`, { sub: () => '/undoable-delete' }));
router.post('/:id/attention/:itemId/undo-delete', checkAttentionId, undoDeleteCapable, proxyAttention('POST', req => `${attentionItemPath(req)}/undo-delete`, { sub: () => '/undo-delete' }));
// Run records (capability attention:runs, "Run records" in docs/design/attention-schedule-runs.md): read on the owner, where they live. An engine without
// the capability answers 501 ATTENTION_RUNS_UNSUPPORTED; while the owner is offline the copy refuses with 409 ATTENTION_OWNER_OFFLINE (the copies never
// carry records or logs).
const RUNS_CAPABILITY = require('../services/attention-runs').CAPABILITY;
const runsUnsupported = res => res.status(501).json({ error: 'ATTENTION_RUNS_UNSUPPORTED', message: 'This device runs an older version without run records; update it first' });
async function runsCapable(req, res, next) {
  const target = remoteTarget(req, res);
  if (!target) return;
  const copy = attentionCopy();
  if (copy && copy.covers(target.row.id) && !copy.peerOnline(target.row.id)) return next();
  try { await getRemoteAttention().supported(target.row, target.token); } catch { return next(); } // not reached: the proxy answers (from the copy)
  if (!(await getRemoteAttention().has(target.row, RUNS_CAPABILITY, target.token))) return runsUnsupported(res);
  return next();
}
function checkRunId(req, res, next) {
  return /^\d{1,15}$/.test(req.params.runId) ? next() : res.status(404).json({ error: 'RUN_NOT_FOUND', message: 'Run not found' });
}
function runsPath(req) {
  const query = new URLSearchParams();
  for (const key of ['limit', 'before', 'outcome']) if (typeof req.query[key] === 'string') query.set(key, req.query[key]);
  const search = query.toString();
  return `${attentionItemPath(req)}/runs${search ? `?${search}` : ''}`;
}
router.get('/:id/attention/:itemId/runs', checkAttentionId, runsCapable, proxyAttention('GET', runsPath, { sub: () => '/runs' }));
router.get('/:id/attention/:itemId/runs/:runId/log', checkAttentionId, checkRunId, runsCapable, proxyAttention('GET', req => `${attentionItemPath(req)}/runs/${encodeURIComponent(req.params.runId)}/log`, { sub: () => '/runs/log' }));
// The permissions of a script (its schedule grant, "Schedule grants" in docs/design/attention-schedule-runs.md): read and changed on the owner, where the
// item is; the owner asks the engine that runs the script. An owner without the routes answers 404 (the page then says nothing); while the owner is
// offline the copy refuses with 409 ATTENTION_OWNER_OFFLINE.
router.get('/:id/attention/:itemId/grant', checkAttentionId, proxyAttention('GET', req => `${attentionItemPath(req)}/grant`, { sub: () => '/grant' }));
router.post('/:id/attention/:itemId/grant/revoke', checkAttentionId, proxyAttention('POST', req => `${attentionItemPath(req)}/grant/revoke`, { sub: () => '/grant/revoke' }));
router.post('/:id/attention/:itemId/grant/reissue', checkAttentionId, proxyAttention('POST', req => `${attentionItemPath(req)}/grant/reissue`, { sub: () => '/grant/reissue' }));
router.post('/:id/attention/schedule/preview', async (req, res) => {
  const target = remoteTarget(req, res);
  if (!target) return;
  res.set('Cache-Control', 'no-store');
  const local = () => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    return res.json({ ...require('../services/attention').defaultService().preview(body.schedule), local: true });
  };
  const copy = attentionCopy();
  if (copy && copy.covers(target.row.id) && !copy.peerOnline(target.row.id)) return local();
  try {
    await getRemoteAttention().supported(target.row, target.token);
    if (!(await getRemoteAttention().has(target.row, SCHEDULE_CAPABILITY, target.token))) return scheduleUnsupported(res);
    return res.json(await getRemoteAttention().call(target.row, { method: 'POST', path: '/schedule/preview', body: req.body, token: target.token }));
  } catch (error) {
    if (cannotReach(error)) return local();
    return sendRemoteAttentionError(res, error);
  }
});

router.put('/:id/tasks/:taskId/document/:kind', async (req, res) => {
  const row = getServer(req);
  if (!row) return res.status(404).json({ error: 'REMOTE_NOT_FOUND' });
  if (!['technical', 'readme', 'agent'].includes(req.params.kind)) return res.status(400).json({ error: 'INVALID_DOCUMENT_KIND' });
  try {
    res.json(await request(row.base_url, `/v1/tasks/${encodeURIComponent(req.params.taskId)}/documents/${req.params.kind}`, decryptToken(row.token_cipher, config.sessionSecret), { method: 'PUT', body: req.body }));
  } catch (error) { res.status(error.statusCode || 502).json({ error: safeError(error) }); }
});

// The instance id of a row (as GET / answers it), for the desktop window's engine colours (routes/attention-widget.js).
router.instanceIdOf = row => instanceIdOf(row, engineNames.remoteInstanceIds(db));

module.exports = router;
