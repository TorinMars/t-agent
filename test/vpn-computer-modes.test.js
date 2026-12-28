// The computer-wide modes of the engine proxy ("The three modes" in docs/design/vpn-engine-proxy.md): the TUN section of the config and its exclusions,
// the system proxy settings (with a fake `networksetup`), the TUN core (with a fake administrator prompt), and how the core's lifecycle and the routes
// use them. Everything is injected: no real network setting is changed, no real tunnel is started and `osascript` is never run.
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-modes-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { twinConfig, TUN_PRIVATE_RANGES } = require('../services/vpn-core-config');
const { createVpnCore } = require('../services/vpn-core');
const { memoryProxySetting, createProxySetting } = require('../services/vpn-core-proxy-setting');
const { createSystemProxy, EXCLUSIONS } = require('../services/vpn-core-system-proxy');
const { createTunCore, collectExcludes, startScript, prepareScript, stopScript, privilegedDefault, promptFailure, safeMessage, seedFiles, cleanCoreText, readCoreError, readMarks, asQuote } = require('../services/vpn-core-tun');
const { createVpnLog } = require('../services/vpn-log');
const { tunActiveMac, physicalInterfaceMac } = require('../services/vpn-core-host');
const { createVpnPageEngineCoreRouter } = require('../routes/vpn-engine-core');

const PROFILE = [
  'dns: { enable: true, "enhanced-mode": fake-ip }',
  'proxies:',
  '  - { name: "HK 01", type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: "pw-secret-1" }',
  'proxy-groups:',
  '  - { name: Proxy, type: select, proxies: ["HK 01"] }',
  'rules:', '  - MATCH,Proxy', '',
].join('\n');
const SECRET = 'a'.repeat(64);

// ---- The config ----
test('the TUN config: a tun section, the private ranges and the linked addresses are excluded from the device and stay DIRECT, the core uses the real interface', () => {
  const doc = YAML.parse(twinConfig(PROFILE, { port: 41234, secret: SECRET, tun: { cidrs: ['203.0.113.7', '198.51.100.0/24', 'bad', '10.1.2.3/8'], hosts: ['Link.Example.com', 'bad host', '1.2.3.4'] } }));
  const tun = doc.tun;
  assert.equal(tun.enable, true);
  assert.equal(tun.stack, 'mixed');
  assert.equal(tun['auto-route'], true);
  assert.equal(tun['auto-detect-interface'], true, 'the core\'s own connections leave through the real interface');
  assert.equal(tun['strict-route'], false);
  assert.deepEqual(tun['dns-hijack'], ['any:53', 'tcp://any:53']);
  for (const range of ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10']) {
    assert.ok(tun['route-exclude-address'].includes(range), `${range} stays outside the tunnel`);
    assert.ok(doc.rules.includes(`IP-CIDR,${range},DIRECT,no-resolve`), `${range} is DIRECT by rule`);
  }
  assert.deepEqual(TUN_PRIVATE_RANGES.filter(range => !tun['route-exclude-address'].includes(range)), []);
  assert.ok(tun['route-exclude-address'].includes('203.0.113.7/32'), 'a linked engine\'s address');
  assert.ok(tun['route-exclude-address'].includes('198.51.100.0/24'));
  assert.ok(!tun['route-exclude-address'].some(value => /bad/.test(value)), 'a malformed entry is dropped');
  assert.ok(doc.rules.includes('DOMAIN,link.example.com,DIRECT'), 'a linked engine\'s name is DIRECT');
  assert.ok(!doc.rules.some(rule => /bad host/.test(rule)));
  assert.ok(doc.dns['fake-ip-filter'].includes('link.example.com'), 'its name resolves to the real address');
  assert.equal(doc.rules.at(-1), 'MATCH,Proxy', 'the profile\'s own rules follow the exclusions');
  assert.equal(doc.rules.indexOf('MATCH,Proxy'), doc.rules.length - 1);
  assert.equal(doc['external-controller'], '127.0.0.1:41234');
  assert.equal(doc['allow-lan'], false);
  const gvisor = YAML.parse(twinConfig(PROFILE, { port: 41234, secret: SECRET, tun: { stack: 'gvisor' } }));
  assert.equal(gvisor.tun.stack, 'gvisor');
});

test('the config without a tun option has no tun section; a core next to a TUN binds to the real interface', () => {
  const plain = YAML.parse(twinConfig(PROFILE, { port: 41234, secret: SECRET, proxyPort: 17890 }));
  assert.equal(plain.tun, undefined);
  assert.equal(plain['interface-name'], undefined);
  const bound = YAML.parse(twinConfig(PROFILE, { port: 41234, secret: SECRET, proxyPort: 17890, interfaceName: 'en0' }));
  assert.equal(bound['interface-name'], 'en0');
  assert.equal(bound.tun, undefined);
  const odd = YAML.parse(twinConfig(PROFILE, { port: 41234, secret: SECRET, interfaceName: 'en0; rm' }));
  assert.equal(odd['interface-name'], undefined, 'only a plain interface name');
});

test('the exclusions are read from the service links, the remote servers and the connections of ssh', async () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  db.exec('CREATE TABLE remote_servers (id INTEGER PRIMARY KEY, base_url TEXT)');
  db.prepare('INSERT INTO remote_servers (base_url) VALUES (?)').run('https://engine-k01.example.com:8443');
  db.prepare('INSERT INTO remote_servers (base_url) VALUES (?)').run('tunnel://abc');
  db.prepare('INSERT INTO system_state (key, value) VALUES (?, ?)').run('service_links_v1', JSON.stringify([{ id: 'l1', peer_url: 'https://peer.example.org' }, { id: 'l2', peer_url: null }]));
  const lsof = ['p123', 'f5', 'n192.168.1.5:50000->47.93.1.2:22', 'f6', 'n127.0.0.1:2222', ''].join('\n');
  const asked = [];
  const out = await collectExcludes({
    db,
    run: (command, args) => { asked.push([command, ...args]); return lsof; },
    resolve4: async name => (name === 'peer.example.org' ? ['203.0.113.9'] : name === 'engine-k01.example.com' ? ['203.0.113.10'] : []),
  });
  assert.deepEqual(out.hosts.sort(), ['engine-k01.example.com', 'peer.example.org']);
  assert.deepEqual(out.cidrs.sort(), ['203.0.113.10', '203.0.113.9', '47.93.1.2']);
  assert.equal(asked[0][0], 'lsof');
  assert.ok(asked[0].includes('-c') && asked[0].includes('ssh'));
  const none = await collectExcludes({ db: new Database(':memory:') });
  assert.deepEqual(none, { cidrs: [], hosts: [] }, 'no tables, no tool: nothing and no error');
  db.close();
});

test('the route probes: another TUN is seen from where a public address leaves; the real interface is the default route\'s when it is not a tunnel', () => {
  const route = iface => () => `   route to: x\ninterface: ${iface}\n`;
  assert.equal(tunActiveMac(route('utun4')), true);
  assert.equal(tunActiveMac(route('en0')), false);
  assert.equal(physicalInterfaceMac(route('en0')), 'en0');
  assert.equal(physicalInterfaceMac(route('utun4')), null);
  assert.equal(tunActiveMac(command => ''), false);
});

