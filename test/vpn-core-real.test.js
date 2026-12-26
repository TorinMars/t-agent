// One real run of the engine's core, the engine proxy ("Tests" in docs/design/vpn-engine-core.md), opt-in: TAGENT_VPN_CORE_REAL=1 (skipped otherwise, and
// never in CI). It downloads the pinned mihomo program of this system from GitHub into a temporary folder (checked against scripts/vpn-core.json), starts it
// through services/vpn-core.js with the proxy's switch on and a made-up profile whose "nodes" are tiny HTTP proxies this test runs on 127.0.0.1, and
// checks: the state gets to `ready`, only the controller and the proxy listen (both on 127.0.0.1), an HTTP request through the mixed-port reaches a local
// server, and the clean stop with its config removed. Nothing of the person's data is used.
// Run: TAGENT_VPN_CORE_REAL=1 npm run test:quick -- --timeout 600 test/vpn-core-real.test.js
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

test('the real core: download, the engine proxy ready, no other inbound port, a request through it, clean stop', { skip: !enabled && 'set TAGENT_VPN_CORE_REAL=1 to run the real mihomo program' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-core-real-'));
  const report = [];
  const note = line => { report.push(line); t.diagnostic(line); };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // The local "internet".
  const web = http.createServer((req, res) => {
    if (req.url === '/generate_204') { res.writeHead(204); res.end(); return; }
    res.writeHead(404); res.end();
  });
  const password = 'real-run-node-password-7f3a';
  const node = proxyServer({ auth: `node:${password}` });
  const webPort = await listen(web);
  const nodePort = await listen(node);
  t.after(async () => { web.closeAllConnections(); await new Promise(resolve => web.close(resolve)); await node.closeAll(); });

  const base = `http://127.0.0.1:${webPort}`;
  const profile = [
    'mixed-port: 17890',
    'allow-lan: true',
    'external-controller: 0.0.0.0:19090',
    'tun: { enable: true, stack: gvisor }',
    'proxies:',
    `  - { name: fast, type: http, server: 127.0.0.1, port: ${nodePort}, username: node, password: "${password}" }`,
    'proxy-groups:',
    `  - { name: Auto, type: url-test, proxies: [fast], url: "${base}/generate_204", interval: 300 }`,
    'rules:',
    '  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
    '  - MATCH,Auto',
    '',
  ].join('\n');

  const { createCoreBinary } = require('../services/vpn-core-binary');
  const { createVpnCore } = require('../services/vpn-core');
  const { memoryProxySetting } = require('../services/vpn-core-proxy-setting');
  const dir = path.join(root, 'vpn-core');
  const binary = createCoreBinary({ dir });
  assert.ok(binary.supported, `mihomo is pinned for ${process.platform}-${process.arch}`);
  const logs = [];
  const log = { warn: line => logs.push(String(line)), log: line => logs.push(String(line)), error: line => logs.push(String(line)) };
  const core = createVpnCore({
    dir, binary, log,
    profile: () => ({ text: profile, sha256: sha256(profile) }),
    proxySetting: memoryProxySetting({ enabled: true }),
    timers: { setInterval: () => null, clearInterval: () => {} },
    kick: () => {},
  });
  t.after(() => core.shutdownSync());

  // The download.
  const startedAt = Date.now();
  for (let i = 0; i < 600 && binary.status().state !== 'ready'; i += 1) {
    await core.tick();
    const status = binary.status();
    if (status.state === 'failed') assert.fail(`the download failed: ${status.error}`);
    await sleep(500);
  }
  assert.equal(binary.status().state, 'ready');
  note(`downloaded ${binary.asset.file} (${binary.asset.size} bytes, sha256 ${binary.asset.sha256.slice(0, 12)}…) in ${Math.round((Date.now() - startedAt) / 1000)} s; program ${binary.asset.binary_size} bytes, mode ${(fs.statSync(binary.path).mode & 0o777).toString(8)}`);
  note(execFileSync(binary.path, ['-v'], { encoding: 'utf8' }).split('\n')[0]);

  // The core: started and ready.
  for (let i = 0; i < 240 && core.proxyStatus().state !== 'ready'; i += 1) { await core.tick(); await sleep(500); }
  const proxy = core.proxyStatus();
  assert.equal(proxy.state, 'ready', JSON.stringify({ proxy, output: core.state.run && core.state.run.output }));
  assert.ok(proxy.port >= 1024);
  const run = core.state.run;
  note(`core pid ${run.pid}, controller 127.0.0.1:${run.port}`);
  assert.equal(fs.statSync(core.paths.configPath).mode & 0o777, 0o600);

  // No way in but the controller and the proxy (the profile asked for another port, a LAN controller and a tun: all removed).
  const lsof = execFileSync('lsof', ['-nP', '-a', '-p', String(run.pid), '-i'], { encoding: 'utf8' }).trim().split('\n').slice(1);
  const listening = lsof.filter(line => /\(LISTEN\)/.test(line)).map(line => line.split(/\s+/)[8]).sort();
  assert.deepEqual(listening, [`127.0.0.1:${run.port}`, `127.0.0.1:${proxy.port}`].sort(), 'only the controller and the proxy, both on 127.0.0.1');
  assert.equal(lsof.filter(line => /\sUDP\s/.test(line) && /:(53|19090)\b/.test(line)).length, 0);

  const through = await new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: proxy.port, method: 'GET', path: `${base}/generate_204`, headers: { Host: `127.0.0.1:${webPort}` }, timeout: 10_000 }, response => { response.resume(); resolve(response.statusCode); });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.end();
  });
  assert.equal(through, 204, 'an HTTP request through the mixed-port reaches the local server');
  note(`engine proxy: ready on 127.0.0.1:${proxy.port}, GET through it -> ${through}; listening ${JSON.stringify(listening)}`);

  // The clean stop.
  const pid = run.pid;
  core.stop();
  let alive = true;
  for (let i = 0; i < 40 && alive; i += 1) {
    try { process.kill(pid, 0); await sleep(100); } catch { alive = false; }
  }
  assert.equal(alive, false, 'the core ended');
  assert.ok(!fs.existsSync(core.paths.configPath), 'its config is removed');
  assert.ok(!fs.existsSync(core.paths.pidPath));
  note(`stopped pid ${pid}; config removed`);
  for (const line of [...logs, JSON.stringify(core.status()), ...run.output]) assert.ok(!line.includes(password), 'no node password in any log or status');
  console.log(`\n${report.join('\n')}\n`);
});
