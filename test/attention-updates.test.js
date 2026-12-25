// The updates of agent sessions ("The store" and "Routes" in docs/design/attention-updates.md): the table, retention, read marks, paging and
// validation of the page routes, and the list on the main engine (services/personal-home.js feature `attention-updates`) with real settings sync
// keys and in-process links.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const Database = require('better-sqlite3');

const { createAttentionUpdates, createStore, allowsHomeRequest, FEATURE, CAPABILITY, KEEP_MAX } = require('../services/attention-updates');
const { addUpdateRoutes, createUpdatesHomeRouter } = require('../routes/attention-updates');
const { createSettingsSync } = require('../services/settings-sync');
const mainEngineModule = require('../services/main-engine');
const { createPersonalHome, CAPABILITY: HOME_CAPABILITY } = require('../services/personal-home');
const { createInnerApp, dispatch } = require('../routes/main-settings');

const T0 = Date.parse('2026-12-25T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const ID = { A: 'engine-aaaa', B: 'engine-bbbb' };
const message = (extra = {}) => ({ title: 'Release', text: 'Version 1.2.3 is out', sender: { instance_id: 'i1', task_id: '7', terminal_id: 't1', name: 'Build \u00b7 Claude' }, level: 'update', ...extra });

test('a message is stored once for a minute, listed newest first, paged, and marked read', async () => {
  let clock = T0;
  const updates = createAttentionUpdates({ db: new Database(':memory:'), now: () => clock });
  const seen = [];
  updates.onChange(change => seen.push(change));
  assert.deepEqual(await updates.add(message()), { outcome: 'kept' });
  assert.deepEqual(await updates.add(message()), { outcome: 'duplicate' });
  assert.deepEqual(await updates.add(message({ sender: { task_id: '8', name: 'Other' } })), { outcome: 'kept' }, 'another sender is another message');
  clock += 61_000;
  assert.deepEqual(await updates.add(message({ level: 'urgent', link: 'https://x.test/a' })), { outcome: 'kept' });
  const answer = await updates.list({});
  assert.deepEqual([answer.unread, answer.total, answer.updates.map(row => row.id)], [3, 3, [3, 2, 1]]);
  assert.deepEqual(answer.updates[0], {
    id: 3, at: new Date(clock).toISOString(), title: 'Release', text: 'Version 1.2.3 is out',
    from: { name: 'Build \u00b7 Claude', instance_id: 'i1', engine_name: null, task_id: '7', terminal_id: 't1' }, link: 'https://x.test/a', level: 'urgent', read: false,
  });
  assert.deepEqual((await updates.list({ limit: '1', before: '3' })).updates.map(row => row.id), [2]);
  for (const query of [{ limit: '0' }, { limit: '201' }, { limit: 'x' }, { before: '-1' }]) {
    await assert.rejects(updates.list(query), error => error.statusCode === 400 && error.code === 'VALIDATION_FAILED', JSON.stringify(query));
  }
  assert.deepEqual(await updates.markRead({ ids: [1, 999] }), { unread: 2 }, 'unknown ids are ignored');
  assert.deepEqual(await updates.markRead({ all: true }), { unread: 0 });
  for (const body of [{}, { ids: 'all' }, { ids: [0] }, { ids: [1.5] }, null]) {
    await assert.rejects(updates.markRead(body), error => error.statusCode === 400, JSON.stringify(body));
  }
  assert.deepEqual(seen.map(change => [change.kind, change.unread]), [['updates', 1], ['updates', 2], ['updates', 3], ['updates', 2], ['updates', 0]]);
});

test('a uid is stored once; rows past 7 days and beyond the newest 500 go at a new row and at start', () => {
  const db = new Database(':memory:');
  let clock = T0;
  const store = createStore({ db, now: () => clock });
  const row = (uid, at = clock) => ({ uid, at: new Date(at).toISOString(), title: null, text: 'x', sender: {}, link: null, level: 'update', read_at: null });
  assert.equal(store.add(row('a')), true);
  assert.equal(store.add(row('a')), false, 'a write delivered twice');
  clock += 8 * DAY;
  store.add(row('b'));
  assert.deepEqual(store.rows().map(entry => entry.uid), ['b']);
  for (let index = 0; index < KEEP_MAX + 5; index += 1) store.add(row(`n${index}`));
  assert.equal(store.list({ limit: 1 }).total, KEEP_MAX);
  clock += 8 * DAY;
  assert.equal(createStore({ db, now: () => clock }).list({ limit: 1 }).total, 0, 'at start');
});

test('the page routes answer the list and the read marks, and refuse bad input', async () => {
  const updates = createAttentionUpdates({ db: new Database(':memory:'), now: () => T0 });
  await updates.add(message());
  const app = express();
  app.use(express.json());
  const router = express.Router();
  addUpdateRoutes(router, updates);
  app.use('/api/attention', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/attention`;
  const call = async (path, body) => {
    const response = await fetch(base + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  try {
    assert.equal((await call('/updates'))[1].unread, 1);
    assert.deepEqual(await call('/updates/read', { all: true }), [200, { unread: 0 }]);
    assert.deepEqual((await call('/updates?limit=500'))[0], 400);
    assert.equal((await call('/updates/read', {}))[1].error, 'VALIDATION_FAILED');
  } finally { server.close(); }
});

test('only the list, the read marks and a new message run on the main engine for another one', () => {
  assert.equal(allowsHomeRequest('GET', '/attention-updates'), true);
  assert.equal(allowsHomeRequest('GET', '/attention-updates?limit=6'), true);
  assert.equal(allowsHomeRequest('POST', '/attention-updates/read'), true);
  assert.equal(allowsHomeRequest('POST', '/attention-updates/add'), true);
  assert.equal(allowsHomeRequest('DELETE', '/attention-updates'), false);
  assert.equal(allowsHomeRequest('GET', '/attention'), false);
});

// Two engines; requests go straight into the other's handlers, as JSON.
function network({ old = false } = {}) {
  const nodes = {};
  const log = { warn() {}, info() {}, error() {} };
  const linkId = '0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b00';
  for (const name of ['A', 'B']) {
    nodes[name] = { name, id: ID[name], db: new Database(':memory:'), issued: {}, capabilities: name === 'A' && old ? [HOME_CAPABILITY] : [HOME_CAPABILITY, CAPABILITY] };
    nodes[name].db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  }
  for (const [x, y] of [['A', 'B'], ['B', 'A']]) {
    const token = `tae_${x.repeat(40)}`;
    nodes[x].peers = [{ id: linkId, name: y, online: true, remoteServerId: 1, instanceId: ID[y], baseUrl: `fake://${y}`, token }];
    nodes[y].issued[linkId] = sha(token);
  }
  for (const node of Object.values(nodes)) {
    node.links = { peers: () => node.peers, onChange: () => () => {}, noteUnauthorized() {} };
    node.request = async (baseUrl, route, token, opts = {}) => {
      const target = nodes[baseUrl.slice('fake://'.length)];
      if (!node.peers[0].online) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
      const body = opts.body === undefined ? undefined : JSON.parse(JSON.stringify(opts.body));
      const link = { id: linkId, revoked: false, peer_instance_id: node.id };
      const url = new URL(route, 'http://peer');
      try {
        if (url.pathname === '/v1/info') return { capabilities: target.capabilities };
        if (url.pathname === '/v1/settings-sync') return target.settingsSync.engineDescribe(link, url.searchParams.get('public_key'));
        return JSON.parse(JSON.stringify(await target.home.serve(link, body)));
      } catch (error) { throw Object.assign(new Error(error.message), { statusCode: error.statusCode || 500 }); }
    };
    node.settingsSync = createSettingsSync({
      db: node.db, sessionSecret: `${node.name}-session-secret-${node.name}`, serviceLinks: node.links, registry: [], owner: () => 'owner',
      identity: () => ({ instance_id: node.id, name: node.name }), issuedTokenHash: peer => node.issued[peer.id] || null, request: node.request, log, intervalMs: 0, debounceMs: 1e9,
    });
    node.main = mainEngineModule.createMainEngine({
      db: node.db, settingsSync: node.settingsSync, serviceLinks: node.links, request: node.request,
      identity: () => ({ instance_id: node.id, name: node.name }), readInfo: peer => node.request(peer.baseUrl, '/v1/info', peer.token),
    });
    let inner = null;
    node.home = createPersonalHome({
      db: node.db, mainEngine: node.main, settingsSync: node.settingsSync, serviceLinks: node.links, request: node.request,
      identity: () => ({ instance_id: node.id, name: node.name }), readInfo: peer => node.request(peer.baseUrl, '/v1/info', peer.token),
      runLocal: call => dispatch(inner, call), log, backoffBaseMs: 5, backoffMaxMs: 20,
    });
    node.home.start();
    node.updates = createAttentionUpdates({ db: node.db, home: node.home, log });
    node.home.register(FEATURE, { allow: allowsHomeRequest });
    inner = createInnerApp([['/attention-updates', createUpdatesHomeRouter(node.updates)]], { owner: () => ({ login: 'owner' }) });
  }
  for (const node of Object.values(nodes)) mainEngineModule.importFromSync({ db: node.db }, 'owner', { instance_id: ID.A, name: 'A' });
  return nodes;
}
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await settle();
  }
}

