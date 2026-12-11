// Running commands and copying files on linked engines ("Running commands on linked engines" in docs/design/engine-exec.md; the work is
// services/engine-exec.js). Four routers:
//  - engine: /v1/exec/{info,runs} and POST /v1/exec (the command, answered as NDJSON lines), and /v1/files (PUT a file in, GET a file out) on the
//    engine that runs the command, behind requireEngineAuth('exec') (routes/engine-v1.js). The engine's switch (services/engine-exec-settings.js) off
//    is 403 ENGINE_EXEC_DISABLED; a caller that is not the main engine is 403 ENGINE_EXEC_NOT_MAIN (services/engine-exec-rule.js).
//  - relay: /api/engine-exec/{engines,run,runs,stop,files} on the engine that runs the session, for `tcli engine` and the `t-agent-peers` MCP
//    server. No browser login: the credential is the terminal's hook token (lib/terminal-relay-auth.js), from this machine only; mounted in
//    server.js before the body parsers, the session and the gates. It forwards to the linked engine's /v1/exec and /v1/files with the stored token
//    (services/remote-client.js, tunnel:// included), streaming both ways, and records what it sent.
//  - page: /api/engine-exec/{settings,recent} behind the browser login: the switch, and the runs of this engine (also what a linked device's page
//    reads through /v1/device-settings).
const http = require('node:http');
const https = require('node:https');
const express = require('express');
const {
  ERRORS, errorBody, failure, oneLine, CAPABILITY,
} = require('../services/engine-exec');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

const JSON_LIMIT = '2mb';
const INFO_TIMEOUT_MS = 3000;
const META_TIMEOUT_MS = 30_000;
const HEAD_TIMEOUT_MS = 30_000;
const RUN_IDLE_MS = 90_000; // the engine sends a ping line every 20 s while a command is quiet
const TRANSFER_IDLE_MS = 10 * 60_000;
const BY_CHARS = 120;

// Codes of the relay itself (the codes of services/engine-exec.js pass through unchanged).
const RELAY_ERRORS = {
  ENGINE_EXEC_AUTH_REQUIRED: [401, 'The terminal headers X-T-Agent-Task, X-T-Agent-Terminal and X-T-Agent-Token are required'],
  ENGINE_EXEC_AUTH_INVALID: [403, 'The terminal token is not valid'],
  ENGINE_REQUIRED: [400, 'Name the linked engine'],
  ENGINE_NOT_FOUND: [404, 'No linked engine has this id or name'],
  ENGINE_EXEC_UNSUPPORTED: [501, 'The linked engine is too old to run commands for the main engine; update it first'],
  ENGINE_OFFLINE: [502, 'The linked engine cannot be reached'],
  ENGINE_UNAUTHORIZED: [502, 'The linked engine did not accept the token of this engine'],
  ENGINE_EXEC_FAILED: [502, 'The linked engine could not do it'],
};
const ALL_ERRORS = { ...ERRORS, ...RELAY_ERRORS };

function sendError(res, error) {
  const { status, body } = errorBody(error);
  res.status(status).set('Cache-Control', 'no-store').json(body);
}
function sendCode(res, code, message) {
  const known = ALL_ERRORS[code] || [500, code];
  res.status(known[0]).set('Cache-Control', 'no-store').json({ error: code, message: message || known[1] });
}
const closeIfUnread = (req, res) => { if (!req.complete) res.set('Connection', 'close'); };

const defaultSettings = () => require('../services/engine-exec-settings').engineExecSettings();
const defaultExec = () => require('../services/engine-exec').engineExec();
const defaultRule = () => require('../services/engine-exec-rule').createEngineExecRule();

