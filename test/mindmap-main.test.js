// Mind maps on the main engine ("Mind maps on the main engine" in docs/design/mind-maps.md): once one engine is marked as the main one, its folder is the
// only copy and every other engine works through it. Real services (mind map files, sync, main engine, the home helper) on engines in this process, joined
// by real HTTP links: list, open, create, save, rename, delete and import through the main, an engine that is not the main keeps no file, the offline
// answers, the hand-over of files from before (a map the main lacks is pushed first, a file moves to trash/ only after the main confirms it, never a
// tombstone), switching the main, a company computer, and an older main engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-mindmap-main-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');

const { createMindmapService } = require('../services/mindmap');
const { createMindmapRouter } = require('../routes/mindmap');
const { createMindmapSync, CAPABILITY, allowsHomeRequest, FEATURE } = require('../services/mindmap-sync');
const { createEngineMindmapSyncRouter } = require('../routes/mindmap-sync');
const { createSettingsSync } = require('../services/settings-sync');
const { createEngineSettingsSyncRouter } = require('../routes/settings-sync');
const { createDeviceTier, CAPABILITY: TIER_CAPABILITY } = require('../services/device-tier');
const mainEngineModule = require('../services/main-engine');
const { createPersonalHome, CAPABILITY: HOME_CAPABILITY } = require('../services/personal-home');
const { createEnginePersonalHomeRouter } = require('../routes/personal-home');
const { createInnerApp, dispatch } = require('../routes/main-settings');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const NOW = Date.UTC(2026, 11, 5, 9, 0, 0);
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
const topic = text => ({ root: { topic: text } });
const bigTopic = bytes => ({ root: { topic: 'b'.repeat(bytes) } });
async function until(check, label, ms = 10000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await settle();
  }
}
function folder(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Engines in this process. `capabilities`: what an engine lists in /v1/info (default: the sync, the device tier and the home); `company`: company computers.
async function makeNetwork(t, names, { links: pairs, capabilities = {}, company = [], pageBytes = 2 * 1024 * 1024 } = {}) {
  const sides = {};
  for (const name of names) {
    const dir = folder(t, `t-agent-mindmap-main-${name}-`);
    const db = new Database(path.join(dir, 'db.sqlite'));
    db.exec(SCHEMA);
    t.after(() => db.close());
    const instanceId = `engine-${name.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`;
    const tier = createDeviceTier({ db });
    if (company.includes(name)) tier.setCompany(true);
    const side = {
      name, db, dir, instanceId, tier, peers: [], issued: new Map(), linkByToken: new Map(), requests: [], logs: [], clock: NOW,
      capabilities: capabilities[name] || [CAPABILITY, TIER_CAPABILITY, HOME_CAPABILITY, mainEngineModule.CAPABILITY],
    };
    const identity = () => ({ instance_id: instanceId, name });
    side.links = { peers: () => side.peers, onChange: () => () => {}, noteUnauthorized() {} };
    side.settingsSync = createSettingsSync({
      db, sessionSecret: `${name}-secret-${name}-secret`, serviceLinks: side.links, registry: [], owner: () => 'me', identity,
      issuedTokenHash: peer => { const token = side.issued.get(peer.id); return token ? sha(token) : null; },
      request: null, log: { warn() {}, info() {} }, intervalMs: 0,
    });
    side.request = async (baseUrl, route, token, opts = {}) => {
      const peer = side.peers.find(candidate => candidate.baseUrl === baseUrl);
      if (!peer || !peer.online) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
      side.requests.push(`${opts.method || 'GET'} ${peer.name} ${route.split('?')[0]}${opts.body && opts.body.ids ? ' ids' : ''}${opts.body && opts.body.versions ? ' versions' : ''}${opts.body && opts.body.list ? ' list' : ''}`);
      const response = await fetch(baseUrl + route, {
        method: opts.method || 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(opts.timeoutMs || 30000),
      });
      const text = await response.text();
      const body = text ? JSON.parse(text) : null;
      if (!response.ok) throw Object.assign(new Error(body && /^[A-Z0-9_]+$/.test(body.error || '') ? body.error : `REMOTE_HTTP_${response.status}`), { statusCode: response.status, peerBody: body });
      return body;
    };
    side.maps = createMindmapService({ dataDir: dir, identity, now: () => new Date(side.clock), log: () => {} });
    side.main = mainEngineModule.createMainEngine({
      db, settingsSync: side.settingsSync, serviceLinks: side.links, request: side.request, identity, isCompany: () => tier.isCompany(),
      readInfo: peer => side.request(peer.baseUrl, '/v1/info', peer.token),
    });
    // The main engine runs a linked engine's request through the page's own router, as server.js does.
    let routerApp = null;
    side.home = createPersonalHome({
      db, mainEngine: side.main, settingsSync: side.settingsSync, serviceLinks: side.links, request: side.request, identity,
      readInfo: peer => side.request(peer.baseUrl, '/v1/info', peer.token), runLocal: call => dispatch(routerApp, call),
      log: { warn: message => side.logs.push(message), info() {} }, backoffBaseMs: 5,
    });
    side.home.register(FEATURE, { allow: allowsHomeRequest });
    side.sync = createMindmapSync({
      db, service: side.maps, serviceLinks: side.links, identity, home: side.home, now: () => side.clock,
      linkKeys: { publicKey: () => side.settingsSync.publicKey(), linkKey: (peer, key) => side.settingsSync.linkKey(peer, key) },
      tier, log: { warn: message => side.logs.push(message), info() {} }, intervalMs: 0, debounceMs: 20, companyDebounceMs: 10, pageBytes, readWaitMs: 3000, retryMs: 100,
      request: side.request,
    });
    routerApp = createInnerApp([['/mindmaps', createMindmapRouter({ service: side.maps, sync: () => side.sync })]], { owner: () => 'me' });
    const app = express();
    app.use('/api/mindmaps', createMindmapRouter({ service: side.maps, sync: () => side.sync }));
    const engineAuth = () => (req, res, next) => {
      const token = (req.get('Authorization') || '').replace(/^Bearer /, '');
      if (!side.linkByToken.has(token)) return res.status(401).json({ error: 'UNAUTHORIZED' });
      req.engineAuth = { tokenId: token, role: 'admin' };
      next();
    };
    const linkLookup = () => ({ linkForToken: token => side.linkByToken.get(token) || null });
    app.get('/v1/info', engineAuth(), (req, res) => res.json({ engine_id: instanceId, name, capabilities: side.capabilities, company_computer: tier.isCompany() }));
    app.use('/v1/settings-sync', express.json(), createEngineSettingsSyncRouter({ service: side.settingsSync, serviceLinks: linkLookup(), requireEngineAuth: engineAuth }));
    app.use('/v1/mindmap-sync', express.json({ limit: '32mb' }), createEngineMindmapSyncRouter({ service: () => side.sync, serviceLinks: linkLookup, requireEngineAuth: engineAuth, enabled: () => true }));
    app.use('/v1/personal-home', express.json({ limit: '32mb' }), createEnginePersonalHomeRouter({ home: () => side.home, serviceLinks: linkLookup, requireEngineAuth: engineAuth, syncEnabled: () => true }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => { side.home.stop(); side.sync.stop(); server.closeAllConnections(); server.close(resolve); }));
    side.base = `http://127.0.0.1:${server.address().port}`;
    side.page = async (method, route = '', body) => {
      const response = await fetch(`${side.base}/api/mindmaps${route}`, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    // The files this engine holds, and what is in its trash.
    side.files = () => (fs.existsSync(path.join(dir, 'mindmaps')) ? fs.readdirSync(path.join(dir, 'mindmaps')).filter(file => file.endsWith('.json')) : []);
    side.trashed = () => (fs.existsSync(path.join(dir, 'mindmaps', 'trash')) ? fs.readdirSync(path.join(dir, 'mindmaps', 'trash')) : []);
    side.tombstones = () => (fs.existsSync(path.join(dir, 'mindmaps', 'sync', 'tombstones')) ? fs.readdirSync(path.join(dir, 'mindmaps', 'sync', 'tombstones')) : []);
    side.titles = async () => (await side.maps.list()).map(map => map.title).sort();
    side.mark = mainName => mainEngineModule.importFromSync({ db }, 'me', { instance_id: sides[mainName].instanceId, name: mainName });
    sides[name] = side;
  }
  let serial = 0;
  for (const [x, y] of pairs || []) {
    serial += 1;
    const linkId = `link-${serial}-${x}-${y}`;
    const tokenXY = `tae_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenYX = `tae_${crypto.randomBytes(32).toString('base64url')}`;
    const X = sides[x];
    const Y = sides[y];
    X.peers.push({ id: linkId, name: y, online: true, remoteServerId: serial, instanceId: Y.instanceId, baseUrl: Y.base, token: tokenXY });
    Y.peers.push({ id: linkId, name: x, online: true, remoteServerId: serial, instanceId: X.instanceId, baseUrl: X.base, token: tokenYX });
    X.issued.set(linkId, tokenYX);
    Y.issued.set(linkId, tokenXY);
    Y.linkByToken.set(tokenXY, { id: linkId, revoked: false, peer_instance_id: X.instanceId });
    X.linkByToken.set(tokenYX, { id: linkId, revoked: false, peer_instance_id: Y.instanceId });
  }
  return sides;
}
const setOnline = (side, peerName, online) => { side.peers.find(peer => peer.name === peerName).online = online; };
// Every engine learns the same mark (what the settings sync does).
const markEverywhere = (sides, mainName) => { for (const side of Object.values(sides)) side.mark(mainName); };

test('the requests of the page that the main engine runs for another page: its own paths and methods, nothing else', () => {
  const id = '3f1e6c2a-9b1d-4c3e-8a5f-1b2c3d4e5f60';
  const yes = [['GET', '/mindmaps'], ['POST', '/mindmaps'], ['GET', `/mindmaps/${id}`], ['PUT', `/mindmaps/${id}`], ['DELETE', `/mindmaps/${id}`], ['GET', `/mindmaps/${id}/head`]];
  const no = [['DELETE', '/mindmaps'], ['PUT', '/mindmaps'], ['POST', `/mindmaps/${id}`], ['PUT', `/mindmaps/${id}/head`], ['GET', '/mindmaps/not-an-id'], ['GET', `/mindmaps/${id}/x`], ['GET', '/mindmaps/../api/tasks'], ['GET', '/tasks'], ['GET', undefined]];
  for (const [method, route] of yes) assert.equal(allowsHomeRequest(method, route), true, `${method} ${route}`);
  for (const [method, route] of no) assert.equal(allowsHomeRequest(method, route), false, `${method} ${route}`);
});

test('no main marked: the copies on every engine work as before, and the page says no main', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  const made = await B.page('POST', '', { title: 'Plan', data: topic('x') });
  await B.sync.syncAll();
  await A.sync.syncAll();
  assert.deepEqual(await A.titles(), ['Plan']);
  assert.equal(B.files().length, 1, 'B keeps its copy');
  assert.equal((await B.page('GET')).body.sync.main, null);
  assert.equal(A.sync.mode(), 'none');
  assert.equal((await A.page('GET', `/${made.body.id}`)).body.title, 'Plan');
});

test('with a main: list, create, open, save, rename, delete and import go through the main; the other engine keeps no file', async t => {
  const { A, B, C } = await makeNetwork(t, ['A', 'B', 'C'], { links: [['A', 'B'], ['A', 'C']] });
  markEverywhere({ A, B, C }, 'A');
  assert.deepEqual([A.sync.mode(), B.sync.mode(), C.sync.mode()], ['main', 'through', 'through']);

  const made = await B.page('POST', '', { title: 'Plan', data: topic('from B') });
  assert.equal(made.status, 201);
  assert.equal(made.body.revision, 1);
  assert.deepEqual(await A.titles(), ['Plan'], 'the main has it at once');
  assert.deepEqual(B.files(), [], 'B keeps no file');
  assert.deepEqual(B.tombstones(), []);
  await B.sync.syncAll();
  await A.sync.syncAll();
  await C.sync.syncAll();
  assert.deepEqual(B.files(), []);
  assert.deepEqual(C.files(), [], 'no round copies it to C either');

  // C sees the same list and opens the same map.
  const listed = (await C.page('GET')).body;
  assert.deepEqual(listed.maps.map(map => [map.id, map.title]), [[made.body.id, 'Plan']]);
  assert.deepEqual(listed.sync.main, { instance_id: A.instanceId, name: 'A', self: false, online: true });
  assert.deepEqual(listed.sync.engines.map(engine => engine.name), ['A']);
  assert.equal(listed.sync.cache_only, false);
  assert.deepEqual((await C.page('GET', `/${made.body.id}`)).body.data, topic('from B'));
  assert.equal((await A.page('GET')).body.sync.main.self, true);

  // Save with the revision; the same save again with the old revision is a conflict with its current revision, like on the main itself.
  assert.deepEqual((await C.page('PUT', `/${made.body.id}`, { revision: 1, data: topic('saved on C') })).body.revision, 2);
  const stale = await B.page('PUT', `/${made.body.id}`, { revision: 1, data: topic('stale') });
  assert.deepEqual([stale.status, stale.body.error, stale.body.current_revision], [409, 'MINDMAP_CONFLICT', 2]);
  assert.deepEqual((await A.maps.get(made.body.id)).data, topic('saved on C'));
  // Rename; the head says where it was changed; a title longer than allowed is cut by the main itself.
  assert.equal((await B.page('PUT', `/${made.body.id}`, { revision: 2, title: 'Renamed' })).status, 200);
  const head = (await C.page('GET', `/${made.body.id}/head`)).body;
  assert.deepEqual([head.title, head.revision, head.by_name], ['Renamed', 3, 'A']);
  // Validation and not found are the main's own answers.
  assert.deepEqual([(await B.page('POST', '', { title: 5 })).status, (await B.page('GET', '/3f1e6c2a-9b1d-4c3e-8a5f-1b2c3d4e5f60')).body.error], [400, 'MINDMAP_NOT_FOUND']);
  assert.equal((await B.page('GET', '/not-a-map')).status, 404);
  // A large map (the import of a big file) travels sealed in one request.
  const big = await B.page('POST', '', { title: 'Big', data: bigTopic(5 * 1024 * 1024) });
  assert.equal(big.status, 201);
  assert.equal(JSON.stringify((await C.page('GET', `/${big.body.id}`)).body.data).length, JSON.stringify(bigTopic(5 * 1024 * 1024)).length);
  // Delete through the main: gone from every list; the main keeps its tombstone and trash.
  assert.equal((await C.page('DELETE', `/${made.body.id}`)).status, 204);
  assert.deepEqual((await B.page('GET')).body.maps.map(map => map.title), ['Big']);
  assert.equal(A.trashed().length, 1);
  assert.equal(A.tombstones().length, 1);
  assert.deepEqual([B.files(), C.files(), B.trashed(), C.trashed(), B.tombstones()], [[], [], [], [], []], 'the other engines never held anything');
});

test('the main engine\'s rounds only pull: nothing is ever pushed to an engine that is not the main', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  await B.page('POST', '', { title: 'One', data: topic('1') });
  A.requests.length = 0;
  await A.sync.syncAll();
  assert.ok(A.requests.every(line => !line.startsWith('PUT')), `no push: ${A.requests.join(', ')}`);
  // The other engine refuses a push, for the main engine's sake and any stray engine's.
  const response = await fetch(`${B.base}/v1/mindmap-sync`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${[...B.linkByToken.keys()][0]}` }, body: JSON.stringify({ instance_id: A.instanceId, public_key: A.settingsSync.publicKey(), sealed: {} }) });
  assert.deepEqual([response.status, (await response.json()).error], [409, 'MINDMAP_NOT_MAIN']);
  assert.deepEqual(B.files(), []);
});

