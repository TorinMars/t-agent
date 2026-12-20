// The VPN core on the main engine (docs/design/vpn-engine-core.md): the pin of the mihomo program, its download (resume, the checksums, a system without
// an asset), the twin's config derived from the profile (no inbound, the controller and its secret, the same removed keys as the app's VpnConfig.kt),
// the lifecycle with a fake clock and a fake process (a phone's VPN on and off, a crash and its pause, the server's exit, a twin left by an earlier
// run), the node tests and the push rule, and the routes. Made-up profiles and temporary folders only; nothing here starts a real core (that is
// test/vpn-core-real.test.js, opt-in).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const express = require('express');
const Database = require('better-sqlite3');
const YAML = require('yaml');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-core-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { twinConfig, readProfile, testedGroups, DROPPED } = require('../services/vpn-core-config');
const { createCoreBinary, downloadCore, assetFor, readPin } = require('../services/vpn-core-binary');
const { createVpnCore, decidePush, LIMITS } = require('../services/vpn-core');
const { createVpnEngineCoreRouter, createVpnNodesRouter, createVpnInUseRouter, createVpnNodeFailedRouter, createVpnTestNowRouter } = require('../routes/vpn-engine-core');
const { createAndroidNoticesRouter } = require('../routes/android-notices');
const { createPhoneAppsMainOnly } = require('../middleware/phone-apps-main-only');
const { createVpn } = require('../services/vpn');
const events = require('../services/engine-events');

const SECRET_PASSWORD = 'hunter2-node-secret';
const PROFILE = [
  'port: 7890',
  'socks-port: 7891',
  'mixed-port: 7892',
  'redir-port: 7893',
  'tproxy-port: 7894',
  'allow-lan: true',
  'bind-address: "*"',
  'external-controller: 0.0.0.0:9090',
  'external-controller-unix: mihomo.sock',
  'external-ui: ui',
  'secret: "profile-secret"',
  'authentication: ["user:pass"]',
  'interface-name: en0',
  'mode: global',
  'log-level: debug',
  'keep-alive-interval: 15',
  'ntp: { enable: true, write-to-system: true, server: time.apple.com }',
  'tun: { enable: true, stack: system }',
  'listeners: [{ name: in, type: socks, port: 1080 }]',
  'tunnels: [{ network: [tcp], address: 127.0.0.1:6553, target: 1.1.1.1:53, proxy: Auto }]',
  'dns: { enable: false, listen: 0.0.0.0:53, nameserver: [] }',
  'geo-auto-update: true',
  'proxies:',
  `  - { name: "HK 01", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: "${SECRET_PASSWORD}" }`,
  `  - { name: "JP 01", type: ss, server: 1.2.3.5, port: 8388, cipher: aes-128-gcm, password: "${SECRET_PASSWORD}" }`,
  'proxy-providers:',
  '  more: { type: http, url: "http://127.0.0.1:1/nodes", path: ./providers/more.yaml, health-check: { enable: true, url: "http://hc.example/204", interval: 600 } }',
  'proxy-groups:',
  '  - { name: Proxy, type: select, proxies: [Auto, "HK 01", "JP 01"] }',
  '  - { name: Auto, type: url-test, proxies: ["HK 01", "JP 01"], url: "http://test.example/204", interval: 30, tolerance: 50 }',
  '  - { name: Backup, type: fallback, proxies: ["JP 01", "HK 01"], timeout: 2000 }',
  '  - { name: Pool, type: load-balance, proxies: ["HK 01", "JP 01"] }',
  '  - { name: More, type: url-test, use: [more] }',
  'rules:',
  '  - MATCH,Proxy',
  '',
].join('\n');

// ---- The pin ----

