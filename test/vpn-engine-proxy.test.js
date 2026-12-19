// The engine proxy of the VPN core ("The engine proxy" in docs/design/vpn-engine-proxy.md): the config with the mixed-port, the states of the proxy with a
// fake clock and a fake process (off, starting, ready, failed, no_profile, unsupported, a busy port), the traffic that follows the state, the setting and
// the routes of the page. Made-up profiles and temporary folders only; no real core is started (that is test/vpn-core-real.test.js, opt-in).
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-proxy-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { twinConfig } = require('../services/vpn-core-config');
const { createVpnCore } = require('../services/vpn-core');
const { createProxySetting, memoryProxySetting, STATE_KEY, DEFAULT_PORT } = require('../services/vpn-core-proxy-setting');
const { createVpnEngineCoreRouter, createVpnPageEngineCoreRouter } = require('../routes/vpn-engine-core');

const SECRET_PASSWORD = 'hunter2-node-secret';
const PROFILE = [
  'port: 7890', 'mixed-port: 7892', 'allow-lan: true', 'bind-address: "*"', 'authentication: ["user:pass"]', 'tun: { enable: true }',
  'external-controller: 0.0.0.0:9090', 'mode: global',
  'proxies:',
  `  - { name: "HK 01", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: "${SECRET_PASSWORD}" }`,
  'proxy-groups:',
  '  - { name: Proxy, type: select, proxies: ["HK 01"] }',
  '  - { name: Auto, type: url-test, proxies: ["HK 01"], url: "http://test.example/204", interval: 30 }',
  'rules:', '  - MATCH,Proxy', '',
].join('\n');

test('the config: a proxy port adds one mixed-port on 127.0.0.1 and nothing else; without it the twin has no inbound at all', () => {
  const secret = 'a'.repeat(64);
  const twin = YAML.parse(twinConfig(PROFILE, { port: 41234, secret }));
  const proxy = YAML.parse(twinConfig(PROFILE, { port: 41234, secret, proxyPort: 17890 }));
  assert.equal(twin['mixed-port'], undefined);
  assert.equal(twin['bind-address'], undefined);
  assert.equal(proxy['mixed-port'], 17890);
  assert.equal(proxy['bind-address'], '127.0.0.1');
  assert.equal(proxy['allow-lan'], false);
  assert.equal(proxy.authentication, undefined, 'no authentication: loopback only, like the person\'s own proxy app');
  for (const key of ['port', 'socks-port', 'redir-port', 'tproxy-port', 'listeners', 'tunnels', 'tun', 'skip-auth-prefixes', 'lan-allowed-ips']) assert.equal(proxy[key], undefined, key);
  assert.equal(proxy['external-controller'], '127.0.0.1:41234');
  // everything else is the twin's
  const rest = doc => { const copy = { ...doc }; delete copy['mixed-port']; delete copy['bind-address']; return copy; };
  assert.deepEqual(rest(proxy), twin);
  assert.equal(proxy.mode, 'rule');
  assert.deepEqual(proxy.rules, ['MATCH,Proxy']);
  assert.deepEqual(proxy['proxy-groups'], twin['proxy-groups'], 'the groups keep their automatic choice');
  assert.throws(() => twinConfig(PROFILE, { port: 41234, secret, proxyPort: 41234 }), TypeError, 'not the controller\'s port');
  assert.throws(() => twinConfig(PROFILE, { port: 41234, secret, proxyPort: 0 }), TypeError);
  assert.throws(() => twinConfig(PROFILE, { port: 41234, secret, proxyPort: '17890' }), TypeError);
});

test('the setting: system_state vpn_engine_proxy_v1, off by default, no row while off with no port', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const setting = createProxySetting({ db });
  assert.deepEqual(setting.read(), { enabled: false, port: null, mode: 'process', subscription: 'default' });
  assert.equal(STATE_KEY, 'vpn_engine_proxy_v1');
  assert.equal(DEFAULT_PORT, 17890);
  assert.notEqual(DEFAULT_PORT, 7890);
  assert.notEqual(DEFAULT_PORT, 7897);
  setting.write({ enabled: true });
  assert.deepEqual(JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY).value), { enabled: true, port: null });
  setting.write({ port: 20001 });
  assert.deepEqual(setting.read(), { enabled: true, port: 20001, mode: 'process', subscription: 'default' });
  setting.write({ enabled: false, port: null });
  assert.equal(db.prepare('SELECT 1 FROM system_state WHERE key = ?').get(STATE_KEY), undefined);
  assert.throws(() => setting.write({ enabled: 1 }), TypeError);
  assert.throws(() => setting.write({ port: 80 }), TypeError, 'not a privileged port');
  db.prepare('INSERT INTO system_state (key, value) VALUES (?, ?)').run(STATE_KEY, '{ not json');
  assert.deepEqual(setting.read(), { enabled: false, port: null, mode: 'process', subscription: 'default' }, 'a damaged row is the default');
  db.close();
});

