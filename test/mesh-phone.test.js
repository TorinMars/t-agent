// The phone as a member of the private network, the engine's side (services/mesh-phone.js, routes/mesh-phone.js, the member routes of routes/mesh.js, "The phone as a member" in
// docs/design/private-network.md) with a fake hub (a fake ssh) and an in-memory state: join (address .20, the hub's add without routes, the gateway routes of the engine members,
// the same device keeps its address, a new key replaces the old one on the hub), the wake request (an engine event, the phone's answer, a timeout, the reasons), remove (hub first,
// the phone told), rename, the status decoration and the app's routes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createMeshPhone } = require('../services/mesh-phone');
const { createHub } = require('../services/mesh-hub');
const { cleanState, createMesh } = require('../services/mesh');
const { createMeshAppRouter } = require('../routes/mesh-phone');
const { createMeshRouter } = require('../routes/mesh');
const { TOPICS } = require('../services/engine-events');

const HUB_KEY = `${'H'.repeat(43)}=`;
const ENGINE_KEY = `${'E'.repeat(43)}=`;
const PHONE_KEY = `${'P'.repeat(43)}=`;
const PHONE_KEY2 = `${'Q'.repeat(43)}=`;
const DEVICE = 'dev12345abcd';

function setup({ enabled = true, hubFails = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-mesh-phone-'));
  const world = { state: cleanState({ members: [{ id: 'inst-tm1', name: 'TM1', kind: 'engine', publicKey: ENGINE_KEY, address: '10.8.8.10', routes: ['192.168.1.0/24'] }] }), calls: [], events: [], timers: [], enabled };
  const exec = async (file, args) => {
    const command = args[args.length - 1];
    world.calls.push(command);
    if (hubFails) throw Object.assign(new Error('x'), { stderr: `error: ${hubFails}\n` });
    if (command === 'info') return JSON.stringify({ publicKey: HUB_KEY, port: 13820, subnet: '10.8.8.0/24', address: '10.8.8.1' });
    return '{"ok":true}';
  };
  const hub = createHub({ dir, host: '82.156.109.160', exec });
  let counter = 0;
  const phone = createMeshPhone({
    readValue: () => world.state, writeValue: value => { world.state = JSON.parse(JSON.stringify(value)); }, hub, enabled: () => world.enabled,
    emit: (topic, options) => { world.events.push({ topic, data: options.data }); return true; }, now: () => 1_700_000_000_000, wakeTimeoutMs: 50,
    later: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); }, newId: () => `req${++counter}`,
  });
  return { world, phone, hub };
}

test('the topic mesh-wake is an engine topic', () => assert.equal(TOPICS['mesh-wake'], 'engine'));

test('join: address .20, the hub gets the key without routes, the answer has the hub, the subnet and the gateway routes of the engine members', async () => {
  const { world, phone } = setup();
  const answer = await phone.join({ deviceId: DEVICE, name: 'Pixel', publicKey: PHONE_KEY });
  assert.deepEqual(world.calls, ['info', `add ${PHONE_KEY} 10.8.8.20/32`]);
  assert.deepEqual(answer, { member: { id: `phone:${DEVICE}`, name: 'Pixel', address: '10.8.8.20' }, subnet: '10.8.8.0/24', mtu: 1280, keepalive: 25, hub: { endpoint: '82.156.109.160:13820', public_key: HUB_KEY }, routes: ['192.168.1.0/24'] });
  const stored = world.state.members.find(member => member.kind === 'phone');
  assert.deepEqual([stored.id, stored.address, stored.routes, stored.publicKey], [`phone:${DEVICE}`, '10.8.8.20', [], PHONE_KEY]);
  assert.equal(JSON.stringify(world.state).includes('PRIVATE'), false);
  // The same device again: same address, no duplicate. A new key: the old one is removed on the hub first.
  await phone.join({ deviceId: DEVICE, name: 'Pixel 2', publicKey: PHONE_KEY });
  assert.equal(world.state.members.filter(member => member.kind === 'phone').length, 1);
  world.calls.length = 0;
  await phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY2 });
  assert.deepEqual(world.calls, ['info', `remove ${PHONE_KEY}`, `add ${PHONE_KEY2} 10.8.8.20/32`]);
  assert.equal(world.state.members.find(member => member.kind === 'phone').name, 'Pixel 2');
  // A second phone gets the first free address from .30.
  const second = await phone.join({ deviceId: 'otherdevice99', publicKey: `${'R'.repeat(43)}=` });
  assert.equal(second.member.address, '10.8.8.30');
});

test('join refuses: the app off, a bad id, a bad key, a key of another member, a hub that fails', async () => {
  const off = setup({ enabled: false });
  await assert.rejects(off.phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY }), { code: 'MESH_OFF' });
  const { phone } = setup();
  await assert.rejects(phone.join({ deviceId: 'x', publicKey: PHONE_KEY }), { code: 'MESH_BAD_DEVICE' });
  await assert.rejects(phone.join({ deviceId: DEVICE, publicKey: 'nope' }), { code: 'MESH_BAD_KEY' });
  await assert.rejects(phone.join({ deviceId: DEVICE, publicKey: ENGINE_KEY }), { code: 'MESH_KEY_IN_USE' });
  const broken = setup({ hubFails: 'no route to host' });
  await assert.rejects(broken.phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY }), { code: 'MESH_HUB_FAILED' });
  assert.equal(broken.world.state.members.some(member => member.kind === 'phone'), false, 'a failed hub leaves no member');
});

