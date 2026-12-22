// "Enable and pin on the server" (services/apps-enabled.js, routes/apps.js; "Server state" and "Migration" step 3 in docs/design/apps-and-navigation.md): the defaults
// from the registry, on and off, the pins and their limits, core apps refused, the merge of two devices that change at the same time (also through two real
// settings sync services), the flat signed map of the pins in the shared page state, the agreement of Learn's switch in both directions (and with an older engine
// that only has the learn-enabled group), the routes and their place in the main engine's table.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const apps = require('../services/apps-enabled');
const learnEnabled = require('../services/learn-enabled');
const syncStore = require('../services/settings-sync-store');
const pageMerge = require('../services/page-state-merge');
const mainRoutes = require('../lib/main-settings-routes');
const { createSettingsSync, CAPABILITY } = require('../services/settings-sync');
const { createAppsRouter } = require('../routes/apps');

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const OWNER = 'owner';
const registry = () => import('../lib/apps-registry.mjs');

function memoryDb(id = null) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  db.exec('CREATE TABLE engine_identity (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  if (id) db.prepare("INSERT INTO engine_identity (key, value) VALUES ('instance_id', ?)").run(id);
  return db;
}
// The shared page state of an engine, as services/page-state.js keeps it, without its sync: `read` and `change` with the real merge.
function fakePageState(clock, by) {
  let state = { recent: {}, keys: {} };
  return {
    read: () => ({ ...pageMerge.pageView(state) }),
    change: (owner, body) => {
      const at = clock.now;
      const result = pageMerge.merge(state, pageMerge.changeState(body, { at, by }), clock.now);
      state = result.state;
      return pageMerge.pageView(state);
    },
    state: () => state,
    take: incoming => { state = pageMerge.merge(state, incoming, clock.now).state; },
  };
}
// One engine: its database, page state and service. The clock moves by hand.
function engine(id, { clock = { now: Date.parse('2026-12-11T08:00:00Z') } } = {}) {
  const db = memoryDb(id);
  const pageState = fakePageState(clock, id);
  const service = apps.createAppsEnabled({ db, pageState: () => pageState, identity: () => ({ instance_id: id }), now: () => clock.now });
  const tick = ms => { clock.now += ms; return clock.now; };
  return { id, db, pageState, service, clock, tick };
}
const rowOf = (view, id) => view.apps.find(item => item.id === id);
const carry = (from, to) => apps.importFromSync({ db: to.db }, OWNER, apps.exportForSync({ db: from.db }));

// ---- Defaults, on and off ----

test('with nothing chosen every app is on from the registry\'s default, core apps cannot be turned off or pinned, and the platform decides what is listed', async () => {
  const { REGISTRY, appsFor } = await registry();
  const a = engine(ID_A);
  const view = a.service.view(OWNER);
  assert.equal(view.platform, 'web');
  assert.deepEqual(view.apps.map(item => item.id), appsFor('web').map(item => item.id));
  for (const item of view.apps) {
    const entry = REGISTRY.find(candidate => candidate.id === item.id);
    assert.equal(item.on, entry.default === 'on', `${item.id}: the default`);
    assert.equal(item.can_disable, entry.canDisable);
    assert.equal(item.pinnable, entry.pinnable);
    assert.equal(item.pinned, false);
    assert.equal(item.title, entry.title);
  }
  for (const core of ['sessions', 'attention', 'settings']) assert.deepEqual([rowOf(view, core).on, rowOf(view, core).can_disable, rowOf(view, core).pinnable], [true, false, false], core);
  assert.deepEqual(view.pins, { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 });
  // Android-only apps are stored but listed only for Android.
  assert.equal(rowOf(view, 'music'), undefined, 'not on the web');
  const android = a.service.view(OWNER, 'android');
  assert.deepEqual(android.apps.map(item => item.id), appsFor('android').map(item => item.id));
  assert.deepEqual(android.apps.map(item => item.id).sort(), ['clipboard', 'floating-ball', 'mesh', 'music', 'remote-adb', 'skip-ads', 'vpn']);
  assert.throws(() => a.service.view(OWNER, 'tv'), error => error.code === 'VALIDATION_FAILED' && error.statusCode === 400);
  assert.equal(apps.exportForSync({ db: a.db }), null, 'nothing stored while nothing was chosen');
});

