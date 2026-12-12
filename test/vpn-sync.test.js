// The VPN subscription as a synced setting (services/settings-sync.js registry entry 'vpn', scope 'shared', secret): two in-process sync services joined by one
// link, each with its own database and its own VPN service, exchanging values through the real engine handlers (as android-skip-rules-sync.test.js does). The
// address and the interval travel inside the encrypted envelope; the profile each engine fetched stays on it; a clear travels as a tombstone and wins over an
// older value; an engine that received the address fetches its own copy.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { createSettingsSync, CAPABILITY, SCOPES, defaultRegistry } = require('../services/settings-sync');
const { createVpn } = require('../services/vpn');

const LINK = '0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b0c';
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const TOKEN_TO_B = `tae_${'a'.repeat(43)}`;
const TOKEN_TO_A = `tae_${'b'.repeat(43)}`;
const OWNER = 'owner';
const ADDRESS = 'https://sub.example.test/api/v1/client/subscribe?token=SECRET-ADDRESS-1234';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const profileOf = name => `proxies:\n  - { name: "${name}", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: pw }\n`;

function stateDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
}

function pair() {
  const wire = [];
  const make = (name, instanceId, peerName, token, ownHash) => {
    const clock = { now: 1000 };
    const fetched = [];
    const vpnDb = stateDb();
    const vpn = createVpn({
      db: vpnDb, sessionSecret: `${name}-vpn-secret`, now: () => clock.now, owner: () => OWNER, settingChanged: () => {}, log: { warn() {} },
      // Each engine fetches its own copy: the profile names the engine, so a copy that traveled would be seen.
      fetchProfile: async address => { fetched.push(address); return { status: 200, body: Buffer.from(profileOf(`node-of-${name}`)) }; },
    });
    const peer = { id: LINK, name: peerName, online: true, remoteServerId: 1, instanceId: null, baseUrl: `fake://${peerName}`, token };
    const links = { peers: () => [peer], onChange: () => () => {}, noteUnauthorized() {} };
    const registry = [{ key: 'vpn', secret: true, read: owner => vpn.exportForSync(owner), write: (owner, value) => vpn.importFromSync(owner, value) }];
    const side = { name, instanceId, clock, vpn, vpnDb, fetched, peer };
    side.service = createSettingsSync({
      db: stateDb(), sessionSecret: `${name}-session-secret`, serviceLinks: links, registry, owner: () => OWNER,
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
    if (body !== undefined) wire.push(JSON.stringify(body));
    const link = { id: LINK, revoked: false, peer_instance_id: from.instanceId };
    const url = new URL(route, 'http://peer');
    let answer;
    if (url.pathname === '/v1/info') answer = { capabilities: [CAPABILITY] };
    else if (method === 'GET' && url.pathname === '/v1/settings-sync') answer = target.service.engineDescribe(link, url.searchParams.get('public_key'));
    else if (method === 'POST' && url.pathname === '/v1/settings-sync/pull') answer = target.service.enginePull(link, body);
    else if (method === 'PUT' && url.pathname === '/v1/settings-sync') answer = target.service.enginePush(link, body);
    else throw Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
    const text = JSON.stringify(answer);
    wire.push(text);
    return JSON.parse(text);
  }
  return { a, b, wire };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

test('the group is a shared, encrypted group of the registry', () => {
  assert.equal(SCOPES.vpn, 'shared');
  const entry = defaultRegistry({ db: stateDb(), sessionSecret: 'x' }).find(item => item.key === 'vpn');
  assert.ok(entry);
  assert.equal(entry.secret, true);
  assert.equal(entry.core, false);
});

test('the address and the interval travel encrypted; each engine fetches its own copy of the profile; the cache never travels', async () => {
  const { a, b, wire } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: ADDRESS, update_hours: 12 });
  assert.equal(a.vpn.view(OWNER).profile.proxies, 1);
  await a.service.syncAll();
  await settle();
  assert.deepEqual(b.vpn.exportForSync(OWNER), { subscription_url: ADDRESS, update_hours: 12, apps: { mode: 'all', packages: [] } }, 'B has the address and the interval');
  assert.deepEqual(b.fetched, [ADDRESS], 'B fetched the profile itself');
  assert.equal((await b.vpn.profile(OWNER)).text, profileOf('node-of-B'), 'B holds its own copy, not the one of A');
  assert.equal((await a.vpn.profile(OWNER)).text, profileOf('node-of-A'));
  const traffic = wire.join('\n');
  assert.ok(traffic.length > 0);
  assert.ok(!traffic.includes('SECRET-ADDRESS') && !traffic.includes('sub.example.test'), 'the address is never on the wire in the clear');
  assert.ok(!traffic.includes('node-of-A') && !traffic.includes('password'), 'no profile on the wire');
});

test('a change on B reaches A; a clear travels and removes the copy on the other engine', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: ADDRESS, update_hours: 12 });
  await a.service.syncAll();
  await settle();

  b.clock.now = 3000;
  await b.vpn.save(OWNER, { update_hours: 48 });
  await b.service.syncAll();
  assert.equal(a.vpn.view(OWNER).update_hours, 48, 'the interval chosen on B reached A');
  assert.equal(a.vpn.view(OWNER).has_subscription, true);

  a.clock.now = 4000;
  await a.vpn.save(OWNER, { subscription_url: '' });
  await a.service.syncAll();
  assert.equal(b.vpn.view(OWNER).has_subscription, false, 'the clear reached B');
  assert.deepEqual(b.vpn.view(OWNER).profile, { updated_at: null, proxies: 0, groups: [], error: null, changes: [] }, 'and B dropped its copy');

});

