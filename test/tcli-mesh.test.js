// `tcli mesh` (scripts/tcli-mesh.js) and its relay (routes/mesh.js createMeshRelayRouter; "tcli" in docs/design/private-network.md): the credential gate, status, members, ping, and the
// local forward through the helper's SOCKS5 proxy (a small fake proxy here), with the CLI spawned as a terminal runs it against a small HTTP server built from the relay router.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { createMeshRelayRouter } = require('../routes/mesh');
const { formatStatus, formatMembers, ago } = require('../scripts/tcli-mesh');

const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const TOKEN = 'd'.repeat(64);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-mesh-'));
const db = new Database(':memory:');
db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
db.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
const verifyToken = (task, terminal, token) => task === 12 && terminal === 'term-a' && token === TOKEN;

let proxyServer; let fakeProxy; let server; let base;
const STATUS = {
  enabled: true, state: 'running', error: '', subnet: '10.8.8.0/24', hub: { host: '82.156.109.160', port: 13820 },
  self: { id: 'inst-tm1', address: '10.8.8.10', gatewayRoutes: ['192.168.1.0/24'], proxy: '', lastHandshake: Math.floor(Date.now() / 1000) - 5, rxBytes: 2048, txBytes: 10, flows: 2 },
  members: [
    { id: 'inst-tm1', name: 'TM1', kind: 'engine', address: '10.8.8.10', routes: ['192.168.1.0/24'], self: true, lastHandshake: Math.floor(Date.now() / 1000) - 5 },
    { id: 'phone-1', name: 'My phone', kind: 'phone', address: '10.8.8.20', routes: [], lastHandshake: 0 },
  ],
};
const state = { status: STATUS, pings: [], wakes: [], removed: [], wakeAnswer: { ok: true, state: 'up' } };

test.before(async () => {
  // A fake SOCKS5 proxy: accepts no-auth, answers CONNECT with success, then echoes with a prefix, remembering the destination.
  proxyServer = net.createServer(socket => {
    let stage = 0;
    socket.on('data', chunk => {
      if (stage === 0) { socket.write(Buffer.from([5, 0])); stage = 1; return; }
      if (stage === 1) { fakeProxy = { host: [...chunk.subarray(4, 8)].join('.'), port: chunk.readUInt16BE(8) }; socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); stage = 2; return; }
      socket.write(Buffer.concat([Buffer.from('echo:'), chunk]));
    });
  });
  await new Promise(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
  state.status = { ...STATUS, self: { ...STATUS.self, proxy: `127.0.0.1:${proxyServer.address().port}` } };
  const mesh = {
    status: async () => state.status,
    ping: async (address, count) => { state.pings.push([address, count]); return { rtts: address === '10.8.8.99' ? [0, 0] : [12.5, 11.1].slice(0, count) }; },
    configure: async () => { throw new Error('tcli never changes settings'); },
  };
  const app = express();
  const phone = {
    wake: async id => { state.wakes.push(id); return state.wakeAnswer; },
    remove: async id => { state.removed.push(id); return { ok: true }; },
  };
  app.use('/api/tcli', createMeshRelayRouter({ mesh, phone, selfId: 'inst-tm1', db, verifyToken }));
  app.use((req, res) => res.status(418).json({ passed_on: true }));
  server = await new Promise(resolve => { const s = http.createServer(app); s.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); proxyServer.close(); db.close(); fs.rmSync(work, { recursive: true, force: true }); });

const env = () => ({ PATH: process.env.PATH, HOME: work, TA_HOOK_URL: `${base}/hooks/terminal-activity?task=12&terminal=term-a`, TA_HOOK_TOKEN: TOKEN });
function tcli(args, { signalAfter = null, onOutput = null } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env: env(), cwd: work });
    const out = []; const err = [];
    child.stdout.on('data', chunk => { out.push(chunk); if (onOutput) onOutput(Buffer.concat(out).toString(), child); });
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
    child.stdin.end();
    if (signalAfter) setTimeout(() => child.kill('SIGINT'), signalAfter);
  });
}