test('turning an app off and on stores the choice with its time and engine, tells the sync, keeps the other apps and refuses what cannot be done', async () => {
  const a = engine(ID_A);
  const heard = [];
  const off = syncStore.onSettingChanged(group => heard.push(group));
  try {
    assert.equal(a.service.setEnabled('maps', false), true);
    assert.deepEqual(apps.exportForSync({ db: a.db }), { apps: { maps: { on: false, at: a.clock.now, by: ID_A } } });
    assert.equal(rowOf(a.service.view(OWNER), 'maps').on, false);
    assert.equal(rowOf(a.service.view(OWNER), 'protos').on, true, 'the other apps keep their default');
    assert.equal(a.service.setEnabled('maps', false), false, 'the same choice again changes nothing');
    const first = a.clock.now;
    assert.equal(a.service.setEnabled('maps', true), true);
    assert.equal(apps.exportForSync({ db: a.db }).apps.maps.at, first + 1, 'a later choice gets a later time even in the same millisecond');
    assert.equal(rowOf(a.service.view(OWNER), 'maps').on, true);
    // An older id names the same app.
    assert.equal(a.service.setEnabled('mindmaps', false), true);
    assert.equal(rowOf(a.service.view(OWNER), 'maps').on, false);
    assert.deepEqual([...new Set(heard)], ['apps-enabled']);
    // A default choice with no entry writes none.
    const fresh = engine(ID_B);
    assert.equal(fresh.service.setEnabled('protos', true), false);
    assert.equal(apps.exportForSync({ db: fresh.db }), null);
  } finally { off(); }
  assert.throws(() => a.service.setEnabled('settings', false), error => error.code === 'APP_CORE' && error.statusCode === 400, 'a core app stays on');
  assert.throws(() => a.service.setEnabled('sessions', false), error => error.code === 'APP_CORE');
  assert.equal(a.service.setEnabled('settings', true), false, 'turning a core app on is nothing to do');
  assert.throws(() => a.service.setEnabled('nope', false), error => error.code === 'APP_UNKNOWN' && error.statusCode === 404);
  for (const bad of ['no', 0, null, undefined, {}]) assert.throws(() => a.service.setEnabled('maps', bad), error => error.code === 'VALIDATION_FAILED' && error.statusCode === 400, String(bad));
  // An Android-only app can be turned off from any page: stored, shown only on Android.
  assert.equal(a.service.setEnabled('vpn', false), true);
  assert.equal(rowOf(a.service.view(OWNER, 'android'), 'vpn').on, false);
  assert.equal(rowOf(a.service.view(OWNER), 'vpn'), undefined);
  // A core entry stored by a newer engine's list never turns a core app off here.
  apps.importFromSync({ db: a.db }, OWNER, { apps: { settings: { on: false, at: a.clock.now + 5, by: ID_B } } });
  assert.equal(rowOf(a.service.view(OWNER), 'settings').on, true);
});

// ---- Pins ----

test('pins are one list in pin time order: the bar shows the first, the rail up to three; a fourth needs a replace; unpin, off and not pinnable are handled', () => {
  const a = engine(ID_A);
  assert.equal(a.service.setPinned(OWNER, 'learn', true), true);
  a.tick(10);
  assert.equal(a.service.setPinned(OWNER, 'maps', true), true);
  a.tick(10);
  assert.equal(a.service.setPinned(OWNER, 'mail', true), true);
  a.tick(10);
  assert.equal(a.service.setPinned(OWNER, 'learn', true), false, 'pinned already');
  let view = a.service.view(OWNER);
  assert.deepEqual(view.pins, { order: ['learn', 'maps', 'mail'], bar: 'learn', rail: ['learn', 'maps', 'mail'], max_bar: 1, max_rail: 3 }, 'the earliest pin is the bar\'s');
  assert.deepEqual(view.apps.filter(item => item.pinned).map(item => item.id), ['maps', 'learn', 'mail'], 'the registry\'s order in the list');
  // The shared page state holds it as a flat signed map.
  assert.deepEqual(Object.keys(a.pageState.read().keys['h5-apps-pinned']).sort(), ['learn', 'mail', 'maps']);
  assert.ok(Object.values(a.pageState.read().keys['h5-apps-pinned']).every(at => at > 0));
  // A fourth app: refused with the pins, unless one is replaced.
  assert.throws(() => a.service.setPinned(OWNER, 'protos', true), error => error.code === 'APP_PINS_FULL' && error.statusCode === 409 && error.pins.order.length === 3);
  assert.throws(() => a.service.setPinned(OWNER, 'protos', true, { replace: 'sessions' }), error => error.code === 'APP_PINS_FULL', 'replace names a pinned app');
  a.tick(10);
  assert.equal(a.service.setPinned(OWNER, 'protos', true, { replace: 'learn' }), true);
  view = a.service.view(OWNER);
  assert.deepEqual(view.pins.order, ['maps', 'mail', 'protos'], 'the dropped pin is gone, the new one is last');
  assert.equal(view.pins.bar, 'maps');
  assert.ok(a.pageState.read().keys['h5-apps-pinned'].learn < 0, 'an unpin is a negative time');
  // Unpin.
  a.tick(10);
  assert.equal(a.service.setPinned(OWNER, 'maps', false), true);
  assert.equal(a.service.setPinned(OWNER, 'maps', false), false, 'not pinned');
  assert.deepEqual(a.service.view(OWNER).pins.order, ['mail', 'protos']);
  // Pin again later: it is last now.
  a.tick(10);
  a.service.setPinned(OWNER, 'maps', true);
  assert.deepEqual(a.service.view(OWNER).pins.order, ['mail', 'protos', 'maps']);
  // An app that is off does not count and cannot be pinned; turning it on again brings its pin back.
  a.service.setEnabled('protos', false);
  assert.deepEqual(a.service.view(OWNER).pins.order, ['mail', 'maps']);
  assert.throws(() => a.service.setPinned(OWNER, 'protos', true), error => error.code === 'APP_OFF' && error.statusCode === 409);
  a.service.setEnabled('protos', true);
  assert.deepEqual(a.service.view(OWNER).pins.order, ['mail', 'protos', 'maps']);
  // Core, no-screen and unknown apps.
  assert.throws(() => a.service.setPinned(OWNER, 'settings', true), error => error.code === 'APP_NOT_PINNABLE' && error.statusCode === 400);
  assert.throws(() => a.service.setPinned(OWNER, 'browser', true), error => error.code === 'APP_NOT_PINNABLE');
  assert.equal(a.service.setPinned(OWNER, 'browser', false), false);
  assert.throws(() => a.service.setPinned(OWNER, 'nope', true), error => error.code === 'APP_UNKNOWN' && error.statusCode === 404);
  assert.throws(() => a.service.setPinned(OWNER, 'maps', 'yes'), error => error.code === 'VALIDATION_FAILED');
  assert.throws(() => a.service.setPinned(OWNER, 'maps', false, { replace: 'learn' }), error => error.code === 'VALIDATION_FAILED');
});

