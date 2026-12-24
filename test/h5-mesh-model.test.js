// The Private network app's model (scripts/h5-shell/mesh-model.mjs): what the engine answers is cleaned, the handshake age and the polling pace, and the routes field.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'mesh-model.mjs')).href);

test('an answer is cleaned; no answer is an engine without the route', async () => {
  const { normalizeMesh } = await load();
  const none = normalizeMesh(null);
  assert.deepEqual([none.available, none.state, none.members], [false, 'unsupported', []]);
  const full = normalizeMesh({ enabled: true, state: 'running', subnet: '10.8.8.0/24', hub: { host: '1.2.3.4', port: 13820 }, self: { address: '10.8.8.10', gatewayRoutes: ['192.168.1.0/24', 5], proxy: '127.0.0.1:1', lastHandshake: 7 },
    members: [{ id: 'a', name: 'A', address: '10.8.8.10', kind: 'engine', self: true, routes: ['x'], lastHandshake: 7 }, { id: 'b', kind: 'weird' }], binary: { state: 'ready' } });
  assert.deepEqual([full.available, full.enabled, full.state, full.self.gatewayRoutes, full.members[1].kind, full.binary.state], [true, true, 'running', ['192.168.1.0/24'], 'other', 'ready']);
  assert.equal(normalizeMesh({ state: 'nonsense' }).state, 'off');
  assert.equal(normalizeMesh({ error: 'x'.repeat(500) }).error.length, 200);
});

test('the age of a handshake and the pace of the polls', async () => {
  const { agoText, pollDelay, parseRoutes, POLL_STARTING_MS, POLL_IDLE_MS } = await load();
  assert.equal(agoText(0), 'never');
  assert.equal(agoText(1000, 1_030_000), '30 s ago');
  assert.equal(agoText(1000, 1_300_000), '5 min ago');
  assert.equal(agoText(1000, 8_200_000), '2 h ago');
  assert.equal(pollDelay({ state: 'starting' }), POLL_STARTING_MS);
  assert.equal(pollDelay({ state: 'downloading' }), POLL_STARTING_MS);
  assert.equal(pollDelay({ state: 'running' }), POLL_IDLE_MS);
  assert.equal(pollDelay(null), POLL_IDLE_MS);
  assert.deepEqual(parseRoutes('192.168.1.0/24, 10.9.0.0/16;\n 172.16.0.0/12'), ['192.168.1.0/24', '10.9.0.0/16', '172.16.0.0/12']);
  assert.deepEqual(parseRoutes(''), []);
});

test('a phone that is up through its T-Agent VPN says so', async () => {
  const { normalizeMesh, phoneText, PHONE_UP_VIA_VPN } = await load();
  const members = phone => normalizeMesh({ state: 'running', members: [{ id: 'p', kind: 'phone', phone }] }).members[0];
  assert.equal(phoneText(members({ state: 'up', via: 'vpn' })), PHONE_UP_VIA_VPN);
  assert.equal(PHONE_UP_VIA_VPN, 'Up, through the T-Agent VPN');
  assert.equal(phoneText(members({ state: 'up', via: 'system' })), 'On');
  assert.equal(phoneText(members({ state: 'up' })), 'On');
  assert.equal(phoneText(members({ state: 'stopped', via: 'vpn' })), 'Off until woken');
});
