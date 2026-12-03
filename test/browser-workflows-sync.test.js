// The browser workflows as a synced setting (services/settings-sync.js registry entry 'browser-workflows', scope 'shared'): two in-process sync
// services joined by one link, each backed by its own browser-workflows store, exchanging values through the real engine handlers (as
// settings-sync.test.js does). A workflow made on A reaches B, a change on B reaches A, and a delete propagates as a tombstone. The per-workflow
// merge keeps both when A and B edit different workflows; the run records are a union. The merge rules are also tested directly on two stores.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { createSettingsSync, CAPABILITY } = require('../services/settings-sync');
const { createBrowserWorkflows } = require('../services/browser-workflows');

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
    const sites = createBrowserWorkflows({ db: sitesDb(), now: () => clock.now, deviceName: () => name, settingChanged: () => {}, engineInfo: () => ({ instance_id: instanceId, name }) });
    const peer = { id: LINK, name: peerName, online: true, remoteServerId: 1, instanceId: null, baseUrl: `fake://${peerName}`, token };
    const links = { peers: () => [peer], onChange: () => () => {}, noteUnauthorized() {} };
    const registry = [{
      key: 'browser-workflows', secret: false,
      read: () => sites.exportForSync(),
      write: (owner, value) => sites.importFromSync(value),
    }];
    const side = { name, instanceId, clock, flows: sites, peer };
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


const wf = (name, extra = {}) => ({ name, site: 'acme.example', start_url: 'https://acme.example/', steps: [{ id: 's1', do: 'go', url: 'https://acme.example/' }], ...extra });

function direct() {
  const make = (name, start) => {
    const clock = { now: start };
    return { name, clock, db: sitesDb(), service: null, make: () => {} };
  };
  const sides = ['A', 'B'].map(name => {
    const side = make(name, 1000);
    side.service = createBrowserWorkflows({ db: side.db, now: () => side.clock.now, deviceName: () => name, settingChanged: () => {}, engineInfo: () => ({ instance_id: name, name }) });
    return side;
  });
  const copy = value => JSON.parse(JSON.stringify(value));
  const push = (from, to) => to.service.importFromSync(copy(from.service.exportForSync()));
  return { a: sides[0], b: sides[1], push };
}

test('a workflow made on A appears on B, an edit on B reaches A, and a delete propagates', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  const { workflow } = a.flows.save(wf('First'));
  await a.service.syncAll();
  assert.equal(b.flows.get(workflow.id).name, 'First', 'B received the workflow');

  b.clock.now = 3000;
  b.flows.patch(workflow.id, { name: 'First (edited on B)' });
  await b.service.syncAll();
  assert.equal(a.flows.get(workflow.id).name, 'First (edited on B)', 'A received the edit of B');

  a.clock.now = 4000;
  a.flows.remove(workflow.id);
  await a.service.syncAll();
  assert.throws(() => b.flows.get(workflow.id), error => error.code === 'WORKFLOW_NOT_FOUND', 'the delete propagated to B');
});

test('a run record travels, and a finished one beats a running one', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  const { workflow } = a.flows.save(wf('Runs'));
  const run = a.flows.startRun(workflow.id, { steps_total: 1, owner: 'a|b' });
  await a.service.syncAll();
  assert.equal(b.flows.runs(workflow.id)[0].id, run.id);
  assert.equal(b.flows.runs(workflow.id)[0].outcome, 'running');
  a.clock.now = 2500;
  a.flows.updateRun(run.id, { outcome: 'ok', steps_done: 1 }, { owner: 'a|b' });
  await a.service.syncAll();
  assert.equal(b.flows.runs(workflow.id)[0].outcome, 'ok');
});

test('different workflows on each store: the merge keeps both', () => {
  const { a, b, push } = direct();
  a.clock.now = 2000; const one = a.service.save(wf('One')).workflow;
  b.clock.now = 3000; const two = b.service.save(wf('Two')).workflow;
  push(a, b); push(b, a);
  for (const side of [a, b]) {
    assert.equal(side.service.get(one.id).name, 'One', `${side.name} has One`);
    assert.equal(side.service.get(two.id).name, 'Two', `${side.name} has Two`);
  }
  assert.equal(push(a, b), false, 'nothing changes when both are the same');
});

test('the newer edit wins; a tie goes to the greater device name', () => {
  const { a, b, push } = direct();
  a.clock.now = 2000; const { workflow } = a.service.save(wf('Base'));
  push(a, b);
  a.clock.now = 3000; a.service.patch(workflow.id, { name: 'Edit A' });
  b.clock.now = 4000; b.service.patch(workflow.id, { name: 'Edit B' });
  push(a, b); push(b, a);
  assert.equal(a.service.get(workflow.id).name, 'Edit B');
  assert.equal(b.service.get(workflow.id).name, 'Edit B');
  b.clock.now = 5000; b.service.patch(workflow.id, { name: 'Tie B' });
  a.clock.now = 5000; a.service.patch(workflow.id, { name: 'Tie A' });
  push(a, b); push(b, a);
  assert.equal(a.service.get(workflow.id).name, 'Tie B', 'B is the greater name');
  assert.equal(b.service.get(workflow.id).name, 'Tie B');
  assert.deepEqual(a.service.get(workflow.id), b.service.get(workflow.id), 'the copies are the same document');
});