test('the relay refuses a missing or wrong credential and passes a request without headers on', async () => {
  assert.equal((await fetch(`${base}/api/tcli/mesh`)).status, 418);
  assert.equal((await fetch(`${base}/api/tcli/mesh`, { headers: { 'X-T-Agent-Task': '12' } })).status, 401);
  const wrong = await fetch(`${base}/api/tcli/mesh`, { headers: { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': 'e'.repeat(64) } });
  assert.equal(wrong.status, 403);
  assert.equal((await fetch(`${base}/api/tcli/mesh/ping`, { method: 'POST' })).status, 418);
});

test('status and members print the state, the address and the handshake', async () => {
  const status = await tcli(['mesh', 'status']);
  assert.equal(status.code, 0, status.err);
  assert.match(status.out, /State: running/);
  assert.match(status.out, /This computer: 10\.8\.8\.10/);
  assert.match(status.out, /Last handshake: \d+ s ago/);
  assert.match(status.out, /Local proxy \(SOCKS5 and HTTP\): 127\.0\.0\.1:\d+/);
  assert.match(status.out, /Gateway routes: 192\.168\.1\.0\/24/);
  const json = await tcli(['mesh', 'status', '--json']);
  assert.equal(JSON.parse(json.out).subnet, '10.8.8.0/24');
  const members = await tcli(['mesh', 'members']);
  assert.match(members.out, /10\.8\.8\.20\s+My phone\s+phone/);
  assert.match(members.out, /10\.8\.8\.10\s+TM1\s+engine\s+handshake \d+ s ago\s+routes 192\.168\.1\.0\/24\s+\(this computer\)/);
});

test('ping prints the times, counts the replies and exits 4 when nothing answers', async () => {
  const good = await tcli(['mesh', 'ping', '10.8.8.1', '--count', '2']);
  assert.equal(good.code, 0, good.err);
  assert.match(good.out, /10\.8\.8\.1: seq=1 time=12\.5 ms/);
  assert.match(good.out, /2 sent, 2 received/);
  assert.deepEqual(state.pings.at(-1), ['10.8.8.1', 2]);
  const lost = await tcli(['mesh', 'ping', '10.8.8.99']);
  assert.equal(lost.code, 4);
  assert.match(lost.out, /no reply/);
});

test('bad arguments are usage errors (exit 1) and never reach the relay', async () => {
  const before = state.pings.length;
  for (const args of [['ping'], ['ping', 'host.example'], ['ping', '10.8.8.1', '--count', '11'], ['status', 'x'], ['forward', '8080'], ['forward', '8080', 'host:80'], ['forward', '99999', '10.8.8.1:80'], ['nope']]) {
    const result = await tcli(['mesh', ...args]);
    assert.equal(result.code, 1, `${args.join(' ')}: ${result.out}${result.err}`);
  }
  assert.equal(state.pings.length, before);
  const help = await tcli(['mesh', 'help']);
  assert.match(help.out, /tcli mesh: the private network/);
});

test('forward listens on 127.0.0.1 and carries a connection to the mesh address through the helper\'s SOCKS5 proxy', async () => {
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  let reply = '';
  const run = tcli(['mesh', 'forward', String(port), '10.8.8.1:22'], {
    onOutput: (text, child) => {
      if (!/Forwarding/.test(text) || reply) return;
      reply = 'pending';
      const client = net.connect(port, '127.0.0.1', () => client.write('hello'));
      client.on('data', chunk => { reply = chunk.toString(); client.destroy(); child.kill('SIGINT'); });
    },
  });
  const result = await run;
  assert.equal(result.code, 0, result.err);
  assert.equal(reply, 'echo:hello');
  assert.deepEqual(fakeProxy, { host: '10.8.8.1', port: 22 });
  assert.match(result.out, new RegExp(`Forwarding 127\\.0\\.0\\.1:${port} to 10\\.8\\.8\\.1:22`));
});

test('forward refuses to start when the network is not running', async () => {
  const keep = state.status;
  state.status = { ...STATUS, state: 'off', enabled: false, self: { ...STATUS.self, proxy: '' } };
  const result = await tcli(['mesh', 'forward', '18999', '10.8.8.1:22']);
  state.status = keep;
  assert.equal(result.code, 4);
  assert.match(result.err, /not running here \(state: off\)/);
});

test('the formatters: the handshake age and the lines', () => {
  assert.equal(ago(0), 'never');
  assert.equal(ago(1000, 1_030_000), '30 s ago');
  assert.equal(ago(1000, 1_300_000), '5 min ago');
  assert.equal(ago(1000, 8_200_000), '2 h ago');
  assert.match(formatStatus({ ...STATUS, state: 'error', error: 'boom', enabled: false }), /State: error \(boom\) \(the app is off\)/);
  assert.equal(formatMembers([]), 'No members yet.');
});

test('wake asks the phone by name or address and prints its answer; a refused wake exits 3', async () => {
  const up = await tcli(['mesh', 'wake', 'my phone']);
  assert.equal(up.code, 0, up.err);
  assert.match(up.out, /My phone \(10\.8\.8\.20\) is up/);
  assert.equal(state.wakes.at(-1), 'phone-1');
  state.wakeAnswer = { ok: true, state: 'up', via: 'vpn' };
  assert.match((await tcli(['mesh', 'wake', 'my phone'])).out, /is up, through the T-Agent VPN/);
  const word = phone => formatMembers([{ ...STATUS.members[1], phone }]);
  assert.match(word({ state: 'up', via: 'vpn' }), /up, through the T-Agent VPN/);
  assert.match(word({ state: 'stopped' }), /stopped$/);
  state.wakeAnswer = { ok: false, state: 'busy-vpn' };
  const busy = await tcli(['mesh', 'wake', '10.8.8.20']);
  state.wakeAnswer = { ok: true, state: 'up' };
  assert.notEqual(busy.code, 0);
  assert.match(busy.out, /busy-vpn/);
  const unknown = await tcli(['mesh', 'wake', 'nobody']);
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.err, /No member "nobody"/);
  assert.equal((await tcli(['mesh', 'wake'])).code, 1);
});

test('remove deletes a member through the relay', async () => {
  const done = await tcli(['mesh', 'remove', 'My phone']);
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /Removed My phone \(10\.8\.8\.20\)/);
  assert.deepEqual(state.removed, ['phone-1']);
  assert.equal((await tcli(['mesh', 'remove'])).code, 1);
});