test('the pin: the version is the one of the phone\'s core, every asset has its checksums, and only the systems mihomo is pinned for are supported', () => {
  const pin = readPin();
  const goMod = fs.readFileSync(path.join(__dirname, '..', 'apps', 'android', 'core', 'go.mod'), 'utf8');
  const phone = /github\.com\/metacubex\/mihomo v(\d+\.\d+\.\d+)/.exec(goMod);
  assert.ok(phone, 'go.mod names mihomo');
  assert.equal(pin.version, phone[1], 'scripts/vpn-core.json pins the same mihomo as apps/android/core/go.mod');
  assert.equal(pin.tag, `v${pin.version}`);
  assert.equal(pin.license, 'GPL-3.0');
  assert.ok(pin.download.startsWith(`https://github.com/MetaCubeX/mihomo/releases/download/v${pin.version}/`));
  assert.deepEqual(Object.keys(pin.assets).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']);
  for (const [system, asset] of Object.entries(pin.assets)) {
    assert.ok(asset.file.endsWith(`-v${pin.version}.gz`) && asset.file.startsWith('mihomo-'), system);
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.match(asset.binary_sha256, /^[0-9a-f]{64}$/);
    assert.ok(asset.size > 1e6 && asset.binary_size > asset.size, system);
    assert.ok(assetFor(pin, ...system.split('-')), system);
  }
  assert.equal(assetFor(pin, 'win32', 'x64'), null, 'Windows is not supported');
  assert.equal(assetFor(pin, 'linux', 'ia32'), null);
  const status = createCoreBinary({ dir: root, pin, platform: 'win32', arch: 'x64' }).status();
  assert.equal(status.state, 'unsupported');
  assert.equal(createCoreBinary({ dir: root, pin, platform: 'win32', arch: 'x64' }).ensure(), null, 'nothing is downloaded on a system without an asset');
  // Nothing of mihomo is in the repository.
  const tracked = require('node:child_process').execFileSync('git', ['ls-files'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.ok(!/(^|\/)mihomo-[^/]*$/m.test(tracked), 'no mihomo program is committed');
});

// ---- The download ----

// A made-up "program", its .gz and a pin for them.
function fakeAsset(bytes = crypto.randomBytes(200_000)) {
  const gz = zlib.gzipSync(bytes);
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  return {
    bytes, gz,
    asset: { file: 'mihomo-test.gz', size: gz.length, sha256: sha(gz), binary_size: bytes.length, binary_sha256: sha(bytes) },
  };
}
// A fake GitHub: answers ranges; `cutAt` breaks the first answer off after that many bytes. A break that comes while the download is still opening and
// filling its part file loses what had not reached the disk (as a real reset does), so with `onDisk` (how many bytes of this download are on the disk)
// the connection is broken only after the first `cutAt` bytes are there: the test waits for that state instead of racing the file system.
function fakeGithub(body, { cutAt = null, ignoreRange = false, status = null, onDisk = null } = {}) {
  const calls = [];
  const request = async (url, { headers = {} } = {}) => {
    calls.push({ url, headers });
    if (status) { const stream = new PassThrough(); stream.end(); return { status, headers: {}, body: stream }; }
    const range = /^bytes=(\d+)-$/.exec(headers.Range || '');
    const start = range && !ignoreRange ? Number(range[1]) : 0;
    const stream = new PassThrough();
    const slice = body.subarray(start);
    if (cutAt !== null && calls.length === 1) {
      stream.write(slice.subarray(0, cutAt));
      const reset = () => stream.destroy(new Error('connection reset'));
      const waitForDisk = () => (onDisk() >= cutAt ? reset() : setTimeout(waitForDisk, 1));
      if (onDisk) waitForDisk(); else setImmediate(reset);
    } else stream.end(slice);
    return { status: start ? 206 : 200, headers: { etag: '"v1"', ...(start ? { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` } : { 'content-length': String(body.length) }) }, body: stream };
  };
  return { request, calls };
}

test('the download: resumed after a break, checked by both hashes, installed 0755; a mismatch or a refusal installs nothing', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'dl-'));
  const { bytes, gz, asset } = fakeAsset();
  const target = path.join(dir, 'mihomo-test');
  const partFile = path.join(dir, `${asset.file}.part`);
  const github = fakeGithub(gz, { cutAt: 50_000, onDisk: () => { try { return fs.statSync(partFile).size; } catch { return 0; } } });
  await assert.rejects(downloadCore({ url: 'https://github.com/x/y', asset, dir, target, request: github.request }), { code: 'VPN_CORE_FETCH_FAILED' });
  assert.equal(fs.statSync(partFile).size, 50_000, 'what came is kept');
  assert.ok(!fs.existsSync(target));
  await downloadCore({ url: 'https://github.com/x/y', asset, dir, target, request: github.request });
  assert.equal(github.calls[1].headers.Range, 'bytes=50000-', 'the second attempt asks for the rest');
  assert.equal(github.calls[1].headers['If-Range'], '"v1"');
  assert.deepEqual(fs.readFileSync(target), bytes);
  assert.equal(fs.statSync(target).mode & 0o777, 0o755);
  assert.ok(!fs.existsSync(path.join(dir, `${asset.file}.part`)), 'the part is gone');

  // A .gz that is not the pinned one: refused, the part dropped, nothing installed.
  const other = path.join(dir, 'other');
  const wrong = fakeAsset();
  await assert.rejects(downloadCore({ url: 'https://github.com/x/y', asset: { ...asset, file: 'b.gz' }, dir, target: other, request: fakeGithub(wrong.gz).request }));
  assert.ok(!fs.existsSync(other));
  // The right .gz whose program differs from the pin: refused too.
  await assert.rejects(downloadCore({ url: 'https://github.com/x/y', asset: { ...asset, file: 'c.gz', binary_sha256: '0'.repeat(64) }, dir, target: other, request: fakeGithub(gz).request }), { code: 'VPN_CORE_HASH' });
  assert.ok(!fs.existsSync(other) && !fs.existsSync(`${other}.tmp`));
  await assert.rejects(downloadCore({ url: 'https://github.com/x/y', asset: { ...asset, file: 'd.gz' }, dir, target: other, request: fakeGithub(gz, { status: 404 }).request }), { code: 'VPN_CORE_NOT_FOUND' });
});

test('the program: downloaded on demand, its failure in the status and tried again after a growing pause', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'bin-'));
  const { gz, asset } = fakeAsset();
  const pin = { version: '1.19.34', download: 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/', assets: { 'linux-x64': asset } };
  let clock = 1_000_000;
  const retries = [];
  let fail = true;
  const request = async (...args) => (fail ? fakeGithub(gz, { status: 500 }) : fakeGithub(gz)).request(...args);
  const binary = createCoreBinary({ dir, pin, platform: 'linux', arch: 'x64', request, now: () => clock, later: (fn, ms) => { retries.push({ fn, ms }); return () => {}; } });
  assert.equal(binary.status().state, 'missing');
  assert.equal(await binary.ensure(), false);
  assert.equal(binary.status().state, 'failed');
  assert.match(binary.status().error, /status 500/);
  assert.equal(retries[0].ms, 60_000);
  assert.equal(binary.ensure(), null, 'asking again within the pause does nothing');
  clock += 60_000;
  assert.equal(await binary.ensure(), false);
  assert.equal(retries[1].ms, 120_000, 'the pause grows');
  fail = false;
  assert.equal(await binary.ensure({ due: true }), true);
  assert.equal(binary.status().state, 'ready');
  assert.equal(await binary.ready(), true);
});

// ---- The config ----

test('the twin\'s config: no inbound and no other way in, the controller on 127.0.0.1 with the secret, the profile\'s nodes, providers and rules unchanged', () => {
  const secret = 'a'.repeat(64);
  const doc = YAML.parse(twinConfig(PROFILE, { port: 41234, secret }));
  for (const key of ['port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port', 'listeners', 'tunnels', 'tun', 'authentication', 'bind-address', 'external-controller-unix', 'external-ui', 'interface-name', 'keep-alive-interval']) {
    assert.equal(doc[key], undefined, key);
  }
  assert.equal(doc['allow-lan'], false);
  assert.equal(doc['external-controller'], '127.0.0.1:41234');
  assert.equal(doc.secret, secret);
  assert.equal(doc['find-process-mode'], 'off');
  assert.equal(doc['log-level'], 'warning');
  assert.equal(doc['disable-keep-alive'], true);
  assert.equal(doc.mode, 'rule');
  assert.equal(doc.profile['store-selected'], false);
  assert.equal(doc.ntp['write-to-system'], false, 'never the engine\'s clock');
  assert.equal(doc.dns.enable, true);
  assert.equal(doc.dns.listen, undefined, 'no DNS listener');
  assert.deepEqual(doc.dns.nameserver, ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'], 'an empty nameserver list is completed like the phone does');
  assert.equal(doc['geo-auto-update'], true, 'the geo settings stay as the profile says');
  assert.equal(doc.proxies.length, 2);
  assert.equal(doc.proxies[0].password, SECRET_PASSWORD);
  assert.deepEqual(doc['proxy-providers'], readProfile(PROFILE)['proxy-providers']);
  assert.deepEqual(doc['proxy-groups'], readProfile(PROFILE)['proxy-groups']);
  assert.deepEqual(doc.rules, ['MATCH,Proxy']);
  assert.throws(() => twinConfig('a: 1', { port: 1, secret }), { code: 'VPN_CORE_BAD_PROFILE' });
  assert.throws(() => twinConfig(PROFILE, { port: 0, secret }), TypeError);
});

test('the removed keys are the same list as the app\'s VpnConfig.kt', () => {
  const kotlin = fs.readFileSync(path.join(__dirname, '..', 'apps', 'android', 'app', 'src', 'main', 'java', 'local', 'tagent', 'android', 'core', 'VpnConfig.kt'), 'utf8');
  const block = kotlin.slice(kotlin.indexOf('private val DROPPED = listOf('), kotlin.indexOf(')', kotlin.indexOf('private val DROPPED = listOf(') + 30));
  const names = [...block.matchAll(/"([a-z0-9-]+)"/g)].map(match => match[1]);
  assert.deepEqual(names.slice().sort(), DROPPED.slice().sort());
});

test('the tested groups: url-test and fallback with their address, interval (300 s unset, at least 60 s) and timeout; load-balance is left to the phone', () => {
  const groups = testedGroups(readProfile(PROFILE));
  assert.deepEqual(groups, [
    { name: 'Auto', type: 'url-test', url: 'http://test.example/204', interval: 60, timeout: 5000, tolerance: 50 },
    { name: 'Backup', type: 'fallback', url: 'https://www.gstatic.com/generate_204', interval: 300, timeout: 2000, tolerance: 0 },
    { name: 'More', type: 'url-test', url: 'http://hc.example/204', interval: 300, timeout: 5000, tolerance: 0 },
  ]);
});

// ---- The push rule ----

test('the push: only a changed choice, at most every 10 minutes, unless the node sent before is dead now', () => {
  const at = 1_000_000;
  assert.deepEqual(decidePush({ current: { Auto: 'HK' }, sent: null, alive: {}, now: at }), { push: true, reason: 'first' });
  const sent = { groups: { Auto: 'HK' }, at };
  assert.equal(decidePush({ current: { Auto: 'HK' }, sent, alive: { Auto: ['HK'] }, now: at + 60_000 }).push, false, 'a test round with the same choice pushes nothing');
  assert.equal(decidePush({ current: { Auto: 'HK' }, sent, alive: {}, now: at + 86_400_000 }).push, false, 'nothing changed: nothing, however long');
  assert.deepEqual(decidePush({ current: { Auto: 'JP' }, sent, alive: { Auto: ['HK', 'JP'] }, now: at + 60_000 }), { push: false, reason: 'too soon' });
  assert.deepEqual(decidePush({ current: { Auto: 'JP' }, sent, alive: { Auto: ['JP'] }, now: at + 60_000 }), { push: true, reason: 'dead' });
  assert.deepEqual(decidePush({ current: { Auto: 'JP' }, sent, alive: { Auto: ['HK', 'JP'] }, now: at + LIMITS.pushGapMs }), { push: true, reason: 'changed' });
  assert.equal(decidePush({ current: {}, sent, alive: {}, now: at + LIMITS.pushGapMs }).push, true, 'a group that left is a change');
});

// ---- The lifecycle ----

// A fake mihomo: a process that answers the controller as the script says.
function harness({ enabled = true, serves = true, supported = true, profile = { text: PROFILE, sha256: 'p1' } } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'core-'));
  const clock = { now: Date.parse('2026-12-10T10:00:00Z') };
  const spawned = [];
  const emitted = [];
  const killed = [];
  const logs = [];
  const laters = [];
  const noted = [];
  const world = {
    enabled, serves, profile, version: true, calls: [], nodeDelay: { 'HK 01': 100, 'JP 01': 120 },
    proxies: {
      'HK 01': { type: 'Shadowsocks' }, 'JP 01': { type: 'Shadowsocks' }, COMPATIBLE: { type: 'Compatible' },
      Proxy: { type: 'Selector', all: ['Auto', 'HK 01', 'JP 01'] },
      Auto: { type: 'URLTest', all: ['HK 01', 'JP 01'], now: 'JP 01' }, // mihomo's own `now` is not read
      Backup: { type: 'Fallback', all: ['JP 01', 'HK 01'] },
      More: { type: 'URLTest', all: ['COMPATIBLE', 'HK 01'] },
    },
  };
  const spawn = (binaryPath, args, options) => {
    const child = new EventEmitter();
    child.pid = 40000 + spawned.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = [];
    child.kill = signal => { child.killed.push(signal); setImmediate(() => child.emit('exit', null, signal)); return true; };
    spawned.push({ binaryPath, args, options, child, config: fs.readFileSync(args[3], 'utf8'), mode: fs.statSync(args[3]).mode & 0o777 });
    return child;
  };
  const controller = async (run, method, urlPath, options = {}) => {
    world.calls.push(`${method} ${urlPath}`);
    if (method === 'PUT' && urlPath.startsWith('/configs')) { world.reloads = (world.reloads || []).concat([options.body]); return world.reloadAnswer === undefined ? { status: 204, json: null } : world.reloadAnswer; }
    if (urlPath === '/version') return world.version ? { status: 200, json: { version: 'v1.19.34' } } : null;
    if (urlPath === '/proxies') return world.proxies ? { status: 200, json: { proxies: world.proxies } } : { status: 404, json: null };
    const nodeDelay = /^\/proxies\/([^/?]+)\/delay\?/.exec(urlPath);
    if (nodeDelay) {
      const delay = world.nodeDelay[decodeURIComponent(nodeDelay[1])];
      return delay ? { status: 200, json: { delay } } : { status: 504, json: { message: 'Timeout' } };
    }
    return { status: 404, json: null };
  };
  const binary = { supported, path: path.join(dir, 'mihomo-1.19.34'), ready: async () => true, ensure: () => null, status: () => ({ state: supported ? 'ready' : 'unsupported', version: '1.19.34' }) };
  const log = { warn: message => logs.push(String(message)), log: message => logs.push(String(message)), error: message => logs.push(String(message)) };
  const core = createVpnCore({
    dir, binary,
    profile: () => world.profile,
    owner: () => 'me',
    enabled: () => world.enabled,
    servesApps: () => world.serves,
    emit: (topic, options) => emitted.push({ topic, ...options }),
    now: () => clock.now,
    timers: { setInterval: () => ({}), clearInterval: () => {} },
    spawn, controller,
    freePort: async () => 45678,
    commandOf: pid => world.commands && world.commands[pid],
    kill: (pid, signal) => killed.push([pid, signal]),
    log,
    vpnLog: { engine: (kind, fields) => noted.push({ kind, ...fields }) },
    kick: () => {},
    later: (fn, ms) => { const timer = { fn, ms, done: false }; laters.push(timer); return timer; },
  });
  const advance = ms => { clock.now += ms; };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const runLaters = () => { for (const timer of laters.splice(0)) timer.fn(); };
  return { core, dir, clock, advance, spawned, emitted, killed, logs, world, settle, laters, runLaters, noted };
}

test('the lifecycle: the twin runs all the time (no phone needed), its tests push the choice once, a phone only counts in the status', async () => {
  const h = harness();
  await h.core.tick();
  assert.equal(h.spawned.length, 1, 'no phone needed: the twin starts by itself');
  const run = h.spawned[0];
  assert.deepEqual(run.args.slice(0, 2), ['-d', path.join(h.dir, 'home')]);
  assert.equal(run.mode, 0o600, 'the config holds node credentials: 0600');
  assert.ok(run.config.includes('127.0.0.1:45678'));
  assert.deepEqual(Object.keys(run.options.env).sort(), ['HOME', 'PATH'], 'a clean environment: no CLASH_* override of the engine reaches it');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.dir, 'twin.pid'), 'utf8')), { pid: 40000, binary: path.join(h.dir, 'mihomo-1.19.34') });
  assert.equal(h.core.status().twin, 'starting');
  assert.equal(h.core.status().phone_vpn_on, false);

  await h.core.tick(); // ready: the first node round starts
  await h.core.nodesIdle();
  assert.equal(h.core.status().twin, 'running');
  assert.deepEqual(h.world.calls.filter(call => call.startsWith('GET /group/')), [], 'the groups are not tested on their own: every member that is a node is tested by the round');
  assert.deepEqual(h.emitted, [{ topic: 'vpn-nodes', owner: 'me', data: { groups: { Auto: 'HK 01', Backup: 'JP 01', More: 'HK 01' }, dead: [], at: '2026-12-10T10:00:00.000Z' } }],
    'url-test: the lowest delay (mihomo\'s `now` of JP 01 is not read), fallback: the first alive in order, the built-in COMPATIBLE is never picked for url-test');
  assert.deepEqual(h.core.nodes().groups, { Auto: 'HK 01', Backup: 'JP 01', More: 'HK 01' });
  assert.deepEqual(h.core.pollInfo(), { testing: true, tested_ago_s: 0, round_s: 60, twin_started_s: 0, profile_quiet_s: null });

  // The next tick within the round tests nothing.
  const before = h.world.calls.length;
  h.advance(15_000);
  await h.core.tick();
  await h.core.nodesIdle();
  assert.equal(h.world.calls.length, before, 'no node is due');
  assert.equal(h.core.pollInfo().tested_ago_s, 15, 'the age grows between rounds');
  assert.equal(h.core.pollInfo().twin_started_s, 15);

  // Another node gets faster than the one chosen: nothing moves (not by 50 ms and 30 %).
  h.world.nodeDelay['JP 01'] = 60;
  h.advance(45_000);
  await h.core.tick();
  await h.core.nodesIdle();
  assert.equal(h.core.nodes().groups.Auto, 'HK 01');
  assert.equal(h.emitted.length, 1, 'the same choice again pushes nothing');
  assert.equal(h.core.pollInfo().tested_ago_s, 0, 'the age is the last finished round');

  // The node sent before dies (two failed tests): the choice moves to the other one and is pushed at once.
  h.world.nodeDelay['HK 01'] = 0;
  h.advance(60_000);
  await h.core.tick();
  await h.core.nodesIdle(); // the first failure keeps the old state
  assert.equal(h.emitted.length, 1);
  h.advance(10_000);
  h.runLaters();
  await h.core.tick();
  await h.core.nodesIdle();
  assert.equal(h.emitted.length, 2);
  assert.equal(h.emitted[1].data.groups.Auto, 'JP 01');
  assert.deepEqual(h.emitted[1].data.dead, ['HK 01']);
  assert.equal(h.core.pollInfo().testing, true);
  assert.equal(h.core.pollInfo().tested_ago_s, 0);

  // A phone's VPN is only noted; hours without a phone stop nothing.
  h.core.phoneVpn();
  assert.equal(h.core.status().phone_vpn_on, true);
  h.advance(11 * 60_000);
  assert.equal(h.core.status().phone_vpn_on, false);
  h.advance(3 * 60 * 60_000);
  await h.core.tick();
  assert.ok(h.core.state.run, 'the twin still runs');
  assert.deepEqual(run.child.killed, []);
  h.core.stop();
  assert.deepEqual(run.child.killed, ['SIGTERM']);
  assert.ok(!fs.existsSync(path.join(h.dir, 'home', 'twin.yaml')), 'the config is removed with the twin');
  assert.ok(!fs.existsSync(path.join(h.dir, 'twin.pid')));
  await h.settle();
});

test('the lifecycle: off, not the main engine, no profile or an unsupported system start nothing; turning it off stops a running twin', async () => {
  for (const options of [{ enabled: false }, { serves: false }, { profile: null }, { supported: false }]) {
    const h = harness(options);
    h.core.phoneVpn();
    await h.core.tick();
    assert.equal(h.spawned.length, 0, JSON.stringify(options));
    assert.equal(h.core.nodes().testing, false);
  }
  const h = harness();
  h.core.phoneVpn();
  await h.core.tick();
  h.world.enabled = false;
  await h.core.tick();
  assert.equal(h.core.state.run, null);
  assert.deepEqual(h.spawned[0].child.killed, ['SIGTERM']);
  await h.settle();
});

test('the lifecycle: a crash is restarted after a growing pause, a new profile restarts the twin, the server\'s exit kills it', async () => {
  const h = harness();
  h.core.phoneVpn();
  await h.core.tick();
  h.spawned[0].child.stderr.write('level=error msg="something broke"\n');
  await h.settle();
  h.spawned[0].child.emit('exit', 1, null);
  assert.equal(h.core.state.run, null);
  assert.match(h.core.status().error, /The core stopped \(code 1\): level=error msg="something broke"/);
  await h.core.tick();
  assert.equal(h.spawned.length, 1, 'not again at once');
  h.advance(5_000);
  h.core.phoneVpn();
  await h.core.tick();
  assert.equal(h.spawned.length, 2, 'again after 5 s');
  h.spawned[1].child.emit('exit', 1, null);
  h.advance(5_000);
  await h.core.tick();
  assert.equal(h.spawned.length, 2, 'the second pause is longer');
  h.advance(5_000);
  await h.core.tick();
  assert.equal(h.spawned.length, 3);

  await h.core.tick(); // ready
  h.world.profile = { text: PROFILE.replace('interval: 30', 'interval: 90'), sha256: 'p2' };
  await h.core.tick();
  assert.deepEqual(h.spawned[2].child.killed, ['SIGTERM'], 'a new profile stops the twin ...');
  await h.settle();
  await h.core.tick();
  assert.equal(h.spawned.length, 4, '... and starts it with the new one');

  h.core.shutdownSync();
  assert.deepEqual(h.spawned[3].child.killed, ['SIGKILL']);
  assert.ok(!fs.existsSync(path.join(h.dir, 'home', 'twin.yaml')));
  await h.settle();
});

test('the lifecycle: a profile whose text changed but not its content key (a comment, dns) keeps the twin; another key restarts it', async () => {
  const h = harness({ profile: { text: PROFILE, sha256: 'p1', content_key: 'k1' } });
  h.core.phoneVpn();
  await h.core.tick();
  assert.equal(h.spawned.length, 1);
  await h.core.tick(); // ready
  h.world.profile = { text: `# usage: 2 GB\n${PROFILE}`, sha256: 'p2', content_key: 'k1' };
  await h.core.tick();
  await h.settle();
  await h.core.tick();
  assert.deepEqual(h.spawned[0].child.killed, [], 'the same content key: the twin keeps running');
  assert.equal(h.spawned.length, 1);
  h.world.profile = { text: PROFILE.replace('interval: 30', 'interval: 90'), sha256: 'p3', content_key: 'k2' };
  await h.core.tick();
  assert.deepEqual(h.spawned[0].child.killed, ['SIGTERM'], 'another content key: stopped ...');
  await h.settle();
  await h.core.tick();
  assert.equal(h.spawned.length, 2, '... and started with the newest text');
  assert.match(h.spawned[1].config, /interval: 90/);
  h.core.shutdownSync();
  await h.settle();
});

test('the lifecycle: a quiet change of the profile is taken by a reload in place (no restart, the node states stay); a refused reload falls back to the restart', async () => {
  const h = harness({ profile: { text: PROFILE, sha256: 'p1', content_key: 'k1' } });
  h.core.phoneVpn();
  await h.core.tick();
  await h.core.tick(); // ready
  const run = h.core.state.run;
  assert.equal(h.spawned.length, 1);
  const moved = PROFILE.replace('server: 1.2.3.4', 'server: 1.2.3.9');
  h.world.profile = { text: moved, sha256: 'p2', content_key: 'k2', quiet: true, quiet_since: h.clock.now };
  await h.core.tick();
  assert.equal(h.spawned.length, 1, 'no new process');
  assert.deepEqual(h.spawned[0].child.killed, [], 'the twin is not stopped');
  assert.equal(h.core.state.run, run, 'the same run');
  assert.deepEqual(h.world.calls.filter(call => call.startsWith('PUT')), ['PUT /configs?force=false']);
  const body = h.world.reloads[0];
  assert.equal(body.path, run.configPath);
  assert.ok(fs.readFileSync(run.configPath, 'utf8').includes('1.2.3.9'), 'the config file holds the new servers');
  assert.equal(run.sha, 'k2');
  assert.equal(h.core.pollInfo().profile_quiet_s, 0, 'the age of the unsent quiet change is in the poll');
  h.advance(7 * 3600_000);
  assert.equal(h.core.pollInfo().profile_quiet_s, 7 * 3600);
  await h.core.tick();
  assert.equal(h.world.calls.filter(call => call.startsWith('PUT')).length, 1, 'the same key is not loaded again');

  // The controller refuses the reload: the restart of today.
  h.world.reloadAnswer = { status: 400, json: { message: 'bad' } };
  h.world.profile = { text: moved.replace('server: 1.2.3.5', 'server: 1.2.3.8'), sha256: 'p3', content_key: 'k3', quiet: true, quiet_since: h.clock.now };
  await h.core.tick();
  assert.deepEqual(h.spawned[0].child.killed, ['SIGTERM'], 'a refused reload ends in the restart');
  await h.settle();
  await h.core.tick();
  assert.equal(h.spawned.length, 2);
  assert.ok(h.spawned[1].config.includes('1.2.3.8'));

  // A change that is not quiet is a restart, never a reload.
  await h.core.tick(); // ready
  h.world.reloadAnswer = undefined;
  const before = h.world.calls.filter(call => call.startsWith('PUT')).length;
  h.world.profile = { text: PROFILE.replace('interval: 30', 'interval: 90'), sha256: 'p4', content_key: 'k4', quiet: false, quiet_since: null };
  await h.core.tick();
  assert.deepEqual(h.spawned[1].child.killed, ['SIGTERM']);
  assert.equal(h.world.calls.filter(call => call.startsWith('PUT')).length, before, 'no reload for a normal change');
  assert.equal(h.core.pollInfo().profile_quiet_s, null);
  const twinLines = h.noted.filter(line => line.kind === 'twin').map(line => `${line.event}${line.ok === undefined ? '' : `:${line.ok}`}${line.fallback ? ':fallback' : ''}`);
  assert.deepEqual(twinLines.filter(line => line.startsWith('reload')), ['reload:true', 'reload:false:fallback'], 'the log tells the reload and the fallback');
  h.core.shutdownSync();
  await h.settle();
});

test('the lifecycle: a twin left by an earlier run is killed when its command is our program, and only then', () => {
  const h = harness();
  const binaryPath = path.join(h.dir, 'mihomo-1.19.34');
  fs.writeFileSync(path.join(h.dir, 'twin.pid'), JSON.stringify({ pid: 777, binary: binaryPath }));
  fs.mkdirSync(path.join(h.dir, 'home'), { recursive: true });
  fs.writeFileSync(path.join(h.dir, 'home', 'twin.yaml'), 'secret stuff');
  h.world.commands = { 777: `${binaryPath} -d ${h.dir}/home -f ${h.dir}/home/twin.yaml` };
  h.core.start();
  assert.deepEqual(h.killed, [[777, 'SIGKILL']]);
  assert.ok(!fs.existsSync(path.join(h.dir, 'twin.pid')));
  assert.ok(!fs.existsSync(path.join(h.dir, 'home', 'twin.yaml')));
  h.core.stop();

  const other = harness();
  fs.writeFileSync(path.join(other.dir, 'twin.pid'), JSON.stringify({ pid: 778, binary: path.join(other.dir, 'mihomo-1.19.34') }));
  other.world.commands = { 778: '/usr/bin/vim notes.txt' }; // the pid was reused by another program
  other.core.start();
  assert.deepEqual(other.killed, [], 'another program with the same pid is left alone');
  other.core.stop();
});

test('the lifecycle: a foreign mihomo (a proxy app of the person) is never killed, also when a stale pid file holds its pid', () => {
  const foreign = '/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo -d /Users/someone/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev';
  const cases = [
    // [what the pid file says, the command of that pid, why it is left alone]
    [p => ({ pid: 900, binary: path.join(p.dir, 'mihomo-1.19.34') }), () => foreign, 'another program and another folder'],
    [() => ({ pid: 901, binary: '/usr/local/bin/mihomo' }), () => '/usr/local/bin/mihomo -d /etc/mihomo', 'a pid file naming a program outside our folder'],
    [() => ({ pid: 902, binary: '/usr/local/bin/mihomo' }), p => `/usr/local/bin/mihomo -d ${p.dir}/home -f ${p.dir}/home/twin.yaml`, 'a program outside our folder, even with our folder'],
    [p => ({ pid: 903, binary: path.join(p.dir, 'mihomo-1.19.34') }), p => `${path.join(p.dir, 'mihomo-1.19.34')} -d /Users/someone/.config/mihomo -f /Users/someone/.config/mihomo/config.yaml`, 'our program with another folder'],
    [p => ({ pid: 904, binary: path.join(p.dir, 'mihomo-1.19.34') }), p => `mihomo -d ${p.dir}/home -f ${p.dir}/home/twin.yaml`, 'only the name mihomo'],
    [p => ({ pid: 905, binary: path.join(p.dir, 'other-tool') }), p => `${path.join(p.dir, 'other-tool')} -d ${p.dir}/home -f ${p.dir}/home/twin.yaml`, 'a file in our folder that is not our program'],
  ];
  for (const [file, command, why] of cases) {
    const h = harness();
    const info = file(h);
    fs.writeFileSync(path.join(h.dir, 'twin.pid'), JSON.stringify(info));
    h.world.commands = { [info.pid]: command(h) };
    h.core.start();
    assert.deepEqual(h.killed, [], why);
    assert.ok(!fs.existsSync(path.join(h.dir, 'twin.pid')), `${why}: our stale pid file is removed`);
    h.core.stop();
  }
  // An earlier version of our program, with our folder: ours.
  const h = harness();
  const older = path.join(h.dir, 'mihomo-1.19.30');
  fs.writeFileSync(path.join(h.dir, 'twin.pid'), JSON.stringify({ pid: 906, binary: older }));
  h.world.commands = { 906: `${older} -d ${h.dir}/home -f ${h.dir}/home/twin.yaml` };
  h.core.start();
  assert.deepEqual(h.killed, [[906, 'SIGKILL']]);
  h.core.stop();
});

test('credentials never reach a log: a whole run with a profile whose nodes have passwords', async () => {
  const lines = [];
  const original = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const name of Object.keys(original)) console[name] = (...args) => lines.push(args.map(String).join(' '));
  try {
    const h = harness();
    h.core.phoneVpn();
    await h.core.tick();
    h.spawned[0].child.stdout.write('level=warning msg="test"\n');
    await h.core.tick();
    h.spawned[0].child.emit('exit', 2, null);
    h.advance(LIMITS.stopAfterMs);
    await h.core.tick();
    lines.push(...h.logs, JSON.stringify(h.core.status()), JSON.stringify(h.emitted));
    const secret = h.spawned[0].config.match(/secret: (\S+)/)[1];
    for (const line of lines) {
      assert.ok(!line.includes(SECRET_PASSWORD), `no node password: ${line}`);
      assert.ok(!line.includes(secret), 'the controller\'s secret is never logged');
    }
  } finally { Object.assign(console, original); }
});

// ---- The switch in the vpn setting ----

function makeVpn() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const changed = [];
  return { service: createVpn({ db, sessionSecret: 'session-secret', settingChanged: group => changed.push(group), owner: () => 'me', event: () => {}, log: { warn() {} } }), changed };
}

test('the switch: on by default, stored in the vpn setting only while off, carried by the settings sync', () => {
  const { service, changed } = makeVpn();
  assert.equal(service.engineCoreEnabled('me'), true);
  assert.equal(service.exportForSync('me'), null, 'the default writes nothing');
  assert.equal(service.setEngineCore('me', false), false);
  assert.deepEqual(changed, ['vpn']);
  assert.equal(service.engineCoreEnabled('me'), false);
  assert.deepEqual(service.exportForSync('me'), { subscription_url: '', apps: { mode: 'all', packages: [] }, engine_core: false });
  assert.throws(() => service.setEngineCore('me', 'yes'), { code: 'VPN_ENGINE_CORE_INVALID' });
  service.setEngineCore('me', true);
  assert.equal(service.exportForSync('me'), null);
  // A peer's value: without the field (an older engine) it is on; false turns it off; anything else is refused.
  service.importFromSync('me', { subscription_url: '', update_hours: 24, apps: { mode: 'all', packages: [] }, engine_core: false });
  assert.equal(service.engineCoreEnabled('me'), false);
  service.importFromSync('me', { subscription_url: '', update_hours: 24, apps: { mode: 'deny', packages: ['com.a.b'] } });
  assert.equal(service.engineCoreEnabled('me'), true);
  assert.throws(() => service.importFromSync('me', { subscription_url: '', engine_core: 'no' }), /INVALID_SYNC_VALUE/);
  assert.equal(service.cachedProfile('me'), null, 'no profile without a subscription');
});

// ---- The routes ----

async function listen(app) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}
const APP_AGENT = 'Mozilla/5.0 (Linux; Android 14) T-AgentAndroid/2.236.0';

test('the routes: the status, the switch (a write needs X-Requested-With), the nodes; the login and the main-engine gate apply', async () => {
  const h = harness();
  const { service } = makeVpn();
  let signedIn = true;
  let main = null;
  const app = express();
  app.use((req, res, next) => { req.session = signedIn ? { user: { login: 'me' } } : {}; next(); });
  app.use('/api/android-app', createPhoneAppsMainOnly({ mainEngine: () => ({ appsMain: () => main }), authenticated: req => Boolean(req.session.user) }));
  const requireAuth = (req, res, next) => (req.session.user ? next() : res.status(404).json({ error: 'NOT_FOUND' }));
  app.use('/api/android-app/vpn-engine-core', createVpnEngineCoreRouter({ core: h.core, service, requireAuth }));
  app.use('/api/android-app/vpn-nodes', createVpnNodesRouter({ core: h.core, requireAuth }));
  const server = await listen(app);
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${server.base}${route}`, { method, headers: { 'User-Agent': APP_AGENT, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  try {
    const status = await call('GET', '/api/android-app/vpn-engine-core');
    assert.equal(status.status, 200);
    assert.equal(status.body.enabled, true);
    assert.equal(status.body.core.state, 'ready');
    assert.equal(status.body.twin, 'off');
    assert.deepEqual((await call('GET', '/api/android-app/vpn-nodes')).body, { enabled: true, testing: true, groups: {}, at: null, tested_ago_s: null, round_s: 60, twin_started_s: null, profile_quiet_s: null, nodes: {}, nodes_at: null });
    assert.deepEqual(status.body.nodes.total, 0);
    assert.equal(status.body.nodes.at, null);
    assert.equal((await call('PUT', '/api/android-app/vpn-engine-core', { enabled: false })).status, 403, 'a write without X-Requested-With is refused');
    const off = await call('POST', '/api/android-app/vpn-engine-core', { enabled: false }, { 'X-Requested-With': 'XMLHttpRequest' });
    assert.equal(off.status, 200);
    assert.equal(service.engineCoreEnabled('me'), false);
    const bad = await call('PUT', '/api/android-app/vpn-engine-core', { enabled: 1 }, { 'X-Requested-With': 'XMLHttpRequest' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'VPN_ENGINE_CORE_INVALID');
    main = { instance_id: 'k01', name: 'K01', url: null };
    const refused = await call('GET', '/api/android-app/vpn-nodes');
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'APP_MAIN_ENGINE_ONLY');
    main = null;
    signedIn = false;
    assert.equal((await call('GET', '/api/android-app/vpn-engine-core')).status, 404, 'no login: the gate\'s 404');
    assert.equal((await call('GET', '/api/android-app/vpn-nodes')).status, 404);
  } finally { await server.close(); }
});

test('the in-use route: a list of node names (a write needs X-Requested-With, the login and the main-engine gate apply), kept 10 minutes', async () => {
  const h = harness();
  let signedIn = true;
  let main = null;
  const app = express();
  app.use((req, res, next) => { req.session = signedIn ? { user: { login: 'me' } } : {}; next(); });
  app.use('/api/android-app', createPhoneAppsMainOnly({ mainEngine: () => ({ appsMain: () => main }), authenticated: req => Boolean(req.session.user) }));
  const requireAuth = (req, res, next) => (req.session.user ? next() : res.status(404).json({ error: 'NOT_FOUND' }));
  app.use('/api/android-app/vpn-in-use', createVpnInUseRouter({ core: h.core, requireAuth }));
  const server = await listen(app);
  const post = async (body, headers = { 'X-Requested-With': 'XMLHttpRequest' }) => {
    const response = await fetch(`${server.base}/api/android-app/vpn-in-use`, { method: 'POST', headers: { 'User-Agent': APP_AGENT, 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return response.status;
  };
  try {
    assert.equal(h.core.inUseNames(), null);
    assert.equal(await post({ nodes: ['A', 'B'] }, {}), 403, 'no X-Requested-With');
    assert.equal(await post({ nodes: ['A', 'B'] }), 204);
    assert.deepEqual(h.core.inUseNames(), ['A', 'B']);
    assert.equal(await post({ nodes: ['C'], device: 'other' }), 204);
    assert.deepEqual(h.core.inUseNames().sort(), ['A', 'B', 'C'], 'another phone adds its own');
    assert.equal(await post({ nodes: ['Z'] }), 204);
    assert.deepEqual(h.core.inUseNames().sort(), ['C', 'Z'], 'the same phone replaces its list');
    assert.equal(await post({ nodes: 'A' }), 400);
    assert.equal(await post({}), 400);
    assert.equal(await post({ nodes: Array.from({ length: 65 }, (_, index) => `n${index}`) }), 400);
    assert.equal(await post({ nodes: ['x'.repeat(201)] }), 400);
    assert.equal(await post('{bad'), 400);
    assert.deepEqual(h.core.inUseNames().sort(), ['C', 'Z'], 'a refused list changes nothing');
    h.advance(10 * 60_000);
    assert.equal(h.core.inUseNames(), null, 'expired after 10 minutes');
    main = { instance_id: 'k01', name: 'K01', url: null };
    assert.equal(await post({ nodes: ['A'] }), 409);
    main = null;
    signedIn = false;
    assert.equal(await post({ nodes: ['A'] }), 404);
  } finally { await server.close(); }
});

test('the node-failed route: a node name (a write needs X-Requested-With, the login and the main-engine gate apply), 10 a minute per phone, the core tests the node', async () => {
  const seenNodes = [];
  const fake = { nodeFailed: async name => { seenNodes.push(name); return { known: true, alive: true }; } };
  const clock = { now: 1_000_000 };
  let signedIn = true;
  let main = null;
  const app = express();
  app.use((req, res, next) => { req.session = signedIn ? { user: { login: 'me' } } : {}; next(); });
  app.use('/api/android-app', createPhoneAppsMainOnly({ mainEngine: () => ({ appsMain: () => main }), authenticated: req => Boolean(req.session.user) }));
  const requireAuth = (req, res, next) => (req.session.user ? next() : res.status(404).json({ error: 'NOT_FOUND' }));
  app.use('/api/android-app/vpn-node-failed', createVpnNodeFailedRouter({ core: fake, requireAuth, now: () => clock.now }));
  const server = await listen(app);
  const post = async (body, headers = { 'X-Requested-With': 'XMLHttpRequest' }) => {
    const response = await fetch(`${server.base}/api/android-app/vpn-node-failed`, { method: 'POST', headers: { 'User-Agent': APP_AGENT, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return response.status;
  };
  try {
    assert.equal(await post({ node: 'A' }, {}), 403, 'no X-Requested-With');
    assert.equal(await post({}), 400);
    assert.equal(await post({ node: 5 }), 400);
    assert.equal(await post({ node: 'x'.repeat(201) }), 400);
    assert.equal(await post({ node: 'A' }), 202);
    assert.deepEqual(seenNodes, ['A']);
    for (let index = 0; index < 9; index += 1) assert.equal(await post({ node: `N${index}` }), 202);
    assert.equal(await post({ node: 'late' }), 429, 'the 11th in a minute');
    assert.equal(seenNodes.includes('late'), false, 'a refused report tests nothing');
    assert.equal(await post({ node: 'other phone', device: 'tablet' }), 202, 'the limit is per phone');
    clock.now += 61_000;
    assert.equal(await post({ node: 'again' }), 202, 'a minute later');
    main = { instance_id: 'k01', name: 'K01', url: null };
    assert.equal(await post({ node: 'A' }), 409);
    main = null;
    signedIn = false;
    assert.equal(await post({ node: 'A' }), 404);
  } finally { await server.close(); }
});

test('the test-now route: 200 with the fresh result, 202 while the round runs, the login and the main-engine gate apply', async () => {
  const answers = [{ enabled: true, nodes: {}, fresh: true }, { running: true }, { enabled: true, fresh: false }];
  const fake = { phoneVpn: () => {}, testNow: async () => answers.shift() };
  let signedIn = true;
  let main = null;
  const app = express();
  app.use((req, res, next) => { req.session = signedIn ? { user: { login: 'me' } } : {}; next(); });
  app.use('/api/android-app', createPhoneAppsMainOnly({ mainEngine: () => ({ appsMain: () => main }), authenticated: req => Boolean(req.session.user) }));
  const requireAuth = (req, res, next) => (req.session.user ? next() : res.status(404).json({ error: 'NOT_FOUND' }));
  app.use('/api/android-app/vpn-test-now', createVpnTestNowRouter({ core: fake, requireAuth }));
  const server = await listen(app);
  const post = async headers => {
    const response = await fetch(`${server.base}/api/android-app/vpn-test-now`, { method: 'POST', headers: { 'User-Agent': APP_AGENT, ...headers } });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  try {
    assert.equal((await post({})).status, 403, 'no X-Requested-With');
    const ok = await post({ 'X-Requested-With': 'XMLHttpRequest' });
    assert.deepEqual([ok.status, ok.body.fresh], [200, true]);
    const running = await post({ 'X-Requested-With': 'XMLHttpRequest' });
    assert.deepEqual([running.status, running.body], [202, { running: true }]);
    assert.equal((await post({ 'X-Requested-With': 'XMLHttpRequest' })).body.fresh, false);
    main = { instance_id: 'k01', name: 'K01', url: null };
    assert.equal((await post({ 'X-Requested-With': 'XMLHttpRequest' })).status, 409);
    main = null;
    signedIn = false;
    assert.equal((await post({ 'X-Requested-With': 'XMLHttpRequest' })).status, 404);
  } finally { await server.close(); }
});

test('the poll: `vpn=1` counts the phone\'s VPN as on and adds { testing, tested_ago_s }; without it nothing changes', async () => {
  const seen = [];
  const vpnCore = { phoneVpn: () => seen.push('vpn'), pollInfo: () => ({ testing: true, tested_ago_s: 42 }) };
  const notices = require('../services/android-notices').createAndroidNotices();
  const app = express();
  app.use('/api/android-notices', createAndroidNoticesRouter({ notices, vpnCore, appPolled: () => {}, clientOrigin: (req, res, next) => next(), requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); } }));
  const server = await listen(app);
  try {
    const get = async query => { const response = await fetch(`${server.base}/api/android-notices${query}`, { headers: { 'User-Agent': APP_AGENT } }); return { status: response.status, body: await response.json() }; };
    const on = await get('?after=0&wait=0&events=1&vpn=1');
    assert.deepEqual(on.body.vpn, { testing: true, tested_ago_s: 42 });
    assert.deepEqual(seen, ['vpn', 'vpn'], 'at the poll\'s start and at its end');
    const plain = await get('?after=0&wait=0&events=1');
    assert.equal(plain.body.vpn, undefined);
    assert.equal((await get('?after=0&wait=0&events=1&vpn=2')).status, 400);
    assert.equal(seen.length, 2);
  } finally { await server.close(); }
});

test('the topic vpn-nodes is a person topic', () => {
  assert.equal(events.TOPICS['vpn-nodes'], 'person');
});

test('the engine\'s own proxy: a TUN default route, system proxy settings and proxy programs are seen, read-only, and our twin is not counted', () => {
  const { detectHostProxy, createHostProxyCheck } = require('../services/vpn-core-host');
  const calls = [];
  const mac = (answers) => (command, args) => { calls.push([command, ...args].join(' ')); return answers[command] || ''; };
  const ours = '/data/vpn-core/mihomo-1.19.34';
  const verge = detectHostProxy({
    platform: 'darwin', ownPrograms: [ours],
    run: mac({
      scutil: '<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7897\n  SOCKSEnable : 0\n}',
      route: '   route to: default\ndestination: default\n    gateway: 192.168.1.1\n  interface: en5\n',
      ps: `/sbin/launchd\n/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo\n${ours}\n/usr/bin/vim\n`,
    }),
  });
  assert.equal(verge.detected, true);
  assert.deepEqual(verge.kinds, ['system-proxy', 'proxy-process']);
  assert.deepEqual(verge.processes, ['verge-mihomo'], 'our own twin is not a foreign proxy');
  assert.deepEqual(calls, ['scutil --proxy', 'route -n get 1.1.1.1', 'route -n get default', 'ps -Ao comm='], 'only read-only commands');

  const tun = detectHostProxy({ platform: 'darwin', run: mac({ route: '  interface: utun4\n', scutil: '  HTTPEnable : 0\n  ProxyAutoConfigEnable : 0\n' }) });
  assert.deepEqual(tun.kinds, ['tun']);
  const clean = detectHostProxy({ platform: 'darwin', run: mac({ route: '  interface: en0\n', scutil: '  HTTPEnable : 0\n', ps: '/sbin/launchd\n/usr/bin/vim\n' }) });
  assert.deepEqual(clean, { detected: false, kinds: [], processes: [], checked_at: clean.checked_at });

  // Clash Verge's TUN on macOS: the default route stays on en0, the split routes (1/8 ... 128.0/1) take a public address to utun4.
  const routeGet = (defaultIface, probeIface) => (command, args) => {
    if (command === 'route') return `   route to: ${args[2]}\ndestination: ${args[2] === 'default' ? 'default' : '1.0.0.0'}\n       mask: 255.0.0.0\n    gateway: ${args[2] === 'default' ? '192.168.1.1' : '198.18.0.1'}\n  interface: ${args[2] === 'default' ? defaultIface : probeIface}\n      flags: <UP,GATEWAY,DONE,STATIC>\n`;
    return command === 'scutil' ? '  HTTPEnable : 0\n' : '';
  };
  const split = detectHostProxy({ platform: 'darwin', run: routeGet('en0', 'utun4') });
  assert.deepEqual(split.kinds, ['tun'], 'default on en0, but a public address leaves through utun4');
  const plain = detectHostProxy({ platform: 'darwin', run: routeGet('en0', 'en0') });
  assert.equal(plain.detected, false, 'both routes on en0: no tunnel');

  const header = 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n';
  const row = (iface, dest, mask) => `${iface}\t${dest}\t00000000\t0001\t0\t0\t0\t${mask}\t0\t0\t0\n`;
  const splitTable = header + row('eth0', '00000000', '00000000') + row('Meta', '00000000', '00000080') + row('Meta', '00000080', '00000080') + row('eth0', '0002A8C0', '00FFFFFF');
  const linuxSplit = detectHostProxy({ platform: 'linux', env: {}, read: file => (file === '/proc/net/route' ? splitTable : ''), run: () => '' });
  assert.deepEqual(linuxSplit.kinds, ['tun'], 'the /1 pair on a tunnel interface');
  const halfTable = header + row('eth0', '00000000', '00000000') + row('tun0', '00000000', '00000080');
  assert.equal(detectHostProxy({ platform: 'linux', env: {}, read: file => (file === '/proc/net/route' ? halfTable : ''), run: () => '' }).detected, false, 'one half alone does not cover the address space');
  const plainTable = header + row('eth0', '00000000', '00000000') + row('eth0', '0002A8C0', '00FFFFFF');
  assert.equal(detectHostProxy({ platform: 'linux', env: {}, read: file => (file === '/proc/net/route' ? plainTable : ''), run: () => '' }).detected, false, 'only eth routes');
  const ethSplit = header + row('eth0', '00000000', '00000080') + row('eth0', '00000080', '00000080');
  assert.equal(detectHostProxy({ platform: 'linux', env: {}, read: file => (file === '/proc/net/route' ? ethSplit : ''), run: () => '' }).detected, false, 'split routes on a normal interface are not a tunnel');

  const table = 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\nMeta\t00000000\t00000000\t0001\t0\t0\t0\t00000000\neth0\t0002A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\n';
  const linux = detectHostProxy({ platform: 'linux', env: { HTTPS_PROXY: 'http://127.0.0.1:7890' }, read: file => (file === '/proc/net/route' ? table : ''), run: () => '' });
  assert.ok(linux.kinds.includes('tun') && linux.kinds.includes('system-proxy'));
  assert.equal(detectHostProxy({ platform: 'win32' }).detected, false);

  let looks = 0;
  let at = 0;
  const check = createHostProxyCheck({ platform: 'darwin', run: () => { looks += 1; return ''; }, now: () => at });
  check(); check();
  assert.equal(looks, 4, 'one look (four commands) for two asks');
  at += 10 * 60 * 1000;
  check();
  assert.equal(looks, 8, 'looked again after 10 minutes');

  const h = harness();
  assert.equal(h.core.status().host_proxy, null, 'nothing known without a check');
  const fakeBinary = { supported: true, path: path.join(h.dir, 'mihomo-1.19.34'), ready: async () => true, ensure: () => null, status: () => ({ state: 'ready', version: '1.19.34' }) };
  const seen = createVpnCore({ dir: h.dir, binary: fakeBinary, profile: () => null, owner: () => 'me', hostProxy: () => verge, timers: { setInterval: () => null, clearInterval: () => {} } });
  assert.deepEqual(seen.status().host_proxy.kinds, ['system-proxy', 'proxy-process']);
});

// ---- Files (release B: the provider files and geo databases the phone mirrors) ----

const FILES_PROFILE = (() => {
  const doc = readProfile(PROFILE);
  doc['proxy-providers'] = {
    sub: { type: 'http', url: 'https://sub.example/nodes', path: './providers/sub.yaml', interval: 3600 },
    outside: { type: 'http', url: 'https://sub.example/x', path: '/etc/passwd' },
    local: { type: 'file', path: './mine.yaml' },
  };
  doc['rule-providers'] = {
    ads: { type: 'http', behavior: 'domain', url: 'https://rules.example/ads.yaml', interval: 86400 },
    broken: { type: 'http', behavior: 'domain', url: 'https://rules.example/broken.yaml' },
  };
  for (const group of doc['proxy-groups']) delete group.use;
  return YAML.stringify(doc);
})();

test('files: the http providers and geo databases that exist in the twin\'s folder, by name and hash, nothing outside it', () => {
  const { providerFile } = require('../services/vpn-core-files');
  assert.equal(providerFile('proxy', { type: 'http', url: 'u', path: './providers/sub.yaml' }), 'providers/sub.yaml');
  assert.equal(providerFile('rule', { type: 'http', url: 'https://r.example/a' }), `rules/${crypto.createHash('md5').update('https://r.example/a').digest('hex')}`);
  assert.equal(providerFile('proxy', { type: 'http', url: 'u', path: '../../etc/passwd' }), null);
  assert.equal(providerFile('proxy', { type: 'http', url: 'u', path: '/etc/passwd' }), null);
  assert.equal(providerFile('proxy', { type: 'file', path: './mine.yaml' }), null, 'a file provider is the person\'s own file');

  const h = harness({ profile: { text: FILES_PROFILE, sha256: 'f1' } });
  const home = path.join(h.dir, 'home');
  const adsName = `rules/${crypto.createHash('md5').update('https://rules.example/ads.yaml').digest('hex')}`;
  fs.mkdirSync(path.join(home, 'providers'), { recursive: true });
  fs.mkdirSync(path.join(home, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(home, 'providers', 'sub.yaml'), 'proxies: []\n');
  fs.writeFileSync(path.join(home, adsName), 'payload: [a.example]\n');
  fs.writeFileSync(path.join(home, 'geoip.metadb'), Buffer.alloc(2048, 7));
  fs.writeFileSync(path.join(home, 'mine.yaml'), 'proxies: []\n');
  fs.writeFileSync(path.join(home, 'twin.yaml'), 'secret: x\n');
  const sha = text => crypto.createHash('sha256').update(text).digest('hex');
  assert.deepEqual(h.core.files(), [
    { name: 'providers/sub.yaml', kind: 'proxy-provider', key: 'sub', sha256: sha('proxies: []\n'), size: 12, source: sha('https://sub.example/nodes') },
    { name: adsName, kind: 'rule-provider', key: 'ads', sha256: sha('payload: [a.example]\n'), size: 21, source: sha('https://rules.example/ads.yaml') },
    { name: 'geoip.metadb', kind: 'geo', key: 'geoip.metadb', sha256: sha(Buffer.alloc(2048, 7)), size: 2048 },
  ], 'the broken provider (no file: the engine could not load it), the file provider and the twin\'s config are not offered');
  assert.equal(h.core.file('twin.yaml'), null);
  assert.equal(h.core.file('../twin.pid'), null);
  assert.equal(h.core.file('mine.yaml'), null);
  assert.equal(h.core.file('geoip.metadb').path, path.join(home, 'geoip.metadb'));
  assert.equal(h.core.status().files, 3);
  h.world.enabled = false;
  assert.deepEqual(h.core.files(), [], 'the switch off: nothing is offered');
});

test('files: a changed list is told as vpn-files (no data), at most every 10 minutes', async () => {
  const h = harness({ profile: { text: FILES_PROFILE, sha256: 'f1' } });
  const home = path.join(h.dir, 'home');
  fs.mkdirSync(path.join(home, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(home, 'providers', 'sub.yaml'), 'proxies: []\n');
  h.core.phoneVpn();
  await h.core.tick();
  await h.core.tick();
  assert.equal(h.core.status().twin, 'running');
  const filesEvents = () => h.emitted.filter(event => event.topic === 'vpn-files');
  assert.equal(filesEvents().length, 0, 'the first look only remembers the list');
  fs.writeFileSync(path.join(home, 'providers', 'sub.yaml'), 'proxies: [] # new\n');
  h.advance(15_000);
  h.core.phoneVpn();
  await h.core.tick();
  assert.deepEqual(filesEvents(), [{ topic: 'vpn-files', owner: 'me' }], 'the first change is told at once');
  fs.writeFileSync(path.join(home, 'providers', 'sub.yaml'), 'proxies: [] # newer\n');
  h.advance(15_000);
  h.core.phoneVpn();
  await h.core.tick();
  assert.equal(filesEvents().length, 1, 'the next change waits for the gap of 10 minutes');
  h.advance(10 * 60 * 1000);
  h.core.phoneVpn();
  await h.core.tick();
  assert.equal(filesEvents().length, 2);

  h.core.stop();
});

test('files: the routes list the files and serve one by name with Range and its hash as the ETag; any other name is 404', async () => {
  const { createVpnFilesRouter, createVpnFileRouter } = require('../routes/vpn-engine-core');
  const h = harness({ profile: { text: FILES_PROFILE, sha256: 'f1' } });
  const home = path.join(h.dir, 'home');
  fs.mkdirSync(path.join(home, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(home, 'providers', 'sub.yaml'), 'proxies: []\n');
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: 'me' } }; next(); });
  const requireAuth = (req, res, next) => next();
  app.use('/api/android-app/vpn-files', createVpnFilesRouter({ core: h.core, requireAuth }));
  app.use('/api/android-app/vpn-file', createVpnFileRouter({ core: h.core, requireAuth }));
  const server = await listen(app);
  try {
    const list = await (await fetch(`${server.base}/api/android-app/vpn-files`, { headers: { 'User-Agent': APP_AGENT } })).json();
    assert.deepEqual(list.files.map(file => file.name), ['providers/sub.yaml']);
    const sha = list.files[0].sha256;
    const whole = await fetch(`${server.base}/api/android-app/vpn-file?name=${encodeURIComponent('providers/sub.yaml')}`, { headers: { 'User-Agent': APP_AGENT } });
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('etag'), `"${sha}"`);
    assert.equal(await whole.text(), 'proxies: []\n');
    const part = await fetch(`${server.base}/api/android-app/vpn-file?name=${encodeURIComponent('providers/sub.yaml')}`, { headers: { 'User-Agent': APP_AGENT, Range: 'bytes=4-', 'If-Range': `"${sha}"` } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), 'ies: []\n');
    const stale = await fetch(`${server.base}/api/android-app/vpn-file?name=${encodeURIComponent('providers/sub.yaml')}`, { headers: { 'User-Agent': APP_AGENT, Range: 'bytes=4-', 'If-Range': '"old"' } });
    assert.equal(stale.status, 200, 'a changed file is sent whole');
    await stale.text();
    for (const name of ['twin.yaml', '../twin.pid', '', 'providers/none.yaml']) {
      const refused = await fetch(`${server.base}/api/android-app/vpn-file?name=${encodeURIComponent(name)}`, { headers: { 'User-Agent': APP_AGENT } });
      assert.equal(refused.status, 404, name);
      await refused.text();
    }
  } finally { await server.close(); }
});
