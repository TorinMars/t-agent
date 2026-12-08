// The agent reports as a synced setting (services/settings-sync.js registry entry 'agent-reports', scope 'shared'): two in-process sync services joined
// by one link, each backed by its own agent reports store, exchanging values through the real engine handlers (as browser-sites-sync.test.js does). A
// report made on A reaches B with the engine it came from, a status change on B reaches A, a removal propagates as a tombstone, and the per-report merge
// keeps both when A and B each report something different.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { createSettingsSync, CAPABILITY } = require('../services/settings-sync');
const { createAgentReports } = require('../services/agent-reports');

const LINK = '0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b0c';
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const TOKEN_TO_B = `tae_${'a'.repeat(43)}`;
const TOKEN_TO_A = `tae_${'b'.repeat(43)}`;
const sha = value => crypto.createHash('sha256').update(value).digest('hex');

function sitesDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
}

function pair() {
  const wire = [];
  const make = (name, instanceId, peerName, token, ownHash) => {
    const clock = { now: 1000 };
    const reports = createAgentReports({
      db: sitesDb(), now: () => clock.now, engine: () => ({ id: instanceId, name }), version: () => '2.222.1', platform: () => 'darwin', agentOf: () => 'claude',
      randomId: () => `r-${crypto.randomBytes(4).toString('hex')}`, settingChanged: () => {},
    });
    const peer = { id: LINK, name: peerName, online: true, remoteServerId: 1, instanceId: null, baseUrl: `fake://${peerName}`, token };
    const links = { peers: () => [peer], onChange: () => () => {}, noteUnauthorized() {} };
    const registry = [{
      key: 'agent-reports', secret: false,
      read: () => reports.exportForSync(),
      write: (owner, value) => reports.importFromSync(value),
      ahead: (owner, value) => reports.aheadOfSync(value),
    }];
    const side = { name, instanceId, clock, reports, peer };
    side.service = createSettingsSync({
      db: sitesDb(), sessionSecret: `${name}-session-secret`, serviceLinks: links, registry, owner: () => 'owner',
      identity: () => ({ instance_id: instanceId, name }), issuedTokenHash: () => ownHash,
      request: (...args) => dispatch(side, ...args), now: () => clock.now, log: { warn() {}, error() {}, info() {} }, intervalMs: 0, debounceMs: 5,
    });
    return side;
  };
  const a = make('A', ID_A, 'B', TOKEN_TO_B, sha(TOKEN_TO_A));
  const b = make('B', ID_B, 'A', TOKEN_TO_A, sha(TOKEN_TO_B));
  a.other = b; b.other = a;
  async function dispatch(from, baseUrl, route, token, opts = {}) {
    const target = from.other;
    const body = opts.body === undefined ? undefined : JSON.parse(JSON.stringify(opts.body));
    const method = opts.method || 'GET';
    wire.push(`${from.name} ${method} ${route.split('?')[0]}`);
    const link = { id: LINK, revoked: false, peer_instance_id: from.instanceId };
    const url = new URL(route, 'http://peer');
    let answer;
    if (url.pathname === '/v1/info') answer = { capabilities: [CAPABILITY] };
    else if (method === 'GET' && url.pathname === '/v1/settings-sync') answer = target.service.engineDescribe(link, url.searchParams.get('public_key'));
    else if (method === 'POST' && url.pathname === '/v1/settings-sync/pull') answer = target.service.enginePull(link, body);
    else if (method === 'PUT' && url.pathname === '/v1/settings-sync') answer = target.service.enginePush(link, body);
    else throw Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
    return JSON.parse(JSON.stringify(answer));
  }
  return { a, b, wire };
}

const origin = { task_id: 7, terminal_id: 'default' };
const bug = (title, extra = {}) => ({ kind: 'bug', title, body: `${title}: it fails`, area: 'tcli oss', ...extra });

test('a report made on A reaches B with its engine, an update on B reaches A, and a removal propagates', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  const made = a.reports.create(bug('oss put fails'), origin).report;
  await a.service.syncAll();
  const onB = b.reports.get(made.id);
  assert.ok(onB, 'B received the report');
  assert.equal(onB.engine.name, 'A', 'it says which engine it came from');
  assert.equal(b.reports.list({}).reports[0].engine.id, ID_A);

  b.clock.now = 3000;
  b.reports.update(made.id, { status: 'fixed', fixed_in: '2.223.0', note: 'done' }, { task_id: 1, terminal_id: 'dev' });
  await b.service.syncAll();
  const onA = a.reports.get(made.id);
  assert.equal(onA.status, 'fixed');
  assert.equal(onA.fixed_in, '2.223.0');
  assert.equal(onA.history[0].by.engine.name, 'B');

  a.clock.now = 4000;
  a.reports.remove(made.id);
  await a.service.syncAll();
  assert.equal(b.reports.get(made.id), null, 'the removal propagated to B');
});

test('a different report on each engine: after the exchange both have both', async () => {
  const { a, b } = pair();
  a.clock.now = 2000; const ra = a.reports.create(bug('from a', { area: 'page' }), origin).report;
  await a.service.syncAll();
  b.clock.now = 3000; const rb = b.reports.create(bug('from b', { area: 'android' }), origin).report;
  await b.service.syncAll();
  for (const side of [a, b]) assert.deepEqual(side.reports.list({ status: 'all' }).reports.map(item => item.id).sort(), [ra.id, rb.id].sort(), `${side.name} has both`);
});

test('the same bug reported on two engines before they sync is two reports, until one is marked as the duplicate of the other', async () => {
  const { a, b } = pair();
  a.clock.now = 2000; const first = a.reports.create(bug('same'), origin).report;
  b.clock.now = 2500; const second = b.reports.create(bug('same'), origin).report;
  assert.notEqual(first.id, second.id);
  await a.service.syncAll();
  await a.service.syncAll(); // the round the merge asks for (fanOut) after the first one
  for (const side of [a, b]) assert.equal(side.reports.list({}).total, 2, `${side.name}: both are listed`);
  a.clock.now = 4000;
  a.reports.update(second.id, { duplicate_of: first.id, note: 'same bug' }, origin);
  await a.service.syncAll();
  assert.equal(b.reports.get(second.id).status, 'duplicate');
  assert.equal(b.reports.list({}).total, 1);
});

test('what only one engine has reaches the other even when the other made the newer change: the merge is sent back, and the rounds then settle', async () => {
  const { a, b } = pair();
  a.clock.now = 2000; const ra = a.reports.create(bug('only on a', { area: 'page' }), origin).report;
  b.clock.now = 3000; const rb = b.reports.create(bug('only on b', { area: 'android' }), origin).report;
  await a.service.syncAll(); // A pulls B's newer set and holds both
  assert.ok(a.reports.get(rb.id) && a.reports.get(ra.id));
  assert.equal(b.reports.get(ra.id), null, 'B has not heard of A\'s report yet');
  await a.service.syncAll(); // the merge is a version of its own: A pushes it
  assert.ok(b.reports.get(ra.id), 'B has it now, without a change of its own');
  const clocks = () => [a.service.meta()['agent-reports'], b.service.meta()['agent-reports']].map(meta => `${meta.updated_at}/${meta.updated_by}`);
  const settled = clocks();
  await a.service.syncAll(); await b.service.syncAll(); await a.service.syncAll();
  assert.deepEqual(clocks(), settled, 'no round changes a thing: no loop');
  assert.equal(settled[0], settled[1]);
});
