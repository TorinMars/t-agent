'use strict';
// The browser's own pages (item 1.5): tagent-browser://downloads, history, bookmarks, import and settings. They are the React page apps/browser/ui/internal.html
// (built into ui/dist/ by scripts/build-browser-ui.js), served by a protocol handler on the profile's session from three files only; the page
// reads its own host name to know which of them it is. They get the data groups of internal-preload.js, registered as a session preload that
// stays silent on every other address. "Internal pages" in docs/design/browser-app-data.md.
const fs = require('node:fs');
const path = require('node:path');
const { internalPageName, INTERNAL_NAMES } = require('./tab-model');

const SCHEME = 'tagent-browser';
const DIST = path.join(__dirname, '..', 'ui', 'dist');
// What a request may fetch: the page, its script and the language files. Nothing else of the folder is reachable.
const FILES = Object.freeze({
  '/': { file: 'internal.html', type: 'text/html; charset=utf-8' },
  '/internal.js': { file: 'internal.js', type: 'text/javascript; charset=utf-8' },
  '/i18n.js': { file: 'i18n.js', type: 'text/javascript; charset=utf-8' },
});

// Must run before the app is ready: the scheme is standard (so the host name is the page) and secure (a page of our own, as https is).
function registerInternalScheme() {
  const { protocol } = require('electron');
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, stream: false } }]);
}

// The answer to one request: { status, type, body } (pure apart from reading the file; `read` is injected for tests).
function respond(requestUrl, read = file => fs.readFileSync(path.join(DIST, file))) {
  let url;
  try { url = new URL(requestUrl); } catch { return { status: 400, type: 'text/plain', body: 'Bad request' }; }
  if (url.protocol !== `${SCHEME}:` || !INTERNAL_NAMES.includes(url.hostname)) return { status: 404, type: 'text/plain', body: 'Not found' };
  const entry = Object.prototype.hasOwnProperty.call(FILES, url.pathname) ? FILES[url.pathname] : null;
  if (!entry) return { status: 404, type: 'text/plain', body: 'Not found' };
  try { return { status: 200, type: entry.type, body: read(entry.file) }; } catch { return { status: 404, type: 'text/plain', body: 'Not found' }; }
}

// Serves the pages on a session and gives its tabs the internal preload.
function installInternalPages(session) {
  session.protocol.handle(SCHEME, request => {
    const answer = respond(request.url);
    return new Response(answer.body, { status: answer.status, headers: { 'content-type': answer.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  });
  session.registerPreloadScript({ id: 'ta-internal-pages', type: 'frame', filePath: path.join(__dirname, 'internal-preload.js') });
}

module.exports = { SCHEME, FILES, registerInternalScheme, respond, installInternalPages, internalPageName };
