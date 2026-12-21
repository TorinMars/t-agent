'use strict';
// Item 2.2: how T-Agent Browser finds its engine and pairs with it ("Phase 2 in detail" and "Built: the bridge client (item 2.2)" in
// docs/design/browser-app-engine-connection.md). Plain logic with injected fs / fetch, so test/browser-app-bridge.test.js runs it on a
// temporary folder and against a real T-Agent test server.
//   - the data home: the DataHome preference of the app (defaults write local.t-agent.browser DataHome <path>), else TAGENT_HOME, else
//     T_AGENT_DATA_DIR, else ~/.tagent (the order of lib/data-home.js);
//   - the engine's address: `url` of <data home>/app.json, accepted only when it is a loopback http(s) address without credentials;
//   - the pairing file <data home>/browser-app-pairing.json ({ code, expires_at, kind: 'app' }): read, and removed after the trade;
//   - the trade of a code (from the file or typed) for a token at POST /api/browser-ext/pair;
//   - the token store: bridge-pairing.json in the profile folder, mode 0600. The token is never logged and never put in an error message.
const os = require('node:os');
const path = require('node:path');

const APP_ORIGIN = 't-agent-browser://app'; // the Origin of the socket; services/browser-bridge.js APP_ORIGIN
const PAIRING_FILE = 'browser-app-pairing.json';
const APP_JSON = 'app.json';
const TOKEN_FILE = 'bridge-pairing.json';
const PAIR_PATH = '/api/browser-ext/pair';
const WS_PATH = '/api/browser-ext/ws';
const DEFAULTS_DOMAIN = 'local.t-agent.browser';
const TOKEN_PATTERN = /^tab_[A-Za-z0-9_-]{20,200}$/;
const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

class PairingError extends Error {
  constructor(code, message) { super(message); this.name = 'PairingError'; this.code = code; }
}

// What a person types: any case, with spaces or dashes between the characters.
function normalizeCode(value) {
  const code = String(value == null ? '' : value).toUpperCase().replace(/[\s-]+/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

// The DataHome preference, read with `defaults` (a Finder-launched app never sees a TAGENT_HOME of a shell profile). `run` is injected.
function readDataHomePreference(run) {
  try {
    const text = String(run('defaults', ['read', DEFAULTS_DOMAIN, 'DataHome']) || '').trim();
    return text || null;
  } catch { return null; }
}

function resolveDataHome({ env = process.env, homedir = os.homedir, preference = null } = {}) {
  const expand = value => (value === '~' ? homedir() : value.startsWith('~/') ? path.join(homedir(), value.slice(2)) : value);
  for (const value of [preference, env.TAGENT_HOME, env.T_AGENT_DATA_DIR]) {
    const text = String(value || '').trim();
    if (text) return path.resolve(expand(text));
  }
  return path.join(homedir(), '.tagent');
}

// The loopback address of the running engine from app.json, or null.
function readServerUrl({ fs, dataHome }) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(path.join(dataHome, APP_JSON), 'utf8')); } catch { return null; }
  let url;
  try { url = new URL(String(parsed && parsed.url)); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK.has(url.hostname) || url.username || url.password) return null;
  return url.origin;
}

// The WebSocket address of an engine address.
function socketUrl(serverUrl) {
  const url = new URL(WS_PATH, serverUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

// The pairing file: { code, expiresAt } while it is valid, else null (an expired or damaged file is removed).
function readPairingFile({ fs, dataHome, now = Date.now }) {
  const file = path.join(dataHome, PAIRING_FILE);
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const code = normalizeCode(parsed && parsed.code);
  const expiresAt = Date.parse(parsed && parsed.expires_at);
  if (!code || !Number.isFinite(expiresAt) || expiresAt <= now()) { removePairingFile({ fs, dataHome }); return null; }
  return { code, expiresAt };
}

function removePairingFile({ fs, dataHome }) {
  try { fs.unlinkSync(path.join(dataHome, PAIRING_FILE)); } catch { /* not there */ }
}

// Trades a code for a token. Resolves { token, browserId, serverName }. The engine answers { error, message } for a bad code; a network
// failure is PAIRING_UNREACHABLE (the code may still be good, so the caller keeps the pairing file).
async function pairWithCode({ fetchImpl = fetch, serverUrl, code, name = 'T-Agent Browser', version = null, userAgent = null, timeoutMs = 10000 }) {
  const given = normalizeCode(code);
  if (!given) throw new PairingError('PAIR_CODE_INVALID', 'The code has 8 letters and digits');
  let response;
  try {
    response = await fetchImpl(new URL(PAIR_PATH, serverUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: given, name, version, user_agent: userAgent, kind: 'app' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { throw new PairingError('PAIRING_UNREACHABLE', 'T-Agent did not answer'); }
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok || !body || typeof body.token !== 'string') {
    const code = body && typeof body.error === 'string' ? body.error : 'PAIRING_FAILED';
    throw new PairingError(code, body && typeof body.message === 'string' ? body.message : 'T-Agent refused the pairing');
  }
  if (!TOKEN_PATTERN.test(body.token)) throw new PairingError('PAIRING_FAILED', 'T-Agent sent a token in an unexpected form');
  return { token: body.token, browserId: String(body.browser_id || ''), serverName: String(body.server_name || '') };
}

// The token in the profile folder (mode 0600, written through a temporary file and a rename). A file that is open to the group or others
// is repaired to 0600 when it is read.
function createTokenStore({ fs, dir }) {
  const file = path.join(dir, TOKEN_FILE);
  return {
    file,
    load() {
      try {
        const mode = fs.statSync(file).mode & 0o777;
        if (mode & 0o077) fs.chmodSync(file, 0o600);
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || !TOKEN_PATTERN.test(String(parsed.token))) return null;
        return { token: parsed.token, browserId: String(parsed.browser_id || ''), serverName: String(parsed.server_name || ''), pairedAt: String(parsed.paired_at || '') };
      } catch { return null; }
    },
    save({ token, browserId = '', serverName = '' }, now = Date.now) {
      if (!TOKEN_PATTERN.test(String(token))) throw new PairingError('PAIRING_FAILED', 'The token is not in the expected form');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify({ version: 1, token, browser_id: browserId, server_name: serverName, paired_at: new Date(now()).toISOString() })}\n`, { mode: 0o600 });
      fs.chmodSync(temp, 0o600);
      fs.renameSync(temp, file);
    },
    clear() { try { fs.unlinkSync(file); } catch { /* not there */ } },
  };
}

module.exports = {
  APP_ORIGIN, PAIRING_FILE, APP_JSON, TOKEN_FILE, PAIR_PATH, WS_PATH, PairingError,
  normalizeCode, readDataHomePreference, resolveDataHome, readServerUrl, socketUrl, readPairingFile, removePairingFile, pairWithCode, createTokenStore,
};
