// The mihomo core of an engine (docs/design/vpn-engine-core.md): the pin of the program, its download (resume, the checksums, a system without an
// asset), the core's config derived from the profile (the controller and its secret, the same removed keys as the app's VpnConfig.kt), the lifecycle
// with a fake clock and a fake process (nothing while the engine proxy is off, a crash and its pause, the server's exit, a core left by an earlier run),
// the old `engine_core` value of the vpn setting, and the real server (the removed app routes, the poll, the page's route). Made-up profiles and
// temporary folders only; nothing here starts a real core (that is test/vpn-core-real.test.js, opt-in).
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
const { spawn: spawnProcess } = require('node:child_process');
const Database = require('better-sqlite3');
const YAML = require('yaml');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-core-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { twinConfig, readProfile, DROPPED } = require('../services/vpn-core-config');
const { createCoreBinary, downloadCore, assetFor, readPin } = require('../services/vpn-core-binary');
const { createVpnCore, LIMITS } = require('../services/vpn-core');
const { memoryProxySetting } = require('../services/vpn-core-proxy-setting');
const { createVpn } = require('../services/vpn');
const { serverEnv } = require('../test-support/agent-homes');
const { totp } = require('../services/client-auth');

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

test('the core\'s config: no inbound of the profile and no other way in, the controller on 127.0.0.1 with the secret, the profile\'s nodes, providers and rules unchanged', () => {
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

// ---- The lifecycle ----

// A fake mihomo: a process that answers the controller as the script says. `on`: the engine proxy's switch.
function harness({ on = true, supported = true, profile = { text: PROFILE, sha256: 'p1' } } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'core-'));
  const clock = { now: Date.parse('2026-12-10T10:00:00Z') };
  const spawned = [];
  const killed = [];
  const logs = [];
  const laters = [];
  const noted = [];
  const asked = [];
  const proxySetting = memoryProxySetting();
  proxySetting.write({ enabled: on });
  const world = { profile, version: true, listening: true, calls: [] };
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
    return { status: 404, json: null };
  };
  const binary = {
    supported,
    path: path.join(dir, 'mihomo-1.19.34'),
    ready: async () => { asked.push('ready'); return true; },
    ensure: () => { asked.push('ensure'); return null; },
    status: () => ({ state: supported ? 'ready' : 'unsupported', version: '1.19.34' }),
  };
  const log = { warn: message => logs.push(String(message)), log: message => logs.push(String(message)), error: message => logs.push(String(message)) };
  const core = createVpnCore({
    dir, binary,
    profile: () => world.profile,
    proxySetting,
    now: () => clock.now,
    timers: { setInterval: () => ({}), clearInterval: () => {} },
    spawn, controller,
    freePort: async () => 45678,
    portFree: async () => true,
    portAccepts: async () => world.listening,
    commandOf: pid => world.commands && world.commands[pid],
    kill: (pid, signal) => killed.push([pid, signal]),
    log,
    vpnLog: { engine: (kind, fields) => noted.push({ kind, ...fields }) },
    kick: () => {},
    later: (fn, ms) => { const timer = { fn, ms, done: false }; laters.push(timer); return timer; },
  });
  const advance = ms => { clock.now += ms; };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { core, dir, clock, advance, spawned, killed, logs, world, settle, laters, noted, asked, proxySetting };
}