test('the main engine is away: the list says so (no maps, no cache), a map cannot be opened, a save or a create is refused with the words of the page', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const made = await B.page('POST', '', { title: 'Plan', data: topic('x') });
  assert.equal((await B.page('GET', `/${made.body.id}`)).status, 200);
  setOnline(B, 'A', false);
  const list = await B.page('GET');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.maps, [], 'no cache: nothing to show');
  assert.deepEqual(list.body.sync.main, { instance_id: A.instanceId, name: 'A', self: false, online: false });
  assert.equal(list.body.sync.cache_only, false);
  const open = await B.page('GET', `/${made.body.id}`);
  assert.deepEqual([open.status, open.body.error, open.body.message], [503, 'MINDMAP_HOME_OFFLINE', "This map is kept on A, the main engine, which can't be reached right now"]);
  const save = await B.page('PUT', `/${made.body.id}`, { revision: 1, data: topic('typed') });
  assert.deepEqual([save.status, save.body.error], [503, 'MINDMAP_HOME_OFFLINE']);
  const create = await B.page('POST', '', { title: 'New' });
  assert.deepEqual([create.status, create.body.message], [503, 'A, the main engine, is offline. Mind maps open again when it is back.']);
  assert.equal((await B.page('DELETE', `/${made.body.id}`)).status, 503);
  assert.equal((await B.page('GET', `/${made.body.id}/head`)).status, 503);
  assert.deepEqual([B.files(), await A.titles()], [[], ['Plan']], 'nothing was kept here, nothing was lost there');
  // The log has codes only.
  assert.ok(B.logs.every(line => !line.includes('typed') && !line.includes('Plan')), B.logs.join('\n'));
  // Back: the save of the page (its draft and saver retry) goes through with the same revision.
  setOnline(B, 'A', true);
  assert.equal((await B.page('PUT', `/${made.body.id}`, { revision: 1, data: topic('typed') })).status, 200);
  assert.deepEqual((await B.page('GET')).body.maps.map(map => map.title), ['Plan']);
});

