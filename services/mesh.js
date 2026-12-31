'use strict';
// The private network of this engine ("The engine" in docs/design/private-network.md): while the app `mesh` is on, this computer is a member of the mesh whose hub is the
// owner's VPS. It keeps the state (system_state `mesh_v1`, device scope), makes this member's WireGuard key (<data home>/mesh/wg.key, mode 600, never synced or logged),
// registers the member on the hub through the restricted control key (services/mesh-hub.js) and supervises the helper program `tagent-mesh` (services/mesh-binary.js; started
// while the app is on, restarted with a growing pause, stopped when it goes off). The helper needs no root: it holds its own network stack.
//
// States: 'off' (the app is off), 'unsupported', 'needs-key' (no control key in the mesh folder: this engine cannot register on the hub), 'downloading', 'starting',
// 'running', 'error' (`error` says why; the next attempt follows).
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn: spawnDefault } = require('node:child_process');
const meshNet = require('../lib/mesh-net');
const { HubError } = require('./mesh-hub');

const STATE_KEY = 'mesh_v1';
const DEFAULT_HUB_HOST = '82.156.109.160';
const DEFAULT_ROUTES = Object.freeze(['192.168.1.0/24']);
const DEFAULT_PROXY_PORT = 13831;
const TICK_MS = 10_000;
const BACKOFF_FIRST_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;
const MEMBERS_TTL_MS = 15_000;
const NAME_MAX = 60;
const ID = /^[A-Za-z0-9:_-]{1,80}$/;

class MeshError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.name = 'MeshError'; this.code = code; this.statusCode = statusCode; }
}

const validPort = value => Number.isInteger(value) && value >= 1024 && value <= 65535;

// The stored value, cleaned: unknown fields dropped, bad ones replaced by the defaults.
function cleanState(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const subnet = typeof value.subnet === 'string' && meshNet.validateSubnet(value.subnet).ok ? value.subnet : meshNet.DEFAULT_SUBNET;
  const hub = value.hub && typeof value.hub === 'object' ? value.hub : {};
  const self = value.self && typeof value.self === 'object' ? value.self : {};
  const routes = Array.isArray(self.gatewayRoutes) && meshNet.validateRoutes(self.gatewayRoutes, subnet).ok ? self.gatewayRoutes.slice() : DEFAULT_ROUTES.slice();
  const members = (Array.isArray(value.members) ? value.members : []).filter(member => member && typeof member === 'object' && ID.test(String(member.id || ''))
    && /^[A-Za-z0-9+/]{43}=$/.test(String(member.publicKey || '')) && meshNet.validMemberAddress(subnet, member.address)).slice(0, 64).map(member => ({
    id: member.id, name: typeof member.name === 'string' ? [...member.name].slice(0, NAME_MAX).join('') : '', kind: ['engine', 'phone', 'other'].includes(member.kind) ? member.kind : 'other',
    publicKey: member.publicKey, address: member.address, routes: Array.isArray(member.routes) ? member.routes.filter(r => meshNet.validateRoute(r, subnet).ok).slice(0, meshNet.MAX_ROUTES) : [],
  }));
  return {
    subnet,
    hub: { host: typeof hub.host === 'string' && /^[0-9.]{7,15}$/.test(hub.host) ? hub.host : DEFAULT_HUB_HOST, port: validPort(hub.port) ? hub.port : 13820, publicKey: typeof hub.publicKey === 'string' ? hub.publicKey : '' },
    self: { gatewayRoutes: routes, proxyPort: validPort(self.proxyPort) ? self.proxyPort : DEFAULT_PROXY_PORT },
    members,
  };
}

// A question to the helper's control socket: one JSON line out, one back.
function askControl(socketPath, request, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let data = '';
    const fail = error => { socket.destroy(); reject(error); };
    socket.setTimeout(timeoutMs, () => fail(new Error('The helper did not answer')));
    socket.on('error', fail);
    socket.on('data', chunk => { data += chunk; if (data.includes('\n')) { socket.end(); try { resolve(JSON.parse(data.split('\n')[0])); } catch (error) { reject(error); } } });
    socket.on('end', () => { if (!data.includes('\n')) { try { resolve(JSON.parse(data)); } catch (error) { reject(error); } } });
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
  });
}

