// The passkey codec shared by the login page and the Settings card (public/js/passkey-codec.js, scripts/h5-shell/passkey-codec.mjs) and the words and
// requests of the Settings card (scripts/h5-shell/passkeys.mjs). "The page" in docs/design/passkey-login.md. The real pages are
// scripts/test-h5-passkey-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const codec = require('../public/js/passkey-codec.js');

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', file)).href);
const bytes = (...values) => new Uint8Array(values).buffer;
const list = buffer => [...new Uint8Array(buffer)];

test('base64url goes both ways, with and without padding, for every byte value and lengths around the 3-byte blocks', () => {
  assert.equal(codec.fromBuffer(bytes()), '');
  assert.equal(codec.fromBuffer(bytes(0xfb, 0xff)), '-_8');
  assert.deepEqual(list(codec.toBuffer('-_8')), [0xfb, 0xff]);
  assert.deepEqual(list(codec.toBuffer('-_8=')), [0xfb, 0xff], 'padding is accepted');
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let length = 0; length <= 256; length += 1) {
    const part = all.slice(0, length);
    const text = codec.fromBuffer(part.buffer);
    assert.match(text, /^[A-Za-z0-9_-]*$/);
    assert.equal(text, Buffer.from(part).toString('base64url'));
    assert.deepEqual(list(codec.toBuffer(text)), [...part]);
  }
  // A typed array that is a window into a larger buffer: only its own bytes.
  const big = new Uint8Array([9, 1, 2, 3, 9]);
  assert.equal(codec.fromBuffer(big.subarray(1, 4)), Buffer.from([1, 2, 3]).toString('base64url'));
  assert.equal(codec.fromBuffer(new DataView(big.buffer, 1, 3)), Buffer.from([1, 2, 3]).toString('base64url'));
  // A large buffer (an attestation with a certificate) does not overflow the call stack.
  const large = Buffer.alloc(200000, 7);
  assert.equal(codec.fromBuffer(new Uint8Array(large)), large.toString('base64url'));
});

test('anything that is not base64url text or a buffer is refused', () => {
  for (const bad of [null, undefined, 12, 'a+b/', 'has space', 'abc===']) assert.throws(() => codec.toBuffer(bad), /PASSKEY_BAD_BASE64URL/, String(bad));
  for (const bad of [null, 'text', [1, 2]]) assert.throws(() => codec.fromBuffer(bad), /PASSKEY_BAD_BUFFER/);
});

test('register options: challenge, user id and excluded credential ids become buffers; the rest is kept as sent', () => {
  const sent = {
    publicKey: {
      rp: { name: 'T-Agent', id: 'app.example.com' }, user: { id: 'dXNlci0x', name: 'torin', displayName: 'Torin' }, challenge: 'Y2hhbGxlbmdl',
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      excludeCredentials: [{ id: 'AQID', type: 'public-key', transports: ['internal'] }], attestation: 'none', timeout: 60000,
    },
  };
  const options = codec.creationOptions(sent);
  assert.equal(Buffer.from(options.challenge).toString(), 'challenge');
  assert.equal(Buffer.from(options.user.id).toString(), 'user-1');
  assert.deepEqual({ name: options.user.name, displayName: options.user.displayName }, { name: 'torin', displayName: 'Torin' });
  assert.deepEqual(list(options.excludeCredentials[0].id), [1, 2, 3]);
  assert.deepEqual(options.excludeCredentials[0].transports, ['internal']);
  assert.deepEqual([options.rp, options.pubKeyCredParams, options.attestation, options.timeout], [sent.publicKey.rp, sent.publicKey.pubKeyCredParams, 'none', 60000]);
  assert.equal(sent.publicKey.challenge, 'Y2hhbGxlbmdl', 'the server answer is not changed');
  assert.equal(Buffer.from(codec.creationOptions(sent.publicKey).challenge).toString(), 'challenge', 'the inner object works too');
});

test('login options: the challenge and allowed credential ids become buffers; an empty list stays empty', () => {
  const options = codec.requestOptions({ publicKey: { challenge: 'AAEC', rpId: 'app.example.com', timeout: 60000, userVerification: 'preferred', allowCredentials: [] } });
  assert.deepEqual(list(options.challenge), [0, 1, 2]);
  assert.deepEqual(options.allowCredentials, []);
  assert.deepEqual([options.rpId, options.timeout, options.userVerification], ['app.example.com', 60000, 'preferred']);
  const some = codec.requestOptions({ challenge: 'AA', allowCredentials: [{ id: '_w' }] });
  assert.deepEqual(some.allowCredentials.map(item => [item.type, list(item.id)]), [['public-key', [0xff]]]);
});