test('the main engine is not linked to this engine (a chain): the same offline answers', async t => {
  const { A, B, C } = await makeNetwork(t, ['A', 'B', 'C'], { links: [['A', 'B'], ['B', 'C']] });
  markEverywhere({ A, B, C }, 'A');
  const made = await B.page('POST', '', { title: 'Plan' });
  const list = await C.page('GET');
  assert.deepEqual([list.body.maps, list.body.sync.main.online], [[], false]);
  assert.equal((await C.page('GET', `/${made.body.id}`)).status, 503);
  assert.equal((await C.page('POST', '', { title: 'x' })).status, 503);
  assert.deepEqual(C.files(), []);
});

test('a company computer works through the main like any other engine, with no cache', async t => {
  const { A, W } = await makeNetwork(t, ['A', 'W'], { links: [['A', 'W']], company: ['W'] });
  markEverywhere({ A, W }, 'A');
  assert.equal(W.sync.mode(), 'through');
  const made = await W.page('POST', '', { title: 'Office', data: topic('w') });
  assert.deepEqual(await A.titles(), ['Office']);
  assert.deepEqual(W.files(), []);
  const list = (await W.page('GET')).body;
  assert.deepEqual([list.maps.length, list.sync.company_computer, list.sync.cache_only, list.sync.waiting], [1, true, false, 0]);
  assert.equal((await W.page('PUT', `/${made.body.id}`, { revision: 1, title: 'Office 2' })).status, 200);
  setOnline(W, 'A', false);
  assert.deepEqual([(await W.page('GET')).body.maps, (await W.page('GET', `/${made.body.id}`)).status], [[], 503]);
});

