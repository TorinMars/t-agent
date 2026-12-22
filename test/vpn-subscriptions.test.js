// Several subscriptions ("Several subscriptions" in docs/design/android-vpn.md and docs/design/settings-sync.md): the default subscription is the old single address,
// the added ones are entries of the shared setting `vpn:<owner>` merged per id by the sync, each engine fetches and caches the ones it uses for itself. Fakes only:
// the provider is a function, the clock is a number, the sync is two in-process services joined by a link; no network, no real core.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const Database = require('better-sqlite3');
const { createSettingsSync, CAPABILITY } = require('../services/settings-sync');
const { createVpn, mergeSubscriptions, mergeChoice, cleanSubscriptions, checkName, SUB, VpnError } = require('../services/vpn');
const { createVpnRouter, createVpnAppConfigRouter, createVpnProfileRouter } = require('../routes/vpn');
const syncStore = require('../services/settings-sync-store');

const OWNER = 'me';
const SECRET = 'session-secret';
const profileOf = name => `proxies:\n  - { name: "${name}", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: pw }\nrules:\n  - MATCH,DIRECT\n`;
const DEFAULT_URL = 'https://default.example.test/sub?token=DEFAULT-TOKEN-1111';
const WORK_URL = 'https://work.example.test/sub?token=WORK-TOKEN-2222';

function stateDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
}
const rawRow = (db, key) => db.prepare('SELECT value FROM system_state WHERE key = ?').get(key);

// One service with a fake provider that answers by address and counts the fetches.
function make(options = {}) {
  const db = options.db || stateDb();
  const clock = { now: 1_000_000 };
  const fetched = [];
  const events = [];
  const changes = [];
  let counter = 0;
  const service = createVpn({
    db, sessionSecret: SECRET, now: () => clock.now, owner: () => OWNER, log: { warn() {} },
    settingChanged: group => changes.push(group),
    event: (name, topic) => events.push(topic),
    newId: () => `s${(counter += 1).toString().padStart(3, '0')}`,
    fetchProfile: async address => { fetched.push(address); return { status: 200, body: Buffer.from(profileOf(`node-of-${address.split('.')[0].split('//')[1]}`)) }; },
    usedIds: () => [],
    ...options.service,
  });
  return { db, clock, fetched, events, changes, service };
}

test('the old single address is the default subscription, "Default", without a rewrite of the row', async () => {
  const { db, service, fetched } = make();
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  const before = rawRow(db, `vpn:${OWNER}`).value;
  const list = service.list(OWNER);
  assert.equal(list.max, 20);
  assert.equal(list.subscriptions.length, 1);
  const [first] = list.subscriptions;
  assert.equal(first.id, 'default');
  assert.equal(first.name, 'Default');
  assert.equal(first.default, true);
  assert.equal(first.has_url, true);
  assert.equal(first.hint, 'https://default.example.test/…1111');
  assert.equal(first.profile.proxies, 1);
  assert.equal(rawRow(db, `vpn:${OWNER}`).value, before, 'reading the list does not rewrite the row');
  assert.equal(fetched.length, 1);
  // the default's view for the Android app has no new field, and the export has the old shape
  assert.deepEqual(Object.keys(service.view(OWNER)).sort(), ['apps', 'has_subscription', 'profile', 'subscription_hint', 'token', 'update_hours']);
  assert.deepEqual(service.exportForSync(OWNER), { subscription_url: DEFAULT_URL, apps: { mode: 'all', packages: [] } });
  // no address yet: the default is still listed first
  const empty = make();
  assert.deepEqual(empty.service.list(OWNER).subscriptions.map(item => [item.id, item.has_url]), [['default', false]]);
});

