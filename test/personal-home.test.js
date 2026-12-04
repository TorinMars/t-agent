// The home of the person's own data ("The home of personal data" in docs/design/settings-sync.md): where the data is (no main, this engine is the main,
// another engine is: linked, offline, not linked, older), the sealed request to the main engine and what the main engine allows, and the outbox of
// writes that did not reach it yet (persisted, in order, retried, deleted once confirmed). Real settings sync keys, real main engine rules, in-process links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

const { createSettingsSync } = require('../services/settings-sync');
const mainEngineModule = require('../services/main-engine');
const { createMainEngine } = mainEngineModule;
const { createPersonalHome, defaultAccept, CAPABILITY, OUTBOX_KEY } = require('../services/personal-home');
const { createEnginePersonalHomeRouter } = require('../routes/personal-home');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const ID = { A: 'engine-aaaa', B: 'engine-bbbb', C: 'engine-cccc' };
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await settle(10);
  }
}

// In-process engines: the requests of one go straight to the other's handlers, as JSON, like the wire.
// `old`: engines without `personal:home`. `runs(node, call)`: what the page's routers of a node answer.
function network({ names = ['A', 'B'], links = [['A', 'B']], old = [], runs = null, backoffBaseMs = 5 } = {}) {
  const nodes = {};
  const logs = [];
  const log = { warn: message => logs.push(String(message)), info: message => logs.push(String(message)), error: message => logs.push(String(message)) };
  for (const name of names) {
    const db = new Database(':memory:');
    db.exec(SCHEMA);
    nodes[name] = { name, id: ID[name], db, peers: [], issued: {}, ran: [], capabilities: old.includes(name) ? [] : [CAPABILITY], online: true };
  }
  links.forEach(([x, y], index) => {
    const linkId = `0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b0${index}`;
    const tokenXY = `tae_${'x'.repeat(40)}${index}${x}${y}`;
    const tokenYX = `tae_${'y'.repeat(40)}${index}${y}${x}`;
    nodes[x].peers.push({ id: linkId, name: y, online: true, remoteServerId: index + 1, instanceId: ID[y], baseUrl: `fake://${y}`, token: tokenXY });
    nodes[y].peers.push({ id: linkId, name: x, online: true, remoteServerId: index + 1, instanceId: ID[x], baseUrl: `fake://${x}`, token: tokenYX });
    nodes[x].issued[linkId] = sha(tokenYX);
    nodes[y].issued[linkId] = sha(tokenXY);
  });
  for (const node of Object.values(nodes)) {
    node.wire = [];
    node.links = { peers: () => node.peers, onChange: listener => { node.linkListener = listener; return () => { node.linkListener = null; }; }, noteUnauthorized() {} };
    node.request = async (baseUrl, route, token, opts = {}) => {
      const target = nodes[baseUrl.replace('fake://', '')];
      const peer = node.peers.find(candidate => candidate.baseUrl === baseUrl);
      if (!peer.online || !target.online) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
      const method = opts.method || 'GET';
      const body = opts.body === undefined ? undefined : JSON.parse(JSON.stringify(opts.body));
      const link = { id: peer.id, revoked: false, peer_instance_id: node.id };
      const url = new URL(route, 'http://peer');
      node.wire.push(`${method} ${url.pathname}`);
      let answer;
      try {
        if (url.pathname === '/v1/info') answer = { capabilities: target.capabilities };
        else if (method === 'GET' && url.pathname === '/v1/settings-sync') answer = target.settingsSync.engineDescribe(link, url.searchParams.get('public_key'));
        else if (method === 'POST' && url.pathname === '/v1/personal-home' && target.capabilities.includes(CAPABILITY)) answer = await target.home.serve(link, body);
        else throw Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
      } catch (error) { throw Object.assign(new Error(error.message), { statusCode: error.statusCode || 500 }); }
      return JSON.parse(JSON.stringify(answer));
    };
    node.settingsSync = createSettingsSync({
      db: node.db, sessionSecret: `${node.name}-session-secret-${node.name}`, serviceLinks: node.links, registry: [], owner: () => 'owner',
      identity: () => ({ instance_id: node.id, name: node.name }), issuedTokenHash: peer => node.issued[peer.id] || null,
      request: node.request, log, intervalMs: 0, debounceMs: 1e9,
    });
    node.main = createMainEngine({
      db: node.db, settingsSync: node.settingsSync, serviceLinks: node.links, request: node.request,
      identity: () => ({ instance_id: node.id, name: node.name }), readInfo: peer => node.request(peer.baseUrl, '/v1/info', peer.token),
    });
    node.home = createPersonalHome({
      db: node.db, mainEngine: node.main, settingsSync: node.settingsSync, serviceLinks: node.links, request: node.request,
      identity: () => ({ instance_id: node.id, name: node.name }), readInfo: peer => node.request(peer.baseUrl, '/v1/info', peer.token),
      runLocal: async call => { node.ran.push(call); return runs ? runs(node, call) : { status: 200, body: { ok: true, path: call.path, body: call.body === undefined ? null : call.body } }; },
      log, backoffBaseMs, backoffMaxMs: 40,
    });
    node.home.register('notes', { allow: (method, route) => (method === 'GET' || method === 'POST' || method === 'PUT') && /^\/notes(\/\d+)?$/.test(route) });
  }
  return { nodes, logs };
}
const markMain = (node, mainName) => mainEngineModule.importFromSync({ db: node.db }, 'owner', { instance_id: ID[mainName], name: mainName });

