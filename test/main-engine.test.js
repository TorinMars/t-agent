// The main engine ("Main engine" in docs/design/settings-sync.md): the rules of the settings sync once one engine is marked (the main is the truth for
// the core groups, chains relay only what it made, the data groups and a network without a main are unchanged), the table of routes and the refusal on
// an engine that is not the main one, the sealed forwarding of a write to the main engine, the page routes, and two real services over a real link.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { serverEnv } = require('../test-support/agent-homes');

const { createSettingsSync, CAPABILITY, MAIN_CAPABILITY, seal, open, deriveLinkKey } = require('../services/settings-sync');
const mainEngineModule = require('../services/main-engine');
const { createMainEngine, mainKeyFrom, aadOf } = mainEngineModule;
const table = require('../lib/main-settings-routes');
const { createMainEngineOnly } = require('../middleware/main-engine-only');
const { createMainEngineRouter } = require('../routes/main-engine');
const { createMainSettingsRouter, createEngineMainSettingsRouter, createInnerApp, dispatch } = require('../routes/main-settings');

const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const ID = { A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222', C: '33333333-3333-4333-8333-333333333333' };
const servers = [];
const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); servers.push(server); });
test.after(() => Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }))));

async function call(base, method, route, body) {
  const response = await fetch(base + route, { method, redirect: 'manual', headers: HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, body: parsed, text };
}
async function until(check, label, ms = 8000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 40));
  }
}

function memoryDb() {
  const memory = new Database(':memory:');
  memory.exec(`CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE engine_identity (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE remote_servers (id INTEGER PRIMARY KEY, owner_id TEXT, name TEXT);`);
  return memory;
}

// ---- A network of in-process engines; the requests go straight to the other side's handlers, as JSON, like the wire ----
// `old`: engines of an earlier version (no `settings:main`, no group `main-engine`, no core groups). `company`: company computers.
const GROUPS = [['translate', true], ['voice', true], ['task-list-devices', false]];

function network({ names = ['A', 'B'], links = [['A', 'B']], old = [], company = [], runs = null } = {}) {
  const nodes = {};
  const logs = [];
  const log = { warn: message => logs.push(String(message)), error: message => logs.push(String(message)), info: message => logs.push(String(message)) };
  for (const name of names) {
    const memory = memoryDb();
    const values = {};
    const isOld = old.includes(name);
    const registry = GROUPS.map(([key, core]) => ({
      key, core: isOld ? false : core,
      read: () => (Object.hasOwn(values, key) ? values[key] : null),
      write: (owner, value) => { values[key] = value; },
    }));
    if (!isOld) registry.push({ key: 'main-engine', core: false, read: () => mainEngineModule.exportForSync({ db: memory }), write: (owner, value) => mainEngineModule.importFromSync({ db: memory }, owner, value) });
    nodes[name] = {
      name, id: ID[name], db: memory, values, isOld, peers: [], issued: {}, clock: { now: 1000 }, ran: [],
      capabilities: isOld ? [CAPABILITY] : [CAPABILITY, MAIN_CAPABILITY, 'device:tier'], registry,
    };
  }
  links.forEach(([x, y], index) => {
    const linkId = `0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b0${index}`;
    const tokenXtoY = `tae_${'x'.repeat(40)}${index}${x}${y}`;
    const tokenYtoX = `tae_${'y'.repeat(40)}${index}${y}${x}`;
    nodes[x].peers.push({ id: linkId, name: y, online: true, remoteServerId: index + 1, instanceId: ID[y], baseUrl: `fake://${y}`, token: tokenXtoY });
    nodes[y].peers.push({ id: linkId, name: x, online: true, remoteServerId: index + 1, instanceId: ID[x], baseUrl: `fake://${x}`, token: tokenYtoX });
    nodes[x].issued[linkId] = sha(tokenYtoX);
    nodes[y].issued[linkId] = sha(tokenXtoY);
  });
  async function dispatchWire(from, baseUrl, route, opts = {}) {
    const target = nodes[baseUrl.replace('fake://', '')];
    const peer = from.peers.find(candidate => candidate.baseUrl === baseUrl);
    if (!peer.online) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
    const method = opts.method || 'GET';
    const body = opts.body === undefined ? undefined : JSON.parse(JSON.stringify(opts.body));
    const link = { id: peer.id, revoked: false, peer_instance_id: from.id };
    const url = new URL(route, 'http://peer');
    from.wire = from.wire || [];
    from.wire.push(`${method} ${url.pathname}`);
    let answer;
    try {
      if (url.pathname === '/v1/info') answer = { capabilities: target.capabilities, company_computer: company.includes(target.name) };
      else if (method === 'GET' && url.pathname === '/v1/settings-sync') answer = target.service.engineDescribe(link, url.searchParams.get('public_key'));
      else if (method === 'POST' && url.pathname === '/v1/settings-sync/pull') answer = target.service.enginePull(link, body);
      else if (method === 'PUT' && url.pathname === '/v1/settings-sync') answer = target.service.enginePush(link, body);
      else if (method === 'POST' && url.pathname === '/v1/main-settings' && !target.isOld) answer = await target.main.serve(link, body, { table: table.find, bodyFor: table.bodyFor, queryFor: table.queryFor });
      else throw Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
    } catch (error) {
      throw Object.assign(new Error(error.message), { statusCode: error.statusCode || 500 });
    }
    return JSON.parse(JSON.stringify(answer));
  }
  for (const node of Object.values(nodes)) {
    node.links = { peers: () => node.peers, onChange: () => () => {}, noteUnauthorized() {} };
    node.request = (baseUrl, route, token, opts) => dispatchWire(node, baseUrl, route, opts);
    node.service = createSettingsSync({
      db: node.db, sessionSecret: `${node.name}-session-secret`, serviceLinks: node.links, registry: node.registry, owner: () => 'owner',
      identity: () => ({ instance_id: node.id, name: node.name }), issuedTokenHash: peer => node.issued[peer.id] || null,
      request: node.request, now: () => node.clock.now, log, intervalMs: 0, debounceMs: 1e9,
    });
    node.main = createMainEngine({
      db: node.db, settingsSync: node.service, serviceLinks: node.links, request: node.request,
      identity: () => ({ instance_id: node.id, name: node.name }), isCompany: () => company.includes(node.name),
      readInfo: peer => node.request(peer.baseUrl, '/v1/info', peer.token),
      runLocal: async call => { node.ran.push(call); return runs ? runs(node, call) : { status: 200, body: { ok: true, saved: call.body === undefined ? null : call.body } }; },
    });
  }
  // What start() does first: every group gets its metadata, so a value set later is a real change.
  for (const node of Object.values(nodes)) node.service.reconcile([], { announce: false });
  return { nodes, logs };
}
// A change made on a node at a time: the value is stored and the group gets its new version at once.
function change(node, key, value, at) {
  node.clock.now = at;
  node.values[key] = value;
  node.service.reconcile([key], { announce: false });
}
function mark(node, mainName, at) {
  node.clock.now = at;
  mainEngineModule.importFromSync({ db: node.db }, 'owner', { instance_id: ID[mainName], name: mainName });
  node.service.reconcile(['main-engine'], { announce: false });
}
async function converge(net, rounds = 4) {
  for (let i = 0; i < rounds; i += 1) for (const node of Object.values(net.nodes)) await node.service.syncAll();
}
const markOf = node => mainEngineModule.exportForSync({ db: node.db });