test('the lifecycle: while the proxy is on the core runs with the proxy port, its config 0600 and a clean environment; switched off it stops', async () => {
  const h = harness();
  await h.core.tick();
  assert.equal(h.spawned.length, 1);
  const run = h.spawned[0];
  assert.deepEqual(run.args.slice(0, 2), ['-d', path.join(h.dir, 'home')]);
  assert.equal(run.mode, 0o600, 'the config holds node credentials: 0600');
  assert.ok(run.config.includes('127.0.0.1:45678'));
  assert.equal(YAML.parse(run.config)['mixed-port'], 17890);
  assert.deepEqual(Object.keys(run.options.env).sort(), ['HOME', 'PATH'], 'a clean environment: no CLASH_* override of the engine reaches it');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.dir, 'twin.pid'), 'utf8')), { pid: 40000, binary: path.join(h.dir, 'mihomo-1.19.34') });
  assert.equal(h.core.status().twin, 'starting');
  await h.core.tick(); // ready
  assert.equal(h.core.status().twin, 'running');
  assert.equal(h.core.status().proxy.state, 'ready');
  assert.deepEqual(Object.keys(h.core.status()), ['supported', 'core', 'twin', 'error', 'proxy']);
  assert.equal(h.core.status().proxy.twin_paused, false);
  h.advance(3 * 60 * 60_000);
  await h.core.tick();
  assert.ok(h.core.state.run, 'it keeps running without any phone');
  assert.deepEqual(h.world.calls.filter(call => !call.startsWith('GET /version')), [], 'the engine tests no node and reads no group');
  h.proxySetting.write({ enabled: false });
  await h.core.tick();
  assert.equal(h.core.state.run, null);
  assert.deepEqual(run.child.killed, ['SIGTERM']);
  assert.ok(!fs.existsSync(path.join(h.dir, 'home', 'twin.yaml')), 'the config is removed with the core');
  assert.ok(!fs.existsSync(path.join(h.dir, 'twin.pid')));
  await h.settle();
});

test('the lifecycle: while the proxy is off no core runs and the program is not asked for, whatever the old node test switch said', async () => {
  const { service } = makeVpn();
  for (const engine_core of [true, false, undefined]) {
    service.importFromSync('me', { subscription_url: 'https://sub.example/a', apps: { mode: 'all', packages: [] }, ...(engine_core === undefined ? {} : { engine_core }) });
    const h = harness({ on: false });
    h.core.start();
    for (let index = 0; index < 3; index += 1) { await h.core.tick(); h.advance(60_000); }
    assert.equal(h.spawned.length, 0);
    assert.deepEqual(h.asked, [], 'the program is neither checked nor downloaded');
    assert.equal(h.core.status().twin, 'off');
    assert.equal(h.core.status().proxy.state, 'off');
    h.core.stop();
  }
});

test('the lifecycle: no profile or an unsupported system start nothing and fetch no program', async () => {
  for (const options of [{ profile: null }, { supported: false }]) {
    const h = harness(options);
    await h.core.tick();
    assert.equal(h.spawned.length, 0, JSON.stringify(options));
    assert.deepEqual(h.asked, [], JSON.stringify(options));
  }
});

test('the lifecycle: a crash is restarted after a growing pause, a new profile restarts the core, the server\'s exit kills it', async () => {
  const h = harness();
  await h.core.tick();
  h.spawned[0].child.stderr.write('level=error msg="something broke"\n');
  await h.settle();
  h.spawned[0].child.emit('exit', 1, null);
  assert.equal(h.core.state.run, null);
  assert.match(h.core.status().error, /The core stopped \(code 1\): level=error msg="something broke"/);
  await h.core.tick();
  assert.equal(h.spawned.length, 1, 'not again at once');
  h.advance(5_000);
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
  assert.deepEqual(h.spawned[2].child.killed, ['SIGTERM'], 'a new profile stops the core ...');
  await h.settle();
  await h.core.tick();
  assert.equal(h.spawned.length, 4, '... and starts it with the new one');

  h.core.shutdownSync();
  assert.deepEqual(h.spawned[3].child.killed, ['SIGKILL']);
  assert.ok(!fs.existsSync(path.join(h.dir, 'home', 'twin.yaml')));
  await h.settle();
});