// ---- Where the data is ----

test('no main marked: mode none, nothing to call, the feature keeps its own behaviour', async () => {
  const { nodes } = network();
  const { A } = nodes;
  assert.deepEqual({ mode: A.home.home().mode, reason: A.home.home().reason }, { mode: 'none', reason: null });
  assert.equal(A.home.isMain(), false);
  assert.equal(A.home.hasMain(), false);
  assert.equal((await A.home.reach()).ok, false);
  await assert.rejects(A.home.call('notes', { method: 'GET', path: '/notes' }), error => error.message === 'PERSONAL_HOME_NOT_SET' && error.statusCode === 409);
});

test('the main is this engine: mode self, a call runs its own routers, and the feature must allow the request', async () => {
  const { nodes } = network();
  const { A } = nodes;
  markMain(A, 'A');
  assert.equal(A.home.home().mode, 'self');
  assert.equal(A.home.isMain(), true);
  assert.deepEqual((await A.home.call('notes', { method: 'POST', path: '/notes', body: { text: 'x' } })).body, { ok: true, path: '/notes', body: { text: 'x' } });
  assert.deepEqual(A.ran.map(call => call.path), ['/notes']);
  const refused = await A.home.call('notes', { method: 'DELETE', path: '/notes/1' });
  assert.deepEqual([refused.status, refused.body.error], [404, 'PERSONAL_HOME_NOT_ALLOWED']);
  const unknown = await A.home.call('other', { method: 'GET', path: '/notes' });
  assert.equal(unknown.status, 404);
  assert.equal(A.ran.length, 1, 'a refused request never reaches a router');
});

test('another engine is the main: the identity, the live link, and why not (offline, not linked, an older engine)', async () => {
  const { nodes } = network({ names: ['A', 'B', 'C'], links: [['A', 'B']], old: [] });
  const { A, B, C } = nodes;
  markMain(B, 'A');
  markMain(C, 'A');
  markMain(A, 'A');
  const live = B.home.home();
  assert.deepEqual([live.mode, live.instance_id, live.name, live.reason], ['other', ID.A, 'A', null]);
  assert.deepEqual((await B.home.reach()), { ...B.home.home(), ok: true });
  // Offline: the link is down.
  B.peers[0].online = false;
  assert.equal(B.home.home().reason, 'OFFLINE');
  assert.equal((await B.home.reach()).ok, false);
  await assert.rejects(B.home.call('notes', { method: 'GET', path: '/notes' }), error => error.message === 'REMOTE_OFFLINE' && error.statusCode === 502);
  B.peers[0].online = true;
  // Not linked: C has no link to the main.
  assert.equal(C.home.home().reason, 'NOT_LINKED');
  await assert.rejects(C.home.call('notes', { method: 'GET', path: '/notes' }), error => error.message === 'PERSONAL_HOME_NOT_LINKED' && error.statusCode === 409);
  // An older engine without the feature: known from its /v1/info.
  A.capabilities = [];
  B.home = createPersonalHome({
    db: B.db, mainEngine: B.main, settingsSync: B.settingsSync, serviceLinks: B.links, request: B.request,
    identity: () => ({ instance_id: B.id, name: 'B' }), readInfo: peer => B.request(peer.baseUrl, '/v1/info', peer.token), log: console,
  });
  const old = await B.home.reach();
  assert.deepEqual([old.ok, old.reason], [false, 'UNSUPPORTED']);
  assert.equal(B.home.home().reason, 'UNSUPPORTED', 'remembered from the last /v1/info');
  await assert.rejects(B.home.call('notes', { method: 'GET', path: '/notes' }), error => error.message === 'PERSONAL_HOME_UNSUPPORTED' && error.statusCode === 501);
  // A feature that needs more than the base capability.
  A.capabilities = [CAPABILITY];
  B.home = createPersonalHome({
    db: B.db, mainEngine: B.main, settingsSync: B.settingsSync, serviceLinks: B.links, request: B.request,
    identity: () => ({ instance_id: B.id, name: 'B' }), readInfo: peer => B.request(peer.baseUrl, '/v1/info', peer.token), log: console,
  });
  assert.equal((await B.home.reach({ needs: ['notes:main'] })).reason, 'UNSUPPORTED');
  assert.equal((await B.home.reach()).ok, true);
});

