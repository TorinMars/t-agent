// One real run of the engine's twin core ("Tests" in docs/design/vpn-engine-core.md), opt-in: TAGENT_VPN_CORE_REAL=1 (skipped otherwise, and never in CI).
// It downloads the pinned mihomo program of this system from GitHub into a temporary folder (checked against scripts/vpn-core.json), starts the twin
// through services/vpn-core.js with a made-up profile whose "nodes" are tiny HTTP proxies this test runs on 127.0.0.1 (a fast one, a slow one and a
// dead port) and whose test address and provider addresses are a local server, and checks: the delay tests and mihomo's choice (`now`) pushed as
// `vpn-nodes`, the provider files with the hashes of what was served, no listening port but the controller, and the clean stop with its config removed;
// then the engine proxy: the same program with the switch on is ready, listens on 127.0.0.1 only, and an HTTP request through its mixed-port reaches a local server.
// Nothing of the person's data is used. Run: TAGENT_VPN_CORE_REAL=1 npm run test:quick -- --timeout 600 test/vpn-core-real.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const enabled = process.env.TAGENT_VPN_CORE_REAL === '1';
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const md5 = value => crypto.createHash('md5').update(value).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

// A forward proxy for mihomo's `type: http` outbound (CONNECT), `delayMs` before it answers; `user:pass` required when given.
function proxyServer({ delayMs = 0, auth = null } = {}) {
  const sockets = new Set();
  const server = http.createServer((req, res) => { res.writeHead(405); res.end(); });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.connects = [];
  server.on('connect', (req, client, head) => {
    server.connects.push({ from: req.socket.remoteAddress, target: req.url });
    if (auth && req.headers['proxy-authorization'] !== `Basic ${Buffer.from(auth).toString('base64')}`) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      return;
    }
    const [host, port] = req.url.split(':');
    setTimeout(() => {
      const upstream = net.connect(Number(port), host, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      sockets.add(upstream);
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    }, delayMs);
  });
  server.closeAll = () => new Promise(resolve => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); });
  return server;
}

