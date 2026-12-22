// The engine proxy with a chosen subscription ("The chosen subscription" in docs/design/vpn-engine-proxy.md): one core process at a time; while the proxy uses a
// subscription other than the default the core runs that profile for the proxy alone (its own folder) and the phone's twin duties pause; a deleted choice is
// `no_profile` with PROXY_SUBSCRIPTION_MISSING and never another subscription; the proxy runs on an engine that is not the main one. Fake process, fake
// controller, fake clock, made-up profiles; no real core, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const express = require('express');
const Database = require('better-sqlite3');
const YAML = require('yaml');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-proxy-sub-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { createVpnCore } = require('../services/vpn-core');
const { createProxySetting, memoryProxySetting, STATE_KEY } = require('../services/vpn-core-proxy-setting');
const { createVpnPageEngineCoreRouter } = require('../routes/vpn-engine-core');

const profileOf = (node, extra = '') => [
  'proxies:',
  `  - { name: "${node}", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: pw-${node} }`,
  'proxy-groups:',
  `  - { name: Auto, type: url-test, proxies: ["${node}"], url: "http://test.example/204", interval: 30 }`,
  'rules:', '  - MATCH,Auto', extra, '',
].join('\n');
const DEFAULT_PROFILE = { text: profileOf('default-node'), sha256: 'd1', content_key: 'kd1' };
const WORK_PROFILE = { text: profileOf('work-node'), sha256: 'w1', content_key: 'kw1' };

function harness({ serves = true, setting = {}, subscriptions = { work: { id: 'work', name: 'Work', copy: WORK_PROFILE, failed: false, proxies: 1, groups: 1 } }, twinEnabled = true, tun = null } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'core-'));
  const clock = { now: Date.parse('2026-12-16T10:00:00Z') };
  const spawned = [];
  const applied = [];
  const ensured = [];
  const world = { serves, defaultProfile: DEFAULT_PROFILE, subscriptions, twinEnabled, calls: [], accepts: true };
  const spawn = (binaryPath, args) => {
    const child = new EventEmitter();
    child.pid = 60000 + spawned.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = signal => { child.killedWith = signal; setImmediate(() => child.emit('exit', null, signal)); return true; };
    spawned.push({ args, child, config: YAML.parse(fs.readFileSync(args[3], 'utf8')), configPath: args[3] });
    return child;
  };
  const controller = async (run, method, urlPath) => {
    world.calls.push(`${method} ${urlPath.split('?')[0]}`);
    if (urlPath === '/version') return { status: 200, json: { version: 'v1.19.34' } };
    if (urlPath === '/proxies') return { status: 200, json: { proxies: { 'default-node': { type: 'Shadowsocks' }, 'work-node': { type: 'Shadowsocks' }, Auto: { type: 'URLTest', all: ['default-node', 'work-node'], now: 'default-node' } } } };
    if (/^\/proxies\/[^/?]+\/delay/.test(urlPath)) return { status: 200, json: { delay: 50 } };
    return { status: 404, json: null };
  };
  const binary = { supported: true, canDownload: true, path: path.join(dir, 'mihomo-1.19.34'), ready: async () => true, ensure: () => null, status: () => ({ state: 'ready', version: '1.19.34' }) };
  const proxySetting = memoryProxySetting(setting);
  const emitted = [];
  const core = createVpnCore({
    dir, binary,
    profile: () => (world.phone === 'default' || !world.phone ? world.defaultProfile : (world.subscriptions[world.phone] || {}).copy || null),
    phoneSubscription: () => world.phone || 'default',
    subscription: id => world.subscriptions[id] || null,
    ensureProfile: id => { ensured.push(id); return Promise.resolve(false); },
    owner: () => 'me',
    enabled: () => world.twinEnabled,
    servesApps: () => world.serves,
    emit: (topic, options) => emitted.push(topic),
    now: () => clock.now,
    timers: { setInterval: () => ({}), clearInterval: () => {} },
    spawn, controller,
    freePort: (() => { let next = 45678; return async () => next++; })(),
    portFree: async () => true,
    portAccepts: async () => world.accepts,
    commandOf: () => null,
    kill: () => {},
    log: { warn: () => {}, log: () => {}, error: () => {} },
    kick: () => {},
    later: () => {},
    proxySetting,
    engineProxy: { activate: port => applied.push(port), deactivate: () => applied.push(null) },
    tun,
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { core, dir, clock, advance: ms => { clock.now += ms; }, spawned, applied, ensured, world, proxySetting, emitted, settle };
}
const ticks = async (h, count = 3) => { for (let i = 0; i < count; i += 1) { await h.core.tick(); await h.settle(); } };
// The node tests of the phone's duties start with a look at the controller's list of proxies (the groups are not tested on their own any more).
const nodeTestCalls = h => h.world.calls.filter(call => call === 'GET /proxies');

test('the proxy with the default subscription is what it was: one core in the default folder with the twin\'s profile, the phone\'s tests on', async () => {
  const h = harness({ setting: { enabled: true } });
  h.core.phoneVpn();
  await ticks(h);
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0].args[1], path.join(h.dir, 'home'));
  assert.ok(h.spawned[0].config.proxies.some(proxy => proxy.name === 'default-node'));
  assert.ok(h.spawned[0].config['mixed-port']);
  const status = h.core.status();
  assert.equal(status.proxy.state, 'ready');
  assert.equal(status.proxy.twin_paused, false);
  assert.deepEqual(status.proxy.subscription, { id: 'default', name: 'Default', proxies: 0, groups: 0 });
  assert.ok(nodeTestCalls(h).length > 0, 'the phone\'s node tests run in the same core');
  assert.equal(status.nodes.testing, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.dir, 'twin.pid'), 'utf8')).home, undefined, 'the pid file of the default folder has the old shape');
});

