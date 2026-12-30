// The bridge to the T-Agent browser extension ("Browser extension" in docs/design/browser-extension.md; the extension itself is extensions/chrome/). It holds:
//  - pairing: a one-time code (8 characters of PAIR_ALPHABET, 5 minutes, single use, kept in memory only) that the extension's options page
//    trades for a token (POST /api/browser-ext/pair, routes/browser-ext.js). The token (`tab_` + 32 random bytes, base64url) is given out
//    once; only its SHA-256 is kept, in system_state `browser_ext_v1` (a JSON list of { browser_id, name, token_hash, created_at,
//    last_seen_at, version, user_agent, kind }), so there is no schema change (kind: `extension` | `app`, 2.6; a row without one is an extension);
//  - the WebSocket /api/browser-ext/ws (server.js hands the upgrade here): this machine only, Origin chrome-extension://..., then a `hello`
//    with the token within 10 s, `welcome` back. Close codes: 4400 no or bad hello, 4401 bad or revoked token, 4408 silent for 60 s,
//    4409 replaced by a newer socket of the same browser, 4426 protocol not supported. Pings get pongs;
//  - commands: `{ type: 'cmd', id: 'c_<n>', method, params, timeout_ms }` to the extension, its `result` back, with a timeout of our own
//    (BROWSER_TIMEOUT) a little after the one we gave it; only the methods of METHODS are sent (METHOD_NOT_ALLOWED), to the browser
//    named by params.browser_id or else to the one that connected last (BROWSER_NOT_CONNECTED when there is none); a method or a newer
//    option (PARAM_FEATURES) the extension's hello does not list is refused with UNKNOWN_METHOD;
//  - events: tab.handed / tab.released / tab.closed / tab.used / tab.touched (the person looked at a tab the agent is using: stored only) / tab.opened / tab.replaced / tab.adopted (kept as the last few per browser for
//    the status; tab.opened is a tab a recorded tab opened, handed to the tab care with its opener; tab.replaced { from, to } is the same tab
//    under a new id; tab.adopted a tab of T-Agent's own window that the extension took back), record.items and
//    record.stopped (services/browser-recordings.js, which redacts again before it writes);
//  - sessions and requests ("Wire: sessions and requests" in docs/design/browser-permissions.md): the welcome lists `features` (session.bind, ext.req),
//    the `engine` and the `own_origins`; a command of a terminal carries a top-level `session` (key `<engine instance id>|<task id>|<terminal id>`,
//    proven by the hook token and never taken from a request body) for an extension that lists session.bind; the extension may send
//    `{ type: 'req', id: 'q_<n>', method, params }` and gets `res` (handlers: bridge.onRequest, registered by services/browser-sessions.js);
//    every well-formed event reaches the listeners of bridge.onEvent, and the last tab.state of each tab is kept;
//  - approvals (extension 1.2.0): a connection that lists `approval` gets `approval` in the welcome and, for a command of a session, the session's
//    saved rules as the top-level `rules`; input.upload carries `files_info` (names and sizes) for the question. While the person decides, the
//    extension sends cmd.held / cmd.resumed: the command's timeout is put off and onHeld / onResumed tell the relay (routes/browser-ext.js), which
//    answers 202 with a wait (lib/browser-waits.js) that GET /cmd/:wait_id reads later;
//  - the care of T-Agent's tabs (services/browser-tab-care.js): which terminal used which tab, closed when the agent's turn ended, the terminal
//    closed or the tab sat idle ("Closing T-Agent's tabs" in docs/design/browser-extension.md); only for an extension that lists `close.auto`;
//  - the extension's own update: a hello from an unpacked extension older than extensions/chrome/manifest.json gets `{ type: 'reload' }`
//    ("The extension updates itself").
// Tokens, cookies and bodies are never logged; results are never logged or kept, and `raw: true` answers go only to the caller.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');
const { redactDeep, redactUrl } = require('../lib/browser-redact');
const { createTabCare } = require('./browser-tab-care');
const { checkUploadFiles } = require('./browser-upload');

const MANIFEST = path.resolve(__dirname, '..', 'extensions', 'chrome', 'manifest.json');
// The version of the extension in this install's folder, read at each hello (a git update changes it without a restart).
function folderVersion() {
  try { return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).version || null; } catch { return null; }
}
const versionParts = value => (/^\d+(\.\d+){0,3}$/.test(String(value || '')) ? String(value).split('.').map(Number) : null);
function newerVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
const RELOAD_EVERY_MS = 10 * 60_000;
const RELOAD_TRIES = 3;

const KEY = 'browser_ext_v1';
// 2.6 (T-Browser, docs/design/browser-app-engine-connection.md): a paired browser is of one kind. Rows written before the field existed
// are `extension`. The app's socket sends this fixed Origin (a custom scheme no web page can claim); the extension's starts with chrome-extension://.
const KINDS = ['extension', 'app'];
const APP_ORIGIN = 't-agent-browser://app';
const DEFAULT_KEY = 'browser_default_v1'; // { default: 'extension' | 'app' | null }; null = the browser that connected last
const APP_PAIRING_FILE = 'browser-app-pairing.json';
const normalizeKind = value => (KINDS.includes(value) ? value : 'extension');
const PROTOCOL = 1;
const TOKEN_PREFIX = 'tab_';
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // [A-HJ-NP-Z2-9], 32 characters
const PAIR_CODE_LENGTH = 8;
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const MAX_BROWSERS = 20;
const RECENT_EVENTS = 20;
const SEEN_WRITE_MS = 60_000;
const FEATURE = Object.freeze({ SESSION_BIND: 'session.bind', EXT_REQ: 'ext.req', APPROVAL: 'approval' });
// The extension's requests ("Requests from the extension" in docs/design/browser-permissions.md): one frame at most 64 KB, 30 per 10 s per connection.
const REQ_MAX_BYTES = 64 * 1024;
const REQ_RATE_MAX = 30;
const REQ_RATE_WINDOW_MS = 10_000;
// Answers of the server to a `req`; never tcli errors, so they have no hints.
const REQ_CODES = Object.freeze({ UNKNOWN: 'UNKNOWN_REQUEST', RATE_LIMITED: 'RATE_LIMITED', TOO_LARGE: 'REQUEST_TOO_LARGE', BAD_PARAMS: 'BAD_PARAMS', INTERNAL: 'INTERNAL' });
const TAB_STATES = new Set(['working', 'idle', 'waiting', 'paused', 'stopped']);
// How the person used a T-Agent tab (the `how` of tab.used), and a host name as the extension reports it (no path, query or port).
// 'take-control' (extension 1.6.0, feature tab.cover): the person pressed Take control on the cover; activated and input are the old automatic release.
const TAB_USED_HOW = new Set(['activated', 'input', 'ungrouped', 'take-control']);
const HOST_NAME = /^[A-Za-z0-9.\-_:[\]]{1,253}$/;
const MAX_TAB_STATES = 500;
const MAX_SESSION_TIMES = 500;
const MAX_OWN_ORIGINS = 64; // the loopback names, this engine's addresses and those of the linked engines
const LOOPBACK_NAMES = Object.freeze(['127.0.0.1', 'localhost', '[::1]', '0.0.0.0']);
const SESSION_LABEL_MS = 30_000;
const SESSION_LABEL_CACHE = 200;
const AGENTS = new Set(['claude']);
const CLOSE = { BAD_HELLO: 4400, UNAUTHORIZED: 4401, SILENT: 4408, REPLACED: 4409, PROTOCOL: 4426 };

