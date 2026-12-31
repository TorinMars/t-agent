// Routes of the browser extension ("Browser extension" in docs/design/browser-extension.md; services/browser-bridge.js, services/browser-recordings.js). Three routers:
//  - pair:  POST /api/browser-ext/pair, for the extension's options page. No login (the one-time code is the credential), so server.js mounts
//           it before the session and the gates. This machine only (anything else gets the 404 of an unknown route), and from an extension
//           page or a program without an Origin (a web page's Origin gets 403). CORS answers for chrome-extension:// origins.
//  - bookmarks: POST /api/browser-ext/bookmarks, the app's bookmark sync (its pairing token; this machine only; before the session like pair).
//  - page:  /api/browser-ext (behind the login): GET (paired browsers with their kind, online state, the extension folder, default_kind, app_installed, app_profile_dir), POST /pair-code,
//           POST /app-pairing-file (2.6, this machine only), PUT /default { default },
//           PATCH /:browser_id { name }, DELETE /:browser_id (revokes; the open socket is closed with 4401), GET /phones and DELETE /phones/:id (the
//           phones that sync bookmarks, routes/phone-bookmarks.js).
//  - relay: /api/tcli/browser/* for `tcli browser` (scripts/tcli-browser.js): the terminal hook token in X-T-Agent-Task, X-T-Agent-Terminal and
//           X-T-Agent-Token (lib/terminal-relay-auth.js) from this machine, mounted like the OSS relay before the body parsers and the gates.
//           A request without those headers, or not from this machine, is passed on untouched (and meets the login gate).
//           Commands: POST /cmd (a held command with accept_pending answers 202 { pending } at once), GET /cmd/:wait_id?wait_ms=N (the long poll
//           of a wait, 200 the result, 202 still pending; lib/browser-waits.js).
//           Recordings: GET /recordings, /recordings/:id, /recordings/:id/items[?kind&type&source&url&status&tab&limit&offset] (JSON lines),
//           /recordings/:id/requests[?type&all&url&status&tab&limit&offset] (merged requests, JSON lines), /recordings/:id/frames/:n (a
//           picture of a recording made with --frames, image/jpeg), DELETE /recordings/:id.
// Errors are JSON { error, message }. Answers are never cached and never logged.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const express = require('express');
const { parseItemFilter, parseRequestOptions } = require('../lib/browser-recording-query');
const { createBrowserWaits } = require('../lib/browser-waits');
const { APP_ORIGIN } = require('../services/browser-bridge');
const { INTERNAL } = require('../lib/internal-request');
const remoteRules = require('../lib/browser-remote-rules');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

const EXTENSION_DIR = path.resolve(__dirname, '..', 'extensions', 'chrome');
const CMD_BODY_LIMIT = '8mb';
// The second name is the app before it was renamed (3.9.5 and older of t-browser); such a copy can still be installed.
const APP_BUNDLES = ['T-Browser.app', 'T-Agent Browser.app'];

// 2.7: where the app is on this computer (the folders t-browser's build script installs to), and its profile folder as the app itself makes it.
function appFacts({ home = os.homedir(), platform = process.platform, exists = fs.existsSync } = {}) {
  const dirs = [path.join(home, 'Applications'), '/Applications'];
  const installed = platform === 'darwin' && dirs.some(dir => APP_BUNDLES.some(bundle => exists(path.join(dir, bundle))));
  return { app_installed: installed, app_profile_dir: installed ? path.join(home, 'Library', 'Application Support', 'T-Agent Browser', 'Default') : '' };
}

// The title of the task a script runs in (the label of its session in the extension).
function taskTitleOf(db, taskId) {
  try { const row = db.prepare('SELECT title FROM tasks WHERE id = ?').get(taskId); return row && row.title ? String(row.title).slice(0, 80) : ''; } catch { return ''; }
}

function sendError(res, error) {
  const status = Number.isInteger(error && error.status) ? error.status : 500;
  const code = (error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(error.code)) ? error.code : 'INTERNAL_ERROR';
  const message = status >= 500 && code === 'INTERNAL_ERROR' ? 'Internal error' : String((error && error.message) || code);
  res.status(status).set('Cache-Control', 'no-store').json({ error: code, message });
}
const jsonErrors = (error, req, res, next) => {
  if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'TOO_LARGE', message: 'The request body is too large' });
  if (error && error.type) return res.status(400).json({ error: 'BAD_JSON', message: 'Invalid JSON body' });
  return next(error);
};