test('a deletion beats an older edit, and an older edit does not bring a deleted workflow back', () => {
  const { a, b, push } = direct();
  a.clock.now = 2000; const { workflow } = a.service.save(wf('Doomed'));
  push(a, b);
  b.clock.now = 3000; b.service.patch(workflow.id, { name: 'Edited on B' });
  a.clock.now = 4000; a.service.remove(workflow.id);
  push(b, a); // the older edit reaches A: the deletion stays
  assert.throws(() => a.service.get(workflow.id), error => error.code === 'WORKFLOW_NOT_FOUND');
  push(a, b); // the deletion reaches B and beats the edit
  assert.throws(() => b.service.get(workflow.id), error => error.code === 'WORKFLOW_NOT_FOUND');
  assert.deepEqual(b.service.exportForSync().workflows, {});
  assert.ok(b.service.exportForSync().tombstones[workflow.id]);
  // an edit newer than the deletion wins over the tombstone
  const { a: c, b: d, push: send } = direct();
  c.clock.now = 2000; const made = c.service.save(wf('Back'));
  send(c, d);
  d.clock.now = 3000; d.service.remove(made.workflow.id);
  c.clock.now = 4000; c.service.patch(made.workflow.id, { name: 'Edited later' });
  send(d, c);
  assert.equal(c.service.get(made.workflow.id).name, 'Edited later');
  send(c, d);
  assert.equal(d.service.get(made.workflow.id).name, 'Edited later', 'the later edit travels and clears the tombstone');
  assert.deepEqual(d.service.exportForSync().tombstones, {});
});

test('runs: the union per run id, a finished record beats a running one, 10 kept, none of a deleted workflow', () => {
  const { a, b, push } = direct();
  a.clock.now = 2000; const { workflow } = a.service.save(wf('Runs'));
  push(a, b);
  a.clock.now = 2100; const first = a.service.startRun(workflow.id, { steps_total: 1, owner: 'x|y' });
  b.clock.now = 2200; const second = b.service.startRun(workflow.id, { steps_total: 1, owner: 'x|y' });
  push(a, b); push(b, a);
  for (const side of [a, b]) assert.deepEqual(side.service.runs(workflow.id).map(run => run.id).sort(), [first.id, second.id].sort(), `${side.name} has both runs`);
  a.clock.now = 2300; a.service.updateRun(first.id, { outcome: 'ok', steps_done: 1 }, { owner: 'x|y' });
  push(a, b);
  assert.equal(b.service.runs(workflow.id).find(run => run.id === first.id).outcome, 'ok', 'the finished record replaced the running one');
  push(b, a); // the running copy of B no longer exists; A keeps its finished one
  assert.equal(a.service.runs(workflow.id).find(run => run.id === first.id).outcome, 'ok');

  for (let i = 0; i < 12; i += 1) { a.clock.now += 10; a.service.startRun(workflow.id, { owner: 'x|y' }); }
  push(a, b);
  assert.equal(b.service.runs(workflow.id).length, 10);

  a.clock.now += 5; a.service.remove(workflow.id);
  push(a, b);
  assert.deepEqual(b.service.exportForSync().runs, {}, 'the runs of a deleted workflow are gone');
  // runs that arrive for a workflow the store does not have are not kept
  b.service.importFromSync({ workflows: {}, tombstones: {}, runs: { wf_neverther1: [{ id: 'wr_aaaaaaaaaa', workflow_id: 'wf_neverther1', outcome: 'ok', started_at: b.clock.now }] } });
  assert.deepEqual(b.service.exportForSync().runs, {});
});

test('runs older than 30 days do not come in', () => {
  const { a, b, push } = direct();
  a.clock.now = 2000; const { workflow } = a.service.save(wf('Old'));
  a.service.startRun(workflow.id, { owner: 'x|y' });
  push(a, b);
  b.clock.now += 31 * 24 * 60 * 60 * 1000;
  assert.deepEqual(b.service.runs(workflow.id), []);
});

test('null and a value of another shape change nothing; an invalid or secret-looking incoming workflow is dropped', () => {
  const { a, b, push } = direct();
  a.clock.now = 2000; const { workflow } = a.service.save(wf('Keep'));
  push(a, b);
  for (const value of [null, undefined, 'text', 5, [], { workflows: 'x', tombstones: 3, runs: [] }]) assert.equal(b.service.importFromSync(value), false);
  assert.equal(b.service.get(workflow.id).name, 'Keep');

  const incoming = id => ({ workflows: { [id]: { ...workflow, id, updated_at: 9999, updated_by: 'peer' } }, tombstones: {}, runs: {} });
  const bad = incoming('wf_invalid001'); bad.workflows.wf_invalid001.steps = [];
  assert.equal(b.service.importFromSync(bad), false);
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const secret = incoming('wf_secret0001'); secret.workflows.wf_secret0001.steps = [{ id: 's1', do: 'go', url: 'https://acme.example/' }, { id: 's2', do: 'type', target: { tag: 'input', selector: '#a' }, text: jwt }];
  assert.equal(b.service.importFromSync(secret), false);
  const wrongKey = incoming('not-an-id');
  assert.equal(b.service.importFromSync(wrongKey), false);
  assert.deepEqual(Object.keys(b.service.exportForSync().workflows), [workflow.id]);
  // the good one is taken
  assert.equal(b.service.importFromSync(incoming('wf_good000001')), true);
  assert.equal(b.service.get('wf_good000001').updated_by, 'peer');
});

test('the sync never calls the settings hook', () => {
  const changed = [];
  const db = sitesDb();
  const service = createBrowserWorkflows({ db, settingChanged: group => changed.push(group), deviceName: () => 'A' });
  service.importFromSync({ workflows: { wf_peer000001: { ...wf('Peer'), id: 'wf_peer000001', updated_at: 5, updated_by: 'B', version: 1 } }, tombstones: { wf_gone000001: { updated_at: 1, updated_by: 'B' } }, runs: {} });
  assert.deepEqual(changed, []);
  assert.equal(service.get('wf_peer000001').name, 'Peer');
});