test('the lifecycle: a profile whose text changed but not its content key (a comment, dns) keeps the core; another key restarts it', async () => {
  const h = harness({ profile: { text: PROFILE, sha256: 'p1', content_key: 'k1' } });
  await h.core.tick();
  assert.equal(h.spawned.length, 1);
  await h.core.tick(); // ready
  h.world.profile = { text: `# usage: 2 GB\n${PROFILE}`, sha256: 'p2', content_key: 'k1' };
  await h.core.tick();
  await h.settle();
  await h.core.tick();
  assert.deepEqual(h.spawned[0].child.killed, [], 'the same content key: the core keeps running');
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

test('the lifecycle: a quiet change of the profile is taken by a reload in place (no restart); a refused reload falls back to the restart', async () => {
  const h = harness({ profile: { text: PROFILE, sha256: 'p1', content_key: 'k1' } });
  await h.core.tick();
  await h.core.tick(); // ready
  const run = h.core.state.run;
  assert.equal(h.spawned.length, 1);
  const moved = PROFILE.replace('server: 1.2.3.4', 'server: 1.2.3.9');
  h.world.profile = { text: moved, sha256: 'p2', content_key: 'k2', quiet: true };
  await h.core.tick();
  assert.equal(h.spawned.length, 1, 'no new process');
  assert.deepEqual(h.spawned[0].child.killed, [], 'the core is not stopped');
  assert.equal(h.core.state.run, run, 'the same run');
  assert.deepEqual(h.world.calls.filter(call => call.startsWith('PUT')), ['PUT /configs?force=false']);
  assert.equal(h.world.reloads[0].path, run.configPath);
  const written = fs.readFileSync(run.configPath, 'utf8');
  assert.ok(written.includes('1.2.3.9'), 'the config file holds the new servers');
  assert.equal(YAML.parse(written)['mixed-port'], run.proxyPort, 'the proxy port stays');
  assert.equal(run.sha, 'k2');
  await h.core.tick();
  assert.equal(h.world.calls.filter(call => call.startsWith('PUT')).length, 1, 'the same key is not loaded again');

  // The controller refuses the reload: the restart.
  h.world.reloadAnswer = { status: 400, json: { message: 'bad' } };
  h.world.profile = { text: moved.replace('server: 1.2.3.5', 'server: 1.2.3.8'), sha256: 'p3', content_key: 'k3', quiet: true };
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
  h.world.profile = { text: PROFILE.replace('interval: 30', 'interval: 90'), sha256: 'p4', content_key: 'k4', quiet: false };
  await h.core.tick();
  assert.deepEqual(h.spawned[1].child.killed, ['SIGTERM']);
  assert.equal(h.world.calls.filter(call => call.startsWith('PUT')).length, before, 'no reload for a normal change');
  const coreLines = h.noted.filter(line => line.kind === 'twin').map(line => `${line.event}${line.ok === undefined ? '' : `:${line.ok}`}${line.fallback ? ':fallback' : ''}`);
  assert.deepEqual(coreLines.filter(line => line.startsWith('reload')), ['reload:true', 'reload:false:fallback'], 'the log tells the reload and the fallback');
  h.core.shutdownSync();
  await h.settle();
});

test('the lifecycle: a core left by an earlier run is killed when its command is our program, and only then', () => {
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
    await h.core.tick();
    h.spawned[0].child.stdout.write('level=warning msg="test"\n');
    await h.core.tick();
    h.spawned[0].child.emit('exit', 2, null);
    h.advance(LIMITS.restartMaxMs);
    await h.core.tick();
    lines.push(...h.logs, JSON.stringify(h.core.status()), JSON.stringify(h.noted));
    const secret = h.spawned[0].config.match(/secret: (\S+)/)[1];
    for (const line of lines) {
      assert.ok(!line.includes(SECRET_PASSWORD), `no node password: ${line}`);
      assert.ok(!line.includes(secret), 'the controller\'s secret is never logged');
    }
  } finally { Object.assign(console, original); }
});

// ---- The old node test switch in the vpn setting ----

function makeVpn() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return { db, service: createVpn({ db, sessionSecret: 'session-secret', settingChanged: () => {}, owner: () => 'me', event: () => {}, log: { warn() {} } }) };
}

