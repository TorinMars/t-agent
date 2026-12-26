'use strict';
// The phone as a member of the private network ("The phone as a member" in docs/design/private-network.md), the engine's side. The Android app makes its own WireGuard
// key pair (the private half never leaves the phone), tells the engine the public half (`join`), and the engine registers it on the hub through the restricted control key
// (the same services/mesh-hub.js as this computer's own member), keeps the member record (`kind: 'phone'`, an engine-neutral id `phone:<device id>`, address .20 for the
// first phone) in `mesh_v1`, and hands the phone what it needs: the hub, the networks to route (the gateway routes of the engine members) and the keepalive.
//
// The phone is not always connected (battery): it is woken on demand. `wake` makes an engine event (topic `mesh-wake`) on the app's live connection; the app starts the VPN
// and tells the engine the result with `report` (a state word), which `wake` waits for. States the phone reports:
//   up              the tunnel is running
//   stopped         the tunnel is off (the person, the idle time, or Android ended it)
//   needs-consent   Android's VPN consent was never given: only the person can give it, on the phone
//   busy-vpn        another VPN is on and the phone is set not to replace it for a remote wake
//   not-registered  the phone has no registration (or the engine no longer knows it)
//   error           the tunnel could not start (`reason` says why)
// With `up` the phone says which way it is up (`via`): `system`, the private network's own VPN, or `vpn`, through the T-Agent VPN ("Together with the T-Agent VPN").
// An older app sends none.
// Nothing here holds a key of the phone, and nothing is logged but the verb and the member's id.
const crypto = require('node:crypto');
const meshNet = require('../lib/mesh-net');
const { MeshError, cleanState } = require('./mesh');
const { PUBKEY } = require('./mesh-hub');

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const NAME_MAX = 60;
const WAKE_TIMEOUT_MS = 25_000;
const STATES = Object.freeze(['up', 'stopped', 'needs-consent', 'busy-vpn', 'not-registered', 'error']);
const WAYS = Object.freeze(['system', 'vpn']);
const MTU = 1280;
const KEEPALIVE = 25;

const cleanName = value => [...String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, NAME_MAX).join('');
const REASONS = Object.freeze({
  'needs-consent': 'The VPN permission was never given on the phone: turn Private network on once in the VPN screen of the T-Agent app',
  'busy-vpn': 'The phone is busy with another VPN and is set not to replace it',
  'not-registered': 'The phone is not registered as a member',
  'no-answer': 'The phone did not answer: it is off, or its connection to this engine is down',
});

// What the phone's own codes of `reason` (core/Mesh.kt MeshReason) say, for the page and tcli. Another text of the phone is kept as it is.
const STOP_REASONS = Object.freeze({
  idle: 'Stopped after the idle time',
  person: 'Turned off on the phone',
  revoked: 'Another VPN took over on the phone',
  removed: 'Removed from the network',
  'establish-failed': 'Android did not let the app start a VPN',
  'start-refused': 'Android did not let the app start the VPN in the background',
  'helper-failed': 'The network program on the phone stopped',
  'no-helper': 'The network program is missing from the phone\u2019s app',
  restored: 'Came back by itself after an update, a restart or the app being closed',
  'restore-too-often': 'Did not come back: the app was closed several times in a row',
});