// ---- The rules ----

test('without a main the rules are the old ones: the later change wins, for core groups too', async () => {
  const net = network();
  const { A, B } = net.nodes;
  change(A, 'translate', { v: 'a' }, 5000);
  change(B, 'translate', { v: 'b' }, 6000);
  await converge(net);
  assert.deepEqual(A.values.translate, { v: 'b' });
  assert.deepEqual(B.values.translate, { v: 'b' });
  assert.equal(A.service.mainId(), null);
  assert.equal(net.logs.length, 0, net.logs.join('\n'));
});

test('the mark travels to every engine and a core group follows the main whatever the times; the main never takes a peer\'s core value', async () => {
  const net = network();
  const { A, B } = net.nodes;
  change(A, 'translate', { v: 'a' }, 5000);
  change(B, 'translate', { v: 'b-newer' }, 9000);
  mark(A, 'A', 7000);
  await converge(net);
  assert.deepEqual(markOf(B), { instance_id: ID.A, name: 'A' }, 'B learns who is main');
  assert.deepEqual(B.values.translate, { v: 'a' }, 'B takes the main\'s value although its own is newer');
  assert.deepEqual(A.values.translate, { v: 'a' }, 'the main keeps its own');
  assert.equal(B.service.meta().translate.updated_by, ID.A);
  assert.equal(B.service.meta().translate.updated_at, A.service.meta().translate.updated_at);

  // A change made on B afterwards is overwritten by the main's value, and never sent to it.
  change(B, 'translate', { v: 'b-after' }, 20000);
  A.wire = []; B.wire = [];
  await converge(net);
  assert.deepEqual(B.values.translate, { v: 'a' });
  assert.deepEqual(A.values.translate, { v: 'a' });
  assert.equal(net.logs.length, 0, net.logs.join('\n'));

  // A change made on the main reaches B.
  change(A, 'translate', { v: 'a2' }, 30000);
  await converge(net);
  assert.deepEqual(B.values.translate, { v: 'a2' });
  // A cleared setting on the main is a tombstone that B takes too.
  change(A, 'translate', null, 40000);
  await converge(net);
  assert.equal(B.values.translate, null);
  assert.equal(B.service.meta().translate.hash, null);
});

test('a push of a core value from a peer to the main is ignored, a value beats a group the main never had, and it then becomes the main\'s own', async () => {
  const net = network();
  const { A, B } = net.nodes;
  mark(A, 'A', 5000);
  change(A, 'translate', { v: 'a' }, 6000);
  change(B, 'translate', { v: 'b' }, 9000);
  change(B, 'voice', { key: 'only-on-b' }, 9100);
  // B pushes its own values to A directly: the main applies the one it never had and ignores the other.
  await converge(net, 1);
  assert.deepEqual(A.values.translate, { v: 'a' });
  assert.deepEqual(A.values.voice, { key: 'only-on-b' }, 'the main never had a voice value: a value beats never having had one');
  assert.equal(A.service.meta().voice.updated_by, ID.A, 'it is made the main\'s own, so that it travels on as the main\'s');
  await converge(net);
  assert.deepEqual(B.values.translate, { v: 'a' });
  assert.deepEqual(B.values.voice, { key: 'only-on-b' });
  assert.equal(B.service.meta().voice.updated_by, ID.A);
  assert.equal(net.logs.length, 0, net.logs.join('\n'));
});

test('applyRemote on the main: only a value for a group it never had is taken, a tombstone or an older group is not', () => {
  const net = network();
  const { A } = net.nodes;
  mark(A, 'A', 5000);
  change(A, 'translate', { v: 'a' }, 6000);
  assert.equal(A.service.applyRemote('translate', { value: { v: 'x' }, updated_at: 99999, updated_by: ID.B }, ID.B), false);
  assert.equal(A.service.applyRemote('translate', { value: null, updated_at: 99999, updated_by: ID.B }, ID.B), false);
  assert.equal(A.service.applyRemote('voice', { value: null, updated_at: 99999, updated_by: ID.B }, ID.B), false, 'a tombstone is no value');
  assert.equal(A.service.applyRemote('voice', { value: { k: 1 }, updated_at: 10, updated_by: ID.B }, ID.B), true);
  assert.equal(A.service.applyRemote('voice', { value: { k: 2 }, updated_at: 99999, updated_by: ID.B }, ID.B), false, 'only the first');
  assert.deepEqual(A.values, { translate: { v: 'a' }, voice: { k: 1 } });
});

test('on an engine that is not the main: the main\'s value is taken whatever the time, other senders only if they relay what the main made', () => {
  const net = network({ names: ['A', 'B', 'C'], links: [['A', 'B'], ['B', 'C']] });
  const { B } = net.nodes;
  mark(B, 'A', 5000); // B knows A is the main
  change(B, 'translate', { v: 'own' }, 8000);
  const own = B.service.meta().translate;
  // From the main: older than ours, still taken. The same version changes nothing.
  assert.equal(B.service.applyRemote('translate', { value: { v: 'main' }, updated_at: 100, updated_by: ID.A }, ID.A), true);
  assert.deepEqual(B.values.translate, { v: 'main' });
  assert.equal(B.service.applyRemote('translate', { value: { v: 'main' }, updated_at: 100, updated_by: ID.A }, ID.A), false);
  // From another engine: a value that engine made is never taken; one the main made is, over a value the main did not make, even an older one.
  change(B, 'voice', { v: 'own-voice' }, 9000);
  assert.equal(B.service.applyRemote('voice', { value: { v: 'c' }, updated_at: 99999, updated_by: ID.C }, ID.C), false);
  assert.equal(B.service.applyRemote('voice', { value: { v: 'relayed' }, updated_at: 50, updated_by: ID.A }, ID.C), true);
  assert.deepEqual(B.values.voice, { v: 'relayed' });
  // Once it holds a value the main made, only a newer one of the main's is taken from a relay.
  assert.equal(B.service.applyRemote('voice', { value: { v: 'older' }, updated_at: 40, updated_by: ID.A }, ID.C), false);
  assert.equal(B.service.applyRemote('voice', { value: { v: 'newer' }, updated_at: 60, updated_by: ID.A }, ID.C), true);
  assert.deepEqual(own.updated_by, ID.B);
});

test('a chain: engines that are not linked to the main get only the values the main made, through the engine in between', async () => {
  const net = network({ names: ['A', 'B', 'C'], links: [['A', 'B'], ['B', 'C']] });
  const { A, B, C } = net.nodes;
  change(A, 'translate', { v: 'a' }, 5000);
  change(B, 'translate', { v: 'b' }, 6000);
  change(C, 'translate', { v: 'c-newest' }, 9000);
  change(C, 'voice', { v: 'c-voice' }, 9100); // the main has none: the first value that reaches it counts
  mark(A, 'A', 7000);
  await converge(net, 6);
  for (const node of [A, B, C]) assert.deepEqual(markOf(node), { instance_id: ID.A, name: 'A' }, `${node.name} knows the main`);
  assert.deepEqual(B.values.translate, { v: 'a' });
  assert.deepEqual(C.values.translate, { v: 'a' }, 'C is not linked to A: it gets the main\'s value through B, though its own is newer');
  assert.deepEqual(A.values.translate, { v: 'a' }, 'A never takes B\'s or C\'s');
  // C's voice value reaches A only through B, which relays what the main made: C -> B is not taken, so A never gets it, B and C keep theirs.
  assert.equal(A.values.voice, undefined, 'a value made by a non-main engine is not relayed');
  assert.deepEqual(C.values.voice, { v: 'c-voice' });
  assert.equal(B.values.voice, undefined);
  // A new change on the main goes down the chain.
  change(A, 'translate', { v: 'a2' }, 30000);
  await converge(net, 6);
  assert.deepEqual(C.values.translate, { v: 'a2' });
  // B and C never sent a core value to a non-main neighbour that the main did not make.
  assert.equal(net.logs.length, 0, net.logs.join('\n'));
});