// The v1 methods (contract section 3). The server sends exactly these names and nothing else.
const METHODS = Object.freeze([
  'tabs.list', 'tabs.open', 'tabs.close', 'tabs.navigate', 'tabs.activate',
  'page.snapshot', 'page.query', 'page.eval', 'page.wait', 'page.screenshot', 'page.console', 'page.fetch',
  'input.click', 'input.type', 'input.press', 'input.hover', 'input.scroll', 'input.select',
  'net.start', 'net.stop', 'net.list', 'net.get',
  'record.start', 'record.stop', 'debug.detach',
  // Added in extension 1.0.3: bring the tab of a T-Agent page to the front (the desktop window's Open session, routes/attention-widget.js). An older
  // extension does not list it in its hello, so command() answers UNKNOWN_METHOD and the caller falls back.
  'tabs.reveal',
  // Added in extension 1.0.8 ("Actions: drag, upload, fill, check, dialogs" in docs/design/browser-extension.md).
  'input.drag', 'input.upload', 'input.fill', 'input.check', 'page.dialog',
  // Added in extension 1.1.0 ("Downloads" in docs/design/browser-downloads.md): the session's downloads.
  'downloads.list', 'downloads.wait',
  // Added in extension 1.3.0 ("Keys, typing, pasting and focus" in docs/design/browser-extension.md).
  'input.paste',
  // Added in extension 1.4.0 ("Marks" in docs/design/browser-extension.md): a line in the running recording of a tab.
  'record.mark',
]);
// Options newer than the method itself: param -> [the feature the extension must list in its hello, the tcli flag]. An extension before
// 1.0.4 sends no `features` and would ignore these params silently, so command() refuses them with UNKNOWN_METHOD and a message to reload
// the extension ("Recording" in docs/design/browser-extension.md).
// A param with a dot is a path into the params (`record.frames` is params.record.frames).
const PARAM_FEATURES = Object.freeze({
  'tabs.open': { record: ['open.record', 'open --record'], window: ['open.window', 'open --record in its own window'], 'record.frames': ['record.frames', 'open --record --frames'] },
  'record.start': {
    frames: ['record.frames', 'record start --frames'],
    types: ['record.types', 'record start --types'],
    drop_other_types: ['record.types', 'record start --drop-other-types'],
    max_body_bytes: ['record.max_body', 'record start --max-body'],
  },
  // 1.0.8.
  'page.snapshot': { filter: ['snapshot.filter', 'snapshot --filter'], diff: ['snapshot.diff', 'snapshot --diff'] },
  'page.screenshot': { zoom: ['shot.zoom', 'shot --zoom'], scale: ['shot.zoom', 'shot --scale'], annotate: ['shot.annotate', 'shot --annotate'] },
  'page.console': { pattern: ['console.filter', 'console --pattern'], levels: ['console.filter', 'console --level'] },
  // 1.3.0.
  'input.type': { keys: ['input.keys', 'type --keys'], focused: ['input.focused', 'type --focused'] },
  'input.click': { expect_text: ['click.expect', 'click --expect-text'] },
  // 1.5.0 ("Pictures of a region, waiting, and scripts with an argument" in docs/design/browser-extension.md). `scale` alone (the viewport or the whole page at
  // a scale) has its own check in command().
  'page.wait': { idle_ignore: ['wait.idle_ignore', 'wait --idle-ignore'], idle_long_ms: ['wait.idle_ignore', 'wait --idle-long'] },
});
// Methods that take no tab (or make one): a terminal's last tab is never put into them.
const NO_TAB_METHODS = new Set(['tabs.list', 'tabs.open', 'tabs.reveal', 'downloads.list', 'downloads.wait']);
// Answers that the server redacts again unless the caller asked for `raw: true` (they carry headers, URLs and bodies).
const REDACT_AGAIN = new Set(['net.list', 'net.get', 'page.fetch']);

// HTTP statuses of the extension's error codes, for the relay (routes/browser-ext.js).
const EXTENSION_STATUS = {
  TAB_NOT_ALLOWED: 403, TAB_NOT_SCRIPTABLE: 403, TAB_NOT_FOUND: 404, REF_NOT_FOUND: 404, ELEMENT_NOT_FOUND: 404, REQUEST_NOT_FOUND: 404,
  TAB_AMBIGUOUS: 400, TAB_NOT_CLOSED: 409,
  // 1.2.1 ("Tab ownership" in docs/design/browser-extension.md): the person used the tab, so T-Agent let go of it.
  TAB_RELEASED: 409,
  // 1.1.0 ("Wire: sessions and requests" in docs/design/browser-permissions.md, "Downloads" in docs/design/browser-downloads.md).
  TAB_HANDED_TO_OTHER: 403, SITE_NOT_ALLOWED: 403, STOPPED_BY_USER: 409, DOWNLOAD_NOT_FOUND: 404, DOWNLOAD_NOT_READY: 409,
  // 1.2.0 ("Wire: approvals" in docs/design/browser-permissions.md): a risky action the person refused, did not answer, or that could not wait.
  ACTION_DENIED: 403, ACTION_TIMEOUT: 408, WAITING_FOR_USER: 409, TARGET_CHANGED: 409,
  // 1.3.0: click x,y --expect-text found other text at the point; nothing was clicked.
  EXPECT_MISMATCH: 409,
  ELEMENT_NOT_INTERACTABLE: 409, DEBUGGER_BUSY: 409, NOT_CAPTURING: 409, NO_DIALOG: 409, BAD_PARAMS: 400, UNKNOWN_METHOD: 400, EVAL_FAILED: 422, TIMEOUT: 504, INTERNAL: 502,
};

class BridgeError extends Error {
  constructor(code, message, status = 400, extra = {}) { super(message); this.code = code; this.status = status; Object.assign(this, extra); }
}
const ERRORS = {
  BROWSER_NOT_CONNECTED: (message = 'No browser with the T-Agent extension is connected. Pair one in Settings → Apps → Browser.') => new BridgeError('BROWSER_NOT_CONNECTED', message, 503),
  BROWSER_TIMEOUT: method => new BridgeError('BROWSER_TIMEOUT', `The browser did not answer ${method} in time`, 504),
  METHOD_NOT_ALLOWED: method => new BridgeError('METHOD_NOT_ALLOWED', `${String(method).slice(0, 64)} is not a browser method`, 400),
  PAIR_CODE_INVALID: () => new BridgeError('PAIR_CODE_INVALID', 'The pairing code is wrong, used or expired. Make a new one in T-Agent Settings.', 400),
  BROWSER_NOT_FOUND: () => new BridgeError('BROWSER_NOT_FOUND', 'There is no paired browser with this id', 404),
  INVALID_NAME: () => new BridgeError('INVALID_NAME', 'The name must be 1 to 60 characters on one line', 400),
  TOO_MANY_BROWSERS: () => new BridgeError('TOO_MANY_BROWSERS', `At most ${MAX_BROWSERS} browsers can be paired; remove one first`, 409),
  BAD_PARAMS: message => new BridgeError('BAD_PARAMS', message, 400),
};

const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// 1.2.0: the brief of a held command, as the 202 answer and tcli show it (no text, only what names the action).
function cleanBrief(value) {
  const brief = isPlainObject(value) ? value : {};
  return {
    verb: cleanText(brief.verb, 20),
    name: cleanText(brief.name, 80) || null,
    n: Number.isInteger(brief.n) ? brief.n : null,
    http_method: cleanText(brief.http_method, 10) || null,
    site: cleanText(brief.site, 100),
  };
}
// 1.2.0: the saved rules of a session, cleaned for the cmd message: at most 50 items { site (200), kinds (12, each 40) }.
function cleanRules(value) {
  if (!Array.isArray(value)) return [];
  const rules = [];
  for (const item of value) {
    if (!isPlainObject(item) || typeof item.site !== 'string') continue;
    const kinds = Array.isArray(item.kinds) ? item.kinds.filter(kind => typeof kind === 'string').slice(0, 12).map(kind => kind.slice(0, 40)) : [];
    rules.push({ site: item.site.slice(0, 200), kinds });
    if (rules.length >= 50) break;
  }
  return rules;
}

function validName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || /[\r\n\u0000-\u001f\u007f]/.test(name) || [...name].length > 60) return null;
  return name;
}

// A pairing keeps the name it was made with. The app's old default name is shown as its new one; a name the person typed stays.
const shownName = entry => (normalizeKind(entry.kind) === 'app' && entry.name === 'T-Agent Browser' ? 'T-Browser' : entry.name);