test('add, rename, change the address, delete: names are one line of at most 60 characters, the address checks are the same, the list never shows an address', async () => {
  const { db, service, fetched, changes, events, clock } = make();
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  changes.length = 0;
  events.length = 0;
  const added = await service.addSubscription(OWNER, { name: '  Work   rules ', url: WORK_URL, update_hours: 6 });
  assert.equal(added.name, 'Work rules');
  assert.equal(added.default, false);
  assert.equal(added.hint, 'https://work.example.test/…2222');
  assert.equal(added.update_hours, 6);
  assert.equal(added.profile.proxies, 1, 'fetched at once');
  assert.deepEqual(changes, ['vpn']);
  assert.deepEqual(events, [], 'the phone is told nothing about an added subscription');
  assert.match(added.id, /^[a-z0-9][a-z0-9-]{1,23}$/);
  assert.ok(rawRow(db, `vpn_profile_v1:${OWNER}:${added.id}`), 'its cache has its own key');
  assert.ok(rawRow(db, `vpn_profile_v1:${OWNER}`), 'the default keeps its key');

  for (const bad of ['', '   ', 'x'.repeat(SUB.nameChars + 1), 'a\u0007b']) {
    await assert.rejects(service.addSubscription(OWNER, { name: bad, url: WORK_URL }), { code: 'VPN_SUBSCRIPTION_NAME_INVALID' }, JSON.stringify(bad));
  }
  assert.equal(checkName('a\nb  c'), 'a b c', 'a line break is a space: one line');
  assert.equal(checkName('x'.repeat(SUB.nameChars)).length, SUB.nameChars);
  for (const url of ['', 'ftp://x.example/a', 'https://a b.example', 5]) await assert.rejects(service.addSubscription(OWNER, { name: 'n', url }), { code: 'VPN_URL_INVALID' });
  await assert.rejects(service.addSubscription(OWNER, { name: 'n', url: WORK_URL, update_hours: 7 }), { code: 'VPN_HOURS_INVALID' });

  clock.now += 1000;
  const renamed = await service.updateSubscription(OWNER, added.id, { name: 'Office' });
  assert.equal(renamed.name, 'Office');
  assert.equal(fetched.length, 2, 'a rename fetches nothing');
  const moved = await service.updateSubscription(OWNER, added.id, { url: 'https://other.example.test/sub?x=9999' });
  assert.equal(moved.hint, 'https://other.example.test/…9999');
  assert.equal(fetched.length, 3, 'a new address is fetched');
  assert.equal(moved.profile.proxies, 1);

  const text = JSON.stringify(service.list(OWNER));
  assert.ok(!text.includes('WORK-TOKEN') && !text.includes('DEFAULT-TOKEN') && !text.includes('x=9999'), 'no address in the list');

  await assert.rejects(service.updateSubscription(OWNER, 'nope', { name: 'x' }), { code: 'VPN_SUBSCRIPTION_NOT_FOUND', statusCode: 404 });
  await assert.rejects(service.updateSubscription(OWNER, 'default', { name: 'Mine' }), { code: 'VPN_SUBSCRIPTION_DEFAULT' });
  assert.throws(() => service.removeSubscription(OWNER, 'default'), { code: 'VPN_SUBSCRIPTION_DEFAULT', statusCode: 409 });
  assert.throws(() => service.removeSubscription(OWNER, 'nope'), { code: 'VPN_SUBSCRIPTION_NOT_FOUND' });
  const left = service.removeSubscription(OWNER, added.id);
  assert.deepEqual(left.subscriptions.map(item => item.id), ['default']);
  assert.equal(rawRow(db, `vpn_profile_v1:${OWNER}:${added.id}`), undefined, 'its cache is gone');
  assert.equal(service.exportForSync(OWNER).subscriptions, undefined);
  assert.deepEqual(Object.keys(service.exportForSync(OWNER).subscriptions_gone), [added.id], 'a tombstone is kept');
  assert.equal(service.cachedProfile(OWNER).text.includes('node-of-default'), true, 'the default profile is untouched');
});

test('the default can have its address and interval set through the subscription routes of the service; its name stays', async () => {
  const { service } = make();
  const set = await service.updateSubscription(OWNER, 'default', { url: DEFAULT_URL, update_hours: 12 });
  assert.equal(set.id, 'default');
  assert.equal(set.update_hours, 12);
  assert.equal(service.view(OWNER).has_subscription, true);
  await assert.rejects(service.updateSubscription(OWNER, 'default', { url: '' }), { code: 'VPN_URL_INVALID' });
});

test('at most 20 subscriptions, the default included', async () => {
  const { service } = make();
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  for (let i = 1; i < SUB.max; i += 1) await service.addSubscription(OWNER, { name: `s${i}`, url: `https://h${i}.example.test/sub` });
  assert.equal(service.list(OWNER).subscriptions.length, SUB.max);
  await assert.rejects(service.addSubscription(OWNER, { name: 'one more', url: WORK_URL }), { code: 'VPN_SUBSCRIPTION_LIMIT', statusCode: 409 });
});

