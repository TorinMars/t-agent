const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('node:http');
const { spawn, spawnSync } = require('child_process');
const WebSocket = require('ws');
const { totp, SESSION_TTL, safeReturnTo } = require('../services/client-auth');
const { serverEnv } = require('../test-support/agent-homes');

test('Client HTTP opt-in requires the exact true environment value', () => {
  for (const value of ['', 'false', 'TRUE', '1', 'true']) {
    const result = spawnSync(process.execPath, ['-e', "process.stdout.write(String(require('./config').clientAllowHttp))"], {
      cwd: path.resolve(__dirname, '..'), env: serverEnv({ CLIENT_ALLOW_HTTP: value }), encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, String(value === 'true'));
  }
});

for (const [environment, allowHttp] of [['test', 'false'], ['production', 'false'], ['production', 'true']]) test(`Desktop HTTP and WebSocket authentication cannot be bypassed (${environment}, HTTP ${allowHttp})`, { timeout: 20000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-client-auth-test-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: environment, CLIENT_ALLOW_HTTP: allowHttp, SESSION_SECRET: 'integration-test-secret-'.repeat(3), T_AGENT_DATA_DIR: temp, T_AGENT_DB_PATH: path.join(temp, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const startup = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Client startup timed out')), 8000);
    child.once('error', reject);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`Client exited before becoming ready: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      const port = output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (port) { clearTimeout(timer); resolve({ port: Number(port[1]) }); }
    });
  });
  const base = `http://127.0.0.1:${startup.port}`;
  async function call(route, { cookie, body, headers = {}, method } = {}) {
    const options = { method: method || (body ? 'POST' : 'GET'), headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } : {}), ...headers } };
    // Fetch normalizes Host; raw HTTP is needed to test DNS rebinding and proxies.
    if (headers.Host) return new Promise((resolve, reject) => {
      const request = http.request(base + route, options, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers })));
      });
      request.on('error', reject);
      request.end(body ? JSON.stringify(body) : undefined);
    });
    return fetch(base + route, { redirect: 'manual', ...options, ...(body ? { body: JSON.stringify(body) } : {}) });
  }
  // The session cookie (a login also sets the cookie that remembers the device, see lib/login-gate.js; raw HTTP responses join both into one header).
  function cookieOf(response) { return /(?:^|[,\s])(connect\.sid=[^;]+)/.exec(response.headers.get('set-cookie'))[1]; }
  async function rejectWs(route, origin, expected) {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(base.replace('http:', 'ws:') + route, { origin });
      ws.on('error', () => {});
      ws.on('open', () => { ws.terminate(); reject(new Error('Unauthenticated WebSocket was accepted')); });
      ws.on('unexpected-response', (_, response) => { assert.equal(response.statusCode, expected); response.resume(); ws.terminate(); resolve(); });
    });
  }
  const LOGIN = '/torin/hide/login';
  // Logged out (including not yet bound): the pages (`/`, `/web`, `/h5`) lead to the login entrance; every other address except the login entrance and machine
  // endpoints is 404, with no redirect.
  for (const page of ['/', '/web', '/h5']) {
    const response = await call(page);
    assert.equal(response.status, 302, page);
    assert.match(response.headers.get('location'), /^\/torin\/hide\/login\?return_to=/, page);
  }
  for (const route of ['/index.html', '/index%2ehtml', '/login.html', '/clients', '/auth/login', '/auth/setup', '/auth/status', '/auth/me', '/js/h5.js', '/css/h5.css', '/manifest.json', '/sw.js', '/nonexistent']) {
    const response = await call(route);
    assert.equal(response.status, 404, route);
    assert.equal(response.headers.get('location'), null, route);
  }
  const unknown = await (await call('/nonexistent')).text();
  assert.equal(await (await call('/clients')).text(), unknown.replace('/nonexistent', '/clients'), 'A protected address answers the same as a non-existent one');
  for (const route of ['/api/tasks', '/api/system/version', '/api/oss/config', '/api/environment/check']) {
    assert.equal((await call(route)).status, 404, route);
  }
  assert.equal((await call('/auth/login', { body: { code: '000000' } })).status, 404);
  assert.equal((await call(LOGIN)).status, 200);
  assert.equal((await call(`${LOGIN}/`)).status, 200);
  assert.equal((await call('/js/auth.js')).status, 200);
  for (const open of ['/manifest-h5.json', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png']) assert.equal((await call(open)).status, 200, `${open} is open for the home-screen app of the login page`);
  assert.equal((await call('/manifest.json')).status, 404, 'the desktop manifest stays closed');
  assert.equal((await call(`${LOGIN}/login`, { body: { username: 'local', password: '' } })).status, 403);
  assert.equal((await call(`${LOGIN}/setup/start`, { body: {}, headers: { Origin: 'https://attacker.test' } })).status, 403);
  assert.deepEqual(await (await call(`${LOGIN}/status`)).json(), { bound: false, authenticated: false, mode: 'unset', passkeys: { count: 0, usable: false } });
  await rejectWs('/terminal/ws?taskId=1', base, 404);
  await rejectWs('/api/remote-servers/1/terminal/ws?taskId=1', base, 404);
  await rejectWs('/terminal/ws?taskId=1', 'https://attacker.test', 403);
  const protocol = await call('/api/remote/v1/capabilities');
  assert.equal((await protocol.json()).error, 'REMOTE_TOKEN_REQUIRED');
  assert.equal((await call('/v1/info')).status, 401);

  const startResponse = await call(`${LOGIN}/setup/start`, { body: {} });
  assert.equal(startResponse.status, 200);
  const setupCookie = cookieOf(startResponse);
  const setup = await startResponse.json();
  assert.match(setup.qr, /^data:image\/png;base64,/);
  const confirmResponse = await call(`${LOGIN}/setup/confirm`, { cookie: setupCookie, body: { code: totp(setup.secret, Math.floor(Date.now() / 30000)), return_to: '/h5' } });
  assert.equal(confirmResponse.status, 200);
  assert.match(confirmResponse.headers.get('set-cookie'), /SameSite=Strict/);
  assert.doesNotMatch(confirmResponse.headers.get('set-cookie'), /; Secure/);
  const boundCookie = cookieOf(confirmResponse);
  assert.notEqual(boundCookie, setupCookie);
  const confirmed = await confirmResponse.json();
  assert.equal(confirmed.recovery_codes.length, 8);
  assert.equal(confirmed.redirect, '/h5');
  assert.equal((await call('/api/tasks')).status, 404);
  assert.equal((await call('/api/oss/config')).status, 404);
  assert.equal((await call('/api/oss/upload-policy', { body: {} })).status, 404);
  assert.equal((await call('/api/environment/check')).status, 404, 'the environment report is not shown to a visitor who is not signed in');
  assert.equal((await call('/api/tasks', { cookie: setupCookie })).status, 404);
  // A logged-in browser that opens a wrong page address goes to the home page; APIs, files and logged-out visitors still get 404.
  const wrongPage = await call('/nonexistent', { cookie: boundCookie, headers: { Accept: 'text/html' } });
  assert.equal(wrongPage.status, 302);
  assert.equal(wrongPage.headers.get('location'), '/');
  assert.equal((await call('/nonexistent', { cookie: boundCookie })).status, 404);
  assert.equal((await call('/js/missing.js', { cookie: boundCookie, headers: { Accept: 'text/html' } })).status, 404);
  assert.equal((await call('/api/nothing', { cookie: boundCookie, headers: { Accept: 'text/html' } })).status, 404);
  assert.equal((await call('/nonexistent', { headers: { Accept: 'text/html' } })).status, 404);
  const meResponse = await call('/auth/me', { cookie: boundCookie });
  assert.equal(meResponse.status, 200);
  assert.equal((await meResponse.json()).effective_work_dir, path.join(temp, 'tasks'));
  // Passkeys (test/passkey.test.js has the ceremonies): wired into the real server; an IP address over plain http cannot use them.
  assert.deepEqual(await (await call('/auth/passkeys', { cookie: boundCookie })).json(), { passkeys: [], usable: false, reason: 'Passkeys need the https address of this computer' });
  assert.equal((await call('/auth/passkey/login/options', { cookie: boundCookie, body: {} })).status, 400);
  const customWorkDir = path.join(temp, 'custom-tasks');
  assert.equal((await call('/auth/settings', { cookie: boundCookie, method: 'PUT', body: { work_dir: customWorkDir } })).status, 200);
  const customSettings = await (await call('/auth/me', { cookie: boundCookie })).json();
  assert.equal(customSettings.work_dir, customWorkDir);
  assert.equal(customSettings.effective_work_dir, customWorkDir);
  assert.equal((await call('/auth/settings', { cookie: boundCookie, method: 'PUT', body: { work_dir: null } })).status, 200);
  assert.equal((await (await call('/auth/me', { cookie: boundCookie })).json()).effective_work_dir, path.join(temp, 'tasks'));

  // A full Client also serves the standard Engine protocol on the same port.
  const pairingResponse = await call('/api/remote-tokens/pairing', { cookie: boundCookie, body: {} });
  assert.equal(pairingResponse.status, 201);
  const pairing = await pairingResponse.json();
  const exchange = await call('/v1/pair', { body: { code: pairing.code, client_name: 'Another Client' } });
  assert.equal(exchange.status, 201);
  const access = await exchange.json();
  const engineHeaders = { Authorization: `Bearer ${access.access_token}` };
  assert.equal((await call('/v1/pair', { body: { code: pairing.code } })).status, 400);
  const engineInfo = await call('/v1/info', { headers: engineHeaders });
  assert.equal(engineInfo.status, 200);
  assert.equal((await engineInfo.json()).role, 'owner'); // every connection has admin rights
  const createdResponse = await call('/v1/tasks', { headers: engineHeaders, body: { title: 'Created by another Client', work_dir: path.join(temp, 'remote-created') } });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  const localTasks = await (await call('/api/tasks', { cookie: boundCookie })).json();
  assert.ok(localTasks.some(task => task.id === created.id), 'Engine and Client share the local task owner');
  assert.equal((await call(`/v1/tasks/${created.id}`, { method: 'DELETE', headers: engineHeaders })).status, 200);
  const tokens = await (await call('/api/remote-tokens', { cookie: boundCookie })).json();
  const token = tokens.find(item => item.name === 'Another Client');
  assert.ok(token);
  assert.equal((await call(`/api/remote-tokens/${token.id}`, { method: 'DELETE', cookie: boundCookie, headers: { 'X-Requested-With': 'XMLHttpRequest' } })).status, 200);
  assert.equal((await call('/v1/info', { headers: engineHeaders })).status, 401);

  const refreshedCookie = meResponse.headers.get('set-cookie');
  assert.ok(refreshedCookie, 'active HTTP request reissues the rolling cookie');
  const expiry = Date.parse(refreshedCookie.match(/Expires=([^;]+)/)[1]);
  assert.ok(Math.abs(expiry - Date.now() - SESSION_TTL) < 5000, 'cookie lasts 30 days from this request');
  // One page for every device (the MUI page, public/h5.html): `/` and `/h5` serve the same HTML whatever the user agent; only the manifest link differs,
  // so an iPhone Home Screen app started at /h5 keeps its manifest (start_url /h5). The old addresses lead to `/`.
  const pageOf = async (route, headers = {}) => {
    const response = await call(route, { cookie: boundCookie, headers });
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('cache-control'), 'no-store', route);
    return response.text();
  };
  const sameBody = html => html.replace(/<link rel="manifest" href="[^"]*">/, '');
  const h5Html = await pageOf('/h5');
  assert.match(h5Html, /width=device-width/);
  assert.match(h5Html, /src="\/js\/h5.js\?v=/);
  assert.doesNotMatch(h5Html, /monaco|style\.css/);
  assert.match(h5Html, /<link rel="manifest" href="\/manifest-h5\.json">/);
  const rootHtml = await pageOf('/');
  assert.match(rootHtml, /<link rel="manifest" href="\/manifest\.json">/);
  assert.doesNotMatch(rootHtml, /manifest-h5/);
  assert.equal(sameBody(rootHtml), sameBody(h5Html), '/ and /h5 serve the same page');
  for (const agent of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148', 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)']) {
    assert.equal(sameBody(await pageOf('/', { 'User-Agent': agent })), sameBody(h5Html), `the same page for ${agent}`);
  }
  for (const old of ['/web', '/index.html', '/h5.html']) {
    const response = await call(old, { cookie: boundCookie });
    assert.equal(response.status, 302, old);
    assert.equal(response.headers.get('location'), '/', old);
  }
  assert.equal((await call('/web?openTerminal=1:abc', { cookie: boundCookie })).headers.get('location'), '/?openTerminal=1:abc', 'the query of an old address stays');
  assert.equal((await call('/auth/settings', { cookie: boundCookie, body: { work_dir: null }, method: 'PUT', headers: { Origin: 'https://attacker.test' } })).status, 403);

  const loginHeaders = allowHttp === 'true' ? { Host: 'client.example.test', Origin: 'http://client.example.test' } : {};
  const loginResponse = await call(`${LOGIN}/login`, { headers: loginHeaders, body: { code: confirmed.recovery_codes[0], return_to: '/h5' } });
  assert.equal(loginResponse.status, 200);
  assert.match(loginResponse.headers.get('set-cookie'), /HttpOnly/);
  assert.match(loginResponse.headers.get('set-cookie'), /SameSite=Strict/);
  assert.doesNotMatch(loginResponse.headers.get('set-cookie'), /t_agent_known/, 'no cookie remembers the device any more');
  assert.doesNotMatch(loginResponse.headers.get('set-cookie'), /; Secure/);
  const recoveryCookie = cookieOf(loginResponse);
  if (allowHttp === 'true') {
    // A browser can store this cookie on a non-loopback HTTP origin and reuse it.
    for (const route of ['/auth/me', '/api/tasks', '/h5']) {
      const response = await call(route, { cookie: recoveryCookie, headers: loginHeaders });
      assert.equal(response.status, 200);
      assert.ok(response.headers.get('set-cookie'), 'rolling HTTP cookie remains usable');
      assert.doesNotMatch(response.headers.get('set-cookie'), /; Secure/);
    }
    assert.equal((await call('/auth/settings', { cookie: recoveryCookie, method: 'PUT', body: { work_dir: null }, headers: { ...loginHeaders, Origin: 'http://attacker.test' } })).status, 403);
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(base.replace('http:', 'ws:') + '/terminal/ws', {
        origin: loginHeaders.Origin, headers: { Host: loginHeaders.Host, Cookie: recoveryCookie },
      });
      ws.on('error', reject);
      ws.on('unexpected-response', (_, response) => { response.resume(); ws.terminate(); reject(new Error(`Authenticated WebSocket rejected: ${response.statusCode}`)); });
      // No task requested: reaching the terminal handler proves session authentication.
      ws.on('close', (code, reason) => { assert.equal(code, 1008); assert.equal(reason.toString(), 'missing taskId'); resolve(); });
    });
    await rejectWs('/v1/terminal-sessions/1/stream?ticket=invalid', loginHeaders.Origin, 401);
  }
  assert.equal((await call(`${LOGIN}/login`, { body: { code: confirmed.recovery_codes[0] } })).status, 401);
  const replacementResponse = await call(`${LOGIN}/setup/start`, { cookie: recoveryCookie, headers: loginHeaders, body: {} });
  assert.equal(replacementResponse.status, 200);
  assert.ok(replacementResponse.headers.get('set-cookie'));
  assert.doesNotMatch(replacementResponse.headers.get('set-cookie'), /; Secure/);
  const replacement = await replacementResponse.json();
  assert.equal(replacement.replacing, true);
  const replacementConfirmed = await call(`${LOGIN}/setup/confirm`, { cookie: recoveryCookie, headers: loginHeaders, body: { code: totp(replacement.secret, Math.floor(Date.now() / 30000)) } });
  assert.equal(replacementConfirmed.status, 200);
  assert.ok(replacementConfirmed.headers.get('set-cookie'));
  assert.doesNotMatch(replacementConfirmed.headers.get('set-cookie'), /; Secure/);
  const newCookie = cookieOf(replacementConfirmed);
  assert.equal((await call('/auth/me', { cookie: newCookie, headers: loginHeaders })).status, 200);
  const replacementResult = await replacementConfirmed.json();
  const httpsLogin = await call(`${LOGIN}/login`, { body: { code: replacementResult.recovery_codes[0] }, headers: { Host: 'client.example.test', 'X-Forwarded-Proto': 'https' } });
  assert.equal(httpsLogin.status, 200);
  assert.match(httpsLogin.headers.get('set-cookie'), /; Secure/);
  if (environment === 'production' && allowHttp !== 'true') {
    const httpLogin = await call(`${LOGIN}/login`, { body: { code: replacementResult.recovery_codes[1] }, headers: { Host: 'client.example.test' } });
    assert.equal(httpLogin.status, 200);
    assert.equal(httpLogin.headers.get('set-cookie'), null);
  }
  assert.equal((await call('/auth/me', { cookie: boundCookie })).status, 404);
  assert.equal((await call('/auth/logout', { cookie: newCookie, body: {} })).status, 200);
  assert.equal((await call('/auth/me', { cookie: newCookie })).status, 404);
  // Logged out, the pages lead to the login entrance and back, for every device; any other address is a plain 404.
  for (const [page, back] of [['/h5', '%2Fh5'], ['/web', '%2Fweb'], ['/', '%2F']]) {
    const response = await call(page);
    assert.equal(response.status, 302, page);
    assert.equal(new URL(response.headers.get('location'), base).pathname, LOGIN);
    assert.match(response.headers.get('location'), new RegExp(`return_to=${back}$`));
  }
  // An old notification link keeps its query through the login: /web?openTerminal=… → login → /?openTerminal=….
  const oldLink = await call('/web?openTerminal=1:abc');
  assert.equal(oldLink.status, 302);
  const returnTo = new URL(oldLink.headers.get('location'), base).searchParams.get('return_to');
  assert.equal(returnTo, '/web?openTerminal=1:abc');
  assert.equal(safeReturnTo(returnTo), '/?openTerminal=1:abc');
  assert.equal((await call('/api/tasks')).status, 404, 'an API stays closed');
  assert.equal((await call('/h5/x')).status, 404);
});