test('the old switch: a stored or synced `engine_core` is accepted and dropped, whatever it says', () => {
  for (const engine_core of [false, true, 'no']) {
    const { service } = makeVpn();
    service.importFromSync('me', { subscription_url: 'https://sub.example/a', apps: { mode: 'deny', packages: ['com.a.b'] }, engine_core });
    const exported = service.exportForSync('me');
    assert.equal(exported.engine_core, undefined, String(engine_core));
    assert.deepEqual(exported.apps, { mode: 'deny', packages: ['com.a.b'] }, 'the rest of the value is taken');
  }
  // A value that only said "off" is the empty setting.
  const { service } = makeVpn();
  service.importFromSync('me', { subscription_url: '', apps: { mode: 'all', packages: [] }, engine_core: false });
  assert.equal(service.exportForSync('me'), null);
  assert.equal(typeof service.setEngineCore, 'undefined');
  assert.equal(typeof service.engineCoreEnabled, 'undefined');
});

// ---- The real server ----

const APP_AGENT = 'Mozilla/5.0 (Linux; Android 14) T-AgentAndroid/2.364.5';

test('the real server: the removed app routes are 404, a poll with vpn=1 is answered without a vpn part, a write with only `enabled` is refused', async t => {
  const temp = fs.mkdtempSync(path.join(root, 'server-'));
  const env = serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', SESSION_SECRET: 'vpn-core-test-secret-'.repeat(3), T_AGENT_DATA_DIR: temp,
    T_AGENT_DB_PATH: path.join(temp, 'agent.db'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', TRUSTED_PROXY: 'on' });
  const child = spawnProcess(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill('SIGKILL');
  }));
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no start: ${output}`)), 30_000);
    const read = chunk => { output += chunk; const found = /Server running at http:\/\/localhost:(\d+)/.exec(output); if (found) { clearTimeout(timer); resolve(Number(found[1])); } };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`the server ended: ${output}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  const ajax = { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' };
  const start = await fetch(`${base}/torin/hide/login/setup/start`, { method: 'POST', headers: ajax, body: '{}' });
  const secret = (await start.json()).secret;
  let cookie = start.headers.get('set-cookie').split(';')[0];
  const confirm = await fetch(`${base}/torin/hide/login/setup/confirm`, { method: 'POST', headers: { ...ajax, Cookie: cookie }, body: JSON.stringify({ code: totp(secret, Math.floor(Date.now() / 30000)) }) });
  assert.equal(confirm.status, 200);
  if (confirm.headers.get('set-cookie')) cookie = confirm.headers.get('set-cookie').split(';')[0];
  const call = async (method, route, body) => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...ajax, 'User-Agent': APP_AGENT, Cookie: cookie }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: response.status, body: json };
  };

  // The login works: a route the app still uses answers.
  assert.equal((await call('GET', '/api/android-app/vpn-apps')).status, 200);
  for (const [method, route, body] of [
    ['GET', '/api/android-app/vpn-engine-core'], ['PUT', '/api/android-app/vpn-engine-core', { enabled: true }],
    ['GET', '/api/android-app/vpn-nodes'], ['POST', '/api/android-app/vpn-in-use', { nodes: [] }],
    ['POST', '/api/android-app/vpn-node-failed', { node: 'A' }], ['POST', '/api/android-app/vpn-test-now'],
    ['GET', '/api/android-app/vpn-files'], ['GET', '/api/android-app/vpn-file?name=geoip.metadb'],
  ]) assert.equal((await call(method, route, body)).status, 404, `${method} ${route}`);

  const poll = await call('GET', '/api/android-notices?after=0&wait=0&events=1&vpn=1');
  assert.equal(poll.status, 200);
  assert.equal(poll.body.vpn, undefined);
  assert.equal((await call('GET', '/api/android-notices?after=0&wait=0&vpn=2')).status, 400);

  const status = await call('GET', '/api/vpn/engine-core');
  assert.equal(status.status, 200);
  assert.deepEqual(Object.keys(status.body), ['supported', 'core', 'twin', 'error', 'proxy']);
  assert.equal(status.body.twin, 'off');
  assert.equal(status.body.proxy.enabled, false);
  const refused = await call('PUT', '/api/vpn/engine-core', { enabled: true });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'VPN_PROXY_INVALID');
  assert.ok(!fs.existsSync(path.join(temp, 'vpn-core', 'home')), 'no core folder was made');
});