// The size of an upload: Content-Length, else `?size=` (the tunnel of a service link drops Content-Length and sends the body in chunks).
function uploadSize(req) {
  const parse = value => (typeof value === 'string' && /^\d{1,13}$/.test(value) ? Number(value) : NaN);
  const header = req.get('content-length');
  const fromHeader = header === undefined ? undefined : parse(header);
  const fromQuery = req.query.size === undefined ? undefined : parse(req.query.size);
  if (Number.isNaN(fromHeader) || Number.isNaN(fromQuery)) throw failure('INVALID_ARGUMENT', 'The size must be a whole number');
  if (fromHeader !== undefined && fromQuery !== undefined && fromHeader !== fromQuery) throw failure('INVALID_ARGUMENT', 'Content-Length and size disagree');
  const size = fromHeader !== undefined ? fromHeader : fromQuery;
  if (size === undefined) throw failure('LENGTH_REQUIRED');
  return size;
}

// ── Engine side ──
function createEngineExecEngineRouters({ exec = defaultExec, settings = defaultSettings, rule = defaultRule, identity = () => require('../services/engine-identity').getEngineIdentity() } = {}) {
  // The switch, then the main-engine rule. `req.execCaller` is the name of the calling engine for the record.
  const gate = (req, res, next) => {
    if (!settings().enabled()) { closeIfUnread(req, res); return sendCode(res, 'ENGINE_EXEC_DISABLED'); }
    const verdict = rule().callerMayRunHere(req.engineAuth && req.engineAuth.tokenId);
    if (!verdict.allowed) {
      closeIfUnread(req, res);
      const main = verdict.main && verdict.main.name ? `Only the main engine (${verdict.main.name}) can run commands on other engines` : undefined;
      return sendCode(res, 'ENGINE_EXEC_NOT_MAIN', main);
    }
    req.execCaller = oneLine(verdict.from || (req.engineAuth && req.engineAuth.name) || '', 80) || null;
    next();
  };
  const byOf = value => (typeof value === 'string' ? oneLine(value, BY_CHARS) : '');

  const execRouter = express.Router();
  execRouter.use(gate);
  execRouter.get('/info', (req, res) => res.set('Cache-Control', 'no-store').json({ name: identity().name, ...exec().info(), running: exec().runLog.runningCount() }));
  execRouter.get('/runs', (req, res) => res.set('Cache-Control', 'no-store').json({ runs: exec().list() }));
  execRouter.post('/runs/:id/stop', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json({ run: exec().stop(req.params.id) }); } catch (error) { sendError(res, error); }
  });
  execRouter.post('/', express.json({ limit: JSON_LIMIT }), (req, res) => {
    let prepared;
    try { prepared = exec().prepare(req.body); } catch (error) { return sendError(res, error); }
    res.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.on('error', () => {});
    const caller = new AbortController();
    // The caller went away before the end: the command and what it started end too.
    res.on('close', () => { if (!res.writableEnded) caller.abort(); });
    const emit = event => res.write(`${JSON.stringify(event)}\n`);
    const drained = () => new Promise(resolve => { res.once('drain', resolve); res.once('close', resolve); });
    const handle = prepared.run({ by: byOf(req.body.by), from: req.execCaller, signal: caller.signal, drained }, emit);
    handle.done.then(() => res.end(), () => res.end());
  });
  // A body the JSON parser refused.
  execRouter.use((error, req, res, next) => {
    if (error && error.type === 'entity.too.large') return sendCode(res, 'INVALID_ARGUMENT', 'The request body is too large');
    if (error && error.type) return sendCode(res, 'INVALID_ARGUMENT', 'The request body is not valid JSON');
    return next(error);
  });

  const filesRouter = express.Router();
  filesRouter.use(gate);
  filesRouter.put('/', async (req, res) => {
    try {
      const size = uploadSize(req);
      const result = await exec().put({
        path: req.query.path, mode: req.query.mode, mkdir: req.query.mkdir === '1' || req.query.mkdir === 'true', size,
        by: byOf(req.query.by), from: req.execCaller,
      }, req);
      res.set('Cache-Control', 'no-store').json(result);
    } catch (error) { closeIfUnread(req, res); sendError(res, error); }
  });
  filesRouter.get('/', async (req, res) => {
    let opened;
    try { opened = await exec().get({ path: req.query.path, by: byOf(req.query.by), from: req.execCaller }); } catch (error) { return sendError(res, error); }
    res.status(200).set({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(opened.size), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.on('finish', () => opened.end('done'));
    res.on('close', () => { if (!res.writableFinished) { opened.stream.destroy(); opened.end('cancelled'); } });
    opened.stream.on('error', () => res.destroy());
    opened.stream.pipe(res);
  });
  return { exec: execRouter, files: filesRouter };
}

// ── Page side ──
function createEngineExecPageRouter({ settings = defaultSettings, exec = defaultExec } = {}) {
  const router = express.Router();
  router.get('/settings', (req, res) => res.json({ enabled: settings().enabled() }));
  router.put('/settings', (req, res) => {
    const enabled = req.body && req.body.enabled;
    if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'enabled must be true or false' });
    res.json(settings().setEnabled(enabled));
  });
  router.get('/recent', (req, res) => res.set('Cache-Control', 'no-store').json({ runs: exec().list() }));
  router.post('/recent/:id/stop', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json({ run: exec().stop(req.params.id) }); } catch (error) { sendError(res, error); }
  });
  return router;
}