test('the real twin: download, delay tests and choice, provider files, no inbound port, clean stop', { skip: !enabled && 'set TAGENT_VPN_CORE_REAL=1 to run the real mihomo program' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-core-real-'));
  const report = [];
  const note = line => { report.push(line); t.diagnostic(line); };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // The local "internet": the test address and the two providers.
  const nodesYaml = 'proxies:\n  - { name: extra-1, type: http, server: 127.0.0.1, port: 1 }\n';
  const rulesYaml = 'payload:\n  - example.test\n  - +.example.invalid\n';
  const web = http.createServer((req, res) => {
    if (req.url === '/generate_204') { res.writeHead(204); res.end(); return; }
    if (req.url === '/nodes.yaml') { res.writeHead(200, { 'Content-Type': 'text/yaml' }); res.end(nodesYaml); return; }
    if (req.url === '/rules.yaml') { res.writeHead(200, { 'Content-Type': 'text/yaml' }); res.end(rulesYaml); return; }
    res.writeHead(404); res.end();
  });
  const password = 'real-run-node-password-7f3a';
  const fast = proxyServer({ auth: `node:${password}` });
  const slow = proxyServer({ delayMs: 400 });
  const webPort = await listen(web);
  const fastPort = await listen(fast);
  const slowPort = await listen(slow);
  const deadServer = net.createServer();
  const deadPort = await listen(deadServer);
  await new Promise(resolve => deadServer.close(resolve)); // nothing listens there now
  t.after(async () => { web.closeAllConnections(); await new Promise(resolve => web.close(resolve)); await fast.closeAll(); await slow.closeAll(); });

  const base = `http://127.0.0.1:${webPort}`;
  const profile = [
    'mixed-port: 17890',
    'allow-lan: true',
    'external-controller: 0.0.0.0:19090',
    'tun: { enable: true, stack: gvisor }',
    'proxies:',
    `  - { name: fast, type: http, server: 127.0.0.1, port: ${fastPort}, username: node, password: "${password}" }`,
    `  - { name: slow, type: http, server: 127.0.0.1, port: ${slowPort} }`,
    `  - { name: dead, type: http, server: 127.0.0.1, port: ${deadPort} }`,
    'proxy-providers:',
    `  extra: { type: http, url: "${base}/nodes.yaml", path: ./providers/extra.yaml, interval: 3600 }`,
    'rule-providers:',
    `  local: { type: http, behavior: domain, url: "${base}/rules.yaml", interval: 86400 }`,
    'proxy-groups:',
    `  - { name: Auto, type: url-test, proxies: [slow, dead, fast], url: "${base}/generate_204", interval: 300, tolerance: 10 }`,
    `  - { name: Backup, type: fallback, proxies: [dead, slow, fast], url: "${base}/generate_204", interval: 300 }`,
    '  - { name: Proxy, type: select, proxies: [Auto, Backup, DIRECT], use: [extra] }',
    'rules:',
    '  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
    '  - RULE-SET,local,Proxy',
    '  - MATCH,DIRECT',
    '',
  ].join('\n');

  const { createCoreBinary } = require('../services/vpn-core-binary');
  const { createVpnCore } = require('../services/vpn-core');
  const dir = path.join(root, 'vpn-core');
  const binary = createCoreBinary({ dir });
  assert.ok(binary.supported, `mihomo is pinned for ${process.platform}-${process.arch}`);
  const emitted = [];
  const logs = [];
  const log = { warn: line => logs.push(String(line)), log: line => logs.push(String(line)), error: line => logs.push(String(line)) };
  const core = createVpnCore({
    dir, binary, log,
    profile: () => ({ text: profile, sha256: sha256(profile) }),
    owner: () => 'me',
    emit: (topic, options) => emitted.push({ topic, ...options }),
    timers: { setInterval: () => null, clearInterval: () => {} },
    kick: () => {},
  });
  t.after(() => core.shutdownSync());

  // The download.
  const startedAt = Date.now();
  core.phoneVpn();
  for (let i = 0; i < 600 && binary.status().state !== 'ready'; i += 1) {
    await core.tick();
    const status = binary.status();
    if (status.state === 'failed') assert.fail(`the download failed: ${status.error}`);
    await sleep(500);
  }
  assert.equal(binary.status().state, 'ready');
  note(`downloaded ${binary.asset.file} (${binary.asset.size} bytes, sha256 ${binary.asset.sha256.slice(0, 12)}…) in ${Math.round((Date.now() - startedAt) / 1000)} s; program ${binary.asset.binary_size} bytes, mode ${(fs.statSync(binary.path).mode & 0o777).toString(8)}`);
  note(execFileSync(binary.path, ['-v'], { encoding: 'utf8' }).split('\n')[0]);

  // The twin: started, ready, tested.
  for (let i = 0; i < 240 && !emitted.length; i += 1) {
    core.phoneVpn();
    await core.tick();
    await sleep(500);
  }
  const run = core.state.run;
  assert.ok(run && run.ready, `the twin runs: ${JSON.stringify(core.status())}`);
  note(`twin pid ${run.pid}, controller 127.0.0.1:${run.port}`);
  assert.equal(fs.statSync(core.paths.configPath).mode & 0o777, 0o600);
  assert.equal(emitted.length, 1, 'one push');
  assert.equal(emitted[0].topic, 'vpn-nodes');
  assert.deepEqual(emitted[0].data.groups, { Auto: 'fast', Backup: 'slow' }, 'url-test: the fastest; fallback: the first alive in order');
  assert.deepEqual(core.state.alive.Auto.slice().sort(), ['fast', 'slow'], 'the dead node did not answer');
  note(`vpn-nodes: ${JSON.stringify(emitted[0].data)}; alive Auto ${JSON.stringify(core.state.alive.Auto)}, Backup ${JSON.stringify(core.state.alive.Backup)}`);
  // The twin dialled the local nodes itself (127.0.0.1 never goes through this computer's own proxy: mihomo does not read the system proxy
  // settings and the twin's environment has no proxy variables), and each node reached the local test address.
  const { detectHostProxy } = require('../services/vpn-core-host');
  note(`this computer's own proxy (status host_proxy): ${JSON.stringify(detectHostProxy({ ownPrograms: [binary.path] }))}`);
  for (const [name, server] of [['fast', fast], ['slow', slow]]) {
    assert.ok(server.connects.length > 0, `${name} was used`);
    assert.ok(server.connects.every(c => c.from === '127.0.0.1' && c.target === `127.0.0.1:${webPort}`), `${name}: direct from 127.0.0.1 to the local test address`);
  }
  note(`CONNECTs: fast ${fast.connects.length}, slow ${slow.connects.length}, all from 127.0.0.1 to 127.0.0.1:${webPort}`);
  const proxies = await require('../services/vpn-core').controllerCall(run, 'GET', '/proxies');
  for (const name of ['fast', 'slow', 'dead']) {
    const history = proxies.json.proxies[name].history || [];
    note(`  ${name}: last delay ${history.length ? history[history.length - 1].delay : 'none'} ms`);
  }

  // The provider files, as served.
  const home = core.paths.home;
  const files = { [path.join(home, 'providers', 'extra.yaml')]: nodesYaml, [path.join(home, 'rules', md5(`${base}/rules.yaml`))]: rulesYaml };
  for (let i = 0; i < 40 && !Object.keys(files).every(file => fs.existsSync(file)); i += 1) await sleep(250);
  for (const [file, served] of Object.entries(files)) {
    assert.ok(fs.existsSync(file), `${path.relative(home, file)} was written`);
    assert.equal(sha256(fs.readFileSync(file)), sha256(served), `${path.relative(home, file)} holds what was served`);
    note(`provider file ${path.relative(home, file)}: ${fs.statSync(file).size} bytes, sha256 ${sha256(served).slice(0, 12)}…`);
  }

  // The list the phone mirrors (GET /api/android-app/vpn-files): the two provider files, with the hashes of what was served.
  const offered = core.files();
  note(`vpn-files: ${JSON.stringify(offered.map(file => ({ name: file.name, kind: file.kind, key: file.key, size: file.size })))}`);
  assert.deepEqual(offered.filter(file => file.kind !== 'geo').map(file => [file.key, file.sha256]).sort(), [['extra', sha256(nodesYaml)], ['local', sha256(rulesYaml)]]);

  // No way in but the controller (the profile asked for a mixed port, a LAN controller and a tun: all removed).
  const lsof = execFileSync('lsof', ['-nP', '-a', '-p', String(run.pid), '-i'], { encoding: 'utf8' }).trim().split('\n').slice(1);
  const listening = lsof.filter(line => /\(LISTEN\)/.test(line)).map(line => line.split(/\s+/)[8]);
  note(`listening: ${JSON.stringify(listening)}; UDP sockets: ${lsof.filter(line => /\sUDP\s/.test(line)).length}`);
  assert.deepEqual(listening, [`127.0.0.1:${run.port}`]);
  assert.equal(lsof.filter(line => /\sUDP\s/.test(line) && /:(53|17890|19090)\b/.test(line)).length, 0);

  // The clean stop.
  const pid = run.pid;
  core.stop();
  let alive = true;
  for (let i = 0; i < 40 && alive; i += 1) {
    try { process.kill(pid, 0); await sleep(100); } catch { alive = false; }
  }
  assert.equal(alive, false, 'the twin ended');
  assert.ok(!fs.existsSync(core.paths.configPath), 'its config is removed');
  assert.ok(!fs.existsSync(core.paths.pidPath));
  note(`stopped pid ${pid}; config removed`);
  for (const line of [...logs, JSON.stringify(core.status()), ...run.output]) assert.ok(!line.includes(password), 'no node password in any log or status');
  note(`the twin's own output (kept in memory): ${run.output.length} lines${run.output.length ? `, last: ${run.output[run.output.length - 1]}` : ''}`);

  // The engine proxy ("The engine proxy" in docs/design/vpn-engine-proxy.md): the same program, the switch on, no phone. The state goes to `ready`, the
  // mixed-port listens on 127.0.0.1 only, and an HTTP request through it reaches the local server (the profile's rule sends 127.0.0.0/8 DIRECT).
  const { memoryProxySetting } = require('../services/vpn-core-proxy-setting');
  const proxyLog = [];
  const proxyCore = createVpnCore({
    dir, binary, log: { warn: line => proxyLog.push(String(line)), log: line => proxyLog.push(String(line)), error: line => proxyLog.push(String(line)) },
    profile: () => ({ text: profile, sha256: sha256(profile) }),
    owner: () => 'me',
    enabled: () => false,
    proxySetting: memoryProxySetting({ enabled: true }),
    timers: { setInterval: () => null, clearInterval: () => {} },
    kick: () => {},
  });
  t.after(() => proxyCore.shutdownSync());
  for (let i = 0; i < 120 && proxyCore.proxyStatus().state !== 'ready'; i += 1) { await proxyCore.tick(); await sleep(500); }
  const proxy = proxyCore.proxyStatus();
  assert.equal(proxy.state, 'ready', JSON.stringify({ proxy, output: proxyCore.state.run && proxyCore.state.run.output }));
  assert.ok(proxy.port >= 1024);
  const proxyRun = proxyCore.state.run;
  const proxyLsof = execFileSync('lsof', ['-nP', '-a', '-p', String(proxyRun.pid), '-i'], { encoding: 'utf8' }).trim().split('\n').slice(1);
  const proxyListening = proxyLsof.filter(line => /\(LISTEN\)/.test(line)).map(line => line.split(/\s+/)[8]).sort();
  assert.deepEqual(proxyListening, [`127.0.0.1:${proxyRun.port}`, `127.0.0.1:${proxy.port}`].sort(), 'only the controller and the proxy, both on 127.0.0.1');
  const through = await new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: proxy.port, method: 'GET', path: `${base}/generate_204`, headers: { Host: `127.0.0.1:${webPort}` }, timeout: 10_000 }, response => { response.resume(); resolve(response.statusCode); });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.end();
  });
  assert.equal(through, 204, 'an HTTP request through the mixed-port reaches the local server');
  note(`engine proxy: ready on 127.0.0.1:${proxy.port}, GET through it -> ${through}; listening ${JSON.stringify(proxyListening)}`);
  proxyCore.stop();
  for (const line of [...proxyLog, JSON.stringify(proxyCore.status())]) assert.ok(!line.includes(password), 'no node password in any log or status');
  console.log(`\n${report.join('\n')}\n`);
});