test('a chosen subscription: the core runs ITS profile in its own folder for the proxy alone, the phone\'s twin duties pause and nothing of the phone\'s profile is in it', async () => {
  const h = harness({ setting: { enabled: true, subscription: 'work' } });
  h.core.phoneVpn();
  await ticks(h);
  assert.equal(h.spawned.length, 1);
  const run = h.spawned[0];
  assert.equal(run.args[1], path.join(h.dir, 'home-proxy'), 'its own folder: provider files never mix with the ones the phone mirrors');
  assert.ok(run.config.proxies.some(proxy => proxy.name === 'work-node'));
  assert.ok(!JSON.stringify(run.config).includes('default-node'), 'never the phone\'s profile');
  assert.ok(run.config['mixed-port']);
  const status = h.core.status();
  assert.equal(status.proxy.state, 'ready');
  assert.deepEqual(status.proxy.subscription, { id: 'work', name: 'Work', proxies: 1, groups: 1 });
  assert.equal(status.proxy.twin_paused, true);
  assert.equal(status.twin, 'running');
  assert.equal(status.nodes.testing, false, 'the phone tests by itself meanwhile');
  assert.deepEqual(h.core.files(), []);
  assert.deepEqual(nodeTestCalls(h), [], 'no node test for the phone');
  assert.deepEqual(h.emitted, [], 'and nothing is pushed');
  assert.deepEqual(h.applied, [run.config['mixed-port']], 'the engine\'s traffic goes through the chosen core');
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.dir, 'twin.pid'), 'utf8')).home, path.join(h.dir, 'home-proxy'));
  assert.ok(!fs.existsSync(path.join(h.dir, 'home')), 'the default folder was never used');
});

