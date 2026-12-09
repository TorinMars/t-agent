// "Plugins on every device" (services/plugins-everywhere.js, "Plugins on every device" in docs/design/plugin-market.md): the shared list of the market's
// plugins and its validation, the merge per plugin (two engines that change the list at the same time lose nothing, also through two real settings sync
// services), how each engine reconciles itself with the list (install, remove, failure and Retry, an engine that was offline, built-in plugins and
// linked folders never touched), the first-run start (the union of what the engines had) and the routes. The market is a stand-in: nothing is fetched.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const shared = require('../services/plugins-everywhere');
const syncStore = require('../services/settings-sync-store');
const { createSettingsSync, CAPABILITY } = require('../services/settings-sync');
const { createPluginMarketRouter } = require('../routes/plugin-market');

const QUIET = { info() {}, warn() {} };
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const COMMIT = 'a'.repeat(40);
const COMMIT_2 = 'b'.repeat(40);

function memoryDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
}

// A market with the shape of services/attention-market.js: prepare + install with confirm, remove, installed(). `index` names what the indexes list;
// `failing` names that fail to download.
function fakeMarket({ clock, index = { 'word-count': 'notifier', 'jira-listener': 'listener', 'lint-pack': 'vscode' }, failing = new Set(), commit = () => COMMIT } = {}) {
  const plugins = new Map();
  const prepared = new Map();
  const calls = [];
  const builtIn = [{ name: 'claude', kind: 'listener', version: '1.0.0' }, { name: 'email', kind: 'notifier', version: '1.0.0' }];
  const put = (name, kind, source, extra = {}) => plugins.set(name, {
    name, kind, version: '1.0.0', origin: source.type === 'link' ? 'link' : source.type, dev: source.type === 'link', installedAt: new Date(clock.now).toISOString(),
    source: { type: source.type, url: source.url || null, ref: source.ref || null, path: source.path || '', commit: source.type === 'link' ? null : commit(name) }, ...extra,
  });
  return {
    calls, plugins, failing,
    put,
    installed: () => ({ plugins: [...plugins.values()].map(item => ({ ...item })), builtIn }),
    async prepare(body) {
      calls.push(['prepare', body]);
      let name;
      let kind;
      let source;
      if (body.update) { const item = plugins.get(body.update); name = item.name; kind = item.kind; source = item.source; }
      else if (body.source.name) { name = body.source.name; kind = index[name]; source = { type: 'index' }; if (!kind) throw Object.assign(new Error('No plugin with that name in the marketplace'), { code: 'NOT_FOUND' }); }
      else { name = body.source.url.split('/').pop().replace(/\.git$/, ''); kind = 'notifier'; source = { type: 'git', url: body.source.url, ref: body.source.ref, path: body.source.path }; }
      if (failing.has(name)) throw Object.assign(new Error('git fetch failed: could not resolve host'), { code: 'GIT_FAILED' });
      const id = crypto.randomBytes(4).toString('hex');
      prepared.set(id, { name, kind, source });
      return { prepareId: id };
    },
    async install({ prepareId, confirm }) {
      assert.equal(confirm, true, 'an install is always confirmed');
      const job = prepared.get(prepareId);
      calls.push(['install', job.name]);
      put(job.name, job.kind, job.source);
      return { ok: true };
    },
    remove(name) {
      calls.push(['remove', name]);
      if (builtIn.some(item => item.name === name)) throw Object.assign(new Error(`${name} is built in and cannot be removed`), { code: 'BUILT_IN' });
      plugins.delete(name);
      return { ok: true, name, purged: false };
    },
  };
}

