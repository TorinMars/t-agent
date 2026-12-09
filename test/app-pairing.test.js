// Pairing the iPhone app ("Pairing" in docs/design/ios-app.md): the one-time codes (services/app-pairing.js), the addresses and the link the QR
// code holds, and the sign-in on the wire: a real client auth, sessions and the login gate in this process, the app's web view played by a cookie
// jar. The code works once, within 5 minutes, only where a login exists, and a refused grant does not use it up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-app-pairing-'));
const express = require('express');
const session = require('express-session');
const Database = require('better-sqlite3');
const { createClientAuth, totp } = require('../services/client-auth');
const { createAppPairing, pairUrls, pairLink, phoneUrl, TTL_MS } = require('../services/app-pairing');
const { createAuthRouter } = require('../routes/auth');
const { createLoginGate, isOpenPath } = require('../lib/login-gate');

const SECRET = 'pairing-session-secret-0123456789-abcdefghijklmnop';
const LOGIN = '/hidden/door';

test('a code works once, for 5 minutes; the oldest go when there are too many', () => {
  const clock = { now: 1_000_000 };
  const pairing = createAppPairing({ now: () => clock.now });
  const { code, expires_at: expiresAt } = pairing.issue();
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(expiresAt, clock.now + TTL_MS);
  assert.equal(pairing.redeem(code), true);
  assert.throws(() => pairing.redeem(code), { message: 'APP_PAIR_CODE_INVALID', status: 401 }, 'used once');

  const late = pairing.issue().code;
  clock.now += TTL_MS;
  assert.throws(() => pairing.redeem(late), { message: 'APP_PAIR_CODE_INVALID', status: 401 }, 'expired');
  assert.equal(pairing.size(), 0, 'expired codes are forgotten');

  for (const bad of [undefined, '', 'short', 'x'.repeat(44), `${'a'.repeat(42)}!`, 42]) {
    assert.throws(() => pairing.redeem(bad), { message: 'APP_PAIR_CODE_INVALID', status: 400 }, String(bad));
  }
  const first = pairing.issue().code;
  for (let i = 0; i < 20; i += 1) pairing.issue();
  assert.equal(pairing.size(), 20);
  assert.throws(() => pairing.redeem(first), { message: 'APP_PAIR_CODE_INVALID' }, 'pushed out by newer codes');
});

test('the addresses of the code: the page\'s own first, then the phone-usable ones of app.json, never loopback', () => {
  assert.equal(phoneUrl('https://t01.example.com/'), 'https://t01.example.com');
  assert.equal(phoneUrl('http://192.168.1.20:3000'), 'http://192.168.1.20:3000');
  for (const bad of ['http://127.0.0.1:3000', 'http://localhost:3000', 'http://[::1]:3000', 'http://127.1.2.3', 'ftp://x.example', 'https://u:p@x.example',
    'https://x.example/path', 'https://x.example/?q=1', 'https://x.example/#f', 'not a url', '']) assert.equal(phoneUrl(bad), '', bad);
  const addresses = [
    { kind: 'local', label: 'This computer', url: 'http://127.0.0.1:3000' },
    { kind: 'lan', label: 'Local network (en0)', url: 'http://192.168.1.20:3000' },
    { kind: 'remote', label: 'Remote (frp)', url: 'https://t01.example.com' },
    { kind: 'lan', label: 'again', url: 'http://192.168.1.20:3000' },
  ];
  assert.deepEqual(pairUrls({ origin: 'https://t01.example.com', addresses }), ['https://t01.example.com', 'http://192.168.1.20:3000']);
  assert.deepEqual(pairUrls({ origin: 'http://127.0.0.1:3000', addresses }), ['http://192.168.1.20:3000', 'https://t01.example.com'], 'a loopback page adds nothing');
  assert.deepEqual(pairUrls({ origin: 'http://localhost:3000', addresses: [addresses[0]] }), [], 'nothing a phone can reach');
  const many = Array.from({ length: 10 }, (_, i) => ({ kind: 'lan', url: `http://10.0.0.${i + 1}:3000` }));
  assert.equal(pairUrls({ addresses: many }).length, 6);
});