function createBrowserBridge({
  db,
  now = Date.now,
  randomBytes = crypto.randomBytes,
  serverName = () => 'T-Agent',
  recordings = null,
  isLocal = req => require('../lib/terminal-relay-auth').fromThisMachine(req),
  helloTimeoutMs = 10_000,
  silenceMs = 60_000,
  pairCodeTtlMs = 5 * 60_000,
  defaultTimeoutMs = 30_000,
  maxTimeoutMs = 10 * 60_000,
  graceMs = 2_000,
  log = message => console.log(message),
  extensionVersion = folderVersion,
  tabCareOptions = {},
  // The engine this bridge belongs to: () => { instance_id, name } | null. Without it no session is put on a command and the welcome does not list session.bind.
  engine = () => null,
  // The origins this T-Agent's page is served from: () => string[] (the welcome's own_origins).
  ownOrigins = () => [],
  // The labels of a session: ({ task_id, terminal_id }) => { name, task_title, agent } | null (services/browser-sessions.js), cached per key for 30 s.
  describeSession = () => null,
  // 1.2.0: the saved "Always allow" rules of a session: (sessionKey) => [{ site, kinds }] (services/browser-approvals.js). When it is a function the
  // welcome lists `approval` and every command of a session carries its rules (the shared bridge passes the approvals service's `rulesFor` in `getBrowserBridge()`).
  rulesFor = null,
  // 2.6: the folder (the data home, or a function giving it) where the one-time pairing file of the app is written; without it no file is made.
  pairingDir = null,
} = {}) {
  if (!db) throw new Error('createBrowserBridge needs db');
  // browser_id -> { version, at, tries }: the reload asked of an extension that reported `version`, at most once per RELOAD_EVERY_MS, and not
  // again after RELOAD_TRIES for the same version (its folder is not this one, so reloading does not help).
  const reloads = new Map();
  const care = createTabCare({
    close: (browserId, tabId) => command('tabs.close', { browser_id: browserId, tab_id: tabId, auto: true }),
    log,
    ...tabCareOptions,
  });
  const wss = new WebSocket.Server({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  const connections = new Map(); // browser_id -> connection
  const listeners = new Set();
  const connectionListeners = new Set(); // (change: 'connected' | 'disconnected', browserId)
  const requestHandlers = new Map(); // method -> async (params, { browserId }) => result
  const labels = new Map(); // session key -> { at, labels }
  const remoteSessions = new Map(); // session key -> { instance_id, name, task_id, terminal_id, labels }: sessions of linked computers
  let pairCode = null; // { code, expiresAt }
  let bootstrap = null; // { code, expiresAt, timer }: the code in the pairing file of the app (never given out by an API)
  let seq = 0;

  // ── Store ──
  function readStore() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
    if (!row) return [];
    try {
      const list = JSON.parse(row.value);
      return Array.isArray(list) ? list.filter(entry => isPlainObject(entry) && typeof entry.browser_id === 'string' && typeof entry.token_hash === 'string').map(entry => ({ ...entry, kind: normalizeKind(entry.kind) })) : [];
    } catch { return []; }
  }
  function writeStore(list) {
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, JSON.stringify(list));
  }
  function updateEntry(browserId, change) {
    const list = readStore();
    const entry = list.find(item => item.browser_id === browserId);
    if (!entry) return null;
    Object.assign(entry, change);
    writeStore(list);
    return entry;
  }
  function findByToken(token) {
    if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
    const wanted = Buffer.from(hashToken(token), 'hex');
    return readStore().find(entry => {
      const stored = Buffer.from(entry.token_hash, 'hex');
      return stored.length === wanted.length && crypto.timingSafeEqual(stored, wanted);
    }) || null;
  }

  // Item E.2: the app's token on a plain request (the bookmark sync); true only for a paired browser of kind `app`.
  function isAppToken(token) {
    const entry = findByToken(token);
    return Boolean(entry) && normalizeKind(entry.kind) === 'app';
  }

  // 2.6: rows written before `kind` existed become `extension` now (nothing else in them changes). A pairing file left by a stopped server is removed.
  function migrateKinds() {
    try {
      const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
      const raw = row ? JSON.parse(row.value) : null;
      if (Array.isArray(raw) && raw.some(entry => isPlainObject(entry) && entry.kind !== normalizeKind(entry.kind))) writeStore(raw.map(entry => (isPlainObject(entry) ? { ...entry, kind: normalizeKind(entry.kind) } : entry)));
    } catch { /* an unreadable list stays as it is */ }
  }

  // ── Pairing ──
  function makeCode() {
    const bytes = randomBytes(PAIR_CODE_LENGTH);
    let code = '';
    for (let i = 0; i < PAIR_CODE_LENGTH; i += 1) code += PAIR_ALPHABET[bytes[i] % PAIR_ALPHABET.length];
    return code;
  }
  // A new code replaces the one before: only the newest code works.
  function createPairCode() {
    const code = makeCode();
    pairCode = { code, expiresAt: now() + pairCodeTtlMs };
    return { code, expires_at: new Date(pairCode.expiresAt).toISOString(), expires_in_seconds: Math.round(pairCodeTtlMs / 1000) };
  }
  const normalizeCode = value => (typeof value === 'string' ? value.toUpperCase().replace(/[\s-]+/g, '') : '');
  const sameCode = (given, live) => Boolean(live) && given.length === live.code.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(live.code));
  // 2.6: the pairing file of the app. Mode 0600 in the data home (only this user reads it), a temporary file and a rename so a reader never sees half
  // of it, the code lives 5 minutes and is single use; the file is deleted when the code is used, replaced or expired. The code is never logged
  // and never returned: the app reads it from the disk. A new file replaces the one before.
  const pairingFolder = () => { try { return (typeof pairingDir === 'function' ? pairingDir() : pairingDir) || null; } catch { return null; } };
  function pairingPath() { const dir = pairingFolder(); return dir ? path.join(dir, APP_PAIRING_FILE) : null; }
  function removeBootstrapFile() { const file = pairingPath(); if (file) { try { fs.unlinkSync(file); } catch { /* not there */ } } }
  function clearBootstrap() {
    if (bootstrap) clearTimeout(bootstrap.timer);
    bootstrap = null;
    removeBootstrapFile();
  }
  function createAppPairingFile() {
    const file = pairingPath();
    if (!file) throw new BridgeError('PAIRING_FILE_UNAVAILABLE', 'This T-Agent has no data folder to write the pairing file to', 409);
    clearBootstrap();
    const code = makeCode();
    const expiresAt = now() + pairCodeTtlMs;
    fs.mkdirSync(pairingFolder(), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, `${JSON.stringify({ code, expires_at: new Date(expiresAt).toISOString(), kind: 'app' })}\n`, { mode: 0o600, flag: 'wx' });
      fs.chmodSync(temp, 0o600);
      fs.renameSync(temp, file);
    } catch (error) { try { fs.unlinkSync(temp); } catch { /* gone */ } throw error; }
    const timer = setTimeout(() => { if (bootstrap && bootstrap.expiresAt === expiresAt) clearBootstrap(); }, pairCodeTtlMs);
    if (timer.unref) timer.unref();
    bootstrap = { code, expiresAt, timer };
    return { written: true, expires_at: new Date(expiresAt).toISOString(), expires_in_seconds: Math.round(pairCodeTtlMs / 1000) };
  }
  function pair({ code, name, version, user_agent: userAgent, kind } = {}) {
    const given = normalizeCode(code);
    const live = pairCode && pairCode.expiresAt > now() ? pairCode : null;
    if (!live) pairCode = null;
    const liveFile = bootstrap && bootstrap.expiresAt > now() ? bootstrap : null;
    if (bootstrap && !liveFile) clearBootstrap();
    const byFile = !sameCode(given, live) && sameCode(given, liveFile);
    if (!sameCode(given, live) && !byFile) throw ERRORS.PAIR_CODE_INVALID();
    const list = readStore();
    if (list.length >= MAX_BROWSERS) throw ERRORS.TOO_MANY_BROWSERS();
    // The file's code is for the app only; a typed code takes the kind the pairing side says (the extension's page says nothing: extension).
    const entryKind = byFile ? 'app' : normalizeKind(kind);
    if (byFile) clearBootstrap(); else pairCode = null; // single use
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const browserId = `br_${randomBytes(6).toString('hex')}`;
    const at = new Date(now()).toISOString();
    list.push({
      browser_id: browserId, kind: entryKind, name: validName(name) || (entryKind === 'app' ? 'T-Browser' : 'Chrome'), token_hash: hashToken(token), created_at: at, last_seen_at: null,
      version: cleanText(version, 32) || null, user_agent: cleanText(userAgent, 300) || null,
    });
    writeStore(list);
    log(`Browser ${entryKind} paired: ${validName(name) || (entryKind === 'app' ? 'T-Browser' : 'Chrome')} (${browserId})`);
    return { token, browser_id: browserId, server_name: serverName() };
  }

  // ── Browsers ──
  // The default kind (browser_default_v1): when a browser of that kind is connected, the newest of them; else the newest of all. The choice can also
  // be the T-Browser of a linked computer (`computer`: { instance_id, name }): then no browser of this computer is the default.
  function readDefault() {
    try {
      const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(DEFAULT_KEY);
      const value = row ? JSON.parse(row.value) : null;
      return isPlainObject(value) ? value : {};
    } catch { return {}; }
  }
  function defaultKind() {
    const value = readDefault();
    return KINDS.includes(value.default) ? value.default : null;
  }
  function defaultComputer() {
    const computer = readDefault().computer;
    return isPlainObject(computer) && typeof computer.instance_id === 'string' && computer.instance_id
      ? { instance_id: computer.instance_id, name: cleanText(computer.name, 80) || 'a linked computer' } : null;
  }
  function setDefaultKind(value, computer = null) {
    if (value !== null && !KINDS.includes(value) && !(value === 'linked' && computer)) throw ERRORS.BAD_PARAMS(`default must be one of ${KINDS.join(', ')}, linked (with a computer) or null`);
    const stored = value === 'linked' ? { default: null, computer: { instance_id: computer.instance_id, name: cleanText(computer.name, 80) } } : { default: value };
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(DEFAULT_KEY, JSON.stringify(stored));
    return { default: value, ...(stored.computer ? { computer: stored.computer } : {}) };
  }
  function activeConnection() {
    const preferred = defaultKind();
    let latest = null;
    let latestPreferred = null;
    for (const conn of connections.values()) {
      if (!latest || conn.connectedAt > latest.connectedAt) latest = conn;
      if (preferred && conn.kind === preferred && (!latestPreferred || conn.connectedAt > latestPreferred.connectedAt)) latestPreferred = conn;
    }
    return latestPreferred || latest;
  }
  function describe(entry, active) {
    const conn = connections.get(entry.browser_id);
    return {
      browser_id: entry.browser_id, kind: normalizeKind(entry.kind), name: shownName(entry), version: (conn && conn.version) || entry.version || null,
      created_at: entry.created_at || null, last_seen_at: conn ? new Date(conn.lastMessageAt).toISOString() : entry.last_seen_at || null,
      online: Boolean(conn), active: Boolean(conn && active && conn === active),
      connected_at: conn ? new Date(conn.connectedAt).toISOString() : null,
      browser: conn ? conn.browser : null, user_agent: (conn && conn.browser.user_agent) || entry.user_agent || null,
      methods: conn && conn.methods ? conn.methods.size : null,
      // 1.1.0: whether the extension takes sessions on commands (the side panel and permissions), and its features.
      side_panel: Boolean(conn && conn.features.has(FEATURE.SESSION_BIND)), features: conn ? [...conn.features] : [],
      recent_events: conn ? conn.recentEvents.slice() : [],
    };
  }
  function list() {
    const active = defaultComputer() ? null : activeConnection();
    return readStore().map(entry => describe(entry, active));
  }
  function status() {
    const browsers = list();
    const active = browsers.find(browser => browser.active) || null;
    return { protocol: PROTOCOL, connected: Boolean(active), active_browser_id: active ? active.browser_id : null, default_kind: defaultKind(), default_computer: defaultComputer(), browsers, methods: METHODS.slice(), extension_version: extensionVersion() };
  }
  function rename(browserId, name) {
    const valid = validName(name);
    if (!valid) throw ERRORS.INVALID_NAME();
    if (!updateEntry(browserId, { name: valid })) throw ERRORS.BROWSER_NOT_FOUND();
    return describe(readStore().find(entry => entry.browser_id === browserId), activeConnection());
  }
  // Revokes the token: the entry goes, and an open socket of that browser is closed with 4401.
  function remove(browserId) {
    const entries = readStore();
    const next = entries.filter(entry => entry.browser_id !== browserId);
    if (next.length === entries.length) throw ERRORS.BROWSER_NOT_FOUND();
    writeStore(next);
    const conn = connections.get(browserId);
    if (conn) drop(conn, CLOSE.UNAUTHORIZED, 'Revoked', 'The browser was removed in T-Agent Settings');
    log(`Browser extension removed: ${browserId}`);
    return { removed: true, browser_id: browserId };
  }

  // ── Sockets ──
  function send(ws, message) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
  // 1.2.0: tells the listeners of onConnection that a browser connected or that its connection ended (a replaced connection ends too).
  function tellConnection(change, browserId) {
    for (const listener of connectionListeners) { try { listener(change, browserId); } catch { /* a listener's own problem */ } }
  }
  function rejectPending(conn, error) {
    for (const [id, pending] of conn.pending) {
      clearTimeout(pending.timer);
      conn.pending.delete(id);
      pending.reject(error);
    }
  }
  // Ends a connection: its commands fail with BROWSER_NOT_CONNECTED, and it is no longer the one commands go to.
  function drop(conn, code, reason, message = 'The browser disconnected') {
    if (connections.get(conn.browserId) === conn) {
      connections.delete(conn.browserId);
      tellConnection('disconnected', conn.browserId);
    }
    clearTimeout(conn.silenceTimer);
    rejectPending(conn, ERRORS.BROWSER_NOT_CONNECTED(message));
    if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) conn.ws.close(code, reason);
  }

  function attach(ws, { origin = null } = {}) {
    let conn = null;
    const helloTimer = setTimeout(() => ws.close(CLOSE.BAD_HELLO, 'Hello expected'), helloTimeoutMs);
    ws.on('error', () => { /* the close event follows */ });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (!conn) return;
      clearTimeout(conn.silenceTimer);
      if (connections.get(conn.browserId) === conn) {
        connections.delete(conn.browserId);
        tellConnection('disconnected', conn.browserId);
        updateEntry(conn.browserId, { last_seen_at: new Date(conn.lastMessageAt).toISOString() });
        log(`Browser extension disconnected: ${conn.browserId}`);
      }
      rejectPending(conn, ERRORS.BROWSER_NOT_CONNECTED());
    });
    ws.on('message', (data, isBinary) => {
      let message = null;
      if (!isBinary) { try { message = JSON.parse(data.toString('utf8')); } catch { message = null; } }
      if (!conn) {
        clearTimeout(helloTimer);
        if (!isPlainObject(message) || message.type !== 'hello') { ws.close(CLOSE.BAD_HELLO, 'Hello expected'); return; }
        conn = hello(ws, message, origin);
        return;
      }
      conn.lastMessageAt = now();
      armSilence(conn);
      if (!isPlainObject(message)) return;
      if (message.type === 'ping') {
        send(ws, { type: 'pong' });
        if (now() - conn.seenWrittenAt >= SEEN_WRITE_MS) {
          conn.seenWrittenAt = now();
          updateEntry(conn.browserId, { last_seen_at: new Date(conn.lastMessageAt).toISOString() });
        }
      } else if (message.type === 'result') onResult(conn, message);
      else if (message.type === 'event') onEvent(conn, message);
      else if (message.type === 'req') onRequestMessage(conn, message, Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data)));
    });
  }

  function armSilence(conn) {
    clearTimeout(conn.silenceTimer);
    conn.silenceTimer = setTimeout(() => drop(conn, CLOSE.SILENT, 'Silent too long'), silenceMs);
  }

  function hello(ws, message, origin) {
    const entry = findByToken(message.token);
    if (!entry) { ws.close(CLOSE.UNAUTHORIZED, 'Token not valid'); return null; }
    // 2.6: a token belongs to its kind: the app's Origin takes only an app token, an extension Origin only an extension token.
    // A socket opened without an Origin (a direct call of attach) is not checked.
    if (origin !== null && (origin === APP_ORIGIN ? 'app' : 'extension') !== normalizeKind(entry.kind)) { ws.close(CLOSE.UNAUTHORIZED, 'Token not valid'); return null; }
    if (message.protocol !== PROTOCOL) { ws.close(CLOSE.PROTOCOL, `Protocol ${PROTOCOL} only`); return null; }
    const old = connections.get(entry.browser_id);
    const browser = isPlainObject(message.browser) ? message.browser : {};
    const conn = {
      ws, browserId: entry.browser_id, kind: normalizeKind(entry.kind), version: cleanText(message.version, 32) || null,
      browser: { name: cleanText(browser.name, 100) || null, user_agent: cleanText(browser.user_agent, 300) || null },
      methods: Array.isArray(message.methods) ? new Set(message.methods.filter(name => typeof name === 'string')) : null,
      features: new Set(Array.isArray(message.features) ? message.features.filter(name => typeof name === 'string').slice(0, 100) : []),
      connectedAt: now(), lastMessageAt: now(), seenWrittenAt: now(), pending: new Map(), recentEvents: [], silenceTimer: null,
      requestTimes: [], tabStates: new Map(), lastBrowserAt: new Map(),
      // The session keys of the handovers the extension still holds (its hello lists them after a restart of this server): a stopped
      // session of such a tab can be interrupted although this server has seen no event of it since.
      handedKeys: new Set(Array.isArray(message.handovers) ? message.handovers.slice(0, 100).map(item => (isPlainObject(item) && typeof item.session_key === 'string' ? cleanText(item.session_key, 200) : '')).filter(Boolean) : []),
    };
    connections.set(entry.browser_id, conn);
    if (old) {
      drop(old, CLOSE.REPLACED, 'Replaced by a newer connection', 'The browser connected again; the old connection was closed');
      tellConnection('disconnected', entry.browser_id);
    }
    updateEntry(entry.browser_id, { last_seen_at: new Date(conn.connectedAt).toISOString(), ...(conn.version ? { version: conn.version } : {}) });
    armSilence(conn);
    send(ws, welcomeMessage(entry.browser_id));
    tellConnection('connected', entry.browser_id);
    log(`Browser ${conn.kind} connected: ${entry.name} (${entry.browser_id}, extension ${conn.version || '?'})`);
    conn.installType = cleanText(message.install_type, 32) || null;
    askReload(conn);
    if (conn.features.has('close.auto')) care.connected(entry.browser_id, Array.isArray(message.owned_tabs) ? message.owned_tabs : null);
    return conn;
  }

  // ── Sessions ──
  function engineInfo() {
    try {
      const found = engine();
      if (!found || typeof found.instance_id !== 'string' || !found.instance_id || found.instance_id.includes('|')) return null;
      return { instance_id: found.instance_id, name: cleanText(found.name, 40) || serverName() };
    } catch { return null; }
  }
  function ownOriginList() {
    const found = [];
    try {
      for (const value of ownOrigins() || []) {
        let url;
        try { url = new URL(String(value)); } catch { continue; }
        if (!((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname)) continue;
        // This computer has several names, and the page opens under each: they are all T-Agent's own page.
        const names = LOOPBACK_NAMES.includes(url.hostname) ? [url.hostname, ...LOOPBACK_NAMES] : [url.hostname];
        for (const name of names) {
          const origin = new URL(`${url.protocol}//${name}${url.port ? `:${url.port}` : ''}`).origin;
          if (!found.includes(origin) && found.length < MAX_OWN_ORIGINS) found.push(origin);
        }
      }
    } catch { /* an unreadable list is an empty one */ }
    return found;
  }
  function welcomeMessage(browserId) {
    const info = engineInfo();
    // 1.2.0: approvals need an engine (the session keys) and the approvals service (rulesFor).
    const approval = Boolean(info) && typeof rulesFor === 'function';
    return {
      type: 'welcome', protocol: PROTOCOL, server_name: serverName(), browser_id: browserId,
      features: info ? [FEATURE.SESSION_BIND, FEATURE.EXT_REQ, ...(approval ? [FEATURE.APPROVAL] : [])] : [FEATURE.EXT_REQ],
      ...(info ? { engine: info } : {}),
      own_origins: ownOriginList(),
    };
  }
  // The identity of a terminal: `<engine instance id>|<task id>|<terminal id>`, or null when the engine is not known or there is no terminal.
  // A scheduled script (a schedule grant, services/schedule-grants.js) is ONE fixed session of its schedule: `<engine instance id>|schedule|<grant id>`,
  // the same on every run, so the person's "Always allow" rules apply again ("Schedule session" in docs/design/browser-permissions.md). The extension
  // takes a key as an opaque string.
  function sessionKey(context) {
    let info = engineInfo();
    // A session of a linked computer is named by that computer's instance id, which the service link proves (routes/browser-remote.js).
    if (info && context && context.remote) {
      const instance = context.remote.instance_id;
      if (typeof instance !== 'string' || !instance || instance.includes('|') || instance === info.instance_id) return null;
      info = { ...info, instance_id: instance };
    }
    if (info && context && context.grant_id !== undefined) return /^g_[0-9a-f]{16}$/.test(String(context.grant_id)) ? `${info.instance_id}|schedule|${context.grant_id}` : null;
    if (!info || !context || context.task_id === undefined || context.task_id === null || !context.terminal_id) return null;
    const task = String(context.task_id);
    const terminal = String(context.terminal_id);
    if (!/^\d{1,12}$/.test(task) || !/^[a-zA-Z0-9_-]{1,64}$/.test(terminal)) return null;
    return `${info.instance_id}|${task}|${terminal}`;
  }
  // The `session` object of a command ("Wire: sessions and requests" in docs/design/browser-permissions.md); labels come from describeSession and are kept 30 s per key.
  function buildSession(context) {
    const key = sessionKey(context);
    if (!key) return null;
    const info = engineInfo();
    let entry = labels.get(key);
    if (!entry || now() - entry.at >= SESSION_LABEL_MS) {
      let found = null;
      // A schedule's labels come with the context (the relay knows the grant): the schedule's title, and the title of the script's task.
      if (context.remote) found = isPlainObject(context.remote.labels) ? context.remote.labels : null;
      else if (context.grant_id !== undefined) found = isPlainObject(context.labels) ? context.labels : null;
      else { try { found = describeSession({ task_id: String(context.task_id), terminal_id: String(context.terminal_id) }); } catch { found = null; } }
      entry = { at: now(), labels: isPlainObject(found) ? found : {} };
      labels.delete(key);
      labels.set(key, entry);
      while (labels.size > SESSION_LABEL_CACHE) labels.delete(labels.keys().next().value);
    }
    const given = entry.labels;
    return {
      key, task_id: String(context.task_id), terminal_id: String(context.terminal_id),
      name: cleanText(given.name, 60) || String(context.terminal_id).slice(0, 60),
      task_title: cleanText(given.task_title, 80),
      agent: AGENTS.has(given.agent) ? given.agent : null,
      engine: context.remote ? cleanText(context.remote.name, 40) || 'T-Agent' : info.name,
    };
  }
  // The session of a linked computer, as the approvals service labels and checks its questions.
  function noteRemoteSession(session, context) {
    remoteSessions.delete(session.key);
    remoteSessions.set(session.key, {
      instance_id: context.remote.instance_id, name: session.engine, task_id: session.task_id, terminal_id: session.terminal_id,
      labels: { name: session.name, task_title: session.task_title, agent: session.agent },
    });
    while (remoteSessions.size > SESSION_LABEL_CACHE) remoteSessions.delete(remoteSessions.keys().next().value);
  }
  function noteSessionUse(conn, key) {
    conn.lastBrowserAt.delete(key);
    conn.lastBrowserAt.set(key, now());
    while (conn.lastBrowserAt.size > MAX_SESSION_TIMES) conn.lastBrowserAt.delete(conn.lastBrowserAt.keys().next().value);
  }

  // ── Requests from the extension ──
  const answerRequest = (conn, id, body) => send(conn.ws, { type: 'res', id, ...body });
  const failRequest = (conn, id, code, message) => answerRequest(conn, id, { ok: false, error: { code, message } });
  async function onRequestMessage(conn, message, bytes) {
    const id = message.id;
    if (typeof id !== 'string' || !/^q_\d{1,12}$/.test(id)) return;
    if (bytes > REQ_MAX_BYTES) { failRequest(conn, id, REQ_CODES.TOO_LARGE, 'The request is larger than 64 KB'); return; }
    const at = now();
    conn.requestTimes = conn.requestTimes.filter(time => at - time < REQ_RATE_WINDOW_MS);
    if (conn.requestTimes.length >= REQ_RATE_MAX) { failRequest(conn, id, REQ_CODES.RATE_LIMITED, 'At most 30 requests every 10 seconds'); return; }
    conn.requestTimes.push(at);
    const handler = typeof message.method === 'string' ? requestHandlers.get(message.method) : null;
    if (!handler) { failRequest(conn, id, REQ_CODES.UNKNOWN, `There is no request ${cleanText(message.method, 64) || '?'}`); return; }
    if (message.params !== undefined && !isPlainObject(message.params)) { failRequest(conn, id, REQ_CODES.BAD_PARAMS, 'params must be an object'); return; }
    try {
      const result = await handler(message.params || {}, { browserId: conn.browserId });
      answerRequest(conn, id, { ok: true, result: isPlainObject(result) ? result : {} });
    } catch (error) {
      const known = error instanceof BridgeError;
      failRequest(conn, id, known ? error.code : REQ_CODES.INTERNAL, known ? cleanText(error.message, 500) : 'The request failed');
    }
  }
  function onRequest(method, handler) {
    if (typeof method !== 'string' || typeof handler !== 'function') throw new TypeError('onRequest needs a method name and a handler');
    requestHandlers.set(method, handler);
    return () => { if (requestHandlers.get(method) === handler) requestHandlers.delete(method); };
  }
  // A message to a connected browser. False when that browser is not connected.
  function sendTo(browserId, message) {
    const conn = typeof browserId === 'string' ? connections.get(browserId) : null;
    if (!conn || !isPlainObject(message) || typeof message.type !== 'string') return false;
    send(conn.ws, message);
    return true;
  }

  // An unpacked extension (installType 'development') older than this install's folder is asked to reload itself; the extension reloads only
  // when the folder it runs from really holds a newer manifest. An older extension without `reload` in its features ignores the message.
  function askReload(conn) {
    const latest = extensionVersion();
    if (conn.installType !== 'development' || !latest || !newerVersion(latest, conn.version)) return;
    const last = reloads.get(conn.browserId);
    const same = last && last.version === conn.version && last.latest === latest;
    if (same && (now() - last.at < RELOAD_EVERY_MS || last.tries >= RELOAD_TRIES)) return;
    reloads.set(conn.browserId, { version: conn.version, latest, at: now(), tries: same ? last.tries + 1 : 1 });
    send(conn.ws, { type: 'reload', version: latest });
    log(`Browser extension ${conn.browserId} runs ${conn.version || '?'}; asked it to reload to ${latest}`);
  }

  // ── Held commands (extension 1.2.0, "Wire: approvals" in docs/design/browser-permissions.md) ──
  // The command's own timer is put off while the person is asked: until the question ends (at most 10 minutes more) plus the command's timeout.
  function rearmPending(conn, id, pending, afterMs) {
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      conn.pending.delete(id);
      pending.reject(ERRORS.BROWSER_TIMEOUT(pending.method));
    }, afterMs);
  }
  // cmd.held { id, approval_id, expires_at, brief }: only for a pending command of this connection; the question's own end is the new base.
  function noteHeld(conn, data) {
    const pending = typeof data.id === 'string' ? conn.pending.get(data.id) : null;
    if (!pending) return;
    if (typeof data.approval_id !== 'string' || !/^ap_[a-z0-9]{6,20}$/.test(data.approval_id)) return;
    if (!Number.isFinite(data.expires_at)) return;
    const wait = Math.min(Math.max(data.expires_at - now(), 0), 600_000);
    rearmPending(conn, data.id, pending, wait + pending.timeout + graceMs);
    pending.held = { approval_id: data.approval_id, expires_at: data.expires_at, brief: cleanBrief(data.brief) };
    if (typeof pending.onHeld === 'function') { try { pending.onHeld(pending.held); } catch { /* the caller's own problem */ } }
  }
  // cmd.resumed { id }: the person answered and the command runs again, with its full timeout.
  function noteResumed(conn, data) {
    const pending = typeof data.id === 'string' ? conn.pending.get(data.id) : null;
    if (!pending || !pending.held) return;
    rearmPending(conn, data.id, pending, pending.timeout + graceMs);
    pending.held = null;
    if (typeof pending.onResumed === 'function') { try { pending.onResumed(); } catch { /* the caller's own problem */ } }
  }

  function onResult(conn, message) {
    const pending = typeof message.id === 'string' ? conn.pending.get(message.id) : null;
    if (!pending) return; // late (timed out) or unknown
    clearTimeout(pending.timer);
    conn.pending.delete(message.id);
    pending.tab = isPlainObject(message.tab) ? message.tab : null;
    if (message.ok === true) { pending.resolve(isPlainObject(message.result) ? message.result : {}); return; }
    const error = isPlainObject(message.error) ? message.error : {};
    const code = typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : 'EXTENSION_ERROR';
    const text = cleanText(error.message, 2000) || `The browser answered ${code}`;
    pending.reject(new BridgeError(code, text, EXTENSION_STATUS[code] || 502));
  }

  function onEvent(conn, message) {
    const name = typeof message.event === 'string' ? message.event : '';
    const data = isPlainObject(message.data) ? message.data : {};
    try {
      if (name === 'record.items') {
        if (recordings) recordings.append(data.recording_id, Array.isArray(data.items) ? data.items : [], { browser_id: conn.browserId });
      } else if (name === 'record.stopped') {
        if (recordings) recordings.stop(data.recording_id, { reason: cleanText(data.reason, 200) || 'stopped' });
      } else if (/^tab\.(handed|released|closed|used|touched|opened|replaced|adopted)$/.test(name)) {
        // The last state of a tab dies with the tab; a replaced tab keeps it under its new id.
        if (name === 'tab.closed' && Number.isInteger(data.tab_id)) conn.tabStates.delete(data.tab_id);
        if (name === 'tab.replaced' && Number.isInteger(data.from) && Number.isInteger(data.to) && conn.tabStates.has(data.from)) {
          conn.tabStates.set(data.to, { ...conn.tabStates.get(data.from), tab_id: data.to });
          conn.tabStates.delete(data.from);
        }
        // tab.replaced { from, to } names the new id as its tab.
        if (name === 'tab.replaced') {
          if (Number.isInteger(data.from) && Number.isInteger(data.to) && conn.features.has('close.auto')) care.replaced(conn.browserId, data.from, data.to);
        } else if (Number.isInteger(data.tab_id)) {
          // tab.touched: the person looked at a tab the agent is using; nothing changes for the care.
          if (name === 'tab.touched') { /* only stored */ }
          else if (name === 'tab.opened') { if (conn.features.has('close.auto')) care.opened(conn.browserId, data.tab_id, data.opener_tab_id); }
          else if (name === 'tab.adopted') { if (conn.features.has('close.auto')) care.adopted(conn.browserId, data.tab_id); }
          else if (name === 'tab.used' && data.kept === true) care.keep(conn.browserId, data.tab_id);
          else {
            care.forget(conn.browserId, data.tab_id, { closed: name === 'tab.closed' });
            if (name === 'tab.used') care.released(conn.browserId, data.tab_id);
          }
        }
        const tabId = name === 'tab.replaced' ? data.to : data.tab_id;
        const entry = { at: new Date(now()).toISOString(), event: name, tab_id: Number.isInteger(tabId) ? tabId : null };
        if (name === 'tab.replaced' && Number.isInteger(data.from)) entry.from = data.from;
        if (name === 'tab.opened' && Number.isInteger(data.opener_tab_id)) entry.opener_tab_id = data.opener_tab_id;
        if (typeof data.url === 'string') entry.url = redactUrl(data.url.slice(0, 2000));
        if (typeof data.title === 'string') entry.title = cleanText(data.title, 200);
        if (name === 'tab.touched' && TAB_USED_HOW.has(data.how)) entry.how = data.how;
        if (name === 'tab.used') {
          // Why the tab was let go of (extension 1.2.1, feature tab.released; an older one sends only tab_id and how, or nothing): how the person used
          // it, the host (never the path or query) and the time since the last command on it.
          if (TAB_USED_HOW.has(data.how)) entry.how = data.how;
          if (typeof data.host === 'string' && HOST_NAME.test(data.host)) entry.host = data.host.toLowerCase();
          if (data.since_command_ms === null) entry.since_command_ms = null;
          else if (Number.isFinite(data.since_command_ms) && data.since_command_ms >= 0) entry.since_command_ms = Math.round(data.since_command_ms);
          if (data.kept === true) entry.kept = true;
        }
        if (name === 'tab.handed') {
          // 1.1.0: the session, the site and the mode of the handover (null: a handover without a session).
          entry.session_key = typeof data.session_key === 'string' ? cleanText(data.session_key, 200) || null : null;
          entry.site = typeof data.site === 'string' ? cleanText(data.site, 200) || null : null;
          entry.mode = data.mode === 'ask' || data.mode === 'free' ? data.mode : null;
        }
        conn.recentEvents.push(entry);
        if (conn.recentEvents.length > RECENT_EVENTS) conn.recentEvents.shift();
      } else if (name === 'tab.state') {
        noteTabState(conn, data);
      } else if (name === 'cmd.held') {
        noteHeld(conn, data);
      } else if (name === 'cmd.resumed') {
        noteResumed(conn, data);
      } else if (!/^[a-z]+(\.[a-z_]+)+$/.test(name)) return;
    } catch (error) {
      log(`Browser extension event ${name} was not stored: ${error.code || error.message}`);
    }
    for (const listener of listeners) { try { listener(name, data, conn.browserId); } catch { /* a listener's own problem */ } }
  }

  // tab.state { tab_id, session_key, state, by?, cancelled?, refused? }: kept as the last one per tab, at most MAX_TAB_STATES tabs.
  function noteTabState(conn, data) {
    if (!Number.isInteger(data.tab_id) || !TAB_STATES.has(data.state)) return;
    const entry = { tab_id: data.tab_id, session_key: typeof data.session_key === 'string' ? cleanText(data.session_key, 200) || null : null, state: data.state, at: now() };
    if (typeof data.by === 'string') entry.by = cleanText(data.by, 20);
    if (Number.isInteger(data.cancelled)) entry.cancelled = data.cancelled;
    if (Number.isInteger(data.refused)) entry.refused = data.refused;
    conn.tabStates.delete(data.tab_id);
    conn.tabStates.set(data.tab_id, entry);
    while (conn.tabStates.size > MAX_TAB_STATES) conn.tabStates.delete(conn.tabStates.keys().next().value);
  }

  // ── Commands ──
  function timeoutFor(method, params, requested) {
    let timeout = Number.isFinite(requested) && requested > 0 ? requested : defaultTimeoutMs;
    if (method === 'page.wait' && Number.isFinite(params.timeout_ms)) timeout = Math.max(timeout, params.timeout_ms + 5000);
    return Math.min(Math.max(Math.round(timeout), 1000), maxTimeoutMs);
  }

  // Sends one command and resolves with its result. `context`: { task_id, terminal_id } of the tcli call (recordings are tagged with it).
  // `onHeld` / `onResumed` (1.2.0): the relay hears when the person is asked and when the question closed (routes/browser-ext.js).
  function command(method, params = {}, { timeoutMs, context = {}, onHeld = null, onResumed = null } = {}) {
    if (typeof method !== 'string' || !METHODS.includes(method)) return Promise.reject(ERRORS.METHOD_NOT_ALLOWED(method));
    if (params === null || params === undefined) params = {};
    if (!isPlainObject(params)) return Promise.reject(ERRORS.BAD_PARAMS('params must be an object'));
    const { browser_id: wanted, ...firstRest } = params;
    let rest = firstRest;
    let conn;
    const remote = context && context.remote;
    // A terminal of this computer whose choice is a linked computer's browser never falls back to one here (the relay sends it there).
    if (!remote && wanted === undefined && context && context.terminal_id && defaultComputer()) {
      return Promise.reject(new BridgeError('REMOTE_UNSUPPORTED', `This is not available with another computer’s browser yet (T-Browser on ${defaultComputer().name}). Nothing was sent. For this, use a browser of this computer with --browser.`, 400));
    }
    if (remote) {
      // Another computer only ever gets T-Browser, never the Chrome extension.
      const apps = [...connections.values()].filter(item => item.kind === 'app');
      conn = wanted === undefined ? apps.sort((a, b) => b.connectedAt - a.connectedAt)[0] || null : apps.find(item => item.browserId === wanted) || null;
      if (!conn) return Promise.reject(ERRORS.BROWSER_NOT_CONNECTED('T-Browser is not connected on the browser computer: open it there.'));
      if (!conn.features.has(FEATURE.SESSION_BIND) || !conn.features.has(FEATURE.APPROVAL)) {
        return Promise.reject(new BridgeError('REMOTE_OLDER', 'T-Browser on the browser computer is too old for this: update it there.', 409));
      }
    } else if (wanted !== undefined) {
      conn = typeof wanted === 'string' ? connections.get(wanted) : null;
      if (!conn) return Promise.reject(ERRORS.BROWSER_NOT_CONNECTED(`The browser ${String(wanted).slice(0, 40)} is not connected`));
    } else conn = activeConnection();
    if (!conn) return Promise.reject(ERRORS.BROWSER_NOT_CONNECTED());
    if (conn.methods && !conn.methods.has(method)) {
      return Promise.reject(new BridgeError('UNKNOWN_METHOD', `The connected extension (version ${conn.version || '?'}) does not support ${method}; update it`, 400));
    }
    for (const [param, [feature, flag]] of Object.entries(PARAM_FEATURES[method] || {})) {
      const value = param.split('.').reduce((holder, key) => (isPlainObject(holder) ? holder[key] : undefined), rest);
      if (value !== undefined && !conn.features.has(feature)) {
        return Promise.reject(new BridgeError('UNKNOWN_METHOD', `The extension is older than this command (version ${conn.version || '?'} does not support ${flag}): reload it in chrome://extensions`, 400));
      }
    }
    // shot --scale without --zoom or --target: an extension before 1.5.0 answers "scale needs zoom or target", which says nothing of the version.
    if (method === 'page.screenshot' && rest.scale !== undefined && rest.zoom === undefined && rest.target === undefined && !conn.features.has('shot.region')) {
      return Promise.reject(new BridgeError('UNKNOWN_METHOD', `The extension is older than this command (version ${conn.version || '?'} does not support shot --scale without --zoom or --target): reload it in chrome://extensions`, 400));
    }
    // input.upload: only real files within the limits, never a credential ("Upload" in docs/design/browser-extension.md).
    if (method === 'input.upload') {
      try { rest.files = checkUploadFiles(rest.files); } catch (error) { return Promise.reject(ERRORS.BAD_PARAMS(error.message)); }
      // 1.2.0: a files_info from the HTTP body is never passed on; for an extension that asks approvals the bridge adds names, sizes and the
      // shared folder, which the question shows instead of the paths. Without the sizes the field stays out.
      delete rest.files_info;
      if (conn.features.has(FEATURE.APPROVAL)) {
        try {
          const files = rest.files.map(file => ({ name: path.basename(file), bytes: fs.statSync(file).size }));
          const dirs = new Set(rest.files.map(file => path.dirname(file)));
          rest = { ...rest, files_info: { dir: dirs.size === 1 ? [...dirs][0] : null, files } };
        } catch { /* the question shows the files alone */ }
      }
    }
    // A command of a terminal that names no tab goes to the tab that terminal used last (that the care still has), not to whatever the extension
    // would pick ("Tab ownership" in docs/design/browser-extension.md). Only when the terminal has none is no tab sent.
    const terminal = context && context.task_id !== undefined && context.task_id !== null && context.terminal_id ? context : null;
    const implicit = !NO_TAB_METHODS.has(method) && rest.tab_id === undefined && !((method === 'record.stop' || method === 'record.mark') && rest.recording_id !== undefined) && conn.features.has('close.auto');
    let prior = implicit && terminal ? care.lastTabOf(conn.browserId, terminal) : null;
    // The terminal's last tab was let go of because the person used it a moment ago: the extension names that (TAB_RELEASED) instead of "no tab".
    if (prior === null && implicit && terminal && conn.features.has('tab.released')) {
      const letGo = care.releasedLastOf(conn.browserId, terminal);
      if (letGo !== null) { prior = letGo; rest = { ...rest, tab_id: letGo }; }
    }
    if (prior !== null && rest.tab_id === undefined) rest = { ...rest, tab_id: prior };
    const timeout = timeoutFor(method, rest, timeoutMs);
    // The session comes from the terminal context the relay proved with the hook token, never from a request body; only for an extension that
    // takes it, and not for a call without a terminal.
    let session = null;
    if (terminal) {
      try { session = buildSession(terminal); } catch (error) { log(`Browser session labels: ${error.message}`); }
      if (session) noteSessionUse(conn, session.key);
      if (session && context.remote) noteRemoteSession(session, context);
      if (context.remote && !session) return Promise.reject(ERRORS.BAD_PARAMS('This computer cannot name the session'));
      if (!conn.features.has(FEATURE.SESSION_BIND)) session = null;
    }
    // 1.2.0: the saved rules of that session go with the command as a top-level field (never taken from params), only for an extension that
    // lists approval and only for a command of a session; a session without rules carries an empty list.
    let rules = null;
    if (session && typeof rulesFor === 'function' && conn.features.has(FEATURE.APPROVAL)) {
      let list = [];
      try { list = rulesFor(session.key); } catch (error) { log(`Browser rules: ${error.message}`); }
      rules = cleanRules(list);
    }
    seq += 1;
    const id = `c_${seq}`;
    let entry;
    const sent = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(ERRORS.BROWSER_TIMEOUT(method));
      }, timeout + graceMs);
      entry = { resolve, reject, timer, method, tab: null, timeout, held: null, onHeld, onResumed };
      conn.pending.set(id, entry);
      try { send(conn.ws, { type: 'cmd', id, method, params: rest, timeout_ms: timeout, ...(session ? { session } : {}), ...(rules !== null ? { rules } : {}) }); }
      catch (error) { clearTimeout(timer); conn.pending.delete(id); reject(ERRORS.BROWSER_NOT_CONNECTED()); }
    });
    return sent.then(result => {
      const used = entry.tab;
      const answer = afterResult(method, rest, result, conn, context, used);
      // The tab a command without --tab went to, and whether it differs from the terminal's last one: tcli prints "Using tab <id> · <url>" then.
      if (implicit && terminal && used && Number.isInteger(used.tab_id) && isPlainObject(answer)) {
        return { ...answer, used_tab: { tab_id: used.tab_id, implicit: true, switched: used.tab_id !== prior, ...(typeof used.url === 'string' ? { url: redactUrl(used.url.slice(0, 300)) } : {}) } };
      }
      return answer;
    }, error => {
      try { noteCare(method, rest, null, conn, context, entry.tab, error); } catch (problem) { log(`Browser tab care: ${problem.message}`); }
      throw error;
    });
  }

  // The tab care: the tab a command used (the result's `tab` of an extension from 1.0.5, else the tab of tabs.open's answer) belongs to the
  // terminal that sent it; tabs.close forgets it. Only an extension that closes with `auto` (feature close.auto) is cared for.
  function noteCare(method, params, result, conn, context, used, error = null) {
    if (!conn.features.has('close.auto')) return;
    const tab = used || (result && isPlainObject(result.tab) ? result.tab : null);
    if (!tab || !Number.isInteger(tab.tab_id)) return;
    if (method === 'tabs.close') {
      if (!error || ['TAB_NOT_ALLOWED', 'TAB_NOT_FOUND'].includes(error.code)) care.forget(conn.browserId, tab.tab_id);
      return;
    }
    if (error && error.code === 'TAB_NOT_FOUND') { care.forget(conn.browserId, tab.tab_id); return; }
    care.noteTab(conn.browserId, tab.tab_id, { context, how: tab.how === 'handed' ? 'handed' : 'group', keep: tab.keep === true || (method === 'tabs.open' && params.keep === true) });
  }

  function afterResult(method, params, result, conn, context, used = null) {
    try { noteCare(method, params, result, conn, context, used); } catch (error) { log(`Browser tab care: ${error.message}`); }
    // record.start, and tabs.open with `record` (its tab is in result.tab).
    if (recordings && (method === 'record.start' || method === 'tabs.open') && typeof result.recording_id === 'string') {
      const tab = isPlainObject(result.tab) ? result.tab : result;
      try {
        recordings.start(result.recording_id, {
          tab_id: Number.isInteger(tab.tab_id) ? tab.tab_id : Number.isInteger(params.tab_id) ? params.tab_id : null,
          browser_id: conn.browserId, task_id: context.task_id ?? null, terminal_id: context.terminal_id ?? null, url: tab.url,
          options: isPlainObject(result.options) ? result.options : undefined,
        });
      } catch (error) { log(`Browser recording ${result.recording_id} was not registered: ${error.code || error.message}`); }
    }
    if (recordings && method === 'record.stop') {
      const id = typeof result.recording_id === 'string' ? result.recording_id : params.recording_id;
      try { recordings.stop(id, { reason: 'stopped' }); } catch { /* an unknown recording */ }
    }
    if (REDACT_AGAIN.has(method) && params.raw !== true) return redactDeep(result);
    return result;
  }

  // ── Upgrade (server.js) ──
  // This machine only (404, as the access gate answers), and only from an extension page or the app's fixed Origin (403).
  function handleUpgrade(req, socket, head) {
    if (!isLocal(req)) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    const origin = String(req.headers.origin || '');
    if (!origin.startsWith('chrome-extension://') && origin !== APP_ORIGIN) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => attach(ws, { origin }));
  }

  function onEventListener(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  function closeAll() {
    care.stop();
    clearBootstrap();
    for (const conn of [...connections.values()]) drop(conn, 1001, 'Server stopping');
  }
  // routes/terminal.js through server.js: { task_id, terminal_id } of a terminal whose agent turn ended, or that was closed / restarted.
  const turnEnded = context => { try { care.turnEnded(context); } catch (error) { log(`Browser tab care: ${error.message}`); } };
  const terminalEnded = context => { try { care.terminalEnded(context); } catch (error) { log(`Browser tab care: ${error.message}`); } };

  migrateKinds();
  removeBootstrapFile(); // a file of an earlier run holds a code this server no longer knows

  return {
    createPairCode, createAppPairingFile, pair, isAppToken, defaultKind, defaultComputer, setDefaultKind, list,
    remoteSession: key => remoteSessions.get(key) || null, remoteSessionKeys: () => [...remoteSessions.keys()], status, rename, remove, command, attach, handleUpgrade, onEvent: onEventListener, closeAll,
    connected: () => connections.size > 0, turnEnded, terminalEnded, tabCare: () => care.snapshot(),
    // Sessions and requests (services/browser-sessions.js registers its handlers with onRequest).
    onRequest, send: sendTo, sessionKey, engineInfo,
    // 1.2.0 (base lines): connection changes, and whether a connected browser's hello lists a feature.
    onConnection: listener => { connectionListeners.add(listener); return () => connectionListeners.delete(listener); },
    hasFeature: (browserId, name) => { const conn = connections.get(browserId); return Boolean(conn && conn.features.has(name)); },
    sessionTimes: browserId => { const conn = connections.get(browserId); return conn ? new Map(conn.lastBrowserAt) : new Map(); },
    tabStates: browserId => { const conn = connections.get(browserId); return conn ? [...conn.tabStates.values()] : []; },
    // Whether this browser has met the session: a command of it, a tab state or a handover that names its key.
    knowsSession: (browserId, key) => {
      const conn = connections.get(browserId);
      if (!conn || typeof key !== 'string' || !key) return false;
      return conn.lastBrowserAt.has(key) || conn.handedKeys.has(key) || [...conn.tabStates.values()].some(entry => entry.session_key === key) || conn.recentEvents.some(entry => entry.session_key === key);
    },
  };
}