test('the sync off: no main is seen at all', () => {
  const { nodes } = network();
  const { A } = nodes;
  markMain(A, 'A');
  const off = createPersonalHome({ db: A.db, mainEngine: A.main, settingsSync: A.settingsSync, serviceLinks: A.links, request: A.request, identity: () => ({ instance_id: A.id, name: 'A' }), syncEnabled: () => false });
  assert.equal(off.home().mode, 'none');
});

// ---- The sealed request ----

test('a request travels sealed to the main engine, runs through its routers, and the answer comes back whatever its status', async () => {
  const { nodes } = network({ runs: (node, call) => (call.path === '/notes/9' ? { status: 409, body: { error: 'NOTE_CONFLICT', current: 3 } } : { status: 201, body: { from: node.name, echoed: call.body === undefined ? null : call.body } }) });
  const { A, B } = nodes;
  markMain(A, 'A');
  markMain(B, 'A');
  const answer = await B.home.call('notes', { method: 'POST', path: '/notes', body: { text: '\u4f60\u597d' } });
  assert.deepEqual(answer, { status: 201, body: { from: 'A', echoed: { text: '\u4f60\u597d' } } });
  assert.deepEqual(A.ran, [{ method: 'POST', path: '/notes', body: { text: '\u4f60\u597d' } }]);
  assert.deepEqual(B.ran, [], 'nothing ran on the asking engine');
  assert.deepEqual((await B.home.call('notes', { method: 'PUT', path: '/notes/9', body: {} })), { status: 409, body: { error: 'NOTE_CONFLICT', current: 3 } });
  // A request the feature does not allow is refused by the main engine itself.
  const refused = await B.home.call('notes', { method: 'DELETE', path: '/notes/1' });
  assert.deepEqual([refused.status, refused.body.error], [404, 'PERSONAL_HOME_NOT_ALLOWED']);
  assert.equal(A.ran.length, 2);
  // The bodies are on the wire only inside an envelope.
  const seen = [];
  const original = B.request;
  B.request = (...args) => { seen.push(JSON.stringify(args[3] && args[3].body)); return original(...args); };
  B.home = createPersonalHome({
    db: B.db, mainEngine: B.main, settingsSync: B.settingsSync, serviceLinks: B.links, request: B.request,
    identity: () => ({ instance_id: B.id, name: 'B' }), log: console,
  });
  await B.home.call('notes', { method: 'POST', path: '/notes', body: { text: 'a secret sentence' } });
  assert.ok(seen.some(text => text && text.includes('sealed')));
  assert.ok(!seen.some(text => text && text.includes('a secret sentence')), 'no plain text on the wire');
});

test('only the main engine answers; a wrong link, key or direction fails closed', async () => {
  const { nodes } = network({ names: ['A', 'B', 'C'], links: [['A', 'B'], ['B', 'C']] });
  const { A, B, C } = nodes;
  markMain(A, 'A');
  markMain(B, 'A');
  markMain(C, 'A');
  // C asks B (which is not the main): C believes B is the main.
  const link = { id: B.peers[1].id, revoked: false, peer_instance_id: C.id };
  C.main.named = () => ({ instance_id: B.id, name: 'B' });
  C.main.isMainSelf = () => false;
  C.main.peerFor = id => (id === B.id ? C.peers[0] : null);
  await assert.rejects(C.home.call('notes', { method: 'GET', path: '/notes' }), error => error.message === 'NOT_MAIN_ENGINE' && error.statusCode === 409);
  // A garbled request.
  await assert.rejects(B.home.serve(link, { instance_id: C.id, public_key: 'short', sealed: {} }), error => error.message === 'SETTINGS_SYNC_BAD_KEY');
  await assert.rejects(B.home.serve(link, null), error => error.message === 'INVALID_PERSONAL_HOME');
  await assert.rejects(B.home.serve(link, { instance_id: 'someone-else', public_key: C.settingsSync.publicKey(), sealed: {} }), error => error.message === 'INVALID_PERSONAL_HOME');
  await assert.rejects(A.home.serve({ id: 'not-a-link', revoked: false }, { instance_id: B.id, public_key: B.settingsSync.publicKey(), sealed: {} }), error => error.message === 'LINKED_ONLY');
  await assert.rejects(A.home.serve({ ...A.peers[0], peer_instance_id: B.id }, { instance_id: B.id, public_key: B.settingsSync.publicKey(), sealed: { v: 1, alg: 'A256GCM', iv: 'a', data: 'b', tag: 'c' } }), error => error.message === 'PERSONAL_HOME_DECRYPT_FAILED');
});

