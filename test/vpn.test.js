// services/vpn.js and routes/vpn.js: the VPN profile of the Android app ("Server side" in docs/design/android-vpn.md). The subscription address is kept encrypted,
// the page never gets it or the profile, the engine fetches the profile itself (a local stub server stands for the provider), keeps a cache per engine, serves it to
// the app with an ETag, and to another Clash app by a token; the timer is driven by a fake clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const { createVpn, VpnError, fetchProfileDefault, checkUrl, hintOf, inspectProfile, LIMITS, UPDATE_HOURS, DEFAULT_HOURS, contentKeyOf, CONTENT_SECTIONS, summarizeChange, CHANGES_KEPT } = require('../services/vpn');
const { createVpnRouter, createVpnAppsRouter, createVpnAppConfigRouter, createVpnProfileRouter, createLimiter } = require('../routes/vpn');
const { createPhoneAppsMainOnly } = require('../middleware/phone-apps-main-only');
const { decryptToken } = require('../lib/token-crypto');
const syncStore = require('../services/settings-sync-store');

const OWNER = 'me';
const SECRET = 'session-secret';
const PROFILE = [
  'proxies:',
  '  - { name: "HK 01", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: "hunter2-secret" }',
  '  - { name: "JP 01", type: ss, server: 1.2.3.5, port: 8388, cipher: aes-128-gcm, password: "hunter2-secret" }',
  'proxy-groups:',
  '  - { name: Proxy, type: select, proxies: ["HK 01", "JP 01"] }',
  '  - { name: Auto, type: url-test, proxies: ["HK 01", "JP 01"], url: "http://www.gstatic.com/generate_204", interval: 300 }',
  'rules:',
  '  - MATCH,Proxy',
  '',
].join('\n');

function makeDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
}

// A stub provider: `handler(req, res)` answers; the address is on 127.0.0.1.
async function provider(handler) {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push({ url: req.url, headers: req.headers }); handler(req, res, hits); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}
const sends = (body, headers = {}) => (req, res) => { res.writeHead(200, { 'Content-Type': 'text/yaml', ...headers }); res.end(body); };

function make(options = {}) {
  const db = makeDb();
  const clock = { now: 1_000_000 };
  const changes = [];
  const service = createVpn({
    db, sessionSecret: SECRET, now: () => clock.now, settingChanged: group => changes.push(group), owner: () => OWNER, log: { warn() {} }, ...options,
  });
  return { db, clock, changes, service };
}
const rawRow = (db, key) => db.prepare('SELECT value FROM system_state WHERE key = ?').get(key);

test('the address is checked: http and https only, no spaces, a length limit; the hint shows the host and the last 4 characters only', () => {
  assert.equal(checkUrl(' https://sub.example.com/api/v1/client/subscribe?token=abcd1234 '), 'https://sub.example.com/api/v1/client/subscribe?token=abcd1234');
  assert.equal(checkUrl('http://10.0.0.5:8080/sub'), 'http://10.0.0.5:8080/sub');
  for (const bad of ['', '   ', 'ftp://example.com/a', 'file:///etc/passwd', 'javascript:alert(1)', 'example.com/sub', 'https://', 'https://a b.example/x', `https://example.com/${'a'.repeat(LIMITS.urlChars)}`]) {
    assert.throws(() => checkUrl(bad), error => error instanceof VpnError && error.code === 'VPN_URL_INVALID', bad);
  }
  assert.equal(hintOf('https://sub.example.com:8443/api/v1/client/subscribe?token=abcd1234'), 'https://sub.example.com:8443/…1234');
  assert.doesNotMatch(hintOf('https://sub.example.com/secret-path/token-value-9999'), /secret-path|token-value/);
});

test('a profile must be a Clash profile: proxies or proxy-providers; the proxies and the group names are counted', () => {
  assert.deepEqual(inspectProfile(PROFILE), { proxies: 2, groups: ['Proxy', 'Auto'] });
  assert.deepEqual(inspectProfile('proxy-providers:\n  p1: { type: http, url: "https://x.example/p", path: ./p1.yaml, interval: 3600 }\nproxy-groups:\n  - { name: G, type: select, use: [p1] }\n'), { proxies: 0, groups: ['G'] });
  assert.deepEqual(inspectProfile('{"proxies": [{"name": "a", "type": "ss"}]}'), { proxies: 1, groups: [] }, 'JSON is YAML');
  assert.deepEqual(inspectProfile('proxy-groups:\n  - &g { name: A, type: select, proxies: [DIRECT] }\n  - { <<: *g, name: B }\nproxies: []\n').groups, ['A', 'B'], 'anchors and merge keys');
  for (const bad of ['', 'just text', '- a\n- b\n', 'dmxlc3M6Ly9leGFtcGxl\n', 'rules:\n  - MATCH,DIRECT\n', 'a: [unclosed', '<!DOCTYPE html><html><body>Login</body></html>', 'proxies: notalist\n']) {
    assert.throws(() => inspectProfile(bad), error => error.code === 'VPN_NOT_CLASH' && error.message === 'This subscription is not a Clash profile', JSON.stringify(bad));
  }
});

test('saving: the address is stored encrypted, the page view has a hint only, an empty address clears, the interval is validated', async () => {
  const stub = await provider(sends(PROFILE));
  try {
    const { db, service, changes } = make();
    assert.deepEqual(service.view(OWNER), { has_subscription: false, subscription_hint: '', update_hours: 1, apps: { mode: 'all', count: 0 }, profile: { updated_at: null, proxies: 0, groups: [], error: null, changes: [] }, token: { has_token: false, created_at: null } });
    const address = `${stub.base}/sub/abcdef-1234`;
    const saved = await service.save(OWNER, { subscription_url: address, update_hours: 12 });
    assert.equal(saved.has_subscription, true);
    assert.equal(saved.update_hours, 12);
    assert.equal(saved.subscription_hint, `${stub.base}/…1234`);
    assert.deepEqual(saved.profile, { updated_at: 1_000_000, proxies: 2, groups: ['Proxy', 'Auto'], error: null, changes: [] });
    assert.deepEqual(changes, ['vpn'], 'the sync is told once');
    const everything = JSON.stringify(saved);
    assert.ok(!everything.includes('abcdef') && !everything.includes('hunter2'), 'the view holds neither the address nor the profile');
    // At rest: encrypted rows, no plain address and no plain profile.
    const row = rawRow(db, `vpn:${OWNER}`).value;
    assert.ok(!row.includes('127.0.0.1') && !row.includes('abcdef'));
    assert.deepEqual(JSON.parse(decryptToken(row, SECRET)), { subscription_url: address, update_hours: 12, apps: { mode: 'all', packages: [] } });
    const cache = rawRow(db, `vpn_profile_v1:${OWNER}`).value;
    assert.ok(!cache.includes('hunter2') && !cache.includes('HK 01'));
    assert.equal(JSON.parse(decryptToken(cache, SECRET)).sha256, crypto.createHash('sha256').update(PROFILE).digest('hex'));

    // Only the interval: no fetch, the sync is told.
    const hitsBefore = stub.hits.length;
    assert.equal((await service.save(OWNER, { update_hours: 48 })).update_hours, 48);
    assert.equal(stub.hits.length, hitsBefore);
    assert.deepEqual(changes, ['vpn', 'vpn']);
    // The same body again changes nothing.
    await service.save(OWNER, { subscription_url: address, update_hours: 48 });
    assert.deepEqual(changes, ['vpn', 'vpn']);
    assert.equal(stub.hits.length, hitsBefore);

    for (const hours of [2, 3, 5, 7, -1, 1.5, '24', '1', 'x', null, 100]) {
      await assert.rejects(service.save(OWNER, { update_hours: hours }), error => error.code === 'VPN_HOURS_INVALID', String(hours));
    }
    assert.equal((await service.save(OWNER, { update_hours: 0 })).update_hours, 0, '0 is manual');
    await assert.rejects(service.save(OWNER, { subscription_url: 'ftp://x.example/a' }), error => error.code === 'VPN_URL_INVALID');
    await assert.rejects(service.save(OWNER, { subscription_url: 42 }), error => error.code === 'VPN_URL_INVALID');
    assert.equal(service.view(OWNER).has_subscription, true, 'a refused change keeps the saved address');

    const cleared = await service.save(OWNER, { subscription_url: '' });
    assert.equal(cleared.has_subscription, false);
    assert.deepEqual(cleared.profile, { updated_at: null, proxies: 0, groups: [], error: null, changes: [] });
    assert.equal(rawRow(db, `vpn:${OWNER}`), undefined);
    assert.equal(rawRow(db, `vpn_profile_v1:${OWNER}`), undefined, 'the cached profile goes with the address');
    await assert.rejects(service.refresh(OWNER), error => error.statusCode === 404 && error.code === 'VPN_NO_SUBSCRIPTION');
  } finally { await stub.close(); }
});