test('wake: an engine event, the phone answers up; other states give their reason; no answer times out', async () => {
  const { world, phone } = setup();
  await phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY });
  const id = `phone:${DEVICE}`;
  const first = phone.wake(id);
  assert.deepEqual(world.events[0], { topic: 'mesh-wake', data: { action: 'wake', id: 'req1', member: id, at: 1_700_000_000_000 } });
  phone.report({ deviceId: DEVICE, state: 'up', request: 'req1' });
  assert.deepEqual(await first, { ok: true, state: 'up', reason: '', member: { id, name: 'Phone', address: '10.8.8.20' } });
  const second = phone.wake(id);
  phone.report({ deviceId: DEVICE, state: 'busy-vpn', request: 'req2' });
  const busy = await second;
  assert.deepEqual([busy.ok, busy.state], [false, 'busy-vpn']);
  assert.match(busy.reason, /another VPN/);
  const consent = phone.wake(id);
  phone.report({ deviceId: DEVICE, state: 'needs-consent', request: 'req3' });
  assert.match((await consent).reason, /permission/);
  const silent = await phone.wake(id);
  assert.deepEqual([silent.ok, silent.state], [false, 'no-answer']);
  await assert.rejects(phone.wake('phone:nobody'), { code: 'MESH_NO_MEMBER' });
  await assert.rejects(phone.wake('inst-tm1'), { code: 'MESH_NO_MEMBER' });
  world.enabled = false;
  await assert.rejects(phone.wake(id), { code: 'MESH_OFF' });
});

test('report: only a known phone and a known state; the last report shows in the member decoration; a report of another request does not answer a wake', async () => {
  const { phone } = setup();
  await phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY });
  assert.throws(() => phone.report({ deviceId: 'unknowndevice', state: 'up' }), { code: 'MESH_NO_MEMBER' });
  assert.throws(() => phone.report({ deviceId: DEVICE, state: 'flying' }), { code: 'MESH_BAD_STATE' });
  phone.report({ deviceId: DEVICE, state: 'stopped', reason: 'idle' });
  assert.deepEqual(phone.decorate({ kind: 'phone', id: `phone:${DEVICE}` }), { phone: { state: 'stopped', reason: 'Stopped after the idle time', at: 1_700_000_000_000 } });
  phone.report({ deviceId: DEVICE, state: 'error', reason: 'odd\u0000text' });
  assert.equal(phone.decorate({ kind: 'phone', id: `phone:${DEVICE}` }).phone.reason, 'odd text', 'an unknown text is kept, cleaned');
  assert.deepEqual(phone.decorate({ kind: 'engine', id: 'inst-tm1' }), {});
  const waiting = phone.wake(`phone:${DEVICE}`);
  phone.report({ deviceId: DEVICE, state: 'up', request: 'someone-else' });
  assert.equal((await waiting).state, 'no-answer');
});

test('the way a phone is up: kept with `up` only, shown with the member and in a wake\'s answer; an older app sends none', async () => {
  const { phone } = setup();
  await phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY });
  const member = { kind: 'phone', id: `phone:${DEVICE}` };
  phone.report({ deviceId: DEVICE, state: 'up', via: 'vpn' });
  assert.deepEqual(phone.decorate(member), { phone: { state: 'up', reason: '', at: 1_700_000_000_000, via: 'vpn' } });
  for (const report of [{ state: 'up' }, { state: 'up', via: 'other' }, { state: 'stopped', via: 'vpn' }]) {
    phone.report({ deviceId: DEVICE, ...report });
    assert.equal('via' in phone.decorate(member).phone, false, JSON.stringify(report));
  }
  const waiting = phone.wake(`phone:${DEVICE}`);
  phone.report({ deviceId: DEVICE, state: 'up', via: 'vpn', request: 'req1' });
  assert.equal((await waiting).via, 'vpn');
});

