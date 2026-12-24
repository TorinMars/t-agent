// The debug log without Electron ("The debug log" in docs/design/browser-app-diagnostics.md): the observer of webauthn-preload.js run against a
// made-up page, what a passkey line holds and never holds, the files and their rotation, the switch (off by default, off again after 24 hours),
// which lines are written when, and that none of the debug-only lines reaches the upload queue. All values are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createDebugLogFiles } = require('../apps/browser/main/debug-log');
const { createDebugLog, LIFE_MS, PRELOAD_ID } = require('../apps/browser/main/debug-log-host');
const { createDiagnostics } = require('../apps/browser/main/diag-host');
const { fingerprint, shapeObservation, passkeyLine } = require('../apps/browser/main/webauthn-shape');
const { normalizeSettings, loadSettings, saveSettings } = require('../apps/browser/main/browser-settings');
const { PASSKEY_CHANNEL } = require('../apps/browser/main/ipc-surface');

const PRELOAD = fs.readFileSync(path.join(__dirname, '..', 'apps', 'browser', 'main', 'webauthn-preload.js'), 'utf8');
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-passkeys-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const bytes = text => new Uint8Array(Buffer.from(text));
const print = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 8);

const SECRET = Object.freeze({
  credentialId: 'made-up-credential-id-0001', otherId: 'made-up-credential-id-0002', challenge: 'made-up-challenge-bytes-32-long!',
  userHandle: 'made-up-user-handle', userName: 'someone.made.up@example.org', displayName: 'Made Up Person',
  publicKey: 'made-up-public-key-bytes', attestation: 'made-up-attestation-object', clientData: '{"type":"webauthn.create","challenge":"bWFkZS11cA"}',
  signature: 'made-up-assertion-signature', authData: 'made-up-authenticator-data',
});