test('change() takes exactly one of on and pinned and answers the whole view', () => {
  const a = engine(ID_A);
  for (const bad of [{}, null, undefined, { on: true, pinned: true }, 'on']) assert.throws(() => a.service.change(OWNER, 'maps', bad), error => error.code === 'VALIDATION_FAILED' && error.statusCode === 400, JSON.stringify(bad));
  const off = a.service.change(OWNER, 'maps', { on: false });
  assert.equal(off.changed, true);
  assert.equal(rowOf(off, 'maps').on, false);
  const pin = a.service.change(OWNER, 'learn', { pinned: true });
  assert.deepEqual(pin.pins.order, ['learn']);
  assert.equal(rowOf(pin, 'learn').pinned, true);
  assert.equal(a.service.change(OWNER, 'learn', { pinned: true }).changed, false);
});

// ---- The flat signed map of the pins in the shared page state ----

test('the pins merge per app by the later time: two devices that pin or unpin different apps at once keep both, and the map is checked and cut', () => {
  const NOW = Date.parse('2026-12-11T08:00:00Z');
  const state = (map, at, by) => ({ recent: {}, keys: { 'h5-apps-pinned': { value: map, at, by } } });
  const T = NOW - 60000; // recent times: an unpin older than GONE_KEEP_MS is forgotten
  const merged = pageMerge.merge(state({ maps: T + 1000, learn: T + 2000 }, 5, ID_A), state({ mail: T + 1500, learn: -(T + 3000) }, 6, ID_B), NOW);
  assert.deepEqual(merged.state.keys['h5-apps-pinned'].value, { learn: -(T + 3000), mail: T + 1500, maps: T + 1000 }, 'every app takes the version of the later time');
  const reverse = pageMerge.merge(state({ mail: T + 1500, learn: -(T + 3000) }, 6, ID_B), state({ maps: T + 1000, learn: T + 2000 }, 5, ID_A), NOW);
  assert.deepEqual(reverse.state.keys['h5-apps-pinned'].value, merged.state.keys['h5-apps-pinned'].value, 'the same on every side');
  assert.equal(pageMerge.merge(merged.state, merged.state, NOW).changed, false, 'merging again changes nothing');
  // A tie goes to the greater number (the pin over the unpin); an old unpin is forgotten.
  const tie = pageMerge.merge(state({ maps: T }, 1, ID_A), state({ maps: -T }, 2, ID_B), NOW);
  assert.equal(tie.state.keys['h5-apps-pinned'].value.maps, T);
  const old = pageMerge.merge(state({}, 1, ID_A), state({ maps: -(NOW - pageMerge.GONE_KEEP_MS - 1000), learn: 5 }, 2, ID_B), NOW);
  assert.deepEqual(old.state.keys['h5-apps-pinned'].value, { learn: 5 });
  // The change of a page: a bad id or time is dropped, a value that is not a map is refused.
  const change = pageMerge.changeState({ keys: { 'h5-apps-pinned': { maps: 10, 'Bad Id': 5, learn: 0, mail: 1.5, vpn: 'x' } } }, { at: 9, by: ID_A });
  assert.deepEqual(change.keys['h5-apps-pinned'].value, { maps: 10 });
  for (const bad of ['text', [1, 2], 5]) assert.throws(() => pageMerge.changeState({ keys: { 'h5-apps-pinned': bad } }, { at: 1, by: ID_A }), error => error.statusCode === 400, JSON.stringify(bad));
  assert.equal(pageMerge.changeState({ keys: { 'h5-apps-pinned': null } }, { at: 1, by: ID_A }).keys['h5-apps-pinned'].value, null, 'null clears it');
  // Two engines, each pinned one app: both pins are on both after the merge, and the order is the pin time.
  const clock = { now: NOW };
  const a = engine(ID_A, { clock });
  const b = engine(ID_B, { clock });
  a.service.setPinned(OWNER, 'learn', true);
  b.tick(5);
  b.service.setPinned(OWNER, 'maps', true);
  a.pageState.take(b.pageState.state());
  b.pageState.take(a.pageState.state());
  for (const side of [a, b]) assert.deepEqual(side.service.view(OWNER).pins.order, ['learn', 'maps'], `${side.id} holds both`);
});

// ---- The merge of the choices of two devices ----

