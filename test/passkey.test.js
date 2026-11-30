// Passkey login ("Passkey login" in docs/design/passkey-login.md): lib/webauthn.js, services/passkeys.js and the passkey routes of routes/auth.js,
// driven by a software authenticator written here (P-256, RSA and Ed25519 keys; authenticator data, client data and the attestation object built
// and signed as a browser and its authenticator would). Real HTTP with a Host header (the RP ID is the page's host name), a cookie jar per browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-passkey-test-'));
const express = require('express');
const session = require('express-session');
const Database = require('better-sqlite3');
const { createClientAuth, totp } = require('../services/client-auth');
const { createPasskeys, nameFromUserAgent, cleanName, MAX_PASSKEYS } = require('../services/passkeys');
const { createAccessLog } = require('../services/access-log');
const { createSignInHandover, CAPABILITY: HANDOVER } = require('../services/sign-in-handover');
const { createSignInHandoverRouter, createEngineSignInHandoverRouter } = require('../routes/sign-in-handover');
const { createAuthRouter } = require('../routes/auth');
const { createLoginGate } = require('../lib/login-gate');
const clientOrigin = require('../middleware/client-origin');
const { request } = require('../services/remote-client');
const webauthn = require('../lib/webauthn');

const SECRET = 'passkey-test-session-secret-0123456789-abcdefgh';
const LOGIN = '/hidden/door';
const HOST = 'tagent.example.com';
const ORIGIN = `https://${HOST}`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const sha = value => crypto.createHash('sha256').update(value).digest();
const b64 = buffer => Buffer.from(buffer).toString('base64url');

// ---- A CBOR encoder (the authenticator's side) ----
function cborHead(major, length) {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) { const out = Buffer.alloc(3); out[0] = (major << 5) | 25; out.writeUInt16BE(length, 1); return out; }
  const out = Buffer.alloc(5); out[0] = (major << 5) | 26; out.writeUInt32BE(length, 1); return out;
}
function cbor(value) {
  if (typeof value === 'number') return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  if (typeof value === 'string') { const bytes = Buffer.from(value, 'utf8'); return Buffer.concat([cborHead(3, bytes.length), bytes]); }
  if (Array.isArray(value)) return Buffer.concat([cborHead(4, value.length), ...value.map(cbor)]);
  if (value instanceof Map) return Buffer.concat([cborHead(5, value.size), ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item)])]);
  if (value === true) return Buffer.from([0xf5]);
  if (value === false) return Buffer.from([0xf4]);
  if (value === null) return Buffer.from([0xf6]);
  throw new Error('cannot encode');
}

// ---- A software authenticator ----
function authenticator(alg = -7, { counter = 0 } = {}) {
  let keys;
  let cose;
  if (alg === -7) {
    keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = keys.publicKey.export({ format: 'jwk' });
    cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
  } else if (alg === -257) {
    keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = keys.publicKey.export({ format: 'jwk' });
    cose = new Map([[1, 3], [3, -257], [-1, Buffer.from(jwk.n, 'base64url')], [-2, Buffer.from(jwk.e, 'base64url')]]);
  } else {
    keys = crypto.generateKeyPairSync('ed25519');
    const jwk = keys.publicKey.export({ format: 'jwk' });
    cose = new Map([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x, 'base64url')]]);
  }
  const credentialId = crypto.randomBytes(16);
  const device = { alg, credentialId, id: b64(credentialId), counter, userHandle: null };
  const flagsOf = ({ up = true, uv = true, at = false, bs = false }) => (up ? 1 : 0) | (uv ? 4 : 0) | (bs ? 0x18 : 0) | (at ? 0x40 : 0);
  const authData = (rpId, flags, count, attested) => {
    const head = Buffer.alloc(37);
    sha(rpId).copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(count, 33);
    if (!attested) return head;
    const length = Buffer.alloc(2); length.writeUInt16BE(credentialId.length);
    return Buffer.concat([head, Buffer.alloc(16), length, credentialId, cbor(cose)]);
  };
  const clientData = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  device.create = (publicKey, { origin = ORIGIN, rpId = publicKey.rp.id, type = 'webauthn.create', challenge = publicKey.challenge, uv = true, up = true, id } = {}) => {
    device.userHandle = publicKey.user.id;
    const data = authData(rpId, flagsOf({ up, uv, at: true, bs: true }), device.counter, true);
    const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', data]]));
    return {
      id: id || device.id, rawId: id || device.id, type: 'public-key',
      response: { clientDataJSON: b64(clientData(type, challenge, origin)), attestationObject: b64(attestationObject), transports: ['internal', 'hybrid', 'bogus'] },
    };
  };
  device.get = (publicKey, { origin = ORIGIN, rpId = publicKey.rpId, challenge = publicKey.challenge, uv = true, up = true, tamper = false, count } = {}) => {
    device.counter = count === undefined ? (device.counter ? device.counter + 1 : 0) : count;
    const data = authData(rpId, flagsOf({ up, uv }), device.counter, false);
    const client = clientData('webauthn.get', challenge, origin);
    const signed = Buffer.concat([data, sha(client)]);
    let signature = alg === -8 ? crypto.sign(null, signed, keys.privateKey) : crypto.sign('sha256', signed, keys.privateKey);
    if (tamper) { signature = Buffer.from(signature); signature[signature.length - 1] ^= 1; }
    return {
      id: device.id, rawId: device.id, type: 'public-key',
      response: { clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(signature), userHandle: device.userHandle },
    };
  };
  return device;
}