// ---- The system proxy ----
function fakeNetwork({ services = ['Wi-Fi', 'Ethernet'], disabled = ['Thunderbolt Bridge'], initial = {} } = {}) {
  const net = {};
  for (const name of [...services, ...disabled]) {
    net[name] = {
      web: { enabled: false, server: '', port: 0 }, secure: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 },
      auto: false, bypass: [], ...(initial[name] || {}),
    };
  }
  const calls = [];
  const kinds = { '-getwebproxy': 'web', '-getsecurewebproxy': 'secure', '-getsocksfirewallproxy': 'socks' };
  const setKinds = { '-setwebproxy': 'web', '-setsecurewebproxy': 'secure', '-setsocksfirewallproxy': 'socks' };
  const stateKinds = { '-setwebproxystate': 'web', '-setsecurewebproxystate': 'secure', '-setsocksfirewallproxystate': 'socks' };
  const run = (command, args) => {
    assert.equal(command, 'networksetup', 'only networksetup');
    calls.push(args);
    const [flag, name, a, b] = args;
    if (flag === '-listallnetworkservices') return `An asterisk (*) denotes that a network service is disabled.\n${services.join('\n')}\n*${disabled.join('\n*')}\n`;
    if (!net[name]) throw new Error(`no service ${name}`);
    const service = net[name];
    if (kinds[flag]) { const p = service[kinds[flag]]; return `Enabled: ${p.enabled ? 'Yes' : 'No'}\nServer: ${p.server || '(null)'}\nPort: ${p.port}\nAuthenticated Proxy Enabled: ${p.auth ? 1 : 0}\n`; }
    if (flag === '-getautoproxyurl') return `URL: (null)\nEnabled: ${service.auto ? 'Yes' : 'No'}\n`;
    if (flag === '-getproxybypassdomains') return service.bypass.length ? `${service.bypass.join('\n')}\n` : `There aren't any bypass domains set on ${name}.\n`;
    if (setKinds[flag]) { service[setKinds[flag]] = { enabled: true, server: a, port: Number(b) }; return ''; }
    if (stateKinds[flag]) { service[stateKinds[flag]].enabled = a === 'on'; return ''; }
    if (flag === '-setproxybypassdomains') { service.bypass = args.slice(2)[0] === 'Empty' ? [] : args.slice(2); return ''; }
    throw new Error(`unexpected ${flag}`);
  };
  return { net, run, calls };
}
// What a person can tell apart: which proxies are on, where they point, the bypass list. A service that never had a proxy keeps a stale, switched-off
// address after a restore (networksetup cannot unset one), so an off proxy with no address of its own before is compared by its state only.
const snapshot = net => {
  const out = {};
  for (const [name, service] of Object.entries(net)) {
    out[name] = { auto: service.auto, bypass: service.bypass };
    for (const kind of ['web', 'secure', 'socks']) out[name][kind] = service[kind].enabled || ['', '127.0.0.1'].includes(service[kind].server) ? { enabled: service[kind].enabled, ...(service[kind].enabled ? { server: service[kind].server, port: service[kind].port } : {}) } : { ...service[kind] };
  }
  return out;
};

test('the system proxy: HTTP, HTTPS and SOCKS of every enabled service point at the mixed port with the exclusions, and the saved file is 0600', () => {
  const dir = fs.mkdtempSync(path.join(root, 'sp-'));
  const fake = fakeNetwork();
  const before = snapshot(fake.net);
  const sp = createSystemProxy({ dir, run: fake.run, platform: 'darwin' });
  assert.deepEqual(sp.inspect(), { inUse: false, auth: false });
  sp.apply(17890);
  for (const name of ['Wi-Fi', 'Ethernet']) {
    for (const kind of ['web', 'secure', 'socks']) assert.deepEqual(fake.net[name][kind], { enabled: true, server: '127.0.0.1', port: 17890 }, `${name} ${kind}`);
    assert.deepEqual(fake.net[name].bypass, [...EXCLUSIONS]);
  }
  assert.deepEqual(snapshot(fake.net)['Thunderbolt Bridge'], before['Thunderbolt Bridge'], 'a disabled service is left alone');
  assert.equal(fake.net['Thunderbolt Bridge'].web.server, '', 'not even an address was written');
  assert.deepEqual([...EXCLUSIONS], ['localhost', '127.0.0.1', '::1', '*.local', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10']);
  assert.equal(fs.statSync(sp.file).mode & 0o777, 0o600);
  assert.equal(sp.applied, 17890);
  // our own settings are not "another proxy"
  assert.deepEqual(sp.inspect(), { inUse: false, auth: false });
  const calls = fake.calls.length;
  sp.apply(17890);
  assert.equal(fake.calls.length, calls, 'applied again with the same port: nothing is run');
  sp.apply(17891);
  assert.equal(fake.net['Wi-Fi'].web.port, 17891, 'another port: only the port changes');
  assert.equal(JSON.parse(fs.readFileSync(sp.file, 'utf8')).services[0].web.server, '', 'the saved file still has the first, previous settings');
  sp.restore();
  assert.deepEqual(snapshot(fake.net), before, 'restored exactly');
  assert.equal(fs.existsSync(sp.file), false);
  assert.equal(sp.applied, null);
});

test('the system proxy: another proxy (and a bypass list) is saved and given back exactly; a disabled one with a server stays configured and off', () => {
  const dir = fs.mkdtempSync(path.join(root, 'sp-'));
  const fake = fakeNetwork({ initial: { 'Wi-Fi': { web: { enabled: true, server: '10.9.9.9', port: 3128 }, socks: { enabled: false, server: 'old.example.com', port: 1080 }, bypass: ['*.corp', '192.0.2.0/24'] } } });
  const before = snapshot(fake.net);
  const sp = createSystemProxy({ dir, run: fake.run, platform: 'darwin' });
  assert.deepEqual(sp.inspect(), { inUse: true, auth: false }, 'seen before anything is changed');
  assert.deepEqual(snapshot(fake.net), before, 'looking changes nothing');
  sp.apply(17890);
  assert.equal(fake.net['Wi-Fi'].web.server, '127.0.0.1');
  sp.restore();
  assert.deepEqual(snapshot(fake.net), before);
  const pac = fakeNetwork({ initial: { Ethernet: { auto: true } } });
  assert.equal(createSystemProxy({ dir, run: pac.run, platform: 'darwin' }).inspect().inUse, true, 'a PAC file counts');
  const auth = fakeNetwork({ initial: { Ethernet: { web: { enabled: true, server: 'p', port: 1, auth: true } } } });
  assert.deepEqual(createSystemProxy({ dir, run: auth.run, platform: 'darwin' }).inspect(), { inUse: true, auth: true });
});

test('the system proxy: a run that ended without restoring is put back at the next start; a failed change is rolled back', () => {
  const dir = fs.mkdtempSync(path.join(root, 'sp-'));
  const fake = fakeNetwork({ initial: { Ethernet: { secure: { enabled: true, server: '10.8.8.8', port: 8080 } } } });
  const before = snapshot(fake.net);
  createSystemProxy({ dir, run: fake.run, platform: 'darwin' }).apply(17890);
  assert.notDeepEqual(snapshot(fake.net), before);
  const next = createSystemProxy({ dir, run: fake.run, platform: 'darwin' }); // a new process
  assert.equal(next.recover(), true);
  assert.deepEqual(snapshot(fake.net), before);
  assert.equal(next.recover(), false, 'nothing saved, nothing to do');

  const failing = fakeNetwork();
  const original = snapshot(failing.net);
  let count = 0;
  const run = (command, args) => { if (args[0] === '-setsocksfirewallproxy' && ++count === 1) throw new Error('denied'); return failing.run(command, args); };
  const sp = createSystemProxy({ dir: fs.mkdtempSync(path.join(root, 'sp-')), run, platform: 'darwin' });
  assert.throws(() => sp.apply(17890), { code: 'SYSTEM_PROXY_FAILED' });
  assert.deepEqual(snapshot(failing.net), original, 'rolled back');
  assert.equal(sp.applied, null);
  const linux = createSystemProxy({ dir, run: () => { throw new Error('never'); }, platform: 'linux' });
  assert.equal(linux.supported(), false);
  assert.throws(() => linux.apply(17890), { code: 'SYSTEM_PROXY_UNSUPPORTED' });
  assert.deepEqual(linux.inspect(), { inUse: false, auth: false });
});

// ---- The TUN core ----
// The failure events only, without their times.
const failures = h => h.world.notes.filter(note => note.event.endsWith('-failed')).map(({ ms, ...note }) => note);

function tunHarness({ platform = 'darwin', active = false, answer, options = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'tun-'));
  const rootDir = path.join(dir, 'root-owned');
  const binary = { supported: true, path: path.join(dir, 'mihomo-1.19.34'), asset: { binary_sha256: 'a'.repeat(64), binary_size: 1234 } };
  const program = path.join(rootDir, 'mihomo-1.19.34');
  const world = { alive: new Map(), notes: [], warnings: [], prompts: [], result: answer || { ok: true, stdout: '77001', cancelled: false }, version: true, active };
  const tun = createTunCore({
    dir, binary, rootDir, platform, serverPid: 4242,
    privileged: async script => {
      world.prompts.push(script);
      const result = typeof world.result === 'function' ? world.result(script) : world.result;
      if (result.ok && /echo \$C$/.test(script) && /^\d+$/.test(result.stdout)) world.alive.set(Number(result.stdout), `${program} -d ${path.join(rootDir, 'home')} -f ${path.join(rootDir, 'home', 'tun.yaml')}`);
      if (result.ok && /^C=/.test(script)) world.alive.delete(Number(/^C=(\d+)/.exec(script)[1]));
      return result;
    },
    commandOf: pid => world.alive.get(pid) || null,
    freePort: async () => 45700,
    controller: async () => (world.version ? { status: 200, json: {} } : null),
    excludes: async () => ({ cidrs: ['203.0.113.7'], hosts: ['link.example.com'] }),
    tunActive: () => world.active,
    later: fn => setImmediate(fn),
    log: { warn: line => world.warnings.push(line) },
    vpnLog: { engine: (kind, fields) => world.notes.push({ kind, ...fields }) },
    ...options,
  });
  return { tun, dir, world, binary, rootDir, program, config: path.join(rootDir, 'home', 'tun.yaml'), stage: path.join(dir, 'tun-stage.yaml') };
}
const profile = { text: PROFILE };

test('the TUN core: starts through the administrator prompt once, with a root config that holds the exclusions, and is ready when the core answers', async () => {
  const h = tunHarness();
  assert.deepEqual(h.tun.status(), { state: 'off', error: null });
  h.tun.request();
  h.tun.sync({ wanted: true, canStart: false, profile });
  await h.tun.idle();
  assert.equal(h.world.prompts.length, 0, 'nothing starts before the proxy core is ready');
  let written = null;
  h.tun.sync({ wanted: true, canStart: true, profile });
  assert.equal(h.tun.status().state, 'starting');
  await h.tun.idle();
  assert.deepEqual(h.tun.status(), { state: 'ready', error: null });
  assert.equal(h.world.prompts.length, 1);
  const script = h.world.prompts[0];
  assert.ok(script.includes(`'${h.program}' -d '${path.join(h.rootDir, 'home')}' -f '${h.config}'`), 'the root-owned copy of the program, its folder and config');
  assert.ok(!script.includes(`; '${h.binary.path}' -d`), 'the user-writable original is never the program that runs');
  assert.doesNotMatch(script, /nohup/, 'nohup cannot run under the administrator prompt');
  assert.ok(script.includes(`/bin/cp '${h.binary.path}' '${h.program}.new'`), 'the pinned program is copied into the root-owned folder');
  assert.ok(script.includes(`'${'a'.repeat(64)}'`) && script.includes("'1234'"), 'its SHA-256 and size are checked there');
  assert.ok(script.indexOf('TUN_CORE_VERIFY_FAILED') < script.indexOf("trap '' HUP"), 'the check comes before the core starts');
  assert.ok(script.includes('kill -0 4242'), 'a watch ends the core when this server is gone');
  assert.ok(/echo \$C$/.test(script));
  assert.ok(!/password/i.test(script));
  assert.equal(fs.existsSync(h.stage), false, 'the staged config (with credentials) is removed once the core answers');
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.dir, 'tun.pid'), 'utf8')).binary, h.program);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.dir, 'tun.pid'), 'utf8')).pid, 77001);
  assert.equal(h.tun.ready, true);
  h.tun.sync({ wanted: true, canStart: true, profile });
  await h.tun.idle();
  assert.equal(h.world.prompts.length, 1, 'no second prompt while it runs');
  assert.equal(written, null);
});