// One engine: its database, market and service. `main`: the main engine stand-in (mark, forward).
function engine(id, { clock = { now: Date.parse('2026-12-10T08:00:00Z') }, market = null, company = false, main = null } = {}) {
  const db = memoryDb();
  const own = market || fakeMarket({ clock });
  const service = shared.createPluginsEverywhere({
    db, getMarket: () => own, identity: () => ({ instance_id: id, name: id === ID_A ? 'A01' : 'B01' }), isCompany: () => company, log: QUIET, now: () => clock.now,
    mainEngine: () => main || { mark: () => null, forward: async () => { throw new Error('no main'); } },
  });
  return { id, db, market: own, service, clock };
}
// The sync of the group, without the transport: what A holds, taken by B as the settings sync would (importFromSync).
const carry = (from, to) => shared.importFromSync({ db: to.db }, 'owner', shared.exportForSync({ db: from.db }));
const stateOf = (box, name) => (box.service.status().plugins.find(item => item.name === name) || {}).state;

// ---- The list and its validation ----

test('no list: nothing is configured, a reconcile changes nothing, and the export is null', async () => {
  const a = engine(ID_A);
  a.market.put('word-count', 'notifier', { type: 'index' });
  const before = a.service.view();
  assert.equal(before.configured, false);
  assert.equal(shared.exportForSync({ db: a.db }), null);
  await a.service.settled();
  assert.deepEqual(a.market.calls, [], 'nothing was downloaded or removed');
});

test('save stamps each entry with its time and engine, keeps the other names, tells the sync, and refuses a bad input', async () => {
  const a = engine(ID_A);
  const changed = [];
  const off = syncStore.onSettingChanged(group => changed.push(group));
  try {
    const first = a.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' }, version: '1.2.0', commit: COMMIT } });
    assert.deepEqual(first.plugins['word-count'], { installed: true, kind: 'notifier', source: { type: 'index' }, version: '1.2.0', commit: COMMIT, at: a.clock.now, by: ID_A });
    a.service.save({ 'jira-listener': { installed: true, kind: 'listener', source: { type: 'git', url: 'https://example.test/jira.git', ref: 'v1', path: '' } } });
    assert.deepEqual(Object.keys(a.service.view().plugins), ['jira-listener', 'word-count']);
    // The same time twice: the later save still gets a later stamp.
    const again = a.service.save({ 'word-count': { installed: false } });
    assert.equal(again.plugins['word-count'].at, a.clock.now + 1);
    assert.equal(again.plugins['word-count'].installed, false);
    assert.deepEqual([...new Set(changed)], ['plugins-installed']);
  } finally { off(); }
  for (const bad of [null, [], {}, { 'Bad Name': { installed: true } }, { x: { installed: 'yes' } }, { x: { installed: true } }, { x: { installed: true, kind: 'theme', source: { type: 'index' } } }, { x: { installed: true, kind: 'notifier', source: { type: 'ftp' } } }]) {
    assert.throws(() => a.service.save(bad), error => error.statusCode === 400 && error.code === 'PLUGINS_INSTALLED_INVALID', JSON.stringify(bad));
  }
  assert.throws(() => a.service.save({ claude: { installed: false } }), error => error.code === 'PLUGIN_BUILT_IN', 'a built-in plugin is on every device already: it cannot be removed through the list');
  await a.service.settled();
});

