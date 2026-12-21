// The control plane of the private network (services/mesh.js, services/mesh-hub.js, routes/mesh.js, "The engine" in docs/design/private-network.md) with a fake hub (a fake ssh), a
// fake helper program and an in-memory state: joining (key, address, registration on the hub, the helper's configuration), the supervisor (start, restart with a pause, stop when the
// app goes off, no key), the settings (routes, port), the status and the members, the routes of the page and of tcli, and that no secret reaches the state or a log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const express = require('express');
const { createMesh, cleanState } = require('../services/mesh');
const { createHub, HubError } = require('../services/mesh-hub');
const { createMeshRouter } = require('../routes/mesh');

const HUB_KEY = `${'H'.repeat(43)}=`;
const ME = { instance_id: 'inst-tm1', name: 'TM1' };

function setup({ enabledValue = true, withKey = true, hubFails = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-mesh-service-'));
  if (withKey) { fs.writeFileSync(path.join(dir, 'control_key'), 'KEY', { mode: 0o600 }); fs.writeFileSync(path.join(dir, 'known_hosts'), 'HOSTS', { mode: 0o600 }); }
  const world = { state: null, enabled: enabledValue, sshCalls: [], spawned: [], timers: [], asked: [], hubRows: [], binaryReady: true };
  const exec = async (file, args) => {
    assert.equal(file, 'ssh');
    const command = args[args.length - 1];
    world.sshCalls.push({ args, command });
    if (hubFails) throw Object.assign(new Error('x'), { stderr: `error: ${hubFails}\n` });
    const [verb, key] = command.split(' ');
    if (verb === 'info') return JSON.stringify({ publicKey: HUB_KEY, port: 13820, subnet: '10.8.8.0/24', address: '10.8.8.1' });
    if (verb === 'list') return JSON.stringify(world.hubRows);
    if (verb === 'add') { world.hubRows = [...world.hubRows.filter(row => row.publicKey !== key), { publicKey: key, address: command.split(' ')[2].replace('/32', ''), routes: command.split(' ').slice(3), latestHandshake: 1700000000, rx: 5, tx: 6 }]; return '{"ok":true}'; }
    return '{"ok":true}';
  };
  const hub = createHub({ dir, host: '82.156.109.160', exec });
  const spawn = (file, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = signal => { world.killed = signal; setImmediate(() => child.emit('exit', null, signal)); return true; };
    world.spawned.push({ file, args, child, config: JSON.parse(fs.readFileSync(args[1], 'utf8')) });
    return child;
  };
  const binary = { supported: true, path: () => (world.binaryReady ? '/fake/tagent-mesh' : null), ensure: async () => world.binaryReady, status: () => ({ state: world.binaryReady ? 'ready' : 'missing' }), stop() {} };
  const mesh = createMesh({
    readValue: () => world.state, writeValue: value => { world.state = JSON.parse(JSON.stringify(value)); }, dir, hub, binary, enabled: () => world.enabled, identity: () => ME, spawn,
    ask: async (socket, request) => { world.asked.push(request); return request.cmd === 'ping' ? { rtts: [1.5, 0] } : { up: true, proxy: '127.0.0.1:13831', lastHandshake: 1700000000, rxBytes: 10, txBytes: 20, tcpFlows: 1, udpFlows: 2 }; },
    later: (fn, ms) => { const timer = { fn, ms }; world.timers.push(timer); return () => { timer.cancelled = true; }; }, every: () => () => {}, now: () => 1_700_000_100_000,
  });
  return { dir, world, mesh };
}
const up = child => child.stdout.write('{"event":"up","address":"10.8.8.10","proxy":"127.0.0.1:13831"}\n');

test('the app on: the member joins (key, address .10, registration with the gateway route) and the helper starts with its configuration', async () => {
  const { dir, world, mesh } = setup();
  await mesh.tick();
  const add = world.sshCalls.find(call => call.command.startsWith('add '));
  assert.match(add.command, /^add [A-Za-z0-9+/]{43}= 10\.8\.8\.10\/32 192\.168\.1\.0\/24$/);
  assert.ok(add.args.includes('IdentitiesOnly=yes') && add.args.includes('BatchMode=yes') && add.args.includes('StrictHostKeyChecking=yes'));
  assert.ok(add.args.includes(`UserKnownHostsFile=${path.join(dir, 'known_hosts')}`));
  assert.equal(world.spawned.length, 1);
  const { config } = world.spawned[0];
  assert.equal(config.address, '10.8.8.10');
  assert.deepEqual(config.hub, { endpoint: '82.156.109.160:13820', publicKey: HUB_KEY });
  assert.deepEqual(config.allowedIPs, ['10.8.8.0/24']);
  assert.equal(config.keepalive, 25);
  assert.deepEqual(config.gatewayRoutes, ['192.168.1.0/24']);
  assert.equal(config.proxyPort, 13831);
  assert.equal(fs.statSync(path.join(dir, 'wg.key')).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(dir, 'wg.key'), 'utf8').trim(), config.privateKey, 'the helper gets the key of the file');
  assert.equal(mesh.state, 'starting');
  up(world.spawned[0].child);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mesh.state, 'running');
});