test('the sync adapter: a value from a peer is checked and merged per app (the later choice wins), a null changes nothing, an unknown app is kept', () => {
  const a = engine(ID_A);
  a.clock.now = 1000;
  a.service.setEnabled('maps', false);
  for (const bad of ['text', { apps: [] }, { apps: { maps: { on: 'no', at: 5 } } }, { apps: { 'Bad!': { on: true, at: 1 } } }, { apps: { maps: { on: true, at: -1 } } }]) {
    assert.throws(() => apps.importFromSync({ db: a.db }, OWNER, bad), /INVALID_SYNC_VALUE/, JSON.stringify(bad));
  }
  apps.importFromSync({ db: a.db }, OWNER, null);
  assert.equal(rowOf(a.service.view(OWNER), 'maps').on, false, 'a null from a peer never clears the list');
  apps.importFromSync({ db: a.db }, OWNER, { apps: { maps: { on: true, at: 2000, by: ID_B }, protos: { on: false, at: 1500, by: ID_B }, 'future-app': { on: false, at: 1200, by: ID_B } } });
  const view = a.service.view(OWNER);
  assert.equal(rowOf(view, 'maps').on, true, 'the later choice wins');
  assert.equal(rowOf(view, 'protos').on, false, 'a change to another app arrives');
  assert.equal(apps.exportForSync({ db: a.db }).apps['future-app'].on, false, 'an app this engine does not know is kept and sent on');
  apps.importFromSync({ db: a.db }, OWNER, { apps: { maps: { on: false, at: 1999, by: ID_B } } });
  assert.equal(rowOf(a.service.view(OWNER), 'maps').on, true, 'an older choice loses');
  assert.equal(apps.aheadOfSync({ db: a.db }, OWNER, { apps: { maps: apps.exportForSync({ db: a.db }).apps.maps } }), true, 'A holds entries the peer\'s value lacks');
  assert.equal(apps.aheadOfSync({ db: a.db }, OWNER, apps.exportForSync({ db: a.db })), false);
  // Once a main engine is marked its value is the list.
  syncStore.writeState(a.db, 'main_engine_v1', { instance_id: ID_B, name: 'B01' });
  apps.importFromSync({ db: a.db }, OWNER, { apps: { learn: { on: false, at: 10, by: ID_B } } });
  assert.deepEqual(Object.keys(apps.exportForSync({ db: a.db }).apps), ['learn']);
  assert.equal(apps.aheadOfSync({ db: a.db }, OWNER, { apps: {} }), false);
});

function syncPair() {
  const LINK = '0b9a2f7c-1d2e-4f3a-8b4c-5d6e7f8a9b0c';
  const TOKEN_TO_B = `tae_${'a'.repeat(43)}`;
  const TOKEN_TO_A = `tae_${'b'.repeat(43)}`;
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  const make = (id, peerName, token, ownHash, { old = false } = {}) => {
    const box = engine(id);
    const peer = { id: LINK, name: peerName, online: true, remoteServerId: 1, instanceId: null, baseUrl: `fake://${peerName}`, token };
    const registry = [];
    // An older engine has only the group learn-enabled.
    if (!old) {
      registry.push({
        key: 'apps-enabled', secret: false, core: true,
        read: () => apps.exportForSync({ db: box.db }),
        write: (owner, value) => apps.importFromSync({ db: box.db }, owner, value),
        ahead: (owner, value) => apps.aheadOfSync({ db: box.db }, owner, value),
      });
    }
    registry.push({
      key: 'learn-enabled', secret: false, core: true,
      read: () => learnEnabled.exportForSync({ db: box.db }),
      write: (owner, value) => (old ? syncStore.writeState(box.db, 'learn_enabled_v1', value && value.enabled === false ? { enabled: false } : null) : learnEnabled.importFromSync({ db: box.db }, owner, value)),
    });
    box.sync = createSettingsSync({
      db: memoryDb(), sessionSecret: `${id}-session-secret`, serviceLinks: { peers: () => [peer], onChange: () => () => {}, noteUnauthorized() {} }, registry, owner: () => OWNER,
      identity: () => ({ instance_id: id, name: peerName === 'B' ? 'A' : 'B' }), issuedTokenHash: () => ownHash,
      request: (...args) => dispatch(box, ...args), now: () => box.clock.now, log: { warn() {}, error() {}, info() {} }, intervalMs: 0, debounceMs: 5,
    });
    return box;
  };
  const build = options => {
    const a = make(ID_A, 'B', TOKEN_TO_B, sha(TOKEN_TO_A));
    const b = make(ID_B, 'A', TOKEN_TO_A, sha(TOKEN_TO_B), options);
    a.other = b; b.other = a;
    return { a, b };
  };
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
  return build;
}

test('two devices change different apps at the same moment: after the rounds both hold both choices, the same app takes the later one, and the rounds settle', async () => {
  const { a, b } = syncPair()();
  a.clock.now = 2000; a.service.setEnabled('maps', false);
  b.clock.now = 2000; b.service.setEnabled('protos', false);
  await a.sync.syncAll();
  await a.sync.syncAll(); // the merge is a version of its own: A sends it back
  await b.sync.syncAll();
  for (const side of [a, b]) {
    const view = side.service.view(OWNER);
    assert.deepEqual([rowOf(view, 'maps').on, rowOf(view, 'protos').on], [false, false], `${side.id} holds both`);
  }
  const clocks = () => [a.sync.meta()['apps-enabled'], b.sync.meta()['apps-enabled']].map(meta => `${meta.updated_at}/${meta.updated_by}`);
  const settled = clocks();
  await a.sync.syncAll(); await b.sync.syncAll(); await a.sync.syncAll();
  assert.deepEqual(clocks(), settled, 'no round changes a thing: no loop');
  // The same app on both: the later choice wins.
  a.clock.now = 3000; a.service.setEnabled('maps', true);
  b.clock.now = 2500; b.service.setEnabled('maps', true); b.clock.now = 2600; b.service.setEnabled('maps', false);
  await b.sync.syncAll(); await a.sync.syncAll(); await b.sync.syncAll();
  for (const side of [a, b]) assert.equal(rowOf(side.service.view(OWNER), 'maps').on, true, `${side.id}: the later choice wins`);
});