// ---- An engine: database, client auth, access log, passkeys, hand-over and the real routes, behind one trusted proxy hop ----
function makeEngine(instance, name, clock) {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  db.exec('CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expired INTEGER NOT NULL)');
  const auth = createClientAuth(db, { sessionSecret: SECRET, ownerId: 'owner', now: () => clock.now });
  const warnings = [];
  const passkeys = createPasskeys(db, { ownerId: 'owner', now: () => clock.now, log: { warn: line => warnings.push(line) } });
  const accessLog = createAccessLog({ db, now: () => clock.now, mode: () => auth.accessMode() });
  const engine = { instance, name, db, auth, passkeys, accessLog, warnings, link: null, logs: [] };
  const serviceLinks = {
    peers: () => (engine.link ? [{ id: engine.link.id, name: engine.link.peerName, online: true, remoteServerId: 1, instanceId: engine.link.peerInstance, baseUrl: engine.link.peerBase, token: engine.link.peerToken }] : []),
    linkForServer: id => (engine.link && id === 1 ? { id: engine.link.id, role: engine.link.role, owner_id: 'owner', peer_instance_id: engine.link.peerInstance, issued_token_id: 1, revoked: false, peer_url: null } : null),
    linkForToken: id => (engine.link && id === 1 ? { id: engine.link.id, revoked: false } : null),
    noteUnauthorized() {},
  };
  engine.handover = createSignInHandover({
    db, serviceLinks, request, clientAuth: auth, owner: () => 'owner', now: () => clock.now,
    identity: () => ({ instance_id: instance, name }), ownAddresses: () => [],
    log: { log: line => engine.logs.push(line), warn: () => {}, error: () => {} },
  });
  const store = new session.MemoryStore();
  engine.store = store;
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(session({ name: 'ta.sid', secret: SECRET, resave: false, saveUninitialized: false, store, cookie: { httpOnly: true, sameSite: 'strict', secure: false } }));
  const requireEngineAuth = () => (req, res, next) => {
    const given = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const row = db.prepare('SELECT id FROM engine_access_tokens WHERE token_hash = ? AND revoked_at IS NULL').get(sha(given).toString('hex'));
    if (!row) return res.status(401).json({ error: 'ENGINE_TOKEN_INVALID' });
    req.engineAuth = { tokenId: row.id };
    next();
  };
  app.get('/v1/info', requireEngineAuth(), (req, res) => res.json({ capabilities: [HANDOVER] }));
  app.use('/v1/sign-in-handover', createEngineSignInHandoverRouter({ service: () => engine.handover, serviceLinks, requireEngineAuth }));
  app.use(createLoginGate({ loginPath: LOGIN, isAuthenticated: value => auth.authenticated(value) }));
  app.use('/api', clientOrigin, (req, res, next) => {
    if (!auth.authenticated(req.session)) return res.status(401).json({ error: 'AUTH_REQUIRED' });
    req.session.user = { login: 'owner' };
    next();
  });
  app.use('/api/sign-in-handover', createSignInHandoverRouter({ service: () => engine.handover }));
  app.get('/api/whoami', (req, res) => res.json({ clientAuth: req.session.clientAuth, access: req.session.access || null }));
  const router = createAuthRouter({ clientAuth: () => auth, handover: () => engine.handover, accessLog: () => accessLog, passkeys: () => passkeys, engineName: () => name });
  app.use('/auth', router);
  app.use(LOGIN, router);
  app.get('/', (req, res) => res.type('text').send(`page of ${name}`));
  engine.app = app;
  return engine;
}