test('no secret reaches the state: the private key is only in the 600 file and the helper config', async () => {
  const { dir, world, mesh } = setup();
  await mesh.tick();
  const secret = fs.readFileSync(path.join(dir, 'wg.key'), 'utf8').trim();
  assert.ok(!JSON.stringify(world.state).includes(secret));
  assert.ok(!JSON.stringify(await mesh.status()).includes(secret));
  assert.ok(!world.sshCalls.some(call => call.args.join(' ').includes(secret)), 'the hub never gets it');
  assert.equal(world.state.members[0].id, 'inst-tm1');
  assert.equal(world.state.members[0].address, '10.8.8.10');
  assert.equal(world.state.hub.publicKey, HUB_KEY);
});

test('the key is made once and the address stays fixed; the registration is sent again only when it changes', async () => {
  const { dir, world, mesh } = setup();
  await mesh.tick();
  const key = fs.readFileSync(path.join(dir, 'wg.key'), 'utf8');
  world.spawned[0].child.emit('exit', 1, null);
  world.timers.at(-1).fn();
  await mesh.tick();
  assert.equal(fs.readFileSync(path.join(dir, 'wg.key'), 'utf8'), key);
  assert.equal(world.state.members.length, 1);
  assert.equal(world.sshCalls.filter(call => call.command.startsWith('add ')).length, 1, 'the same registration is not sent twice');
});

test('a helper that ends is started again after a pause that grows; a good start resets it', async () => {
  const { world, mesh } = setup();
  await mesh.tick();
  world.spawned[0].child.emit('exit', 1, null);
  assert.equal(mesh.state, 'error');
  assert.equal(world.timers.at(-1).ms, 2000);
  world.timers.at(-1).fn();
  await mesh.tick();
  assert.equal(world.spawned.length, 2);
  world.spawned[1].child.emit('exit', 1, null);
  assert.equal(world.timers.at(-1).ms, 4000);
  assert.match((await mesh.status()).error, /The helper stopped/);
});

test('the app off stops the helper and says off; the app on again starts it', async () => {
  const { world, mesh } = setup();
  await mesh.tick();
  world.enabled = false;
  await mesh.tick();
  assert.equal(world.killed, 'SIGTERM');
  assert.equal(mesh.state, 'off');
  assert.equal(world.spawned.length, 1, 'no restart after a stop');
  world.enabled = true;
  await mesh.tick();
  assert.equal(world.spawned.length, 2);
});

test('while the app is off nothing runs and nothing is asked of the hub', async () => {
  const { world, mesh } = setup({ enabledValue: false });
  await mesh.tick();
  assert.equal(world.spawned.length, 0);
  assert.equal(world.sshCalls.length, 0);
  assert.equal((await mesh.status()).state, 'off');
});

test('a computer without the control key says so and starts nothing', async () => {
  const { world, mesh } = setup({ withKey: false });
  await mesh.tick();
  const status = await mesh.status();
  assert.equal(status.state, 'needs-key');
  assert.equal(status.has_control_key, false);
  assert.equal(world.spawned.length, 0);
});

test('a hub that refuses is an error with its sentence, and the next try follows', async () => {
  const { world, mesh } = setup({ hubFails: 'address 10.8.8.10 is used by another member' });
  await mesh.tick();
  const status = await mesh.status();
  assert.equal(status.state, 'error');
  assert.match(status.error, /used by another member/);
  assert.equal(world.spawned.length, 0);
  assert.ok(world.timers.length >= 1);
});

test('a download that has not finished keeps the state downloading and starts nothing', async () => {
  const { world, mesh } = setup();
  world.binaryReady = false;
  await mesh.tick();
  assert.equal(mesh.state, 'downloading');
  assert.equal(world.spawned.length, 0);
});

test('the status shows the helper numbers and the members with the hub\'s handshake', async () => {
  const { world, mesh } = setup();
  await mesh.tick();
  up(world.spawned[0].child);
  await new Promise(resolve => setImmediate(resolve));
  const status = await mesh.status();
  assert.equal(status.state, 'running');
  assert.equal(status.self.proxy, '127.0.0.1:13831');
  assert.equal(status.self.address, '10.8.8.10');
  assert.equal(status.self.lastHandshake, 1700000000);
  assert.equal(status.self.flows, 3);
  assert.equal(status.members.length, 1);
  assert.deepEqual([status.members[0].name, status.members[0].self, status.members[0].lastHandshake, status.members[0].rx], ['TM1', true, 1700000000, 5]);
  assert.equal(status.hub.port, 13820);
});