test('the data groups keep the old rules when a main is set', async () => {
  const net = network({ names: ['A', 'B', 'C'], links: [['A', 'B'], ['B', 'C']] });
  const { A, B, C } = net.nodes;
  mark(A, 'A', 5000);
  change(A, 'task-list-devices', ['x'], 6000);
  change(C, 'task-list-devices', ['y'], 9000);
  await converge(net, 6);
  for (const node of [A, B, C]) assert.deepEqual(node.values['task-list-devices'], ['y'], `${node.name}: the later change wins, wherever it was made`);
  change(B, 'task-list-devices', ['z'], 12000);
  await converge(net, 6);
  for (const node of [A, B, C]) assert.deepEqual(node.values['task-list-devices'], ['z']);
});

test('an older peer keeps the old rules on its side: the main ignores its core pushes, except for a group it never had, and the mark is not sent to it', async () => {
  const net = network({ names: ['A', 'B'], old: ['B'] });
  const { A, B } = net.nodes;
  mark(A, 'A', 5000);
  change(A, 'translate', { v: 'a' }, 6000);
  change(B, 'translate', { v: 'b-newer' }, 9000);
  change(B, 'voice', { v: 'b-voice' }, 9100);
  await converge(net);
  assert.deepEqual(A.values.translate, { v: 'a' }, 'the main ignores the older peer\'s newer value');
  assert.deepEqual(A.values.voice, { v: 'b-voice' }, 'but takes a value for a group it never had');
  assert.deepEqual(B.values.translate, { v: 'b-newer' }, 'the older peer keeps its own: it does not know the rule');
  assert.equal(B.wire.some(entry => entry.includes('main')), false);
  assert.equal(net.logs.length, 0, net.logs.join('\n'));
});

test('switching the main: the new main\'s copy is the truth, and what it never had comes from the old one', async () => {
  const net = network();
  const { A, B } = net.nodes;
  mark(A, 'A', 5000);
  change(A, 'translate', { v: 'a' }, 6000);
  change(A, 'voice', { v: 'a-voice' }, 6100);
  await converge(net);
  assert.deepEqual(B.values, { translate: { v: 'a' }, voice: { v: 'a-voice' } });
  // B becomes the main (chosen on B's page): its own translate value is a different one and now counts; it never had `voice` of its own... it holds A's copy.
  change(B, 'translate', { v: 'b-own' }, 8000); // a local edit that the old rules refused to keep
  mark(B, 'B', 9000);
  await converge(net);
  assert.deepEqual(markOf(A), { instance_id: ID.B, name: 'B' });
  assert.deepEqual(A.values.translate, { v: 'b-own' }, 'the new main is the truth now');
  assert.deepEqual(A.values.voice, { v: 'a-voice' }, 'both hold the same voice value, nothing is wiped');
  assert.deepEqual(B.values.voice, { v: 'a-voice' });

  // A fresh engine as the new main: it never had a value, so the configuration is taken from the others, not wiped.
  const fresh = network({ names: ['A', 'B'] });
  change(fresh.nodes.A, 'translate', { v: 'kept' }, 6000);
  mark(fresh.nodes.B, 'B', 9000);
  await converge(fresh);
  assert.deepEqual(fresh.nodes.B.values.translate, { v: 'kept' });
  assert.deepEqual(fresh.nodes.A.values.translate, { v: 'kept' });
});

test('the view of the sync names the main and marks the core groups', async () => {
  const net = network({ names: ['A', 'B'] });
  const { A, B } = net.nodes;
  mark(A, 'A', 5000);
  await converge(net);
  const onB = B.service.view();
  assert.deepEqual(onB.main, { instance_id: ID.A, name: 'A', self: false, online: true });
  assert.deepEqual(A.service.view().main, { instance_id: ID.A, name: 'A', self: true, online: true });
  assert.deepEqual(onB.keys.filter(entry => entry.core).map(entry => entry.key), ['translate', 'voice']);
  assert.equal(onB.keys.find(entry => entry.key === 'task-list-devices').core, false);
  assert.equal(onB.keys.find(entry => entry.key === 'main-engine').core, false);
  B.peers[0].online = false;
  assert.equal(B.service.view().main.online, false);
  const none = network({ names: ['A', 'B'] }).nodes.A.service.view();
  assert.equal(none.main, null);
});

// ---- The registry ----

test('the registry marks exactly the core groups, and the mark is a plain group', () => {
  const registry = require('../services/settings-sync').defaultRegistry({ db: memoryDb(), sessionSecret: 'x' });
  const core = registry.filter(entry => entry.core).map(entry => entry.key).sort();
  assert.deepEqual(core, ['access-alerts', 'agent-backends', 'agent-config', 'agent-skills-wanted', 'apps-enabled', 'attention-summary', 'claude-backends', 'learn-enabled', 'learn-voice', 'notifier-plugins', 'notify-rules', 'oss', 'oss-agent-access', 'plugins-installed', 'shared-rules', 'translate', 'voice', 'widget-language']);
  const plain = registry.filter(entry => !entry.core).map(entry => entry.key).sort();
  assert.deepEqual(plain, ['agent-reports', 'android-skip-rules', 'attention-assignees', 'attention-guide', 'attention-steward', 'browser-bookmarks', 'browser-sites', 'browser-workflows', 'linked-answers', 'main-engine', 'restart-continue', 'task-list-devices', 'usage-memories-digest', 'usage-record', 'usage-time-record', 'vpn']);
  // Every group of the registry says what it is on the page (scope table).
  for (const entry of registry) assert.equal(require('../services/settings-sync').SCOPES[entry.key], 'shared', entry.key);
});

test('the mark adapter takes only an instance id and a name, and drops the rest', () => {
  const memory = memoryDb();
  assert.equal(mainEngineModule.exportForSync({ db: memory }), null);
  mainEngineModule.importFromSync({ db: memory }, 'owner', { instance_id: ID.A, name: '  K01  ', extra: 'x' });
  assert.deepEqual(mainEngineModule.exportForSync({ db: memory }), { instance_id: ID.A, name: 'K01' });
  assert.throws(() => mainEngineModule.importFromSync({ db: memory }, 'owner', { instance_id: 'not an id!' }), /INVALID_SYNC_VALUE/);
  assert.throws(() => mainEngineModule.importFromSync({ db: memory }, 'owner', 'text'), /INVALID_SYNC_VALUE/);
  mainEngineModule.importFromSync({ db: memory }, 'owner', null);
  assert.equal(mainEngineModule.exportForSync({ db: memory }), null);
});

// ---- The table and the refusal ----