function listen(app) {
  return new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })); });
}

// A browser on one address: `host` is the Host it sends, `proto` what the trusted proxy says (https by default). One cookie jar.
function browser(port, { host = HOST, proto = 'https', userAgent = IPHONE, device = 'devicepasskey1' } = {}) {
  const jar = new Map();
  const origin = `${proto}://${host}`;
  return {
    jar, origin,
    go(method, route, body, headers = {}) {
      return new Promise((resolve, reject) => {
        const cookie = [...jar].map(([key, value]) => `${key}=${value}`).join('; ');
        const req = http.request({
          host: '127.0.0.1', port, method, path: route,
          headers: {
            Host: host, 'user-agent': userAgent, 'x-ta-device': device, origin, ...(proto === 'https' ? { 'x-forwarded-proto': 'https' } : {}),
            ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers,
          },
        }, res => {
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            for (const line of [].concat(res.headers['set-cookie'] || [])) {
              const [pair] = line.split(';');
              const at = pair.indexOf('=');
              jar.set(pair.slice(0, at), pair.slice(at + 1));
            }
            const text = Buffer.concat(chunks).toString();
            let json = null;
            try { json = JSON.parse(text); } catch { /* a page */ }
            resolve({ status: res.statusCode, headers: res.headers, text, json });
          });
        });
        req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
    },
  };
}

function bind(engine, clock) {
  const pending = {};
  const { secret } = engine.auth.beginSetup(pending, '127.0.0.1');
  engine.auth.confirmSetup(pending, totp(secret, Math.floor(clock.now / 30000)), '127.0.0.1');
  return secret;
}
// The next 30-second step's code (each code works once).
function nextCode(secret, clock) { clock.now += 30_000; return totp(secret, Math.floor(clock.now / 30000)); }

async function setup(t) {
  const clock = { now: Date.UTC(2026, 10, 30, 8) };
  const engine = makeEngine('inst-a', 'T01', clock);
  const { server, port } = await listen(engine.app);
  t.after(() => server.close());
  const secret = bind(engine, clock);
  const person = browser(port);
  const login = await person.go('POST', `${LOGIN}/login`, { code: nextCode(secret, clock) });
  assert.equal(login.status, 200, login.text);
  return { clock, engine, port, secret, person };
}
async function addPasskey(person, device, extra = {}, body = {}) {
  const options = await person.go('POST', '/auth/passkeys/register/options', {});
  assert.equal(options.status, 200, options.text);
  return person.go('POST', '/auth/passkeys/register/verify', { credential: device.create(options.json.publicKey, extra), ...body });
}
async function passkeyLogin(someone, device, extra = {}, body = {}) {
  const options = await someone.go('POST', `${LOGIN}/passkey/login/options`, {});
  assert.equal(options.status, 200, options.text);
  return someone.go('POST', `${LOGIN}/passkey/login/verify`, { credential: device.get(options.json.publicKey, extra), ...body });
}

// ---- Pieces ----
test('the CBOR decoder reads what authenticators send and refuses what they do not', () => {
  const value = webauthn.decodeCbor(cbor(new Map([[1, 2], [-3, Buffer.from('ab')], ['fmt', 'none'], ['list', [0, 23, 24, 255, 256, 65536, -1, -500]], ['ok', true]]))).value;
  assert.equal(value.get(1), 2);
  assert.deepEqual(value.get(-3), Buffer.from('ab'));
  assert.equal(value.get('fmt'), 'none');
  assert.deepEqual(value.get('list'), [0, 23, 24, 255, 256, 65536, -1, -500]);
  assert.equal(value.get('ok'), true);
  assert.throws(() => webauthn.decodeCbor(Buffer.from([0x5f])), /PASSKEY_INVALID/); // indefinite length
  assert.throws(() => webauthn.decodeCbor(Buffer.from([0x45, 1, 2])), /PASSKEY_INVALID/); // truncated
  let deep = Buffer.from([0x01]);
  for (let index = 0; index < 40; index += 1) deep = Buffer.concat([Buffer.from([0x81]), deep]);
  assert.throws(() => webauthn.decodeCbor(deep), /PASSKEY_INVALID/);
});