// ---- Learn: one switch ----

test('Learn\'s switch and the app learn agree both ways: the switch of Manage apps writes learn-enabled, learn-enabled writes the app, the sync of either carries it', () => {
  const a = engine(ID_A);
  const heard = [];
  const off = syncStore.onSettingChanged(group => heard.push(group));
  try {
    assert.equal(learnEnabled.isEnabled(a.db), true);
    // Manage apps → learn-enabled.
    a.service.setEnabled('learn', false);
    assert.equal(learnEnabled.isEnabled(a.db), false, 'the twin is off');
    assert.deepEqual(learnEnabled.exportForSync({ db: a.db }), { enabled: false });
    assert.equal(rowOf(a.service.view(OWNER), 'learn').on, false);
    assert.deepEqual([...new Set(heard)].sort(), ['apps-enabled', 'learn-enabled'], 'both groups are told');
    a.tick(10);
    a.service.setEnabled('learn', true);
    assert.equal(learnEnabled.isEnabled(a.db), true);
    assert.equal(a.db.prepare('SELECT COUNT(*) FROM system_state WHERE key = ?').pluck().get(learnEnabled.KEY), 0, 'no row while on');
    // learn-enabled (the old route) → the app, with a time later than the old choice.
    heard.length = 0;
    a.tick(10);
    const before = apps.exportForSync({ db: a.db }).apps.learn;
    learnEnabled.setEnabled(a.db, false);
    assert.equal(rowOf(a.service.view(OWNER), 'learn').on, false);
    const after = apps.exportForSync({ db: a.db }).apps.learn;
    assert.deepEqual([after.on, after.by], [false, ID_A]);
    assert.ok(after.at > before.at);
    assert.deepEqual([...new Set(heard)].sort(), ['apps-enabled', 'learn-enabled']);
    learnEnabled.setEnabled(a.db, true);
    assert.equal(rowOf(a.service.view(OWNER), 'learn').on, true);
    // The group learn-enabled arrives from an engine that has no apps list: the app follows, and the sync is not told by the import.
    heard.length = 0;
    learnEnabled.importFromSync({ db: a.db }, OWNER, { enabled: false });
    assert.equal(rowOf(a.service.view(OWNER), 'learn').on, false);
    assert.equal(learnEnabled.isEnabled(a.db), false);
    learnEnabled.importFromSync({ db: a.db }, OWNER, null);
    assert.equal(rowOf(a.service.view(OWNER), 'learn').on, true);
    assert.equal(learnEnabled.isEnabled(a.db), true);
    assert.deepEqual(heard, [], 'a value from the sync never calls the hook');
    // The apps group arrives with learn off: the twin follows.
    // The learn-enabled paths above stamp the entry with the real clock (services/apps-enabled.js `setLearn`), not the fake one of this engine, so the peer's choice
    // is made later than the stored entry, whatever the real time is.
    const stored = apps.exportForSync({ db: a.db }).apps.learn;
    apps.importFromSync({ db: a.db }, OWNER, { apps: { learn: { on: false, at: Math.max(a.clock.now, stored ? stored.at : 0) + 1000, by: ID_B } } });
    assert.equal(learnEnabled.isEnabled(a.db), false);
    assert.equal(rowOf(a.service.view(OWNER), 'learn').on, false);
    assert.deepEqual(heard, []);
  } finally { off(); }
});

test('an engine whose list has no learn entry takes the twin: off counts as an entry made at time 0, which any real choice beats', () => {
  const a = engine(ID_A);
  syncStore.writeState(a.db, learnEnabled.KEY, { enabled: false }); // the state of an engine before the apps list
  assert.equal(rowOf(a.service.view(OWNER), 'learn').on, false);
  assert.deepEqual(apps.exportForSync({ db: a.db }), { apps: { learn: { on: false, at: 0, by: '' } } });
  // A choice of another device made a moment ago wins over the twin.
  apps.importFromSync({ db: a.db }, OWNER, { apps: { learn: { on: true, at: 5, by: ID_B } } });
  assert.equal(rowOf(a.service.view(OWNER), 'learn').on, true);
  assert.equal(learnEnabled.isEnabled(a.db), true, 'and the twin follows it');
  // Turning it on with the twin off and no entry writes a real entry.
  const b = engine(ID_B);
  syncStore.writeState(b.db, learnEnabled.KEY, { enabled: false });
  assert.equal(b.service.setEnabled('learn', true), true);
  assert.deepEqual([apps.exportForSync({ db: b.db }).apps.learn.on, apps.exportForSync({ db: b.db }).apps.learn.at > 0], [true, true]);
  assert.equal(learnEnabled.isEnabled(b.db), true);
});