// ---- The lifecycle ----
function harness({ serves = true, supported = true, profile = { text: PROFILE, sha256: 'p1' }, twinEnabled = false, setting = {}, busy = [], download = 'ready' } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'core-'));
  const clock = { now: Date.parse('2026-12-12T10:00:00Z') };
  const spawned = [];
  const applied = [];
  const world = { serves, profile, twinEnabled, busy: new Set(busy), version: true, accepts: true, download, binaryOk: true, canDownload: true };
  const spawn = (binaryPath, args) => {
    const child = new EventEmitter();
    child.pid = 50000 + spawned.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = signal => { child.killedWith = signal; setImmediate(() => child.emit('exit', null, signal)); return true; };
    spawned.push({ args, child, config: YAML.parse(fs.readFileSync(args[3], 'utf8')) });
    return child;
  };
  const controller = async (run, method, urlPath) => {
    if (urlPath === '/version') return world.version ? { status: 200, json: { version: 'v1.19.34' } } : null;
    return { status: 404, json: null };
  };
  const binary = {
    supported,
    get canDownload() { return world.canDownload; },
    path: path.join(dir, 'mihomo-1.19.34'),
    ready: async () => world.binaryOk,
    ensure: () => null,
    status: () => ({ state: supported ? world.download : 'unsupported', version: '1.19.34' }),
  };
  const proxySetting = memoryProxySetting(setting);
  const engineProxy = { activate: port => applied.push(port), deactivate: () => applied.push(null) };
  const other = { value: null };
  const core = createVpnCore({
    dir, binary,
    profile: () => world.profile,
    owner: () => 'me',
    enabled: () => world.twinEnabled,
    servesApps: () => world.serves,
    now: () => clock.now,
    timers: { setInterval: () => ({}), clearInterval: () => {} },
    spawn, controller,
    freePort: (() => { let next = 45678; return async () => next++; })(),
    portFree: async port => !world.busy.has(port),
    portAccepts: async () => world.accepts,
    commandOf: () => null,
    kill: () => {},
    log: { warn: () => {}, log: () => {}, error: () => {} },
    kick: () => {},
    later: () => {},
    proxySetting, engineProxy,
    otherProxy: { kind: () => other.value, refresh: async () => other.value },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { core, dir, clock, advance: ms => { clock.now += ms; }, spawned, applied, world, proxySetting, other, settle };
}

test('the states: off, starting, ready (the core answers and the port accepts), then failed when the core ends; the traffic follows', async () => {
  const h = harness();
  await h.core.tick();
  let proxy = h.core.proxyStatus();
  assert.deepEqual({ ...proxy, since: typeof proxy.since }, { available: true, enabled: false, state: 'off', port: null, error: null, since: 'string', profile: true, subscription: { id: 'default', name: 'Default', proxies: 0, groups: 0 }, twin_paused: false, other: null, mode: 'process', system_proxy: { state: 'unsupported', error: null }, tun: { state: 'unsupported', error: null } });
  assert.equal(h.spawned.length, 0, 'the switch off and no phone: nothing runs');

  h.core.setProxyEnabled(true);
  assert.equal(h.core.proxyStatus().state, 'starting', 'the switch on: starting at once, no phone needed');
  h.world.version = false; // the core is up but does not answer yet
  await h.core.tick(); // the program is there: the core starts
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0].config['mixed-port'], DEFAULT_PORT);
  assert.equal(h.spawned[0].config['bind-address'], '127.0.0.1');
  assert.equal(h.spawned[0].config['allow-lan'], false);
  assert.equal(h.core.proxyStatus().state, 'starting');
  await h.core.tick();
  assert.equal(h.core.proxyStatus().state, 'starting', 'it does not answer yet');
  assert.deepEqual(h.applied.filter(Boolean), [], 'no traffic through a proxy that is not ready');

  h.world.version = true;
  h.world.accepts = false; // the controller answers but the port does not accept yet
  await h.core.tick();
  assert.equal(h.core.proxyStatus().state, 'starting');
  h.world.accepts = true;
  h.advance(5000);
  await h.core.tick();
  proxy = h.core.proxyStatus();
  assert.equal(proxy.state, 'ready');
  assert.equal(proxy.port, DEFAULT_PORT);
  assert.equal(proxy.error, null);
  assert.deepEqual(h.applied, [DEFAULT_PORT], 'the engine proxy is switched on exactly when ready');
  const since = proxy.since;

  // The core ends: failed at once (no wait for a tick), the traffic is direct again.
  h.spawned[0].child.emit('exit', 1, null);
  proxy = h.core.proxyStatus();
  assert.equal(proxy.state, 'failed');
  assert.equal(proxy.error, 'PROXY_START_FAILED');
  assert.deepEqual(h.applied, [DEFAULT_PORT, null], 'fail open: the variables and the routers go at once');
  assert.ok(Date.parse(proxy.since) >= Date.parse(since), 'since moves with the state');

  // The existing watch starts it again after its pause; ready again.
  h.advance(5000);
  await h.core.tick();
  assert.equal(h.spawned.length, 2);
  assert.equal(h.core.proxyStatus().state, 'starting');
  await h.core.tick();
  assert.equal(h.core.proxyStatus().state, 'ready');
  assert.deepEqual(h.applied, [DEFAULT_PORT, null, DEFAULT_PORT]);
  assert.equal(h.core.proxyStatus().error, null);

  // The switch off stops the core (no phone needs it) and takes the traffic back.
  h.core.setProxyEnabled(false);
  assert.equal(h.core.proxyStatus().state, 'off');
  assert.equal(h.applied.at(-1), null);
  await h.core.tick();
  await h.settle();
  assert.equal(h.spawned[1].child.killedWith, 'SIGTERM');
  assert.equal(h.core.status().twin, 'off');
});