test('the fetch sends the Clash user agent and follows redirects; a gzip answer is read', async () => {
  const stub = await provider((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/final' }); return res.end(); }
    res.writeHead(200, { 'Content-Encoding': 'gzip' });
    return res.end(zlib.gzipSync(PROFILE));
  });
  try {
    const { service } = make();
    const view = await service.save(OWNER, { subscription_url: `${stub.base}/redirect` });
    assert.equal(view.profile.proxies, 2);
    assert.equal(stub.hits[0].headers['user-agent'], 'clash.meta');
    assert.deepEqual(stub.hits.map(hit => hit.url), ['/redirect', '/final']);
  } finally { await stub.close(); }
});

test('a failed fetch keeps the last good copy and notes the error; the failures are named in English', async () => {
  let mode = 'good';
  const stub = await provider((req, res) => {
    if (mode === 'good') return sends(PROFILE)(req, res);
    if (mode === 'html') return sends('<html><body>Please sign in</body></html>')(req, res);
    if (mode === '500') { res.writeHead(500); return res.end('boom'); }
    if (mode === 'big') { res.writeHead(200); return res.end(Buffer.alloc(LIMITS.maxBytes + 10, 'a')); }
    return undefined; // 'hang': never answers
  });
  try {
    const { service, clock } = make();
    await service.save(OWNER, { subscription_url: `${stub.base}/s` });
    const good = service.view(OWNER).profile;
    for (const [next, message] of [['html', 'This subscription is not a Clash profile'], ['500', 'The subscription address answered with status 500'], ['big', 'The subscription is larger than 5 MB']]) {
      mode = next;
      clock.now += 60_000;
      const view = await service.refresh(OWNER);
      assert.equal(view.profile.error, message, next);
      assert.equal(view.profile.updated_at, good.updated_at, 'the last good time stays');
      assert.equal(view.profile.proxies, 2, 'the last good copy stays');
      assert.equal((await service.profile(OWNER)).text, PROFILE);
    }
    mode = 'good';
    clock.now += 60_000;
    assert.equal((await service.refresh(OWNER)).profile.error, null, 'a good fetch clears the error');
    // The same profile again keeps its time of change.
    assert.equal(service.view(OWNER).profile.updated_at, good.updated_at);
  } finally { await stub.close(); }
});

test('the real fetch: too large, a timeout and a refused connection are errors; nothing is read past the limit', async () => {
  const big = await provider((req, res) => { res.writeHead(200); res.write(Buffer.alloc(2048, 'a')); setTimeout(() => res.end(Buffer.alloc(4096, 'a')), 20); });
  const hang = await provider(() => {});
  try {
    await assert.rejects(fetchProfileDefault(`${big.base}/x`, { maxBytes: 3000 }), error => error.code === 'VPN_FETCH_TOO_LARGE');
    await assert.rejects(fetchProfileDefault(`${hang.base}/x`, { timeoutMs: 100 }), error => error.code === 'VPN_FETCH_TIMEOUT');
    const answer = await fetchProfileDefault(`${big.base}/x`, { maxBytes: 10_000 });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.length, 6144);
    const closed = await provider(() => {});
    const gone = closed.base;
    await closed.close();
    await assert.rejects(fetchProfileDefault(`${gone}/x`), error => error.code === 'VPN_FETCH_FAILED');
    // Only http and https: a redirect to another scheme is refused.
    const redirect = await provider((req, res) => { res.writeHead(302, { Location: 'file:///etc/passwd' }); res.end(); });
    await assert.rejects(fetchProfileDefault(`${redirect.base}/x`), error => error.code === 'VPN_FETCH_FAILED');
    await redirect.close();
    const loop = await provider((req, res) => { res.writeHead(302, { Location: '/again' }); res.end(); });
    await assert.rejects(fetchProfileDefault(`${loop.base}/x`), error => error.code === 'VPN_FETCH_FAILED' && /too many/.test(error.message));
    await loop.close();
  } finally { await big.close(); await hang.close(); }
});

test('the fetch of a saved address that times out leaves the address saved and the error in the view', async () => {
  const { service } = make({ fetchProfile: async () => { throw new VpnError('VPN_FETCH_TIMEOUT', 'The subscription address did not answer in time', 502); } });
  const view = await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234' });
  assert.equal(view.has_subscription, true);
  assert.equal(view.profile.error, 'The subscription address did not answer in time');
  assert.equal(view.profile.updated_at, null);
  await assert.rejects(service.profile(OWNER), error => error.statusCode === 502 && error.message === 'The subscription address did not answer in time');
});

test('several callers share one fetch, and a forced update within 30 seconds of the last try is not made again', async () => {
  let count = 0;
  const { service, clock } = make({ fetchProfile: async () => { count += 1; await new Promise(resolve => setTimeout(resolve, 20)); return { status: 200, body: Buffer.from(PROFILE) }; } });
  await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234' });
  assert.equal(count, 1);
  clock.now += 40_000;
  await Promise.all([service.refresh(OWNER), service.refresh(OWNER), service.refresh(OWNER)]);
  assert.equal(count, 2, 'one fetch for three callers');
  await service.refresh(OWNER);
  assert.equal(count, 2, 'a forced update right after is not made again');
  clock.now += 31_000;
  await service.refresh(OWNER);
  assert.equal(count, 3);
});

test('a result for an address that was changed while it was fetched is dropped', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { service } = make({ fetchProfile: async address => { if (address.includes('slow')) await gate; return { status: 200, body: Buffer.from(address.includes('slow') ? PROFILE : PROFILE.replace('HK 01', 'US 01')) }; } });
  const first = service.save(OWNER, { subscription_url: 'https://slow.example.com/a-1111' });
  await new Promise(resolve => setImmediate(resolve));
  await service.save(OWNER, { subscription_url: 'https://fast.example.com/b-2222' });
  release();
  await first;
  assert.equal((await service.profile(OWNER)).text.includes('US 01'), true, 'the copy is the one of the address that is set');
  assert.equal(service.view(OWNER).subscription_hint, 'https://fast.example.com/…2222');
});

test('the app gets the profile and its sha256; no subscription is 404; no copy and a failed fetch is 502 with the error', async () => {
  let fail = false;
  const { service } = make({ fetchProfile: async () => (fail ? { status: 403, body: Buffer.from('no') } : { status: 200, body: Buffer.from(PROFILE) }) });
  await assert.rejects(service.profile(OWNER), error => error.statusCode === 404 && error.code === 'VPN_NO_SUBSCRIPTION');
  fail = true;
  await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234' });
  await assert.rejects(service.profile(OWNER), error => error.statusCode === 502 && error.message === 'The subscription address answered with status 403');
  fail = false;
  const answer = await service.profile(OWNER);
  assert.equal(answer.text, PROFILE, 'with no copy the engine asks the address on demand');
  assert.equal(answer.sha256, crypto.createHash('sha256').update(PROFILE).digest('hex'));
});

test('the timer: every update_hours, an hour after a failure, never for manual; a fake clock', async () => {
  let count = 0;
  let fail = false;
  const { service, clock } = make({ fetchProfile: async () => { count += 1; return fail ? { status: 500, body: Buffer.alloc(0) } : { status: 200, body: Buffer.from(PROFILE) }; } });
  assert.equal(await service.refreshDue(), false, 'no subscription: nothing to do');
  await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234', update_hours: 6 });
  assert.equal(count, 1);
  clock.now += 5 * 3600_000;
  assert.equal(await service.refreshDue(), false);
  clock.now += 3600_000 + 1;
  assert.equal(await service.refreshDue(), true);
  assert.equal(count, 2);
  fail = true;
  clock.now += 6 * 3600_000;
  assert.equal(await service.refreshDue(), true);
  assert.equal(count, 3);
  assert.ok(service.view(OWNER).profile.error);
  clock.now += 30 * 60_000;
  assert.equal(await service.refreshDue(), false, 'after a failure the next try is an hour later');
  clock.now += 31 * 60_000;
  fail = false;
  assert.equal(await service.refreshDue(), true);
  assert.equal(count, 4);
  assert.equal(service.view(OWNER).profile.error, null);
  await service.save(OWNER, { update_hours: 0 });
  clock.now += 1000 * 3600_000;
  assert.equal(await service.refreshDue(), false, 'manual: never');
  assert.equal(count, 4);
  // start() and stop() arm and clear the timers without leaving anything open.
  service.start();
  service.start();
  service.stop();
});