test('the timer fetches the default and the subscriptions in use here; the others only on demand; the chosen one that was never fetched is fetched once', async () => {
  const used = { ids: [] };
  const { service, fetched, clock } = make({ service: { usedIds: () => used.ids } });
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  const a = await service.addSubscription(OWNER, { name: 'A', url: 'https://a.example.test/s' });
  const b = await service.addSubscription(OWNER, { name: 'B', url: 'https://b.example.test/s' });
  fetched.length = 0;
  clock.now += 2 * 3600_000;
  assert.equal(await service.refreshDue(), true);
  assert.deepEqual(fetched, [DEFAULT_URL], 'unused subscriptions are not fetched by the timer');
  used.ids = [b.id];
  fetched.length = 0;
  clock.now += 2 * 3600_000;
  await service.refreshDue();
  assert.deepEqual(fetched.sort(), [DEFAULT_URL, 'https://b.example.test/s'].sort(), 'the one this engine uses is fetched too');
  assert.ok(!fetched.includes('https://a.example.test/s'));
  // on demand
  fetched.length = 0;
  clock.now += 60_000;
  const view = await service.refreshSubscription(OWNER, a.id);
  assert.equal(view.id, a.id);
  assert.deepEqual(fetched, ['https://a.example.test/s']);
});

test('ensureProfile fetches a subscription that has no cache once, and never twice; the state says what the engine proxy needs', async () => {
  const first = make();
  const { service: a } = first;
  await a.save(OWNER, { subscription_url: DEFAULT_URL });
  const entry = await a.addSubscription(OWNER, { name: 'Work', url: WORK_URL });
  // another engine: the same value arrives by the sync, no cache yet
  const second = make();
  second.service.importFromSync(OWNER, a.exportForSync(OWNER));
  await new Promise(resolve => setImmediate(resolve)); // the default's fetch that an arriving address makes
  second.fetched.length = 0;
  let state = second.service.subscriptionState(OWNER, entry.id);
  assert.equal(state.name, 'Work');
  assert.equal(state.copy, null);
  assert.equal(state.failed, false);
  assert.equal(await second.service.ensureProfile(OWNER, entry.id), true);
  assert.equal(await second.service.ensureProfile(OWNER, entry.id), false, 'a second call has nothing to do');
  assert.deepEqual(second.fetched, [WORK_URL]);
  state = second.service.subscriptionState(OWNER, entry.id);
  assert.ok(state.copy && state.copy.text.includes('node-of-work'));
  assert.equal(state.proxies, 1);
  assert.equal(second.service.subscriptionState(OWNER, 'gone-id'), null, 'a deleted or unknown one is null: never another in its place');
  // a failing provider: the state is `failed` and the copy stays null
  const bad = make({ service: { fetchProfile: async () => ({ status: 500, body: Buffer.from('x') }) } });
  bad.service.importFromSync(OWNER, a.exportForSync(OWNER));
  await bad.service.ensureProfile(OWNER, entry.id);
  const failed = bad.service.subscriptionState(OWNER, entry.id);
  assert.equal(failed.copy, null);
  assert.equal(failed.failed, true);
});

test('the default subscription is as it was: the same cache key, the phone is told of a change, the profile route reads it, an added one does not touch it', async () => {
  const { db, service, events } = make();
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  assert.deepEqual(events, ['vpn-profile']);
  const row = rawRow(db, `vpn_profile_v1:${OWNER}`);
  assert.ok(row);
  const cacheBefore = syncStore.readState(db, `vpn_profile_v1:${OWNER}`, SECRET);
  assert.equal(cacheBefore.url_hash, crypto.createHash('sha256').update(DEFAULT_URL).digest('hex'));
  await service.addSubscription(OWNER, { name: 'Work', url: WORK_URL });
  assert.deepEqual(syncStore.readState(db, `vpn_profile_v1:${OWNER}`, SECRET), cacheBefore, 'adding does not touch the default cache');
  assert.deepEqual(events, ['vpn-profile'], 'and tells the phone nothing');
  const profile = await service.profile(OWNER);
  assert.ok(profile.text.includes('node-of-default'));
  assert.equal(service.cachedProfile(OWNER).sha256, profile.sha256);
});

// ---- The merge ----
const entry = (id, name, at, by = 'A') => ({ id, name, url: `https://${id}.example.test/s`, at, by });
const set = (subscriptions, gone = {}) => ({ subscriptions, gone });
const NOW = { now: 100 }; // the merge drops tombstones older than 90 days: the small times of these tests are "now"