test('the table lists the writes and the reads of every core group, and matches only the page\'s exact paths', () => {
  const writes = table.TABLE.filter(entry => entry.method !== 'GET');
  const groups = [...new Set(writes.map(entry => entry.group))].sort();
  assert.deepEqual(groups, ['access-alerts', 'agent-backends', 'agent-config', 'agent-skills-wanted', 'apps-enabled', 'attention-summary', 'claude-backends', 'learn-enabled', 'learn-voice', 'notifier-plugins', 'notify-rules', 'oss', 'oss-agent-access', 'plugins-installed', 'shared-rules', 'translate', 'voice', 'widget-language']);
  const core = require('../services/settings-sync').defaultRegistry({ db: memoryDb(), sessionSecret: 'x' }).filter(entry => entry.core).map(entry => entry.key).sort();
  assert.deepEqual(groups, core, 'every core group has a write route in the table');
  for (const group of core) assert.ok(table.TABLE.some(entry => entry.method === 'GET' && entry.group === group), `${group} has a read route`);
  assert.ok(table.find('PUT', '/translate/config'));
  assert.ok(table.find('DELETE', '/oss/config'));
  assert.ok(table.find('PUT', '/attention/plugins/webhook/config'));
  assert.ok(table.find('POST', '/plugin-market/installed/seed'), 'the first-run seed of an engine goes to the main engine');
  assert.equal(table.find('GET', '/plugin-market/status'), null, 'each engine\'s own plugins are read on that engine');
  assert.equal(table.find('PUT', '/apps/maps').group, 'apps-enabled', 'which apps are on is chosen on the main engine; a write that names `pinned` is not (test/apps-enabled.test.js)');
  assert.equal(table.find('POST', '/plugin-market/retry/word-count'), null);
  assert.equal(table.find('PUT', '/attention/plugins/telegram/config'), null, 'Telegram stays on each device');
  assert.equal(table.find('POST', '/translate'), null, 'using a service is not a setting');
  assert.equal(table.find('POST', '/oss/test'), null);
  assert.equal(table.find('PUT', '/agent-config/servers/3'), null, 'the per-server overrides stay on each engine');
  assert.equal(table.find('POST', '/agent-config/push'), null);
  assert.equal(table.find('PUT', '/translate/config/'), null, 'exact paths');
  assert.equal(table.find('PUT', '/Translate/config'), null);
  assert.equal(table.find('PUT', '/translate/../auth/settings'), null);
  assert.equal(table.find('PUT', '/translate/config?x=1'), null);
  assert.equal(table.find('PUT', '/auth/settings'), null);
  assert.equal(table.find('GET', '/'), null);
  assert.equal(table.find(undefined, '/translate/config'), null);
  // The window's settings: only `language` is shared, and only it is passed on.
  const widget = table.find('PUT', '/attention/widget/settings');
  assert.deepEqual(table.bodyFor(widget, { language: 'zh', enabled: true, hotkeys: false }), { language: 'zh' });
  // Only the query names an entry lists are passed on, each with one short plain value; the other routes pass on no query at all.
  const remove = table.find('DELETE', '/oss/config');
  assert.equal(table.queryFor(remove, { provider: 'cos', other: 'x' }), '?provider=cos');
  assert.equal(table.queryFor(remove, '?provider=oss&x=1'), '?provider=oss');
  assert.equal(table.queryFor(remove, { provider: ['a', 'b'] }), '', 'a repeated name is not a plain value');
  assert.equal(table.queryFor(remove, { provider: 'a b&c' }), '');
  assert.equal(table.queryFor(remove, {}), '');
  assert.equal(table.queryFor(table.find('PUT', '/translate/config'), { provider: 'cos' }), '');
  assert.equal(table.isCoreWrite('PUT', '/attention/widget/settings', { enabled: true }), null);
  assert.ok(table.isCoreWrite('PUT', '/attention/widget/settings', { enabled: true, language: 'en' }));
  // The refusal reads the path as Express does.
  assert.ok(table.isCoreWrite('PUT', '/Translate/CONFIG/', {}));
  assert.equal(table.isCoreWrite('GET', '/translate/config', {}), null);
  assert.equal(table.isCoreWrite('PUT', '/attention/plugins/Telegram/config', {}), null);
});

function refusalApp(state) {
  const service = { mark: () => state.mark, named: () => ({ ...state.mark, name: 'K01' }), selfId: () => ID.B };
  const app = express();
  app.use(express.json());
  app.use('/api', createMainEngineOnly({ mainEngine: () => service }));
  app.use('/api', (req, res) => res.json({ reached: true, method: req.method, path: req.path }));
  return app;
}

test('a write of a core setting on an engine that is not the main one is refused with the main named; reads, other routes and the main itself pass', async () => {
  const state = { mark: null };
  const base = await listen(refusalApp(state));
  const put = (route, body = {}) => call(base, 'PUT', `/api${route}`, body);
  assert.equal((await put('/translate/config')).status, 200, 'no main: everything passes');
  state.mark = { instance_id: ID.A, name: 'stale name' };
  const refused = await put('/translate/config', { apiKey: 'sk-secret' });
  assert.deepEqual([refused.status, refused.body], [409, { error: 'MAIN_ENGINE_ONLY', main: { instance_id: ID.A, name: 'K01' } }]);
  assert.equal(refused.text.includes('sk-secret'), false);
  for (const [method, route] of [['DELETE', '/oss/config'], ['PUT', '/oss/agent-access'], ['PUT', '/agent-config/defaults'], ['PUT', '/attention/settings/summary'], ['PUT', '/attention-notify/config'],
    ['PUT', '/attention/plugins/webhook/config'], ['PUT', '/access/settings'], ['PUT', '/claude-backends/settings'], ['PUT', '/agent-backends/settings'], ['PUT', '/learn/speech/bailian-key'], ['DELETE', '/learn/speech/bailian-key'],
    ['PUT', '/speech/config'], ['PUT', '/TRANSLATE/Config/']]) {
    assert.equal((await call(base, method, `/api${route}`, {})).status, 409, `${method} ${route}`);
  }
  assert.equal((await call(base, 'PUT', '/api/attention/widget/settings', { language: 'zh' })).status, 409);
  assert.equal((await call(base, 'PUT', '/api/attention/widget/settings', { enabled: true })).status, 200, 'the window switch is the device\'s own');
  assert.equal((await call(base, 'GET', '/api/translate/config')).status, 200, 'reads pass');
  assert.equal((await call(base, 'POST', '/api/translate', { text: 'hi' })).status, 200, 'using the service passes');
  assert.equal((await call(base, 'PUT', '/api/attention/plugins/telegram/config', {})).status, 200, 'Telegram is per device');
  assert.equal((await call(base, 'PUT', '/api/agent-config/servers/3', {})).status, 200);
  state.mark = { instance_id: ID.B, name: 'me' }; // this engine is the main
  assert.equal((await put('/translate/config')).status, 200);
});

// ---- The sealed forwarding ----