// The observer as the page gets it: the preload is run with a made-up `electron`, and its function installed into a made-up page.
function page({ protocol = 'https:', own = {} } = {}) {
  const sent = [];
  const calls = [];
  const timers = [];
  const native = op => function (options) { calls.push({ op, options, self: this }); return (own[op] || (async () => null))(options); };
  class CredentialsContainer {}
  CredentialsContainer.prototype.create = native('create');
  CredentialsContainer.prototype.get = native('get');
  const credentials = new CredentialsContainer();
  const world = vm.createContext({
    navigator: { credentials }, performance, btoa, Uint8Array,
    window: { location: { protocol }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } },
  });
  const load = vm.compileFunction(PRELOAD, ['require', 'window'], { parsingContext: world });
  load(() => ({
    contextBridge: { executeInMainWorld: ({ func, args }) => vm.runInContext(`(${func})`, world)(...args) },
    ipcRenderer: { send: (channel, data) => sent.push({ channel, data }) },
  }), world.window);
  return { credentials, sent, calls, timers, native: CredentialsContainer.prototype };
}
const creation = () => ({
  publicKey: {
    rp: { id: 'example.org', name: 'Example' }, challenge: bytes(SECRET.challenge),
    user: { id: bytes(SECRET.userHandle), name: SECRET.userName, displayName: SECRET.displayName },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    excludeCredentials: [{ type: 'public-key', id: bytes(SECRET.otherId) }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred', authenticatorAttachment: 'platform' },
  },
});
const request = (ids = [SECRET.otherId, SECRET.credentialId], extra = {}) => ({
  mediation: 'optional',
  publicKey: { rpId: 'example.org', challenge: bytes(SECRET.challenge), userVerification: 'required', allowCredentials: ids.map(id => ({ type: 'public-key', id: bytes(id) })), ...extra },
});
const credential = () => ({
  id: Buffer.from(SECRET.credentialId).toString('base64url'), rawId: bytes(SECRET.credentialId).buffer, type: 'public-key', authenticatorAttachment: 'platform',
  response: {
    clientDataJSON: bytes(SECRET.clientData), attestationObject: bytes(SECRET.attestation), publicKey: bytes(SECRET.publicKey), userHandle: bytes(SECRET.userHandle),
    signature: bytes(SECRET.signature), authenticatorData: bytes(SECRET.authData),
  },
});
const eventOf = seen => { const request = shapeObservation(seen, 'https://login.example.org/a/b?token=1'); return { request, line: passkeyLine(request) }; };
const encodings = values => values.flatMap(value => {
  const raw = Buffer.from(value);
  return [value, raw.toString('base64'), raw.toString('base64').replace(/=+$/, ''), raw.toString('base64url'), raw.toString('hex'), raw.toString('hex').toUpperCase()];
});
const forbidden = () => encodings(Object.values(SECRET));

test('the preload installs into web pages only and speaks on the channel of ipc-surface.js', async () => {
  const own = page({ protocol: 'chrome-extension:' });
  assert.equal(own.credentials.get, own.native.get);
  const web = page();
  await web.credentials.get(request());
  assert.equal(web.sent[0].channel, PASSKEY_CHANNEL);
});

test('a create and a get: the shape, the fingerprints and the one-line form', async () => {
  const web = page();
  web.credentials.create = async () => credential();
  web.credentials.get = async () => credential();
  await web.credentials.create(creation());
  await web.credentials.get(request());
  const [created, used] = web.sent.map(item => eventOf({ ...item.data, ms: 310 }));
  assert.deepEqual(created.request, {
    op: 'create', page: 'https://login.example.org', rpId: 'example.org', userVerification: 'preferred', residentKey: 'required', attachment: 'platform',
    resultAttachment: 'platform', exclude: 1, algorithms: [-7, -257], requireResidentKey: true, handledBy: 'extension', outcome: 'ok', id: print(SECRET.credentialId), ms: 310,
  });
  assert.equal(created.line, `https://login.example.org create rpId=example.org exclude=1 alg=-7,-257 residentKey=required attachment=platform uv=preferred by=extension -> ok id=${print(SECRET.credentialId)} (310 ms)`);
  assert.deepEqual(used.request.allowed, [print(SECRET.otherId), print(SECRET.credentialId)]);
  assert.ok(used.request.allowed.includes(created.request.id));
  assert.equal(used.line, `https://login.example.org get rpId=example.org allow=2 [${print(SECRET.otherId)},${print(SECRET.credentialId)}] mediation=optional uv=required by=extension -> ok id=${print(SECRET.credentialId)} (310 ms)`);
});

test('no list, conditional mediation, no rpId, a long list', async () => {
  const web = page();
  await web.credentials.get({ mediation: 'conditional', publicKey: { challenge: bytes(SECRET.challenge) } });
  await web.credentials.get(request(Array.from({ length: 23 }, (_, i) => `id-${i}`)));
  const [bare, long] = web.sent.map(item => eventOf(item.data));
  assert.deepEqual([bare.request.rpId, bare.request.allow, bare.request.allowed, bare.request.mediation, bare.request.handledBy], [null, 0, [], 'conditional', 'browser']);
  assert.match(bare.line, /get rpId=\(none\) allow=0 mediation=conditional by=browser -> ok \(\d+ ms\)$/);
  assert.deepEqual([long.request.allow, long.request.allowed.length], [23, 20]);
  assert.match(long.line, /,\+3\]/);
});

test('the page and an extension get exactly what they would get without the observer', async () => {
  const result = credential();
  const error = new Error('refused');
  error.name = 'NotAllowedError';
  const web = page({ own: { get: async () => result, create: async () => { throw error; } } });
  const options = request();
  assert.equal(await web.credentials.get(options), result);
  assert.equal(web.calls[0].options, options);
  assert.equal(web.calls[0].self, web.credentials);
  await assert.rejects(web.credentials.create(creation()), thrown => thrown === error);
  // A password credential is not recorded.
  await web.credentials.get({ password: true });
  assert.deepEqual(web.sent.map(item => item.data.op), ['get', 'create']);
  assert.equal(web.credentials.get, web.credentials.get);
});