// ── Pairing (before the session and the gates) ──
function createBrowserPairRouter({ bridge, isLocal = fromThisMachine } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!isLocal(req)) return res.status(404).type('text').send('Not Found');
    const origin = req.get('origin');
    if (origin !== undefined && origin !== APP_ORIGIN && !/^chrome-extension:\/\/[a-z0-9-]{1,64}$/i.test(origin)) {
      return res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED', message: 'Pairing is only accepted from the T-Agent browser extension or the T-Browser app' });
    }
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Methods', 'POST');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.set('Access-Control-Max-Age', '600');
    }
    res.set('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'METHOD_NOT_ALLOWED', message: 'Use POST' });
    return next();
  });
  router.post('/', express.json({ limit: '16kb' }), (req, res) => {
    try { res.json(bridge().pair(req.body || {})); } catch (error) { sendError(res, error); }
  });
  router.use(jsonErrors);
  return router;
}

// ── Bookmark sync of the app (item E.2; before the session and the gates) ──
// The app's pairing token as `Authorization: Bearer`, this machine only, no web Origin. "Bookmark sync" in docs/design/browser-app-data.md.
// GET -> { digests, total, limit } (one digest per bucket); POST /chunks { buckets, records } merges the records and answers { records (the engine's,
// of those buckets), skipped }. POST / { records } is an app without buckets: merges and answers { records (the whole set), skipped }.
function createBrowserBookmarksRouter({ bridge, bookmarks, isLocal = fromThisMachine } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!isLocal(req)) return res.status(404).type('text').send('Not Found');
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin !== undefined && origin !== APP_ORIGIN) return res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED', message: 'Only the T-Browser app may sync bookmarks' });
    if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST' });
    const match = /^Bearer (\S{1,200})$/.exec(req.get('authorization') || '');
    try {
      if (!match || !bridge().isAppToken(match[1])) return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Pair T-Browser again' });
    } catch (error) { return sendError(res, error); }
    return next();
  });
  router.get('/', (req, res) => {
    try {
      const store = bookmarks();
      return res.json({ digests: store.digests(), total: store.total(), limit: store.maxRecords });
    } catch (error) { return sendError(res, error); }
  });
  const body = express.json({ limit: '32mb' });
  router.post('/chunks', body, (req, res) => {
    try {
      const { buckets, records } = req.body || {};
      if (!Array.isArray(buckets) || !Array.isArray(records)) return res.status(400).json({ error: 'BAD_PARAMS', message: 'buckets and records must be lists' });
      const store = bookmarks();
      const { skipped } = store.receive(records);
      return res.json({ records: store.recordsIn(buckets.filter(Number.isInteger)), skipped });
    } catch (error) { return sendError(res, error); }
  });
  router.post('/', body, (req, res) => {
    try {
      if (!req.body || !Array.isArray(req.body.records)) return res.status(400).json({ error: 'BAD_PARAMS', message: 'records must be a list' });
      return res.json(bookmarks().syncFromApp(req.body.records));
    } catch (error) { return sendError(res, error); }
  });
  router.use(jsonErrors);
  return router;
}