// ---- Files from before: the hand-over ----

// A and B kept copies of each other's maps while no main was marked (the old rules); then A is marked.
async function withCopies(t, names = ['A', 'B'], links = [['A', 'B']], options = {}) {
  const sides = await makeNetwork(t, names, { links, ...options });
  return sides;
}

test('files from before: the main gets every map first, then each file moves to trash/ (no tombstone), and the page sees the same list', async t => {
  const { A, B } = await withCopies(t);
  const shared = await B.page('POST', '', { title: 'Shared', data: topic('both have it') });
  await B.sync.syncAll();
  assert.deepEqual(await A.titles(), ['Shared'], 'copied by the old rules');
  setOnline(B, 'A', false);
  setOnline(A, 'B', false);
  const only = await B.page('POST', '', { title: 'Only on B', data: topic('A never saw this') });
  B.clock += 5000;
  assert.equal((await B.page('PUT', `/${shared.body.id}`, { revision: 1, data: topic('edited on B') })).status, 200);
  setOnline(B, 'A', true);
  setOnline(A, 'B', true);
  assert.deepEqual(await A.titles(), ['Shared']);

  markEverywhere({ A, B }, 'A');
  assert.equal(B.sync.leftover(), true);
  await B.sync.syncAll();
  // First: the main has what only B had, and B's newer edit.
  assert.deepEqual(await A.titles(), ['Only on B', 'Shared']);
  assert.deepEqual((await A.maps.get(shared.body.id)).data, topic('edited on B'));
  assert.deepEqual((await A.maps.get(only.body.id)).data, topic('A never saw this'));
  assert.ok(B.requests.some(line => line === 'PUT A /v1/mindmap-sync'), 'pushed');
  // Then: the files are in the trash, nothing is deleted anywhere.
  assert.deepEqual(B.files(), []);
  assert.equal(B.trashed().length, 2);
  assert.deepEqual(B.tombstones(), [], 'a hand-over is not a delete');
  assert.deepEqual(A.tombstones(), []);
  assert.equal(B.sync.leftover(), false);
  // The page of B lists the main's maps; a later round with the main moves nothing back.
  assert.deepEqual((await B.page('GET')).body.maps.map(map => map.title).sort(), ['Only on B', 'Shared']);
  await B.sync.syncAll();
  await A.sync.syncAll();
  assert.deepEqual([B.files(), B.trashed().length, A.files().length], [[], 2, 2]);
  // The trashed file is the whole map, so it can be put back by hand.
  const trashedFile = JSON.parse(fs.readFileSync(path.join(B.dir, 'mindmaps', 'trash', B.trashed().find(name => name.startsWith(only.body.id))), 'utf8'));
  assert.deepEqual(trashedFile.data, topic('A never saw this'));
});