function createMesh({
  readValue, writeValue, dir, hub, binary, enabled, identity, decorate = () => ({}), spawn = spawnDefault, ask = askControl, now = Date.now,
  later = (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return () => clearTimeout(t); },
  every = (fn, ms) => { const t = setInterval(fn, ms); if (t.unref) t.unref(); return () => clearInterval(t); }, log = () => {},
} = {}) {
  const files = { wgKey: path.join(dir, 'wg.key'), config: path.join(dir, 'helper.json'), socket: path.join(dir, 'helper.sock') };
  const run = { child: null, state: 'off', error: '', since: 0, backoff: BACKOFF_FIRST_MS, cancelRestart: null, stopping: false, busy: null, status: null, members: null, membersAt: 0, registeredKey: '' };

  const read = () => cleanState(readValue());
  const save = value => { writeValue(value); return value; };
  const hasControlKey = () => { try { return fs.statSync(hub.files.key).isFile() && fs.statSync(hub.files.known).isFile(); } catch { return false; } };

  // This member's WireGuard key pair: made once on this computer, the private half kept in the mesh folder only.
  function keyPair() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let priv;
    try { priv = Buffer.from(fs.readFileSync(files.wgKey, 'utf8').trim(), 'base64'); } catch { priv = null; }
    if (!priv || priv.length !== 32) {
      const pair = crypto.generateKeyPairSync('x25519');
      priv = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
      fs.writeFileSync(files.wgKey, `${priv.toString('base64')}\n`, { mode: 0o600 });
    }
    const publicKey = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), priv]), format: 'der', type: 'pkcs8' }))
      .export({ type: 'spki', format: 'der' }).subarray(-32);
    return { privateKey: priv.toString('base64'), publicKey: publicKey.toString('base64') };
  }

  // Joins the mesh: the hub's key, this member's address, its registration on the hub. Idempotent; returns the helper's configuration.
  async function join() {
    if (!hasControlKey()) throw new MeshError('MESH_NEEDS_KEY', 'This computer has no control key for the hub (the mesh folder lacks control_key and known_hosts)', 409);
    const state = read();
    const pair = keyPair();
    const info = await hub.info();
    if (info.subnet !== state.subnet) throw new MeshError('MESH_SUBNET_MISMATCH', `The hub serves ${info.subnet}, not ${state.subnet}`, 409);
    const me = identity();
    const others = state.members.filter(member => member.id !== me.instance_id);
    const mine = state.members.find(member => member.id === me.instance_id);
    const address = mine ? mine.address : meshNet.allocate(state.subnet, others, meshNet.addressOf(state.subnet, meshNet.SELF_HOST));
    if (!address) throw new MeshError('MESH_NO_ADDRESS', 'The subnet has no free address', 409);
    const routes = state.self.gatewayRoutes;
    const member = { id: me.instance_id, name: me.name || '', kind: 'engine', publicKey: pair.publicKey, address, routes };
    const registration = `${pair.publicKey}|${address}|${routes.join(',')}|${info.publicKey}`;
    if (run.registeredKey !== registration) {
      await hub.add(pair.publicKey, address, routes);
      run.registeredKey = registration;
    }
    // Read again: the hub calls took time, and a phone may have joined meanwhile (services/mesh-phone.js).
    const fresh = read();
    save({ ...fresh, hub: { host: state.hub.host, port: info.port, publicKey: info.publicKey }, members: [...fresh.members.filter(item => item.id !== me.instance_id), member] });
    return { pair, info, address, routes, state };
  }

  function helperConfig({ pair, info, address, routes, state }) {
    return {
      privateKey: pair.privateKey, address, hub: { endpoint: `${state.hub.host}:${info.port}`, publicKey: info.publicKey }, allowedIPs: [state.subnet],
      keepalive: 25, gatewayRoutes: routes, proxyPort: state.self.proxyPort, controlSocket: files.socket,
    };
  }

  function launch(config) {
    fs.writeFileSync(files.config, `${JSON.stringify(config)}\n`, { mode: 0o600 });
    const child = spawn(binary.path(), ['-config', files.config], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH || '' } });
    run.child = child;
    run.state = 'starting';
    run.since = now();
    let buffer = '';
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        try {
          const event = JSON.parse(line);
          if (event.event === 'up') { run.state = 'running'; run.error = ''; run.backoff = BACKOFF_FIRST_MS; }
          if (event.event === 'status' && event.status) run.status = event.status;
        } catch { /* a line that is not an event */ }
      }
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-400); });
    child.on('error', error => { run.error = `The helper could not start: ${error.code || error.message}`; });
    child.on('exit', (code, signal) => {
      if (run.child === child) run.child = null;
      run.status = null;
      fs.rmSync(files.config, { force: true });
      if (run.stopping) return;
      run.state = 'error';
      run.error = run.error || `The helper stopped (${signal || `exit ${code}`})${stderr.trim() ? `: ${stderr.trim().split('\n').pop()}` : ''}`;
      log(`mesh helper ended: ${signal || code}`);
      const wait = run.backoff;
      run.backoff = Math.min(run.backoff * 2, BACKOFF_MAX_MS);
      run.cancelRestart = later(() => { run.cancelRestart = null; void tick(); }, wait);
    });
  }

  async function stopHelper() {
    if (run.cancelRestart) { run.cancelRestart(); run.cancelRestart = null; }
    const child = run.child;
    if (!child) return;
    run.stopping = true;
    await new Promise(resolve => {
      const kill = later(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000);
      child.once('exit', () => { kill(); resolve(); });
      try { child.kill('SIGTERM'); } catch { resolve(); }
    });
    run.stopping = false;
    run.child = null;
  }

  // One look at what should run: the app on starts the helper (joining first), the app off stops it.
  function tick() {
    if (run.busy) return run.busy;
    run.busy = (async () => {
      if (!enabled()) { if (run.child) await stopHelper(); run.state = 'off'; run.error = ''; return; }
      if (!binary.supported) { run.state = 'unsupported'; return; }
      if (run.child || run.cancelRestart) return;
      if (!hasControlKey()) { run.state = 'needs-key'; return; }
      if (!binary.path()) {
        run.state = 'downloading';
        if (!(await binary.ensure()) && !binary.path()) { const st = binary.status(); if (st.state === 'failed') { run.state = 'error'; run.error = st.error; } return; }
      }
      try { launch(helperConfig(await join())); } catch (error) {
        run.state = 'error';
        run.error = error instanceof MeshError || error instanceof HubError ? error.message : 'Could not join the network';
        const wait = run.backoff;
        run.backoff = Math.min(run.backoff * 2, BACKOFF_MAX_MS);
        run.cancelRestart = later(() => { run.cancelRestart = null; void tick(); }, wait);
      }
    })().finally(() => { run.busy = null; });
    return run.busy;
  }

  async function members() {
    const state = read();
    if (!run.members || now() - run.membersAt > MEMBERS_TTL_MS) {
      try { run.members = await hub.list(); run.membersAt = now(); } catch { run.members = run.members || null; }
    }
    const live = new Map((run.members || []).map(row => [row.publicKey, row]));
    return state.members.map(member => {
      const row = live.get(member.publicKey);
      return { ...member, self: member.id === identity().instance_id, lastHandshake: row ? row.latestHandshake || 0 : 0, rx: row ? row.rx || 0 : 0, tx: row ? row.tx || 0 : 0, ...decorate(member) };
    });
  }

  // This computer's address in the private network, or null (no file or network access besides the kept state).
  function selfAddress() {
    const me = identity();
    const mine = read().members.find(member => member.id === me.instance_id);
    return enabled() && mine ? mine.address : null;
  }

  async function status() {
    const state = read();
    const me = identity();
    const mine = state.members.find(member => member.id === me.instance_id);
    let helper = run.status;
    if (run.child && run.state === 'running') { try { helper = await ask(files.socket, { cmd: 'status' }, 3000); run.status = helper; } catch { /* the last status stays */ } }
    return {
      enabled: Boolean(enabled()), supported: binary.supported, state: run.state, error: run.error, since: run.since || null,
      subnet: state.subnet, hub: { host: state.hub.host, port: state.hub.port, publicKey: state.hub.publicKey },
      self: { id: me.instance_id, address: mine ? mine.address : null, gatewayRoutes: state.self.gatewayRoutes, proxy: run.state === 'running' && helper ? helper.proxy || null : null,
        proxyPort: state.self.proxyPort, lastHandshake: helper ? helper.lastHandshake || 0 : 0, rxBytes: helper ? helper.rxBytes || 0 : 0, txBytes: helper ? helper.txBytes || 0 : 0,
        flows: helper ? (helper.tcpFlows || 0) + (helper.udpFlows || 0) : 0 },
      binary: binary.status(), has_control_key: hasControlKey(),
      members: await members(),
    };
  }

  // Changes the settings: the gateway routes (a running helper is restarted with them) and the local proxy port.
  async function configure({ gatewayRoutes, proxyPort } = {}) {
    const state = read();
    const next = { ...state, self: { ...state.self } };
    if (gatewayRoutes !== undefined) {
      const check = meshNet.validateRoutes(gatewayRoutes, state.subnet);
      if (!check.ok) throw new MeshError('MESH_BAD_ROUTE', check.error);
      next.self.gatewayRoutes = gatewayRoutes.slice();
    }
    if (proxyPort !== undefined) {
      if (!validPort(proxyPort)) throw new MeshError('MESH_BAD_PORT', 'The proxy port must be between 1024 and 65535');
      next.self.proxyPort = proxyPort;
    }
    save(next);
    if (run.child) { await stopHelper(); run.state = 'starting'; }
    void tick();
    return status();
  }

  async function ping(address, count = 3) {
    if (!run.child || run.state !== 'running') throw new MeshError('MESH_NOT_RUNNING', 'The private network is not running on this computer', 409);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(address))) throw new MeshError('MESH_BAD_ADDRESS', 'The address must be an IPv4 address');
    return ask(files.socket, { cmd: 'ping', addr: address, count }, 20_000);
  }

  let stopTick = null;
  const start = () => { if (!stopTick) { stopTick = every(() => { void tick(); }, TICK_MS); void tick(); } };
  const shutdown = async () => { if (stopTick) { stopTick(); stopTick = null; } await stopHelper(); binary.stop(); };
  // The program must not outlive the engine.
  const shutdownSync = () => { if (run.child) { run.stopping = true; try { run.child.kill('SIGTERM'); } catch { /* gone */ } } };

  return { start, tick, status, selfAddress, configure, ping, shutdown, shutdownSync, join, files, hub, get state() { return run.state; } };
}