// ── The page (behind the login) ──
function createBrowserPageRouter({ bridge, extensionDir = EXTENSION_DIR, localUrl = () => null, isLocal = fromThisMachine, appInfo = appFacts,
  // Another computer's browser: the switch's state (services/browser-remote-access.js) and the client of linked computers
  // (services/browser-remote-client.js). server.js gives both; without them there is no such part.
  access = null,
  remote = null,
  // The phones that sync their bookmarks with this engine (services/phone-bookmarks.js).
  phones = () => require('../services/phone-bookmarks').getPhoneBookmarks(),
} = {}) {
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', (req, res) => {
    const status = bridge().status();
    const shared = access ? access().read() : null;
    res.json({
      ...status,
      ...(shared ? { remote_access: { enabled: shared.enabled, last_use: shared.last_use } } : {}),
      extension_dir: extensionDir,
      extension_present: fs.existsSync(path.join(extensionDir, 'manifest.json')),
      server_url: localUrl(),
      ...appInfo(),
    });
  });
  // 2.6: writes the one-time pairing file of the app into the data home (mode 0600, 5 minutes, single use). The code is never in the answer:
  // only a program of this user that can read the file gets it. This machine only.
  router.post('/app-pairing-file', (req, res) => {
    if (!isLocal(req)) return res.status(403).json({ error: 'LOCAL_ONLY', message: 'The pairing file is written on this machine only' });
    try { res.json(bridge().createAppPairingFile()); } catch (error) { sendError(res, error); }
  });
  // 2.6: which kind of browser a session uses when both are online (browser_default_v1): { default: 'extension' | 'app' | null }.
  // Also the T-Browser of a linked computer: { default: 'linked', computer: '<its instance id>' }.
  router.put('/default', express.json({ limit: '1kb' }), async (req, res) => {
    try {
      const body = req.body || {};
      if (body.default !== 'linked' || !remote) return res.json(bridge().setDefaultKind(body.default));
      const found = (await remote().linked()).find(item => item.instance_id === body.computer);
      if (!found) return res.status(400).json({ error: 'BAD_PARAMS', message: 'No linked computer with a browser has this id' });
      return res.json(bridge().setDefaultKind('linked', { instance_id: found.instance_id, name: found.computer }));
    } catch (error) { return sendError(res, error); }
  });
  // The browsers of linked computers (asks them; services/browser-remote-client.js).
  router.get('/linked', async (req, res) => {
    try { res.json({ computers: remote ? await remote().linked({ fresh: true }) : [] }); } catch (error) { sendError(res, error); }
  });
  // "Let my other computers use this browser". Only the signed-in person on this computer's own page: a route run for an agent session
  // (lib/internal-request.js: `tcli settings`) and a request with a terminal's headers are refused, and no linked engine has a way to this path
  // (it is not on the list of routes/device-settings.js).
  router.put('/remote-access', express.json({ limit: '1kb' }), (req, res, next) => {
    if (!access) return next();
    const terminal = ['x-t-agent-task', 'x-t-agent-terminal', 'x-t-agent-token', 'x-t-agent-grant'].some(name => req.get(name) !== undefined);
    if (req[INTERNAL] || terminal) return res.status(403).json({ error: 'PERSON_ONLY', message: 'Only the person changes this, on this computer’s own page' });
    if (typeof (req.body && req.body.enabled) !== 'boolean') return res.status(400).json({ error: 'BAD_PARAMS', message: 'enabled must be true or false' });
    return res.json(access().setEnabled(req.body.enabled));
  });
  router.get('/phones', (req, res) => {
    try { res.json({ phones: phones().list() }); } catch (error) { sendError(res, error); }
  });
  // Removes a phone: its token stops working, and the phone does not ask for a new one by itself.
  router.delete('/phones/:id', (req, res) => {
    try {
      if (!phones().remove(req.params.id)) return res.status(404).json({ error: 'PHONE_NOT_FOUND', message: 'There is no such phone' });
      return res.json({ ok: true });
    } catch (error) { return sendError(res, error); }
  });
  router.post('/pair-code', (req, res) => {
    try { res.json(bridge().createPairCode()); } catch (error) { sendError(res, error); }
  });
  router.patch('/:browserId', (req, res) => {
    try { res.json(bridge().rename(req.params.browserId, req.body && req.body.name)); } catch (error) { sendError(res, error); }
  });
  router.delete('/:browserId', (req, res) => {
    try { res.json(bridge().remove(req.params.browserId)); } catch (error) { sendError(res, error); }
  });
  return router;
}