test('the RP ID is the page\'s host name; an IP address or plain http (except localhost) is refused', () => {
  const req = (protocol, host) => ({ protocol, get: name => (name === 'host' ? host : undefined) });
  assert.deepEqual(webauthn.originContext(req('https', 'tagent.example.com')), { usable: true, origin: 'https://tagent.example.com', rpId: 'tagent.example.com' });
  assert.deepEqual(webauthn.originContext(req('https', 'Tagent.Example.com:443')), { usable: true, origin: 'https://tagent.example.com', rpId: 'tagent.example.com' });
  assert.deepEqual(webauthn.originContext(req('https', 'tagent.example.com:8443')), { usable: true, origin: 'https://tagent.example.com:8443', rpId: 'tagent.example.com' });
  assert.deepEqual(webauthn.originContext(req('http', 'localhost:3000')), { usable: true, origin: 'http://localhost:3000', rpId: 'localhost' });
  for (const [protocol, host] of [['http', 'tagent.example.com'], ['https', '192.168.1.5'], ['http', '127.0.0.1:3000'], ['https', '[::1]:3000'], ['https', '']]) {
    assert.deepEqual(webauthn.originContext(req(protocol, host)), { usable: false, reason: 'Passkeys need the https address of this computer' }, `${protocol}://${host}`);
  }
});

test('a new passkey is named after the browser, and a name is one line of at most 60 characters', () => {
  assert.equal(nameFromUserAgent(IPHONE), 'iPhone Safari');
  assert.equal(nameFromUserAgent(MAC_CHROME), 'Mac Chrome');
  assert.equal(nameFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), 'Windows Edge');
  assert.equal(nameFromUserAgent('Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0'), 'Android Firefox');
  assert.equal(nameFromUserAgent(''), 'Passkey');
  assert.equal(cleanName('  Work key '), 'Work key');
  assert.equal(cleanName('x'.repeat(60)), 'x'.repeat(60));
  for (const bad of ['', '   ', 'x'.repeat(61), 'a\nb', 'a\u0007b', 'a b', 42, null]) assert.throws(() => cleanName(bad), /PASSKEY_NAME_INVALID/);
});