test('the states: no_profile, unsupported (another engine, another system) and a refused switch', async () => {
  let h = harness({ profile: null, setting: { enabled: true } });
  await h.core.tick();
  let proxy = h.core.proxyStatus();
  assert.equal(proxy.state, 'no_profile');
  assert.equal(proxy.profile, false);
  assert.equal(proxy.available, true);
  assert.equal(h.spawned.length, 0, 'nothing runs without a profile');
  h.world.profile = { text: PROFILE, sha256: 'p1' };
  await h.core.tick();
  assert.equal(h.spawned.length, 1, 'the profile arrives: it starts');

  // An engine that does not serve the phone apps (not the main engine) runs the proxy too: only the phone's duties stay on the main engine.
  h = harness({ serves: false, setting: { enabled: true } });
  await h.core.tick();
  proxy = h.core.proxyStatus();
  assert.equal(proxy.available, true);
  assert.equal(proxy.state, 'starting');
  assert.equal(h.spawned.length, 1, 'a non-main engine starts the proxy core');
  assert.equal(h.core.status().nodes.testing, false, 'but it tests no nodes for a phone');
  h.core.setProxyEnabled(false);
  assert.equal(h.core.proxyStatus().enabled, false);

  h = harness({ supported: false, setting: {} });
  assert.throws(() => h.core.setProxyEnabled(true), { code: 'VPN_PROXY_UNAVAILABLE', statusCode: 409 });
  h.core.setProxyEnabled(false); // off always works
  h = harness({ supported: false });
  assert.equal(h.core.proxyStatus().state, 'unsupported');
  assert.equal(h.core.proxyStatus().available, false);
  assert.throws(() => h.core.setProxyEnabled(true), { code: 'VPN_PROXY_UNAVAILABLE' });
  assert.throws(() => h.core.setProxyEnabled('yes'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
});

test('the states: a failed download, a program that is not there and cannot be fetched, and a busy port that moves to another one and is stored', async () => {
  let h = harness({ setting: { enabled: true }, download: 'failed' });
  h.world.binaryOk = false;
  await h.core.tick();
  assert.equal(h.core.proxyStatus().state, 'failed');
  assert.equal(h.core.proxyStatus().error, 'PROXY_DOWNLOAD_FAILED');
  h.world.download = 'downloading';
  assert.equal(h.core.proxyStatus().state, 'starting');
  h.world.download = 'missing';
  h.world.canDownload = false;
  assert.equal(h.core.proxyStatus().error, 'PROXY_DOWNLOAD_FAILED', 'update checks off: it cannot be fetched');

  // The default port is taken by another program: another free port is used and stored.
  h = harness({ setting: { enabled: true }, busy: [DEFAULT_PORT] });
  await h.core.tick();
  assert.equal(h.spawned.length, 1);
  const chosen = h.spawned[0].config['mixed-port'];
  assert.notEqual(chosen, DEFAULT_PORT);
  assert.ok(chosen >= 1024);
  assert.notEqual(chosen, Number(h.spawned[0].config['external-controller'].split(':')[1]));
  await h.core.tick();
  const proxy = h.core.proxyStatus();
  assert.equal(proxy.state, 'ready');
  assert.equal(proxy.port, chosen, 'the port in use is part of the status');
  assert.equal(h.proxySetting.read().port, chosen, 'and it is stored');
  assert.deepEqual(h.applied, [chosen]);

  // The stored port is tried first next time.
  const again = harness({ setting: { enabled: true, port: chosen } });
  await again.core.tick();
  assert.equal(again.spawned[0].config['mixed-port'], chosen);

  // The port is taken between the look and the start: the core logs it and goes on; the next start takes another port.
  h = harness({ setting: { enabled: true } });
  await h.core.tick();
  h.spawned[0].child.stderr.write('time="x" level=error msg="Start Mixed(http+socks) server error: listen tcp 127.0.0.1:17890: bind: address already in use"\n');
  await h.settle();
  await h.core.tick();
  assert.equal(h.core.proxyStatus().state, 'failed');
  assert.equal(h.core.proxyStatus().error, 'PROXY_PORT_BUSY');
  assert.deepEqual(h.applied.filter(Boolean), [], 'never ready on a port that is not ours');
  await h.settle();
  h.world.busy.add(DEFAULT_PORT);
  await h.core.tick();
  assert.equal(h.spawned.length, 2);
  assert.notEqual(h.spawned[1].config['mixed-port'], DEFAULT_PORT);
  await h.core.tick();
  assert.equal(h.core.proxyStatus().state, 'ready');
});

test('the lifecycle: the core runs when the proxy is on OR the twin is wanted; the switches restart it with the other config; the profile key restarts it', async () => {
  const h = harness({ twinEnabled: true });
  h.core.phoneVpn();
  await h.core.tick();
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0].config['mixed-port'], undefined, 'the twin alone has no inbound');
  await h.core.tick();
  assert.equal(h.core.status().twin, 'running');
  assert.equal(h.core.proxyStatus().state, 'off');

  // The proxy on while the twin runs: it starts again with the port (once the old one has ended).
  h.core.setProxyEnabled(true);
  await h.core.tick();
  await h.settle();
  assert.equal(h.spawned[0].child.killedWith, 'SIGTERM');
  await h.core.tick();
  assert.equal(h.spawned.length, 2);
  assert.equal(h.spawned[1].config['mixed-port'], DEFAULT_PORT);
  await h.core.tick();
  assert.equal(h.core.proxyStatus().state, 'ready');

  // The proxy off while a phone still needs the twin: it goes on without the port.
  h.core.setProxyEnabled(false);
  await h.core.tick();
  await h.settle();
  await h.core.tick();
  assert.equal(h.spawned.length, 3);
  assert.equal(h.spawned[2].config['mixed-port'], undefined);
  assert.equal(h.core.status().twin, 'starting');
  assert.equal(h.applied.at(-1), null);

  // The proxy alone (no phone, the twin's switch off) runs and tests nothing for a phone.
  const solo = harness({ twinEnabled: false, setting: { enabled: true } });
  await solo.core.tick();
  await solo.core.tick();
  assert.equal(solo.core.proxyStatus().state, 'ready');
  assert.equal(solo.core.nodes().testing, false);
  // A profile with another content key restarts it, the proxy included.
  solo.world.profile = { text: PROFILE.replace('8388', '8389'), sha256: 'p2', content_key: 'k2' };
  await solo.core.tick();
  await solo.settle();
  assert.equal(solo.core.proxyStatus().state, 'starting');
  await solo.core.tick();
  assert.equal(solo.spawned.length, 2);
  assert.equal(solo.spawned[1].config['mixed-port'], DEFAULT_PORT);
  // the exit of the server kills it and takes the traffic back
  solo.core.shutdownSync();
  assert.equal(solo.applied.at(-1), null);
});