test('the token: made once, only its hash is kept, constant-time check, a new one ends the old one, remove', () => {
  const { db, service } = make();
  assert.equal(service.checkToken(OWNER, 'a'.repeat(64)), false, 'no token yet');
  const first = service.makeToken(OWNER);
  assert.match(first.token, /^[0-9a-f]{64}$/);
  assert.equal(service.view(OWNER).token.has_token, true);
  assert.equal(service.view(OWNER).token.created_at, first.created_at);
  const stored = rawRow(db, `vpn_token_v1:${OWNER}`).value;
  assert.ok(!stored.includes(first.token), 'the token itself is not stored');
  assert.equal(JSON.parse(stored).hash, crypto.createHash('sha256').update(first.token).digest('hex'));
  assert.equal(service.checkToken(OWNER, first.token), true);
  assert.equal(service.checkToken(OWNER, first.token.replace(/.$/, c => (c === '0' ? '1' : '0'))), false);
  for (const bad of ['', 'short', 'A'.repeat(64), `${first.token}0`, null, undefined, 42, [first.token]]) assert.equal(service.checkToken(OWNER, bad), false, String(bad));
  const second = service.makeToken(OWNER);
  assert.notEqual(second.token, first.token);
  assert.equal(service.checkToken(OWNER, first.token), false, 'regenerating ends the old token');
  assert.equal(service.checkToken(OWNER, second.token), true);
  assert.equal(service.removeToken(OWNER).token.has_token, false);
  assert.equal(service.checkToken(OWNER, second.token), false);
});

// ---- Routes ----
async function listen(app) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}
async function call(base, method, route, body, headers = {}) {
  const response = await fetch(`${base}${route}`, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, headers: response.headers, text, body: json };
}

test('route of the subscription in the Android app: read whole, saved with checks, the profile address; refused on a non-main engine; the address is never logged', async () => {
  const stub = await provider(sends(PROFILE));
  const { service } = make();
  const ANDROID = 'Mozilla/5.0 (Linux; Android 15; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 T-AgentAndroid/2.232.0';
  let mainHere = true;
  let signedIn = true;
  const app = express();
  app.use((req, res, next) => { req.session = signedIn ? { user: { login: OWNER } } : {}; next(); });
  app.use('/api/android-app', createPhoneAppsMainOnly({
    mainEngine: () => ({ appsMain: () => (mainHere ? null : { instance_id: 'b-engine', name: 'B01', url: null }) }), authenticated: () => signedIn,
  }));
  app.use('/api/android-app/vpn-config', createVpnAppConfigRouter({
    service: () => service, clientOrigin: (req, res, next) => next(),
    requireAuth: (req, res, next) => (signedIn ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' })),
  }));
  const server = await listen(app);
  const route = '/api/android-app/vpn-config';
  const asApp = { 'user-agent': ANDROID };
  const logged = [];
  const saved = { warn: console.warn, log: console.log, error: console.error, info: console.info };
  for (const name of Object.keys(saved)) console[name] = (...args) => { logged.push(args.map(String).join(' ')); };
  try {
    const empty = await call(server.base, 'GET', route, undefined, asApp);
    assert.equal(empty.status, 200);
    assert.equal(empty.body.subscription_url, '');
    assert.equal(empty.body.has_subscription, false);
    assert.equal(empty.headers.get('cache-control'), 'no-store');

    // Made-up addresses only (tests never hold a real subscription).
    const address = `${stub.base}/sub/made-up-key-4321`;
    const put = await call(server.base, 'PUT', route, { subscription_url: ` ${address} `, update_hours: 12 }, asApp);
    assert.equal(put.status, 200);
    assert.equal(put.body.subscription_url, address, 'the app gets the whole address back (it masks it itself)');
    assert.equal(put.body.subscription_hint, `${stub.base}/…4321`);
    assert.equal(put.body.update_hours, 12);
    assert.equal(put.body.profile.proxies, 2);
    assert.ok(!put.text.includes('hunter2'), 'the profile itself never comes back');
    assert.equal((await call(server.base, 'GET', route, undefined, asApp)).body.subscription_url, address);

    for (const bad of ['ftp://example.com/sub', 'not a url', 'example.com/sub']) {
      const refused = await call(server.base, 'POST', route, { subscription_url: bad }, asApp);
      assert.equal(refused.status, 400, bad);
      assert.equal(refused.body.error, 'VPN_URL_INVALID');
      assert.ok(refused.body.message.length > 0, 'the reason is in the message, for the app to show');
    }
    assert.equal((await call(server.base, 'PUT', route, { update_hours: 7 }, asApp)).body.error, 'VPN_HOURS_INVALID');
    assert.equal((await call(server.base, 'PUT', route, { update_hours: 3 }, asApp)).body.error, 'VPN_HOURS_INVALID', '3 hours is not a choice');
    assert.equal((await call(server.base, 'PUT', route, { update_hours: 1 }, asApp)).body.update_hours, 1, '1 hour is');
    assert.equal((await call(server.base, 'PUT', route, '{broken', asApp)).body.error, 'VPN_INVALID_REQUEST');
    assert.equal(service.subscriptionUrl(OWNER), address, 'a refused request changes nothing');

    const token = await call(server.base, 'POST', `${route}/token`, undefined, asApp);
    assert.equal(token.status, 200);
    assert.match(token.body.token, /^[0-9a-f]{64}$/);
    assert.equal((await call(server.base, 'GET', route, undefined, asApp)).body.token.has_token, true);
    assert.equal((await call(server.base, 'DELETE', `${route}/token`, undefined, asApp)).body.token.has_token, false);
    assert.equal((await call(server.base, 'POST', `${route}/refresh`, undefined, asApp)).body.subscription_url, address);

    // Another engine is the main one: the app is refused, like every app route.
    mainHere = false;
    const refused = await call(server.base, 'GET', route, undefined, asApp);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'APP_MAIN_ENGINE_ONLY');
    assert.ok(!refused.text.includes('made-up-key'));
    assert.equal((await call(server.base, 'PUT', route, { subscription_url: '' }, asApp)).status, 409);
    assert.equal(service.subscriptionUrl(OWNER), address, 'a refused app cannot clear it');
    mainHere = true;

    // Without the login: the auth answer, never the address.
    signedIn = false;
    const closed = await call(server.base, 'GET', route, undefined, asApp);
    assert.equal(closed.status, 401);
    assert.ok(!closed.text.includes('made-up-key'));
    signedIn = true;

    const cleared = await call(server.base, 'PUT', route, { subscription_url: '' }, asApp);
    assert.equal(cleared.body.subscription_url, '');
    assert.equal(cleared.body.has_subscription, false);
  } finally {
    Object.assign(console, saved);
    await server.close();
    await stub.close();
  }
  assert.ok(!logged.some(line => line.includes('made-up-key')), `the address was logged: ${logged.join(' | ')}`);
});

test('routes of the page: config, save, refresh, token; the page never gets the address, the profile or the token again', async () => {
  const stub = await provider(sends(PROFILE));
  const { service } = make();
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: OWNER } }; next(); });
  app.use('/api/vpn', createVpnRouter({ service: () => service, requireAuth: (req, res, next) => next(), clientOrigin: (req, res, next) => next() }));
  const page = await listen(app);
  try {
    const empty = await call(page.base, 'GET', '/api/vpn/config');
    assert.equal(empty.status, 200);
    assert.equal(empty.body.has_subscription, false);
    assert.equal(empty.headers.get('cache-control'), 'no-store');

    const address = `${stub.base}/sub/zzzz-9876`;
    const saved = await call(page.base, 'PUT', '/api/vpn/config', { subscription_url: address, update_hours: 6 });
    assert.equal(saved.status, 200);
    assert.deepEqual(Object.keys(saved.body).sort(), ['apps', 'has_subscription', 'profile', 'subscription_hint', 'token', 'update_hours']);
    assert.equal(saved.body.subscription_hint, `${stub.base}/…9876`);
    assert.equal(saved.body.profile.proxies, 2);
    assert.ok(!saved.text.includes('zzzz') && !saved.text.includes('hunter2') && !saved.text.includes('HK 01'));
    const again = await call(page.base, 'GET', '/api/vpn/config');
    assert.ok(!again.text.includes('zzzz') && !again.text.includes('hunter2'));

    assert.equal((await call(page.base, 'PUT', '/api/vpn/config', { subscription_url: 'ftp://x/y' })).status, 400);
    assert.equal((await call(page.base, 'PUT', '/api/vpn/config', { subscription_url: 'ftp://x/y' })).body.error, 'VPN_URL_INVALID');
    assert.equal((await call(page.base, 'PUT', '/api/vpn/config', { update_hours: 7 })).body.error, 'VPN_HOURS_INVALID');
    assert.equal((await call(page.base, 'PUT', '/api/vpn/config', '{broken')).body.error, 'VPN_INVALID_REQUEST');
    assert.equal((await call(page.base, 'POST', '/api/vpn/refresh')).status, 200);

    const token = await call(page.base, 'POST', '/api/vpn/token');
    assert.equal(token.status, 200);
    assert.match(token.body.token, /^[0-9a-f]{64}$/);
    const config = await call(page.base, 'GET', '/api/vpn/config');
    assert.equal(config.body.token.has_token, true);
    assert.ok(!config.text.includes(token.body.token), 'the token is shown once');
    assert.equal((await call(page.base, 'DELETE', '/api/vpn/token')).body.token.has_token, false);

    assert.equal((await call(page.base, 'PUT', '/api/vpn/config', { subscription_url: '' })).body.has_subscription, false);
    assert.equal((await call(page.base, 'POST', '/api/vpn/refresh')).status, 404);
  } finally { await page.close(); await stub.close(); }
});

