// The phone apps work only with the main engine ("Phone apps" in "Main engine" of docs/design/settings-sync.md): the one rule (`appsMain()` of
// services/main-engine.js and `apps_main` of its view), the refusal body, and the gate of the app's own routes (middleware/phone-apps-main-only.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');

const mainEngineModule = require('../services/main-engine');
const { createPhoneAppsMainOnly, appsMain, refusal, isPhoneApp } = require('../middleware/phone-apps-main-only');

const ID = { A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222', C: '33333333-3333-4333-8333-333333333333' };
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 T-AgentAndroid/2.230.0';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 T-AgentiOS/2.230.0';
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function engine({ name = 'A', sync = true, addresses = [] } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const peers = [{ id: 'link-b', name: 'B01', online: true, instanceId: ID.B, remoteServerId: 1, baseUrl: 'fake://B', token: 't' }];
  const service = mainEngineModule.createMainEngine({
    db, settingsSync: { peerStates: () => ({}) }, serviceLinks: { peers: () => peers }, request: async () => ({}),
    identity: () => ({ instance_id: ID[name], name: `${name}01` }), syncEnabled: () => sync,
    readInfo: async () => ({ capabilities: [mainEngineModule.CAPABILITY] }), linkedAddresses: () => addresses,
  });
  const markAs = (who, markName) => mainEngineModule.importFromSync({ db }, 'owner', who ? { instance_id: ID[who], name: markName || `${who}-mark` } : null);
  return { db, service, markAs };
}

test('the rule: the apps are served here with no mark, with the sync off and on the main itself; else the main engine is named', async () => {
  const a = engine({ addresses: [{ instance_id: ID.B, urls: ['https://b01.example.com/path', 'https://b01.example.com', 'http://192.168.1.9:3000'] }] });
  assert.equal(a.service.appsMain(), null, 'no mark: as before');
  a.markAs('A');
  assert.equal(a.service.appsMain(), null, 'this engine is the main one');
  a.markAs('B');
  assert.deepEqual(a.service.appsMain(), { instance_id: ID.B, name: 'B01', url: 'https://b01.example.com' }, 'the name as this engine knows it; a bare web address');
  a.markAs('C', 'C01');
  assert.deepEqual(a.service.appsMain(), { instance_id: ID.C, name: 'C01', url: null }, 'a main without a link here: the name of the mark, no address');
  const view = await a.service.view();
  assert.deepEqual(view.apps_main, { instance_id: ID.C, name: 'C01', url: null }, 'GET /api/main-engine carries the rule for the page');
  a.markAs(null);
  assert.equal((await a.service.view()).apps_main, null);

  const off = engine({ sync: false });
  off.markAs('B');
  assert.equal(off.service.appsMain(), null, 'the sync is off: the mark is ignored, a single engine works as before');

  // The wrapper of the routes fails open: without the service nothing is refused.
  assert.equal(appsMain(() => { throw new Error('no database'); }), null);
  assert.equal(appsMain(() => ({ appsMain: () => ({ name: 'x' }) })), null, 'an answer without an id is ignored');
  assert.equal(appsMain(() => a.service), null);
});

test('the refusal names the main engine; only the app user agents are phone apps', () => {
  assert.deepEqual(refusal({ instance_id: ID.B, name: 'B01', url: 'https://b01.example.com' }), {
    error: 'APP_MAIN_ENGINE_ONLY', message: 'The T-Agent app works only with B01, the main engine.',
    main: { instance_id: ID.B, name: 'B01', url: 'https://b01.example.com' },
  });
  assert.equal(refusal({ instance_id: ID.B, name: 'B01' }).main.url, null);
  const req = agent => ({ get: header => (header === 'user-agent' ? agent : undefined) });
  assert.equal(isPhoneApp(req(ANDROID)), true);
  assert.equal(isPhoneApp(req(IPHONE)), true);
  assert.equal(isPhoneApp(req(BROWSER)), false);
  assert.equal(isPhoneApp(req('clash-verge/v2.0')), false);
  assert.equal(isPhoneApp(req(undefined)), false);
  assert.equal(isPhoneApp(req('Something T-AgentAndroidX/1')), false);
});

test('the app\'s own routes refuse a signed-in app while another engine is the main one; the page, a Clash app and a request without a login pass', async t => {
  const a = engine();
  let signedIn = true;
  let broken = false;
  const app = express();
  app.use('/api/android-notices', createPhoneAppsMainOnly({
    mainEngine: () => { if (broken) throw new Error('down'); return a.service; },
    authenticated: () => signedIn,
  }));
  app.get('/api/android-notices/poll', (req, res) => res.json({ ok: true }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async agent => {
    const response = await fetch(`${base}/api/android-notices/poll`, { headers: { 'user-agent': agent } });
    return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() };
  };

  assert.deepEqual((await get(ANDROID)).body, { ok: true }, 'no mark: as before');
  a.markAs('A');
  assert.equal((await get(ANDROID)).status, 200, 'this engine is the main one');
  a.markAs('B');
  const refused = await get(ANDROID);
  assert.equal(refused.status, 409);
  assert.equal(refused.cache, 'no-store');
  assert.equal(refused.body.error, 'APP_MAIN_ENGINE_ONLY');
  assert.equal(refused.body.main.name, 'B01');
  assert.equal((await get(IPHONE)).status, 409, 'the iPhone app too');
  assert.equal((await get(BROWSER)).status, 200, 'the page is not refused');
  assert.equal((await get('clash-verge/v2.0')).status, 200, 'a Clash app with the profile token is not refused');
  signedIn = false;
  assert.equal((await get(ANDROID)).status, 200, 'without a login the route answers as before (the login gate)');
  signedIn = true;
  broken = true;
  assert.equal((await get(ANDROID)).status, 200, 'the rule fails open');
});