// ── tcli relay (before the body parsers, the session and the gates) ──
function createBrowserRelayRouter({
  bridge,
  recordings,
  db = null,
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  grants = undefined,
  remote = null,
} = {}) {
  const router = express.Router();
  const waits = createBrowserWaits();
  // The linked computer a command goes to ({ instance_id, name }), or null for a browser of this computer. A named browser goes where it is; with
  // none named, the choice of "Agent sessions use".
  async function routeOf(browserId) {
    if (browserId === undefined || browserId === null || browserId === '') return bridge().defaultComputer ? bridge().defaultComputer() : null;
    if ((bridge().status().browsers || []).some(item => item.browser_id === browserId)) return null;
    return remote && typeof browserId === 'string' ? remote().ownerOf(browserId) : null;
  }
  // The same shape as bridge.command, on whichever computer.
  async function run(method, params, options) {
    const given = params === undefined || params === null ? {} : params;
    const plain = typeof given === 'object' && !Array.isArray(given);
    const target = plain ? await routeOf(given.browser_id) : null;
    if (!target) return bridge().command(method, given, options);
    const { workflow, ...rest } = options;
    if (workflow) throw Object.assign(new Error(remoteRules.unsupportedMessage('Running a workflow', target.name)), { code: 'REMOTE_UNSUPPORTED', status: 400 });
    return remote().command(target, method, given, rest);
  }
  router.use((req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db: db || require('../db'), verifyToken, relay: 'browser', scope: 'browser', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    // A scheduled script (a grant) is ONE fixed session of the browser extension: the same key on every run, so "Always allow" rules carry over
    // ("Schedule session" in docs/design/browser-permissions.md). Its labels are the scheduled task's title and the script's task.
    req.terminalContext = checked.grant
      ? { task_id: checked.task.id, terminal_id: checked.grant.id, grant_id: checked.grant.id, labels: { name: checked.grant.item_title, task_title: taskTitleOf(db || require('../db'), checked.task.id) } }
      : { task_id: checked.task.id, terminal_id: checked.terminalId };
    res.set('Cache-Control', 'no-store');
    return next();
  });

  // With the browsers of linked computers; when one of those is the choice, `connected` says whether that one can be used now.
  router.get('/status', async (req, res) => {
    const status = bridge().status();
    let linked = [];
    try { linked = remote ? await remote().linked() : []; } catch { linked = []; }
    const chosen = status.default_computer || null;
    const target = chosen ? linked.find(item => item.instance_id === chosen.instance_id) : null;
    res.json({ ...status, ...(chosen ? { connected: Boolean(target && target.state === 'online') } : {}), linked });
  });

  router.post('/cmd', express.json({ limit: CMD_BODY_LIMIT }), async (req, res) => {
    const body = req.body || {};
    const timeoutMs = body.timeout_ms === undefined ? undefined : Number(body.timeout_ms);
    if (timeoutMs !== undefined && !Number.isFinite(timeoutMs)) return res.status(400).json({ error: 'BAD_PARAMS', message: 'timeout_ms must be a number' });
    // Without accept_pending (an older tcli, or a caller that does not want the long wait) the request waits as it always did.
    if (body.accept_pending !== true) {
      try {
        const result = await run(body.method, body.params, { timeoutMs, context: req.terminalContext, workflow: body.workflow === true });
        return res.json(result);
      } catch (error) { return sendError(res, error); }
    }
    // 1.2.0: a held command is answered 202 with its wait; the result comes from GET /cmd/:wait_id, or here when it ends before the question.
    const owner = `${req.terminalContext.task_id}|${req.terminalContext.terminal_id}`;
    let answered = false;
    let wait = null;
    const promise = run(body.method, body.params, {
      timeoutMs, context: req.terminalContext, workflow: body.workflow === true,
      onHeld: held => {
        if (wait) { waits.setHeld(wait, held); return; }
        if (answered) return;
        wait = waits.add(owner, promise, held);
        if (!wait) return; // too many waits: the request simply stays open
        answered = true;
        res.status(202).json({ pending: waits.pendingOf(wait) });
      },
      onResumed: () => { if (wait) waits.setHeld(wait, null); },
    });
    promise.then(result => { if (!answered) { answered = true; res.json(result); } }, error => { if (!answered) { answered = true; sendError(res, error); } });
  });

  // The long poll of a wait: its result once the command ends, or 202 with the pending approval. Only the terminal that sent the command may ask.
  router.get('/cmd/:waitId', async (req, res) => {
    let waitMs = 25_000;
    if (req.query.wait_ms !== undefined) {
      if (!/^\d+$/.test(String(req.query.wait_ms)) || Number(req.query.wait_ms) > 30_000) {
        return res.status(400).json({ error: 'BAD_PARAMS', message: 'wait_ms must be a whole number 0 to 30000' });
      }
      waitMs = Number(req.query.wait_ms);
    }
    const owner = `${req.terminalContext.task_id}|${req.terminalContext.terminal_id}`;
    const wait = waits.get(req.params.waitId, owner);
    if (!wait) return res.status(404).json({ error: 'WAIT_NOT_FOUND', message: 'There is no such waiting command of this terminal' });
    const done = await waits.settled(wait, waitMs);
    if (!done) return res.status(202).json({ pending: waits.pendingOf(wait) });
    if (wait.ok) return res.json(wait.result);
    return sendError(res, wait.error);
  });

  router.get('/recordings', (req, res) => {
    try { res.json({ recordings: recordings().list() }); } catch (error) { sendError(res, error); }
  });
  router.get('/recordings/:id', (req, res) => {
    try { res.json(recordings().get(req.params.id)); } catch (error) { sendError(res, error); }
  });
  // Without a filter the file as it is (what tcli before the filters asks for); with kind, type, source, url, status, limit or offset only the
  // matching lines, marked with X-T-Agent-Filtered so tcli knows it need not filter again ("Reading recordings" in docs/design/tcli.md).
  router.get('/recordings/:id/items', (req, res) => {
    let filter;
    let stream;
    try {
      filter = parseItemFilter(req.query);
      if (filter) {
        const lines = recordings().filterItems(req.params.id, filter);
        stream = Readable.from((async function* withNewlines() { for await (const line of lines) yield `${line}\n`; })());
      }
      else stream = recordings().itemsStream(req.params.id);
    } catch (error) { return sendError(res, error); }
    res.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...(filter ? { 'X-T-Agent-Filtered': '1' } : {}) });
    stream.on('error', () => res.destroy());
    res.on('close', () => { if (typeof stream.destroy === 'function') stream.destroy(); });
    return stream.pipe(res);
  });
  // Request and response merged per request (JSON lines), static files left out unless all=1 or type names them; X-T-Agent-Left-Out counts them.
  router.get('/recordings/:id/requests', async (req, res) => {
    try {
      const options = parseRequestOptions(req.query);
      const { requests, left_out: leftOut } = await recordings().requests(req.params.id, options);
      res.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'X-T-Agent-Left-Out': String(leftOut) });
      return Readable.from(requests.map(entry => `${JSON.stringify(entry)}\n`)).pipe(res);
    } catch (error) { return res.headersSent ? res.destroy() : sendError(res, error); }
  });
  // One picture of a recording made with --frames (`tcli browser record export`): the JPEG as it is stored.
  router.get('/recordings/:id/frames/:n', (req, res) => {
    let picture;
    try { picture = recordings().frame(req.params.id, req.params.n); } catch (error) { return sendError(res, error); }
    res.status(200).set({ 'Content-Type': 'image/jpeg', 'Content-Length': String(picture.bytes), 'X-Content-Type-Options': 'nosniff' });
    const stream = fs.createReadStream(picture.file);
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  });
  router.delete('/recordings/:id', (req, res) => {
    try { res.json(recordings().remove(req.params.id)); } catch (error) { sendError(res, error); }
  });

  // Downloads of a session ("Downloads" in docs/design/browser-downloads.md).
  // Downloads and workflow runs do not cross computers yet: refused before they could reach a browser here.
  const hereOnly = word => async (req, res, next) => {
    try {
      const browser = (req.query && req.query.browser) || (req.body && req.body.browser_id);
      const target = await routeOf(browser);
      if (!target) return next();
      return res.status(400).json({ error: 'REMOTE_UNSUPPORTED', message: remoteRules.unsupportedMessage(word, target.name) });
    } catch (error) { return sendError(res, error); }
  };
  router.get('/downloads/:id/file', hereOnly('Downloads'));
  router.post('/workflows/:id/runs', express.json({ limit: '256kb' }), hereOnly('Running a workflow'));
  require('./browser-downloads').mountDownloadRoutes(router, { bridge, sendError });
  require('./browser-workflows').mountWorkflowRelay(router, { bridge, recordings, sendError });

  router.use(jsonErrors);
  // An authenticated request for a route tcli does not have is answered here, not passed on to the login gate.
  router.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli browser has no such route; update tcli or T-Agent' }));
  return router;
}

module.exports = { createBrowserBookmarksRouter, createBrowserPairRouter, createBrowserPageRouter, createBrowserRelayRouter, EXTENSION_DIR, appFacts };