test('the request and the answer travel sealed under a key of their own; a wrong key, another direction or another link fails closed', async () => {
  const net = network({ names: ['A', 'B'] });
  const { A, B } = net.nodes;
  mark(A, 'A', 5000);
  mark(B, 'A', 5000);
  const secret = 'sk-forwarded-SECRET-1';
  B.wire = [];
  const sent = [];
  const original = B.request;
  B.request = (baseUrl, route, token, opts) => { if (opts && opts.body) sent.push(JSON.stringify(opts.body)); return original(baseUrl, route, token, opts); };
  B.main = createMainEngine({
    db: B.db, settingsSync: B.service, serviceLinks: B.links, request: B.request, identity: () => ({ instance_id: B.id, name: 'B' }),
    runLocal: async () => { throw new Error('no local run on B'); },
  });
  const answer = await B.main.forward({ method: 'PUT', path: '/translate/config', body: { provider: 'deepseek', apiKey: secret } });
  assert.deepEqual(answer, { status: 200, body: { ok: true, saved: { provider: 'deepseek', apiKey: secret } } });
  assert.deepEqual(A.ran, [{ method: 'PUT', path: '/translate/config', query: '', body: { provider: 'deepseek', apiKey: secret } }]);
  assert.equal(sent.some(text => text.includes(secret)), false, 'the secret is only inside the envelope');
  assert.equal(sent.some(text => text.includes('/translate/config')), false, 'the path is sealed too');

  // The envelope: the key of this feature, the direction, the sender and the link.
  const linkKey = A.service.linkKey(A.peers[0], B.service.publicKey());
  const key = mainKeyFrom(linkKey);
  const link = A.peers[0].id;
  const envelope = seal(key, { method: 'PUT', path: '/translate/config', body: { apiKey: secret } }, aadOf('request', ID.B, link));
  assert.equal(JSON.stringify(envelope).includes(secret), false);
  assert.equal(open(key, envelope, aadOf('request', ID.B, link)).body.apiKey, secret);
  const fails = fn => assert.throws(fn, error => error.message === 'SETTINGS_SYNC_DECRYPT_FAILED' && error.statusCode === 400 && !String(error.stack).includes(secret));
  fails(() => open(key, envelope, aadOf('response', ID.B, link)));
  fails(() => open(key, envelope, aadOf('request', ID.A, link)));
  fails(() => open(key, envelope, aadOf('request', ID.B, 'another-link')));
  fails(() => open(linkKey, envelope, aadOf('request', ID.B, link))); // the sync's own key does not open it
  fails(() => open(mainKeyFrom(Buffer.alloc(32, 7)), envelope, aadOf('request', ID.B, link)));
  assert.notDeepEqual(mainKeyFrom(linkKey), linkKey);

  // The main refuses what it cannot open, and says nothing about the content.
  const given = { instance_id: ID.B, public_key: B.service.publicKey(), sealed: envelope };
  const allowed = { table: table.find, bodyFor: table.bodyFor };
  await assert.rejects(A.main.serve({ id: link, peer_instance_id: ID.B }, { ...given, sealed: seal(key, {}, aadOf('response', ID.B, link)) }, allowed), error => error.message === 'SETTINGS_SYNC_DECRYPT_FAILED');
  await assert.rejects(A.main.serve({ id: link, peer_instance_id: ID.B }, { ...given, instance_id: ID.C }, allowed), error => error.message === 'INVALID_MAIN_SETTINGS');
  await assert.rejects(A.main.serve({ id: link, peer_instance_id: ID.B }, { ...given, public_key: 'short' }, allowed), error => error.message === 'SETTINGS_SYNC_BAD_KEY');
  await assert.rejects(A.main.serve({ id: 'not-a-link', peer_instance_id: ID.B }, given, allowed), error => error.message === 'LINKED_ONLY' && error.statusCode === 403);
  assert.equal(A.ran.length, 1, 'nothing ran for the refused ones');
});

test('the main engine runs only the routes of the table, cuts the body to the named fields, and answers its own status; a peer that is not the main refuses', async () => {
  const net = network({ names: ['A', 'B'], runs: (node, call) => (call.path === '/oss/config' ? { status: 400, body: { error: 'VALIDATION_FAILED' } } : { status: 200, body: { ok: true } }) });
  const { A, B } = net.nodes;
  mark(A, 'A', 5000);
  mark(B, 'A', 5000);
  assert.deepEqual(await B.main.forward({ method: 'PUT', path: '/attention/widget/settings', body: { language: 'zh', enabled: true } }), { status: 200, body: { ok: true } });
  assert.deepEqual(A.ran[0], { method: 'PUT', path: '/attention/widget/settings', query: '', body: { language: 'zh' } });
  // The query of a route that lists one travels sealed and is checked again on the main: removing one storage service removes only that one there.
  await B.main.forward({ method: 'DELETE', path: '/oss/config', query: '?provider=cos&extra=1', body: undefined });
  assert.deepEqual(A.ran.at(-1), { method: 'DELETE', path: '/oss/config', query: '?provider=cos', body: null });
  assert.deepEqual(await B.main.forward({ method: 'PUT', path: '/oss/config', body: {} }), { status: 400, body: { error: 'VALIDATION_FAILED' } }, 'its own refusal keeps its status');
  // Outside the table: a sealed 404 from the main, and nothing runs.
  const before = A.ran.length;
  assert.deepEqual(await B.main.forward({ method: 'PUT', path: '/auth/settings', body: { work_dir: '/' } }), { status: 404, body: { error: 'MAIN_SETTING_NOT_ALLOWED' } });
  assert.deepEqual(await B.main.forward({ method: 'POST', path: '/translate', body: { text: 'x' } }), { status: 404, body: { error: 'MAIN_SETTING_NOT_ALLOWED' } });
  assert.equal(A.ran.length, before);
  // A is asked by B, but only B believes A is the main when A itself does not know it yet.
  mainEngineModule.importFromSync({ db: A.db }, 'owner', null);
  await assert.rejects(B.main.forward({ method: 'PUT', path: '/translate/config', body: {} }), error => error.message === 'NOT_MAIN_ENGINE' && error.statusCode === 409);
});