test('with a main engine the list lives there; a message waits while it is away and a read is refused', async t => {
  const { A, B } = network();
  t.after(() => { A.home.stop(); B.home.stop(); });
  assert.deepEqual(await B.updates.add(message({ title: 'from B' })), { outcome: 'kept' });
  await until(() => A.updates.store.unread() === 1, 'delivered');
  assert.equal(B.updates.store.unread(), 0, 'nothing is kept on the other engine');
  assert.equal((await B.updates.list({})).updates[0].title, 'from B');
  const id = (await B.updates.list({})).updates[0].id;
  assert.deepEqual(await B.updates.markRead({ ids: [id] }), { unread: 0 });
  assert.equal(A.updates.store.unread(), 0);

  B.peers[0].online = false;
  await assert.rejects(B.updates.list({}), error => error.statusCode === 503 && error.code === 'ATTENTION_MAIN_OFFLINE');
  await assert.rejects(B.updates.markRead({ all: true }), error => error.statusCode === 503);
  assert.deepEqual(await B.updates.add(message({ title: 'while away' })), { outcome: 'kept' });
  assert.equal(A.updates.store.unread(), 0);
  B.peers[0].online = true;
  await until(() => A.updates.store.unread() === 1, 'the waiting message is delivered');
  assert.equal((await B.updates.list({})).total, 2);
});

test('rows kept before the main engine was marked go to it; an older main engine leaves every engine its own list', async t => {
  const first = network();
  t.after(() => { first.A.home.stop(); first.B.home.stop(); });
  first.B.updates.store.add({ uid: 'earlier', at: new Date().toISOString(), title: null, text: 'kept before', sender: {}, link: null, level: 'update', read_at: null });
  await first.B.updates.list({});
  await until(() => first.A.updates.store.unread() === 1, 'handed over');
  assert.equal(first.B.updates.store.unread(), 0);

  const old = network({ old: true });
  t.after(() => { old.A.home.stop(); old.B.home.stop(); });
  await old.B.updates.add(message());
  assert.equal(old.B.updates.mode(), 'none');
  assert.equal((await old.B.updates.list({})).total, 1);
});
