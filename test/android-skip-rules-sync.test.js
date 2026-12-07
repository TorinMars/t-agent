// The Android app's rule sets as a synced setting (services/settings-sync.js registry entry 'android-skip-rules', scope 'shared'): two in-process sync services
// joined by one link, each backed by its own rule store, exchanging values through the real engine handlers (as browser-sites-sync.test.js does). A set made on
// A reaches B, a switch on B reaches A, a delete is a tombstone, and two devices that change different sets, apps or switches at the same time lose nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { createSettingsSync, CAPABILITY } = require('../services/settings-sync');
const { createAndroidSkipRules } = require('../services/android-skip-rules');
const rules = require('../lib/skip-rules');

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
    const sites = createAndroidSkipRules({ db: sitesDb(), now: () => clock.now, deviceName: () => name, instanceId: () => instanceId, settingChanged: () => {} });
    const peer = { id: LINK, name: peerName, online: true, remoteServerId: 1, instanceId: null, baseUrl: `fake://${peerName}`, token };
    const links = { peers: () => [peer], onChange: () => () => {}, noteUnauthorized() {} };
    const registry = [{
      key: 'android-skip-rules', secret: false,
      read: () => sites.exportForSync(),
      write: (owner, value) => sites.importFromSync(value),
    }];
    const side = { name, instanceId, clock, sites, peer };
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

const file = (...list) => JSON.stringify({ format: rules.FORMAT, version: 1, name: 'Set', rules: list });
const splash = id => ({ id, app: 'com.example.app', text: ['Skip'] });

test('a set made on A appears on B, a switch on B reaches A, and a delete propagates as a tombstone', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  const set = a.sites.importFile(file(splash('r1')), { fileName: 'a.json' });
  await a.service.syncAll();
  assert.equal(b.sites.view().sets.length, 1, 'B received the set');
  assert.equal(b.sites.bundle().rules.length, 1);

  b.clock.now = 3000;
  b.sites.patch(set.id, { enabled: false, name: 'Off on B' });
  await b.service.syncAll();
  assert.equal(a.sites.view().sets[0].enabled, false);
  assert.equal(a.sites.view().sets[0].name, 'Off on B');
  assert.deepEqual(a.sites.bundle().rules, []);

  a.clock.now = 4000;
  a.sites.remove(set.id);
  await a.service.syncAll();
  assert.equal(b.sites.view().sets.length, 0, 'the delete reached B');
  // An older copy of the set on a device that was away does not bring it back.
  b.clock.now = 1500;
  assert.equal(b.sites.importFromSync({ sets: { [set.id]: { ...a.sites.read().tombstones[set.id], id: set.id, rules: [splash('r1')], name: 'Old', updated_at: 100, updated_by: 'A' } }, tombstones: {} }), false);
  assert.equal(b.sites.view().sets.length, 0);
});

test('two devices change different sets, apps and the built-in switch at the same time: nothing is lost', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  const one = a.sites.importFile(file(splash('r1')), { fileName: 'one.json' });
  a.sites.patchOffApps({ add: ['com.a.app'] });
  b.clock.now = 2500;
  const two = b.sites.importFile(file(splash('r2')), { fileName: 'two.json' });
  b.sites.patchOffApps({ add: ['com.b.app'] });
  b.sites.patchBuiltin({ enabled: false });
  await a.service.syncAll();
  // The device that pulled holds the union at once. The other one catches up with the next change on it (the same rule as the site library: the whole
  // value is exchanged and merged per entry on import, so only a device whose own last change lost the tie lags until then).
  const holder = [a, b].find(side => side.sites.view().sets.length === 2);
  assert.ok(holder, 'one device holds both sets right away');
  holder.clock.now = 5000;
  holder.sites.patchOffApps({ add: ['com.c.app'] });
  await holder.service.syncAll();
  for (const side of [a, b]) {
    assert.deepEqual(side.sites.view().sets.map(set => set.id).sort(), [one.id, two.id].sort(), `${side.name} has both sets`);
    assert.deepEqual(side.sites.view().off_apps, ['com.a.app', 'com.b.app', 'com.c.app'], `${side.name} has all apps`);
    assert.equal(side.sites.view().builtin.enabled, false, `${side.name} has the built-in switch off`);
  }
  // An app switched on again on one device wins over the older "off" of the other.
  a.clock.now = 6000;
  a.sites.patchOffApps({ remove: ['com.a.app'] });
  await a.service.syncAll();
  assert.deepEqual(b.sites.view().off_apps, ['com.b.app', 'com.c.app']);
});

test('the merge rules of the value: the newer version of a set wins, a tie goes to the greater device name, a bad set is not stored, null is a no-op', () => {
  const { a } = pair();
  const id = 's0123456789ab';
  const set = (updatedAt, by, name, list = [splash('r1')]) => ({ id, name, rules: list, enabled: true, updated_at: updatedAt, updated_by: by, source: { type: 'file', format: 'tagent' } });
  assert.equal(a.sites.importFromSync({ sets: { [id]: set(100, 'A', 'first') } }), true);
  assert.equal(a.sites.importFromSync({ sets: { [id]: set(50, 'Z', 'older') } }), false);
  assert.equal(a.sites.importFromSync({ sets: { [id]: set(100, 'B', 'tie') } }), true, 'the same time: the greater name wins');
  assert.equal(a.sites.view().sets[0].name, 'tie');
  assert.equal(a.sites.importFromSync({ sets: { [id]: set(200, 'Z', 'bad', [{ id: 'x' }]) } }), false, 'rules that this engine would not accept are not stored');
  assert.equal(a.sites.importFromSync({ sets: { 'not-an-id': set(300, 'A', 'x') } }), false);
  assert.equal(a.sites.importFromSync(null), false);
  assert.equal(a.sites.importFromSync({ tombstones: { [id]: { updated_at: 150, updated_by: 'A' } } }), true);
  assert.equal(a.sites.view().sets.length, 0);
  assert.equal(a.sites.importFromSync({ apps: { 'bad name': { off: true, updated_at: 5, updated_by: 'A' }, 'com.ok.app': { off: true, updated_at: 5, updated_by: 'A' } } }), true);
  assert.deepEqual(a.sites.view().off_apps, ['com.ok.app']);
  assert.throws(() => a.sites.importFromSync([]), { code: 'SKIP_RULES_INVALID_REQUEST' });
  assert.equal(a.sites.exportForSync() !== null, true);
  assert.equal(pair().a.sites.exportForSync(), null, 'nothing to send before anything was set');
});
