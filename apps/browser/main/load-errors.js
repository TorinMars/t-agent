'use strict';
// A load that failed, a certificate problem, and what the person is told. Pure: the classification, the certificate exceptions (kept in memory
// only) and the script that draws the page inside the tab's empty error document. The wiring is site-host.js. "Error pages" in docs/design/browser-app-sites.md.

const ABORTED = -3;

// Chromium's network error codes by what the person can understand.
const CLASSES = Object.freeze({
  '-106': 'offline', '-21': 'offline', '-105': 'not-found', '-137': 'not-found', '-102': 'refused', '-7': 'timeout', '-118': 'timeout',
  '-100': 'closed', '-101': 'closed', '-324': 'closed', '-109': 'unreachable', '-310': 'redirects',
});

const MESSAGES = Object.freeze({
  offline: ['You are not connected to the internet', 'Check the network connection, then try again.'],
  'not-found': ['This site cannot be found', 'Check the address for typing mistakes.'],
  refused: ['The connection was refused', 'The server is not accepting connections.'],
  timeout: ['The site took too long to answer', 'Try again in a moment.'],
  closed: ['The connection was closed', 'The server ended the connection before the page arrived.'],
  unreachable: ['The site cannot be reached', 'No network route leads to this address.'],
  redirects: ['Too many redirects', 'The site keeps sending the browser to another address. Clearing its cookies may help.'],
  other: ['The page could not be loaded', 'Something went wrong while loading it.'],
});

const isCertificateCode = code => Number(code) <= -200 && Number(code) > -300;

// null for a load that was stopped on purpose (a new navigation, a download).
function classifyLoadError(code, description = '') {
  if (Number(code) === ABORTED) return null;
  const kind = CLASSES[String(code)] || 'other';
  const [title, detail] = MESSAGES[kind];
  return { kind, title, detail, code: `${description || 'ERR_FAILED'} (${code})` };
}

const CERTIFICATE = Object.freeze({
  '-200': ['wrong-name', 'The certificate belongs to another name'],
  '-201': ['expired', 'The certificate has expired or is not valid yet'],
  '-202': ['not-trusted', 'The certificate is not from an authority this computer trusts'],
});
function classifyCertError(code, description = '') {
  const [kind, reason] = CERTIFICATE[String(code)] || ['other', 'The certificate has a problem'];
  return { kind, reason, code: `${description || 'ERR_CERT'} (${code})` };
}

const hostKey = value => { try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'wss:' ? url.host.toLowerCase() : null; } catch { return null; } };

// The certificates the person chose to go on with, until the app quits. Never written anywhere.
function createCertExceptions() {
  const allowed = new Set();
  const key = (url, fingerprint) => { const host = hostKey(url); return host && fingerprint ? `${host} ${fingerprint}` : null; };
  return {
    add(url, fingerprint) { const value = key(url, fingerprint); if (value) allowed.add(value); return Boolean(value); },
    has(url, fingerprint) { const value = key(url, fingerprint); return value !== null && allowed.has(value); },
    hasHost(url) { const host = hostKey(url); return host !== null && [...allowed].some(value => value.startsWith(`${host} `)); },
    get size() { return allowed.size; },
  };
}

// Runs in the tab's error document (no origin, no script of the site). `page`: { title, heading, lines: [], code, buttons: [{ id, label, primary }],
// advanced?: { label, text, link: { id, label } }, tone: 'error' | 'warning' }. Resolves with the id of what was pressed.
const PAGE_SCRIPT = `(page => new Promise(resolve => {
  const root = document.documentElement;
  root.innerHTML = '<head><meta charset="utf-8"></head><body></body>';
  document.title = page.title;
  const style = document.createElement('style');
  style.textContent = 'body{margin:0;background:#121212;color:#fff;font:14px/20px -apple-system,BlinkMacSystemFont,sans-serif;display:flex;justify-content:center}'
    + 'main{max-width:560px;width:100%;padding:96px 24px 24px;box-sizing:border-box}h1{font-size:20px;line-height:32px;font-weight:500;margin:0 0 16px}'
    + 'p{margin:0 0 8px;color:rgba(255,255,255,.7);overflow-wrap:anywhere}.code{font-size:12px;color:rgba(255,255,255,.5);margin-top:16px}'
    + '.row{display:flex;gap:8px;margin-top:24px;flex-wrap:wrap}button{font:500 14px/20px inherit;min-height:36px;padding:8px 16px;border-radius:8px;border:0;cursor:pointer;background:transparent;color:#90caf9}'
    + 'button.primary{background:#90caf9;color:rgba(0,0,0,.87)}button:focus-visible{outline:2px solid #fff;outline-offset:2px}'
    + 'details{margin-top:24px}summary{cursor:pointer;color:#90caf9;min-height:32px}a{color:#f44336;cursor:pointer;text-decoration:underline}.warning h1{color:#f44336}';
  document.head.appendChild(style);
  const make = (tag, text, parent) => { const node = document.createElement(tag); if (text) node.textContent = text; (parent || document.body).appendChild(node); return node; };
  const main = make('main');
  if (page.tone === 'warning') main.className = 'warning';
  make('h1', page.heading, main);
  for (const line of page.lines) make('p', line, main);
  if (page.code) make('p', page.code, main).className = 'code';
  const row = make('div', '', main);
  row.className = 'row';
  for (const item of page.buttons) {
    const button = make('button', item.label, row);
    button.id = item.id;
    if (item.primary) button.className = 'primary';
    button.addEventListener('click', () => resolve(item.id));
  }
  if (page.advanced) {
    const details = make('details', '', main);
    make('summary', page.advanced.label, details).id = 'advanced';
    make('p', page.advanced.text, details);
    const link = make('a', page.advanced.link.label, make('p', '', details));
    link.id = page.advanced.link.id;
    link.addEventListener('click', () => resolve(page.advanced.link.id));
  }
}))`;
const pageScript = page => `${PAGE_SCRIPT}(${JSON.stringify(page).replace(/</g, '\\u003c')})`;

module.exports = { ABORTED, classifyLoadError, classifyCertError, isCertificateCode, createCertExceptions, pageScript, hostKey };