test('the Engine route: link tokens only, 404 with the sync off, errors keep their codes', async () => {
  const calls = [];
  const home = { serve: async (link, body) => { calls.push([link.id, body]); if (body && body.fail) throw Object.assign(new Error('NOT_MAIN_ENGINE'), { statusCode: 409 }); return { instance_id: 'x', sealed: {} }; } };
  const express = require('express');
  const build = (enabled, link) => {
    const app = express();
    app.use(express.json());
    app.use('/v1/personal-home', createEnginePersonalHomeRouter({
      home: () => home, serviceLinks: () => ({ linkForToken: token => (token === 'good' ? link : null) }), syncEnabled: () => enabled,
      requireEngineAuth: () => (req, res, next) => { const token = (req.get('Authorization') || '').replace(/^Bearer /, ''); if (!token) return res.status(401).json({ error: 'ENGINE_TOKEN_REQUIRED' }); req.engineAuth = { tokenId: token }; return next(); },
    }));
    return new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
  };
  const post = (base, token, body) => fetch(`${base}/v1/personal-home`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const on = await build(true, { id: 'link-1', revoked: false });
  const off = await build(false, { id: 'link-1', revoked: false });
  const revoked = await build(true, { id: 'link-1', revoked: true });
  try {
    assert.equal((await post(on.base, null, {})).status, 401);
    assert.equal((await post(on.base, 'other-token', {})).status, 403, 'an Engine token of no link');
    assert.equal((await post(revoked.base, 'good', {})).status, 403);
    assert.equal((await post(off.base, 'good', {})).status, 404);
    assert.equal((await post(on.base, 'good', { ok: 1 })).status, 200);
    const refused = await post(on.base, 'good', { fail: true });
    assert.deepEqual([refused.status, (await refused.json()).error], [409, 'NOT_MAIN_ENGINE']);
    assert.deepEqual(calls.map(call => call[0]), ['link-1', 'link-1']);
  } finally { for (const side of [on, off, revoked]) await new Promise(resolve => { side.server.closeAllConnections(); side.server.close(resolve); }); }
});

// ---- The outbox ----

test('the accept rule: 2xx done, 408 / 425 / 429 / 5xx retry, any other 4xx dropped', () => {
  assert.deepEqual([200, 201, 204, 408, 425, 429, 500, 503, 400, 404, 409, 422].map(status => defaultAccept({ status })),
    ['done', 'done', 'done', 'retry', 'retry', 'retry', 'retry', 'retry', 'drop', 'drop', 'drop', 'drop']);
});

test('a write waits while the main engine is away, in order, and is deleted once the main engine confirms it', async () => {
  const answered = [];
  const { nodes } = network({ runs: (node, call) => { answered.push(call.body.n); return { status: 200, body: { n: call.body.n } }; } });
  const { A, B } = nodes;
  markMain(A, 'A');
  markMain(B, 'A');
  B.home.start();
  const box = B.home.outbox('notes');
  B.peers[0].online = false;
  box.add({ method: 'POST', path: '/notes', body: { n: 1 } });
  box.add({ method: 'POST', path: '/notes', body: { n: 2 } });
  box.add({ method: 'POST', path: '/notes', body: { n: 3 } });
  await settle(50);
  assert.deepEqual(box.pending().map(write => write.body.n), [1, 2, 3], 'all wait');
  assert.deepEqual(answered, []);
  // Persisted: another instance on the same database finds them, and nothing but the writes is stored.
  const stored = JSON.parse(B.db.prepare('SELECT value FROM system_state WHERE key = ?').get(OUTBOX_KEY).value);
  assert.deepEqual(Object.keys(stored), ['notes']);
  assert.deepEqual(Object.keys(stored.notes[0]).sort(), ['at', 'body', 'id', 'method', 'path']);
  // The main engine is back: the link event kicks the outbox, which delivers in order and empties itself.
  B.peers[0].online = true;
  B.home.changed('link');
  await until(() => box.size() === 0, 'the outbox emptied');
  assert.deepEqual(answered, [1, 2, 3], 'in the order they were made');
  assert.equal(B.db.prepare('SELECT value FROM system_state WHERE key = ?').get(OUTBOX_KEY), undefined, 'no row left once everything is confirmed');
  B.home.stop();
});

test('an outbox survives a restart (a new instance on the same database) and retries with a growing delay without any event', async () => {
  const { nodes, logs } = network();
  const { A, B } = nodes;
  markMain(A, 'A');
  markMain(B, 'A');
  B.home.start();
  B.peers[0].online = false;
  B.home.outbox('notes').add({ method: 'PUT', path: '/notes/1', body: { text: 'kept' } });
  B.home.stop();
  // "Restart": a new helper on the same database. The main is still away; its outbox keeps trying by itself, then delivers.
  const again = createPersonalHome({
    db: B.db, mainEngine: B.main, settingsSync: B.settingsSync, serviceLinks: B.links, request: B.request,
    identity: () => ({ instance_id: B.id, name: 'B' }), readInfo: peer => B.request(peer.baseUrl, '/v1/info', peer.token), log: { warn: message => logs.push(message), info() {} },
    backoffBaseMs: 5, backoffMaxMs: 20,
  });
  const box = again.outbox('notes');
  assert.deepEqual(box.pending().map(write => write.body), [{ text: 'kept' }]);
  again.start();
  const before = B.wire.length;
  await settle(120);
  assert.equal(B.wire.length, before, 'nothing is sent while the link is down (the helper looks at the link first)');
  B.peers[0].online = true; // no event: the timer finds it
  await until(() => box.size() === 0, 'delivered by the timer');
  assert.deepEqual(A.ran.map(call => call.path), ['/notes/1']);
  assert.ok(logs.every(line => !line.includes('kept')), 'no content in the log');
  again.stop();
});

test('a refusal for good drops that write only; "retry" keeps the order; the owner is told of each confirmed write', async () => {
  const { nodes } = network({ runs: (node, call) => ({ status: call.body.n === 2 ? 422 : call.body.n === 4 && !node.ok4 ? 503 : 200, body: null }) });
  const { A, B } = nodes;
  markMain(A, 'A');
  markMain(B, 'A');
  B.home.start();
  const delivered = [];
  const box = B.home.outbox('notes', { onDelivered: write => delivered.push(write.body.n) });
  for (const n of [1, 2, 3, 4, 5]) box.add({ method: 'POST', path: '/notes', body: { n } });
  await until(() => box.size() === 2, 'stopped at the write the main engine asked to retry');
  assert.deepEqual(delivered, [1, 3], '2 was refused for good and dropped, 3 went on');
  assert.deepEqual(box.pending().map(write => write.body.n), [4, 5], '5 waits behind 4: order is kept');
  A.ok4 = true;
  await until(() => box.size() === 0, 'the rest delivered');
  assert.deepEqual(delivered, [1, 3, 4, 5]);
  B.home.stop();
});

test('with no main yet the writes wait; when this engine becomes the main they run on its own routers, in order', async () => {
  const { nodes } = network();
  const { A } = nodes;
  A.home.start();
  const box = A.home.outbox('notes');
  box.add({ method: 'POST', path: '/notes', body: { n: 1 } });
  box.add({ method: 'POST', path: '/notes', body: { n: 2 } });
  await settle(30);
  assert.equal(box.size(), 2);
  markMain(A, 'A'); // the mark arrives: the helper hears of it
  await until(() => box.size() === 0, 'replayed on the new main (this engine)');
  assert.deepEqual(A.ran.map(call => call.body.n), [1, 2]);
  A.home.stop();
});

test('the outbox has a size limit and refuses a write that is not a request', () => {
  const { nodes } = network();
  const box = nodes.A.home.outbox('notes');
  assert.throws(() => box.add({ method: 'POST' }), error => error.message === 'VALIDATION_FAILED');
  assert.throws(() => box.add({ method: 'POST', path: '/notes', body: { text: 'x'.repeat(1024 * 1024 + 10) } }), error => error.message === 'PERSONAL_OUTBOX_ENTRY_TOO_LARGE');
  assert.throws(() => nodes.A.home.outbox('Not A Feature'), /outbox needs a feature name/);
});