test('an extension that hands a call on to the browser\'s own is one event, by the browser', async () => {
  const web = page({ own: { get: async () => credential() } });
  const own = web.credentials.get.bind(web.credentials); // as the extensions keep it
  web.credentials.get = async options => { await null; return own(options); };
  await web.credentials.get(request());
  assert.equal(web.sent.length, 1);
  assert.deepEqual([web.sent[0].data.handledBy, web.sent[0].data.passedOn], ['browser', true]);
  assert.match(eventOf(web.sent[0].data).line, /by=extension>browser -> ok/);
  // What it saved, called directly (a reference taken before the assignment): the browser's own.
  await own(request());
  assert.deepEqual([web.sent[1].data.handledBy, web.sent[1].data.passedOn], ['browser', undefined]);
});

test('an error, and a call that never settles', async () => {
  const web = page();
  const failure = new Error(`No passkey for ${SECRET.userName} (${Buffer.from(SECRET.credentialId).toString('base64url')}). ${'x '.repeat(200)}`);
  failure.name = 'NotAllowedError';
  web.credentials.get = async () => { throw failure; };
  await assert.rejects(web.credentials.get(request()));
  const refused = eventOf(web.sent[0].data);
  assert.equal(refused.request.outcome, 'NotAllowedError');
  assert.ok(refused.request.errorMessage.length <= 120);
  assert.match(refused.request.errorMessage, /^No passkey for <email> \(<redacted>\)/);
  let finish;
  web.credentials.create = () => new Promise(resolve => { finish = resolve; });
  const waiting = web.credentials.create(creation());
  const timer = web.timers[web.timers.length - 1];
  assert.equal(timer.ms, 120000);
  timer.fn();
  finish(credential());
  await waiting;
  assert.equal(web.sent.length, 2, 'the late answer adds nothing');
  assert.equal(web.sent[1].data.outcome, 'pending');
});

// A clock of its own; appended files get its time, as they would with the real one.
function clock(start = Date.parse('2026-01-02T10:15:00.000Z')) {
  const time = { ms: start };
  const stamped = {
    ...fs,
    appendFileSync(file, ...rest) { fs.appendFileSync(file, ...rest); fs.utimesSync(file, new Date(time.ms), new Date(time.ms)); },
  };
  const timers = { setTimeout: () => null, clearTimeout: () => {}, setInterval: (fn) => { time.tick = fn; return null; }, clearInterval: () => {} };
  return { time, fs: stamped, timers, now: () => time.ms };
}
const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

test('nothing of the credential material is in a written line, in any encoding', async t => {
  const web = page();
  web.credentials.create = async () => credential();
  web.credentials.get = async () => credential();
  await web.credentials.create(creation());
  await web.credentials.get(request());
  // An error that quotes what the request holds: each value, in each encoding.
  const quoted = encodings([SECRET.userName, SECRET.displayName, SECRET.userHandle, SECRET.challenge, SECRET.otherId]);
  for (const value of quoted) {
    web.credentials.create = async () => { throw new Error(`Failed for ${value}`); };
    await assert.rejects(web.credentials.create(creation()));
  }
  // A sender that adds fields of its own, or puts values where words belong, is cut to the listed ones.
  const extra = { ...web.sent[0].data, challenge: SECRET.challenge, user: SECRET.userName, mediation: SECRET.userHandle, allowed: [SECRET.credentialId], id: SECRET.credentialId, outcome: SECRET.userName };
  const events = [...web.sent.map(item => item.data), extra].map(eventOf);
  const files = createDebugLogFiles({ fs, userData: temp(t) });
  for (const event of events) files.write('webauthn', event.line);
  const text = JSON.stringify(events) + files.tail(100).join('\n');
  for (const value of forbidden()) assert.equal(text.includes(value), false, `the log holds ${value}`);
  assert.match(text, /Failed for <redacted>/);
  assert.doesNotMatch(text, /token=1|\/a\/b/);
  // Writing scrubs once more and changes nothing of a passkey line.
  assert.ok(files.tail(100)[0].endsWith(`webauthn ${events[0].line}`));
});

