// Passkeys on the page ("The page" in docs/design/passkey-login.md) in real Chromium, with a stubbed server that follows the passkey contract and
// Chromium's own virtual authenticator (CDP WebAuthn), on a phone (390x844, touch) and a computer (1440x900, a mouse). The login page
// (public/login.html, public/js/auth.js): exactly the code form without passkeys, without `usable` and without WebAuthn (plain http); with one, the
// passkey button above the code form and the divider; a sign-in posts an assertion of the authenticator (its challenge, origin and user handle) and
// goes where the answer says; a cancel says nothing; 429 shows the lockout text; another failure the plain message. Settings → Account and security
// (scripts/h5-shell/Passkeys.jsx): the rows, Add a passkey (the attestation posted, the list read again, the notice), Rename, Remove (the error
// coloured confirmation), not usable (the server's reason, Add disabled), no WebAuthn in the browser, local-access mode (no card), touch targets.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://app.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const NOW = Date.now();
const H = 3600000;
const b64u = buffer => Buffer.from(buffer).toString('base64url');
const LOCKOUT = 'Too many attempts. Try again in 15 minutes.';
const FAILED = 'Passkey sign-in failed. Use the code instead.';

const wait = async (check, label, ms = 8000) => {
  const deadline = Date.now() + ms;
  while (!check()) { if (Date.now() > deadline) throw new Error(`timed out: ${label}`); await new Promise(resolve => setTimeout(resolve, 50)); }
};
const press = (touch, locator) => (touch ? locator.tap() : locator.click());

async function newContext(browser, viewport, touch) {
  return browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' } : {}), ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {}) });
}

// Chromium's virtual authenticator for this page: user verification always succeeds and nothing has to be touched. `credential` adds a passkey that
// already exists (a resident key of app.test with its user handle).
async function authenticator(context, page, credential) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  if (credential) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: { credentialId: Buffer.from(credential.id).toString('base64'), isResidentCredential: true, rpId: 'app.test', privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), userHandle: Buffer.from(credential.user).toString('base64'), signCount: 0 } });
  }
  return { cdp, authenticatorId };
}

const serveFile = (route, p) => route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });

// ---- The login page ------------------------------------------------------------------------------------------------------------------------------