test('a created credential and an assertion become the JSON of the verify requests', () => {
  const created = codec.creationResult({
    id: 'AQID', rawId: bytes(1, 2, 3), type: 'public-key',
    response: { clientDataJSON: new TextEncoder().encode('{"type":"webauthn.create"}').buffer, attestationObject: bytes(0xa3, 0x01), getTransports: () => ['internal', 'hybrid'] },
  });
  assert.deepEqual(created, { id: 'AQID', rawId: 'AQID', type: 'public-key', response: { clientDataJSON: Buffer.from('{"type":"webauthn.create"}').toString('base64url'), attestationObject: 'owE', transports: ['internal', 'hybrid'] } });
  const noTransports = codec.creationResult({ id: 'AA', rawId: bytes(0), response: { clientDataJSON: bytes(), attestationObject: bytes(), getTransports: () => { throw new Error('old'); } } });
  assert.equal('transports' in noTransports.response, false, 'a browser that cannot say its transports sends none');
  assert.equal(noTransports.type, 'public-key');
  const asserted = codec.assertionResult({ id: 'AQID', rawId: bytes(1, 2, 3), type: 'public-key', response: { clientDataJSON: bytes(1), authenticatorData: bytes(2), signature: bytes(3), userHandle: bytes(4) } });
  assert.deepEqual(asserted, { id: 'AQID', rawId: 'AQID', type: 'public-key', response: { clientDataJSON: 'AQ', authenticatorData: 'Ag', signature: 'Aw', userHandle: 'BA' } });
  for (const userHandle of [null, bytes()]) {
    assert.equal(codec.assertionResult({ id: 'A', rawId: bytes(0), response: { clientDataJSON: bytes(), authenticatorData: bytes(), signature: bytes(), userHandle } }).response.userHandle, null);
  }
});

test('support needs PublicKeyCredential and navigator.credentials.get and .create; the person saying no is told apart', () => {
  const credentials = { get() {}, create() {} };
  assert.equal(codec.supported({ PublicKeyCredential: function PublicKeyCredential() {}, navigator: { credentials } }), true);
  assert.equal(codec.supported({ navigator: { credentials } }), false);
  assert.equal(codec.supported({ PublicKeyCredential: function PublicKeyCredential() {}, navigator: {} }), false);
  assert.equal(codec.supported(null), false, 'Node has no window');
  assert.equal(codec.cancelled({ name: 'NotAllowedError' }), true);
  assert.equal(codec.cancelled({ name: 'AbortError' }), true);
  assert.equal(codec.cancelled({ name: 'InvalidStateError' }), false);
  assert.equal(codec.cancelled(null), false);
});

test('in a browser page the same file sets window.TAPasskey, and the shell door exports the same functions', async () => {
  const context = { atob, btoa, Uint8Array, ArrayBuffer, TextEncoder };
  context.self = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'passkey-codec.js'), 'utf8'), context);
  assert.equal(typeof context.TAPasskey.requestOptions, 'function');
  assert.equal(context.TAPasskey.fromBuffer(new context.Uint8Array([0xfb, 0xff]).buffer), '-_8');
  const door = await load('passkey-codec.mjs');
  for (const name of Object.keys(codec)) assert.equal(door[name], codec[name], name);
});