test('routes of the page need the login: without it nothing is answered', async () => {
  const { service } = make();
  const app = express();
  app.use((req, res, next) => { req.session = {}; next(); });
  app.use('/api/vpn', createVpnRouter({ service: () => service, requireAuth: (req, res) => res.status(401).json({ error: 'AUTH_REQUIRED' }), clientOrigin: (req, res, next) => next() }));
  const page = await listen(app);
  try {
    for (const [method, route] of [['GET', '/api/vpn/config'], ['PUT', '/api/vpn/config'], ['POST', '/api/vpn/refresh'], ['POST', '/api/vpn/token'], ['DELETE', '/api/vpn/token']]) {
      assert.equal((await call(page.base, method, route, method === 'PUT' ? { update_hours: 6 } : undefined)).status, 401, `${method} ${route}`);
    }
  } finally { await page.close(); }
});

test('the profile route: session or token; 200 text/yaml with an ETag, 304, 404, 502, 401 and the login gate\'s 404; the rate limit', async () => {
  let fail = false;
  const { service } = make({ fetchProfile: async () => (fail ? { status: 500, body: Buffer.alloc(0) } : { status: 200, body: Buffer.from(PROFILE) }) });
  const state = { signedIn: true };
  let limiter = createLimiter();
  const app = express();
  app.use((req, res, next) => { req.session = {}; next(); });
  app.use('/api/android-app/vpn-profile', (req, res, next) => createVpnProfileRouter({ service: () => service, authenticated: () => state.signedIn, limiter, clientAddress: () => '203.0.113.7' })(req, res, next));
  const server = await listen(app);
  const route = '/api/android-app/vpn-profile';
  try {
    // No subscription yet.
    const none = await call(server.base, 'GET', route);
    assert.equal(none.status, 404);
    assert.equal(none.body.error, 'VPN_NO_SUBSCRIPTION');
    fail = true;
    await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234' });
    const down = await call(server.base, 'GET', route);
    assert.equal(down.status, 502);
    assert.equal(down.body.error, 'VPN_PROFILE_UNAVAILABLE');
    assert.equal(down.body.message, 'The subscription address answered with status 500');
    fail = false;

    const ok = await call(server.base, 'GET', route);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /^text\/yaml; charset=utf-8$/);
    assert.equal(ok.text, PROFILE);
    const etag = ok.headers.get('etag');
    assert.equal(etag, `"${crypto.createHash('sha256').update(PROFILE).digest('hex')}"`);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const same = await call(server.base, 'GET', route, undefined, { 'If-None-Match': etag });
    assert.equal(same.status, 304);
    assert.equal(same.text, '');
    assert.equal((await call(server.base, 'GET', route, undefined, { 'If-None-Match': `W/${etag}, "other"` })).status, 304);
    assert.equal((await call(server.base, 'GET', route, undefined, { 'If-None-Match': '"other"' })).status, 200);

    // The token: for another app, no login.
    const { token } = service.makeToken(OWNER);
    state.signedIn = false;
    const byToken = await call(server.base, 'GET', `${route}?token=${token}`);
    assert.equal(byToken.status, 200);
    assert.equal(byToken.text, PROFILE);
    assert.equal((await call(server.base, 'GET', `${route}?token=${token}`, undefined, { 'If-None-Match': etag })).status, 304);
    const wrong = await call(server.base, 'GET', `${route}?token=${'0'.repeat(64)}`);
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, 'VPN_UNAUTHORIZED');
    assert.ok(!wrong.text.includes('hunter2'));
    const gate = await call(server.base, 'GET', route);
    assert.equal(gate.status, 404, 'no token and no login: the login gate\'s answer');
    assert.match(gate.text, /Cannot GET/);
    // A token holder cannot make the engine ask the address (?refresh=1 is for the login only): the answer is the copy.
    assert.equal((await call(server.base, 'GET', `${route}?token=${token}&refresh=1`)).status, 200);

    // The rate limit: failed tries per address.
    limiter = createLimiter({ max: 3 });
    for (let i = 0; i < 3; i += 1) assert.equal((await call(server.base, 'GET', `${route}?token=${'1'.repeat(64)}`)).status, 401);
    assert.equal((await call(server.base, 'GET', `${route}?token=${'1'.repeat(64)}`)).status, 429);
    assert.equal((await call(server.base, 'GET', `${route}?token=${token}`)).status, 429, 'also for the right token while the address is blocked');
  } finally { await server.close(); }
});

test('the profile route: the login may ask the address first with refresh=1; the limiter counts and forgets', async () => {
  let count = 0;
  const { service, clock } = make({ fetchProfile: async () => { count += 1; return { status: 200, body: Buffer.from(PROFILE) }; } });
  await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234' });
  const app = express();
  app.use((req, res, next) => { req.session = {}; next(); });
  app.use('/api/android-app/vpn-profile', createVpnProfileRouter({ service: () => service, authenticated: () => true, clientAddress: () => '198.51.100.1' }));
  const server = await listen(app);
  try {
    assert.equal((await call(server.base, 'GET', '/api/android-app/vpn-profile')).status, 200);
    assert.equal(count, 1, 'a normal read does not ask the address');
    clock.now += 40_000;
    assert.equal((await call(server.base, 'GET', '/api/android-app/vpn-profile?refresh=1')).status, 200);
    assert.equal(count, 2);
    assert.equal((await call(server.base, 'GET', '/api/android-app/vpn-profile?refresh=1')).status, 200);
    assert.equal(count, 2, 'at most every 30 seconds');
  } finally { await server.close(); }
  const time = { now: 0 };
  const limiter = createLimiter({ max: 2, windowMs: 1000, maxAll: 3, now: () => time.now });
  assert.equal(limiter.allow('a'), true);
  assert.equal(limiter.allow('a'), true);
  assert.equal(limiter.allow('a'), true);
  assert.equal(limiter.allow('a'), false, 'at most 3 requests a minute');
  assert.equal(limiter.allow('b'), true, 'per address');
  time.now += 61_000;
  assert.equal(limiter.allow('a'), true);
  limiter.fail('a'); limiter.fail('a');
  assert.equal(limiter.allow('a'), false);
  time.now += 1500;
  assert.equal(limiter.allow('a'), true, 'failures are forgotten after the window');
});

test('the sync adapter: the value is the address, the interval and the apps; a value from a peer is checked; null clears; the profile is not part of it', async () => {
  const { service } = make({ fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }) });
  assert.equal(service.exportForSync(OWNER), null);
  await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234', update_hours: 12 });
  assert.deepEqual(service.exportForSync(OWNER), { subscription_url: 'https://sub.example.com/a-1234', update_hours: 12, apps: { mode: 'all', packages: [] } });
  const other = make({ fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }) });
  other.service.importFromSync(OWNER, { subscription_url: 'https://sub.example.com/a-1234', update_hours: 12, extra: 'dropped' });
  assert.deepEqual(other.service.exportForSync(OWNER), { subscription_url: 'https://sub.example.com/a-1234', update_hours: 12, apps: { mode: 'all', packages: [] } });
  assert.deepEqual(other.changes, [], 'a value from the sync does not start a round');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(other.service.view(OWNER).profile.proxies, 2, 'the engine that received the address fetches the profile on its own');
  for (const bad of [{}, { subscription_url: 5 }, { subscription_url: 'ftp://x.example/a' }, 'text', [1]]) {
    assert.throws(() => other.service.importFromSync(OWNER, bad), error => error.message === 'INVALID_SYNC_VALUE' && error.statusCode === 400, JSON.stringify(bad));
  }
  assert.equal(other.service.exportForSync(OWNER).subscription_url, 'https://sub.example.com/a-1234', 'a refused value changes nothing');
  assert.equal(other.service.view(OWNER).profile.proxies, 2);
  other.service.importFromSync(OWNER, null);
  assert.equal(other.service.exportForSync(OWNER), null);
  assert.equal(other.service.view(OWNER).has_subscription, false);
  assert.equal(rawRow(other.db, `vpn_profile_v1:${OWNER}`), undefined);
});