test('remove: the hub first (a failure changes nothing), then the record; a phone is told; this computer cannot be removed; rename', async () => {
  const { world, phone } = setup();
  await phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY });
  const id = `phone:${DEVICE}`;
  assert.deepEqual(await phone.rename(id, '  My   phone '), { ok: true, id, name: 'My   phone' });
  assert.throws(() => phone.rename(id, ' '), { code: 'MESH_BAD_NAME' });
  await assert.rejects(phone.remove('inst-tm1', 'inst-tm1'), { code: 'MESH_SELF' });
  await assert.rejects(phone.remove('ghost', 'inst-tm1'), { code: 'MESH_NO_MEMBER' });
  world.calls.length = 0;
  assert.deepEqual(await phone.remove(id, 'inst-tm1'), { ok: true, removed: id });
  assert.deepEqual(world.calls, [`remove ${PHONE_KEY}`]);
  assert.equal(world.state.members.some(member => member.id === id), false);
  assert.deepEqual(world.events.at(-1).data, { action: 'remove', id: 'req1', member: id, at: 1_700_000_000_000 });
  const broken = setup({ hubFails: 'down' });
  broken.world.state.members.push({ id: 'phone:zzzzzzzz', name: 'P', kind: 'phone', publicKey: PHONE_KEY, address: '10.8.8.20', routes: [] });
  await assert.rejects(broken.phone.remove('phone:zzzzzzzz', 'inst-tm1'), { code: 'MESH_HUB_FAILED' });
  assert.equal(broken.world.state.members.some(member => member.id === 'phone:zzzzzzzz'), true);
  assert.equal(broken.world.events.length, 0, 'the phone is told only after the hub removed it');
});

test('the engine join keeps a phone that joined while it talked to the hub', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-mesh-phone-join-'));
  fs.writeFileSync(path.join(dir, 'control_key'), 'KEY', { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'known_hosts'), 'HOSTS', { mode: 0o600 });
  let state = cleanState({});
  const hub = createHub({
    dir, host: '1.2.3.4', exec: async (file, args) => {
      const command = args[args.length - 1];
      if (command.startsWith('add ')) state = { ...state, members: [...state.members, { id: `phone:${DEVICE}`, name: 'P', kind: 'phone', publicKey: PHONE_KEY, address: '10.8.8.20', routes: [] }] };
      return command === 'info' ? JSON.stringify({ publicKey: HUB_KEY, port: 13820, subnet: '10.8.8.0/24', address: '10.8.8.1' }) : '{"ok":true}';
    },
  });
  const mesh = createMesh({ readValue: () => state, writeValue: value => { state = JSON.parse(JSON.stringify(value)); }, dir, hub, binary: { supported: true, path: () => null, ensure: async () => false, status: () => ({}), stop() {} }, enabled: () => true, identity: () => ({ instance_id: 'inst-tm1', name: 'TM1' }) });
  await mesh.join();
  assert.deepEqual(state.members.map(member => member.id).sort(), ['inst-tm1', `phone:${DEVICE}`]);
});

async function serve(app) {
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { call, close: () => server.close() };
}
const open = (req, res, next) => next();

test('the app routes: join, state, enabled; a removed phone gets 404 MESH_NO_MEMBER', async () => {
  const { phone } = setup();
  const app = express();
  app.use('/api/android-app/mesh', createMeshAppRouter({ phone, enabled: () => true, requireAuth: open }));
  const api = await serve(app);
  try {
    assert.deepEqual((await api.call('GET', '/api/android-app/mesh')).body, { enabled: true });
    const joined = await api.call('POST', '/api/android-app/mesh/join', { device_id: DEVICE, name: 'Pixel', public_key: PHONE_KEY });
    assert.deepEqual([joined.status, joined.body.member.address, joined.body.hub.public_key], [200, '10.8.8.20', HUB_KEY]);
    assert.deepEqual((await api.call('POST', '/api/android-app/mesh/state', { device_id: DEVICE, state: 'up', via: 'vpn' })).body, { ok: true });
    assert.equal(phone.decorate({ kind: 'phone', id: `phone:${DEVICE}` }).phone.via, 'vpn');
    const missing = await api.call('POST', '/api/android-app/mesh/state', { device_id: 'unknowndevice', state: 'up' });
    assert.deepEqual([missing.status, missing.body.error], [404, 'MESH_NO_MEMBER']);
    assert.equal((await api.call('POST', '/api/android-app/mesh/join', { device_id: DEVICE, public_key: 'bad' })).body.error, 'MESH_BAD_KEY');
  } finally { api.close(); }
});

test('the page routes: wake, rename and remove a member', async () => {
  const { world, phone } = setup();
  await phone.join({ deviceId: DEVICE, publicKey: PHONE_KEY });
  const app = express();
  app.use('/api/mesh', createMeshRouter({ mesh: {}, phone, selfId: 'inst-tm1', requireAuth: open }));
  const api = await serve(app);
  try {
    const id = encodeURIComponent(`phone:${DEVICE}`);
    const woke = await api.call('POST', '/api/mesh/wake', { member: `phone:${DEVICE}` });
    assert.deepEqual([woke.status, woke.body.ok, woke.body.state], [200, false, 'no-answer']);
    assert.equal((await api.call('PATCH', `/api/mesh/members/${id}`, { name: 'Torin phone' })).body.name, 'Torin phone');
    assert.equal((await api.call('DELETE', '/api/mesh/members/inst-tm1')).body.error, 'MESH_SELF');
    assert.equal((await api.call('DELETE', `/api/mesh/members/${id}`)).body.removed, `phone:${DEVICE}`);
    assert.equal(world.state.members.some(member => member.kind === 'phone'), false);
    assert.equal((await api.call('POST', '/api/mesh/wake', { member: `phone:${DEVICE}` })).status, 404);
  } finally { api.close(); }
});