test('the link of the QR code is t-agent://pair with the JSON the app reads', () => {
  const link = pairLink({
    name: 'T01', id: 'inst-t01', urls: ['https://t01.example.com'], pairPath: `${LOGIN}/app-pair`, code: 'c'.repeat(43), expiresAt: 123,
    linked: [{ name: 'K01', id: 'inst-k01', urls: ['https://k01.example.com'] }],
  });
  // No `linked` engines: the apps know one engine, the main engine ("Phone apps" in docs/design/settings-sync.md); an extra field is not passed on.
  const url = new URL(link);
  assert.equal(url.protocol, 't-agent:');
  assert.equal(url.host, 'pair');
  assert.deepEqual(JSON.parse(Buffer.from(url.searchParams.get('d'), 'base64url').toString('utf8')), {
    v: 1, name: 'T01', id: 'inst-t01', urls: ['https://t01.example.com'], pair: `${LOGIN}/app-pair`, code: 'c'.repeat(43), exp: 123,
  });
  assert.ok(!/[+/=]/.test(url.searchParams.get('d')), 'base64url without padding');
});

test('the sign-in page and its script are reachable before the login', () => {
  assert.equal(isOpenPath('/js/app-pair.js', LOGIN), true);
  assert.equal(isOpenPath(`${LOGIN}/app-pair`, LOGIN), true);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-pair.html'), 'utf8');
  assert.match(html, /<script src="\/js\/app-pair\.js" defer><\/script>/);
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app-pair.js'), 'utf8');
  assert.match(script, /history\.replaceState/, 'the code leaves the address at once');
  assert.match(script, /'X-Requested-With': 'XMLHttpRequest'/);
});