test('the status: the contract of the page, no secret, path or address; `other` is only a kind', async () => {
  const h = harness({ setting: { enabled: true } });
  await h.core.tick();
  await h.core.tick();
  h.other.value = 'env';
  const status = h.core.status();
  assert.deepEqual(Object.keys(status.proxy).sort(), ['available', 'enabled', 'error', 'mode', 'other', 'port', 'profile', 'since', 'state', 'subscription', 'system_proxy', 'tun', 'twin_paused']);
  assert.equal(status.proxy.other, 'env');
  assert.equal(typeof status.proxy.available, 'boolean');
  assert.match(status.proxy.since, /^\d{4}-\d\d-\d\dT/);
  const text = JSON.stringify(status);
  assert.ok(!text.includes(SECRET_PASSWORD));
  assert.ok(!text.includes(h.dir), 'no path');
  assert.ok(!/secret/i.test(JSON.stringify(status.proxy)));
  assert.ok(!/https?:\/\/|socks5/i.test(JSON.stringify(status.proxy)), 'no proxy address');
  for (const kind of [null, 'env', 'local_app', 'system']) { h.other.value = kind; assert.equal(h.core.status().proxy.other, kind); }
  // the older fields stay for the phone
  for (const key of ['enabled', 'serves_apps', 'supported', 'has_profile', 'core', 'twin', 'phone_vpn_on', 'error', 'nodes', 'files', 'host_proxy']) assert.ok(key in status, key);
});