let shared = null;
function sharedMesh() {
  if (shared) return shared;
  const dataHome = require('../lib/data-home');
  const config = require('../config');
  const db = require('../db');
  const store = require('./settings-sync-store');
  const dir = path.join(dataHome.paths().root, 'mesh');
  const download = config.updateCheckEnabled && !dataHome.runningTests();
  const { createMeshBinary } = require('./mesh-binary');
  const { createHub } = require('./mesh-hub');
  // The release that last built the helper (`mesh_version`), which holds its file.
  const version = require('../lib/product-version').meshVersion(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'VERSION.json'), 'utf8')));
  const read = () => store.readState(db, STATE_KEY);
  shared = createMesh({
    readValue: read, writeValue: value => store.writeState(db, STATE_KEY, value), dir,
    hub: createHub({ dir, host: cleanState(read()).hub.host }),
    binary: createMeshBinary({ dir: download ? dir : null, version, repository: config.updateRepository,
      // The release store of this engine, then the main engine, then GitHub (services/release-asset.js).
      fetchAsset: async name => {
        const res = await require('./release-asset').sharedReleaseAssets().open({ repository: config.updateRepository, version, name });
        return { status: res.statusCode, body: res };
      }, devPath: path.join(__dirname, '..', 'apps', 'mesh', 'dist', 'tagent-mesh') }),
    enabled: () => !dataHome.runningTests() && require('./apps-enabled').isOn(db, 'mesh'),
    identity: () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; },
    decorate: member => require('./mesh-phone').sharedMeshPhone().decorate(member),
    log: message => console.warn(message),
  });
  return shared;
}
const setSharedMesh = value => { shared = value; };

module.exports = { createMesh, sharedMesh, setSharedMesh, cleanState, askControl, MeshError, STATE_KEY, DEFAULT_ROUTES, DEFAULT_PROXY_PORT };
