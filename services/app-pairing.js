// Pairing the iPhone app with this engine ("Pairing" in docs/design/ios-app.md). A logged-in page asks for a code (Settings › Info › iPhone app);
// the page shows it as a QR code of a `t-agent://pair?d=…` link. The app scans it, finds an address that answers, and opens
// `<address><login path>/app-pair#code=<code>`; that page posts the code back (POST <login path>/app-pair) and gets the same login cookie as a code
// login, inside the app's web view. A code works once and for 5 minutes, and only the hash of a code is kept, in memory (a restart forgets every code,
// which only means making a new one).
const crypto = require('node:crypto');
const net = require('node:net');

const TTL_MS = 5 * 60 * 1000;
const MAX_CODES = 20;
const CODE = /^[A-Za-z0-9_-]{43}$/;
const MAX_URLS = 6;
const MAX_LINKED = 4;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const fail = (code, status) => { throw Object.assign(new Error(code), { status }); };

// An http(s) address a phone can use: a host that is not loopback, no user or password, no path, query or fragment. '' otherwise.
function phoneUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return ''; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  if (!url.hostname || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) return '';
  const host = url.hostname.toLowerCase();
  if (LOOPBACK.has(host) || (net.isIPv4(host) && host.startsWith('127.'))) return '';
  return `${url.protocol}//${url.host}`;
}

// The addresses the code names, best first: the one the page is open on (the person is using it right now), then the local network and remote
// addresses of app.json (services/app-info.js); never a loopback one. At most six, each once.
function pairUrls({ origin = '', addresses = [] } = {}) {
  const urls = [];
  const add = value => { const url = phoneUrl(value); if (url && !urls.includes(url) && urls.length < MAX_URLS) urls.push(url); };
  add(origin);
  for (const entry of Array.isArray(addresses) ? addresses : []) if (entry && entry.kind !== 'local') add(entry.url);
  return urls;
}

// The linked engines the app may open while this one is down (app.json `linked`), with their phone addresses only.
function pairLinked(linked = []) {
  return (Array.isArray(linked) ? linked : []).map(entry => ({
    name: String((entry && entry.name) || '').slice(0, 80),
    id: String((entry && entry.instance_id) || ''),
    urls: [...new Set((Array.isArray(entry && entry.urls) ? entry.urls : []).map(phoneUrl).filter(Boolean))].slice(0, MAX_URLS),
  })).filter(entry => entry.name && /^[A-Za-z0-9-]{1,64}$/.test(entry.id) && entry.urls.length).slice(0, MAX_LINKED);
}

// The link of the QR code: `t-agent://pair?d=<base64url of the JSON>` (the contract with apps/ios Pairing.swift).
function pairLink({ name, id, urls, pairPath, code, expiresAt, linked = [] }) {
  const payload = { v: 1, name: String(name || '').slice(0, 80), id, urls, pair: pairPath, code, exp: expiresAt };
  if (linked.length) payload.linked = linked;
  return `t-agent://pair?d=${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
}

function createAppPairing({ now = Date.now, random = size => crypto.randomBytes(size) } = {}) {
  const codes = new Map(); // sha256 of a code -> when it expires

  function sweep() {
    const at = now();
    for (const [key, expiresAt] of codes) if (expiresAt <= at) codes.delete(key);
  }

  // A new code. The oldest codes go when there are too many, so a page that asks again and again cannot fill the memory.
  function issue() {
    sweep();
    while (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value);
    const code = random(32).toString('base64url');
    const expiresAt = now() + TTL_MS;
    codes.set(sha256(code), expiresAt);
    return { code, expires_at: expiresAt };
  }

  // Uses a code: true, or throws APP_PAIR_CODE_INVALID (unknown, used or expired; one answer for all, so nothing is told about a code).
  function redeem(code) {
    sweep();
    if (typeof code !== 'string' || !CODE.test(code)) fail('APP_PAIR_CODE_INVALID', 400);
    const key = sha256(code);
    if (!codes.has(key)) fail('APP_PAIR_CODE_INVALID', 401);
    codes.delete(key);
    return true;
  }

  return { issue, redeem, size: () => { sweep(); return codes.size; } };
}

let shared = null;
const getAppPairing = () => { if (!shared) shared = createAppPairing(); return shared; };

module.exports = { createAppPairing, getAppPairing, pairUrls, pairLinked, pairLink, phoneUrl, TTL_MS, CODE };