test('a file moves only after the main confirms its version: a main that does not confirm (or is away) keeps the file here, and it is asked again', async t => {
  const { A, B } = await withCopies(t);
  const made = await B.page('POST', '', { title: 'Keep until confirmed', data: topic('x') });
  markEverywhere({ A, B }, 'A');
  // The main is away: nothing moves.
  setOnline(B, 'A', false);
  await B.sync.syncAll();
  assert.equal(B.files().length, 1);
  assert.deepEqual(B.trashed(), []);
  setOnline(B, 'A', true);
  // The main takes the push but does not report the version back: the file stays.
  const real = A.maps.exportVersions;
  A.maps.exportVersions = async () => [];
  await B.sync.syncAll();
  assert.equal(B.files().length, 1, 'not confirmed: stays');
  assert.deepEqual(B.trashed(), []);
  assert.ok(B.logs.some(line => line.includes('MINDMAP_NOT_CONFIRMED')), 'reported once by code');
  assert.ok(B.logs.every(line => !line.includes('Keep until confirmed')));
  // A version older than ours does not confirm either (the main answers a version that does not descend from ours).
  A.maps.exportVersions = async ids => (await real(ids)).map(row => ({ ...row, vv: { 'engine-elsewhere': 1 } }));
  await B.sync.syncAll();
  assert.equal(B.files().length, 1);
  // Confirmed at last.
  A.maps.exportVersions = real;
  await B.sync.syncAll();
  assert.deepEqual(B.files(), []);
  assert.equal(B.trashed().length, 1);
  assert.deepEqual(await A.titles(), ['Keep until confirmed']);
  assert.equal(made.status, 201);
});