test('changing the choice restarts the core with the other profile; going back to the default gives the phone\'s duties back', async () => {
  const h = harness({ setting: { enabled: true } });
  h.core.phoneVpn();
  await ticks(h);
  assert.equal(h.spawned.length, 1);
  h.core.setProxy({ subscription: 'work' });
  await ticks(h, 4);
  assert.equal(h.spawned.length, 2);
  assert.equal(h.spawned[0].child.killedWith, 'SIGTERM', 'the old core was stopped first');
  assert.equal(h.spawned[1].args[1], path.join(h.dir, 'home-proxy'));
  assert.equal(h.core.status().proxy.state, 'ready');
  assert.equal(h.core.status().proxy.subscription.id, 'work');
  h.core.setProxy({ subscription: 'default' });
  await ticks(h, 4);
  assert.equal(h.spawned.length, 3);
  assert.equal(h.spawned[2].args[1], path.join(h.dir, 'home'));
  assert.ok(h.spawned[2].config.proxies.some(proxy => proxy.name === 'default-node'));
  const status = h.core.status();
  assert.equal(status.proxy.state, 'ready');
  assert.equal(status.proxy.twin_paused, false);
  assert.equal(status.nodes.testing, true);
  assert.ok(!fs.existsSync(h.spawned[1].configPath), 'the other folder\'s config is removed');
  // Another subscription with the same content key still restarts (the id is part of the identity).
  h.world.subscriptions.other = { id: 'other', name: 'Other', copy: { ...WORK_PROFILE }, failed: false, proxies: 1, groups: 1 };
  h.core.setProxy({ subscription: 'work' });
  await ticks(h, 4);
  h.core.setProxy({ subscription: 'other' });
  await ticks(h, 4);
  assert.equal(h.spawned.length, 5);
  // a new content of the chosen profile restarts it too
  h.world.subscriptions.other.copy = { text: profileOf('work-node', '# changed'), sha256: 'w2', content_key: 'kw2' };
  await ticks(h, 4);
  assert.equal(h.spawned.length, 6);
});

test('a deleted subscription is `no_profile` with PROXY_SUBSCRIPTION_MISSING: nothing for the proxy runs, never the default or another one in its place', async () => {
  const h = harness({ setting: { enabled: true, subscription: 'work' }, twinEnabled: false });
  await ticks(h);
  assert.equal(h.spawned.length, 1);
  assert.equal(h.core.status().proxy.state, 'ready');
  delete h.world.subscriptions.work; // deleted on another device and the deletion reached this engine
  await ticks(h, 4);
  const proxy = h.core.status().proxy;
  assert.equal(proxy.state, 'no_profile');
  assert.equal(proxy.error, 'PROXY_SUBSCRIPTION_MISSING');
  assert.equal(proxy.profile, false);
  assert.deepEqual(proxy.subscription, { id: 'work', name: null, proxies: 0, groups: 0 });
  assert.equal(h.spawned.length, 1, 'no other core was started in its place');
  assert.equal(h.spawned[0].child.killedWith, 'SIGTERM');
  assert.equal(h.applied.at(-1), null, 'the engine\'s traffic is direct again');
  // with the phone's twin wanted, only the plain twin (no proxy port, the default profile) runs
  h.world.twinEnabled = true;
  h.core.phoneVpn();
  await ticks(h, 3);
  const twin = h.spawned.at(-1);
  assert.equal(twin.config['mixed-port'], undefined);
  assert.ok(twin.config.proxies.some(item => item.name === 'default-node'));
  assert.equal(h.core.status().proxy.state, 'no_profile');
  // a subscription id that never existed
  const never = harness({ setting: { enabled: true, subscription: 'ghost' }, twinEnabled: false }); // with the twin on it would run the default profile at once, without a phone
  await ticks(never);
  assert.equal(never.core.status().proxy.error, 'PROXY_SUBSCRIPTION_MISSING');
  assert.equal(never.spawned.length, 0);
});

test('a subscription that was never fetched here is fetched once (`starting`); a failed first fetch is PROXY_SUBSCRIPTION_FAILED; the profile arriving starts the core', async () => {
  const h = harness({ setting: { enabled: true, subscription: 'work' }, subscriptions: { work: { id: 'work', name: 'Work', copy: null, failed: false, proxies: 0, groups: 0 } }, twinEnabled: false });
  await ticks(h, 2);
  assert.equal(h.core.status().proxy.state, 'starting');
  assert.ok(h.ensured.includes('work'));
  assert.equal(h.spawned.length, 0);
  h.world.subscriptions.work.failed = true;
  assert.equal(h.core.status().proxy.state, 'failed');
  assert.equal(h.core.status().proxy.error, 'PROXY_SUBSCRIPTION_FAILED');
  h.world.subscriptions.work = { id: 'work', name: 'Work', copy: WORK_PROFILE, failed: false, proxies: 1, groups: 1 };
  await ticks(h, 3);
  assert.equal(h.core.status().proxy.state, 'ready');
});