test('merge per entry: an add is never lost, the newest edit of an entry wins, a tie goes to the greater engine id', () => {
  const merged = mergeSubscriptions(set([entry('aaa1', 'one', 10)]), set([entry('bbb2', 'two', 11)]), NOW);
  assert.deepEqual(merged.subscriptions.map(item => item.id), ['aaa1', 'bbb2']);
  const rename = mergeSubscriptions(set([entry('aaa1', 'old', 10)]), set([entry('aaa1', 'new', 20, 'B')]));
  assert.equal(rename.subscriptions[0].name, 'new');
  const reverse = mergeSubscriptions(set([entry('aaa1', 'new', 20, 'B')]), set([entry('aaa1', 'old', 10)]));
  assert.deepEqual(reverse, rename, 'the order of the two does not matter');
  const tie = mergeSubscriptions(set([entry('aaa1', 'from A', 10, 'A')]), set([entry('aaa1', 'from B', 10, 'B')]));
  assert.equal(tie.subscriptions[0].name, 'from B');
});

test('merge: a deletion is a tombstone with a time; it beats an entry that is not later, and a later edit of the entry beats it', () => {
  const live = entry('aaa1', 'one', 10);
  const gone = { aaa1: { at: 20, by: 'B' } };
  const deleted = mergeSubscriptions(set([live]), set([], gone), NOW);
  assert.deepEqual(deleted.subscriptions, []);
  assert.deepEqual(deleted.gone, gone);
  assert.deepEqual(mergeSubscriptions(set([], gone), set([live]), NOW), deleted);
  const edited = mergeSubscriptions(set([entry('aaa1', 'edited later', 30)]), set([], gone), NOW);
  assert.equal(edited.subscriptions.length, 1, 'an edit after the deletion brings the entry back');
  assert.deepEqual(edited.gone, {}, 'and the tombstone is dropped');
  const tied = mergeSubscriptions(set([entry('aaa1', 'same time', 20)]), set([], gone), NOW);
  assert.deepEqual(tied.subscriptions, [], 'a deletion at the same time wins');
  // old tombstones are dropped
  const old = mergeSubscriptions(set([]), set([], { zzz9: { at: 1, by: 'A' } }), { now: 1 + SUB.goneMaxAgeMs + 1 });
  assert.deepEqual(old.gone, {});
});

test('cleanSubscriptions refuses damaged lists; merging is idempotent', () => {
  assert.equal(cleanSubscriptions('x'), null);
  assert.equal(cleanSubscriptions([{ id: 'default', name: 'n', url: WORK_URL, at: 1 }]), null, 'default is reserved');
  assert.equal(cleanSubscriptions([{ id: 'ok-1', name: 'n', url: 'ftp://x', at: 1 }]), null);
  assert.equal(cleanSubscriptions([{ id: 'ok-1', name: '', url: WORK_URL, at: 1 }]), null);
  assert.equal(cleanSubscriptions([], { 'ok-1': { at: -1 } }), null);
  const a = set([entry('aaa1', 'one', 10)], { bbb2: { at: 5, by: 'A' } });
  assert.deepEqual(mergeSubscriptions(a, a, NOW), a);
  assert.ok(VpnError);
});

// ---- Two devices ----
const LINK = '0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b0c';
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const TOKEN_TO_B = `tae_${'a'.repeat(43)}`;
const TOKEN_TO_A = `tae_${'b'.repeat(43)}`;
const sha = value => crypto.createHash('sha256').update(value).digest('hex');