function listen(app) {
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

// The app's web view: one cookie jar, no redirects followed.
function webView(origin) {
  const jar = new Map();
  return async (address, { method = 'GET', body, headers = {} } = {}) => {
    const cookie = [...jar].map(([key, value]) => `${key}=${value}`).join('; ');
    const response = await fetch(`${origin}${address}`, {
      method, redirect: 'manual',
      headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a page */ }
    return { status: response.status, headers: response.headers, text, json };
  };
}

function makeEngine(clock, { appsMain = () => null } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const auth = createClientAuth(db, { sessionSecret: SECRET, ownerId: 'owner', now: () => clock.now });
  const pairing = createAppPairing({ now: () => clock.now });
  const logins = [];
  const accessLog = { loginOk: (req, s, { detail }) => logins.push(['ok', detail]), loginFailed: () => logins.push(['failed']) };
  const app = express();
  app.use(express.json());
  app.use(session({ name: 'ta.sid', secret: SECRET, resave: false, saveUninitialized: false, store: new session.MemoryStore(), cookie: { httpOnly: true, sameSite: 'strict', secure: false } }));
  app.use(createLoginGate({ loginPath: LOGIN, isAuthenticated: value => auth.authenticated(value) }));
  app.use(LOGIN, createAuthRouter({ clientAuth: () => auth, appPairing: () => pairing, accessLog: () => accessLog, phoneAppsMain: () => appsMain() }));
  app.get('/', (req, res) => (auth.authenticated(req.session) ? res.type('text').send('the page') : res.redirect(LOGIN)));
  return { app, auth, pairing, logins };
}

test('the app signs in with a code on the sign-in page: the same session cookie as a login, once', async t => {
  const clock = { now: Date.now() };
  const engine = makeEngine(clock);
  const { server, origin } = await listen(engine.app);
  t.after(() => server.close());
  const same = { origin, 'x-requested-with': 'XMLHttpRequest' };

  // No login to sign in to yet (no authenticator): refused, and the code is not used up.
  const early = engine.pairing.issue().code;
  const view = webView(origin);
  const refused = await view(`${LOGIN}/app-pair`, { method: 'POST', body: { code: early }, headers: same });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error, 'APP_PAIR_NOT_AVAILABLE');
  assert.equal(engine.pairing.size(), 1, 'a refused grant keeps the code');

  const pending = {};
  const { secret } = engine.auth.beginSetup(pending, '127.0.0.1');
  engine.auth.confirmSetup(pending, totp(secret, Math.floor(clock.now / 30000)), '127.0.0.1');

  const page = await view(`${LOGIN}/app-pair`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Signing in the T-Agent app/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await view('/')).status, 302, 'logged out before the code');

  // A cross-site post is refused by the origin rule of the login routes.
  const cross = await view(`${LOGIN}/app-pair`, { method: 'POST', body: { code: early }, headers: { origin: 'https://evil.example' } });
  assert.equal(cross.status, 403);

  const wrong = await view(`${LOGIN}/app-pair`, { method: 'POST', body: { code: 'z'.repeat(43) }, headers: same });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.error, 'APP_PAIR_CODE_INVALID');

  const ok = await view(`${LOGIN}/app-pair`, { method: 'POST', body: { code: early }, headers: same });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { success: true, redirect: '/' });
  const after = await view('/');
  assert.equal(after.status, 200);
  assert.equal(after.text, 'the page');
  assert.deepEqual(engine.logins, [['failed'], ['ok', 'Signed in by the iPhone app with a pairing code']]);

  const again = await webView(origin)(`${LOGIN}/app-pair`, { method: 'POST', body: { code: early }, headers: same });
  assert.equal(again.status, 401, 'a used code does not sign in a second web view');

  // The Android app (its user agent ends in T-AgentAndroid/<version>) signs in the same way; the login history names it.
  const android = webView(origin);
  const androidCode = engine.pairing.issue().code;
  const ua = 'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 T-AgentAndroid/2.214.0';
  const signed = await android(`${LOGIN}/app-pair`, { method: 'POST', body: { code: androidCode }, headers: { ...same, 'user-agent': ua } });
  assert.equal(signed.status, 200);
  assert.equal((await android('/')).status, 200);
  assert.deepEqual(engine.logins.at(-1), ['ok', 'Signed in by the Android app with a pairing code']);
});

test('an engine that is not the main one signs in no app: 409 with the main named, and the code is not used up', async t => {
  const clock = { now: Date.now() };
  let main = { instance_id: '22222222-2222-4222-8222-222222222222', name: 'B01', url: 'https://b01.example.com' };
  const engine = makeEngine(clock, { appsMain: () => main });
  const { server, origin } = await listen(engine.app);
  t.after(() => server.close());
  const same = { origin, 'x-requested-with': 'XMLHttpRequest' };
  const pending = {};
  const { secret } = engine.auth.beginSetup(pending, '127.0.0.1');
  engine.auth.confirmSetup(pending, totp(secret, Math.floor(clock.now / 30000)), '127.0.0.1');
  const code = engine.pairing.issue().code;
  const view = webView(origin);
  const refused = await view(`${LOGIN}/app-pair`, { method: 'POST', body: { code }, headers: same });
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.json, {
    error: 'APP_MAIN_ENGINE_ONLY', message: 'The T-Agent app works only with B01, the main engine.',
    main: { instance_id: '22222222-2222-4222-8222-222222222222', name: 'B01', url: 'https://b01.example.com' },
  });
  assert.equal(engine.pairing.size(), 1, 'the code is not used up');
  assert.equal((await view('/')).status, 302, 'not signed in');
  assert.deepEqual(engine.logins, []);
  // The mark moves here (or goes): the same code signs in.
  main = null;
  const ok = await view(`${LOGIN}/app-pair`, { method: 'POST', body: { code }, headers: same });
  assert.equal(ok.status, 200);
  assert.equal((await view('/')).status, 200);
});