test('settings: gateway routes are checked and a running helper is restarted with them; the port is checked', async () => {
  const { world, mesh } = setup();
  await mesh.tick();
  up(world.spawned[0].child);
  await assert.rejects(mesh.configure({ gatewayRoutes: ['8.8.8.0/24'] }), { code: 'MESH_BAD_ROUTE' });
  await assert.rejects(mesh.configure({ gatewayRoutes: ['10.8.8.0/25'] }), { code: 'MESH_BAD_ROUTE' });
  await assert.rejects(mesh.configure({ proxyPort: 80 }), { code: 'MESH_BAD_PORT' });
  const status = await mesh.configure({ gatewayRoutes: ['192.168.1.0/24', '192.168.50.0/24'], proxyPort: 13900 });
  assert.deepEqual(status.self.gatewayRoutes, ['192.168.1.0/24', '192.168.50.0/24']);
  await mesh.tick();
  assert.equal(world.spawned.length, 2);
  assert.deepEqual(world.spawned[1].config.gatewayRoutes, ['192.168.1.0/24', '192.168.50.0/24']);
  assert.equal(world.spawned[1].config.proxyPort, 13900);
  assert.match(world.sshCalls.filter(call => call.command.startsWith('add ')).at(-1).command, /192\.168\.50\.0\/24$/, 'the hub learns the new route');
});

test('ping goes to the helper only while it runs and only for an IPv4 address', async () => {
  const { world, mesh } = setup();
  await assert.rejects(mesh.ping('10.8.8.1'), { code: 'MESH_NOT_RUNNING' });
  await mesh.tick();
  up(world.spawned[0].child);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await mesh.ping('10.8.8.1', 2), { rtts: [1.5, 0] });
  assert.deepEqual(world.asked.at(-1), { cmd: 'ping', addr: '10.8.8.1', count: 2 });
  await assert.rejects(mesh.ping('10.8.8.1; id'), { code: 'MESH_BAD_ADDRESS' });
});

test('the stored value is cleaned: a bad subnet, key or address falls back or is dropped', () => {
  const state = cleanState({ subnet: '192.168.1.0/24', hub: { host: 'x', port: 1 }, self: { gatewayRoutes: ['8.8.8.0/24'], proxyPort: 5 }, members: [{ id: 'a', publicKey: 'bad', address: '10.8.8.10' }, { id: 'b', name: 'B', kind: 'phone', publicKey: `${'B'.repeat(43)}=`, address: '10.8.8.20', routes: ['8.8.8.0/24', '192.168.9.0/24'] }] });
  assert.equal(state.subnet, '10.8.8.0/24');
  assert.deepEqual(state.hub, { host: '82.156.109.160', port: 13820, publicKey: '' });
  assert.deepEqual(state.self, { gatewayRoutes: ['192.168.1.0/24'], proxyPort: 13831 });
  assert.deepEqual(state.members.map(member => [member.id, member.kind, member.routes]), [['b', 'phone', ['192.168.9.0/24']]]);
});

test('the hub client refuses a bad key before it runs ssh and turns a refusal into a HubError', async () => {
  const hub = createHub({ dir: '/nowhere', host: '1.2.3.4', exec: async () => { throw Object.assign(new Error('x'), { stderr: 'error: bad route: 8.8.8.0/24\n' }); } });
  await assert.rejects(async () => hub.add('short', '10.8.8.10'), { code: 'MESH_BAD_KEY' });
  await assert.rejects(hub.info(), error => error instanceof HubError && /bad route: 8\.8\.8\.0\/24/.test(error.message));
});

async function serve(mesh) {
  const app = express();
  app.use('/api/mesh', createMeshRouter({ mesh, requireAuth: (req, res, next) => next(), clientOrigin: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const call = async (method, url, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { call, close: () => server.close() };
}

test('the routes: GET status, PUT settings, POST ping, and errors with their code', async () => {
  const { world, mesh } = setup();
  await mesh.tick();
  up(world.spawned[0].child);
  await new Promise(resolve => setImmediate(resolve));
  const api = await serve(mesh);
  try {
    const status = await api.call('GET', '/api/mesh');
    assert.equal(status.status, 200);
    assert.equal(status.body.state, 'running');
    const bad = await api.call('PUT', '/api/mesh', { gateway_routes: ['8.8.8.0/24'] });
    assert.deepEqual([bad.status, bad.body.error], [400, 'MESH_BAD_ROUTE']);
    assert.equal((await api.call('PUT', '/api/mesh', { gateway_routes: 'x' })).status, 400);
    assert.deepEqual((await api.call('POST', '/api/mesh/ping', { address: '10.8.8.1' })).body, { rtts: [1.5, 0] });
    assert.equal((await api.call('POST', '/api/mesh/ping', { address: '10.8.8.1', count: 99 })).body.error, 'MESH_BAD_COUNT');
    assert.equal((await api.call('POST', '/api/mesh/ping', { address: 'x' })).body.error, 'MESH_BAD_ADDRESS');
  } finally { api.close(); }
});