// ---- Registration ----
test('register a passkey: the options, a good credential, and every check that must refuse one', async t => {
  const { clock, engine, person } = await setup(t);
  const device = authenticator(-7);

  const options = await person.go('POST', '/auth/passkeys/register/options', {});
  assert.equal(options.status, 200, options.text);
  const { publicKey } = options.json;
  assert.deepEqual(publicKey.rp, { id: HOST, name: 'T-Agent' });
  assert.deepEqual({ name: publicKey.user.name, displayName: publicKey.user.displayName }, { name: 'T01', displayName: 'T-Agent (T01)' });
  assert.equal(Buffer.from(publicKey.user.id, 'base64url').length, 16);
  assert.equal(Buffer.from(publicKey.challenge, 'base64url').length, 32);
  assert.deepEqual(publicKey.pubKeyCredParams.map(param => param.alg), [-7, -8, -257]);
  assert.deepEqual(publicKey.authenticatorSelection, { residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
  assert.deepEqual(publicKey.excludeCredentials, []);
  assert.equal(publicKey.attestation, 'none');
  assert.equal(publicKey.timeout, 300000);
  const credential = device.create(publicKey);
  const added = await person.go('POST', '/auth/passkeys/register/verify', { credential });
  assert.equal(added.status, 200, added.text);
  assert.equal(added.json.passkey.id, device.id);
  assert.equal(added.json.passkey.name, 'iPhone Safari');
  assert.equal(added.json.passkey.backed_up, true);
  assert.equal(added.json.passkey.last_used_at, null);
  assert.equal(added.json.passkey.created_at, new Date(clock.now).toISOString());
  assert.deepEqual(JSON.parse(engine.db.prepare('SELECT transports FROM client_passkeys').get().transports), ['internal', 'hybrid']);

  // The same challenge cannot be used again (single use), and the same credential is not added twice.
  const replay = await person.go('POST', '/auth/passkeys/register/verify', { credential });
  assert.deepEqual([replay.status, replay.json.error], [400, 'PASSKEY_INVALID']);
  const again = await addPasskey(person, device);
  assert.deepEqual([again.status, again.json.error], [409, 'PASSKEY_EXISTS']);
  // Now excluded.
  const next = await person.go('POST', '/auth/passkeys/register/options', {});
  assert.deepEqual(next.json.publicKey.excludeCredentials, [{ type: 'public-key', id: device.id, transports: ['internal', 'hybrid'] }]);

  const refused = async (extra, label) => {
    const result = await addPasskey(person, authenticator(-7), extra);
    assert.deepEqual([result.status, result.json.error], [400, 'PASSKEY_INVALID'], label);
  };
  await refused({ origin: 'https://evil.example' }, 'wrong origin');
  await refused({ origin: `http://${HOST}` }, 'http origin');
  await refused({ rpId: 'evil.example' }, 'wrong rp id');
  await refused({ uv: false }, 'no user verification');
  await refused({ up: false }, 'no user presence');
  await refused({ type: 'webauthn.get' }, 'wrong type');
  await refused({ challenge: crypto.randomBytes(32).toString('base64url') }, 'other challenge');
  await refused({ id: b64(crypto.randomBytes(16)) }, 'credential id that is not the attested one');
  // Expired: the challenge lives 5 minutes.
  const late = await person.go('POST', '/auth/passkeys/register/options', {});
  clock.now += 5 * 60 * 1000 + 1;
  const expired = await person.go('POST', '/auth/passkeys/register/verify', { credential: authenticator(-7).create(late.json.publicKey) });
  assert.deepEqual([expired.status, expired.json.error], [400, 'PASSKEY_INVALID']);
  // Without options at all, or garbage.
  const none = await person.go('POST', '/auth/passkeys/register/verify', { credential: { id: 'x' } });
  assert.deepEqual([none.status, none.json.error], [400, 'PASSKEY_INVALID']);
  // A bad name is refused before anything is stored.
  const badName = await addPasskey(person, authenticator(-7), {}, { name: 'two\nlines' });
  assert.deepEqual([badName.status, badName.json.error], [400, 'PASSKEY_NAME_INVALID']);
  assert.equal(engine.passkeys.list().length, 1);
  // Still logged in after all those refusals.
  assert.equal((await person.go('GET', '/api/whoami')).status, 200);
});

test('RS256 and EdDSA keys register and log in too; at most 10 passkeys', async t => {
  const { person, port } = await setup(t);
  const rsa = authenticator(-257);
  const ed = authenticator(-8);
  assert.equal((await addPasskey(person, rsa, {}, { name: 'Security key' })).json.passkey.name, 'Security key');
  assert.equal((await addPasskey(person, ed, {}, { name: 'Ed key' })).json.passkey.name, 'Ed key');
  for (const device of [rsa, ed]) {
    const someone = browser(port);
    const result = await passkeyLogin(someone, device);
    assert.equal(result.status, 200, result.text);
    assert.equal((await someone.go('GET', '/api/whoami')).status, 200);
  }
  for (let index = 2; index < MAX_PASSKEYS; index += 1) assert.equal((await addPasskey(person, authenticator(-7))).status, 200);
  const full = await person.go('POST', '/auth/passkeys/register/options', {});
  assert.deepEqual([full.status, full.json.error], [409, 'PASSKEY_LIMIT']);
  assert.equal((await person.go('GET', '/auth/passkeys')).json.passkeys.length, MAX_PASSKEYS);
});

// ---- Login ----
test('a discoverable passkey logs in with exactly the session of a code login; the checks of an assertion', async t => {
  const { clock, engine, port, person, secret } = await setup(t);
  const device = authenticator(-7, { counter: 5 });
  assert.equal((await addPasskey(person, device)).status, 200);

  const stranger = browser(port, { userAgent: MAC_CHROME, device: 'devicepasskey2' });
  const status = await stranger.go('GET', `${LOGIN}/status`);
  assert.deepEqual(status.json.passkeys, { count: 1, usable: true });
  assert.ok(!JSON.stringify(status.json).includes(device.id), 'the status before a login names no passkey');
  assert.equal((await stranger.go('GET', '/api/whoami')).status, 404); // logged out: the gate

  const options = await stranger.go('POST', `${LOGIN}/passkey/login/options`, {});
  assert.equal(options.status, 200);
  assert.deepEqual(Object.keys(options.json.publicKey).sort(), ['allowCredentials', 'challenge', 'rpId', 'timeout', 'userVerification']);
  assert.deepEqual(options.json.publicKey.allowCredentials, []);
  assert.equal(options.json.publicKey.rpId, HOST);
  assert.equal(options.json.publicKey.userVerification, 'required');
  const before = stranger.jar.get('ta.sid');
  const login = await stranger.go('POST', `${LOGIN}/passkey/login/verify`, { credential: device.get(options.json.publicKey), return_to: '/h5' });
  assert.equal(login.status, 200, login.text);
  assert.deepEqual(login.json, { success: true, redirect: '/h5' });
  assert.notEqual(stranger.jar.get('ta.sid'), before, 'the session is regenerated');
  const mine = (await stranger.go('GET', '/api/whoami')).json;
  // The same grant as a code login: owner, the authenticator's version, a recent verification, 30 days.
  const code = browser(port, { device: 'devicepasskey3' });
  assert.equal((await code.go('POST', `${LOGIN}/login`, { code: nextCode(secret, clock) })).status, 200);
  const theirs = (await code.go('GET', '/api/whoami')).json;
  assert.deepEqual(Object.keys(mine.clientAuth).sort(), Object.keys(theirs.clientAuth).sort());
  assert.equal(mine.clientAuth.version, theirs.clientAuth.version);
  assert.equal(mine.clientAuth.recovery, false);
  assert.ok(mine.clientAuth.authenticatedAt > 0);
  assert.equal(mine.clientAuth.expiresAt - mine.clientAuth.authenticatedAt, 30 * 24 * 60 * 60 * 1000);
  assert.equal(mine.access.deviceId, 'devicepasskey2', 'bound to its device as a code login is');
  // The access log shows the passkey login; the stored counter and the last use moved.
  const events = engine.accessLog.events({}).events;
  assert.ok(events.some(event => event.kind === 'login_ok' && event.detail === 'With a passkey' && event.device_id === 'devicepasskey2'));
  const row = engine.db.prepare('SELECT sign_count, last_used_at FROM client_passkeys').get();
  assert.equal(row.sign_count, 6);
  assert.ok(row.last_used_at > 0);

  const refused = async (extra, label, prepare) => {
    const someone = browser(port, { device: 'devicepasskey4' });
    const options = await someone.go('POST', `${LOGIN}/passkey/login/options`, {});
    const credential = prepare ? prepare(device.get(options.json.publicKey, extra)) : device.get(options.json.publicKey, extra);
    const result = await someone.go('POST', `${LOGIN}/passkey/login/verify`, { credential });
    assert.deepEqual([result.status, result.json.error], [401, 'PASSKEY_INVALID'], label);
    assert.equal((await someone.go('GET', '/api/whoami')).status, 404, label);
    return { someone, options, credential };
  };
  await refused({ tamper: true }, 'bad signature');
  await refused({ origin: 'https://evil.example' }, 'wrong origin');
  await refused({ rpId: 'evil.example' }, 'wrong rp id');
  await refused({ uv: false }, 'no user verification');
  await refused({}, 'unknown credential', credential => ({ ...credential, id: b64(crypto.randomBytes(16)), rawId: undefined }));
  await refused({}, 'another user handle', credential => ({ ...credential, response: { ...credential.response, userHandle: b64(crypto.randomBytes(16)) } }));
  // A successful login clears this address's failures (they would add up to the limit otherwise).
  assert.equal((await passkeyLogin(browser(port), device)).status, 200);
  // The counter went back: refused, and a warning without the challenge or the credential.
  const rolled = await refused({ count: 3 }, 'counter went back');
  assert.equal(engine.warnings.length, 1);
  assert.match(engine.warnings[0], /did not increase/);
  for (const secretPart of [rolled.options.json.publicKey.challenge, rolled.credential.response.signature, device.id]) assert.ok(!engine.warnings[0].includes(secretPart));
  device.counter = 100; // the real authenticator goes on from where it was
  // Replayed: the challenge of a used assertion is gone.
  const someone = browser(port);
  const fresh = await someone.go('POST', `${LOGIN}/passkey/login/options`, {});
  const assertion = device.get(fresh.json.publicKey);
  assert.equal((await someone.go('POST', `${LOGIN}/passkey/login/verify`, { credential: assertion })).status, 200);
  const thief = browser(port);
  const replay = await thief.go('POST', `${LOGIN}/passkey/login/verify`, { credential: assertion });
  assert.deepEqual([replay.status, replay.json.error], [401, 'PASSKEY_INVALID']);
  // Expired challenge.
  const late = browser(port);
  const lateOptions = await late.go('POST', `${LOGIN}/passkey/login/options`, {});
  clock.now += 5 * 60 * 1000 + 1;
  const expired = await late.go('POST', `${LOGIN}/passkey/login/verify`, { credential: device.get(lateOptions.json.publicKey) });
  assert.deepEqual([expired.status, expired.json.error], [401, 'PASSKEY_INVALID']);
  // An authenticator whose counter stays 0 (many synced passkeys) is accepted every time.
  const zero = authenticator(-7);
  assert.equal((await addPasskey(person, zero)).status, 200);
  for (let index = 0; index < 2; index += 1) assert.equal((await passkeyLogin(browser(port), zero)).status, 200);
});

test('passkey and code failures share one limit: 10 from an address, then 429 for both', async t => {
  const { clock, port, person, secret } = await setup(t);
  const device = authenticator(-7);
  assert.equal((await addPasskey(person, device)).status, 200);
  const someone = browser(port, { device: 'devicepasskey5' });
  for (let index = 0; index < 5; index += 1) assert.equal((await someone.go('POST', `${LOGIN}/login`, { code: '000000' })).status, 401);
  for (let index = 0; index < 5; index += 1) assert.equal((await passkeyLogin(someone, device, { tamper: true })).status, 401);
  const limited = await passkeyLogin(someone, device);
  assert.deepEqual([limited.status, limited.json.error], [429, 'AUTH_RATE_LIMITED']);
  assert.equal(limited.headers['retry-after'], '900');
  assert.equal((await someone.go('POST', `${LOGIN}/login`, { code: nextCode(secret, clock) })).status, 429);
  clock.now += 15 * 60 * 1000;
  assert.equal((await passkeyLogin(someone, device)).status, 200);
});

// ---- Managing ----
test('list, rename and remove need a logged-in session; local access mode answers 409; an unusable address says why', async t => {
  const { engine, port, person } = await setup(t);
  const device = authenticator(-7);
  assert.equal((await addPasskey(person, device)).status, 200);

  const list = await person.go('GET', '/auth/passkeys');
  assert.equal(list.status, 200);
  assert.equal(list.json.usable, true);
  assert.equal(list.json.rp_id, HOST);
  assert.deepEqual(Object.keys(list.json.passkeys[0]).sort(), ['backed_up', 'created_at', 'id', 'last_used_at', 'name', 'rp_id']);
  const renamed = await person.go('PATCH', `/auth/passkeys/${device.id}`, { name: 'My iPhone' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.passkeys[0].name, 'My iPhone');
  assert.equal((await person.go('PATCH', `/auth/passkeys/${device.id}`, { name: 'x'.repeat(61) })).json.error, 'PASSKEY_NAME_INVALID');
  assert.equal((await person.go('PATCH', '/auth/passkeys/nope', { name: 'A' })).status, 404);
  assert.equal((await person.go('DELETE', '/auth/passkeys/nope')).status, 404);

  // Logged out: refused (the gate hides /auth; the login path answers 401).
  const stranger = browser(port);
  assert.equal((await stranger.go('GET', '/auth/passkeys')).status, 404);
  for (const [method, route, body] of [['GET', `${LOGIN}/passkeys`], ['POST', `${LOGIN}/passkeys/register/options`, {}], ['POST', `${LOGIN}/passkeys/register/verify`, {}],
    ['PATCH', `${LOGIN}/passkeys/${device.id}`, { name: 'Mine now' }], ['DELETE', `${LOGIN}/passkeys/${device.id}`]]) {
    const result = await stranger.go(method, route, body);
    assert.deepEqual([result.status, result.json && result.json.error], [401, 'AUTH_REQUIRED'], `${method} ${route}`);
  }
  // A cross-site request is refused before anything (the auth router's origin rule).
  assert.equal((await person.go('DELETE', `/auth/passkeys/${device.id}`, null, { origin: 'https://evil.example' })).status, 403);

  // An address that cannot use passkeys (plain http on an IP address): the status says so, the login options refuse, the list gives the reason.
  const lan = browser(port, { host: '192.168.1.5:3000', proto: 'http' });
  assert.deepEqual((await lan.go('GET', `${LOGIN}/status`)).json.passkeys, { count: 0, usable: false });
  const unusable = await lan.go('POST', `${LOGIN}/passkey/login/options`, {});
  assert.deepEqual(unusable.json, { error: 'PASSKEY_UNAVAILABLE', reason: 'Passkeys need the https address of this computer' });
  assert.equal(unusable.status, 400);
  // Another host name of the same engine has no passkeys of its own.
  const other = browser(port, { host: 'other.example.com' });
  assert.deepEqual((await other.go('GET', `${LOGIN}/status`)).json.passkeys, { count: 0, usable: true });
  assert.deepEqual((await other.go('POST', `${LOGIN}/passkey/login/options`, {})).json, { error: 'PASSKEY_UNAVAILABLE' });

  const removed = await person.go('DELETE', `/auth/passkeys/${device.id}`);
  assert.deepEqual([removed.status, removed.json.passkeys], [200, []]);
  assert.equal((await person.go('POST', `${LOGIN}/passkey/login/options`, {})).json.error, 'PASSKEY_UNAVAILABLE');

  // Local access mode has no login: every passkey route answers 409 and the status offers none.
  engine.auth.setAccessMode('local');
  assert.deepEqual((await stranger.go('GET', `${LOGIN}/status`)).json.passkeys, { count: 0, usable: false });
  for (const [method, route] of [['POST', `${LOGIN}/passkey/login/options`], ['POST', `${LOGIN}/passkey/login/verify`], ['GET', `${LOGIN}/passkeys`], ['POST', `${LOGIN}/passkeys/register/options`]]) {
    const result = await stranger.go(method, route, method === 'POST' ? {} : undefined);
    assert.deepEqual([result.status, result.json.error], [409, 'PASSKEY_NO_LOGIN'], route);
  }
});

// ---- One login for linked engines ----
test('after a passkey login on A, A still hands the login over to a linked engine B', async t => {
  const clock = { now: Date.UTC(2026, 10, 30, 8) };
  const A = makeEngine('inst-a', 'T01', clock);
  const B = makeEngine('inst-b', 'K01', clock);
  const a = await listen(A.app);
  const b = await listen(B.app);
  t.after(() => { a.server.close(); b.server.close(); });
  const LINK = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const T_A = `tae_${crypto.randomBytes(24).toString('base64url')}`;
  const T_B = `tae_${crypto.randomBytes(24).toString('base64url')}`;
  A.db.prepare("INSERT INTO engine_access_tokens (id, token_hash, name, token_prefix, scopes) VALUES (1, ?, 'link', 'tae', '[]')").run(sha(T_A).toString('hex'));
  B.db.prepare("INSERT INTO engine_access_tokens (id, token_hash, name, token_prefix, scopes) VALUES (1, ?, 'link', 'tae', '[]')").run(sha(T_B).toString('hex'));
  A.link = { id: LINK, role: 'initiator', peerName: 'K01', peerInstance: 'inst-b', peerBase: `http://127.0.0.1:${b.port}`, peerToken: T_B };
  B.link = { id: LINK, role: 'joiner', peerName: 'T01', peerInstance: 'inst-a', peerBase: `http://127.0.0.1:${a.port}`, peerToken: T_A };
  const secretA = bind(A, clock);
  bind(B, clock);

  const owner = browser(a.port);
  assert.equal((await owner.go('POST', `${LOGIN}/login`, { code: nextCode(secretA, clock) })).status, 200);
  const device = authenticator(-7);
  assert.equal((await addPasskey(owner, device)).status, 200);

  const person = browser(a.port, { device: 'devicepasskey6' });
  assert.equal((await passkeyLogin(person, device)).status, 200);
  const nonce = crypto.randomBytes(32).toString('base64url');
  const nonceHash = crypto.createHash('sha256').update(nonce).digest('base64url');
  const issued = await person.go('POST', '/api/sign-in-handover', { target: 'inst-b', nonce_hash: nonceHash });
  assert.equal(issued.status, 201, issued.text);
  const there = browser(b.port, { host: `127.0.0.1:${b.port}`, proto: 'http' });
  const redeemed = await there.go('POST', `${LOGIN}/handover`, { token: issued.json.token, nonce, return_to: '/' });
  assert.equal(redeemed.status, 200, redeemed.text);
  assert.equal((await there.go('GET', '/')).text, 'page of K01');
});