async function loginPage(browser, viewport, touch, { origin = ORIGIN, passkeys = { count: 1, usable: true }, verify = 'ok', noWebAuthn = false, cancel = false, login = 'refused', bound = true } = {}) {
  const context = await newContext(browser, viewport, touch);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const server = { posts: [], logins: [], confirms: [], challenge: b64u(crypto.randomBytes(32)) };
  if (noWebAuthn) await page.addInitScript(() => { delete window.PublicKeyCredential; });
  if (cancel) await page.addInitScript(() => { navigator.credentials.get = () => Promise.reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError')); });
  await page.route(`${origin}/**`, async route => {
    const request = route.request();
    const p = new URL(request.url()).pathname;
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (p === '/auth') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public', 'login.html'), 'utf8') });
    if (/^\/(js|css)\//.test(p)) return serveFile(route, p);
    if (p === '/auth/status') return json({ mode: 'remote', bound, authenticated: false, ...(passkeys ? { passkeys } : {}) });
    // The code form: `login` 'refused' answers a wrong code, 'ok' signs in; the binding of a new authenticator is answered too.
    if (p === '/auth/login') { server.logins.push(JSON.parse(request.postData() || '{}').code); return login === 'ok' ? json({ success: true, redirect: '/h5' }) : json({ error: 'AUTH_CODE_INVALID' }, 401); }
    if (p === '/auth/setup/start') return json({ qr: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', secret: 'ABCDEFGH', uri: 'otpauth://totp/T-Agent', replacing: false });
    if (p === '/auth/setup/confirm') { server.confirms.push(JSON.parse(request.postData() || '{}').code); return json({ recovery_codes: ['aaaa-bbbb'], redirect: '/h5' }); }
    if (p.startsWith('/auth/passkey/')) server.posts.push({ path: p, body: JSON.parse(request.postData() || '{}'), requestedWith: request.headers()['x-requested-with'] });
    if (p === '/auth/passkey/login/options') return json({ publicKey: { challenge: server.challenge, rpId: 'app.test', timeout: 60000, userVerification: 'preferred', allowCredentials: [] } });
    if (p === '/auth/passkey/login/verify') {
      if (verify === 'ok') return json({ success: true, redirect: '/h5' });
      if (verify === 'limited') return json({ error: 'AUTH_RATE_LIMITED' }, 429);
      return json({ error: 'PASSKEY_INVALID' }, 401);
    }
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><h1 id="page">page</h1>' });
    if (p === '/favicon.svg' || p === '/manifest-h5.json' || p.startsWith('/icons/')) return route.fulfill({ status: 404, body: '' });
    return json({ error: 'not mocked' }, 404);
  });
  const user = crypto.randomBytes(16);
  const credentialId = crypto.randomBytes(16);
  if (!noWebAuthn && !cancel && origin === ORIGIN) await authenticator(context, page, { id: credentialId, user });
  await page.goto(`${origin}/auth?return_to=%2Fh5`);
  await page.locator(bound ? '#login-form' : '#binding-form').waitFor();
  await settled(page);
  return { context, page, errors, server, user, credentialId };
}

async function checkLogin(browser, viewport, touch) {
  const label = touch ? 'phone' : 'computer';
  // No passkeys, not usable, no WebAuthn, plain http: the page is the code form as before (the code field takes the focus).
  for (const options of [{ passkeys: { count: 0, usable: true } }, { passkeys: null }, { passkeys: { count: 2, usable: false } }, { noWebAuthn: true }, { origin: 'http://plain.test' }]) {
    const { context, page, errors } = await loginPage(browser, viewport, touch, options);
    assert.equal(await page.locator('#passkey-signin, .auth-divider').count(), 0, `no passkey button: ${JSON.stringify(options)}`);
    assert.equal(await page.locator('#login-code').getAttribute('autofocus'), '', 'the code field keeps its autofocus');
    assert.equal(await page.locator('#auth-content > *').first().getAttribute('id'), 'login-form');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // The code field takes "123 456" typed, pasted or autofilled (no maxlength to cut it), keeps recovery codes as typed, and after a refused code is focused with its content selected.
  {
    const { context, page, errors } = await loginPage(browser, viewport, touch, { passkeys: null });
    const input = page.locator('#login-code');
    assert.equal(await input.getAttribute('maxlength'), null, 'no maxlength on the code field');
    await input.focus();
    await page.keyboard.insertText('123 456');
    assert.equal(await input.inputValue(), '123456', 'a spaced code is cleaned to its digits');
    await input.fill('');
    await page.keyboard.insertText('987-654 32');
    assert.equal(await input.inputValue(), '987654', 'at most six digits');
    await page.locator('#login-form button[type=submit]').click();
    await page.locator('#auth-error:not([hidden])').waitFor();
    assert.deepEqual(await page.evaluate(() => { const el = document.getElementById('login-code'); return [document.activeElement === el, el.selectionStart, el.selectionEnd]; }), [true, 0, 6], 'the wrong code is selected');
    await page.locator('#toggle-recovery').click();
    await input.fill('ab12-cd34-ef56');
    assert.equal(await input.inputValue(), 'ab12-cd34-ef56', 'a recovery code is not cleaned');
    await page.locator('#toggle-recovery').click();
    await input.focus();
    await page.keyboard.insertText('1 2 3');
    assert.equal(await input.inputValue(), '123', 'back to the code: digits only again');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Six digits submit the code form by themselves, once per value (the button stays): typed or pasted digits; five digits do nothing; a refused code is not
  // sent again until the field changes; a recovery code never submits by itself. A sign-in with a code leaves the one-time marker of the passkey hint,
  // a recovery code does not. The binding form of a new authenticator does the same.
  {
    const { context, page, errors, server } = await loginPage(browser, viewport, touch, { passkeys: null });
    const input = page.locator('#login-code');
    await input.focus();
    await page.keyboard.insertText('12345');
    await page.waitForTimeout(300);
    assert.deepEqual(server.logins, [], 'five digits are not sent');
    await page.keyboard.insertText('6');
    await wait(() => server.logins.length === 1, 'the sixth digit submits');
    assert.deepEqual(server.logins, ['123456']);
    await page.locator('#auth-error:not([hidden])').waitFor();
    await page.waitForTimeout(400);
    assert.equal(server.logins.length, 1, 'a refused code is not sent again by itself');
    await page.keyboard.insertText('654 321'); // the refused code was selected: this replaces it
    await wait(() => server.logins.length === 2, 'a changed value submits again');
    assert.equal(server.logins[1], '654321');
    await page.locator('#auth-error:not([hidden])').waitFor();
    await input.fill('111111');
    await wait(() => server.logins.length === 3, 'a pasted value submits');
    await page.waitForTimeout(300);
    await page.locator('#toggle-recovery').click();
    await input.fill('123456');
    await input.fill('ab12-cd34-ef56');
    await page.waitForTimeout(400);
    assert.equal(server.logins.length === 3, true, 'a recovery code never submits by itself');
    await page.locator('#login-form button[type=submit]').click();
    await wait(() => server.logins.length === 4, 'the button still submits');
    assert.equal(server.logins[3], 'ab12-cd34-ef56');
    assert.deepEqual(errors, []);
    await context.close();
  }
  {
    const { context, page, errors, server } = await loginPage(browser, viewport, touch, { passkeys: null, login: 'ok' });
    await page.locator('#login-code').focus();
    await page.keyboard.insertText('424242');
    await page.locator('#page').waitFor();
    assert.deepEqual(server.logins, ['424242']);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ta-code-login')), '1', 'a sign-in with a code leaves the marker of the passkey hint');
    assert.deepEqual(errors, []);
    await context.close();
  }
  {
    const { context, page, server } = await loginPage(browser, viewport, touch, { passkeys: null, login: 'ok' });
    await page.locator('#toggle-recovery').click();
    await page.locator('#login-code').fill('ab12-cd34-ef56');
    await page.locator('#login-form button[type=submit]').click();
    await page.locator('#page').waitFor();
    assert.deepEqual(server.logins, ['ab12-cd34-ef56']);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ta-code-login')), null, 'a recovery code leaves no marker');
    await context.close();
  }
  {
    const { context, page, server } = await loginPage(browser, viewport, touch, { passkeys: null, bound: false });
    const input = page.locator('#binding-code');
    await input.waitFor();
    await input.focus();
    await page.keyboard.insertText('12345');
    await page.waitForTimeout(300);
    assert.deepEqual(server.confirms, [], 'five digits are not sent');
    await page.keyboard.insertText('6');
    await wait(() => server.confirms.length === 1, 'the binding form submits at six digits');
    assert.deepEqual(server.confirms, ['123456']);
    await page.locator('#recovery-codes').waitFor();
    await context.close();
  }

  // A passkey: the button first, then the divider and the unchanged code form.
  {
    const { context, page, errors, server, user, credentialId } = await loginPage(browser, viewport, touch);
    const button = page.locator('#passkey-signin');
    assert.equal((await button.innerText()).trim(), 'Sign in with a passkey');
    assert.equal(await button.locator('svg[aria-hidden="true"] path').count(), 1, 'the key icon');
    assert.equal((await page.locator('.auth-divider').innerText()).trim(), 'or use a code');
    const order = await page.evaluate(() => [...document.querySelectorAll('#passkey-signin, .auth-divider, #login-form')].map(node => node.id || node.className));
    assert.deepEqual(order, ['passkey-signin', 'auth-divider', 'login-form']);
    assert.equal(await page.locator('#login-code').getAttribute('autofocus'), null, 'the keyboard does not cover the passkey button');
    assert.deepEqual(await page.locator('#login-form button').allInnerTexts(), ['Verify and continue', 'Use recovery code']);
    const box = await button.boundingBox();
    const form = await page.locator('#login-code').boundingBox();
    assert.ok(box.height >= 48 && Math.abs(box.width - form.width) < 1, `full width, 48px: ${JSON.stringify(box)} ${JSON.stringify(form)}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `passkey-login-${label}.png`) });
    await press(touch, button);
    await page.waitForURL(`${ORIGIN}/h5`);
    await page.locator('#page').waitFor();
    assert.deepEqual(server.posts.map(post => post.path), ['/auth/passkey/login/options', '/auth/passkey/login/verify']);
    assert.ok(server.posts.every(post => post.requestedWith === 'XMLHttpRequest'));
    const { credential, return_to: returnTo } = server.posts[1].body;
    assert.equal(returnTo, '/h5');
    assert.equal(credential.id, b64u(credentialId));
    assert.equal(credential.rawId, b64u(credentialId));
    assert.equal(credential.type, 'public-key');
    assert.equal(credential.response.userHandle, b64u(user));
    const client = JSON.parse(Buffer.from(credential.response.clientDataJSON, 'base64url').toString());
    assert.deepEqual([client.type, client.challenge, client.origin], ['webauthn.get', server.challenge, ORIGIN]);
    assert.ok(Buffer.from(credential.response.authenticatorData, 'base64url').length >= 37, 'authenticator data');
    assert.ok(Buffer.from(credential.response.signature, 'base64url').length > 8, 'a signature');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // The person closes the browser's sheet: nothing is said, the button comes back, nothing is verified.
  {
    const { context, page, errors, server } = await loginPage(browser, viewport, touch, { cancel: true });
    await press(touch, page.locator('#passkey-signin'));
    await wait(() => server.posts.length === 1, 'options');
    await page.waitForFunction(() => !document.getElementById('passkey-signin').disabled);
    assert.equal(await page.locator('#passkey-error').isHidden(), true);
    assert.equal(await page.locator('#auth-error').isHidden(), true);
    assert.equal(server.posts.length, 1);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Too many attempts: the lockout text of the code login; another failure: the plain message under the button.
  for (const [verify, text] of [['limited', LOCKOUT], ['invalid', FAILED]]) {
    const { context, page, errors } = await loginPage(browser, viewport, touch, { verify });
    await press(touch, page.locator('#passkey-signin'));
    await page.locator('#passkey-error').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#passkey-error').textContent(), text);
    assert.equal(await page.locator('#passkey-signin').isDisabled(), false);
    assert.equal(new URL(page.url()).pathname, '/auth');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `passkey-login-${verify}-${label}.png`) });
    assert.deepEqual(errors, []);
    await context.close();
  }
}

// ---- Settings → Account and security ---------------------------------------------------------------------------------------------------------------

// As services/passkeys.js answers: ISO times, null when never used.
const PASSKEYS = () => [
  { id: 'pk1', name: 'iPhone', rp_id: 'app.test', created_at: new Date(NOW - 40 * 24 * H).toISOString(), last_used_at: new Date(NOW - 3 * H).toISOString(), backed_up: true },
  { id: 'pk2', name: 'YubiKey', rp_id: 'app.test', created_at: new Date(NOW - 2 * 24 * H).toISOString(), last_used_at: null, backed_up: false },
];

async function shellPage(browser, viewport, touch, server, { noWebAuthn = false } = {}) {
  const context = await newContext(browser, viewport, touch);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor(url) { this.url = url; this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  if (noWebAuthn) await page.addInitScript(() => { delete window.PublicKeyCredential; });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    const method = request.method();
    const body = request.postData() || '';
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    const list = () => ({ passkeys: server.passkeys, usable: server.usable, ...(server.usable ? { rp_id: 'app.test' } : { reason: server.reason }) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return serveFile(route, p);
    if (p.startsWith('/auth/passkeys')) {
      server.requests.push({ method, path: p, body: body ? JSON.parse(body) : null });
      if (server.mode !== 'remote' || server.noLogin) return json({ error: 'PASSKEY_NO_LOGIN' }, 409);
      if (p === '/auth/passkeys' && method === 'GET') return json(list());
      if (p === '/auth/passkeys/register/options' && server.limit) return json({ error: 'PASSKEY_LIMIT' }, 409);
      if (p === '/auth/passkeys/register/options') {
        server.challenge = b64u(crypto.randomBytes(32));
        return json({ publicKey: { rp: { name: 'T-Agent', id: 'app.test' }, user: { id: b64u(Buffer.from('user-1')), name: 'torin', displayName: 'torin' }, challenge: server.challenge, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' }, excludeCredentials: server.passkeys.map(item => ({ id: b64u(Buffer.from(item.id)), type: 'public-key' })), attestation: 'none', timeout: 60000 } });
      }
      if (p === '/auth/passkeys/register/verify') {
        const passkey = { id: `pk${server.passkeys.length + 10}`, name: 'Chrome on Mac', rp_id: 'app.test', created_at: new Date().toISOString(), last_used_at: null, backed_up: false };
        server.passkeys.push(passkey);
        return json({ passkey });
      }
      const one = p.match(/^\/auth\/passkeys\/([^/]+)$/);
      const item = one && server.passkeys.find(entry => entry.id === decodeURIComponent(one[1]));
      if (item && method === 'PATCH') { item.name = JSON.parse(body).name; return json(list()); }
      if (item && method === 'DELETE') { server.passkeys = server.passkeys.filter(entry => entry !== item); return json(list()); }
      return json({ error: 'PASSKEY_NOT_FOUND' }, 404);
    }
    if (p === '/auth/me') return json({ access_mode: server.mode, authenticator_bound: true, listen_host: '0.0.0.0' });
    if (p === '/api/access/devices') return json({ mode: server.mode, can_sign_out: true, current_device: 'abcdef123456', alerts: { enabled: true }, ip_note: null, devices: [] });
    if (p === '/api/access/events') return json({ events: [], more: false });
    if (p === '/api/access/settings') return json({ access_alerts: true });
    if (p === '/api/system/version') return json({ instance_id: 'inst-home', engine_name: 'Home', app_version: '2.184.0' });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Plan', status: 'doing' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({});
    if (/terminal-subagents$/.test(p)) return json({});
    if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && (window.H5UI.get().taskList.tasks || []).length === 1, null, { timeout: 15000 });
  return { context, page, errors };
}

async function openPasskeys(page) {
  if (await page.evaluate(() => window.H5UI.get().settingsOpen)) {
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    await page.waitForFunction(() => !document.querySelector('#h5-set-account-security') || !document.querySelector('#h5-set-account-security').checkVisibility());
  }
  await page.evaluate(() => window.H5UI.actions.openSettings('passkeys'));
  await page.locator('#h5-set-account-security').waitFor({ state: 'visible' });
  await page.locator('#h5-sec-access-devices').waitFor({ state: 'visible' });
  await settled(page);
}
const row = (page, id) => page.locator(`.h5-passkey[data-passkey="${id}"]`);
async function choose(page, touch, id, action) {
  await press(touch, row(page, id).locator('.h5-passkey-more'));
  const item = page.locator(`#h5-passkey-menu-${id} .${action}`);
  await item.waitFor({ state: 'visible' });
  await settled(page);
  await press(touch, item);
  await item.waitFor({ state: 'detached' }).catch(() => {});
}

async function checkSettings(browser, viewport, touch) {
  const label = touch ? 'phone' : 'computer';
  const server = { mode: 'remote', usable: true, reason: '', passkeys: PASSKEYS(), requests: [] };
  const { context, page, errors } = await shellPage(browser, viewport, touch, server);
  await authenticator(context, page);
  await openPasskeys(page);
  await page.locator('#h5-passkeys .h5-passkey').first().waitFor();
  assert.equal(await page.locator('#h5-sec-passkeys-title').textContent(), 'Passkeys');
  assert.deepEqual(await page.locator('#h5-passkeys .h5-passkey-name').allTextContents(), ['iPhone', 'YubiKey']);
  assert.match(await row(page, 'pk1').locator('.h5-passkey-line').textContent(), /^Added [A-Z][a-z]{2} \d\d?(, \d{4})? · used 3 h ago( · Synced passkey)?$/);
  assert.match(await row(page, 'pk2').locator('.h5-passkey-line').textContent(), /^Added [A-Z][a-z]{2} \d\d?(, \d{4})? · never used$/);
  assert.equal(await row(page, 'pk1').locator('.h5-passkey-synced').textContent(), ' · Synced passkey');
  assert.equal(await row(page, 'pk2').locator('.h5-passkey-synced').count(), 0);
  // Its place: after the authenticator, before the devices.
  const order = await page.evaluate(() => [...document.querySelectorAll('#h5-set-account-security [id^="h5-sec-"]:not([id$="-title"])')].map(node => node.id));
  assert.ok(order.indexOf('h5-sec-authenticator') < order.indexOf('h5-sec-passkeys') && order.indexOf('h5-sec-passkeys') < order.indexOf('h5-sec-access-devices'), order.join());
  if (SHOTS) await page.locator('#h5-sec-passkeys').screenshot({ path: path.join(SHOTS, `passkey-settings-${label}.png`) });

  // Add: the virtual authenticator makes a passkey; the server gets its attestation for the challenge it gave; the list is read again; a notice.
  const add = page.locator('#h5-passkey-add');
  assert.equal(await add.isDisabled(), false);
  assert.match(await add.innerText(), /^Add a passkey\s+Face ID, Touch ID, Windows Hello or a security key\. The 6-digit code keeps working\.$/);
  await press(touch, add);
  await wait(() => server.requests.some(r => r.path === '/auth/passkeys/register/verify'), 'register verify');
  const { credential } = server.requests.find(r => r.path === '/auth/passkeys/register/verify').body;
  const client = JSON.parse(Buffer.from(credential.response.clientDataJSON, 'base64url').toString());
  assert.deepEqual([client.type, client.challenge, client.origin], ['webauthn.create', server.challenge, ORIGIN]);
  assert.ok(Buffer.from(credential.response.attestationObject, 'base64url').length > 50, 'an attestation object');
  assert.equal(credential.rawId, credential.id);
  await page.locator('#h5-passkeys .h5-passkey-name', { hasText: 'Chrome on Mac' }).waitFor();
  await page.waitForFunction(() => { const notice = window.H5UI.get().notice; return notice && /Passkey added/.test(notice.message); });
  assert.deepEqual(server.requests.map(r => `${r.method} ${r.path}`), ['GET /auth/passkeys', 'POST /auth/passkeys/register/options', 'POST /auth/passkeys/register/verify', 'GET /auth/passkeys']);

  // Rename: a form, Cancel then a contained Save; Enter submits; the body is the name.
  await choose(page, touch, 'pk2', 'h5-passkey-rename');
  await page.locator('#h5-passkey-rename-name').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-passkey-rename-title').textContent(), 'Rename passkey');
  assert.equal(await page.locator('#h5-passkey-rename-name').inputValue(), 'YubiKey');
  assert.deepEqual(await page.locator('#h5-passkey-rename .MuiDialogActions-root button').allTextContents(), ['Cancel', 'Save']);
  assert.ok(await page.locator('#h5-passkey-rename-save').evaluate(node => node.classList.contains('MuiButton-contained')));
  await page.locator('#h5-passkey-rename-name').fill('');
  await page.locator('#h5-passkey-rename-name').press('Enter');
  await page.locator('#h5-passkey-rename-error').waitFor();
  await page.locator('#h5-passkey-rename-name').fill('Office key');
  await page.locator('#h5-passkey-rename-name').press('Enter');
  await page.locator('#h5-passkey-rename').waitFor({ state: 'detached' });
  assert.deepEqual(server.requests.filter(r => r.method === 'PATCH').map(r => [r.path, r.body]), [['/auth/passkeys/pk2', { name: 'Office key' }]]);
  await row(page, 'pk2').locator('.h5-passkey-name', { hasText: 'Office key' }).waitFor();

  // Remove: the destructive confirmation (text button in the error colour after Cancel), then DELETE, and the answered list is drawn.
  await choose(page, touch, 'pk1', 'h5-passkey-remove');
  await page.locator('#h5-passkey-remove-text').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-passkey-remove-cancel', null, { timeout: 5000 }); // a destructive question starts on Cancel
  assert.equal(await page.locator('#h5-passkey-remove-title').textContent(), 'Remove iPhone?');
  assert.equal(await page.locator('#h5-passkey-remove-text').textContent(), 'This passkey will stop working on this address. You can still sign in with a code.');
  assert.deepEqual(await page.locator('#h5-passkey-remove .MuiDialogActions-root button').allTextContents(), ['Cancel', 'Remove']);
  assert.ok(await page.locator('#h5-passkey-remove-confirm').evaluate(node => node.classList.contains('MuiButton-colorError') && node.classList.contains('MuiButton-text')));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `passkey-remove-${label}.png`) });
  await press(touch, page.locator('#h5-passkey-remove-confirm'));
  await row(page, 'pk1').waitFor({ state: 'detached' });
  assert.ok(server.requests.some(r => r.method === 'DELETE' && r.path === '/auth/passkeys/pk1'));
  await page.locator('#h5-passkey-remove').waitFor({ state: 'detached' });

  // Ten passkeys already: the server's code in words under the button.
  server.limit = true;
  await press(touch, page.locator('#h5-passkey-add'));
  await page.locator('#h5-passkeys-feedback', { hasText: 'There are already 10 passkeys. Remove one first.' }).waitFor();
  server.limit = false;

  // Layout: no sideways scroll; touch targets of at least 44px.
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
  if (touch) {
    const small = await page.evaluate(() => [...document.querySelectorAll('#h5-sec-passkeys button')].filter(el => el.getClientRects().length)
      .map(el => { const box = el.getBoundingClientRect(); return { id: el.id || el.className, w: box.width, h: box.height }; }).filter(box => box.h < 43.5 || box.w < 43.5));
    assert.deepEqual(small, [], 'touch targets of at least 44px');
  }

  // Not usable (plain http, say): the server's reason, Add disabled; the rows stay.
  Object.assign(server, { usable: false, reason: 'Passkeys need the https address of this computer' });
  await openPasskeys(page);
  await page.locator('#h5-passkeys-unusable').waitFor();
  assert.equal(await page.locator('#h5-passkeys-unusable').textContent(), 'Passkeys need the https address of this computer');
  assert.equal(await page.locator('#h5-passkey-add').isDisabled(), true);
  assert.equal(await page.locator('#h5-passkeys .h5-passkey').count(), 2);

  // The server says there is no login (409 PASSKEY_NO_LOGIN): no card.
  Object.assign(server, { usable: true, noLogin: true });
  await openPasskeys(page);
  await wait(() => server.requests.filter(r => r.method === 'GET').length >= 4, 'the list read again');
  await page.waitForFunction(() => !document.querySelector('#h5-sec-passkeys'));
  server.noLogin = false;

  // Local-access mode: no card.
  Object.assign(server, { mode: 'local', usable: true });
  await openPasskeys(page);
  await page.waitForFunction(() => document.querySelector('#h5-access-hint') && /^Local access only:/.test(document.querySelector('#h5-access-hint').textContent));
  assert.equal(await page.locator('#h5-sec-passkeys').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();

  // A browser without WebAuthn: the rows, the note, Add disabled.
  {
    const other = { mode: 'remote', usable: true, reason: '', passkeys: PASSKEYS(), requests: [] };
    const opened = await shellPage(browser, viewport, touch, other, { noWebAuthn: true });
    await openPasskeys(opened.page);
    await opened.page.locator('#h5-passkeys-unsupported').waitFor();
    assert.equal(await opened.page.locator('#h5-passkeys-unsupported').textContent(), 'This browser cannot use passkeys.');
    assert.equal(await opened.page.locator('#h5-passkey-add').isDisabled(), true);
    assert.equal(await opened.page.locator('#h5-passkeys .h5-passkey').count(), 2);
    assert.deepEqual(opened.errors, []);
    await opened.context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [viewport, touch] of [[{ width: 390, height: 844 }, true], [{ width: 1440, height: 900 }, false]]) {
      await checkLogin(browser, viewport, touch);
      await checkSettings(browser, viewport, touch);
    }
    console.log('Passkeys: the login page shows the passkey button only when one can be used, signs in with the authenticator, stays quiet on a cancel and says 429 and failures; Settings lists, adds, renames and removes passkeys, and says when they cannot be used.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