test('the sync adapter: a value from a peer is checked, merged per plugin, and a null changes nothing', () => {
  const a = engine(ID_A);
  a.clock.now = 1000;
  a.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' } } });
  for (const bad of ['text', { plugins: [] }, { plugins: { x: { installed: true, at: 5 } } }, { plugins: { 'Bad!': { installed: false, at: 1 } } }]) {
    assert.throws(() => shared.importFromSync({ db: a.db }, 'owner', bad), /INVALID_SYNC_VALUE/, JSON.stringify(bad));
  }
  shared.importFromSync({ db: a.db }, 'owner', null);
  assert.ok(a.service.view().plugins['word-count'], 'a null from a peer never clears the list');
  // A peer's newer removal of the same plugin and an install of another one both arrive.
  shared.importFromSync({ db: a.db }, 'owner', { plugins: { 'word-count': { installed: false, at: 2000, by: ID_B }, 'lint-pack': { installed: true, kind: 'vscode', source: { type: 'index' }, at: 1500, by: ID_B } } });
  const list = a.service.view().plugins;
  assert.equal(list['word-count'].installed, false, 'the later removal wins');
  assert.equal(list['lint-pack'].installed, true);
  // An older entry from a peer loses.
  shared.importFromSync({ db: a.db }, 'owner', { plugins: { 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' }, at: 1999, by: ID_B } } });
  assert.equal(a.service.view().plugins['word-count'].installed, false);
  // aheadOfSync: A holds an entry the peer's value lacks.
  assert.equal(shared.aheadOfSync({ db: a.db }, 'owner', { plugins: { 'lint-pack': list['lint-pack'] } }), true);
  assert.equal(shared.aheadOfSync({ db: a.db }, 'owner', shared.exportForSync({ db: a.db })), false);
});

test('once a main engine is marked, its value is taken as it is and nothing is sent back', () => {
  const a = engine(ID_A);
  a.clock.now = 5000;
  a.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' } } });
  syncStore.writeState(a.db, 'main_engine_v1', { instance_id: ID_B, name: 'B01' });
  const fromMain = { plugins: { 'lint-pack': { installed: true, kind: 'vscode', source: { type: 'index' }, at: 10, by: ID_B } } };
  assert.equal(shared.aheadOfSync({ db: a.db }, 'owner', fromMain), false);
  shared.importFromSync({ db: a.db }, 'owner', fromMain);
  assert.deepEqual(Object.keys(a.service.view().plugins), ['lint-pack'], 'the main engine merged every change; its value is the list');
});

// ---- Two engines change the list at the same time, through the real settings sync ----

function syncPair() {
  const LINK = '0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b0c';
  const TOKEN_TO_B = `tae_${'a'.repeat(43)}`;
  const TOKEN_TO_A = `tae_${'b'.repeat(43)}`;
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  const make = (id, peerName, token, ownHash) => {
    const box = engine(id);
    const peer = { id: LINK, name: peerName, online: true, remoteServerId: 1, instanceId: null, baseUrl: `fake://${peerName}`, token };
    const registry = [{
      key: 'plugins-installed', secret: false, core: true,
      read: () => shared.exportForSync({ db: box.db }),
      write: (owner, value) => shared.importFromSync({ db: box.db }, owner, value),
      ahead: (owner, value) => shared.aheadOfSync({ db: box.db }, owner, value),
    }];
    box.sync = createSettingsSync({
      db: memoryDb(), sessionSecret: `${id}-session-secret`, serviceLinks: { peers: () => [peer], onChange: () => () => {}, noteUnauthorized() {} }, registry, owner: () => 'owner',
      identity: () => ({ instance_id: id, name: peerName === 'B' ? 'A' : 'B' }), issuedTokenHash: () => ownHash,
      request: (...args) => dispatch(box, ...args), now: () => box.clock.now, log: { warn() {}, error() {}, info() {} }, intervalMs: 0, debounceMs: 5,
    });
    return box;
  };
  const a = make(ID_A, 'B', TOKEN_TO_B, sha(TOKEN_TO_A));
  const b = make(ID_B, 'A', TOKEN_TO_A, sha(TOKEN_TO_B));
  a.other = b; b.other = a;
  async function dispatch(from, baseUrl, route, token, opts = {}) {
    const target = from.other;
    const body = opts.body === undefined ? undefined : JSON.parse(JSON.stringify(opts.body));
    const method = opts.method || 'GET';
    const link = { id: LINK, revoked: false, peer_instance_id: from.id };
    const url = new URL(route, 'http://peer');
    let answer;
    if (url.pathname === '/v1/info') answer = { capabilities: [CAPABILITY] };
    else if (method === 'GET' && url.pathname === '/v1/settings-sync') answer = target.sync.engineDescribe(link, url.searchParams.get('public_key'));
    else if (method === 'POST' && url.pathname === '/v1/settings-sync/pull') answer = target.sync.enginePull(link, body);
    else if (method === 'PUT' && url.pathname === '/v1/settings-sync') answer = target.sync.enginePush(link, body);
    else throw Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
    return JSON.parse(JSON.stringify(answer));
  }
  return { a, b };
}

test('two devices change the list at the same moment: after the rounds both hold both changes, and the rounds settle', async () => {
  const { a, b } = syncPair();
  a.clock.now = 2000; a.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' } } });
  b.clock.now = 2000; b.service.save({ 'lint-pack': { installed: true, kind: 'vscode', source: { type: 'index' } } });
  await a.sync.syncAll();
  await a.sync.syncAll(); // the merge is a version of its own: A sends it back
  await b.sync.syncAll();
  for (const side of [a, b]) assert.deepEqual(Object.keys(side.service.view().plugins).sort(), ['lint-pack', 'word-count'], `${side.id} holds both`);
  const clocks = () => [a.sync.meta()['plugins-installed'], b.sync.meta()['plugins-installed']].map(meta => `${meta.updated_at}/${meta.updated_by}`);
  const settled = clocks();
  await a.sync.syncAll(); await b.sync.syncAll(); await a.sync.syncAll();
  assert.deepEqual(clocks(), settled, 'no round changes a thing: no loop');
  // The same plugin on both: the later change wins (a removal made after the install).
  a.clock.now = 3000; a.service.save({ 'word-count': { installed: false } });
  b.clock.now = 2500; b.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' } } });
  await b.sync.syncAll(); await a.sync.syncAll(); await b.sync.syncAll();
  for (const side of [a, b]) assert.equal(side.service.view().plugins['word-count'].installed, false, `${side.id}: the later removal wins`);
  await Promise.all([a.service.settled(), b.service.settled()]);
});

// ---- Each engine reconciles itself ----

test('an install on A reaches B, and B installs it itself; a removal removes it on both; built-in plugins and linked folders are never touched', async () => {
  const a = engine(ID_A);
  const b = engine(ID_B, { company: true }); // a company computer installs plugins too
  a.market.put('word-count', 'notifier', { type: 'index' }); // installed on A by the page, then added to the list
  a.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' }, commit: COMMIT } });
  await a.service.settled();
  assert.deepEqual(a.market.calls, [], 'A had it already');
  carry(a, b);
  await b.service.apply('sync');
  assert.deepEqual(b.market.calls.map(call => call[0]), ['prepare', 'install']);
  assert.deepEqual(b.market.calls[0][1], { source: { name: 'word-count' } });
  assert.equal(stateOf(b, 'word-count'), 'installed');
  assert.equal(b.service.status().company_computer, true);
  // A linked folder of the same name on B is kept; a built-in plugin in a list from an older engine is ignored.
  b.market.put('lint-pack', 'vscode', { type: 'link' });
  a.clock.now += 1000;
  a.service.save({ 'word-count': { installed: false }, 'lint-pack': { installed: false } });
  shared.importFromSync({ db: b.db }, 'owner', { plugins: { ...shared.exportForSync({ db: a.db }).plugins, claude: { installed: false, at: a.clock.now, by: ID_A } } });
  await b.service.apply('sync');
  await a.service.settled();
  assert.equal(a.market.plugins.has('word-count'), false, 'removed on A');
  assert.equal(b.market.plugins.has('word-count'), false, 'removed on B');
  assert.equal(b.market.plugins.has('lint-pack'), true, 'a linked folder stays');
  assert.equal(stateOf(b, 'lint-pack'), 'kept');
  assert.ok(!b.market.calls.some(call => call[0] === 'remove' && call[1] === 'claude'), 'a built-in plugin is never removed');
  assert.equal(stateOf(b, 'claude'), 'builtin');
});

test('a failed install is shown with its reason, Retry runs it again, and an engine that was offline catches up when the list reaches it', async () => {
  const a = engine(ID_A);
  const b = engine(ID_B);
  b.market.failing.add('jira-listener');
  a.service.save({ 'jira-listener': { installed: true, kind: 'listener', source: { type: 'index' } } });
  await a.service.settled();
  assert.equal(stateOf(a, 'jira-listener'), 'installed', 'A installed it from the list as well');
  carry(a, b);
  await b.service.apply('sync');
  const failed = b.service.status().plugins.find(item => item.name === 'jira-listener');
  assert.equal(failed.state, 'failed');
  assert.equal(failed.code, 'GIT_FAILED');
  assert.match(failed.message, /could not resolve host/);
  b.market.failing.delete('jira-listener');
  const retried = b.service.retry('jira-listener');
  assert.equal(retried.plugins.find(item => item.name === 'jira-listener').state, 'installing');
  await b.service.settled();
  assert.equal(stateOf(b, 'jira-listener'), 'installed');
  // C was offline while the list changed: it holds nothing, then gets the whole list at once and installs what it lacks.
  const c = engine('33333333-3333-4333-8333-333333333333');
  a.clock.now += 1000;
  a.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'git', url: 'https://example.test/word-count.git', ref: '', path: '' } } });
  await a.service.settled();
  assert.equal(stateOf(c, 'word-count'), undefined, 'C knows nothing of it yet');
  carry(a, c);
  assert.equal(stateOf(c, 'word-count'), 'pending', 'wanted, not here yet');
  await c.service.apply('sync');
  assert.deepEqual([...c.market.plugins.keys()].sort(), ['jira-listener', 'word-count']);
  assert.deepEqual(c.market.calls.find(call => call[0] === 'prepare' && call[1].source && call[1].source.url), ['prepare', { source: { url: 'https://example.test/word-count.git', ref: undefined, path: undefined } }]);
});