test('server.js mounts the profile route before the login gate (a Clash app has a token, not a login) and the page routes behind it', async () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8');
  const profile = source.indexOf("app.use('/api/android-app/vpn-profile'");
  const gate = source.indexOf('app.use(createLoginGate(');
  const apiGate = source.indexOf("app.use('/api', (req, res, next) => {");
  const page = source.indexOf("app.use('/api/vpn'");
  assert.ok(profile > 0 && gate > profile, 'the profile route is before the login gate');
  assert.ok(page > apiGate && apiGate > gate, 'the page routes are behind the /api gate');
  // With the real login gate in front of the page routes and the profile route before it.
  const { createLoginGate } = require('../lib/login-gate');
  const { service } = make({ fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }) });
  await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234' });
  const { token } = service.makeToken(OWNER);
  const app = express();
  app.use((req, res, next) => { req.session = {}; next(); });
  app.use('/api/android-app/vpn-profile', createVpnProfileRouter({ service: () => service, authenticated: () => false }));
  app.use(createLoginGate({ loginPath: '/torin/hide/login', isAuthenticated: () => false }));
  app.use('/api/vpn', createVpnRouter({ service: () => service, requireAuth: (req, res, next) => next(), clientOrigin: (req, res, next) => next() }));
  const server = await listen(app);
  try {
    assert.equal((await call(server.base, 'GET', `/api/android-app/vpn-profile?token=${token}`)).status, 200);
    assert.equal((await call(server.base, 'GET', '/api/android-app/vpn-profile')).status, 404);
    assert.equal((await call(server.base, 'GET', '/api/vpn/config')).status, 404, 'logged out, the page routes do not exist');
    assert.equal((await call(server.base, 'POST', `/api/vpn/token?token=${token}`)).status, 404);
  } finally { await server.close(); }
});

test('the apps the VPN carries: checked, stored with the subscription, synced as one value, a count on the page view', async () => {
  const { service, changes, db } = make({ fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }) });
  assert.deepEqual(service.getApps(OWNER), { mode: 'all', packages: [] });
  assert.equal(service.exportForSync(OWNER), null, 'the default alone is no value');
  const saved = service.saveApps(OWNER, { mode: 'allow', packages: ['org.b.app', 'com.a.app', 'com.a.app'] });
  assert.deepEqual(saved, { mode: 'allow', packages: ['com.a.app', 'org.b.app'] }, 'sorted, without repeats');
  assert.deepEqual(changes, ['vpn']);
  service.saveApps(OWNER, { mode: 'allow', packages: ['org.b.app', 'com.a.app'] });
  assert.deepEqual(changes, ['vpn'], 'the same list again is no change');
  assert.deepEqual(service.view(OWNER).apps, { mode: 'allow', count: 2 });
  assert.equal(service.view(OWNER).has_subscription, false, 'apps without an address: no subscription');
  assert.deepEqual(service.exportForSync(OWNER), { subscription_url: '', apps: { mode: 'allow', packages: ['com.a.app', 'org.b.app'] } }, 'no interval was chosen: none is stored');
  // An address next to it, and the apps survive saving and clearing the address.
  await service.save(OWNER, { subscription_url: 'https://sub.example.com/a-1234' });
  assert.deepEqual(service.getApps(OWNER).packages.length, 2);
  await service.save(OWNER, { subscription_url: '' });
  assert.equal(service.view(OWNER).has_subscription, false);
  assert.deepEqual(service.getApps(OWNER), { mode: 'allow', packages: ['com.a.app', 'org.b.app'] }, 'clearing the address keeps the apps');
  assert.ok(rawRow(db, `vpn:${OWNER}`), 'the row stays while the apps are not the default');
  service.saveApps(OWNER, { mode: 'all', packages: [] });
  assert.equal(rawRow(db, `vpn:${OWNER}`), undefined, 'the default apps and no address: no row');
  const tooMany = Array.from({ length: 501 }, (_, i) => `com.example.app${i}`);
  for (const bad of [null, [], { mode: 'some', packages: [] }, { mode: 'allow' }, { mode: 'allow', packages: 'com.a.app' }, { mode: 'allow', packages: ['bad name'] }, { mode: 'allow', packages: ['nodots'] }, { mode: 'allow', packages: [5] }, { mode: 'allow', packages: tooMany }, { mode: 'allow', packages: [`com.${'a'.repeat(260)}`] }]) {
    assert.throws(() => service.saveApps(OWNER, bad), error => error.code === 'VPN_APPS_INVALID', JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(service.saveApps(OWNER, { mode: 'deny', packages: tooMany.slice(0, 500) }).packages.length, 500, '500 is the limit');
  // From a peer: the value is checked as a whole; a bad apps part refuses it.
  const peer = make();
  peer.service.importFromSync(OWNER, { subscription_url: '', update_hours: 6, apps: { mode: 'deny', packages: ['com.x.app'] } });
  assert.deepEqual(peer.service.getApps(OWNER), { mode: 'deny', packages: ['com.x.app'] });
  assert.throws(() => peer.service.importFromSync(OWNER, { subscription_url: '', apps: { mode: 'allow', packages: ['x'] } }), error => error.message === 'INVALID_SYNC_VALUE');
  peer.service.importFromSync(OWNER, null);
  assert.deepEqual(peer.service.getApps(OWNER), { mode: 'all', packages: [] }, 'a clear from a peer clears the apps too');
});

test('route of the apps: the phone reads and sets them with the login; errors are JSON', async () => {
  const { service } = make();
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: OWNER } }; next(); });
  app.use('/api/android-app/vpn-apps', createVpnAppsRouter({ service: () => service, requireAuth: (req, res, next) => next(), clientOrigin: (req, res, next) => next() }));
  const server = await listen(app);
  const route = '/api/android-app/vpn-apps';
  try {
    assert.deepEqual((await call(server.base, 'GET', route)).body, { mode: 'all', packages: [] });
    const put = await call(server.base, 'PUT', route, { mode: 'deny', packages: ['com.b.app', 'com.a.app'] });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body, { mode: 'deny', packages: ['com.a.app', 'com.b.app'] });
    assert.deepEqual((await call(server.base, 'POST', route, { mode: 'allow', packages: [] })).body, { mode: 'allow', packages: [] }, 'POST does the same (no PATCH in the app)');
    const bad = await call(server.base, 'PUT', route, { mode: 'x', packages: [] });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'VPN_APPS_INVALID');
    assert.equal((await call(server.base, 'PUT', route, '{broken')).body.error, 'VPN_INVALID_REQUEST');
    assert.deepEqual(service.getApps(OWNER), { mode: 'allow', packages: [] }, 'a refused request changes nothing');
  } finally { await server.close(); }
  const closed = express();
  closed.use((req, res, next) => { req.session = {}; next(); });
  closed.use('/api/android-app/vpn-apps', createVpnAppsRouter({ service: () => service, requireAuth: (req, res) => res.status(401).json({ error: 'AUTH_REQUIRED' }), clientOrigin: (req, res, next) => next() }));
  const locked = await listen(closed);
  try {
    assert.equal((await call(locked.base, 'GET', route)).status, 401);
    assert.equal((await call(locked.base, 'PUT', route, { mode: 'all', packages: [] })).status, 401);
  } finally { await locked.close(); }
});

// ---- The update interval: 1 hour by default, stored only when chosen ("The setting `vpn:<owner>`" in docs/design/android-vpn.md) ----
const ADDRESS = 'https://sub.example.com/made-up-1234';
const storedValue = (db, owner = OWNER) => JSON.parse(decryptToken(rawRow(db, `vpn:${owner}`).value, SECRET));
const legacy = (db, value) => syncStore.writeState(db, `vpn:${OWNER}`, { subscription_url: ADDRESS, apps: { mode: 'all', packages: [] }, ...value }, SECRET);

test('the interval: 1 hour is the default, 1 is accepted and 3 is refused, the app lists the same choices', async () => {
  const { db, service, changes } = make({ fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }) });
  assert.equal(service.view(OWNER).update_hours, 1, 'no subscription yet: the default');
  const saved = await service.save(OWNER, { subscription_url: ADDRESS });
  assert.equal(saved.update_hours, 1, 'a subscription saved without a choice follows the default');
  assert.deepEqual(storedValue(db), { subscription_url: ADDRESS, apps: { mode: 'all', packages: [] } }, 'the default is not written down');
  assert.deepEqual(service.exportForSync(OWNER), { subscription_url: ADDRESS, apps: { mode: 'all', packages: [] } }, 'and does not travel');
  assert.equal(UPDATE_HOURS.join(), '0,1,6,12,24,48');
  assert.equal(DEFAULT_HOURS, 1);
  for (const hours of [2, 3, 4, 5, 7, 23, 25, 72, -1, 1.5, '1']) {
    await assert.rejects(service.save(OWNER, { update_hours: hours }), error => error.code === 'VPN_HOURS_INVALID', String(hours));
  }
  assert.equal(service.view(OWNER).update_hours, 1, 'a refused value changes nothing');
  assert.deepEqual(changes, ['vpn'], 'the sync was told once (the save), not by the refusals');
  // The app keeps its own copy of the choices (core/Subscription.kt); the engine's list is the authority.
  const kotlin = fs.readFileSync(path.join(__dirname, '..', 'apps', 'android', 'app', 'src', 'main', 'java', 'local', 'tagent', 'android', 'core', 'Subscription.kt'), 'utf8');
  const list = /val HOURS: List<Int> = listOf\(([^)]*)\)/.exec(kotlin);
  assert.ok(list, 'Subscription.HOURS is a listOf(...)');
  assert.deepEqual([...list[1].split(',').map(item => Number(item.trim()))].sort((x, y) => x - y), [...UPDATE_HOURS], 'the app and the engine offer the same intervals');
  assert.equal(Number(/const val DEFAULT_HOURS = (\d+)/.exec(kotlin)[1]), DEFAULT_HOURS, 'and the same default');
});

