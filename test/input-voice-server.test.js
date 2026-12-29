'use strict';
// The speech token for the phone keyboard and for this computer's input method ("Voice input" in docs/design/input.md): a token and nothing else of the
// voice settings; the input method's route answers only a direct request of this computer with the token of this run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createSpeechRouter } = require('../routes/speech');
const { createInputRouter, HEADER } = require('../routes/input');
const { FILE_NAME, publishInputAccess, isInputToken } = require('../services/input-local');

const answer = { provider: 'tencent', url: 'wss://asr.cloud.tencent.com/asr/v2/1?signature=s', model: '16k_zh_en' };
const service = { createToken: async () => answer, getConfig: () => ({ apiKey: 'no' }), saveConfig() {}, clearConfig() {}, test() {} };
const signedIn = (req, res, next) => { req.session = { user: { login: 'me' } }; next(); };

async function serve(t, mount) {
  const app = express();
  mount(app);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { port: server.address().port, base: `http://127.0.0.1:${server.address().port}` };
}

test('the mount of the apps gives a token and no settings', async t => {
  const { base } = await serve(t, app => app.use('/api/android-app/speech', createSpeechRouter({ tokenOnly: true, service, requireAuth: signedIn })));
  const headers = { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' };
  const token = await fetch(`${base}/api/android-app/speech/token`, { method: 'POST', headers, body: '{}' });
  assert.deepEqual(await token.json(), answer);
  assert.equal(token.headers.get('cache-control'), 'no-store');
  for (const [method, route] of [['GET', 'config'], ['PUT', 'config'], ['DELETE', 'config'], ['POST', 'test']]) {
    assert.equal((await fetch(`${base}/api/android-app/speech/${route}`, { method, headers })).status, 404, `${method} ${route}`);
  }
  // A browser page of another origin cannot call it: the same-origin rule of the other /api routes.
  assert.equal((await fetch(`${base}/api/android-app/speech/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
});

test('the input method token file is private and changes every start', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-input-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  publishInputAccess({ root, port: 3000 });
  const file = path.join(root, FILE_NAME);
  const first = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(first.port, 3000);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(isInputToken(first.token));
  publishInputAccess({ root, port: 3000 });
  assert.ok(!isInputToken(first.token));
  assert.ok(!isInputToken(''));
  assert.ok(!isInputToken(undefined));
});

test('only this computer with the token of this run gets a speech token', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-input-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  publishInputAccess({ root, port: 1 });
  const { token } = JSON.parse(fs.readFileSync(path.join(root, FILE_NAME), 'utf8'));
  const { base } = await serve(t, app => app.use('/api/input', createInputRouter({ service, user: () => ({ login: 'me' }) })));
  const ask = headers => fetch(`${base}/api/input/speech-token`, { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest', ...headers } });
  const good = await ask({ [HEADER]: token });
  assert.deepEqual(await good.json(), answer);
  assert.equal((await ask({})).status, 404);
  assert.equal((await ask({ [HEADER]: 'x'.repeat(token.length) })).status, 404);
  // Through a proxy or a tunnel: forwarding headers say so.
  assert.equal((await ask({ [HEADER]: token, 'X-Forwarded-For': '203.0.113.9' })).status, 404);
  assert.equal((await fetch(`${base}/api/input/speech-token`)).status, 404, 'no other method');
});

test('server.js mounts the input route before the session and the app route behind the main-engine gate', () => {
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.ok(source.indexOf("app.use('/api/input'") < source.indexOf('app.use(sessionMiddleware)'));
  assert.ok(source.indexOf("app.use('/api/android-app/speech'") > source.indexOf('createPhoneAppsMainOnly()'));
});