let shared = null;
// The addresses of T-Agent's own pages (services/own-addresses.js): this engine's (local, LAN, public, private network), then those of the linked
// engines, whose pages answer this engine's requests too ("Answering from a linked engine" in docs/design/agent-settings.md). Asking also makes stale
// linked engines be asked again, for the next connection of the browser.
function sharedOwnOrigins({ addresses = require('./own-addresses').ownAddresses, owner = () => require('./single-user').ensureSingleUser().login } = {}) {
  let ownerId;
  try { ownerId = owner(); } catch { ownerId = undefined; }
  const found = addresses({ ownerId });
  return [...found.urls, ...found.linked.flatMap(entry => entry.urls)].filter(Boolean);
}
function getBrowserBridge() {
  if (!shared) {
    shared = createBrowserBridge({
      db: require('../db'),
      pairingDir: () => require('../lib/data-home').paths().root,
      engine: () => { const found = require('./engine-identity').getEngineIdentity(); return { instance_id: found.engine_id, name: found.name }; },
      ownOrigins: () => sharedOwnOrigins(),
      describeSession: context => require('./browser-sessions').describeSession(context),
      rulesFor: key => require('./browser-approvals').getBrowserApprovals().rulesFor(key),
      recordings: require('./browser-recordings').getBrowserRecordings(),
      serverName: () => { try { return require('./engine-identity').getEngineIdentity().name || 'T-Agent'; } catch { return 'T-Agent'; } },
    });
    require('./browser-sessions').register(shared);
    require('./browser-diag').register(shared);
    require('./browser-approvals').getBrowserApprovals().attach(shared);
  }
  return shared;
}

module.exports = { KINDS, APP_ORIGIN, APP_PAIRING_FILE, DEFAULT_KEY, createBrowserBridge, getBrowserBridge, BridgeError, METHODS, PROTOCOL, CLOSE, PAIR_ALPHABET, TOKEN_PREFIX, MAX_FRAME_BYTES, EXTENSION_STATUS, hashToken, newerVersion, folderVersion, sharedOwnOrigins };