test('the default interval does not travel: both engines follow it; a choice (even 24) travels and is kept; an engine that still writes the old 24 sets no choice', async () => {
  const { a, b, wire } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: ADDRESS });
  await a.service.syncAll();
  await settle();
  assert.deepEqual(b.vpn.exportForSync(OWNER), { subscription_url: ADDRESS, apps: { mode: 'all', packages: [] } });
  assert.equal(a.vpn.view(OWNER).update_hours, 1);
  assert.equal(b.vpn.view(OWNER).update_hours, 1, 'B follows the default on its own');
  assert.ok(!wire.join('\n').includes('update_hours'), 'no interval on the wire while nobody chose one');

  a.clock.now = 3000;
  await a.vpn.save(OWNER, { update_hours: 24 });
  await a.service.syncAll();
  await settle();
  assert.equal(b.vpn.view(OWNER).update_hours, 24, 'a chosen 24 reaches B and stays there');
  assert.deepEqual(b.vpn.exportForSync(OWNER), { subscription_url: ADDRESS, update_hours: 24, hours_set: true, apps: { mode: 'all', packages: [] } });

  // An engine of an older version writes 24 for everybody: B reads it as "not chosen".
  b.vpn.importFromSync(OWNER, { subscription_url: ADDRESS, update_hours: 24, apps: { mode: 'all', packages: [] } });
  assert.equal(b.vpn.view(OWNER).update_hours, 1);
});

test('the apps chosen on the phone of A reach B in the same value, and travel encrypted', async () => {
  const { a, b, wire } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: ADDRESS });
  a.clock.now = 3000;
  a.vpn.saveApps(OWNER, { mode: 'allow', packages: ['com.secret.package', 'org.other.app'] });
  await a.service.syncAll();
  await settle();
  assert.deepEqual(b.vpn.getApps(OWNER), { mode: 'allow', packages: ['com.secret.package', 'org.other.app'] });
  assert.equal(b.vpn.view(OWNER).apps.count, 2);
  assert.ok(!wire.join('\n').includes('com.secret.package'), 'the app list is not on the wire in the clear');
  b.clock.now = 4000;
  b.vpn.saveApps(OWNER, { mode: 'all', packages: [] });
  await b.service.syncAll();
  assert.deepEqual(a.vpn.getApps(OWNER), { mode: 'all', packages: [] }, 'a change on B reaches A');
  assert.equal(a.vpn.view(OWNER).has_subscription, true, 'the address is still there');
});