test('the Settings card: the line of a row, the name rule, and the requests in their order', async () => {
  const { passkeyLine, usedText, timeOf, nameProblem, addPasskey, listPasskeys, renamePasskey, removePasskey, PASSKEYS } = await load('passkeys.mjs');
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  const minute = 60000;
  assert.equal(usedText(null, { now }), 'Never used');
  assert.equal(usedText(now - 10000, { now }), 'Used just now');
  assert.equal(usedText(now - 5 * minute, { now }), 'Used 5 min ago');
  assert.equal(usedText(now - 3 * 60 * minute, { now }), 'Used 3 h ago');
  assert.equal(usedText(now - 2 * 1440 * minute, { now }), 'Used 2 days ago');
  assert.equal(usedText(new Date(2026, 10, 2, 9).getTime(), { now }), 'Used on 11-02');
  assert.equal(passkeyLine({ created_at: new Date(2026, 10, 30, 8).getTime(), last_used_at: null }, { now }), 'Added 11-30 · Never used');
  assert.equal(passkeyLine({ created_at: 'nonsense', last_used_at: now - 5 * minute }, { now }), 'Used 5 min ago', 'no date: only the used part');
  assert.equal(passkeyLine({ created_at: new Date(2026, 0, 5).getTime(), last_used_at: null }, { now, t: text => `<${text}>` }), '<Added 01-05> · <Never used>', 'each piece is translated');
  // Times as the server may send them: ms, seconds, ISO text, SQLite UTC text, digits in text.
  const at = Date.UTC(2026, 10, 30, 4, 5, 6);
  for (const value of [at, at / 1000, '2026-11-30T04:05:06Z', '2026-11-30 04:05:06', String(at)]) assert.equal(timeOf(value), at, String(value));
  assert.ok(Number.isNaN(timeOf('')) && Number.isNaN(timeOf(undefined)));
  assert.equal(nameProblem('Mac'), '');
  assert.match(nameProblem('x'.repeat(61)), /at most 60/);
  assert.match(nameProblem('a\nb'), /one line/);

  const calls = [];
  const request = async (method, url, body) => {
    calls.push([method, url, body]);
    if (url.endsWith('/register/options')) return { publicKey: { challenge: 'AQ', user: { id: 'Ag', name: 'u', displayName: 'U' }, excludeCredentials: [{ id: 'Aw', type: 'public-key' }] } };
    return { ok: true };
  };
  let given = null;
  const credentials = { create: async options => { given = options; return { id: 'BA', rawId: bytes(4), type: 'public-key', response: { clientDataJSON: bytes(5), attestationObject: bytes(6) } }; } };
  await addPasskey(request, credentials, 'Phone');
  assert.deepEqual(list(given.publicKey.challenge), [1]);
  assert.deepEqual(list(given.publicKey.excludeCredentials[0].id), [3]);
  assert.deepEqual(calls, [
    ['POST', `${PASSKEYS}/register/options`, {}],
    ['POST', `${PASSKEYS}/register/verify`, { credential: { id: 'BA', rawId: 'BA', type: 'public-key', response: { clientDataJSON: 'BQ', attestationObject: 'Bg' } }, name: 'Phone' }],
  ]);
  calls.length = 0;
  await assert.rejects(addPasskey(request, { create: async () => null }), error => error.name === 'NotAllowedError');
  assert.equal(calls.length, 1, 'nothing is verified when the browser gave no credential');
  calls.length = 0;
  await listPasskeys(request);
  await renamePasskey(request, 'a/b', 'New');
  await removePasskey(request, 'a/b');
  assert.deepEqual(calls, [['GET', '/auth/passkeys', undefined], ['PATCH', '/auth/passkeys/a%2Fb', { name: 'New' }], ['DELETE', '/auth/passkeys/a%2Fb', undefined]]);
});

test('the error codes of the passkey routes in words; the server reason of PASSKEY_UNAVAILABLE; PASSKEY_NO_LOGIN hides the card', async () => {
  const { passkeyErrorText, noLogin } = await load('passkeys.mjs');
  const failed = (code, data = {}) => Object.assign(new Error(code), { data: { error: code, ...data } });
  assert.equal(passkeyErrorText(failed('PASSKEY_LIMIT')), 'There are already 10 passkeys. Remove one first.');
  assert.equal(passkeyErrorText(failed('PASSKEY_UNAVAILABLE', { reason: 'Passkeys need the https address of this computer' })), 'Passkeys need the https address of this computer');
  assert.equal(passkeyErrorText(failed('PASSKEY_UNAVAILABLE')), 'Passkeys cannot be used at this address.');
  for (const code of ['PASSKEY_INVALID', 'PASSKEY_EXISTS', 'PASSKEY_NOT_FOUND', 'PASSKEY_NAME_INVALID']) assert.ok(passkeyErrorText(failed(code)), code);
  assert.equal(passkeyErrorText(failed('AUTH_REQUIRED')), '');
  assert.equal(passkeyErrorText(null), '');
  assert.equal(noLogin(failed('PASSKEY_NO_LOGIN')), true);
  assert.equal(noLogin(failed('PASSKEY_LIMIT')), false);
});