test('forwarding: no main, no link and a link that is away map to the documented errors; the main itself runs it locally', async () => {
  const net = network({ names: ['A', 'B', 'C'], links: [['A', 'B']] });
  const { A, B, C } = net.nodes;
  await assert.rejects(B.main.forward({ method: 'PUT', path: '/translate/config', body: {} }), error => error.message === 'MAIN_ENGINE_NOT_SET' && error.statusCode === 409);
  mark(C, 'A', 5000); // C knows A is the main but has no link to it
  await assert.rejects(C.main.forward({ method: 'PUT', path: '/translate/config', body: {} }), error => error.message === 'MAIN_ENGINE_NOT_LINKED' && error.statusCode === 409);
  mark(B, 'A', 5000);
  B.peers[0].online = false;
  await assert.rejects(B.main.forward({ method: 'PUT', path: '/translate/config', body: {} }), error => error.message === 'REMOTE_OFFLINE' && error.statusCode === 502);
  B.peers[0].online = true;
  // A transport error and an unauthorized link.
  const original = B.request;
  for (const [thrown, code] of [[Object.assign(new Error('REMOTE_TIMEOUT'), {}), 'REMOTE_TIMEOUT'], [Object.assign(new Error('ECONN weird text'), {}), 'ENGINE_OFFLINE'], [Object.assign(new Error('REMOTE_HTTP_401'), { statusCode: 401 }), 'ENGINE_UNAUTHORIZED']]) {
    const noted = [];
    B.links.noteUnauthorized = id => noted.push(id);
    const failing = createMainEngine({ db: B.db, settingsSync: B.service, serviceLinks: B.links, request: () => Promise.reject(thrown), identity: () => ({ instance_id: B.id, name: 'B' }) });
    await assert.rejects(failing.forward({ method: 'PUT', path: '/translate/config', body: {} }), error => error.message === code && error.statusCode === 502, code);
    if (code === 'ENGINE_UNAUTHORIZED') assert.deepEqual(noted, [1]);
  }
  // An older main (no such route): MAIN_ENGINE_UNSUPPORTED.
  const older = createMainEngine({
    db: B.db, settingsSync: B.service, serviceLinks: B.links, identity: () => ({ instance_id: B.id, name: 'B' }),
    request: (baseUrl, route, token, opts) => (route.startsWith('/v1/main-settings') ? Promise.reject(Object.assign(new Error('REMOTE_HTTP_404'), { statusCode: 404 })) : original(baseUrl, route, token, opts)),
  });
  await assert.rejects(older.forward({ method: 'PUT', path: '/translate/config', body: {} }), error => error.message === 'MAIN_ENGINE_UNSUPPORTED' && error.statusCode === 501);
  // The main's own refusal with its code passes through.
  const peerRefusal = createMainEngine({
    db: B.db, settingsSync: B.service, serviceLinks: B.links, identity: () => ({ instance_id: B.id, name: 'B' }),
    request: (baseUrl, route, token, opts) => (route.startsWith('/v1/main-settings') ? Promise.reject(Object.assign(new Error('LINKED_ONLY'), { statusCode: 403, peerBody: { error: 'LINKED_ONLY' } })) : original(baseUrl, route, token, opts)),
  });
  await assert.rejects(peerRefusal.forward({ method: 'PUT', path: '/translate/config', body: {} }), error => error.message === 'LINKED_ONLY' && error.statusCode === 403);
  // On the main itself nothing travels.
  A.wire = [];
  assert.deepEqual(await A.main.forward({ method: 'PUT', path: '/translate/config', body: { a: 1 } }).catch(error => error.message), 'MAIN_ENGINE_NOT_SET');
  mark(A, 'A', 6000);
  assert.deepEqual(await A.main.forward({ method: 'PUT', path: '/translate/config', body: { a: 1 } }), { status: 200, body: { ok: true, saved: { a: 1 } } });
  assert.deepEqual(A.wire, []);
});

// ---- The in-process dispatch ----