test('the TUN core: the config it writes before the prompt has the tun section, the exclusions and mode 0600', async () => {
  const h = tunHarness();
  let seen = null;
  const original = h.world.result;
  h.world.result = script => { seen = { text: fs.readFileSync(h.stage, 'utf8'), mode: fs.statSync(h.stage).mode & 0o777, sha: [...script.matchAll(/!= '([0-9a-f]{64})'/g)].pop()[1] }; return original; };
  h.tun.request();
  h.tun.sync({ wanted: true, profile });
  await h.tun.idle();
  const doc = YAML.parse(seen.text);
  assert.equal(seen.mode, 0o600);
  assert.equal(seen.sha, require('node:crypto').createHash('sha256').update(seen.text).digest('hex'), 'the script checks the config root copies against what we wrote');
  assert.equal(doc.tun.enable, true);
  assert.ok(doc.tun['route-exclude-address'].includes('203.0.113.7/32'));
  assert.ok(doc.tun['route-exclude-address'].includes('100.64.0.0/10'));
  assert.ok(doc.rules.includes('DOMAIN,link.example.com,DIRECT'));
  assert.equal(doc['mixed-port'], undefined, 'no inbound but the controller');
});

test('the TUN core: a cancelled prompt is failed with TUN_NOT_AUTHORIZED, changes nothing and is not asked again until the person asks again', async () => {
  const h = tunHarness({ answer: { ok: false, stdout: '', cancelled: true } });
  h.tun.request();
  h.tun.sync({ wanted: true, profile });
  await h.tun.idle();
  assert.deepEqual(h.tun.status(), { state: 'failed', error: 'TUN_NOT_AUTHORIZED', step: 'authorization' });
  assert.equal(h.tun.running, false);
  assert.equal(fs.existsSync(h.stage), false);
  for (let i = 0; i < 3; i += 1) { h.tun.sync({ wanted: true, profile }); await h.tun.idle(); }
  assert.equal(h.world.prompts.length, 1, 'one prompt per request');
  h.world.result = { ok: false, stdout: '', cancelled: false };
  h.tun.request();
  h.tun.sync({ wanted: true, profile });
  await h.tun.idle();
  assert.deepEqual(h.tun.status(), { state: 'failed', error: 'TUN_START_FAILED', step: 'authorization' });
  assert.equal(h.world.prompts.length, 2);
});