test('a newer commit chosen on one device updates an older install on the others, once', async () => {
  const a = engine(ID_A);
  const b = engine(ID_B);
  b.market.put('word-count', 'notifier', { type: 'index' }); // B installed COMMIT earlier
  b.clock.now += 1000; a.clock.now = b.clock.now + 1000;
  a.service.save({ 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' }, commit: COMMIT_2 } });
  carry(a, b);
  await b.service.apply('sync');
  assert.deepEqual(b.market.calls.map(call => call[0]), ['prepare', 'install']);
  assert.deepEqual(b.market.calls[0][1], { update: 'word-count' });
  b.market.calls.length = 0;
  b.clock.now = a.clock.now + 5000; // the update made B's install newer than the entry
  b.market.put('word-count', 'notifier', { type: 'index' });
  await b.service.apply('start');
  assert.deepEqual(b.market.calls, [], 'no second update: the install is newer than the entry');
  await a.service.settled();
});

// ---- The first-run start ----

test('first run: each engine adds what it had installed, so the list is the union and nothing is removed by the upgrade', async () => {
  const a = engine(ID_A);
  const b = engine(ID_B);
  a.clock.now = b.clock.now = Date.parse('2026-12-10T08:00:00Z');
  a.market.put('word-count', 'notifier', { type: 'index' });
  b.market.put('lint-pack', 'vscode', { type: 'git', url: 'https://example.test/lint-pack.git', ref: 'v2', path: 'ext' });
  b.market.put('my-dev', 'notifier', { type: 'link' }); // a folder linked on B is never shared
  await a.service.apply('start');
  await b.service.apply('start');
  assert.deepEqual(Object.keys(a.service.view().plugins), ['word-count']);
  assert.equal(a.service.view().seeded, true);
  assert.deepEqual(b.service.view().plugins['lint-pack'].source, { type: 'git', url: 'https://example.test/lint-pack.git', ref: 'v2', path: 'ext' });
  assert.equal(b.service.view().plugins['lint-pack'].at, Date.parse(b.market.plugins.get('lint-pack').installedAt), 'a seeded entry has the time of the install, so any later change wins over it');
  assert.equal(b.service.view().plugins['my-dev'], undefined);
  // The sync carries both ways: each engine installs what the other had.
  carry(a, b); carry(b, a);
  await a.service.apply('sync'); await b.service.apply('sync');
  for (const side of [a, b]) assert.deepEqual([...side.market.plugins.keys()].filter(name => name !== 'my-dev').sort(), ['lint-pack', 'word-count'], `${side.id} has both`);
  // The seed runs once: a plugin installed by hand later is not added by itself.
  a.market.put('jira-listener', 'listener', { type: 'index' });
  await a.service.apply('start');
  assert.equal(a.service.view().plugins['jira-listener'], undefined);
  // A removal made after the upgrade beats a seed that arrives late.
  a.clock.now += 60_000;
  a.service.save({ 'word-count': { installed: false } });
  shared.importFromSync({ db: a.db }, 'owner', { plugins: { 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' }, at: Date.parse('2026-12-09T08:00:00Z'), by: ID_B } } });
  assert.equal(a.service.view().plugins['word-count'].installed, false);
  await a.service.settled();
});

test('first run with a main engine elsewhere: the seed goes to the main engine, and is tried again while it cannot be reached', async () => {
  const sent = [];
  let reachable = false;
  const main = { mark: () => ({ instance_id: ID_B, name: 'B01' }), forward: async call => { if (!reachable) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 }); sent.push(call); return { status: 200, body: {} }; } };
  const a = engine(ID_A, { main });
  a.market.put('word-count', 'notifier', { type: 'index' });
  await a.service.apply('start');
  assert.equal(a.service.view().seeded, false, 'not marked while the main engine is away');
  reachable = true;
  await a.service.apply('sync');
  assert.equal(a.service.view().seeded, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'POST');
  assert.equal(sent[0].path, '/plugin-market/installed/seed');
  assert.deepEqual(Object.keys(sent[0].body.plugins), ['word-count']);
  assert.equal(a.service.view().configured, false, 'nothing is written here: the main engine holds the list');
  // On the main engine, the seed adds only names it does not hold.
  const m = engine(ID_B);
  m.clock.now = Date.parse('2026-12-10T09:00:00Z');
  m.service.save({ 'word-count': { installed: false } });
  m.service.addSeed({ ...sent[0].body.plugins, 'lint-pack': { installed: true, kind: 'vscode', source: { type: 'index' }, at: 5 } });
  assert.equal(m.service.view().plugins['word-count'].installed, false, 'an entry the main engine holds is not replaced');
  assert.equal(m.service.view().plugins['lint-pack'].at, 5);
  await m.service.settled();
});

// ---- The routes ----

async function serve(router) {
  const app = express();
  app.use(express.json());
  app.use('/api/plugin-market', router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/plugin-market`;
  const call = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { call, close: () => new Promise(resolve => server.close(resolve)) };
}

test('the routes: read and change the list, this engine\'s status, Retry, and the codes of a bad body', async () => {
  const a = engine(ID_A);
  const pass = (req, res, next) => next();
  const { call, close } = await serve(createPluginMarketRouter({ getService: () => a.service, requireAuth: pass, clientOrigin: pass }));
  try {
    assert.deepEqual((await call('GET', '/installed')).body, { configured: false, plugins: {}, seeded: false });
    const saved = await call('PUT', '/installed', { plugins: { 'word-count': { installed: true, kind: 'notifier', source: { type: 'index' } } } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.plugins['word-count'].by, ID_A);
    await a.service.settled();
    const status = (await call('GET', '/status')).body;
    assert.equal(status.supported, true);
    assert.equal(status.instance_id, ID_A);
    assert.deepEqual(status.plugins.map(item => `${item.name}:${item.state}`), ['claude:builtin', 'email:builtin', 'word-count:installed']);
    assert.equal((await call('PUT', '/installed', { plugins: { 'Bad Name': { installed: true } } })).body.error, 'PLUGINS_INSTALLED_INVALID');
    assert.equal((await call('PUT', '/installed', { plugins: { email: { installed: false } } })).body.error, 'PLUGIN_BUILT_IN');
    assert.equal((await call('POST', '/retry/word-count')).status, 200);
    assert.equal((await call('POST', '/installed/seed', { plugins: { 'word-count': { installed: false } } })).body.plugins['word-count'].installed, true, 'the seed never replaces an entry');
    await a.service.settled();
  } finally { await close(); }
});