function pair() {
  const wire = [];
  const make2 = (name, instanceId, peerName, token, ownHash) => {
    const clock = { now: 1000 };
    let counter = 0;
    const vpn = createVpn({
      db: stateDb(), sessionSecret: `${name}-vpn-secret`, now: () => clock.now, owner: () => OWNER, settingChanged: () => {}, log: { warn() {} },
      fetchProfile: async () => ({ status: 200, body: Buffer.from(profileOf(`node-of-${name}`)) }),
      newId: () => `${name.toLowerCase()}${(counter += 1).toString().padStart(3, '0')}`, selfId: () => instanceId, usedIds: () => [],
    });
    const peer = { id: LINK, name: peerName, online: true, remoteServerId: 1, instanceId: null, baseUrl: `fake://${peerName}`, token };
    const links = { peers: () => [peer], onChange: () => () => {}, noteUnauthorized() {} };
    const registry = [{ key: 'vpn', secret: true, read: owner => vpn.exportForSync(owner), write: (owner, value) => vpn.importFromSync(owner, value), ahead: (owner, value) => vpn.aheadOfSync(owner, value) }];
    const side = { name, instanceId, clock, vpn };
    side.service = createSettingsSync({
      db: stateDb(), sessionSecret: `${name}-session-secret`, serviceLinks: links, registry, owner: () => OWNER,
      identity: () => ({ instance_id: instanceId, name }), issuedTokenHash: () => ownHash,
      request: (...args) => dispatch(side, ...args), now: () => clock.now, log: { warn() {}, error() {}, info() {} }, intervalMs: 0, debounceMs: 5,
    });
    return side;
  };
  const a = make2('A', ID_A, 'B', TOKEN_TO_B, sha(TOKEN_TO_A));
  const b = make2('B', ID_B, 'A', TOKEN_TO_A, sha(TOKEN_TO_B));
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
// Rounds of sync both ways until quiet.
async function converge(a, b) { for (let i = 0; i < 3; i += 1) { await a.service.syncAll(); await settle(); await b.service.syncAll(); await settle(); } }
const names = side => Object.fromEntries(side.vpn.list(OWNER).subscriptions.map(item => [item.id, item.name]));

test('two devices add at the same time: both subscriptions are on both devices; the addresses travel only in the encrypted envelope', async () => {
  const { a, b, wire } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: DEFAULT_URL });
  await converge(a, b);
  a.clock.now = 3000;
  b.clock.now = 3000;
  const onA = await a.vpn.addSubscription(OWNER, { name: 'From A', url: 'https://a.example.test/sub?t=AAAA-SECRET' });
  const onB = await b.vpn.addSubscription(OWNER, { name: 'From B', url: 'https://b.example.test/sub?t=BBBB-SECRET' });
  await converge(a, b);
  const want = { default: 'Default', [onA.id]: 'From A', [onB.id]: 'From B' };
  assert.deepEqual(names(a), want);
  assert.deepEqual(names(b), want);
  assert.deepEqual(a.vpn.exportForSync(OWNER), b.vpn.exportForSync(OWNER), 'the same value on both');
  const traffic = wire.join('\n');
  assert.ok(!/SECRET|example\.test/.test(traffic), 'no address on the wire in the clear');
});

test('a rename on one device and a deletion of another entry on the other: both changes stay; a later rename beats an earlier one', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: DEFAULT_URL });
  const one = await a.vpn.addSubscription(OWNER, { name: 'One', url: 'https://one.example.test/s' });
  const two = await a.vpn.addSubscription(OWNER, { name: 'Two', url: 'https://two.example.test/s' });
  await converge(a, b);
  assert.deepEqual(names(b), { default: 'Default', [one.id]: 'One', [two.id]: 'Two' });

  a.clock.now = 3000;
  b.clock.now = 3100;
  await a.vpn.updateSubscription(OWNER, one.id, { name: 'One renamed on A' });
  b.vpn.removeSubscription(OWNER, two.id);
  await converge(a, b);
  assert.deepEqual(names(a), { default: 'Default', [one.id]: 'One renamed on A' });
  assert.deepEqual(names(b), names(a));

  a.clock.now = 4000;
  b.clock.now = 4500;
  await a.vpn.updateSubscription(OWNER, one.id, { name: 'A later' });
  await b.vpn.updateSubscription(OWNER, one.id, { name: 'B latest' });
  await converge(a, b);
  assert.equal(names(a)[one.id], 'B latest');
  assert.equal(names(b)[one.id], 'B latest');
});

test('a deletion on one device and a rename of the same entry on the other: the later one wins, on both devices', async () => {
  for (const [deleteAt, renameAt, kept] of [[5000, 4000, false], [4000, 5000, true]]) {
    const { a, b } = pair();
    a.clock.now = 2000;
    const one = await a.vpn.addSubscription(OWNER, { name: 'One', url: 'https://one.example.test/s' });
    await converge(a, b);
    a.clock.now = deleteAt;
    b.clock.now = renameAt;
    a.vpn.removeSubscription(OWNER, one.id);
    await b.vpn.updateSubscription(OWNER, one.id, { name: 'Renamed on B' });
    await converge(a, b);
    for (const side of [a, b]) assert.equal(Boolean(names(side)[one.id]), kept, `${side.name}: delete at ${deleteAt}, rename at ${renameAt}`);
    assert.deepEqual(a.vpn.exportForSync(OWNER), b.vpn.exportForSync(OWNER));
  }
});

