// A quiet change of the subscription ("What counts as a change" in docs/design/android-vpn.md): only the `server` of existing proxies moved, each under the same
// parent domain. The classifier, the cache mark `quiet_since` and the poll's `profile_quiet_s`, no event for a quiet change and one for a normal change, the
// route that clears the mark, the engine's log line and the summary of `tcli vpn`. Made-up host names only.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createVpn, isQuietChange, summarizeChange, parentDomain } = require('../services/vpn');
const { decryptToken } = require('../lib/token-crypto');

const OWNER = 'me';
const SECRET = 'session-secret';
const ADDRESS = 'https://sub.example.com/made-up-1234';

const profile = ({ servers = ['a1.nodes.example.test', 'b1.nodes.example.test'], port = 8388, names = ['HK 01', 'JP 01'], extra = [], group = ['HK 01', 'JP 01'], rules = ['MATCH,Proxy'] } = {}) => [
  'proxies:',
  ...names.map((name, index) => `  - { name: "${name}", type: ss, server: ${servers[index]}, port: ${port}, cipher: aes-128-gcm, password: "made-up-${index}" }`),
  ...extra,
  'proxy-groups:',
  `  - { name: Proxy, type: select, proxies: [${group.map(name => `"${name}"`).join(', ')}] }`,
  'rules:',
  ...rules.map(rule => `  - ${rule}`),
  '',
].join('\n');

test('the classifier: servers only under the same parent domain is quiet; anything else is normal', () => {
  const base = profile();
  assert.equal(isQuietChange(base, profile({ servers: ['a2.nodes.example.test', 'b1.nodes.example.test'] })), true, 'one server');
  assert.equal(isQuietChange(base, profile({ servers: ['x9.NODES.example.test.', 'y9.deep.sub.nodes.example.test'] })), true, 'both, other depth and case');
  assert.equal(isQuietChange(base, base), false, 'nothing changed is not a quiet change');
  assert.equal(isQuietChange(base, profile({ servers: ['a2.nodes.example.org', 'b1.nodes.example.test'] })), false, 'another parent domain');
  assert.equal(isQuietChange(base, profile({ servers: ['a2.nodes.example.test', 'b1.nodes.example.test'], port: 9000 })), false, 'a port');
  assert.equal(isQuietChange(base, profile({ servers: ['a2.nodes.example.test', 'b1.nodes.example.test'], names: ['HK 01', 'JP 02'] })), false, 'a renamed proxy');
  assert.equal(isQuietChange(base, profile({ extra: ['  - { name: "US 01", type: ss, server: c1.nodes.example.test, port: 8388, cipher: aes-128-gcm, password: "made-up-3" }'], group: ['HK 01', 'JP 01', 'US 01'] })), false, 'a new proxy');
  assert.equal(isQuietChange(base, profile({ group: ['JP 01', 'HK 01'] })), false, 'a group');
  assert.equal(isQuietChange(base, profile({ servers: ['a2.nodes.example.test', 'b1.nodes.example.test'], rules: ['DOMAIN,x.example,DIRECT', 'MATCH,Proxy'] })), false, 'a rule next to a server change');
  assert.equal(isQuietChange(profile({ servers: ['192.0.2.1', 'b1.nodes.example.test'] }), profile({ servers: ['192.0.2.2', 'b1.nodes.example.test'] })), false, 'an IP address that changes');
  assert.equal(isQuietChange(profile({ servers: ['192.0.2.1', 'b1.nodes.example.test'] }), profile({ servers: ['a1.nodes.example.test', 'b1.nodes.example.test'] })), false, 'an IP address to a name');
  assert.equal(isQuietChange(base, profile({ servers: ['a2.nodes.example.test', 'b1.nodes.example.test'] }).replace('type: ss', 'type: vmess')), false, 'a type');
  assert.equal(isQuietChange('a: [unclosed', base), false);
  assert.equal(isQuietChange(base, 'a: [unclosed'), false);
  assert.equal(parentDomain('a.b.example.test'), 'example.test');
  assert.equal(parentDomain('localhost'), null);
  assert.equal(parentDomain('2001:db8::1'), null);
  assert.deepEqual(summarizeChange(base, profile({ servers: ['a2.nodes.example.test', 'b1.nodes.example.test'] }), 5).quiet, true);
  assert.equal(summarizeChange(base, profile({ port: 1 }), 5).quiet, undefined);
});

function make() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const clock = { now: 1_000_000 };
  const told = [];
  const logged = [];
  const state = { body: profile() };
  const service = createVpn({
    db, sessionSecret: SECRET, now: () => clock.now, settingChanged: () => {}, owner: () => OWNER, log: { warn() {} },
    event: (owner, topic) => told.push([owner, topic]),
    vpnLog: { engine: (kind, fields) => logged.push({ kind, ...fields }) },
    fetchProfile: async () => ({ status: 200, body: Buffer.from(state.body) }),
  });
  const cache = () => JSON.parse(decryptToken(db.prepare('SELECT value FROM system_state WHERE key = ?').get(`vpn_profile_v1:${OWNER}`).value, SECRET));
  return { service, clock, told, logged, state, cache };
}