function createMeshPhone({
  readValue, writeValue, hub, enabled, emit, now = Date.now, wakeTimeoutMs = WAKE_TIMEOUT_MS,
  later = (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return () => clearTimeout(t); },
  newId = () => crypto.randomBytes(8).toString('hex'),
} = {}) {
  const read = () => cleanState(readValue());
  const phones = new Map(); // member id -> { state, reason, at }
  const pending = new Map(); // wake request id -> { member, resolve }

  const requireOn = () => { if (!enabled()) throw new MeshError('MESH_OFF', 'The private network app is off on this engine', 409); };
  const find = (state, id) => state.members.find(member => member.id === id);
  const phoneOf = (state, id) => {
    const member = find(state, String(id || ''));
    if (!member || member.kind !== 'phone') throw new MeshError('MESH_NO_MEMBER', 'There is no phone with this id in the private network', 404);
    return member;
  };

  // The networks the phone routes into the mesh: what the engine members are gateways for.
  const gatewayRoutes = state => [...new Set(state.members.filter(member => member.kind === 'engine').flatMap(member => member.routes))].slice(0, meshNet.MAX_ROUTES);

  // Registers (or refreshes) the phone and returns its configuration. Idempotent: the same device id keeps its address.
  async function join({ deviceId, name, publicKey } = {}) {
    requireOn();
    if (!DEVICE_ID.test(String(deviceId || ''))) throw new MeshError('MESH_BAD_DEVICE', 'The device id is 8 to 64 letters, digits, - or _');
    if (!PUBKEY.test(String(publicKey || ''))) throw new MeshError('MESH_BAD_KEY', 'The public key is not valid');
    const id = `phone:${deviceId}`;
    const info = await hub.info();
    let state = read();
    if (info.subnet !== state.subnet) throw new MeshError('MESH_SUBNET_MISMATCH', `The hub serves ${info.subnet}, not ${state.subnet}`, 409);
    const mine = find(state, id);
    const others = state.members.filter(member => member.id !== id);
    if (others.some(member => member.publicKey === publicKey)) throw new MeshError('MESH_KEY_IN_USE', 'This key belongs to another member', 409);
    const address = mine ? mine.address : meshNet.allocate(state.subnet, others, meshNet.addressOf(state.subnet, meshNet.PHONE_HOST));
    if (!address) throw new MeshError('MESH_NO_ADDRESS', 'The subnet has no free address', 409);
    if (mine && mine.publicKey !== publicKey) await hub.remove(mine.publicKey); // a new key for the same phone replaces the old one
    await hub.add(publicKey, address, []);
    state = read(); // the hub calls took time: the state may have changed
    const member = { id, name: cleanName(name) || (mine && mine.name) || 'Phone', kind: 'phone', publicKey, address, routes: [] };
    writeValue({ ...state, hub: { host: state.hub.host, port: info.port, publicKey: info.publicKey }, members: [...state.members.filter(item => item.id !== id), member] });
    return {
      member: { id, name: member.name, address }, subnet: state.subnet, mtu: MTU, keepalive: KEEPALIVE,
      hub: { endpoint: `${state.hub.host}:${info.port}`, public_key: info.publicKey }, routes: gatewayRoutes(state),
    };
  }

  // What the phone says about itself (a wake's answer, a stop, a revoke). `request` is the id the wake event carried, when this answers one.
  function report({ deviceId, state: word, reason, request, via } = {}) {
    const id = `phone:${deviceId}`;
    const current = read();
    if (!DEVICE_ID.test(String(deviceId || '')) || !find(current, id)) throw new MeshError('MESH_NO_MEMBER', 'This phone is not a member of the private network', 404);
    if (!STATES.includes(word)) throw new MeshError('MESH_BAD_STATE', 'Unknown state');
    const text = String(reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
    const way = word === 'up' && WAYS.includes(via) ? { via } : {};
    phones.set(id, { state: word, reason: STOP_REASONS[text] || text, at: now(), ...way });
    const wait = pending.get(String(request || ''));
    if (wait && wait.member === id) { pending.delete(request); wait.resolve({ state: word, reason: text, ...way }); }
    return { ok: true };
  }

  // Asks the phone to bring its tunnel up and waits for its answer. { ok, state, reason, member }.
  async function wake(id) {
    requireOn();
    const member = phoneOf(read(), id);
    const request = newId();
    const answer = new Promise(resolve => {
      const cancel = later(() => { if (pending.delete(request)) resolve({ state: 'no-answer', reason: REASONS['no-answer'] }); }, wakeTimeoutMs);
      pending.set(request, { member: member.id, resolve: value => { cancel(); resolve(value); } });
    });
    if (!emit('mesh-wake', { data: { action: 'wake', id: request, member: member.id, at: now() } })) {
      pending.delete(request);
      throw new MeshError('MESH_NO_EVENT', 'The wake request could not be sent', 500);
    }
    const result = await answer;
    return { ok: result.state === 'up', state: result.state, reason: REASONS[result.state] || result.reason || '', ...(result.via ? { via: result.via } : {}), member: { id: member.id, name: member.name, address: member.address } };
  }

  // Removes any member but this computer: on the hub first (a failure leaves everything as it was), then the record; a phone is told to stop and forget.
  async function remove(id, selfId) {
    requireOn();
    const state = read();
    const member = find(state, String(id || ''));
    if (!member) throw new MeshError('MESH_NO_MEMBER', 'There is no member with this id', 404);
    if (member.id === selfId) throw new MeshError('MESH_SELF', 'This computer cannot remove itself here: turn the app off instead', 409);
    await hub.remove(member.publicKey);
    const fresh = read();
    writeValue({ ...fresh, members: fresh.members.filter(item => item.id !== member.id) });
    phones.delete(member.id);
    if (member.kind === 'phone') emit('mesh-wake', { data: { action: 'remove', id: newId(), member: member.id, at: now() } });
    return { ok: true, removed: member.id };
  }

  function rename(id, name) {
    const state = read();
    const member = find(state, String(id || ''));
    if (!member) throw new MeshError('MESH_NO_MEMBER', 'There is no member with this id', 404);
    const clean = cleanName(name);
    if (!clean) throw new MeshError('MESH_BAD_NAME', 'The name is empty');
    writeValue({ ...state, members: state.members.map(item => (item.id === member.id ? { ...item, name: clean } : item)) });
    return { ok: true, id: member.id, name: clean };
  }

  // The extra fields of a member in the status: what the phone last said.
  const decorate = member => {
    if (member.kind !== 'phone') return {};
    const last = phones.get(member.id);
    return { phone: last ? { state: last.state, reason: last.reason, at: last.at, ...(last.via ? { via: last.via } : {}) } : null };
  };

  return { join, report, wake, remove, rename, decorate, STATES };
}

// The same key as services/mesh.js (the phones are members of the same state).
const STATE_KEY = 'mesh_v1';
let shared = null;
function sharedMeshPhone() {
  if (shared) return shared;
  const store = require('./settings-sync-store');
  const db = require('../db');
  const mesh = require('./mesh').sharedMesh();
  shared = createMeshPhone({
    readValue: () => store.readState(db, STATE_KEY), writeValue: value => store.writeState(db, STATE_KEY, value), hub: mesh.hub,
    enabled: () => !require('../lib/data-home').runningTests() && require('./apps-enabled').isOn(db, 'mesh'), emit: (topic, options) => require('./engine-events').emit(topic, options) !== null,
  });
  return shared;
}
const setSharedMeshPhone = value => { shared = value; };

module.exports = { createMeshPhone, sharedMeshPhone, setSharedMeshPhone, STATES, MTU, KEEPALIVE, REASONS, STOP_REASONS };