test('an engine that is not the main one runs the proxy with the chosen subscription; the phone\'s parts stay off', async () => {
  const h = harness({ serves: false, setting: { enabled: true, subscription: 'work' } });
  h.core.phoneVpn();
  await ticks(h);
  assert.equal(h.core.status().proxy.available, true);
  assert.equal(h.core.status().proxy.state, 'ready');
  assert.equal(h.core.status().serves_apps, false);
  assert.equal(h.core.status().nodes.testing, false);
  assert.deepEqual(nodeTestCalls(h), []);
  const plain = harness({ serves: false, setting: { enabled: true } });
  await ticks(plain);
  assert.equal(plain.core.status().proxy.state, 'ready', 'also with the default subscription');
  const off = harness({ serves: false });
  off.core.phoneVpn();
  await ticks(off);
  assert.equal(off.spawned.length, 0, 'switched off: nothing runs');
});

test('the setting: the choice is stored only when it is not the default, and a damaged one is the default', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const setting = createProxySetting({ db });
  setting.write({ enabled: true, subscription: 'abc12' });
  assert.deepEqual(JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY).value), { enabled: true, port: null, subscription: 'abc12' });
  assert.equal(setting.read().subscription, 'abc12');
  setting.write({ subscription: 'default' });
  assert.deepEqual(JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY).value), { enabled: true, port: null });
  assert.throws(() => setting.write({ subscription: 'Bad Id!' }), TypeError);
  db.prepare('UPDATE system_state SET value = ? WHERE key = ?').run('{"enabled":true,"subscription":"../x"}', STATE_KEY);
  assert.equal(setting.read().subscription, 'default');
  setting.write({ enabled: false });
  assert.equal(db.prepare('SELECT 1 FROM system_state WHERE key = ?').get(STATE_KEY), undefined, 'no row while everything is the default');
  db.close();
});

