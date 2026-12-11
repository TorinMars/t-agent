'use strict';
// The handoff page of app-first links: GET /open?to=<page path> (routes/open.js, lib/app-first-link.js; "App-first links" in docs/design/open-links.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { validTarget, appFirstLink, androidIntentUrl, clientKind, MAX_TO_LENGTH } = require('../lib/app-first-link');
const { createOpenRouter } = require('../routes/open');
const loginGate = require('../lib/login-gate');

const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ANDROID_APP = `${ANDROID_CHROME} T-AgentAndroid/2.247.0`;
const IPHONE_APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 T-AgentiOS/1.0';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

test('validTarget: a page path of this engine and nothing else', () => {
  for (const good of ['/', '/h5', '/h5?proto=pr-abcde12345', '/h5?proto=pr-abcde12345&screen=cart', '/h5?x=%2F%2Fevil.example', '/?openAttention=local:12', '/h5#section', '/a/b/c.html']) {
    assert.equal(validTarget(good), true, good);
  }
  const refused = [
    undefined, null, 5, ['/h5'], { a: '/h5' }, '', 'h5', 'h5?x=1', 'https://evil.example/', 'http://evil.example', 'javascript:alert(1)', 'data:text/html,x', 'intent://x#Intent;end', 't-agent://pair?d=x',
    '//evil.example', '//evil.example/h5', '/\\evil.example', '/\\\\evil.example', '/h5\\x', '\\evil', ' /h5', '/h5 x', '/h5\n', '/h5\r\nSet-Cookie: a=b', '/h5\t', '/h5\u0000', '/h5\u007f', '/hé', '/h5‮',
    '/%2Fevil.example', '/%2f%2fevil.example', '/%5Cevil.example', '/%5cevil.example', '/h5%0d%0aX: y', '/h5%00', '/%E0%A4%A', '/h5?x=%5C',
    '/open', '/open?to=%2Fh5', '/OPEN', '/open/', 'x'.repeat(MAX_TO_LENGTH + 1),
  ];
  for (const bad of refused) assert.equal(validTarget(bad), false, JSON.stringify(bad));
  assert.equal(validTarget(`/${'a'.repeat(MAX_TO_LENGTH - 1)}`), true, 'the limit itself is fine');
});

test('appFirstLink: the address and path become one /open?to= link', () => {
  assert.equal(appFirstLink('https://t01.example.com/h5?proto=pr-abcde12345'), 'https://t01.example.com/open?to=%2Fh5%3Fproto%3Dpr-abcde12345');
  assert.equal(appFirstLink('http://192.168.1.5:3000/h5?proto=pr-abcde12345&screen=cart'), 'http://192.168.1.5:3000/open?to=%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Dcart');
  // Not a page address of an http(s) engine, or not a valid target: given back as it is.
  for (const same of ['not a url', 'ftp://x.example/h5', 'https://x.example/open?to=%2Fh5']) assert.equal(appFirstLink(same), same);
  // The link reads back to the same target.
  const link = new URL(appFirstLink('https://x.example/h5?proto=pr-abcde12345&screen=a b'));
  assert.equal(link.pathname, '/open');
  assert.equal(link.searchParams.get('to'), '/h5?proto=pr-abcde12345&screen=a%20b');
});

test('androidIntentUrl: encoded once, the package and the fallback in the intent', () => {
  const intent = androidIntentUrl('/h5?proto=pr-abcde12345&screen=a', 'https://t01.example.com/h5?proto=pr-abcde12345&screen=a');
  assert.equal(intent, 'intent://open?to=%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Da#Intent;scheme=t-agent;package=local.tagent.android;S.browser_fallback_url=https%3A%2F%2Ft01.example.com%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Da;end');
  // A `;` or `=` in the target or the fallback cannot end an intent part: they are percent-encoded.
  const tricky = androidIntentUrl('/h5?a=1;end', 'https://x.example/h5?b=2;S.package=evil');
  assert.equal(tricky.split(';').length, 5, tricky);
  assert.ok(!tricky.includes('S.package=evil'));
});

test('clientKind: the apps mark their user agents; Android, anything else', () => {
  assert.equal(clientKind(ANDROID_APP), 'app');
  assert.equal(clientKind(IPHONE_APP), 'app');
  assert.equal(clientKind(ANDROID_CHROME), 'android');
  assert.equal(clientKind(IPHONE_SAFARI), 'other');
  assert.equal(clientKind(DESKTOP), 'other');
  assert.equal(clientKind(undefined), 'other');
});