test('the fingerprint is the first 8 hex characters of the SHA-256 of the id\'s bytes', () => {
  assert.equal(fingerprint(Buffer.from('abc').toString('hex')), 'ba7816bf');
  for (const bad of [null, '', 'xyz', 'abc', 'AB']) assert.equal(fingerprint(bad), null);
});

test('a line has a time and a kind, is scrubbed and cut, and the files are private', t => {
  const { time, fs: stamped, timers, now } = clock();
  const files = createDebugLogFiles({ fs: stamped, userData: temp(t), now, timers });
  files.write('main', `warn: request failed\n  at /Users/someone/app.js token=abc123def456 https://example.org/a?q=1 Bearer abcdefgh12345678`);
  files.write('page', 'x '.repeat(3000));
  assert.equal(read(files.current), '', 'buffered');
  const [first, long] = files.tail(5);
  assert.equal(first, `${new Date(time.ms).toISOString()} main warn: request failed at ~/app.js token=<redacted> https://example.org Bearer <token>`);
  assert.ok(long.length < 1050);
  assert.equal(fs.statSync(files.dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(files.current).mode & 0o777, 0o600);
});

test('a new hour, a full file and a start after a pause rotate the files', t => {
  const { time, fs: stamped, timers, now } = clock();
  const userData = temp(t);
  const make = limits => createDebugLogFiles({ fs: stamped, userData, now, timers, limits });
  let files = make();
  files.write('a', 'one');
  time.ms += 3_600_000; // the next hour, the line still buffered
  files.write('a', 'two');
  files.flush();
  assert.match(read(files.previous), / a one\n$/);
  assert.match(read(files.current), / a two\n$/);
  time.ms += 3_600_000;
  files.roll();
  assert.match(read(files.previous), / a two\n$/);
  assert.equal(read(files.current), '');
  // Full.
  files = make({ maxBytes: 100 });
  files.write('a', 'first '.repeat(8));
  files.flush();
  files.write('a', 'second '.repeat(8));
  files.flush();
  assert.match(read(files.previous), /first/);
  assert.match(read(files.current), /second/);
  assert.doesNotMatch(read(files.current), /first/);
  // A start in the next hour keeps the last one; a start hours later keeps nothing.
  time.ms += 3_600_000;
  files = make();
  files.roll();
  assert.match(read(files.previous), /second/);
  files.write('a', 'three');
  files.flush();
  time.ms += 3 * 3_600_000;
  files = make();
  assert.deepEqual(files.tail(10), []);
});

test('a failure to write is silent', t => {
  const broken = { ...fs, appendFileSync() { throw new Error('disk'); } };
  const files = createDebugLogFiles({ fs: broken, userData: temp(t) });
  files.write('a', 'b');
  assert.doesNotThrow(() => files.flush());
});

test('the switch is off by default and is stored with the other settings', t => {
  assert.deepEqual(normalizeSettings({}).debugLog, { enabled: false, since: 0 });
  assert.deepEqual(normalizeSettings({ debugLog: { enabled: 'yes', since: 'today' } }).debugLog, { enabled: false, since: 0 });
  const dir = temp(t);
  saveSettings({ fs, dir }, normalizeSettings({ debugLog: { enabled: true, since: 1234 } }));
  assert.deepEqual(loadSettings({ fs, dir }).debugLog, { enabled: true, since: 1234 });
});

function host(t, { settings = normalizeSettings({}), diagnosticsOn = true, headless = true } = {}) {
  const { time, fs: stamped, timers, now } = clock();
  const userData = temp(t);
  const registered = new Set();
  const session = Object.assign(new EventEmitter(), {
    registerPreloadScript: script => registered.add(script.id), unregisterPreloadScript: id => registered.delete(id),
    serviceWorkers: Object.assign(new EventEmitter(), { getInfoFromVersionID: () => ({ scope: `chrome-extension://${'a'.repeat(32)}/` }) }),
    getExtension: () => ({ name: 'Made Up Vault', version: '1.0' }),
  });
  const app = Object.assign(new EventEmitter(), { getVersion: () => '1.0.0' });
  const consoleRef = { warn() {}, error() {} };
  const diagnostics = createDiagnostics({ app, userData, enabled: diagnosticsOn, processRef: Object.assign(new EventEmitter(), { versions: {} }), log: consoleRef });
  diagnostics.watchSession(session);
  const listeners = {};
  const seen = { copied: '', shown: [], changed: 0, saved: [] };
  const tab = { session, mainFrame: { url: 'https://example.org/login?x=1' } };
  const log = createDebugLog({
    electron: { ipcMain: { on: (channel, fn) => { listeners[channel] = fn; } } },
    clipboard: { writeText: text => { seen.copied = text; } }, shell: { showItemInFolder: file => { seen.shown.push(file); } },
    session, userData, settings, diagnostics, fs: stamped, now, timers, consoleRef, headless,
    saveSettings: next => seen.saved.push(JSON.parse(JSON.stringify(next.debugLog))),
    changed: () => { seen.changed += 1; },
    browser: { allShells: () => [{ tabs: { ownsContents: contents => contents === tab } }] },
  });
  const contents = url => { const one = Object.assign(new EventEmitter(), { getURL: () => url }); app.emit('web-contents-created', {}, one); return one; };
  const say = (sender = tab, senderFrame = tab.mainFrame) => listeners[PASSKEY_CHANNEL]({ sender, senderFrame }, { op: 'get', handledBy: 'browser', outcome: 'ok', allow: 0, ms: 1 });
  const dir = path.join(userData, 'debug-log');
  const lines = () => { log.copy(); return seen.copied.split('\n').filter(Boolean); };
  return { time, settings, registered, session, diagnostics, log, contents, say, tab, seen, dir, lines, consoleRef };
}
const EXTENSION_URL = `chrome-extension://${'a'.repeat(32)}/popup.html`;

test('off: nothing is registered or written, and left files are removed', t => {
  const h = host(t);
  h.contents(EXTENSION_URL).emit('console-message', { level: 'info', message: 'ordinary' });
  h.say();
  assert.equal(h.registered.size, 0);
  assert.equal(h.log.copy(), 0);
  assert.equal(fs.existsSync(h.dir), false);
});

test('on: each kind of line is written, and the debug-only ones never reach the upload queue', t => {
  const h = host(t);
  const original = h.consoleRef.warn;
  h.settings.debugLog = { enabled: true, since: 0 };
  h.log.apply();
  assert.deepEqual([...h.registered], [PRELOAD_ID]);
  assert.equal(h.settings.debugLog.since, h.time.ms);
  const popup = h.contents(EXTENSION_URL);
  popup.emit('console-message', { level: 'info', message: 'popup info token=made-up-token-value' });
  popup.emit('console-message', { level: 'debug', message: 'popup debug' });
  popup.emit('console-message', { level: 'warning', message: 'popup warning' });
  h.session.serviceWorkers.emit('console-message', {}, { level: 1, message: 'worker log', versionId: 1 });
  const web = h.contents('https://example.org/account?id=5');
  web.emit('console-message', { level: 'error', message: 'page error' });
  web.emit('console-message', { level: 'info', message: 'page info' });
  h.consoleRef.warn('main %s', 'warning');
  h.say();
  h.say({ session: h.session, mainFrame: h.tab.mainFrame }); // not a tab
  h.say(h.tab, { url: 'https://example.org/frame' }); // a sub-frame
  for (let i = 0; i < 2; i += 1) h.diagnostics.record({ kind: 'main-error', source: 'main', level: 'error', message: 'recorded twice' });
  const text = h.lines().join('\n');
  assert.match(text, / ext-log Made Up Vault 1\.0 info: popup info token=<redacted>\n/);
  assert.match(text, / ext-log Made Up Vault 1\.0 debug: popup debug\n/);
  assert.match(text, / ext-log Made Up Vault 1\.0 info: worker log\n/);
  assert.match(text, / ext-console Made Up Vault 1\.0 warning: popup warning\n/);
  assert.match(text, / page https:\/\/example\.org error: page error\n/);
  assert.match(text, / main warn: main warning\n/);
  assert.match(text, / webauthn https:\/\/example\.org get rpId=\(none\) allow=0 by=browser -> ok \(1 ms\)/);
  assert.equal(text.match(/main-error main error: recorded twice/g).length, 2);
  assert.equal(text.match(/webauthn/g).length, 1);
  assert.doesNotMatch(text, /page info|made-up-token-value|id=5/);
  const waiting = h.diagnostics.recorder.waiting();
  assert.deepEqual(waiting.map(item => [item.kind, item.count]).sort(), [['ext-console', 1], ['main-error', 2]]);
  assert.doesNotMatch(JSON.stringify(waiting), /popup info|popup debug|worker log|page error|main warning|rpId/);
  // Switched off: the files go, the console is as it was, and ordinary lines are no longer looked at.
  h.settings.debugLog = { enabled: false, since: 0 };
  h.log.apply();
  assert.equal(fs.existsSync(h.dir), false);
  assert.equal(h.registered.size, 0);
  assert.equal(h.consoleRef.warn, original);
  popup.emit('console-message', { level: 'info', message: 'after' });
  assert.equal(fs.existsSync(h.dir), false);
});

test('Copy takes the last 200 lines, and Show in Finder asks for the current file, never without a window', t => {
  for (const headless of [false, true]) {
    const h = host(t, { headless });
    h.log.show();
    assert.equal(h.log.copy(), 0, 'off');
    h.settings.debugLog = { enabled: true, since: 0 };
    h.log.apply();
    for (let i = 0; i < 250; i += 1) h.consoleRef.warn(`line ${i}`);
    assert.equal(h.log.copy(), 200);
    assert.match(h.seen.copied, /line 249\n$/);
    assert.doesNotMatch(h.seen.copied, /line 49\n/);
    h.log.show();
    assert.deepEqual(h.seen.shown, headless ? [] : [h.log.path()]);
  }
});

test('the log works while nothing is sent to the engine', t => {
  const h = host(t, { diagnosticsOn: false });
  h.settings.debugLog = { enabled: true, since: 0 };
  h.log.apply();
  h.diagnostics.record({ kind: 'main-error', source: 'main', level: 'error', message: 'only here' });
  assert.match(h.lines().join('\n'), /only here/);
  assert.deepEqual(h.diagnostics.recorder.waiting(), []);
});

test('it turns itself off after 24 hours, by the timer and at a start', t => {
  const h = host(t);
  h.settings.debugLog = { enabled: true, since: 0 };
  h.log.apply();
  h.time.ms += LIFE_MS - 60_000;
  h.time.tick();
  assert.equal(h.settings.debugLog.enabled, true);
  h.time.ms += 60_000;
  h.time.tick();
  assert.deepEqual(h.settings.debugLog, { enabled: false, since: 0 });
  assert.deepEqual(h.seen.saved.at(-1), { enabled: false, since: 0 });
  assert.equal(h.seen.changed, 1);
  assert.equal(fs.existsSync(h.dir), false);
  assert.equal(h.registered.size, 0);
  const old = host(t, { settings: normalizeSettings({ debugLog: { enabled: true, since: Date.parse('2025-12-31T00:00:00Z') } }) });
  assert.deepEqual(old.settings.debugLog, { enabled: false, since: 0 });
  assert.equal(old.registered.size, 0);
});