test('a chosen interval is kept, including 24 and 48; choosing 1 is a choice too', async () => {
  const { db, service, changes } = make({ fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }) });
  await service.save(OWNER, { subscription_url: ADDRESS });
  assert.equal((await service.save(OWNER, { update_hours: 48 })).update_hours, 48);
  assert.deepEqual(storedValue(db), { subscription_url: ADDRESS, update_hours: 48, apps: { mode: 'all', packages: [] } });
  assert.equal((await service.save(OWNER, { update_hours: 24 })).update_hours, 24);
  assert.deepEqual(storedValue(db), { subscription_url: ADDRESS, update_hours: 24, hours_set: true, apps: { mode: 'all', packages: [] } }, 'a chosen 24 is marked, so it is not mistaken for the old default');
  // The address changes, the chosen interval stays; the apps change, it stays.
  await service.save(OWNER, { subscription_url: `${ADDRESS}-new` });
  service.saveApps(OWNER, { mode: 'deny', packages: ['com.a.app'] });
  assert.equal(service.view(OWNER).update_hours, 24);
  assert.deepEqual(service.exportForSync(OWNER), { subscription_url: `${ADDRESS}-new`, update_hours: 24, hours_set: true, apps: { mode: 'deny', packages: ['com.a.app'] } });
  // A new engine reading the value of another new engine keeps the 24, and the same value written again changes nothing.
  const peer = make();
  peer.service.importFromSync(OWNER, service.exportForSync(OWNER));
  assert.equal(peer.service.view(OWNER).update_hours, 24);
  const before = changes.length;
  await service.save(OWNER, { update_hours: 24 });
  assert.equal(changes.length, before, 'the same choice again is no change');
  // 1 chosen on purpose is stored (a later change of the default would not move it).
  await service.save(OWNER, { update_hours: 1 });
  assert.deepEqual(storedValue(db), { subscription_url: `${ADDRESS}-new`, update_hours: 1, apps: { mode: 'deny', packages: ['com.a.app'] } });
});

test('the migration: a stored 24 from before is the old default and follows the new one; the other values were choices; it never undoes a new choice', async () => {
  for (const [stored, expected] of [[24, 1], [12, 12], [6, 6], [48, 48], [0, 0]]) {
    const { db, service } = make();
    legacy(db, { update_hours: stored });
    assert.equal(service.view(OWNER).update_hours, expected, `stored ${stored}`);
  }
  const { db, service, clock } = make({ fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }) });
  legacy(db, { update_hours: 24 });
  assert.equal(service.view(OWNER).update_hours, 1, 'the old default follows the new default');
  assert.deepEqual(service.exportForSync(OWNER), { subscription_url: ADDRESS, apps: { mode: 'all', packages: [] } }, 'and no longer travels as a choice');
  // It runs once in the sense that it is decided by the stored shape: reading again, or saving something else, gives the same answer.
  assert.equal(service.view(OWNER).update_hours, 1);
  service.saveApps(OWNER, { mode: 'allow', packages: ['com.a.app'] });
  assert.equal(service.view(OWNER).update_hours, 1);
  assert.equal(storedValue(db).update_hours, undefined, 'the next write drops the old 24');
  // The person now picks 24: it stays 24 on every later read, save and sync, and is not turned into the default again.
  await service.save(OWNER, { update_hours: 24 });
  for (let round = 0; round < 3; round += 1) {
    assert.equal(service.view(OWNER).update_hours, 24, `round ${round}`);
    service.saveApps(OWNER, { mode: 'allow', packages: ['com.a.app', `org.b.app${round}`] });
    await service.save(OWNER, { subscription_url: `${ADDRESS}-${round}` });
  }
  assert.equal(service.view(OWNER).update_hours, 24);
  // From a linked engine that still writes the old default (24 without the mark): it is "not chosen" there as well; with the mark or another value it is a choice.
  const peer = make();
  peer.service.importFromSync(OWNER, { subscription_url: ADDRESS, update_hours: 24, apps: { mode: 'all', packages: [] } });
  assert.equal(peer.service.view(OWNER).update_hours, 1);
  peer.service.importFromSync(OWNER, { subscription_url: ADDRESS, update_hours: 24, hours_set: true, apps: { mode: 'all', packages: [] } });
  assert.equal(peer.service.view(OWNER).update_hours, 24);
  peer.service.importFromSync(OWNER, { subscription_url: ADDRESS, update_hours: 12, apps: { mode: 'all', packages: [] } });
  assert.equal(peer.service.view(OWNER).update_hours, 12);
  peer.service.importFromSync(OWNER, { subscription_url: ADDRESS, apps: { mode: 'all', packages: [] } });
  assert.equal(peer.service.view(OWNER).update_hours, 1, 'a value without an interval is the default');
  peer.service.importFromSync(OWNER, { subscription_url: ADDRESS, update_hours: 3, apps: { mode: 'all', packages: [] } });
  assert.equal(peer.service.view(OWNER).update_hours, 1, 'an interval this version does not know is the default');
  assert.ok(clock.now > 0);
});

test('the timer with the default: the profile is fetched after 1 hour and not before; a failure is retried after an hour, not sooner', async () => {
  let count = 0;
  let fail = false;
  const { service, clock } = make({ fetchProfile: async () => { count += 1; return fail ? { status: 500, body: Buffer.alloc(0) } : { status: 200, body: Buffer.from(PROFILE) }; } });
  await service.save(OWNER, { subscription_url: ADDRESS });
  assert.equal(count, 1);
  assert.equal(service.view(OWNER).update_hours, 1);
  for (const minutes of [1, 30, 58]) {
    clock.now = 1_000_000 + minutes * 60_000;
    assert.equal(await service.refreshDue(), false, `${minutes} minutes after the fetch`);
  }
  assert.equal(count, 1);
  clock.now = 1_000_000 + 3600_000;
  assert.equal(await service.refreshDue(), true, 'an hour after the fetch');
  assert.equal(count, 2);
  // The fetch ended a few seconds after the tick that started it: the tick an hour later is still due (else the interval would be 70 minutes).
  const checked = clock.now + 5_000;
  clock.now = checked;
  fail = true;
  await service.refresh(OWNER, { force: false });
  assert.equal(count, 3);
  assert.ok(service.view(OWNER).profile.error);
  for (const minutes of [1, 10, 30, 59]) {
    clock.now = checked + minutes * 60_000;
    assert.equal(await service.refreshDue(), false, `${minutes} minutes after a failure`);
  }
  clock.now = checked + 3600_000;
  fail = false;
  assert.equal(await service.refreshDue(), true, 'a failure is tried again an hour later');
  assert.equal(count, 4);
  assert.equal(service.view(OWNER).profile.error, null);
  // A tick that is a few seconds short of the hour (the fetch took time) counts as due.
  const ended = clock.now + 4_000;
  clock.now = ended;
  await service.refresh(OWNER, { force: false });
  clock.now = ended + 3600_000 - 4_000;
  assert.equal(await service.refreshDue(), true, 'the hour counted from the tick, not from the end of the fetch');
  // 6 hours chosen: nothing in the first 5 hours.
  await service.save(OWNER, { update_hours: 6 });
  const mark = clock.now;
  clock.now = mark + 5 * 3600_000;
  assert.equal(await service.refreshDue(), false);
  clock.now = mark + 6 * 3600_000 + 1;
  assert.equal(await service.refreshDue(), true);
});

// ---- Only a change of the proxies, groups, rules or providers is a change of the profile ("Refreshes" in docs/design/android-vpn.md) ----
const BASE = [
  '# generated for made-up-user',
  'proxies:',
  '  - { name: "HK 01", type: ss, server: 192.0.2.1, port: 8388, cipher: aes-128-gcm, password: "made-up-1" }',
  '  - { name: "JP 01", type: ss, server: 192.0.2.2, port: 8388, cipher: aes-128-gcm, password: "made-up-2" }',
  'proxy-groups:',
  '  - { name: Proxy, type: select, proxies: ["HK 01", "JP 01"] }',
  'proxy-providers:',
  '  extra: { type: http, url: "https://nodes.example.test/a", path: ./extra.yaml, interval: 3600 }',
  'rule-providers:',
  '  ads: { type: http, behavior: domain, url: "https://rules.example.test/ads.yaml", path: ./ads.yaml, interval: 86400 }',
  'rules:',
  '  - DOMAIN-SUFFIX,a.example,Proxy',
  '  - DOMAIN-SUFFIX,b.example,DIRECT',
  '  - MATCH,Proxy',
  'dns: { enable: true }',
  'log-level: info',
  '',
].join('\n');