test('the routes: GET and PUT of the page and of the app give the status with `proxy`; { proxy_enabled } and { enabled } alone or together', async () => {
  const h = harness();
  const calls = [];
  const service = { setEngineCore: (login, on) => { if (typeof on !== 'boolean') throw Object.assign(new Error('enabled must be true or false'), { name: 'VpnError' }); calls.push([login, on]); } };
  const { VpnError } = require('../services/vpn');
  service.setEngineCore = (login, on) => { if (typeof on !== 'boolean') throw new VpnError('VPN_ENGINE_CORE_INVALID', 'enabled must be true or false'); calls.push([login, on]); };
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: 'me' } }; next(); });
  const requireAuth = (req, res, next) => next();
  app.use('/api/vpn/engine-core', createVpnPageEngineCoreRouter({ core: h.core, service, requireAuth }));
  app.use('/api/android-app/vpn-engine-core', createVpnEngineCoreRouter({ core: h.core, service, requireAuth }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, body, headers = { 'X-Requested-With': 'XMLHttpRequest' }) => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  try {
    for (const route of ['/api/vpn/engine-core', '/api/android-app/vpn-engine-core']) {
      const got = await call('GET', route, null, {});
      assert.equal(got.status, 200, route);
      assert.equal(got.body.proxy.state, 'off');
      assert.equal(got.body.proxy.available, true);
    }
    assert.equal((await call('PUT', '/api/vpn/engine-core', { proxy_enabled: true }, {})).status, 403, 'a write needs X-Requested-With');
    const on = await call('PUT', '/api/vpn/engine-core', { proxy_enabled: true });
    assert.equal(on.status, 200);
    assert.equal(on.body.proxy.enabled, true);
    assert.equal(on.body.proxy.state, 'starting');
    assert.deepEqual(calls, [], 'the twin\'s switch is not touched by { proxy_enabled } alone');
    const both = await call('POST', '/api/vpn/engine-core', { enabled: false, proxy_enabled: false });
    assert.equal(both.body.proxy.enabled, false);
    assert.equal(both.body.enabled, h.world.twinEnabled);
    assert.deepEqual(calls, [['me', false]]);
    const twin = await call('PUT', '/api/android-app/vpn-engine-core', { enabled: true });
    assert.equal(twin.status, 200, 'the app\'s call as before');
    assert.deepEqual(calls.at(-1), ['me', true]);
    assert.equal(h.proxySetting.read().enabled, false, 'and it leaves the proxy alone');
    assert.equal((await call('PUT', '/api/vpn/engine-core', { proxy_enabled: 'yes' })).body.error, 'VPN_PROXY_INVALID');
    assert.equal((await call('PUT', '/api/vpn/engine-core', {})).body.error, 'VPN_ENGINE_CORE_INVALID', 'neither switch: refused as before');
    h.world.serves = false;
    const nonMain = await call('PUT', '/api/vpn/engine-core', { proxy_enabled: true });
    assert.equal(nonMain.status, 200, 'a non-main engine can switch the proxy on');
    assert.equal(nonMain.body.proxy.available, true);
    await call('PUT', '/api/vpn/engine-core', { proxy_enabled: false });
  } finally { await new Promise(resolve => server.close(resolve)); }
});