test('a map the main deleted stays deleted (its old copy here is handed over to the trash, not pushed back)', async t => {
  const { A, B } = await withCopies(t);
  const kept = await B.page('POST', '', { title: 'Deleted on A', data: topic('x') });
  await B.sync.syncAll();
  // A deletes it (the old rules: the tombstone travels), while B's copy stays until a round.
  setOnline(A, 'B', false);
  setOnline(B, 'A', false);
  assert.equal((await A.page('DELETE', `/${kept.body.id}`)).status, 204);
  const also = await B.page('POST', '', { title: 'Made offline', data: topic('y') });
  markEverywhere({ A, B }, 'A');
  setOnline(A, 'B', true);
  setOnline(B, 'A', true);
  await B.sync.syncAll();
  assert.deepEqual(await A.titles(), ['Made offline'], 'the deleted map stays deleted on the main');
  assert.deepEqual(B.files(), [], 'B\'s copy of the deleted map is handed over to the trash too (the main\'s tombstone covers it)');
  assert.equal(B.trashed().length, 2);
  assert.equal(also.status, 201);
});

test('concurrent edits on both sides are merged by the main (the rules of the copies), the conflict copy lives on the main only', async t => {
  const { A, B } = await withCopies(t);
  const made = await A.page('POST', '', { title: 'Trip', data: topic('base') });
  await A.sync.syncAll();
  setOnline(A, 'B', false);
  setOnline(B, 'A', false);
  A.clock = NOW + 10_000;
  assert.equal((await A.page('PUT', `/${made.body.id}`, { revision: 1, data: topic('A edit') })).status, 200);
  B.clock = NOW + 20_000;
  assert.equal((await B.page('PUT', `/${made.body.id}`, { revision: 1, data: topic('B edit') })).status, 200);
  markEverywhere({ A, B }, 'A');
  setOnline(A, 'B', true);
  setOnline(B, 'A', true);
  await B.sync.syncAll();
  assert.deepEqual(await A.titles(), ['Trip', 'Trip (conflict from A)']);
  assert.deepEqual((await A.maps.get(made.body.id)).data, topic('B edit'), 'the later save is the map');
  assert.deepEqual(B.files(), []);
  assert.equal(B.trashed().length, 1);
});