test('the content key: the same for a comment, a header, other top-level keys and the order of keys in a map; another for anything in the five sections', () => {
  assert.deepEqual([...CONTENT_SECTIONS], ['proxies', 'proxy-groups', 'rules', 'proxy-providers', 'rule-providers']);
  const key = contentKeyOf(BASE);
  assert.match(key, /^[0-9a-f]{64}$/);
  const same = [
    BASE.replace('# generated for made-up-user', '# generated at 2026-12-11T10:00:00Z, used 12 GB of 100 GB, expires 2027-01-01'),
    `# traffic: 1 GB\n${BASE}`,
    BASE.replace('log-level: info', 'log-level: debug\nsubscription-userinfo: upload=1; download=2; total=3'),
    BASE.replace('dns: { enable: true }', 'dns: { enable: false }'),
    BASE.replace('dns: { enable: true }\n', ''),
    BASE.replace('{ name: "HK 01", type: ss, server: 192.0.2.1, port: 8388, cipher: aes-128-gcm, password: "made-up-1" }', '{ password: "made-up-1", cipher: aes-128-gcm, port: 8388, server: 192.0.2.1, type: ss, name: "HK 01" }'),
    BASE.replace(/\n$/, '\r\n'),
  ];
  same.forEach((text, index) => assert.equal(contentKeyOf(text), key, `same content ${index}`));
  const different = [
    BASE.replace('192.0.2.1', '192.0.2.9'), // a proxy
    BASE.replace('password: "made-up-2"', 'password: "made-up-3"'),
    BASE.replace('proxies: ["HK 01", "JP 01"]', 'proxies: ["JP 01", "HK 01"]'), // the order of the members of a group
    BASE.replace('proxies: ["HK 01", "JP 01"]', 'proxies: ["HK 01"]'), // a member
    BASE.replace('  - DOMAIN-SUFFIX,b.example,DIRECT\n', ''), // a rule
    BASE.replace('  - DOMAIN-SUFFIX,a.example,Proxy\n  - DOMAIN-SUFFIX,b.example,DIRECT\n', '  - DOMAIN-SUFFIX,b.example,DIRECT\n  - DOMAIN-SUFFIX,a.example,Proxy\n'), // the order of the rules
    BASE.replace('nodes.example.test/a', 'nodes.example.test/b'), // a proxy provider
    BASE.replace('ads.yaml", path', 'ads2.yaml", path'), // a rule provider
    BASE.replace('rule-providers:\n  ads: { type: http, behavior: domain, url: "https://rules.example.test/ads.yaml", path: ./ads.yaml, interval: 86400 }\n', ''), // a section removed
  ];
  const keys = different.map(text => contentKeyOf(text));
  keys.forEach((other, index) => assert.notEqual(other, key, `changed content ${index}`));
  assert.equal(new Set(keys).size, keys.length, 'each change is another key');
  // A text that is not a map has the key of its own text: any change of it counts, nothing is missed.
  for (const text of ['a: [unclosed', 'just text', '- a\n- b\n', '']) {
    assert.equal(contentKeyOf(text), contentKeyOf(text));
    assert.match(contentKeyOf(text), /^raw:[0-9a-f]{64}$/, JSON.stringify(text));
  }
  assert.notEqual(contentKeyOf('a: [unclosed'), contentKeyOf('a: [unclosed2'));
  assert.equal(contentKeyOf('# one\njust text'), contentKeyOf('# one\njust text'));
  assert.notEqual(contentKeyOf('# one\njust text'), contentKeyOf('# two\njust text'), 'a text that does not parse: even a comment is a change');
});

test('only the content tells the app: a changed comment, usage line or dns renews the copy and its ETag but sends no event; a changed node, member, rule, order or provider does', async () => {
  const told = [];
  let body = BASE;
  const { service, clock, db } = make({ event: (owner, topic) => told.push([owner, topic]), fetchProfile: async () => ({ status: 200, body: Buffer.from(body) }) });
  const digest = text => crypto.createHash('sha256').update(text).digest('hex');
  await service.save(OWNER, { subscription_url: ADDRESS });
  assert.deepEqual(told, [[OWNER, 'vpn-profile']], 'a new subscription: an event, as before');
  const first = await service.profile(OWNER);
  const cacheOf = () => JSON.parse(decryptToken(rawRow(db, `vpn_profile_v1:${OWNER}`).value, SECRET));
  assert.equal(cacheOf().content_key, contentKeyOf(BASE), 'the cache keeps the key');
  const firstUpdated = service.view(OWNER).profile.updated_at;

  const quiet = [
    BASE.replace('# generated for made-up-user', '# generated at 2026-12-11T11:00:00Z'),
    `# usage: 3 GB of 100 GB\n${BASE}`,
    BASE.replace('log-level: info', 'log-level: warning'),
    BASE.replace('dns: { enable: true }', 'dns: { enable: true, ipv6: true }'),
  ];
  for (const [index, text] of quiet.entries()) {
    body = text;
    clock.now += 3600_000;
    assert.equal(await service.refreshDue(), true);
    assert.equal(told.length, 1, `no event for the quiet change ${index}`);
    const served = await service.profile(OWNER);
    assert.equal(served.text, text, 'the newest text is served');
    assert.equal(served.sha256, digest(text), 'with its own ETag');
    assert.notEqual(served.sha256, first.sha256);
    assert.equal(cacheOf().content_key, contentKeyOf(BASE), 'the content key did not move');
      }
  assert.ok(service.view(OWNER).profile.updated_at > firstUpdated, 'updated_at moves when the text changed');
  assert.deepEqual(service.cachedProfile(OWNER).content_key, contentKeyOf(BASE), 'the twin of the main engine gets the key beside the text');
  assert.equal(service.cachedProfile(OWNER).text, quiet.at(-1));

  const loud = [
    BASE.replace('192.0.2.1', '192.0.2.8'),
    BASE.replace('proxies: ["HK 01", "JP 01"]', 'proxies: ["JP 01", "HK 01"]'),
    BASE.replace('  - DOMAIN-SUFFIX,b.example,DIRECT\n', '  - DOMAIN-SUFFIX,b.example,REJECT\n'),
    BASE.replace('rule-providers:', 'rule-providers:\n  more: { type: http, behavior: domain, url: "https://rules.example.test/more.yaml", path: ./more.yaml, interval: 86400 }'),
    BASE.replace('nodes.example.test/a', 'nodes.example.test/z'),
  ];
  for (const [index, text] of loud.entries()) {
    const before = told.length;
    body = text;
    clock.now += 3600_000;
    assert.equal(await service.refreshDue(), true);
    assert.equal(told.length, before + 1, `an event for the change ${index}`);
    assert.deepEqual(told.at(-1), [OWNER, 'vpn-profile']);
    body = BASE; // back to the base: another change of content
    clock.now += 3600_000;
    await service.refreshDue();
    assert.equal(told.length, before + 2, `and for the way back ${index}`);
  }

  // Set again with another address and removed: events as before.
  const count = told.length;
  await service.save(OWNER, { subscription_url: `${ADDRESS}-other` });
  assert.equal(told.length, count + 1, 'another address: an event');
  await service.save(OWNER, { subscription_url: '' });
  assert.equal(told.length, count + 2, 'removed: an event');
  assert.deepEqual(told.at(-1), [OWNER, 'vpn-profile']);
});

test('the update of the phone (?refresh=1) takes the newest text whatever the key; a copy cached before the key existed is compared by the key of its text', async () => {
  const told = [];
  let body = BASE;
  const { service, clock, db } = make({ event: (owner, topic) => told.push([owner, topic]), fetchProfile: async () => ({ status: 200, body: Buffer.from(body) }) });
  await service.save(OWNER, { subscription_url: ADDRESS });
  body = BASE.replace('log-level: info', 'log-level: silent');
  clock.now += 60_000;
  const answer = await service.profile(OWNER, { refresh: true });
  assert.equal(answer.text, body, 'Update gives the new text although only log-level changed');
  assert.equal(told.length, 1, 'and still no event: the phone asked itself');
  // A cache of an older version has no content_key: a comment change after the upgrade must not be an event.
  const old = JSON.parse(decryptToken(rawRow(db, `vpn_profile_v1:${OWNER}`).value, SECRET));
  delete old.content_key;
  syncStore.writeState(db, `vpn_profile_v1:${OWNER}`, old, SECRET);
  assert.equal(service.cachedProfile(OWNER).content_key, contentKeyOf(body), 'made from the text');
  body = `# new comment\n${body}`;
  clock.now += 60_000;
  await service.refresh(OWNER);
  assert.equal(told.length, 1, 'a comment after the upgrade: no event');
  body = body.replace('192.0.2.2', '192.0.2.3');
  clock.now += 60_000;
  await service.refresh(OWNER);
  assert.equal(told.length, 2, 'a node: an event');
});