test('choosing: an unknown subscription is 404 VPN_SUBSCRIPTION_NOT_FOUND, a bad id VPN_PROXY_INVALID; with a TUN running the choice waits', async () => {
  const h = harness({ setting: { enabled: true } });
  assert.throws(() => h.core.setProxy({ subscription: 'ghost' }), { code: 'VPN_SUBSCRIPTION_NOT_FOUND', statusCode: 404 });
  assert.throws(() => h.core.setProxy({ subscription: 'Bad Id' }), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
  assert.equal(h.proxySetting.read().subscription, 'default', 'nothing was changed');
  const status = h.core.setProxy({ subscription: 'work' });
  assert.equal(status.subscription.id, 'work');
  assert.equal(h.proxySetting.read().subscription, 'work');
  // with the TUN on and running
  const tunState = { state: 'ready' };
  const tun = { supported: () => true, status: () => ({ state: tunState.state, error: null }), request() {}, sync() {}, check: () => null, adopt: () => false };
  const t = harness({ setting: { enabled: true, mode: 'tun' }, tun });
  assert.throws(() => t.core.setProxy({ subscription: 'work' }), { code: 'VPN_SUBSCRIPTION_TUN_ACTIVE', statusCode: 409 });
  tunState.state = 'off';
  assert.equal(t.core.setProxy({ subscription: 'work' }).subscription.id, 'work');
});

test('the route: { proxy_subscription } alone chooses and answers the status; the codes come through', async () => {
  const h = harness();
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: 'me' } }; next(); });
  app.use('/api/vpn/engine-core', createVpnPageEngineCoreRouter({ core: h.core, service: { setEngineCore() {} }, requireAuth: (req, res, next) => next(), clientOrigin: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const call = async body => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/vpn/engine-core`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    const chosen = await call({ proxy_subscription: 'work' });
    assert.equal(chosen.status, 200);
    assert.equal(chosen.body.proxy.subscription.id, 'work');
    assert.equal(chosen.body.proxy.enabled, false, 'the switch is not touched');
    assert.equal((await call({ proxy_subscription: 'ghost' })).body.error, 'VPN_SUBSCRIPTION_NOT_FOUND');
    assert.equal((await call({ proxy_subscription: 5 })).body.error, 'VPN_PROXY_INVALID');
    const both = await call({ proxy_enabled: true, proxy_subscription: 'default' });
    assert.equal(both.body.proxy.enabled, true);
    assert.equal(both.body.proxy.subscription.id, 'default');
    const text = JSON.stringify(both.body);
    assert.ok(!text.includes('pw-') && !text.includes(h.dir), 'no key, no path');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('a core of the chosen subscription left by an earlier run is recognised by its own folder and killed; a foreign process never', async () => {
  const h = harness();
  const binaryPath = path.join(h.dir, 'mihomo-1.19.34');
  const home = path.join(h.dir, 'home-proxy');
  fs.writeFileSync(path.join(h.dir, 'twin.pid'), JSON.stringify({ pid: 777, binary: binaryPath, home }));
  const killed = [];
  const make = command => createVpnCore({
    dir: h.dir, binary: { supported: true, path: binaryPath, ready: async () => true, ensure: () => null, status: () => ({}) }, profile: () => null, owner: () => 'me',
    commandOf: () => command, kill: (pid, signal) => killed.push([pid, signal]), log: { warn() {}, log() {}, error() {} }, timers: { setInterval: () => ({}), clearInterval() {} },
  });
  make(`/usr/bin/other -d ${home}`).start();
  assert.deepEqual(killed, []);
  fs.writeFileSync(path.join(h.dir, 'twin.pid'), JSON.stringify({ pid: 777, binary: binaryPath, home }));
  make(`${binaryPath} -d ${home} -f ${path.join(home, 'twin.yaml')}`).start();
  assert.deepEqual(killed, [[777, 'SIGKILL']]);
});

test('the twin follows the subscription the phones use: restarted with its profile, its files and everything known of the old nodes dropped', async () => {
  const h = harness();
  h.core.phoneVpn();
  await ticks(h);
  assert.equal(h.spawned.length, 1);
  const home = path.join(h.dir, 'home');
  fs.mkdirSync(path.join(home, 'proxies'), { recursive: true });
  fs.writeFileSync(path.join(home, 'proxies', 'set.yaml'), 'old');
  fs.writeFileSync(path.join(home, 'Country.mmdb'), 'geo');
  h.core.setInUse('phone', ['default-node']);
  await h.core.nodesIdle();
  assert.ok(Object.keys(h.core.nodes().nodes).length > 0);
  h.world.phone = 'work';
  const after = h.core.nodes();
  assert.deepEqual([after.groups, after.nodes, after.at], [{}, {}, null], 'nothing of the old subscription is told for the new one');
  assert.equal(h.core.inUseNames(), null);
  await ticks(h, 4);
  assert.equal(h.spawned[0].child.killedWith, 'SIGTERM');
  const run = h.spawned.at(-1);
  assert.equal(run.args[1], home, 'the phone\'s folder');
  assert.ok(run.config.proxies.some(proxy => proxy.name === 'work-node'));
  assert.ok(!JSON.stringify(run.config).includes('default-node'));
  assert.ok(!fs.existsSync(path.join(home, 'proxies', 'set.yaml')), 'the old provider files are gone');
  assert.ok(fs.existsSync(path.join(home, 'Country.mmdb')), 'the geo database stays');
  assert.equal(h.core.status().nodes.testing, true);
});

test('the proxy on the default while the phones use another subscription: the core runs the default for the proxy alone and the phone\'s duties pause', async () => {
  const h = harness({ setting: { enabled: true } });
  h.world.phone = 'work';
  h.world.subscriptions.default = { id: 'default', name: 'Default', copy: DEFAULT_PROFILE, failed: false, proxies: 1, groups: 1 };
  h.core.phoneVpn();
  await ticks(h);
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0].args[1], path.join(h.dir, 'home-proxy'));
  assert.ok(h.spawned[0].config.proxies.some(proxy => proxy.name === 'default-node'));
  assert.equal(h.core.status().proxy.twin_paused, true);
  assert.equal(h.core.status().proxy.subscription.id, 'default');
});