test('through the real sync: Learn off on a new engine reaches a new engine and an older one that only has learn-enabled, and a choice of the older one comes back', async () => {
  const both = syncPair();
  const { a, b } = both();
  a.clock.now = 5000; a.service.setEnabled('learn', false);
  await a.sync.syncAll(); await b.sync.syncAll();
  assert.equal(learnEnabled.isEnabled(b.db), false, 'the twin arrived');
  assert.equal(rowOf(b.service.view(OWNER), 'learn').on, false, 'and so did the app');
  b.clock.now = 6000; b.service.setEnabled('learn', true);
  await b.sync.syncAll(); await a.sync.syncAll(); await b.sync.syncAll();
  for (const side of [a, b]) {
    assert.equal(learnEnabled.isEnabled(side.db), true, `${side.id}: twin on`);
    assert.equal(rowOf(side.service.view(OWNER), 'learn').on, true, `${side.id}: app on`);
  }
  // An older engine B (the group learn-enabled only): A's choice reaches its twin, and what the older engine chooses reaches A's app.
  const pair = both({ old: true });
  pair.a.clock.now = 7000; pair.a.service.setEnabled('learn', false);
  await pair.a.sync.syncAll(); await pair.b.sync.syncAll();
  assert.equal(learnEnabled.isEnabled(pair.b.db), false, 'the older engine gets the twin');
  pair.b.clock.now = 8000;
  syncStore.writeState(pair.b.db, learnEnabled.KEY, null);
  pair.b.sync.reconcile(['learn-enabled']);
  pair.b.clock.now = 9000;
  await pair.b.sync.syncAll(); await pair.a.sync.syncAll();
  assert.equal(learnEnabled.isEnabled(pair.a.db), true, 'the older engine\'s choice reaches A');
  assert.equal(rowOf(pair.a.service.view(OWNER), 'learn').on, true, 'A\'s app follows it');
});

// ---- The routes ----