async function withServer(run, options = {}) {
  const app = express();
  // The login gate of server.js is after /open: a logged-out request still reaches the route.
  app.use('/open', createOpenRouter({ publicBase: () => 'https://t01.example.com', ...options }));
  app.use(loginGate.createLoginGate({ loginPath: '/torin/hide/login', isAuthenticated: () => false }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await run(base); } finally { await new Promise(resolve => server.close(resolve)); }
}
const get = (base, query, userAgent, method = 'GET') => fetch(`${base}/open${query}`, { method, redirect: 'manual', headers: userAgent ? { 'User-Agent': userAgent } : {} });
const TO = '?to=%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Dcart';

test('the app, a computer and an iPhone are redirected to the page at once', async () => {
  await withServer(async base => {
    for (const agent of [ANDROID_APP, IPHONE_APP, IPHONE_SAFARI, DESKTOP, undefined]) {
      const response = await get(base, TO, agent);
      assert.equal(response.status, 302, String(agent));
      assert.equal(response.headers.get('location'), '/h5?proto=pr-abcde12345&screen=cart', 'a path of this engine, never another address');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
      assert.match(response.headers.get('vary'), /User-Agent/i);
      await response.arrayBuffer();
    }
  });
});

test('a browser on Android gets the handoff page: intent, fallback, plain links, strict CSP', async () => {
  await withServer(async base => {
    const response = await get(base, TO, ANDROID_CHROME);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const csp = response.headers.get('content-security-policy');
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)[1];
    assert.match(csp, /^default-src 'none'; script-src 'nonce-[^']+'; style-src 'nonce-[^']+'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'$/);
    const html = await response.text();
    const web = 'https://t01.example.com/h5?proto=pr-abcde12345&amp;screen=cart';
    const intent = 'intent://open?to=%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Dcart#Intent;scheme=t-agent;package=local.tagent.android;S.browser_fallback_url=https%3A%2F%2Ft01.example.com%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Dcart;end';
    assert.ok(html.includes(`<a id="app" href="${intent}">`), 'the intent link');
    assert.ok(html.includes(`<a id="web" href="${web}">Open in the browser</a>`), 'the plain link to the page (never /open again)');
    assert.ok(html.includes(`<noscript><meta http-equiv="refresh" content="0;url=${web}"></noscript>`), 'without scripts: the page');
    assert.ok(html.includes(`<script nonce="${nonce}">location.replace(document.getElementById('app').href);</script>`), 'one static script');
    assert.equal((html.match(/<script/g) || []).length, 1);
    assert.ok(html.includes(`<style nonce="${nonce}">`));
    assert.doesNotMatch(html, /\son\w+=/i, 'no inline event handler');
    // A new nonce each time.
    const again = await (await get(base, TO, ANDROID_CHROME)).text();
    assert.notEqual(/nonce="([^"]+)"/.exec(again)[1], nonce);
  });
});

test('the web address of the fallback follows the engine address (public address, else the request)', async () => {
  await withServer(async base => {
    const html = await (await get(base, '?to=%2Fh5', ANDROID_CHROME)).text();
    assert.match(html, /<a id="web" href="http:\/\/127\.0\.0\.1:\d+\/h5">/);
  }, { publicBase: null });
});

test('a target that is not a page path of this engine is 400 with a plain message, never a redirect', async () => {
  await withServer(async base => {
    const queries = ['', '?to=', '?to=https%3A%2F%2Fevil.example%2F', '?to=%2F%2Fevil.example', '?to=%2F%5Cevil.example', '?to=javascript%3Aalert(1)', '?to=%2F%252Fevil.example',
      '?to=%2Fh5%0D%0ASet-Cookie%3A%20a%3Db', '?to=%2Fopen%3Fto%3D%252Fh5', '?to=%2Fh5&to=%2Fh5', '?to[a]=%2Fh5', `?to=%2F${'a'.repeat(MAX_TO_LENGTH)}`, '?to=%E0%A4%A'];
    for (const query of queries) {
      for (const agent of [ANDROID_CHROME, DESKTOP, ANDROID_APP]) {
        const response = await get(base, query, agent);
        assert.equal(response.status, 400, `${query} ${agent.slice(-20)}`);
        assert.equal(response.headers.get('location'), null);
        assert.match(response.headers.get('content-type'), /^text\/plain/);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('content-security-policy'), "default-src 'none'");
        assert.equal(await response.text(), 'This link is not valid: it must point to a page of this T-Agent.');
      }
    }
  });
});

test('no login is needed, HEAD works, and nothing else under /open is offered', async () => {
  await withServer(async base => {
    assert.equal((await get(base, TO, DESKTOP)).status, 302, 'the gate that follows would answer 404 to a logged-out request');
    assert.equal((await get(base, TO, DESKTOP, 'HEAD')).status, 302);
    assert.equal((await fetch(`${base}/open`, { method: 'POST', redirect: 'manual' })).status, 404);
    assert.equal((await fetch(`${base}/open/x${TO}`, { redirect: 'manual' })).status, 404);
    assert.equal((await fetch(`${base}/h5`, { redirect: 'manual' })).status, 302, 'the page itself still goes to the login');
  });
});

test('server.js mounts /open before the login gate; /open cannot be a login path', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const mount = source.indexOf("app.use('/open', require('./routes/open').createOpenRouter());");
  const gate = source.indexOf('app.use(createLoginGate(');
  assert.ok(mount > 0 && gate > mount, '/open is mounted before the login gate');
  assert.equal(loginGate.resolveLoginPath('/open/login'), loginGate.DEFAULT_LOGIN_PATH, 'a login path may not start with /open');
});