test('dispatch runs a request through the routers with a session user, a parsed body and no socket, and answers status and body', async () => {
  const router = express.Router();
  router.use(express.json());
  router.use((req, res, next) => (req.session && req.session.user ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' })));
  router.put('/config', (req, res) => res.json({ by: req.session.user.login, got: req.body, origin: req.get('x-requested-with') }));
  router.delete('/config', (req, res) => (req.query.provider ? res.json({ removed: req.query.provider }) : res.status(204).end()));
  router.get('/boom', () => { throw new Error('a secret sk-123 in an error'); });
  router.get('/text', (req, res) => res.type('text/plain').send('plain'));
  const app = createInnerApp([['/translate', router]], { owner: () => ({ login: 'owner' }) });
  assert.deepEqual(await dispatch(app, { method: 'PUT', path: '/translate/config', body: { provider: 'x', n: [1, 2] } }), { status: 200, body: { by: 'owner', got: { provider: 'x', n: [1, 2] }, origin: 'XMLHttpRequest' } });
  assert.deepEqual(await dispatch(app, { method: 'DELETE', path: '/translate/config' }), { status: 204, body: null });
  assert.deepEqual(await dispatch(app, { method: 'DELETE', path: '/translate/config', query: '?provider=cos' }), { status: 200, body: { removed: 'cos' } }, 'the query reaches the router');
  assert.deepEqual(await dispatch(app, { method: 'GET', path: '/nothing' }), { status: 404, body: { error: 'MAIN_SETTING_NOT_ALLOWED' } });
  const boom = await dispatch(app, { method: 'GET', path: '/translate/boom' });
  assert.equal(boom.status, 500);
  assert.equal(JSON.stringify(boom).includes('sk-123'), false);
  assert.deepEqual(await dispatch(app, { method: 'GET', path: '/translate/text' }), { status: 200, body: null }, 'only JSON is passed on');
});

// ---- The page routes ----

test('GET and PUT /api/main-engine: the candidates, why one cannot be chosen, and the choice that goes through the save hook', async () => {
  const net = network({ names: ['A', 'B', 'C'], links: [['A', 'B'], ['A', 'C']], old: ['C'], company: [] });
  const { A, B } = net.nodes;
  const changed = [];
  const off = require('../services/settings-sync-store').onSettingChanged(group => changed.push(group));
  try {
    const app = express();
    app.use(express.json());
    app.use('/api/main-engine', createMainEngineRouter({ mainEngine: () => A.main }));
    const base = await listen(app);
    const first = await call(base, 'GET', '/api/main-engine');
    assert.equal(first.status, 200);
    assert.equal(first.body.main, null);
    assert.deepEqual(first.body.candidates.map(entry => [entry.name, entry.self, entry.online, entry.supported, entry.company_computer, entry.reason]), [
      ['A', true, true, true, false, null], ['B', false, true, true, false, null], ['C', false, true, false, false, 'unsupported']]);
    assert.equal(first.body.candidates.find(entry => entry.name === 'B').instance_id, ID.B);

    assert.deepEqual((await call(base, 'PUT', '/api/main-engine', { instance_id: 'who' })).body, { error: 'VALIDATION_FAILED' });
    assert.deepEqual((await call(base, 'PUT', '/api/main-engine', {})).body, { error: 'VALIDATION_FAILED' });
    assert.deepEqual((await call(base, 'PUT', '/api/main-engine', { instance_id: 'not an id!' })).body, { error: 'VALIDATION_FAILED' });
    assert.deepEqual((await call(base, 'PUT', '/api/main-engine', { instance_id: ID.C })).body, { error: 'MAIN_ENGINE_UNSUPPORTED' });
    assert.deepEqual(changed, []);

    const set = await call(base, 'PUT', '/api/main-engine', { instance_id: ID.B });
    assert.equal(set.status, 200, set.text);
    assert.deepEqual(set.body.main, { instance_id: ID.B, name: 'B', self: false, online: true, linked: true, supported: true });
    assert.deepEqual(changed, ['main-engine'], 'the normal save hook');
    assert.equal(A.service.mainId(), ID.B);
    assert.equal(A.service.meta()['main-engine'].updated_by, ID.A, 'it has a version at once');
    // It syncs: B learns it.
    await converge(net, 2);
    assert.equal(B.service.mainId(), ID.B);
    // Choosing it again changes nothing; choosing this engine is possible too.
    assert.equal((await call(base, 'PUT', '/api/main-engine', { instance_id: ID.A })).body.main.self, true);
    // Offline engines are still choosable and show as offline.
    A.peers[0].online = false;
    const offline = await call(base, 'GET', '/api/main-engine');
    assert.equal(offline.body.candidates.find(entry => entry.name === 'B').online, false);
    assert.equal((await call(base, 'PUT', '/api/main-engine', { instance_id: ID.B })).status, 200);
  } finally { off(); }
  // A company computer cannot be the main engine, and neither can an engine whose sync is off.
  const company = network({ names: ['A', 'B'], company: ['B'] });
  const app2 = express();
  app2.use(express.json());
  app2.use('/api/main-engine', createMainEngineRouter({ mainEngine: () => company.nodes.A.main }));
  const base2 = await listen(app2);
  const listed = (await call(base2, 'GET', '/api/main-engine')).body.candidates.find(entry => entry.name === 'B');
  assert.deepEqual([listed.company_computer, listed.reason], [true, 'company_computer']);
  assert.deepEqual((await call(base2, 'PUT', '/api/main-engine', { instance_id: ID.B })).body, { error: 'MAIN_ENGINE_COMPANY' });
  const self = express();
  self.use(express.json());
  const selfCompany = network({ names: ['A'], links: [], company: ['A'] });
  self.use('/api/main-engine', createMainEngineRouter({ mainEngine: () => selfCompany.nodes.A.main }));
  assert.deepEqual((await call(await listen(self), 'PUT', '/api/main-engine', { instance_id: ID.A })).body, { error: 'MAIN_ENGINE_COMPANY' });
  // A main this engine has no link to is shown with what is known.
  const alone = network({ names: ['A', 'B'], links: [['A', 'B']] });
  mark(alone.nodes.A, 'C', 5000);
  alone.nodes.A.registry.find(entry => entry.key === 'main-engine').write('owner', { instance_id: ID.C, name: 'C01' });
  const shown = await alone.nodes.A.main.view();
  assert.deepEqual(shown.main, { instance_id: ID.C, name: 'C01', self: false, online: false, linked: false, supported: null });
});

test('/api/main-settings forwards a listed route to the main engine, refuses the others, and answers the documented errors', async () => {
  const net = network({ names: ['A', 'B'], runs: (node, call) => ({ status: 200, body: { ran: call.path, name: node.name } }) });
  const { A, B } = net.nodes;
  const make = node => { const app = express(); app.use(express.json()); app.use('/api/main-settings', createMainSettingsRouter({ mainEngine: () => node.main, syncEnabled: () => true })); return listen(app); };
  const [urlA, urlB] = [await make(A), await make(B)];
  assert.deepEqual((await call(urlB, 'PUT', '/api/main-settings/translate/config', {})).body, { error: 'MAIN_ENGINE_NOT_SET' });
  assert.equal((await call(urlB, 'PUT', '/api/main-settings/translate/config', {})).status, 409);
  mark(A, 'A', 5000);
  mark(B, 'A', 5000);
  const forwarded = await call(urlB, 'PUT', '/api/main-settings/translate/config', { apiKey: 'sk-1' });
  assert.deepEqual([forwarded.status, forwarded.body], [200, { ran: '/translate/config', name: 'A' }], 'it ran on the main');
  assert.equal(B.ran.length, 0);
  assert.deepEqual((await call(urlB, 'GET', '/api/main-settings/oss/config')).body, { ran: '/oss/config', name: 'A' });
  assert.deepEqual((await call(urlA, 'PUT', '/api/main-settings/translate/config', {})).body, { ran: '/translate/config', name: 'A' }, 'on the main it runs locally');
  for (const route of ['/auth/settings', '/translate', '/attention/plugins/telegram/config', '/translate/config/', '/translate/../auth/me']) {
    const refused = await call(urlB, 'PUT', `/api/main-settings${route}`, {});
    assert.deepEqual([refused.status, refused.body], [404, { error: 'MAIN_SETTING_NOT_ALLOWED' }], route);
  }
  assert.equal((await call(urlB, 'POST', '/api/main-settings/translate/config', {})).status, 404);
  B.peers[0].online = false;
  assert.deepEqual((await call(urlB, 'PUT', '/api/main-settings/translate/config', {})).body, { error: 'REMOTE_OFFLINE' });
  assert.equal((await call(urlB, 'PUT', '/api/main-settings/translate/config', {})).status, 502);
  B.peers.length = 0;
  const unlinked = await call(urlB, 'PUT', '/api/main-settings/translate/config', {});
  assert.deepEqual([unlinked.status, unlinked.body], [409, { error: 'MAIN_ENGINE_NOT_LINKED' }]);
});

test('/v1/main-settings takes only a live service-link token and answers sealed', async () => {
  const net = network({ names: ['A', 'B'] });
  const { A, B } = net.nodes;
  mark(A, 'A', 5000);
  const links = { linkForToken: id => (id === 1 ? { id: A.peers[0].id, revoked: false, peer_instance_id: ID.B } : id === 2 ? { id: A.peers[0].id, revoked: true } : null) };
  const app = express();
  app.use(express.json());
  app.use('/v1/main-settings', createEngineMainSettingsRouter({
    mainEngine: () => A.main, serviceLinks: () => links, syncEnabled: () => true,
    requireEngineAuth: () => (req, res, next) => { const id = Number(req.get('x-token')); if (!id) return res.status(401).json({ error: 'UNAUTHORIZED' }); req.engineAuth = { tokenId: id }; next(); },
  }));
  const base = await listen(app);
  const post = (token, body) => fetch(`${base}/v1/main-settings`, { method: 'POST', headers: { ...HEADERS, ...(token ? { 'x-token': String(token) } : {}) }, body: JSON.stringify(body) }).then(async response => ({ status: response.status, body: await response.json() }));
  assert.equal((await post(null, {})).status, 401);
  assert.deepEqual(await post(3, {}), { status: 403, body: { error: 'LINKED_ONLY' } });
  assert.deepEqual(await post(2, {}), { status: 403, body: { error: 'LINKED_ONLY' } });
  const key = mainKeyFrom(A.service.linkKey(A.peers[0], B.service.publicKey()));
  const sealed = seal(key, { method: 'PUT', path: '/translate/config', body: { apiKey: 'sk-route-SECRET' } }, aadOf('request', ID.B, A.peers[0].id));
  const ok = await post(1, { instance_id: ID.B, public_key: B.service.publicKey(), sealed });
  assert.equal(ok.status, 200);
  assert.equal(JSON.stringify(ok.body).includes('sk-route-SECRET'), false);
  assert.deepEqual(open(key, ok.body.sealed, aadOf('response', ID.A, A.peers[0].id)), { status: 200, body: { ok: true, saved: { apiKey: 'sk-route-SECRET' } } });
  const broken = await post(1, { instance_id: ID.B, public_key: B.service.publicKey(), sealed: { ...sealed, tag: Buffer.alloc(16).toString('base64url') } });
  assert.deepEqual([broken.status, broken.body], [400, { error: 'SETTINGS_SYNC_DECRYPT_FAILED' }]);
  assert.deepEqual((await post(1, {})).body, { error: 'SETTINGS_SYNC_BAD_KEY' });
});

test('the capability is listed in the info of this engine unless the sync is off', () => {
  assert.equal(mainEngineModule.CAPABILITY, 'settings:main');
  assert.equal(MAIN_CAPABILITY, 'settings:main');
  assert.ok(require('../services/version-skew').SHARED_CAPABILITIES.includes('settings:main'));
});

// ---- Two real services over a real link ----

function spawnService(t, env) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-main-engine-real-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: serverEnv({ TAGENT_HOME: '', HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', T_AGENT_DATA_DIR: temp, T_AGENT_DB_PATH: path.join(temp, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', ACCESS_MODE: 'local', ...env }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { output: '', temp };
  child.stderr.on('data', chunk => { state.output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    fs.rmSync(temp, { recursive: true, force: true });
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no start: ${state.output}`)), 20000);
    child.stdout.on('data', chunk => {
      state.output += chunk;
      const match = state.output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (match && !state.url) { clearTimeout(timer); state.url = `http://127.0.0.1:${match[1]}`; resolve(state); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`exited ${code}: ${state.output}`)); });
  });
}

test('two real services over a real link: the main is chosen, the other refuses a write, forwards it to the main, and gets it back', { timeout: 150000 }, async t => {
  const [serverA, serverB] = await Promise.all([
    spawnService(t, { ENGINE_NAME: 'engine-a', SESSION_SECRET: 'main-a-session-secret-main-a-session-secret' }),
    spawnService(t, { ENGINE_NAME: 'engine-b', SESSION_SECRET: 'main-b-session-secret-main-b-session-secret' }),
  ]);
  const a = (method, route, body) => call(serverA.url, method, route, body);
  const b = (method, route, body) => call(serverB.url, method, route, body);
  const SECRETS = ['sk-main-translate-SECRET-1', 'sk-main-b-SECRET-2', 'oss-main-SECRET-3'];

  const made = await a('POST', '/api/service-links/code', {});
  assert.equal((await b('POST', '/api/service-links/join', { url: serverA.url, code: made.body.code, confirm: true })).status, 201);
  const info = await until(async () => {
    const answer = await b('GET', '/api/main-engine');
    return answer.body.candidates.length === 2 && answer.body.candidates.every(entry => entry.supported === true) ? answer.body : null;
  }, 'B lists A as a candidate', 30000);
  assert.equal(info.main, null);
  const idA = info.candidates.find(entry => !entry.self).instance_id;
  const idB = info.candidates.find(entry => entry.self).instance_id;

  // Before a main exists everything works as before.
  assert.equal((await b('PUT', '/api/translate/config', { provider: 'deepseek', apiKey: SECRETS[1], model: 'deepseek-flash' })).status, 200);
  await until(async () => (await a('GET', '/api/translate/config')).body.hasApiKey === true, 'the translation of B reaches A', 30000);
  assert.equal((await b('PUT', '/api/main-settings/translate/config', {})).status, 409, 'no main yet: nothing to forward to');

  // B chooses A as the main. Both learn it.
  const chosen = await b('PUT', '/api/main-engine', { instance_id: idA });
  assert.equal(chosen.status, 200, chosen.text);
  assert.deepEqual([chosen.body.main.self, chosen.body.main.linked, chosen.body.main.online], [false, true, true]);
  await until(async () => { const answer = await a('GET', '/api/main-engine'); return answer.body.main && answer.body.main.self === true; }, 'A knows it is the main', 30000);
  const syncView = (await b('GET', '/api/settings-sync')).body;
  assert.equal(syncView.main.instance_id, idA);
  assert.equal(syncView.keys.find(entry => entry.key === 'translate').core, true);
  assert.equal(syncView.keys.find(entry => entry.key === 'browser-sites').core, false);

  // B refuses to write a core setting itself, and names the main; A, the main, still accepts it.
  const refused = await b('PUT', '/api/translate/config', { provider: 'glm', apiKey: SECRETS[0], model: 'glm-5.3-flash' });
  assert.deepEqual([refused.status, refused.body.error, refused.body.main.instance_id, refused.body.main.name], [409, 'MAIN_ENGINE_ONLY', idA, 'engine-a']);
  assert.equal(refused.text.includes(SECRETS[0]), false);
  assert.equal((await b('GET', '/api/translate/config')).body.provider, 'deepseek', 'nothing was saved on B');
  assert.equal((await b('PUT', '/api/oss/agent-access', { enabled: false })).status, 409);
  assert.equal((await b('PUT', '/api/attention/plugins/telegram/config', { enabled: false })).status !== 409, true, 'Telegram is per device');
  assert.equal((await b('PUT', '/auth/settings', { work_dir: path.join(serverB.temp, 'work') })).status, 200, 'device settings are not touched');

  // The write goes to the main, which saves and distributes it; B gets it back as a copy.
  const forwarded = await b('PUT', '/api/main-settings/translate/config', { provider: 'glm', apiKey: SECRETS[0], model: 'glm-5.3-flash' });
  assert.equal(forwarded.status, 200, forwarded.text);
  assert.equal((await a('GET', '/api/translate/config')).body.provider, 'glm', 'saved on the main');
  assert.equal(forwarded.body.provider, 'glm', 'the main\'s own answer comes back');
  await until(async () => (await b('GET', '/api/translate/config')).body.provider === 'glm', 'the main\'s value comes back to B', 30000);
  const read = await b('GET', '/api/main-settings/translate/config');
  assert.equal(read.status, 200);
  assert.equal(read.body.provider, 'glm');
  assert.equal(JSON.stringify(read.body).includes(SECRETS[0]), false, 'a read never holds the key');

  // More routes: OSS (provider COS too), the tcli switch, and a refused route.
  assert.equal((await b('PUT', '/api/main-settings/oss/config', { enabled: true, region: 'oss-cn-hangzhou', bucket: 'main-bucket', accessKeyId: 'LTAI-main', accessKeySecret: SECRETS[2] })).status, 200);
  assert.equal((await b('PUT', '/api/main-settings/oss/agent-access', { enabled: false })).status, 200);
  await until(async () => (await b('GET', '/api/oss/config')).body.bucket === 'main-bucket', 'OSS comes back to B', 30000);
  await until(async () => (await b('GET', '/api/oss/agent-access')).body.enabled === false, 'the tcli switch comes back to B', 30000);
  assert.deepEqual((await b('PUT', '/api/main-settings/auth/settings', { work_dir: '/' })).body, { error: 'MAIN_SETTING_NOT_ALLOWED' });
  assert.equal((await b('GET', '/auth/me')).body.work_dir !== undefined, true);
  assert.equal(((await a('GET', '/auth/me')).body.work_dir || null) === path.join(serverB.temp, 'work'), false, 'a device setting never goes to the main');
  // A write made on the main directly is distributed as usual.
  assert.equal((await a('PUT', '/api/attention-notify/config', { callDelayMinutes: 7 })).status, 200);
  await until(async () => (await b('GET', '/api/attention-notify/config')).body.rules.callDelayMinutes === 7, 'the notify rules reach B', 30000);

  // The main goes away: B is told so, and can still make itself the main.
  const exposed = [serverA.output, serverB.output, JSON.stringify(syncView)].join('\n');
  for (const secret of SECRETS) assert.equal(exposed.includes(secret), false, 'no secret in the logs');
  const back = await b('PUT', '/api/main-engine', { instance_id: idB });
  assert.equal(back.status, 200);
  assert.equal(back.body.main.self, true);
  assert.equal((await b('PUT', '/api/translate/config', { provider: 'deepseek', apiKey: SECRETS[1], model: 'deepseek-flash' })).status, 200, 'B is the main now and writes itself');
  await until(async () => (await a('GET', '/api/translate/config')).body.provider === 'deepseek', 'the new main\'s value reaches A', 30000);
  assert.equal((await a('PUT', '/api/translate/config', { provider: 'glm', apiKey: SECRETS[0], model: 'glm-5.3-flash' })).status, 409);
});