test('a peer that cleared the default address does not take the added subscriptions away', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: DEFAULT_URL });
  await converge(a, b);
  a.clock.now = 3000;
  const mine = await a.vpn.addSubscription(OWNER, { name: 'Mine', url: 'https://mine.example.test/s' });
  b.clock.now = 4000;
  await b.vpn.save(OWNER, { subscription_url: '' });
  await converge(a, b);
  assert.equal(a.vpn.view(OWNER).has_subscription, false, 'the clear took effect');
  assert.equal(names(a)[mine.id], 'Mine');
  assert.equal(names(b)[mine.id], 'Mine', 'and the added subscription is on both devices');
});

// ---- The routes ----
async function withRoutes(run) {
  const { service } = make();
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: OWNER } }; next(); });
  app.use('/api/vpn', createVpnRouter({ service, requireAuth: (req, res, next) => next(), clientOrigin: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const call = async (method, route, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/vpn${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  try { await run(call, service); } finally { await new Promise(resolve => server.close(resolve)); }
}

test('the routes: list with masked hints, add, edit, refresh one, delete; short codes for the refusals', async () => {
  await withRoutes(async call => {
    assert.equal((await call('PUT', '/config', { subscription_url: DEFAULT_URL })).status, 200);
    const added = await call('POST', '/subscriptions', { name: 'Work', url: WORK_URL });
    assert.equal(added.status, 200);
    assert.equal(added.body.name, 'Work');
    const list = await call('GET', '/subscriptions');
    assert.deepEqual(list.body.subscriptions.map(item => item.name), ['Default', 'Work']);
    assert.ok(!JSON.stringify(list.body).includes('TOKEN'), 'no address');
    const edited = await call('PUT', `/subscriptions/${added.body.id}`, { name: 'Office' });
    assert.equal(edited.body.name, 'Office');
    assert.equal((await call('POST', `/subscriptions/${added.body.id}/refresh`)).body.id, added.body.id);
    assert.equal((await call('PUT', '/subscriptions/default', { name: 'x' })).body.error, 'VPN_SUBSCRIPTION_DEFAULT');
    assert.equal((await call('DELETE', '/subscriptions/default')).status, 409);
    assert.equal((await call('POST', '/subscriptions', { name: '', url: WORK_URL })).body.error, 'VPN_SUBSCRIPTION_NAME_INVALID');
    assert.equal((await call('POST', '/subscriptions', { name: 'x', url: 'nope' })).body.error, 'VPN_URL_INVALID');
    assert.equal((await call('POST', '/subscriptions/nope/refresh')).status, 404);
    const left = await call('DELETE', `/subscriptions/${added.body.id}`);
    assert.deepEqual(left.body.subscriptions.map(item => item.id), ['default']);
  });
});

// ---- The subscription the phones use ----
const added = async (service, name, url, extra = {}) => (await service.addSubscription(OWNER, { name, url, ...extra })).id;

test('the phones\' choice: absent is the default without a rewrite, an unknown id is refused, the profile and its ETag follow the choice', async () => {
  const { db, service, changes, events, clock } = make();
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  const work = await added(service, 'Work', WORK_URL);
  assert.equal(service.appId(OWNER), 'default');
  const row = rawRow(db, `vpn:${OWNER}`).value;
  await service.useSubscription(OWNER, 'default');
  assert.equal(rawRow(db, `vpn:${OWNER}`).value, row, 'choosing what is used already rewrites nothing');
  for (const bad of ['nope', '../x', '', 5, undefined]) await assert.rejects(service.useSubscription(OWNER, bad), { code: 'VPN_SUBSCRIPTION_NOT_FOUND', statusCode: 404 });
  const first = await service.profile(OWNER);
  assert.equal(first.subscription, 'default');
  changes.length = 0;
  events.length = 0;
  clock.now += 1000;
  const list = await service.useSubscription(OWNER, work);
  assert.deepEqual(list.subscriptions.map(item => [item.name, item.in_use_by_app]), [['Default', false], ['Work', true]]);
  assert.deepEqual(changes, ['vpn']);
  assert.deepEqual(events, ['vpn-profile'], 'told once');
  assert.equal(service.exportForSync(OWNER).app_subscription.id, work);
  const second = await service.profile(OWNER);
  assert.equal(second.subscription, work);
  assert.notEqual(second.sha256, first.sha256);
  assert.ok(second.text.includes('node-of-work'));
  events.length = 0;
  await service.useSubscription(OWNER, work);
  assert.deepEqual(events, []);
});

test('the phone is told of a change of the subscription in use only; the timer fetches it, the default and the engine\'s', async () => {
  const texts = { default: 'a', work: 'b', other: 'c' };
  const { service, events, clock, fetched } = make({ service: { fetchProfile: async address => { fetched.push(address); const host = address.split('//')[1].split('.')[0]; return { status: 200, body: Buffer.from(profileOf(texts[host])) }; } } });
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  const work = await added(service, 'Work', WORK_URL);
  await added(service, 'Other', 'https://other.example.test/s');
  await service.useSubscription(OWNER, work);
  events.length = 0;
  fetched.length = 0;
  clock.now += 2 * 3600_000;
  texts.default = 'a2';
  texts.work = 'b2';
  await service.refreshDue();
  assert.deepEqual(fetched.sort(), [DEFAULT_URL, WORK_URL].sort(), 'not the one nothing uses');
  assert.deepEqual(events, ['vpn-profile'], 'once, for the one in use');
  events.length = 0;
  texts.default = 'a3';
  await service.refresh(OWNER);
  assert.deepEqual(events, [], 'a change of the default is not the phone\'s now');
  await service.save(OWNER, { subscription_url: '' });
  assert.deepEqual(events, [], 'nor is its removal');
  assert.equal((await service.profile(OWNER)).subscription, work, 'the phone still has its profile without a default address');
});

test('deleting the one in use falls back to the default and says so; the default without an address is no subscription', async () => {
  const { service, events } = make();
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  const work = await added(service, 'Work', WORK_URL);
  await service.useSubscription(OWNER, work);
  events.length = 0;
  service.removeSubscription(OWNER, work);
  assert.deepEqual(events, ['vpn-profile']);
  assert.equal(service.appId(OWNER), 'default');
  const view = service.appList(OWNER);
  assert.deepEqual([view.app_subscription, view.app_subscription_missing], ['default', true]);
  await service.useSubscription(OWNER, 'default');
  assert.equal(service.appList(OWNER).app_subscription_missing, false);
  await service.save(OWNER, { subscription_url: '' });
  await assert.rejects(service.profile(OWNER), { code: 'VPN_NO_SUBSCRIPTION' });
});

test('the choice is synced by its own time: the later one wins, another edit does not lose it, an older engine\'s value keeps it', async () => {
  const { a, b } = pair();
  a.clock.now = 2000;
  await a.vpn.save(OWNER, { subscription_url: DEFAULT_URL });
  const one = await a.vpn.addSubscription(OWNER, { name: 'One', url: 'https://one.example.test/s' });
  await converge(a, b);
  a.clock.now = 3000;
  await a.vpn.useSubscription(OWNER, one.id);
  b.clock.now = 4000;
  b.vpn.saveApps(OWNER, { mode: 'allow', packages: ['com.example.app'] }); // a later edit of something else, made before B heard of the choice
  await converge(a, b);
  assert.equal(a.vpn.appId(OWNER), one.id);
  assert.equal(b.vpn.appId(OWNER), one.id);
  b.clock.now = 5000;
  await b.vpn.useSubscription(OWNER, 'default');
  await converge(a, b);
  assert.equal(a.vpn.appId(OWNER), 'default');
  // a value without the field (an older engine) keeps the choice
  const old = { ...a.vpn.exportForSync(OWNER) };
  delete old.app_subscription;
  a.vpn.importFromSync(OWNER, old);
  assert.equal(a.vpn.exportForSync(OWNER).app_subscription.id, 'default');
  assert.equal(a.vpn.aheadOfSync(OWNER, old), true);
  assert.equal(a.vpn.aheadOfSync(OWNER, a.vpn.exportForSync(OWNER)), false);
  assert.throws(() => a.vpn.importFromSync(OWNER, { ...old, app_subscription: { id: '../x', at: 1 } }), /INVALID_SYNC_VALUE/);
  assert.deepEqual(mergeChoice({ id: 'default', at: 1, by: 'A' }, { id: 'x1', at: 1, by: 'B' }).id, 'x1', 'a tie goes to the greater engine id');
});

test('a choice made on another device: this engine tells its phone once it has the profile', async () => {
  const { service: source } = make();
  await source.save(OWNER, { subscription_url: DEFAULT_URL });
  const work = await added(source, 'Work', WORK_URL);
  const target = make();
  target.service.importFromSync(OWNER, source.exportForSync(OWNER));
  await settle();
  await source.useSubscription(OWNER, work);
  target.events.length = 0;
  target.service.importFromSync(OWNER, source.exportForSync(OWNER));
  await settle();
  assert.equal(target.service.appId(OWNER), work);
  assert.ok(target.events.includes('vpn-profile'));
  assert.equal((await target.service.profile(OWNER)).subscription, work);
});

test('the app\'s routes: add, edit, delete, update, choose; guarded; no address in any list view or log; the profile names its subscription; the page marks the one in use', async () => {
  const { service } = make();
  await service.save(OWNER, { subscription_url: DEFAULT_URL });
  let signedIn = true;
  const app = express();
  app.use((req, res, next) => { req.session = signedIn ? { user: { login: OWNER } } : {}; next(); });
  const requireAuth = (req, res, next) => (signedIn ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' }));
  app.use('/cfg', createVpnAppConfigRouter({ service: () => service, requireAuth }));
  app.use('/profile', createVpnProfileRouter({ service: () => service, authenticated: () => signedIn }));
  app.use('/api/vpn', createVpnRouter({ service: () => service, requireAuth }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const logged = [];
  const warn = console.warn;
  console.warn = (...args) => logged.push(args.join(' '));
  const call = async (method, route, body, headers = { 'x-requested-with': 'XMLHttpRequest' }) => {
    const response = await fetch(base + route, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* the profile is YAML */ }
    return { status: response.status, headers: response.headers, text, body: json };
  };
  try {
    assert.equal((await call('POST', '/cfg/use', { id: 'default' }, {})).status, 403, 'a mutation needs X-Requested-With');
    const made = await call('POST', '/cfg/subscriptions', { name: 'Work', url: WORK_URL, update_hours: 6 });
    assert.equal(made.status, 200);
    const work = made.body.subscriptions[1].id;
    assert.deepEqual(made.body.subscriptions.map(item => [item.name, item.in_use]), [['Default', true], ['Work', false]]);
    assert.deepEqual([made.body.app_subscription, made.body.app_subscription_missing, made.body.max], ['default', false, 20]);
    assert.equal(made.body.subscription_url, DEFAULT_URL, 'the field of older apps stays');
    const lists = view => JSON.stringify(view.subscriptions);
    assert.ok(!lists(made.body).includes('TOKEN') && !made.text.includes('WORK-TOKEN'));
    assert.equal((await call('GET', `/cfg/subscriptions/${work}`)).body.url, WORK_URL, 'the edit form echoes it');
    assert.equal((await call('GET', '/cfg/subscriptions/ghost')).status, 404);
    assert.equal((await call('POST', `/cfg/subscriptions/${work}`, { name: 'Office' })).body.subscriptions[1].name, 'Office');
    assert.equal((await call('POST', `/cfg/subscriptions/${work}`, { url: 'ftp://x' })).body.error, 'VPN_URL_INVALID');
    assert.equal((await call('POST', `/cfg/subscriptions/${work}/refresh`)).status, 200);
    assert.equal((await call('POST', '/cfg/subscriptions/ghost/refresh')).status, 404);
    assert.equal((await call('POST', '/cfg/use', { id: 'ghost' })).status, 404);
    const used = await call('POST', '/cfg/use', { id: work });
    assert.equal(used.body.app_subscription, work);
    const profile = await call('GET', '/profile');
    assert.equal(profile.headers.get('x-vpn-subscription'), work);
    assert.ok(profile.text.includes('node-of-work'));
    const page = await call('GET', '/api/vpn/subscriptions');
    assert.deepEqual(page.body.subscriptions.map(item => item.in_use_by_app), [false, true]);
    assert.ok(!page.text.includes('TOKEN'));
    const removed = await call('DELETE', `/cfg/subscriptions/${work}`);
    assert.deepEqual([removed.body.app_subscription, removed.body.app_subscription_missing], ['default', true]);
    assert.equal((await call('DELETE', '/cfg/subscriptions/default')).body.error, 'VPN_SUBSCRIPTION_DEFAULT');
    signedIn = false;
    assert.equal((await call('GET', '/cfg')).status, 401);
    assert.equal((await call('POST', '/cfg/use', { id: 'default' })).status, 401);
    assert.ok(!logged.join(' ').includes('TOKEN'));
  } finally {
    console.warn = warn;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