// ── Local relay ──
const RELAY_PATHS = ['/engines', '/run', '/runs', '/stop', '/files'];

function transportFor(url) {
  const { TUNNEL_PROTOCOL, getHub } = require('../lib/service-link-tunnel');
  return url.protocol === TUNNEL_PROTOCOL ? getHub() : url.protocol === 'https:' ? https : http;
}
const defaultRequest = (...args) => require('../services/remote-client').request(...args);
function defaultTokenOf(row) {
  const { decryptToken } = require('../lib/token-crypto');
  return decryptToken(row.token_cipher, require('../config').sessionSecret);
}
function readSmall(response, max = 64 * 1024) {
  return new Promise(resolve => {
    const chunks = [];
    let length = 0;
    response.on('data', chunk => { length += chunk.length; if (length <= max) chunks.push(chunk); });
    response.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); } });
    response.on('error', () => resolve(null));
  });
}

function createEngineExecRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  exec = defaultExec,
  rule = defaultRule,
  request = defaultRequest,
  tokenOf = defaultTokenOf,
  openStream = (url, options, onResponse) => transportFor(url).request(url, options, onResponse),
  // The largest upload a linked engine behind a service link tunnel takes (null: the tunnel is down; undefined: not a tunnel).
  tunnelLimit = base => {
    const { isTunnelBase, linkIdOf, getHub } = require('../lib/service-link-tunnel');
    if (!isTunnelBase(base)) return undefined;
    return getHub().requestBodyLimit(linkIdOf(base));
  },
  infoTimeoutMs = INFO_TIMEOUT_MS,
  grants = undefined,
} = {}) {
  const router = express.Router();

  router.use(RELAY_PATHS, (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    // A scheduled script's grant never covers running commands on other devices (scope null: refused with TCLI_GRANT_SCOPE).
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'engine-exec', scope: null, what: 'commands on other devices', grants });
    if (checked.error) {
      closeIfUnread(req, res);
      if (/^GRANT_/.test(checked.error)) { const { status, code, message } = refusal(checked); return res.status(status).json({ error: code, message }); }
      return sendCode(res, `ENGINE_EXEC_${checked.error}`);
    }
    // This engine must be the main one (or none is marked) for its sessions to manage the others.
    const verdict = rule().thisEngineMayManage();
    if (!verdict.allowed) {
      closeIfUnread(req, res);
      return sendCode(res, 'ENGINE_EXEC_NOT_MAIN', verdict.main && verdict.main.name
        ? `Only the main engine (${verdict.main.name}) can run commands on other engines; use a session there` : undefined);
    }
    let title = '';
    try { const row = db.prepare('SELECT title FROM tasks WHERE id = ?').get(checked.task.id); title = row && row.title ? oneLine(row.title, 40) : ''; } catch { title = ''; }
    req.execOwner = checked.task.user_id;
    req.execBy = oneLine(`task ${checked.task.id}${title ? ` “${title}”` : ''}, terminal ${checked.terminalId}`, BY_CHARS);
    next();
  });

  const engineRows = owner => db.prepare('SELECT * FROM remote_servers WHERE owner_id = ? AND enabled = 1 ORDER BY created_at ASC, id ASC').all(owner);
  function findEngine(owner, value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const wanted = value.trim();
    const rows = engineRows(owner);
    if (/^\d+$/.test(wanted)) {
      const byId = rows.find(row => String(row.id) === String(Number(wanted)));
      if (byId) return byId;
    }
    const lower = wanted.toLowerCase();
    return rows.find(row => String(row.name || '').trim().toLowerCase() === lower) || null;
  }
  // The engine a request names, with its token; null after the answer was sent.
  function targetOf(req, res) {
    if (typeof req.query.engine !== 'string' || !req.query.engine.trim()) { closeIfUnread(req, res); sendCode(res, 'ENGINE_REQUIRED'); return null; }
    const row = findEngine(req.execOwner, req.query.engine);
    if (!row) { closeIfUnread(req, res); sendCode(res, 'ENGINE_NOT_FOUND'); return null; }
    let token;
    try { token = tokenOf(row); } catch { closeIfUnread(req, res); sendCode(res, 'ENGINE_UNAUTHORIZED'); return null; }
    return { row, token };
  }

  // An answer of the engine that is not a success, as one of ours: { status, body }.
  async function mapFailure(target, status, parsed) {
    if (!status) return { status: 502, body: { error: 'ENGINE_OFFLINE', message: RELAY_ERRORS.ENGINE_OFFLINE[1] } };
    if (parsed && typeof parsed.error === 'string' && ERRORS[parsed.error]) {
      return { status, body: { error: parsed.error, message: typeof parsed.message === 'string' ? parsed.message.slice(0, 500) : ERRORS[parsed.error][1] } };
    }
    if (status === 401) return { status: 502, body: { error: 'ENGINE_UNAUTHORIZED', message: RELAY_ERRORS.ENGINE_UNAUTHORIZED[1] } };
    let capabilities;
    try {
      const info = await request(target.row.base_url, '/v1/info', target.token, { timeoutMs: infoTimeoutMs });
      capabilities = info && Array.isArray(info.capabilities) ? info.capabilities : [];
    } catch (error) {
      return error.statusCode ? { status: 501, body: { error: 'ENGINE_EXEC_UNSUPPORTED', message: RELAY_ERRORS.ENGINE_EXEC_UNSUPPORTED[1] } }
        : { status: 502, body: { error: 'ENGINE_OFFLINE', message: RELAY_ERRORS.ENGINE_OFFLINE[1] } };
    }
    if (!capabilities.includes(CAPABILITY)) return { status: 501, body: { error: 'ENGINE_EXEC_UNSUPPORTED', message: RELAY_ERRORS.ENGINE_EXEC_UNSUPPORTED[1] } };
    return { status: status >= 400 && status < 600 ? status : 502, body: { error: 'ENGINE_EXEC_FAILED', message: RELAY_ERRORS.ENGINE_EXEC_FAILED[1] } };
  }
  const sendMapped = (res, mapped) => res.status(mapped.status).set('Cache-Control', 'no-store').json(mapped.body);

  // A small JSON call to the engine, its answer passed on.
  async function forwardJson(req, res, method, route, { query, body } = {}) {
    const target = targetOf(req, res);
    if (!target) return;
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(query || {})) if (typeof value === 'string') search.set(name, value);
    try {
      const answer = await request(target.row.base_url, `${route}${search.toString() ? `?${search}` : ''}`, target.token, { method, ...(body ? { body } : {}), timeoutMs: META_TIMEOUT_MS });
      res.set('Cache-Control', 'no-store').json(answer);
    } catch (error) { sendMapped(res, await mapFailure(target, error.statusCode, error.peerBody)); }
  }

  router.get('/engines', async (req, res) => {
    const rows = engineRows(req.execOwner);
    const engines = await Promise.all(rows.map(async row => {
      const base = { id: String(row.id), name: row.name, online: false, supported: false, disabled: false, allowed: true, home: null, platform: null, shell: null };
      let token;
      try { token = tokenOf(row); } catch { return { ...base, error: 'ENGINE_UNAUTHORIZED' }; }
      try {
        const info = await request(row.base_url, '/v1/exec/info', token, { timeoutMs: infoTimeoutMs });
        return {
          ...base, name: row.name || info.name, online: true, supported: true,
          home: typeof info.home === 'string' ? info.home : null, platform: typeof info.platform === 'string' ? info.platform : null,
          shell: typeof info.shell === 'string' ? info.shell : null, running: Number.isInteger(info.running) ? info.running : 0,
        };
      } catch (error) {
        if (!error.statusCode) return { ...base, error: 'ENGINE_OFFLINE' };
        const code = error.peerBody && error.peerBody.error;
        if (code === 'ENGINE_EXEC_DISABLED') return { ...base, online: true, supported: true, disabled: true, error: code };
        if (code === 'ENGINE_EXEC_NOT_MAIN') return { ...base, online: true, supported: true, allowed: false, error: code };
        if (error.statusCode === 401) return { ...base, online: true, error: 'ENGINE_UNAUTHORIZED' };
        return { ...base, online: true, error: 'ENGINE_EXEC_UNSUPPORTED' };
      }
    }));
    res.set('Cache-Control', 'no-store').json({ engines });
  });

  router.get('/runs', (req, res) => forwardJson(req, res, 'GET', '/v1/exec/runs'));
  router.post('/stop', (req, res) => {
    if (typeof req.query.id !== 'string' || !/^[A-Za-z0-9]{1,40}$/.test(req.query.id)) return sendCode(res, 'INVALID_ARGUMENT', 'id is the run id');
    return forwardJson(req, res, 'POST', `/v1/exec/runs/${req.query.id}/stop`, { body: {} });
  });

  // ── Run: the NDJSON answer of the engine is passed on line by line, and its exit line closes our record ──
  router.post('/run', express.json({ limit: JSON_LIMIT }), (req, res) => {
    const target = targetOf(req, res);
    if (!target) return;
    const given = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (typeof given.command !== 'string' || !given.command.trim()) return sendCode(res, 'COMMAND_REQUIRED');
    const timeout = given.timeout_s !== undefined ? given.timeout_s : given.timeoutS;
    const payload = Buffer.from(JSON.stringify({
      command: given.command,
      ...(given.cwd !== undefined ? { cwd: given.cwd } : {}),
      ...(timeout !== undefined ? { timeoutS: timeout } : {}),
      ...(given.env !== undefined ? { env: given.env } : {}),
      ...(given.stdin !== undefined ? { stdin: given.stdin } : {}),
      by: req.execBy,
    }));
    const record = exec().runLog.begin({ kind: 'exec', direction: 'out', engine: target.row.name, by: req.execBy, command: given.command, cwd: typeof given.cwd === 'string' ? given.cwd : '~' });
    let remoteId = null;
    let upstream = null;
    let settled = false;
    let exit = null;
    const settle = (patch) => { if (settled) return; settled = true; record.finish(patch); };
    record.setAbort(() => {
      // Stop: the engine ends the command and the answer closes with its exit line; without a known id the request itself is cut.
      if (remoteId) request(target.row.base_url, `/v1/exec/runs/${remoteId}/stop`, target.token, { method: 'POST', body: {}, timeoutMs: META_TIMEOUT_MS }).catch(() => { if (upstream) upstream.destroy(); });
      else if (upstream) upstream.destroy();
    });
    const url = new URL('/v1/exec', `${target.row.base_url}/`);
    upstream = openStream(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json', 'Content-Length': String(payload.length), Accept: 'application/x-ndjson' },
      timeout: HEAD_TIMEOUT_MS,
    }, async response => {
      if (response.statusCode !== 200) {
        const parsed = await readSmall(response);
        const mapped = await mapFailure(target, response.statusCode, parsed);
        settle({ status: 'failed', error: mapped.body.error });
        return sendMapped(res, mapped);
      }
      upstream.setTimeout(RUN_IDLE_MS);
      res.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      let pending = '';
      const noteLine = line => {
        let event = null;
        try { event = JSON.parse(line); } catch { return; }
        if (event && event.type === 'started' && typeof event.id === 'string') remoteId = event.id;
        else if (event && event.type === 'exit') exit = event;
      };
      response.setEncoding('utf8');
      response.on('data', chunk => {
        pending += chunk;
        let index;
        while ((index = pending.indexOf('\n')) >= 0) { noteLine(pending.slice(0, index)); pending = pending.slice(index + 1); }
        if (pending.length > 2 * 1024 * 1024) pending = ''; // no line is that long; never keep a runaway line
        if (res.write(chunk) === false) { response.pause(); res.once('drain', () => response.resume()); }
      });
      response.on('end', () => {
        if (pending.trim()) noteLine(pending);
        if (exit) {
          const status = exit.timed_out ? 'timeout' : exit.stopped ? 'stopped' : exit.error ? 'failed' : 'exited';
          settle({ status, code: exit.code === undefined ? null : exit.code, signal: exit.signal || null, ms: exit.ms, stdoutBytes: exit.stdout_bytes || 0, stderrBytes: exit.stderr_bytes || 0, truncated: Boolean(exit.truncated), error: exit.error || null });
        } else settle({ status: 'failed', error: 'ENGINE_OFFLINE' });
        res.end();
      });
      response.on('error', () => { settle({ status: 'failed', error: 'ENGINE_OFFLINE' }); res.end(); });
      response.on('aborted', () => { settle({ status: 'failed', error: 'ENGINE_OFFLINE' }); res.end(); });
    });
    upstream.on('timeout', () => upstream.destroy(new Error('REMOTE_TIMEOUT')));
    upstream.on('error', async () => {
      settle({ status: 'failed', error: 'ENGINE_OFFLINE' });
      if (!res.headersSent) sendMapped(res, await mapFailure(target, 0)); else res.end();
    });
    // The caller of the relay (tcli) went away: the request to the engine is cut, and the engine ends the command.
    res.on('close', () => { if (!res.writableEnded) { settle({ status: 'cancelled', error: null }); upstream.destroy(); } });
    upstream.end(payload);
  });

  // ── Files ──
  const tunnelRefusal = (target, size) => {
    const limit = tunnelLimit(target.row.base_url);
    if (limit === undefined) return null;
    if (limit === null) return 'ENGINE_OFFLINE';
    return size > limit ? 'TOO_LARGE' : null;
  };
  router.put('/files', (req, res) => {
    const target = targetOf(req, res);
    if (!target) return;
    let size;
    try { size = uploadSize(req); if (typeof req.query.path !== 'string' || !req.query.path) throw failure('INVALID_PATH'); } catch (error) { closeIfUnread(req, res); return sendError(res, error); }
    const refused = tunnelRefusal(target, size);
    if (refused) { closeIfUnread(req, res); return sendCode(res, refused, refused === 'TOO_LARGE' ? 'Through its service link tunnel the linked engine takes smaller files; update T-Agent there' : undefined); }
    const query = new URLSearchParams({ path: req.query.path, size: String(size), by: req.execBy });
    if (typeof req.query.mode === 'string') query.set('mode', req.query.mode);
    if (req.query.mkdir === '1' || req.query.mkdir === 'true') query.set('mkdir', '1');
    const record = exec().runLog.begin({ kind: 'put', direction: 'out', engine: target.row.name, by: req.execBy, path: req.query.path });
    let answered = false;
    let sent = 0;
    const url = new URL(`/v1/files?${query}`, `${target.row.base_url}/`);
    const upstream = openStream(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size), Accept: 'application/json' },
      timeout: TRANSFER_IDLE_MS,
    }, async response => {
      answered = true;
      const parsed = await readSmall(response);
      if (response.statusCode === 200 && parsed && typeof parsed === 'object') {
        record.finish({ status: 'exited', code: 0, bytes: parsed.bytes === undefined ? sent : parsed.bytes });
        return res.set('Cache-Control', 'no-store').json(parsed);
      }
      const mapped = await mapFailure(target, response.statusCode, parsed);
      record.finish({ status: 'failed', error: mapped.body.error, bytes: 0 });
      closeIfUnread(req, res);
      return sendMapped(res, mapped);
    });
    record.setAbort(() => upstream.destroy(new Error('STOPPED')));
    upstream.on('timeout', () => upstream.destroy(new Error('REMOTE_TIMEOUT')));
    upstream.on('error', async () => {
      if (answered) return;
      answered = true;
      record.finish({ status: 'failed', error: 'ENGINE_OFFLINE', bytes: 0 });
      if (!res.headersSent) sendMapped(res, await mapFailure(target, 0));
    });
    // Backpressure on both transports: a direct connection's socket, or the tunnel stream's credit (write() is false once a window is queued).
    req.on('data', chunk => {
      sent += chunk.length;
      record.add({ bytes: sent });
      if (upstream.write(chunk) === false && typeof req.pause === 'function') { req.pause(); upstream.once('drain', () => req.resume()); }
    });
    req.on('end', () => upstream.end());
    req.on('close', () => { if (!req.complete && !answered) upstream.destroy(new Error('CLIENT_GONE')); });
  });

  router.get('/files', (req, res) => {
    const target = targetOf(req, res);
    if (!target) return;
    if (typeof req.query.path !== 'string' || !req.query.path) return sendCode(res, 'INVALID_PATH');
    const record = exec().runLog.begin({ kind: 'get', direction: 'out', engine: target.row.name, by: req.execBy, path: req.query.path });
    let sent = 0;
    let closed = false;
    const url = new URL(`/v1/files?${new URLSearchParams({ path: req.query.path, by: req.execBy })}`, `${target.row.base_url}/`);
    const upstream = openStream(url, {
      method: 'GET', headers: { Authorization: `Bearer ${target.token}`, Accept: '*/*' }, timeout: HEAD_TIMEOUT_MS,
    }, async response => {
      if (response.statusCode !== 200) {
        const mapped = await mapFailure(target, response.statusCode, await readSmall(response));
        record.finish({ status: 'failed', error: mapped.body.error, bytes: 0 });
        return sendMapped(res, mapped);
      }
      upstream.setTimeout(TRANSFER_IDLE_MS);
      res.status(200).set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      if (response.headers['content-length']) res.set('Content-Length', response.headers['content-length']);
      const expected = response.headers['content-length'] === undefined ? null : Number(response.headers['content-length']);
      response.on('data', chunk => { sent += chunk.length; record.add({ bytes: sent }); });
      response.on('end', () => {
        if (closed) return;
        closed = true;
        if (expected !== null && sent !== expected) record.finish({ status: 'failed', error: 'INCOMPLETE_DOWNLOAD', bytes: sent });
        else record.finish({ status: 'exited', code: 0, bytes: sent });
      });
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    record.setAbort(() => upstream.destroy(new Error('STOPPED')));
    upstream.on('timeout', () => upstream.destroy(new Error('REMOTE_TIMEOUT')));
    upstream.on('error', async () => {
      if (!closed) { closed = true; record.finish({ status: 'failed', error: 'ENGINE_OFFLINE', bytes: sent }); }
      if (!res.headersSent) sendMapped(res, await mapFailure(target, 0)); else res.destroy();
    });
    res.on('close', () => { if (!closed) { closed = true; record.finish({ status: 'failed', error: 'INCOMPLETE_DOWNLOAD', bytes: sent }); } upstream.destroy(); });
    upstream.end();
  });

  return router;
}

module.exports = {
  CAPABILITY, RELAY_ERRORS, RELAY_PATHS, createEngineExecEngineRouters, createEngineExecRelayRouter, createEngineExecPageRouter, uploadSize,
};