test('switching the main: the new main first reads every map from the old one, then serves; the old main hands its files over', async t => {
  const { A, B, C } = await makeNetwork(t, ['A', 'B', 'C'], { links: [['A', 'B'], ['A', 'C'], ['B', 'C']] });
  markEverywhere({ A, B, C }, 'A');
  const one = await C.page('POST', '', { title: 'One', data: topic('1') });
  await B.page('POST', '', { title: 'Two', data: topic('2') });
  assert.deepEqual(B.files(), []);
  // The old main A holds both. B is marked main: the mark reaches every engine.
  markEverywhere({ A, B, C }, 'B');
  assert.deepEqual([A.sync.mode(), B.sync.mode(), C.sync.mode()], ['through', 'main', 'through']);
  assert.deepEqual(await B.titles(), [], 'B has no map yet');
  // The first request B serves reads the old main first.
  const list = await C.page('GET');
  assert.deepEqual(list.body.maps.map(map => map.title).sort(), ['One', 'Two']);
  assert.deepEqual(await B.titles(), ['One', 'Two'], 'B has them');
  assert.deepEqual((await B.page('GET', `/${one.body.id}`)).body.data, topic('1'));
  // The old main's files go to trash after B confirms them.
  await A.sync.syncAll();
  assert.deepEqual(A.files(), []);
  assert.equal(A.trashed().length, 2);
  assert.deepEqual(A.tombstones(), []);
  assert.deepEqual(await B.titles(), ['One', 'Two']);
  // And a new map from A goes to B.
  await A.page('POST', '', { title: 'Three' });
  assert.deepEqual(await B.titles(), ['One', 'Three', 'Two']);
  assert.deepEqual(A.files(), []);
});