test('the TUN core: stopping goes through the prompt only for our own command; a foreign process with that pid is never touched', async () => {
  const h = tunHarness();
  h.tun.request();
  h.tun.sync({ wanted: true, profile });
  await h.tun.idle();
  h.tun.request(); // the person turns it off
  h.tun.sync({ wanted: false, profile });
  await h.tun.idle();
  assert.equal(h.world.prompts.length, 2);
  const stop = h.world.prompts[1];
  assert.match(stop, /^C=77001; if \[ "\$\(ps -o command= -p \$C\)" = '/);
  assert.ok(stop.includes(`'${h.program} -d ${path.join(h.rootDir, 'home')} -f ${h.config}'`), 'compares the exact command line');
  assert.deepEqual(h.tun.status(), { state: 'off', error: null });
  assert.equal(fs.existsSync(path.join(h.dir, 'tun.pid')), false);

  // a core that ended by itself, its pid now another program's: the prompt is not used at all
  const g = tunHarness();
  g.tun.request();
  g.tun.sync({ wanted: true, profile });
  await g.tun.idle();
  g.world.alive.set(77001, '/usr/bin/other-program');
  g.tun.sync({ wanted: true, profile });
  await g.tun.idle();
  assert.deepEqual(g.tun.status(), { state: 'failed', error: 'TUN_START_FAILED', step: 'ready' });
  assert.equal(g.world.prompts.length, 1, 'no kill of a process that is not ours');
  // a stop that is cancelled keeps the core and says so
  const k = tunHarness();
  k.tun.request();
  k.tun.sync({ wanted: true, profile });
  await k.tun.idle();
  k.world.result = { ok: false, stdout: '', cancelled: true };
  k.tun.request();
  k.tun.sync({ wanted: false, profile });
  await k.tun.idle();
  assert.deepEqual(k.tun.status(), { state: 'failed', error: 'TUN_STOP_FAILED', step: 'authorization' });
  assert.deepEqual(failures(k), [{ kind: 'tun', event: 'stop-failed', error: 'TUN_STOP_FAILED', step: 'authorization' }]);
  assert.equal(k.tun.running, true);
});

test('the TUN core: refused while another tunnel carries the traffic; unsupported elsewhere; a core of an earlier run is taken over by its exact command line', async () => {
  const busy = tunHarness({ active: true });
  assert.equal(busy.tun.check(), 'TUN_IN_USE');
  assert.equal(tunHarness().tun.check(), null);
  const linux = tunHarness({ platform: 'linux' });
  assert.equal(linux.tun.check(), 'unsupported');
  linux.tun.sync({ wanted: true, profile });
  await linux.tun.idle();
  assert.deepEqual(linux.tun.status(), { state: 'unsupported', error: null });
  assert.equal(linux.world.prompts.length, 0);

  const h = tunHarness();
  fs.mkdirSync(h.dir, { recursive: true });
  const program = h.program;
  fs.writeFileSync(path.join(h.dir, 'tun.pid'), JSON.stringify({ pid: 88001, binary: program, port: 45700 }));
  assert.equal(h.tun.adopt(), false, 'no process: the file is removed');
  assert.equal(fs.existsSync(path.join(h.dir, 'tun.pid')), false);
  fs.writeFileSync(path.join(h.dir, 'tun.pid'), JSON.stringify({ pid: 88001, binary: program, port: 45700 }));
  h.world.alive.set(88001, 'something else entirely');
  assert.equal(h.tun.adopt(), false, 'a foreign command is not adopted');
  fs.writeFileSync(path.join(h.dir, 'tun.pid'), JSON.stringify({ pid: 88001, binary: program, port: 45700 }));
  h.world.alive.set(88001, `${program} -d ${path.join(h.rootDir, 'home')} -f ${h.config}`);
  assert.equal(h.tun.adopt(), true);
  assert.deepEqual(h.tun.status(), { state: 'ready', error: null });
  fs.writeFileSync(path.join(h.dir, 'tun.pid'), JSON.stringify({ pid: 88002, binary: '/tmp/evil/mihomo-1.0.0' }));
  fs.writeFileSync(path.join(h.dir, 'tun.pid'), JSON.stringify({ pid: 88003, binary: path.join(h.dir, 'mihomo-1.19.34') })); // the user-writable original is not ours either
  const original = tunHarness();
  original.world.alive.set(88003, `${path.join(original.dir, 'mihomo-1.19.34')} -d ${path.join(original.rootDir, 'home')} -f ${original.config}`);
  fs.writeFileSync(path.join(original.dir, 'tun.pid'), JSON.stringify({ pid: 88003, binary: path.join(original.dir, 'mihomo-1.19.34') }));
  assert.equal(original.tun.adopt(), false, 'only the root-owned copy is adopted');
  fs.writeFileSync(path.join(h.dir, 'tun.pid'), JSON.stringify({ pid: 88002, binary: '/tmp/evil/mihomo-1.0.0' }));
  const other = tunHarness();
  other.world.alive.set(88002, '/tmp/evil/mihomo-1.0.0 -d x -f y');
  assert.equal(other.tun.adopt(), false, 'not a program of this folder');
});

test('the TUN core: a program that fails the check as root ends with TUN_CORE_VERIFY_FAILED and nothing runs; a start without a pinned program is refused', async () => {
  const h = tunHarness({ answer: { ok: true, stdout: 'TUN_CORE_VERIFY_FAILED', cancelled: false } });
  h.tun.request();
  h.tun.sync({ wanted: true, profile });
  await h.tun.idle();
  assert.deepEqual(h.tun.status(), { state: 'failed', error: 'TUN_CORE_VERIFY_FAILED', step: 'verify' });
  assert.equal(h.tun.running, false);
  assert.equal(fs.existsSync(h.stage), false);
  assert.equal(fs.existsSync(path.join(h.dir, 'tun.pid')), false);
  assert.equal(h.world.prompts.length, 1);
  const bare = tunHarness();
  delete bare.binary.asset;
  bare.tun.request();
  bare.tun.sync({ wanted: true, profile });
  await bare.tun.idle();
  assert.deepEqual(bare.tun.status(), { state: 'failed', error: 'TUN_START_FAILED', step: 'program' });
  assert.equal(bare.world.prompts.length, 0, 'no prompt without a pin to check against');
});

test('the whole start script is valid for /bin/sh (a syntax error would run nothing of it) and starts the program, prints its pid and ends it with the server', async () => {
  const { execFileSync, spawnSync } = require('node:child_process');
  const base = fs.mkdtempSync(path.join(root, 'start-'));
  const has = name => spawnSync('/bin/sh', ['-c', `command -v ${name}`]).status === 0;
  const tools = { sha256: has('sha256sum') ? 'sha256sum' : 'shasum -a 256', size: process.platform === 'darwin' ? 'stat -f %z' : 'stat -c %s', chown: 'true' };
  const body = '#!/bin/sh\necho core-said-this\necho $$ > own-pid\necho started > marker\nexec sleep 30\n';
  const user = path.join(base, 'user home');
  fs.mkdirSync(path.join(user, 'rules'), { recursive: true });
  for (const name of ['geoip.metadb', 'rules/a.yaml', 'twin.yaml', 'cache.db', 'subscription']) fs.writeFileSync(path.join(user, name), `data of ${name}`);
  fs.symlinkSync('/etc/hosts', path.join(user, 'geosite.dat'));
  const seed = seedFiles([user, path.join(base, 'none')]);
  assert.deepEqual(seed.map(item => item.rel), ['geoip.metadb', 'rules/a.yaml'], 'geo and provider files; never the config, the cache or a symlink');
  const text = 'mixed-port: 1\n';
  const sha = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const source = path.join(base, 'source');
  const stage = path.join(base, 'stage.yaml');
  fs.writeFileSync(source, body);
  fs.writeFileSync(stage, text);
  const rootDir = path.join(base, "root dir's");
  const script = startScript({ tools, source, program: path.join(rootDir, 'mihomo-1.0.0'), rootDir, home: path.join(rootDir, 'home'), config: path.join(rootDir, 'home', 'tun.yaml'), stage, binarySha: sha(body), binarySize: Buffer.byteLength(body), configSha: sha(text), owner: 'me', serverPid: process.pid, seed, logFile: path.join(rootDir, 'core.log'), logOwner: 'me', scriptLog: path.join(rootDir, 'script.log') });
  assert.equal(spawnSync('/bin/sh', ['-n', '-c', script]).status, 0);
  assert.equal(spawnSync('/bin/sh', ['-n', '-c', stopScript({ pid: 77001, command: 'a b' })]).status, 0);
  const printed = execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' }).trim();
  assert.match(printed, /^\d+$/);
  const marker = path.join(rootDir, 'home', 'marker');
  for (let i = 0; i < 100 && !fs.existsSync(marker); i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(fs.existsSync(marker), true, 'the program ran');
  const pid = Number(printed);
  try {
    assert.equal(fs.readFileSync(path.join(rootDir, 'home', 'own-pid'), 'utf8').trim(), printed, 'the printed pid is the program');
    process.kill(pid, 'SIGHUP');
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.doesNotThrow(() => process.kill(pid, 0), 'it outlives the shell and a HUP');
  } finally { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  await new Promise(resolve => setTimeout(resolve, 2500)); // the watch ends at its next look, so nothing is left running
  for (const { rel } of seed) {
    assert.equal(fs.readFileSync(path.join(rootDir, 'home', rel), 'utf8'), `data of ${rel}`);
    assert.equal(fs.statSync(path.join(rootDir, 'home', rel)).mode & 0o777, 0o600);
  }
  assert.equal(fs.readFileSync(path.join(rootDir, 'core.log'), 'utf8'), 'core-said-this\n');
  assert.equal(fs.statSync(path.join(rootDir, 'core.log')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(rootDir, 'script.log')).mode & 0o777, 0o600);
  assert.equal(readMarks(path.join(rootDir, 'script.log'), 0), `copy program, check program, make core folder, copy data file 1, copy data file 2, copy config, check config, start core, core pid ${printed}`.split(', ').slice(-8).join(', '));
  // a failing command: the last step names it
  const broken = startScript({ tools, source: path.join(base, 'no-such-program'), program: path.join(rootDir, 'mihomo-1.0.0'), rootDir, home: path.join(rootDir, 'home'), config: path.join(rootDir, 'home', 'tun.yaml'), stage, binarySha: sha(body), binarySize: 1, configSha: sha(text), owner: 'me', serverPid: process.pid, scriptLog: path.join(rootDir, 'script.log'), logOwner: 'me' });
  assert.notEqual(spawnSync('/bin/sh', ['-c', broken]).status, 0);
  assert.equal(readMarks(path.join(rootDir, 'script.log'), 0), 'copy program');
  // a file that changed after the server read it stops the start
  fs.writeFileSync(stage, text);
  fs.writeFileSync(path.join(user, 'geoip.metadb'), 'other');
  assert.equal(execFileSync('/bin/sh', ['-c', startScript({ tools, source, program: path.join(rootDir, 'mihomo-1.0.0'), rootDir, home: path.join(rootDir, 'home'), config: path.join(rootDir, 'home', 'tun.yaml'), stage, binarySha: sha(body), binarySize: Buffer.byteLength(body), configSha: sha(text), owner: 'me', serverPid: 999999, seed })], { encoding: 'utf8' }).trim(), 'TUN_CORE_VERIFY_FAILED');
  if (process.platform === 'darwin') { // compiling runs nothing
    const file = path.join(base, 'start.applescript');
    fs.writeFileSync(file, `do shell script ${asQuote(script)} with administrator privileges\n`);
    execFileSync('/usr/bin/osacompile', ['-o', path.join(base, 'start.scpt'), file]);
  }
});

test('what the password prompt said: the number, whether it was not authorized, and a message with no path, address or name', async () => {
  const failed = (stderr, error = new Error('x')) => promptFailure(error, stderr);
  assert.deepEqual(failed('0:99: execution error: User canceled. (-128)\n'), { number: -128, message: 'User canceled.', cancelled: true, timedOut: false });
  for (const number of [-60005, -60006, -60007, -1712]) assert.equal(failed(`execution error: Refused. (${number})`).cancelled, true, String(number));
  const script = failed("0:5: execution error: sh: line 1: syntax error near unexpected token `;'\nsh: line 1: `set -e; /Users/someone/x' (2)\n");
  assert.deepEqual([script.number, script.cancelled], [2, false]);
  assert.doesNotMatch(script.message, /Users|someone/);
  assert.equal(failed('', Object.assign(new Error('killed'), { killed: true })).cancelled, true);
  assert.equal(failed('', Object.assign(new Error('gone'), { code: 'ENOENT' })).message, 'ENOENT');
  const cleaned = safeMessage("cp: /Users/a b/My Folder/file: No such file 203.0.113.7 link.example.com fe80::1:2 'secret word' 0123456789abcdef0123\nsecond line");
  assert.doesNotMatch(cleaned, /Users|Folder|203|example|fe80|secret|0123456789|second/);
  assert.match(cleaned, /No such file/);
  const answer = await privilegedDefault('true', (command, args, options, done) => done(new Error('x'), '', 'execution error: The administrator user name or password was incorrect. (-60007)'));
  assert.deepEqual([answer.ok, answer.number, answer.cancelled], [false, -60007, true]);
  assert.deepEqual(await privilegedDefault('true', (command, args, options, done) => done(null, '123\n', '')), { ok: true, stdout: '123', cancelled: false });
});

test('the TUN core: every failed step is in the status, the VPN log and the server log, without profile text or paths', async () => {
  const thrown = code => async () => { throw Object.assign(new Error('/Users/someone/private 203.0.113.9'), { code }); };
  const cases = [
    ['port', { options: { freePort: thrown('EADDRNOTAVAIL') } }, profile],
    ['excludes', { options: { excludes: thrown('EBOOM') } }, profile],
    ['config', {}, { text: 'just: a\nsecret-value: hunter2\n' }],
    ['stage', { options: { dir: '/dev/null/nowhere' } }, profile],
    ['authorization', { answer: { ok: false, stdout: '', cancelled: false, number: -10004, message: 'A privilege violation occurred.' } }, profile],
    ['script', { answer: { ok: false, stdout: '', cancelled: false, number: 2, message: 'sh: line <path>' } }, profile],
    ['script', { answer: { ok: true, stdout: '', cancelled: false } }, profile],
    ['internal', { options: { privileged: async () => ({ ok: true, stdout: '77001' }), controller: thrown('ECONTROL') } }, profile],
  ];
  for (const [step, setup, used] of cases) {
    const h = tunHarness(setup);
    if (step === 'internal') h.world.alive.set(77001, `${h.program} -d ${path.join(h.rootDir, 'home')} -f ${h.config}`);
    h.tun.request();
    h.tun.sync({ wanted: true, profile: used });
    await h.tun.idle();
    assert.equal(h.tun.status().step, step);
    assert.equal(h.tun.status().error, 'TUN_START_FAILED', step);
    assert.equal(failures(h).length, 1, step);
    assert.equal(failures(h)[0].step, step);
    assert.equal(h.world.warnings.length, 1, step);
    assert.doesNotMatch(JSON.stringify([h.world.notes, h.world.warnings]), /someone|203\.0|hunter2|secret-value/, step);
  }
  const slow = tunHarness();
  slow.world.version = false;
  let clock = 0;
  const h = tunHarness({ options: { now: () => (clock += 30_000), controller: async () => null } });
  h.tun.request();
  h.tun.sync({ wanted: true, profile });
  await h.tun.idle();
  assert.deepEqual(h.tun.status(), { state: 'failed', error: 'TUN_START_FAILED', step: 'ready' });
  assert.deepEqual(failures(h), [{ kind: 'tun', event: 'start-failed', error: 'TUN_START_FAILED', step: 'ready', message: 'The core did not answer in time' }]);
  h.tun.request();
  assert.deepEqual(h.tun.status(), { state: 'off', error: null }, 'a new request clears the reason');

  // the real log keeps the fields
  const log = createVpnLog({ dir: fs.mkdtempSync(path.join(root, 'vlog-')) });
  assert.equal(log.engine('tun', { event: 'start-failed', error: 'TUN_START_FAILED', step: 'script', number: 2, message: 'm' }), true);
  assert.deepEqual((({ t, ...line }) => line)(log.read({ kind: 'tun' })[0]), { src: 'engine', kind: 'tun', event: 'start-failed', error: 'TUN_START_FAILED', step: 'script', number: 2, message: 'm' });
});

test('what the core said: the last error line, only words of the list, never an address, a host, a node name or a secret', () => {
  const dir = fs.mkdtempSync(path.join(root, 'log-'));
  const file = path.join(dir, 'core.log');
  assert.equal(readCoreError(file), '');
  fs.writeFileSync(file, 'time="x" level=info msg="Can\'t find MMDB, start download"\ntime="x" level=fatal msg="Parse config error: rules[0] [GEOIP,CN,DIRECT] error: can\'t download MMDB: Get \\"http://203.0.113.5:1/geoip.metadb\\": context deadline exceeded"\n');
  const said = readCoreError(file);
  assert.match(said, /^Parse config error: .*can't download MMDB: Get .* context deadline exceeded$/);
  assert.doesNotMatch(said, /203|http|GEOIP,CN/);
  const cleaned = cleanCoreText('proxy HongKong-01 \u9999\u6e2f dial node.example.com 203.0.113.9 password=hunter2 uuid 1234-abcd user@host failed');
  assert.equal(cleaned, 'proxy … dial … failed');
});

test('the TUN core: a core that ends says why in the status and the log; one look without its command line does not count as ended', async () => {
  let looks = 0;
  const h = tunHarness({ options: { controller: async () => (looks > 3 ? { status: 200 } : null), commandOf: () => { looks += 1; return looks < 4 ? 'sh -c x' : `${path.join(h.rootDir, 'mihomo-1.19.34')} -d ${path.join(h.rootDir, 'home')} -f ${h.config}`; } } });
  h.tun.request();
  h.tun.sync({ wanted: true, profile });
  await h.tun.idle();
  assert.equal(h.tun.status().state, 'ready');

  const dead = tunHarness({ options: { controller: async () => null, commandOf: () => null } });
  fs.mkdirSync(dead.rootDir, { recursive: true });
  fs.writeFileSync(path.join(dead.rootDir, 'core.log'), 'time="x" level=fatal msg="can\'t initial GeoIP: connection refused"\n');
  dead.tun.request();
  dead.tun.sync({ wanted: true, profile });
  await dead.tun.idle();
  assert.deepEqual(dead.tun.status(), { state: 'failed', error: 'TUN_START_FAILED', step: 'ready', detail: "can't initial GeoIP: connection refused" });
  assert.equal(failures(dead)[0].output, "can't initial GeoIP: connection refused");
  assert.equal(dead.world.notes.find(note => note.event === 'core-ended').output, "can't initial GeoIP: connection refused");
});

test('the TUN core: every step of a start and a stop is in the VPN log and the server log, with no address, name or path', async () => {
  const lines = [];
  const h = tunHarness();
  const traced = tunHarness({ options: { log: { warn: () => {}, log: line => lines.push(line) } } });
  for (const one of [h, traced]) {
    one.tun.request();
    one.tun.sync({ wanted: true, profile });
    await one.tun.idle();
    one.tun.request();
    one.tun.sync({ wanted: false, profile });
    await one.tun.idle();
  }
  const seen = h.world.notes.map(note => [note.event, note.step, note.result].filter(Boolean).join(' '));
  assert.deepEqual(seen, ['requested', 'start', ...['port', 'excludes', 'config', 'stage', 'data', 'authorization'].flatMap(name => [`step ${name} begin`, `step ${name} ok`]), 'script ok',
    'step ready begin', 'step ready ok', 'ready', 'requested', 'stop', 'step authorization begin', 'step authorization ok', 'stopped']);
  assert.ok(h.world.notes.filter(note => note.result === 'ok' && note.event === 'step').every(note => Number.isFinite(note.ms)));
  assert.equal(h.world.notes.find(note => note.step === 'excludes' && note.result === 'ok').info, '1 addresses, 1 names');
  assert.equal(lines.length, seen.length, 'one server line each');
  assert.doesNotMatch(JSON.stringify([h.world.notes, lines]), /203\.0\.113|link\.example|password|secret|\/var\/|\/tmp\/|Users/);
  const log = createVpnLog({ dir: fs.mkdtempSync(path.join(root, 'vlog-')) });
  for (const { kind, ...fields } of h.world.notes) assert.equal(log.engine(kind, fields), true);
  assert.deepEqual(log.read({ kind: 'tun' }).map(line => line.event), h.world.notes.map(note => note.event));
});

test('the root preparation script: copies the program and config into the root folder, keeps only a copy that matches its pin, and stops on a mismatch', () => {
  const { execFileSync } = require('node:child_process');
  const base = fs.mkdtempSync(path.join(root, 'prep-'));
  const me = `${process.getuid()}:${process.getgid()}`;
  // Portable tools: the macOS paths of the real script do not exist on Linux; chown is a no-op because the owner is the current user.
  const has = name => require('node:child_process').spawnSync('/bin/sh', ['-c', `command -v ${name}`]).status === 0;
  const tools = { sha256: has('sha256sum') ? 'sha256sum' : 'shasum -a 256', size: process.platform === 'darwin' ? 'stat -f %z' : 'stat -c %s', chown: 'true' };
  const body = Buffer.from('#!/bin/sh\nexit 0\n');
  const text = 'mixed-port: 1\n';
  const sha = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const source = path.join(base, 'src');
  const stage = path.join(base, 'stage.yaml');
  const rootDir = path.join(base, 'tun-core');
  const make = (binarySha, configSha) => prepareScript({ source, program: path.join(rootDir, 'mihomo-1.0.0'), rootDir, home: path.join(rootDir, 'home'), config: path.join(rootDir, 'home', 'tun.yaml'), stage, binarySha, binarySize: body.length, configSha, owner: me, tools });
  const run = script => execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' }).trim();
  fs.writeFileSync(source, body);
  fs.writeFileSync(stage, text, { mode: 0o600 });
  assert.equal(run(make('0'.repeat(64), sha(text))), 'TUN_CORE_VERIFY_FAILED', 'a program that differs from the pin');
  assert.equal(fs.existsSync(path.join(rootDir, 'mihomo-1.0.0')), false, 'and no copy is left to run');
  assert.equal(fs.existsSync(path.join(rootDir, 'mihomo-1.0.0.new')), false);
  assert.equal(run(make(sha(body), '0'.repeat(64))), 'TUN_CORE_VERIFY_FAILED', 'a config that differs from what we wrote');
  assert.equal(fs.existsSync(path.join(rootDir, 'home', 'tun.yaml')), false);
  fs.writeFileSync(stage, text, { mode: 0o600 });
  assert.equal(run(make(sha(body), sha(text))), '');
  assert.equal(fs.statSync(path.join(rootDir, 'mihomo-1.0.0')).mode & 0o777, 0o755);
  assert.equal(fs.statSync(rootDir).mode & 0o777, 0o755);
  assert.equal(fs.statSync(path.join(rootDir, 'home')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(rootDir, 'home', 'tun.yaml')).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(rootDir, 'home', 'tun.yaml'), 'utf8'), text);
  assert.equal(fs.existsSync(stage), false, 'the staged config is removed');
});

test('the scripts quote their arguments', () => {
  const script = startScript({ source: '/s/src', program: "/p/it's/mihomo-1.0.0", rootDir: '/r', home: '/h o/me', config: '/h o/me/c.yaml', stage: '/s/stage', binarySha: 'x', binarySize: 1, configSha: 'y', serverPid: 7 });
  assert.ok(script.includes(`'/p/it'\\''s/mihomo-1.0.0'`));
  assert.ok(script.includes("'/h o/me'"));
  assert.match(stopScript({ pid: '12; reboot', command: 'x' }), /^C=NaN|^C=/);
  assert.ok(!stopScript({ pid: 12, command: "a'b" }).includes("a'b'"));
});

// ---- The lifecycle and the routes ----
const pump = async (core, times = 3) => { for (let i = 0; i < times; i += 1) { await core.tick(); await new Promise(resolve => setImmediate(resolve)); } };
function lifecycle({ setting = {}, withSystem = true, withTun = true, network, tunOptions = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'core-'));
  const clock = { now: Date.parse('2026-12-14T10:00:00Z') };
  const spawned = [];
  const applied = [];
  const world = { version: true, accepts: true, active: false, iface: 'en0', prompts: [] };
  const spawn = (binaryPath, args) => {
    const child = new EventEmitter();
    child.pid = 60000 + spawned.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = signal => { child.killedWith = signal; setImmediate(() => child.emit('exit', null, signal)); return true; };
    spawned.push({ args, child, config: YAML.parse(fs.readFileSync(args[3], 'utf8')) });
    return child;
  };
  const controller = async (run, method, urlPath) => (urlPath === '/version' && world.version ? { status: 200, json: {} } : (urlPath === '/version' ? null : { status: 404, json: null }));
  const binary = { supported: true, canDownload: true, path: path.join(dir, 'mihomo-1.19.34'), asset: { binary_sha256: 'b'.repeat(64), binary_size: 99 }, ready: async () => true, ensure: () => null, status: () => ({ state: 'ready', version: '1.19.34' }) };
  const fake = network || fakeNetwork();
  const systemProxy = withSystem ? createSystemProxy({ dir, run: fake.run, platform: 'darwin' }) : null;
  const tunCore = withTun ? createTunCore({
    dir, binary, rootDir: path.join(dir, 'root-owned'), platform: 'darwin', serverPid: 4242,
    privileged: async script => { world.prompts.push(script); if (/echo \$C$/.test(script)) { tunCore.__alive = true; return { ok: true, stdout: '77001', cancelled: false }; } tunCore.__alive = false; return { ok: true, stdout: '', cancelled: false }; },
    commandOf: pid => (pid === 77001 && tunCore.__alive ? `${path.join(dir, 'root-owned', 'mihomo-1.19.34')} -d ${path.join(dir, 'root-owned', 'home')} -f ${path.join(dir, 'root-owned', 'home', 'tun.yaml')}` : null),
    freePort: async () => 45900, controller, excludes: async () => ({ cidrs: [], hosts: [] }), tunActive: () => world.active, later: fn => setImmediate(fn), log: { warn: () => {} }, ...tunOptions,
  }) : null;
  const proxySetting = memoryProxySetting(setting);
  const core = createVpnCore({
    dir, binary, profile: () => ({ text: PROFILE, sha256: 'p1' }),
    now: () => clock.now, timers: { setInterval: () => ({}), clearInterval: () => {} }, spawn, controller,
    freePort: (() => { let next = 45678; return async () => next++; })(), portFree: async () => true, portAccepts: async () => world.accepts,
    commandOf: () => null, kill: () => {}, log: { warn: () => {}, log: () => {}, error: () => {} }, kick: () => {}, later: () => {},
    proxySetting, engineProxy: { activate: port => applied.push(port), deactivate: () => applied.push(null) },
    systemProxy, tun: tunCore, physicalInterface: () => world.iface,
  });
  return { core, dir, spawned, applied, world, fake, proxySetting, systemProxy, tun: tunCore, binary };
}

test('the system mode: applied only while the core is ready, restored when it leaves ready, on a mode change, on switch off and at the server\'s exit', async () => {
  const h = lifecycle();
  const before = snapshot(h.fake.net);
  h.core.setProxyMode('system');
  assert.equal(h.core.proxyStatus().mode, 'system');
  assert.equal(h.core.proxyStatus().system_proxy.state, 'off', 'the switch is off: nothing changes');
  h.core.setProxyEnabled(true);
  assert.equal(h.core.proxyStatus().system_proxy.state, 'starting');
  h.world.accepts = false;
  await h.core.tick();
  assert.deepEqual(snapshot(h.fake.net), before, 'the core is not ready: the computer\'s settings are untouched');
  h.world.accepts = true;
  await h.core.tick();
  const status = h.core.proxyStatus();
  assert.equal(status.state, 'ready');
  assert.deepEqual(status.system_proxy, { state: 'on', error: null });
  assert.equal(h.fake.net['Wi-Fi'].web.port, h.spawned[0].config['mixed-port'], 'the core\'s mixed port');
  assert.deepEqual(h.applied.filter(Boolean), [h.spawned[0].config['mixed-port']], 'the engine\'s own traffic follows the proxy too');
  // the core stops answering and is stopped: the settings come back
  h.core.setProxyEnabled(false);
  await pump(h.core, 1);
  assert.deepEqual(snapshot(h.fake.net), before, 'switch off');
  assert.equal(h.core.proxyStatus().system_proxy.state, 'off');
  // on again, then a mode change
  h.core.setProxyEnabled(true);
  await pump(h.core);
  assert.equal(h.core.proxyStatus().system_proxy.state, 'on');
  h.core.setProxyMode('process');
  await pump(h.core);
  assert.deepEqual(snapshot(h.fake.net), before, 'mode change');
  // the server's exit
  h.core.setProxyMode('system');
  await pump(h.core);
  assert.equal(h.core.proxyStatus().system_proxy.state, 'on');
  h.core.shutdownSync();
  assert.deepEqual(snapshot(h.fake.net), before, 'server exit');
  assert.equal(fs.existsSync(h.systemProxy.file), false);
});

test('the system mode: the core ending restores at once; a crash is recovered at the next start; another proxy needs force', async () => {
  const h = lifecycle();
  const before = snapshot(h.fake.net);
  h.core.setProxy({ enabled: true, mode: 'system' });
  await h.core.tick(); await h.core.tick();
  assert.equal(h.core.proxyStatus().system_proxy.state, 'on');
  h.spawned[0].child.emit('exit', 1, null); // the core dies
  assert.deepEqual(snapshot(h.fake.net), before, 'restored when the core is gone, not at the next tick');
  assert.notEqual(h.core.proxyStatus().state, 'ready');

  // the process ended without restoring: the next one puts it back (start)
  const k = lifecycle({ setting: { enabled: true, mode: 'system' } });
  const prior = snapshot(k.fake.net);
  k.systemProxy.apply(17890);
  assert.notDeepEqual(snapshot(k.fake.net), prior);
  const fresh = createSystemProxy({ dir: k.dir, run: k.fake.run, platform: 'darwin' });
  const restarted = createVpnCore({
    dir: k.dir, binary: k.binary, profile: () => ({ text: PROFILE, sha256: 'p1' }),
    timers: { setInterval: () => ({}), clearInterval: () => {} }, commandOf: () => null, kick: () => {}, log: { warn: () => {} },
    proxySetting: memoryProxySetting({ enabled: true, mode: 'system' }), systemProxy: fresh,
  });
  restarted.start();
  assert.deepEqual(snapshot(k.fake.net), prior, 'recovered at start');
  restarted.stop();

  const busy = lifecycle({ network: fakeNetwork({ initial: { Ethernet: { web: { enabled: true, server: '10.9.9.9', port: 3128 } } } }) });
  const own = snapshot(busy.fake.net);
  assert.throws(() => busy.core.setProxy({ enabled: true, mode: 'system' }), { code: 'SYSTEM_PROXY_IN_USE', statusCode: 409 });
  assert.equal(busy.proxySetting.read().enabled, false, 'nothing was stored');
  assert.deepEqual(snapshot(busy.fake.net), own);
  busy.core.setProxy({ enabled: true, mode: 'system', force: true });
  await busy.core.tick(); await busy.core.tick();
  assert.equal(busy.core.proxyStatus().system_proxy.state, 'on');
  busy.core.setProxyEnabled(false);
  await busy.core.tick();
  assert.deepEqual(snapshot(busy.fake.net), own, 'their values come back');
  const auth = lifecycle({ network: fakeNetwork({ initial: { Ethernet: { web: { enabled: true, server: 'p', port: 1, auth: true } } } }) });
  assert.throws(() => auth.core.setProxy({ enabled: true, mode: 'system', force: true }), { code: 'SYSTEM_PROXY_AUTH' });
});

test('the system mode: a failing networksetup is `failed` with a short code and the settings are restored', async () => {
  const fake = fakeNetwork();
  const before = snapshot(fake.net);
  let denied = true;
  const run = (command, args) => { if (denied && args[0] === '-setsecurewebproxy') throw new Error('/secret/path denied'); return fake.run(command, args); };
  const h = lifecycle({ network: { ...fake, run } });
  h.core.setProxy({ enabled: true, mode: 'system' });
  await h.core.tick(); await h.core.tick();
  const status = h.core.proxyStatus();
  assert.deepEqual(status.system_proxy, { state: 'failed', error: 'SYSTEM_PROXY_FAILED' });
  assert.deepEqual(snapshot(fake.net), before);
  assert.ok(!JSON.stringify(status).includes('/secret/path'));
  denied = false;
  h.core.setProxyMode('system'); // asked again
  await h.core.tick();
  assert.equal(h.core.proxyStatus().system_proxy.state, 'on');
});

test('the TUN mode: the engine\'s own variables stay unchanged, the core binds to the real interface, the core starts when the proxy core is ready and stops with the mode', async () => {
  const h = lifecycle();
  h.core.setProxy({ enabled: true, mode: 'tun' });
  assert.equal(h.core.proxyStatus().tun.state, 'off', 'the prompt is not shown by the request, only by the next look');
  await h.core.tick();
  await h.tun.idle();
  assert.equal(h.world.prompts.length, 0, 'not before the proxy core is ready');
  await h.core.tick();
  await h.tun.idle();
  const status = h.core.proxyStatus();
  assert.equal(status.mode, 'tun');
  assert.equal(status.state, 'ready');
  assert.deepEqual(status.tun, { state: 'ready', error: null });
  assert.equal(h.world.prompts.length, 1);
  assert.equal(h.spawned[0].config['interface-name'], 'en0', 'the core\'s own connections leave through the real interface');
  assert.equal(h.spawned[0].config.tun, undefined, 'the twin has no tun: it is not root');
  assert.deepEqual(h.applied.filter(Boolean), [], 'the tunnel carries the engine\'s traffic: its variables are not changed');
  assert.deepEqual(Object.keys(status.tun).sort(), ['error', 'state']);
  // the person leaves the mode: the tunnel is stopped through the prompt, the twin is bound no more
  h.core.setProxyMode('process');
  await h.core.tick();
  await h.tun.idle();
  assert.equal(h.world.prompts.length, 2);
  assert.match(h.world.prompts[1], /^C=77001;/);
  assert.equal(h.core.proxyStatus().tun.state, 'off');
  await pump(h.core, 4);
  const last = h.spawned.at(-1);
  assert.equal(last.config['interface-name'], undefined);
  assert.equal(h.applied.filter(Boolean).length > 0, true, 'the process mode is back');
});

test('the TUN mode: another tunnel refuses it (TUN_IN_USE); a cancelled prompt is TUN_NOT_AUTHORIZED; at a new start a stored TUN mode without a core is stored as process', async () => {
  const h = lifecycle();
  h.world.active = true;
  assert.throws(() => h.core.setProxy({ enabled: true, mode: 'tun' }), { code: 'TUN_IN_USE', statusCode: 409 });
  assert.equal(h.proxySetting.read().mode, 'process');
  h.world.active = false;
  const c = lifecycle({ tunOptions: { privileged: async () => ({ ok: false, stdout: '', cancelled: true }) } });
  c.core.setProxy({ enabled: true, mode: 'tun' });
  await c.core.tick(); await c.core.tick(); await c.tun.idle();
  assert.deepEqual(c.core.proxyStatus().tun, { state: 'failed', error: 'TUN_NOT_AUTHORIZED', step: 'authorization' });
  assert.equal(c.core.proxyStatus().state, 'ready', 'the proxy core itself is not affected');
  const stored = lifecycle({ setting: { enabled: true, mode: 'tun' } });
  stored.core.start();
  assert.equal(stored.proxySetting.read().mode, 'process');
  stored.core.stop();
});

test('the modes are unavailable where the engine cannot run them: 409 VPN_PROXY_MODE_UNAVAILABLE, status `unsupported`, off always works', () => {
  const h = lifecycle({ withSystem: false, withTun: false });
  const status = h.core.proxyStatus();
  assert.equal(status.mode, 'process');
  assert.deepEqual(status.system_proxy, { state: 'unsupported', error: null });
  assert.deepEqual(status.tun, { state: 'unsupported', error: null });
  assert.throws(() => h.core.setProxyMode('system'), { code: 'VPN_PROXY_MODE_UNAVAILABLE', statusCode: 409 });
  assert.throws(() => h.core.setProxyMode('tun'), { code: 'VPN_PROXY_MODE_UNAVAILABLE', statusCode: 409 });
  assert.throws(() => h.core.setProxyMode('vpn'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
  assert.throws(() => h.core.setProxy({ force: 'yes' }), { code: 'VPN_PROXY_INVALID' });
  h.core.setProxyMode('process');
  h.core.setProxyEnabled(false);
  const stale = lifecycle({ withSystem: false, withTun: false, setting: { enabled: true, mode: 'tun' } });
  assert.equal(stale.core.proxyStatus().mode, 'process', 'a stored mode this engine cannot run counts as process');
});

test('the setting: mode is stored with the row, a missing mode is process, and process leaves no mode in the row', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const setting = createProxySetting({ db });
  const row = () => db.prepare('SELECT value FROM system_state WHERE key = ?').get('vpn_engine_proxy_v1');
  setting.write({ enabled: true });
  assert.deepEqual(JSON.parse(row().value), { enabled: true, port: null });
  assert.equal(setting.read().mode, 'process');
  setting.write({ mode: 'tun' });
  assert.deepEqual(JSON.parse(row().value), { enabled: true, port: null, mode: 'tun' });
  assert.equal(setting.read().mode, 'tun');
  setting.write({ enabled: false });
  assert.equal(setting.read().mode, 'tun', 'the mode survives a switch off');
  assert.throws(() => setting.write({ mode: 'vpn' }), TypeError);
  setting.write({ mode: 'process' });
  assert.equal(row(), undefined, 'the default again: no row');
  db.prepare('INSERT INTO system_state (key, value) VALUES (?, ?)').run('vpn_engine_proxy_v1', JSON.stringify({ enabled: true, mode: 'bogus' }));
  assert.equal(setting.read().mode, 'process');
  db.close();
});

test('the route: { proxy_mode, force } is passed on and the refusals are 409 with their codes', async () => {
  const h = lifecycle({ network: fakeNetwork({ initial: { Ethernet: { web: { enabled: true, server: '10.9.9.9', port: 3128 } } } }) });
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: 'me' } }; next(); });
  app.use('/api/vpn/engine-core', createVpnPageEngineCoreRouter({ core: h.core, requireAuth: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const call = async body => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/vpn/engine-core`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    const refused = await call({ proxy_enabled: true, proxy_mode: 'system' });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'SYSTEM_PROXY_IN_USE');
    assert.equal((await call({ proxy_mode: 'vpn' })).body.error, 'VPN_PROXY_INVALID');
    assert.equal((await call({ proxy_enabled: true, proxy_mode: 'system', force: 'yes' })).body.error, 'VPN_PROXY_INVALID');
    const forced = await call({ proxy_enabled: true, proxy_mode: 'system', force: true });
    assert.equal(forced.status, 200);
    assert.equal(forced.body.proxy.mode, 'system');
    assert.equal(forced.body.proxy.enabled, true);
    h.world.active = true;
    const tun = await call({ proxy_mode: 'tun' });
    assert.equal(tun.status, 409);
    assert.equal(tun.body.error, 'TUN_IN_USE');
    const plain = await call({ proxy_mode: 'process' });
    assert.equal(plain.status, 200);
    assert.equal(plain.body.proxy.mode, 'process');
    assert.ok(!JSON.stringify(plain.body.proxy).includes(h.dir), 'no path in the status');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