test('a quiet change renews the cache and marks it, sends no event; a normal change sends one and covers the quiet ones', async () => {
  const h = make();
  await h.service.save(OWNER, { subscription_url: ADDRESS });
  assert.deepEqual(h.told, [[OWNER, 'vpn-profile']], 'a new subscription: an event');
  assert.equal(h.cache().quiet_since, undefined);
  assert.deepEqual(h.logged, [], 'the first copy is not a change');

  const first = h.service.cachedProfile(OWNER);
  assert.equal(first.quiet, false);
  assert.equal(first.quiet_since, null);

  h.state.body = profile({ servers: ['a2.nodes.example.test', 'b2.nodes.example.test'] });
  h.clock.now += 3600_000;
  await h.service.refresh(OWNER);
  assert.equal(h.told.length, 1, 'no event for a quiet change');
  const at = h.clock.now;
  assert.equal(h.cache().quiet_since, at);
  assert.equal(h.cache().text, h.state.body, 'the newest text is cached (the ETag follows)');
  assert.equal(h.cache().changes.at(-1).quiet, true);
  assert.equal(h.service.view(OWNER).profile.changes.at(-1).quiet, true, 'the view says so');
  assert.deepEqual(h.logged, [{ kind: 'profile', quiet: true, sections: 1 }]);
  const copy = h.service.cachedProfile(OWNER);
  assert.equal(copy.quiet, true);
  assert.equal(copy.quiet_since, at);

  // A second quiet change keeps the time of the first unsent one.
  h.state.body = profile({ servers: ['a3.nodes.example.test', 'b3.nodes.example.test'] });
  h.clock.now += 3600_000;
  await h.service.refresh(OWNER);
  assert.equal(h.told.length, 1);
  assert.equal(h.cache().quiet_since, at);

  // The same content again (a fetch that changes nothing) keeps the mark.
  h.clock.now += 3600_000;
  await h.service.refresh(OWNER);
  assert.equal(h.cache().quiet_since, at);

  // A normal change is told at once and clears the mark.
  h.state.body = profile({ servers: ['a3.nodes.example.test', 'b3.nodes.example.test'], port: 9000 });
  h.clock.now += 3600_000;
  await h.service.refresh(OWNER);
  assert.deepEqual(h.told.at(-1), [OWNER, 'vpn-profile']);
  assert.equal(h.told.length, 2);
  assert.equal(h.cache().quiet_since, undefined);
  assert.equal(h.service.cachedProfile(OWNER).quiet, false);
  assert.deepEqual(h.logged.at(-1), { kind: 'profile', quiet: false, sections: 1 });

  // A quiet change again, then the phone's own fetch takes it; a Clash app's fetch does not.
  h.state.body = profile({ servers: ['a4.nodes.example.test', 'b4.nodes.example.test'], port: 9000 });
  h.clock.now += 3600_000;
  await h.service.refresh(OWNER);
  assert.equal(h.told.length, 2);
  assert.ok(h.cache().quiet_since);
  await h.service.profile(OWNER);
  assert.ok(h.cache().quiet_since, 'a plain read (a Clash app with the token) does not take it');
  await h.service.profile(OWNER, { taken: true });
  assert.equal(h.cache().quiet_since, undefined, 'the phone took it');
  assert.equal(h.service.cachedProfile(OWNER).quiet_since, null);
});

test('the profile route marks the phone\'s fetch as taken, not a token fetch', async () => {
  const express = require('express');
  const { createVpnProfileRouter } = require('../routes/vpn');
  const h = make();
  await h.service.save(OWNER, { subscription_url: ADDRESS });
  h.state.body = profile({ servers: ['a2.nodes.example.test', 'b1.nodes.example.test'] });
  h.clock.now += 3600_000;
  await h.service.refresh(OWNER);
  const token = h.service.makeToken(OWNER).token;
  const app = express();
  app.use('/p', createVpnProfileRouter({ service: () => h.service, authenticated: req => req.get('X-Test-Login') === '1', clientAddress: () => '203.0.113.9' }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/p`;
    assert.equal((await fetch(`${base}?token=${token}`)).status, 200);
    assert.ok(h.cache().quiet_since, 'a token fetch leaves it');
    assert.equal((await fetch(base, { headers: { 'X-Test-Login': '1' } })).status, 200);
    assert.equal(h.cache().quiet_since, undefined, 'the login fetch takes it');
  } finally { server.closeAllConnections(); server.close(); }
});