test('switching the main while the old main is away: the new main serves what it has, and merges when the old main is back', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  // A kept maps (no main yet), B has the copies too by the old rules; a map made on A while B was away is only on A.
  await A.page('POST', '', { title: 'Old', data: topic('old') });
  await A.sync.syncAll();
  setOnline(A, 'B', false);
  setOnline(B, 'A', false);
  await A.page('POST', '', { title: 'Only on A', data: topic('only') });
  markEverywhere({ A, B }, 'B');
  assert.deepEqual([A.sync.mode(), B.sync.mode()], ['through', 'main']);
  // B answers with what it has (no wait beyond the bound), and does not pretend to have more.
  assert.deepEqual((await B.page('GET')).body.maps.map(map => map.title), ['Old']);
  // A is not the main any more, and cannot reach the new one: it shows the offline state and keeps its files.
  assert.equal((await A.page('GET')).body.sync.main.online, false);
  assert.equal(A.files().length, 2);
  setOnline(A, 'B', true);
  setOnline(B, 'A', true);
  await A.sync.syncAll();
  assert.deepEqual(await B.titles(), ['Old', 'Only on A'], 'merged when the old main is back');
  assert.deepEqual(A.files(), []);
  assert.equal(A.trashed().length, 2);
});

test('an older main engine (no personal:home): this engine keeps the old rules, files and rounds included', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], capabilities: { A: [CAPABILITY, TIER_CAPABILITY, mainEngineModule.CAPABILITY] } });
  markEverywhere({ A, B }, 'A');
  assert.equal(B.sync.mode(), 'through', 'until its /v1/info is read');
  // The first page request reads the main's /v1/info itself (no one called reach() before), so the older main is not taken for an offline one.
  const made = await B.page('POST', '', { title: 'Plan', data: topic('x') });
  assert.equal(made.status < 300, true, `created here (${made.status})`);
  assert.equal(B.sync.mode(), 'none');
  assert.equal(B.files().length, 1, 'kept here');
  await B.sync.syncAll();
  assert.deepEqual(await A.titles(), ['Plan'], 'the old sync still runs');
  assert.equal((await B.page('GET')).body.sync.main, null);
  assert.equal((await B.page('GET', `/${made.body.id}`)).status, 200);
});

test('the sync off on this engine (no home): everything as before', async t => {
  const dir = folder(t, 't-agent-mindmap-main-off-');
  const service = createMindmapService({ dataDir: dir, identity: () => ({ instance_id: 'engine-x', name: 'X' }), log: () => {} });
  const sync = createMindmapSync({ db: new Database(':memory:'), service, identity: () => ({ instance_id: 'engine-x', name: 'X' }), linkKeys: { publicKey: () => '', linkKey: () => null }, enabled: () => false });
  assert.equal(sync.mode(), 'none');
  const made = await sync.pageCreate({ title: 'Plain' });
  assert.equal((await sync.pageGet(made.id)).title, 'Plain');
});

test('releasing a file: only the version that was confirmed moves; a file saved here since stays; a tombstone is dropped without a trace', async t => {
  const dir = folder(t, 't-agent-mindmap-release-');
  const service = createMindmapService({ dataDir: dir, identity: () => ({ instance_id: 'engine-x', name: 'X' }), now: () => new Date(NOW), log: () => {} });
  const first = await service.create({ title: 'One', data: topic('1') });
  const second = await service.create({ title: 'Two', data: topic('2') });
  const gone = await service.create({ title: 'Gone' });
  await service.remove(gone.id);
  const before = new Map((await service.localEntries()).map(entry => [entry.id, entry]));
  await service.update(first.id, { revision: 1, data: topic('1b') }); // saved after the version was checked
  const released = await service.release([...before.values()].map(entry => ({ id: entry.id, vv: entry.vv })));
  assert.equal(released, 2, 'the second map and the tombstone');
  assert.deepEqual((await service.list()).map(map => map.title), ['One']);
  assert.deepEqual(fs.readdirSync(service.trashDir).filter(name => name.startsWith(second.id)).length, 1);
  assert.deepEqual(fs.readdirSync(path.join(service.syncDir, 'tombstones')), [], 'the tombstone file is gone');
  assert.deepEqual((await service.localEntries()).map(entry => entry.id), [first.id]);
  // A made-up or foreign vector releases nothing.
  assert.equal(await service.release([{ id: first.id, vv: { 'engine-other': 1 } }, { id: 'not-an-id', vv: { a: 1 } }, null]), 0);
});