async function withServer(service, fn) {
  const app = express();
  app.use(express.json());
  const noAuth = (req, res, next) => { req.session = { user: { login: OWNER } }; next(); };
  app.use('/api/apps', createAppsRouter({ getService: () => service, requireAuth: noAuth, clientOrigin: (req, res, next) => next() }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const call = (method, path, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null, cache: res.headers['cache-control'] }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
  try { await fn(call); } finally { await new Promise(resolve => server.close(resolve)); }
}

test('GET /api/apps and PUT /api/apps/:id: the view, on and off, pins, and the errors with their codes', async () => {
  const a = engine(ID_A);
  await withServer(a.service, async call => {
    const first = await call('GET', '/api/apps');
    assert.equal(first.status, 200);
    assert.equal(first.cache, 'no-store');
    assert.equal(first.body.platform, 'web');
    assert.ok(first.body.apps.length >= 10);
    assert.equal((await call('GET', '/api/apps?platform=android')).body.apps.length, 7);
    // The page inside the Android app asks for its own screens and the native ones in one answer, and a change answers the same way (built in step 10).
    const both = await call('GET', '/api/apps?platform=web,android');
    assert.equal(both.status, 200);
    assert.equal(both.body.platform, 'web,android');
    assert.deepEqual(both.body.apps.map(item => item.id), [...first.body.apps.map(item => item.id), 'music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb']);
    assert.equal((await call('GET', '/api/apps?platform=web,tv')).status, 400);
    assert.equal((await call('GET', '/api/apps?platform=web,web')).status, 400);
    const offNative = await call('PUT', '/api/apps/vpn?platform=web,android', { on: false });
    assert.equal(rowOf(offNative.body, 'vpn').on, false);
    assert.equal(offNative.body.apps.length, both.body.apps.length, 'the answer of a change lists the same apps');
    assert.equal(rowOf(offNative.body, 'vpn').pinnable, false);
    assert.equal((await call('PUT', '/api/apps/vpn?platform=web,android', { pinned: true })).body.error, 'APP_NOT_PINNABLE');
    assert.equal(rowOf((await call('PUT', '/api/apps/vpn', { on: true })).body, 'vpn'), undefined, 'a change without a platform answers for the web');
    assert.equal((await call('GET', '/api/apps?platform=tv')).status, 400);
    const off = await call('PUT', '/api/apps/maps', { on: false });
    assert.equal(off.status, 200);
    assert.equal(off.body.changed, true);
    assert.equal(rowOf(off.body, 'maps').on, false);
    assert.equal((await call('PUT', '/api/apps/settings', { on: false })).body.error, 'APP_CORE');
    assert.equal((await call('PUT', '/api/apps/settings', { on: false })).status, 400);
    assert.equal((await call('PUT', '/api/apps/nope', { on: false })).status, 404);
    assert.equal((await call('PUT', '/api/apps/maps', {})).body.error, 'VALIDATION_FAILED');
    assert.equal((await call('PUT', '/api/apps/maps', { on: true, pinned: true })).status, 400);
    const pin = await call('PUT', '/api/apps/learn', { pinned: true });
    assert.deepEqual(pin.body.pins.order, ['learn']);
    assert.equal((await call('PUT', '/api/apps/maps', { pinned: true })).body.error, 'APP_OFF');
    await call('PUT', '/api/apps/maps', { on: true });
    a.tick(10); await call('PUT', '/api/apps/maps', { pinned: true });
    a.tick(10); await call('PUT', '/api/apps/mail', { pinned: true });
    a.tick(10);
    const full = await call('PUT', '/api/apps/protos', { pinned: true });
    assert.equal(full.status, 409);
    assert.equal(full.body.error, 'APP_PINS_FULL');
    assert.deepEqual(full.body.pins.order, ['learn', 'maps', 'mail']);
    const replaced = await call('PUT', '/api/apps/protos', { pinned: true, replace: 'learn' });
    assert.deepEqual(replaced.body.pins.order, ['maps', 'mail', 'protos']);
    assert.equal((await call('PUT', '/api/apps/browser', { pinned: true })).body.error, 'APP_NOT_PINNABLE');
    // Learn's switch through the route is the old switch too.
    await call('PUT', '/api/apps/learn', { on: false });
    assert.equal(learnEnabled.isEnabled(a.db), false);
  });
});

test('the main engine\'s table: a read and a write with `on` are core, a write with `pinned` stays on this engine, and the page\'s mirror agrees', async () => {
  assert.equal(mainRoutes.find('GET', '/apps').group, 'apps-enabled');
  assert.equal(mainRoutes.find('PUT', '/apps/maps').group, 'apps-enabled');
  assert.ok(mainRoutes.isCoreWrite('PUT', '/apps/maps', { on: false }));
  assert.equal(mainRoutes.isCoreWrite('PUT', '/apps/maps', { pinned: true }), null, 'pins are the page state\'s: no main engine needed');
  assert.deepEqual(mainRoutes.bodyFor(mainRoutes.find('PUT', '/apps/maps'), { on: false, pinned: true }), { on: false });
  assert.equal(mainRoutes.find('PUT', '/apps/Bad_Id'), null);
  assert.equal(mainRoutes.find('PUT', '/apps'), null);
  const mirror = await import('../scripts/h5-shell/main-engine.mjs');
  assert.ok(mirror.coreEntry('PUT', '/api/apps/learn'));
  assert.ok(mirror.coreEntry('GET', '/api/apps'));
  assert.deepEqual(mirror.splitWrite(mirror.coreEntry('PUT', '/api/apps/maps'), { pinned: true }), { main: null, rest: { pinned: true } }, 'a pin goes to this engine');
  assert.deepEqual(mirror.splitWrite(mirror.coreEntry('PUT', '/api/apps/maps'), { on: true }), { main: { on: true }, rest: null });
});

// ---- The first pin, from use ("Usage decides" and "Built in step 6" in docs/design/apps-built-steps-6-11.md) ----

const DAY = 24 * 60 * 60 * 1000;
// An engine that seeds the first pin: its database has the usage time table (only the columns the seed reads).
function seedEngine(id, { clock, recent = false } = {}) {
  const e = engine(id, { clock });
  e.db.exec('CREATE TABLE usage_time (uid TEXT PRIMARY KEY, start INTEGER NOT NULL, surface TEXT NOT NULL DEFAULT \'\', page_s INTEGER NOT NULL DEFAULT 0)');
  e.service = apps.createAppsEnabled({ db: e.db, pageState: () => e.pageState, identity: () => ({ instance_id: id }), now: () => e.clock.now, seed: true });
  e.use = (surface, seconds, daysAgo = 1) => e.db.prepare('INSERT INTO usage_time (uid, start, surface, page_s) VALUES (?, ?, ?, ?)').run(`${surface}-${daysAgo}-${Math.random()}`, e.clock.now - daysAgo * DAY, surface, seconds);
  if (recent) e.pageState.change(OWNER, { recent: [{ instance: id, task: '1', terminal: 'c1', title: 'a session', agent: 'claude', used: e.clock.now - 1000 }] });
  return e;
}
const pinsOf = e => e.pageState.read().keys['h5-apps-pinned'];

test('the first pin is seeded once: the one of Mind maps, Learn and Prototypes with the most seconds in the last 30 days, Mind maps on a tie and without data', () => {
  // No data at all: Mind maps, and the marker says the person is new.
  const fresh = seedEngine(ID_A);
  let view = fresh.service.view(OWNER);
  assert.deepEqual(view.pins.order, ['maps']);
  assert.equal(view.seeded, 'fresh', 'nothing was there before: the notice is not for this person');
  assert.deepEqual(pinsOf(fresh), { maps: 1 }, 'the fixed seed time, so two engines that seed the same app write the same version');
  assert.equal(fresh.pageState.read().keys['h5-apps-seeded'], 'fresh');
  // Learn used most (30 days, any device's rows): Learn. Rows older than 30 days do not count.
  const learner = seedEngine(ID_A, { recent: true });
  learner.use('learn', 3000); learner.use('mindmaps', 900); learner.use('mindmaps', 99999, 40); learner.use('sessions', 99999);
  view = learner.service.view(OWNER);
  assert.deepEqual(view.pins.order, ['learn']);
  assert.equal(view.pins.bar, 'learn');
  assert.equal(view.seeded, 'migrated', 'recent sessions: this person had the old bar');
  // Mind maps used most, and a tie (equal seconds) goes to Mind maps.
  const mapper = seedEngine(ID_A, { recent: true });
  mapper.use('mindmaps', 1200); mapper.use('learn', 1200);
  assert.deepEqual(mapper.service.view(OWNER).pins.order, ['maps']);
  // Prototypes records no usage surface yet, so it can win only through a surface the registry gives it (not today): Learn at 0 and Mind maps at 0 give Mind maps.
  const none = seedEngine(ID_A, { recent: true });
  none.use('sessions', 500);
  assert.deepEqual(none.service.view(OWNER).pins.order, ['maps'], 'time in sessions says nothing about the apps');
  // Usage rows alone also count as "had the old bar".
  const rows = seedEngine(ID_A);
  rows.use('sessions', 500);
  assert.equal(rows.service.view(OWNER).seeded, 'migrated');
});

test('the seed happens once: reading again, a person\'s own pins and an unpin of everything never seed again', () => {
  const a = seedEngine(ID_A, { recent: true });
  a.use('learn', 100);
  assert.deepEqual(a.service.view(OWNER).pins.order, ['learn']);
  a.tick(1000);
  a.use('mindmaps', 9999); // the use changes: the answer stays
  assert.deepEqual(a.service.view(OWNER).pins.order, ['learn'], 'a second read does not choose again');
  // Unpin everything: not seeded again (the marker, and the unpin entry that is in the map).
  a.tick(10);
  assert.equal(a.service.change(OWNER, 'learn', { pinned: false }).changed, true);
  assert.deepEqual(a.service.view(OWNER).pins.order, []);
  assert.deepEqual(a.service.view(OWNER).pins.order, [], 'still nothing: a person who unpinned everything is left alone');
  a.tick(DAY);
  assert.deepEqual(a.service.change(OWNER, 'maps', { pinned: true }).pins.order, ['maps'], 'their own pin works as before');
  // A person who pinned before the bar changed (v2.255.0 had All apps): no seed, only the marker.
  const early = seedEngine(ID_A, { recent: true });
  early.pageState.change(OWNER, { keys: { 'h5-apps-pinned': { mail: early.clock.now } } });
  early.use('learn', 5000);
  const view = early.service.view(OWNER);
  assert.deepEqual(view.pins.order, ['mail'], 'what they pinned stays the only pin');
  assert.equal(view.seeded, 'migrated');
  // A pin request before any read: the seed comes first, so the person's own pin is the second one and the seeded app stays first (the bar).
  const direct = seedEngine(ID_A, { recent: true });
  direct.use('mindmaps', 10);
  direct.tick(10);
  assert.deepEqual(direct.service.change(OWNER, 'mail', { pinned: true }).pins.order, ['maps', 'mail']);
});

test('Learn is a candidate only while it is on, and Mind maps or Prototypes that are off are not chosen', () => {
  const off = seedEngine(ID_A, { recent: true });
  off.use('learn', 9000); off.use('mindmaps', 10);
  off.service.setEnabled('learn', false);
  assert.deepEqual(off.service.view(OWNER).pins.order, ['maps'], 'Learn is off: the most used of the others');
  const nothing = seedEngine(ID_A, { recent: true });
  for (const id of ['maps', 'protos', 'learn']) nothing.service.setEnabled(id, false);
  const view = nothing.service.view(OWNER);
  assert.deepEqual(view.pins.order, [], 'every old app is off: nothing to pin');
  assert.equal(view.seeded, 'migrated', 'the marker is still set, so a later turn on does not seed');
  nothing.tick(10);
  nothing.service.setEnabled('maps', true);
  assert.deepEqual(nothing.service.view(OWNER).pins.order, []);
});

test('two engines of one person: the marker travels with the shared page state, so the second engine does not seed, and a race on the same app is one pin', () => {
  const clock = { now: Date.parse('2026-12-11T08:00:00Z') };
  const a = seedEngine(ID_A, { clock, recent: true });
  const b = seedEngine(ID_B, { clock, recent: true });
  a.use('learn', 4000);
  b.use('learn', 100); b.use('mindmaps', 5000); // b has seen different rows so far (the usage sync has not come)
  assert.deepEqual(a.service.view(OWNER).pins.order, ['learn']);
  // The page state of a reaches b first: b sees the marker and the pin and chooses nothing.
  b.pageState.take(a.pageState.state());
  assert.deepEqual(b.service.view(OWNER).pins.order, ['learn'], 'the seeded pin arrived; b did not choose maps');
  assert.equal(b.service.view(OWNER).seeded, 'migrated');
  // Without that sync (a race): both choose. The same app is one version, so the merge keeps one pin.
  const c = seedEngine(ID_A, { clock, recent: true });
  const d = seedEngine(ID_B, { clock, recent: true });
  c.use('learn', 10); d.use('learn', 20);
  c.service.view(OWNER); d.service.view(OWNER);
  c.pageState.take(d.pageState.state());
  d.pageState.take(c.pageState.state());
  assert.deepEqual(pinsOf(c), { learn: 1 });
  assert.deepEqual(pinsOf(c), pinsOf(d));
  assert.deepEqual(c.service.view(OWNER).pins.order, ['learn']);
  // With a main engine marked, only that engine seeds: the others wait for the page state.
  const e = seedEngine(ID_A, { clock, recent: true });
  syncStore.writeState(e.db, 'main_engine_v1', { instance_id: ID_B, name: 'B' });
  const waiting = e.service.view(OWNER);
  assert.deepEqual(waiting.pins.order, []);
  assert.equal(waiting.seeded, null, 'not decided on this engine');
  assert.equal(e.pageState.read().keys['h5-apps-seeded'], undefined);
  const main = seedEngine(ID_B, { clock, recent: true });
  syncStore.writeState(main.db, 'main_engine_v1', { instance_id: ID_B, name: 'B' });
  assert.deepEqual(main.service.view(OWNER).pins.order, ['maps'], 'the main engine seeds');
  e.pageState.take(main.pageState.state());
  assert.deepEqual(e.service.view(OWNER).pins.order, ['maps']);
  assert.equal(e.service.view(OWNER).seeded, 'migrated');
});

test('seeding is off unless asked for (the unit tests of the rest) and a page state that cannot be read seeds nothing', () => {
  const a = engine(ID_A);
  assert.deepEqual(a.service.view(OWNER).pins.order, []);
  assert.equal(a.service.view(OWNER).seeded, null);
  const broken = apps.createAppsEnabled({ db: memoryDb(ID_A), pageState: () => { throw new Error('no page state'); }, identity: () => ({ instance_id: ID_A }), seed: true });
  assert.deepEqual(broken.view(OWNER).pins.order, []);
});
