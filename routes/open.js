'use strict';
// The handoff page of app-first links ("App-first links" in docs/design/open-links.md): GET /open?to=<page path of this engine>. A program (tcli proto, later others)
// prints `https://<engine>/open?to=%2Fh5%3Fproto%3D<id>`; a phone with the T-Agent Android app opens the page in the app, any other client gets the page in its browser.
// It is mounted in server.js BEFORE the login gate: it holds no data and needs no login (the target page asks for the login as usual). Only a page path of this same
// engine is accepted as `to` (lib/app-first-link.js `validTarget`); anything else is 400 and never a redirect to another site.
//   - the T-Agent apps' web view (user agent `T-AgentAndroid/` or `T-AgentiOS/`), a computer, an iPhone: 302 to `to` at once;
//   - a browser on Android: a small page that goes to the intent address (Chrome opens the app, or the plain page when the app is not installed) and also shows two
//     normal links, "Open in the T-Agent app" (a tap is a gesture, for browsers that ignore a script's intent) and "Open in the browser"; without scripts a meta
//     refresh goes to the plain page.
const crypto = require('node:crypto');
const express = require('express');
const { validTarget, androidIntentUrl, clientKind } = require('../lib/app-first-link');

const escapeHtml = text => String(text).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const STYLE = 'body{margin:0;background:#121212;color:#fff;font:16px/1.5 system-ui,sans-serif}main{max-width:400px;margin:0 auto;padding:48px 24px}h1{font-size:20px;font-weight:500;margin:0 0 8px}p{margin:8px 0;color:#b3b3b3}a{display:block;margin:16px 0 0;padding:12px 16px;border-radius:8px;text-align:center;text-decoration:none;font-weight:500}#app{background:#90caf9;color:#000}#web{border:1px solid #666;color:#90caf9}';
const SCRIPT = "location.replace(document.getElementById('app').href);";

function securityHeaders(res) {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', Vary: 'User-Agent' });
}

function handoffPage({ nonce, intent, web }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Open T-Agent</title>
<noscript><meta http-equiv="refresh" content="0;url=${escapeHtml(web)}"></noscript>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>Opening T-Agent</h1>
<p>If the app does not open, use one of the links below.</p>
<a id="app" href="${escapeHtml(intent)}">Open in the T-Agent app</a>
<a id="web" href="${escapeHtml(web)}">Open in the browser</a>
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}

// options: publicBase (req) => the address the engine is reached at (its public address, else the address of the request), for the web address of the fallback.
function createOpenRouter({ publicBase = null } = {}) {
  const router = express.Router();
  const base = req => {
    if (publicBase) return publicBase(req);
    try { const address = require('../services/public-address').getPublicAddress().read(); if (address && address.address) return address.address; } catch { /* the address of the request */ }
    return `${req.protocol}://${req.get('host')}`;
  };

  router.get('/', (req, res) => {
    securityHeaders(res);
    const target = req.query.to;
    if (!validTarget(target)) {
      return res.status(400).type('text/plain').set('Content-Security-Policy', "default-src 'none'").send('This link is not valid: it must point to a page of this T-Agent.');
    }
    if (clientKind(req.get('user-agent')) !== 'android') return res.redirect(302, target);
    const web = `${String(base(req)).replace(/\/+$/, '')}${target}`;
    const nonce = crypto.randomBytes(16).toString('base64');
    res.set('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    return res.status(200).type('html').send(handoffPage({ nonce, intent: androidIntentUrl(target, web), web }));
  });
  // Anything but a plain visit of exactly /open is not offered.
  router.use((req, res) => res.status(404).type('text/plain').send('Not found'));
  return router;
}

module.exports = { createOpenRouter, handoffPage };