// ---- What changed ("What changed" in docs/design/android-vpn.md) ----
const SECRETS = ['made-up-1', 'made-up-2', 'made-up-3', '192.0.2.', 'HK 01', 'JP 01', 'HK 02', 'Renamed', 'nodes.example.test', 'rules.example.test', 'DOMAIN-SUFFIX'];
const assertNoSecrets = (value, label) => {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `${label}: "${secret}" must not be in ${text}`);
};

test('the change summary: which sections changed with their sizes; for the proxies counts only, and whether only the names moved', () => {
  const summary = (text, at = 5) => summarizeChange(BASE, text, at);
  assert.deepEqual(summary(BASE), { at: 5, sections: [], counts: {} }, 'no change of content: no section');

  // A rule only: the section and its sizes, no proxy detail.
  const rule = summary(BASE.replace('  - DOMAIN-SUFFIX,b.example,DIRECT\n', ''));
  assert.deepEqual(rule, { at: 5, sections: ['rules'], counts: { rules: [3, 2] } });

  // Only the names of the proxies moved (and the group that lists them): renamed, names only, nothing added or removed.
  const renamed = summary(BASE.replaceAll('"HK 01"', '"Renamed HK 01 (3 GB left)"').replaceAll('"JP 01"', '"Renamed JP 01 (3 GB left)"'));
  assert.deepEqual(renamed.sections, ['proxies', 'proxy-groups']);
  assert.deepEqual(renamed.counts, { proxies: [2, 2], 'proxy-groups': [1, 1] });
  assert.deepEqual(renamed.proxies, { added: 0, removed: 0, changed: 0, renamed: 2, names_only: true, reordered: false, fields: {} });

  // A server and a password changed under the same name: changed, the fields named (not their values).
  const moved = summary(BASE.replace('192.0.2.1', '192.0.2.77').replace('password: "made-up-1"', 'password: "made-up-3"'));
  assert.deepEqual(moved.sections, ['proxies']);
  assert.deepEqual(moved.proxies, { added: 0, removed: 0, changed: 1, renamed: 0, names_only: false, reordered: false, fields: { password: 1, server: 1 } });

  // One removed, one added with other fields, one renamed.
  const mixed = summary([
    'proxies:',
    '  - { name: "HK 02", type: ss, server: 192.0.2.40, port: 8388, cipher: aes-128-gcm, password: "made-up-3" }',
    '  - { name: "Renamed JP", type: ss, server: 192.0.2.2, port: 8388, cipher: aes-128-gcm, password: "made-up-2" }',
    '  - { name: "HK 03", type: ss, server: 192.0.2.41, port: 8388, cipher: aes-128-gcm, password: "made-up-3" }',
    'proxy-groups:', '  - { name: Proxy, type: select, proxies: ["HK 02", "Renamed JP", "HK 03"] }',
    'proxy-providers:', '  extra: { type: http, url: "https://nodes.example.test/a", path: ./extra.yaml, interval: 3600 }',
    'rule-providers:', '  ads: { type: http, behavior: domain, url: "https://rules.example.test/ads.yaml", path: ./ads.yaml, interval: 86400 }',
    'rules:', '  - DOMAIN-SUFFIX,a.example,Proxy', '  - DOMAIN-SUFFIX,b.example,DIRECT', '  - MATCH,Proxy', '',
  ].join('\n'));
  assert.deepEqual(mixed.proxies, { added: 2, removed: 1, changed: 0, renamed: 1, names_only: false, reordered: false, fields: {} });
  assert.deepEqual(mixed.counts.proxies, [2, 3]);

  // The same proxies in another order: reordered.
  const order = summary(BASE.replace(/(  - \{ name: "HK 01".*\n)(  - \{ name: "JP 01".*\n)/, '$2$1'));
  assert.deepEqual(order.sections, ['proxies']);
  assert.deepEqual(order.proxies, { added: 0, removed: 0, changed: 0, renamed: 0, names_only: false, reordered: true, fields: {} });

  // Providers; a section removed.
  assert.deepEqual(summary(BASE.replace('nodes.example.test/a', 'nodes.example.test/b')).sections, ['proxy-providers']);
  assert.deepEqual(summary(BASE.replace('rule-providers:\n  ads: { type: http, behavior: domain, url: "https://rules.example.test/ads.yaml", path: ./ads.yaml, interval: 86400 }\n', '')).counts, { 'rule-providers': [1, 0] });

  // Never a name, a server, a key or a rule text.
  for (const [label, value] of Object.entries({ rule, renamed, moved, mixed, order })) assertNoSecrets(value, label);

  // Text that is not a map is a change that cannot be read.
  assert.deepEqual(summarizeChange('a: [unclosed', BASE, 7), { at: 7, sections: [], counts: {}, unreadable: true });
});

test('the change summary is kept in the cache and shown in the view: only a change of the content, the last 20, through a failed fetch, and no secrets', async () => {
  let body = BASE;
  let fail = false;
  const { service, clock, db } = make({ fetchProfile: async () => (fail ? { status: 503, body: Buffer.from('') } : { status: 200, body: Buffer.from(body) }) });
  const cacheOf = () => JSON.parse(decryptToken(rawRow(db, `vpn_profile_v1:${OWNER}`).value, SECRET));
  await service.save(OWNER, { subscription_url: ADDRESS });
  assert.deepEqual(service.view(OWNER).profile.changes, [], 'the first copy is not a change');
  assert.deepEqual(cacheOf().changes, []);

  // A quiet change (comment, dns, log level) is not a change of the content.
  body = BASE.replace('log-level: info', 'log-level: warning').replace('# generated for made-up-user', '# 3 GB left');
  clock.now += 3600_000;
  await service.refresh(OWNER);
  assert.deepEqual(service.view(OWNER).profile.changes, []);

  // A rename of every proxy: one record, with the time of the fetch.
  body = BASE.replaceAll('"HK 01"', '"HK 01 (7 days left)"').replaceAll('"JP 01"', '"JP 01 (7 days left)"');
  clock.now += 3600_000;
  await service.refresh(OWNER);
  let changes = service.view(OWNER).profile.changes;
  assert.equal(changes.length, 1);
  assert.equal(changes[0].at, clock.now);
  assert.deepEqual(changes[0].sections, ['proxies', 'proxy-groups']);
  assert.equal(changes[0].proxies.names_only, true);
  assert.equal(changes[0].proxies.renamed, 2);
  assert.deepEqual(Object.keys(cacheOf()).sort(), ['changes', 'checked_at', 'content_key', 'error', 'groups', 'proxies', 'sha256', 'text', 'updated_at', 'url_hash']);

  // A failed fetch keeps the records.
  fail = true;
  clock.now += 3600_000;
  await service.refresh(OWNER);
  assert.equal(service.view(OWNER).profile.changes.length, 1, 'kept through a failure');
  assert.equal(service.view(OWNER).profile.error !== null, true);
  fail = false;

  // 25 more changes: the last 20 stay, oldest first.
  for (let index = 0; index < 25; index++) {
    body = BASE.replace('  - MATCH,Proxy', `  - MATCH,Proxy\n  - DOMAIN-SUFFIX,n${index}.example,DIRECT`);
    clock.now += 3600_000;
    await service.refresh(OWNER);
  }
  changes = service.view(OWNER).profile.changes;
  assert.equal(changes.length, CHANGES_KEPT);
  assert.deepEqual(changes.map(entry => entry.at), [...changes.map(entry => entry.at)].sort((a, b) => a - b));
  assert.equal(changes.at(-1).at, clock.now);
  assertNoSecrets(service.view(OWNER), 'the view');

  // A value of the cache is cut to the known shape on its way out (an old or damaged cache cannot put anything else on the page).
  const damaged = cacheOf();
  damaged.changes = [{ at: 1, sections: ['rules', 'secret-section'], counts: { rules: [1, 2], other: [9, 9] }, proxies: { added: 1, fields: { server: 2, 'bad key!': 1 }, leak: 'made-up-1' }, extra: 'made-up-2' }, 'text', null, { at: 'x' }];
  syncStore.writeState(db, `vpn_profile_v1:${OWNER}`, damaged, SECRET);
  assert.deepEqual(service.view(OWNER).profile.changes, [{
    at: 1, sections: ['rules'], counts: { rules: [1, 2] },
    proxies: { added: 1, removed: 0, changed: 0, renamed: 0, names_only: false, reordered: false, fields: { server: 2 } },
  }]);
  assertNoSecrets(service.view(OWNER).profile.changes, 'a damaged cache');
});
