// Remote ADB, the engine's side ("The engine", "Routes" and "tcli" in docs/design/android-remote-adb.md): the frames, the settings, the service with a fake phone
// socket (listeners, streams, credit, limits), the refusals of the upgrades, the routes, the relay of another engine and `tcli adb`. A real WebSocket and real
// loopback sockets are used where the bytes must really cross; no phone, no adb, no network beyond 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const express = require('express');
const WebSocket = require('ws');
const Database = require('better-sqlite3');

const frames = require('../lib/remote-adb-frames');
const { createRemoteAdb, createSettings, memorySettings, DEFAULT_PORTS, DEFAULT_TCP_PORT } = require('../services/remote-adb');
const { createAdbRelay } = require('../services/remote-adb-relay');
const routes = require('../routes/remote-adb');
const { createAdbGroup } = require('../scripts/tcli-adb');
const tcli = require('../scripts/tcli');

const closers = [];
test.after(async () => { for (const close of closers.reverse()) { try { await close(); } catch { /* closed */ } } });
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, limit = 3000) {
  const start = Date.now();
  while (!check()) { if (Date.now() - start > limit) assert.fail(`timed out waiting for ${what}`); await tick(10); }
}
const freePort = () => new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

// A phone socket with the members the service uses.
class FakePhone extends EventEmitter {
  constructor() { super(); this.readyState = 1; this.bufferedAmount = 0; this.sent = []; this.closed = null; this.pings = 0; }
  send(data, options = {}) { this.sent.push({ data, binary: options.binary === true }); }
  close(code, reason) { this.closed = { code, reason }; this.readyState = 3; this.emit('close', code, reason); }
  ping() { this.pings += 1; }
  text() { return this.sent.filter(item => !item.binary).map(item => JSON.parse(item.data)); }
  frames() { return this.sent.filter(item => item.binary).map(item => frames.decode(item.data)); }
  hello(connect, pair) { this.emit('message', Buffer.from(JSON.stringify({ type: 'hello', v: 1, connect_port: connect, pair_port: pair })), false); }
  hello2(connect, pair, mode) { this.emit('message', Buffer.from(JSON.stringify({ type: 'hello', v: 1, connect_port: connect, pair_port: pair, mode })), false); }
  ports(connect, pair) { this.emit('message', Buffer.from(JSON.stringify({ type: 'ports', v: 1, connect_port: connect, pair_port: pair })), false); }
  frame(buffer) { this.emit('message', buffer, true); }
}
const connectTo = port => new Promise((resolve, reject) => {
  const socket = net.connect(port, '127.0.0.1', () => resolve(socket));
  socket.on('error', reject);
});
async function fresh(options = {}) {
  const connect = await freePort();
  const pair = await freePort();
  const adb = createRemoteAdb({ settings: memorySettings({ connectPort: connect, pairPort: pair }), ...options });
  closers.push(() => adb.stop());
  return { adb, connect, pair };
}

test('frames: round trips, the byte layout, and malformed input', () => {
  assert.deepEqual(frames.decode(frames.open(7, frames.KIND.pair)), { type: frames.TYPE.OPEN, id: 7, kind: 1 });
  assert.deepEqual(frames.decode(frames.credit(0xfffffff0, 123456)), { type: frames.TYPE.CREDIT, id: 0xfffffff0, n: 123456 });
  assert.deepEqual(frames.decode(frames.close(9, frames.REASON.refused)), { type: frames.TYPE.CLOSE, id: 9, reason: 1 });
  assert.deepEqual([...frames.decode(frames.data(3, Buffer.from([1, 2]))).data], [1, 2]);
  // The bytes the Android app (core/AdbFrames.kt) writes and reads.
  assert.deepEqual([...frames.open(258, frames.KIND.connect)], [1, 0, 0, 1, 2, 0]);
  assert.deepEqual([...frames.credit(5, 256)], [3, 0, 0, 0, 5, 0, 0, 1, 0]);
  assert.deepEqual([...frames.close(1)], [4, 0, 0, 0, 1, 0]);
  for (const bad of [Buffer.alloc(0), Buffer.from([2, 0, 0, 0]), Buffer.from([9, 0, 0, 0, 1, 0]), Buffer.from([1, 0, 0, 0, 1, 7]), Buffer.from([2, 0, 0, 0, 1]), Buffer.from([3, 0, 0, 0, 1, 0, 0]), Buffer.concat([Buffer.from([2, 0, 0, 0, 1]), Buffer.alloc(frames.MAX_DATA + 1)])]) {
    assert.equal(frames.decode(bad), null);
  }
  assert.equal(frames.decode('text'), null);
  assert.ok(frames.validPort(1) && frames.validPort(65535) && !frames.validPort(0) && !frames.validPort(65536) && !frames.validPort('80'));
});

test('settings: the defaults, a stored pair, a default pair stored as nothing, and bad ports refused', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const settings = createSettings({ db });
  assert.deepEqual(settings.read(), { connectPort: DEFAULT_PORTS.connect, pairPort: DEFAULT_PORTS.pair, tcpPort: 5555 });
  settings.write({ connectPort: 16000 });
  assert.deepEqual(settings.read(), { connectPort: 16000, pairPort: DEFAULT_PORTS.pair, tcpPort: 5555 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 1);
  settings.write({ connectPort: DEFAULT_PORTS.connect });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 0, 'the defaults are stored as nothing');
  for (const bad of [{ connectPort: 80 }, { pairPort: 'x' }, { connectPort: 70000 }, { connectPort: 17000, pairPort: 17000 }, { pairPort: 15555 }, { tcpPort: 80 }, { tcpPort: 'x' }, { tcpPort: 70000 }]) assert.throws(() => settings.write(bad), TypeError, JSON.stringify(bad));
  settings.write({ tcpPort: 5557 });
  assert.equal(settings.read().tcpPort, 5557);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 1, 'a stored TCP port is kept');
  settings.write({ tcpPort: DEFAULT_TCP_PORT });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 0);
  db.prepare("INSERT OR REPLACE INTO system_state (key, value) VALUES ('remote_adb_v1', 'not json')").run();
  assert.deepEqual(settings.read(), { connectPort: DEFAULT_PORTS.connect, pairPort: DEFAULT_PORTS.pair, tcpPort: 5555 }, 'a damaged row is the defaults');
});

test('the phone mode: wireless, tcp or none, and an app of 2.276.0 without a mode is read from its connect port; the TCP port goes to the app', async () => {
  const { adb } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  await adb.ready();
  assert.equal(phone.text()[0].tcp_port, 5555, 'the hello carries the TCP port');
  assert.equal(adb.status().phone.mode, 'none');
  phone.hello(41000, null); // an old app: no mode
  assert.equal(adb.status().phone.mode, 'wireless');
  phone.hello2(5555, null, 'tcp');
  assert.deepEqual([adb.status().phone.mode, adb.status().phone.connect_port], ['tcp', 5555]);
  phone.hello2(null, null, 'none');
  assert.equal(adb.status().phone.mode, 'none');
  phone.hello2(41000, null, 'bogus');
  assert.equal(adb.status().phone.mode, 'wireless', 'an unknown mode is read from the port');
  assert.equal(phone.text().at(-1).tcp_port, 5555, 'the state message carries it too');
  adb.settings.write({ tcpPort: 5600 });
  phone.ports(41000, null);
  assert.equal(phone.text().at(-1).tcp_port, 5600);
  // A connection goes to the phone while it is in TCP mode (its connect port is the TCP port).
  phone.hello2(5600, null, 'tcp');
  const client = await connectTo(adb.status().connect_port);
  await until(() => phone.frames().some(frame => frame.type === frames.TYPE.OPEN), 'the open frame');
  client.destroy();
  phone.hello2(null, null, 'none');
  await assert.rejects(new Promise((resolve, reject) => { const one = net.connect(adb.status().connect_port, '127.0.0.1', () => one.once('close', resolve)); one.on('error', reject); one.on('data', () => {}); }).then(() => { throw new Error('closed'); }), /closed/);
});

test('the service listens on 127.0.0.1 only while a phone is connected and stops when it goes', async () => {
  const hosts = [];
  const { adb, connect, pair } = await fresh({ createServer: () => { const server = net.createServer(); const listen = server.listen.bind(server); server.listen = (port, host, ...rest) => { hosts.push(host); return listen(port, host, ...rest); }; return server; } });
  assert.equal(adb.status().online, false);
  assert.equal(adb.status().connect_port, null);
  const phone = new FakePhone();
  adb.attachPhone(phone, { device: 'Pixel 8' });
  await adb.ready();
  const status = adb.status();
  assert.deepEqual([status.online, status.device, status.host, status.connect_port, status.pair_port], [true, 'Pixel 8', '127.0.0.1', connect, pair]);
  assert.equal(phone.text()[0].type, 'hello');
  const socket = await connectTo(connect);
  socket.destroy();
  assert.deepEqual([...new Set(hosts)], ['127.0.0.1'], 'never another address');
  phone.close(1000, 'bye');
  await until(() => !adb.status().online, 'the phone to leave');
  await assert.rejects(connectTo(connect), /ECONNREFUSED/);
  await assert.rejects(connectTo(pair), /ECONNREFUSED/);
  assert.equal(adb.status().connect_port, null);
});

test('a busy port falls back to another one and the status says which', async () => {
  const connect = await freePort();
  const squatter = net.createServer();
  await new Promise(resolve => squatter.listen(connect, '127.0.0.1', resolve));
  closers.push(() => squatter.close());
  const adb = createRemoteAdb({ settings: memorySettings({ connectPort: connect, pairPort: await freePort() }) });
  closers.push(() => adb.stop());
  adb.attachPhone(new FakePhone());
  await adb.ready();
  assert.notEqual(adb.status().connect_port, connect);
  assert.ok(adb.status().connect_port > 0);
  assert.equal(adb.status().wanted.connectPort, connect);
});

test('a connection becomes a stream: open, bytes both ways, credit, close', async () => {
  const { adb, connect } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  adb.ready();
  await adb.ready();
  phone.hello(41000, null);
  const client = await connectTo(connect);
  await until(() => phone.frames().length > 0, 'the open frame');
  const open = phone.frames()[0];
  assert.deepEqual([open.type, open.kind], [frames.TYPE.OPEN, frames.KIND.connect]);
  const id = open.id;
  client.write('hello adb');
  await until(() => phone.frames().some(frame => frame.type === frames.TYPE.DATA), 'the data frame');
  assert.equal(Buffer.concat(phone.frames().filter(frame => frame.type === frames.TYPE.DATA).map(frame => frame.data)).toString(), 'hello adb');
  // From the phone to the computer.
  const received = new Promise(resolve => client.once('data', resolve));
  phone.frame(frames.data(id, Buffer.from('daemon says')));
  assert.equal((await received).toString(), 'daemon says');
  assert.equal(adb.status().connections, 1);
  // The computer closes: the phone is told once and the stream is gone.
  client.destroy();
  await until(() => phone.frames().some(frame => frame.type === frames.TYPE.CLOSE), 'the close frame');
  assert.equal(adb.status().connections, 0);
});

test('the phone closing a stream ends the computer\'s connection', async () => {
  const { adb, connect } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  await adb.ready();
  phone.hello(41000, null);
  const client = await connectTo(connect);
  const ended = new Promise(resolve => client.on('close', resolve));
  await until(() => phone.frames().length > 0, 'the open frame');
  phone.frame(frames.close(phone.frames()[0].id));
  await ended;
  assert.equal(adb.status().connections, 0);
});

test('pairing connections are closed at once while the phone has no pairing port, and reach it when it has', async () => {
  const { adb, pair } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  await adb.ready();
  phone.hello(41000, null);
  const refused = await connectTo(pair);
  await new Promise(resolve => refused.on('close', resolve));
  assert.equal(phone.frames().length, 0, 'nothing was opened on the phone');
  phone.ports(41000, 42000);
  const accepted = await connectTo(pair);
  await until(() => phone.frames().length === 1, 'the open frame of the pairing stream');
  assert.equal(phone.frames()[0].kind, frames.KIND.pair);
  // The pairing dialog closes: that stream ends, and the status shows no pairing port on the phone.
  phone.ports(41000, null);
  await new Promise(resolve => accepted.on('close', resolve));
  assert.equal(adb.status().phone.pair_port, null);
  assert.equal(phone.frames().at(-1).type, frames.TYPE.CLOSE);
});

test('a phone without Wireless debugging gets no connect streams, and the state frame tells the app the engine\'s ports', async () => {
  const { adb, connect, pair } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  await adb.ready();
  phone.hello(null, null);
  const socket = await connectTo(connect);
  await new Promise(resolve => socket.on('close', resolve));
  assert.equal(phone.frames().length, 0);
  const state = phone.text().filter(message => message.type === 'state').at(-1);
  assert.deepEqual([state.connect_port, state.pair_port, state.connections], [connect, pair, 0]);
});

test('data waits for credit, and more than the window from the phone ends the stream', async () => {
  const { adb, connect } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  await adb.ready();
  phone.hello(41000, null);
  const client = await connectTo(connect);
  await until(() => phone.frames().length > 0, 'the open frame');
  const id = phone.frames()[0].id;
  client.write(Buffer.alloc(frames.WINDOW + 5000, 7));
  await until(() => phone.frames().filter(frame => frame.type === frames.TYPE.DATA).reduce((sum, frame) => sum + frame.data.length, 0) === frames.WINDOW, 'one window of data');
  await tick(100);
  const sent = () => phone.frames().filter(frame => frame.type === frames.TYPE.DATA).reduce((sum, frame) => sum + frame.data.length, 0);
  assert.equal(sent(), frames.WINDOW, 'no more than the window before credit');
  assert.ok(phone.frames().filter(frame => frame.type === frames.TYPE.DATA).every(frame => frame.data.length <= frames.MAX_DATA));
  phone.frame(frames.credit(id, 5000));
  await until(() => sent() === frames.WINDOW + 5000, 'the rest after credit');
  // A phone that sends more than it was allowed loses the stream.
  const second = await connectTo(connect);
  await until(() => phone.frames().filter(frame => frame.type === frames.TYPE.OPEN).length === 2, 'the second open');
  const id2 = phone.frames().filter(frame => frame.type === frames.TYPE.OPEN)[1].id;
  const chunk = Buffer.alloc(frames.MAX_DATA);
  second.on('error', () => {});
  second.pause();
  for (let i = 0; i <= frames.WINDOW / frames.MAX_DATA + 1; i += 1) phone.frame(frames.data(id2, chunk));
  await until(() => phone.frames().some(frame => frame.type === frames.TYPE.CLOSE && frame.id === id2), 'the close of the greedy stream');
  second.destroy();
  client.destroy();
});

test('credit is granted back as the computer\'s side takes the bytes', async () => {
  const { adb, connect } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  await adb.ready();
  phone.hello(41000, null);
  const client = await connectTo(connect);
  await until(() => phone.frames().length > 0, 'the open frame');
  const id = phone.frames()[0].id;
  client.on('data', () => {});
  for (let i = 0; i < 4; i += 1) phone.frame(frames.data(id, Buffer.alloc(frames.MAX_DATA)));
  await until(() => phone.frames().some(frame => frame.type === frames.TYPE.CREDIT), 'a credit frame');
  assert.equal(phone.frames().filter(frame => frame.type === frames.TYPE.CREDIT).reduce((sum, frame) => sum + frame.n, 0), 4 * frames.MAX_DATA);
  client.destroy();
});

test('at most 16 streams, and a malformed frame or message closes the phone\'s socket', async () => {
  const { adb, connect } = await fresh();
  const phone = new FakePhone();
  adb.attachPhone(phone);
  await adb.ready();
  phone.hello(41000, null);
  const sockets = [];
  for (let i = 0; i < frames.MAX_STREAMS + 1; i += 1) sockets.push(await connectTo(connect).catch(() => null));
  await tick(150);
  assert.equal(adb.status().connections, frames.MAX_STREAMS);
  assert.equal(phone.frames().filter(frame => frame.type === frames.TYPE.OPEN).length, frames.MAX_STREAMS);
  for (const socket of sockets) if (socket) socket.destroy();
  phone.frame(Buffer.from([9, 9]));
  assert.equal(phone.closed.code, 1002);
  assert.equal(adb.status().online, false);
  const other = new FakePhone();
  adb.attachPhone(other);
  other.emit('message', Buffer.from('not json'), false);
  assert.equal(other.closed.code, 1002);
});

test('a second phone replaces the first, and a silent phone is dropped after two heartbeats', async () => {
  const timers = [];
  const { adb } = await fresh({ heartbeatMs: 1000, setTimer: (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer: timer => { timer.cleared = true; } });
  const first = new FakePhone();
  adb.attachPhone(first, { device: 'one' });
  const second = new FakePhone();
  adb.attachPhone(second, { device: 'two' });
  assert.deepEqual(first.closed, { code: 4000, reason: 'replaced' });
  assert.equal(adb.status().device, 'two');
  const beat = () => timers.filter(timer => !timer.cleared && timer.ms === 1000).at(-1).fn();
  beat();
  assert.equal(second.pings, 1);
  second.emit('pong');
  beat();
  assert.equal(second.pings, 2, 'a pong keeps it');
  assert.equal(adb.status().online, true);
  beat(); // no pong since the last ping
  assert.equal(second.closed.code, 1001);
  assert.equal(adb.status().online, false);
});

test('over real WebSockets: the phone, a computer on the port, and a linked engine through the stream upgrade', async () => {
  const { adb, connect } = await fresh();
  const wss = new WebSocket.Server({ noServer: true, maxPayload: 1024 * 1024 });
  const server = http.createServer();
  const tokens = new Map([['good-token', true]]);
  const authorize = header => {
    const token = /^Bearer\s+(.+)$/i.exec(String(header || ''));
    if (!token) return { status: 401 };
    return tokens.has(token[1]) ? { ok: true } : { status: 403 };
  };
  let main = true;
  let signedIn = true;
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/remote-adb/stream') return routes.handleStreamUpgrade(req, socket, head, wss, { adb: () => adb, servesApps: () => main, authorize });
    if (url.pathname === '/api/android-app/adb/ws') {
      return routes.handlePhoneUpgrade(req, socket, head, wss, { adb: () => adb, authenticate: (request, response, done) => done(signedIn), appsMain: () => (main ? null : { name: 'K01' }) });
    }
    return socket.destroy();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const base = `ws://127.0.0.1:${server.address().port}`;
  const open = (path, headers = {}) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}${path}`, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (req, res) => { res.resume(); reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })); });
    ws.once('error', reject);
  });
  // The refusals of the phone's route.
  await assert.rejects(open('/api/android-app/adb/ws', { 'User-Agent': 'Mozilla/5.0' }), { status: 403 });
  signedIn = false;
  await assert.rejects(open('/api/android-app/adb/ws', { 'User-Agent': 'T-AgentAndroid/2.0' }), { status: 404 });
  signedIn = true;
  main = false;
  await assert.rejects(open('/api/android-app/adb/ws', { 'User-Agent': 'T-AgentAndroid/2.0' }), { status: 409 });
  main = true;
  // The phone: an echo of every stream, like an adb daemon that repeats what it gets.
  const phone = await open('/api/android-app/adb/ws', { 'User-Agent': 'T-AgentAndroid/2.0', 'X-T-Agent-Device': 'Pixel 8' });
  const kinds = new Map();
  phone.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const frame = frames.decode(data);
    if (frame.type === frames.TYPE.OPEN) kinds.set(frame.id, frame.kind);
    if (frame.type === frames.TYPE.DATA) phone.send(frames.data(frame.id, Buffer.concat([Buffer.from(`${kinds.get(frame.id)}:`), frame.data])), { binary: true });
    if (frame.type === frames.TYPE.CLOSE) kinds.delete(frame.id);
  });
  phone.send(JSON.stringify({ type: 'hello', v: 1, connect_port: 41000, pair_port: null }));
  await until(() => adb.status().phone.connect_port === 41000 && adb.status().connect_port, 'the phone\'s hello and the listener');
  assert.equal(adb.status().device, 'Pixel 8');
  // A computer on the engine's port.
  const computer = await connectTo(adb.status().connect_port);
  const echoed = new Promise(resolve => computer.once('data', resolve));
  computer.write('ping');
  assert.equal((await echoed).toString(), '0:ping');
  computer.destroy();
  // A linked engine's relay: Bearer token needed, the phone must be there and have the port.
  await assert.rejects(open('/v1/remote-adb/stream?kind=connect'), { status: 401 });
  await assert.rejects(open('/v1/remote-adb/stream?kind=connect', { Authorization: 'Bearer wrong' }), { status: 403 });
  await assert.rejects(open('/v1/remote-adb/stream?kind=nonsense', { Authorization: 'Bearer good-token' }), { status: 400 });
  await assert.rejects(open('/v1/remote-adb/stream?kind=pair', { Authorization: 'Bearer good-token' }), { status: 409 }, 'the phone has no pairing port');
  main = false;
  await assert.rejects(open('/v1/remote-adb/stream?kind=connect', { Authorization: 'Bearer good-token' }), { status: 409 }, 'not the main engine');
  main = true;
  const relayed = await open('/v1/remote-adb/stream?kind=connect', { Authorization: 'Bearer good-token' });
  const back = new Promise(resolve => relayed.once('message', resolve));
  relayed.send(Buffer.from('from a linked engine'), { binary: true });
  assert.equal((await back).toString(), '0:from a linked engine');
  relayed.close();
  await until(() => adb.status().connections === 0, 'the relayed stream to end');
  // The phone leaves: the listeners go with it.
  phone.close();
  await until(() => !adb.status().online, 'the phone to leave');
  await assert.rejects(connectTo(connect), /ECONNREFUSED/);
  await assert.rejects(open('/v1/remote-adb/stream?kind=connect', { Authorization: 'Bearer good-token' }), { status: 409 }, 'no phone');
});

test('the Android app\'s routes: the state, and the ports with their validation', async () => {
  const { adb } = await fresh();
  const app = express();
  app.use('/adb', routes.createAndroidAdbRouter({ adb: () => adb, requireAuth: (req, res, next) => (req.get('x-user') ? next() : res.status(401).json({ error: 'AUTH' })), clientOrigin: (req, res, next) => next() }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/adb`;
  const call = (method, path, body) => fetch(`${base}${path}`, { method, headers: { 'x-user': 'me', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async res => ({ status: res.status, body: await res.json() }));
  assert.equal((await fetch(base)).status, 401);
  const state = await call('GET', '/');
  assert.equal(state.status, 200);
  assert.deepEqual([state.body.online, state.body.connect_port, state.body.connections], [false, null, 0]);
  const saved = await call('PATCH', '/settings', { connect_port: 17001, pair_port: 17003 });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.wanted, { connect_port: 17001, pair_port: 17003, tcp_port: 5555 });
  assert.equal(saved.body.mode, 'none');
  assert.equal((await call('PATCH', '/settings', { tcp_port: 5600 })).body.wanted.tcp_port, 5600);
  assert.equal((await call('POST', '/settings', { connect_port: 17005 })).status, 200, 'POST too: the Android app has no PATCH');
  for (const bad of [{ connect_port: 80 }, { connect_port: 'x' }, { connect_port: 17003 }, { pair_port: 99999 }, { tcp_port: 80 }, { tcp_port: 'x' }]) assert.equal((await call('PATCH', '/settings', bad)).status, 400, JSON.stringify(bad));
});

test('the /v1 status route needs the token and answers only on the main engine', async () => {
  const { adb } = await fresh();
  let main = true;
  const app = express();
  app.use('/v1/remote-adb', routes.createEngineAdbRouter({ adb: () => adb, servesApps: () => main, authenticate: (req, res, next) => (req.get('authorization') === 'Bearer ok' ? next() : res.status(401).json({ error: 'ENGINE_TOKEN_INVALID' })) }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/v1/remote-adb/status`;
  assert.equal((await fetch(url)).status, 401);
  const ok = await fetch(url, { headers: { authorization: 'Bearer ok' } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).online, false);
  main = false;
  const refused = await fetch(url, { headers: { authorization: 'Bearer ok' } });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, 'APP_MAIN_ENGINE_ONLY');
});

// ---- Another linked engine ----

test('the relay of another engine copies a local connection to the main engine and back, and stops on request', async () => {
  const upstreams = [];
  const relay = createAdbRelay({
    connectUpstream: kind => {
      const upstream = new EventEmitter();
      Object.assign(upstream, { readyState: 0, sent: [], kind, send(data) { this.sent.push(Buffer.from(data)); }, close() { this.readyState = 3; this.emit('close'); } });
      upstreams.push(upstream);
      setImmediate(() => { upstream.readyState = 1; upstream.emit('open'); });
      return upstream;
    },
  });
  closers.push(() => relay.stopAll());
  const where = await relay.ensure('connect', 0);
  assert.equal(where.host, '127.0.0.1');
  assert.deepEqual(await relay.ensure('connect', 0), where, 'the same listener is reused');
  const socket = await connectTo(where.port);
  socket.write('early bytes'); // before the upstream is open: they wait
  await until(() => upstreams.length === 1 && upstreams[0].sent.length > 0, 'the bytes to reach the upstream');
  assert.equal(Buffer.concat(upstreams[0].sent).toString(), 'early bytes');
  assert.equal(upstreams[0].kind, 'connect');
  const got = new Promise(resolve => socket.once('data', resolve));
  upstreams[0].emit('message', Buffer.from('answer'));
  assert.equal((await got).toString(), 'answer');
  assert.deepEqual(relay.list(), [{ kind: 'connect', host: '127.0.0.1', port: where.port, connections: 1 }]);
  // The main engine drops the stream: the local connection closes.
  const closed = new Promise(resolve => socket.once('close', resolve));
  upstreams[0].close();
  await closed;
  assert.equal(relay.stop('connect'), true);
  assert.equal(relay.stop('connect'), false);
  await assert.rejects(connectTo(where.port), /ECONNREFUSED/);
  // A refused upstream (the main engine says no) closes the local connection too.
  const again = await relay.ensure('pair', 0);
  const refused = await connectTo(again.port);
  const gone = new Promise(resolve => refused.once('close', resolve));
  await until(() => upstreams.length === 2, 'the second upstream');
  upstreams[1].emit('error', new Error('HTTP 409'));
  await gone;
});

test('the relay: a specific port that is busy is an error, and a throwing upstream closes the connection', async () => {
  const busy = await freePort();
  const squatter = net.createServer();
  await new Promise(resolve => squatter.listen(busy, '127.0.0.1', resolve));
  closers.push(() => squatter.close());
  const relay = createAdbRelay({ connectUpstream: () => { throw new Error('main engine offline'); } });
  closers.push(() => relay.stopAll());
  await assert.rejects(relay.ensure('connect', busy));
  const where = await relay.ensure('connect', 0);
  const socket = await connectTo(where.port);
  await new Promise(resolve => socket.once('close', resolve));
});

function taskDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (1, 'owner')").run();
  return db;
}

function relayApp({ here = true, state, peer = { online: true, baseUrl: 'http://main', token: 't' }, relay }) {
  const app = express();
  const calls = [];
  app.use('/api/tcli', routes.createAdbRelayRouter({
    db: taskDb(), verifyToken: () => true, isLocal: () => true,
    adb: () => ({ status: () => state }),
    mainEngine: () => ({ peerFor: () => peer }),
    appsMain: () => (here ? null : { instance_id: 'main-id', name: 'T01' }),
    relay: () => relay,
    askMain: async (given, path) => { calls.push(path); return routes.publicStatus(state); },
  }));
  return { app, calls };
}
const online = (over = {}) => ({ online: true, device: 'Pixel 8', connected_at: '2026-12-21T00:00:00.000Z', host: '127.0.0.1', connect_port: 15555, pair_port: 15556, wanted: { connectPort: 15555, pairPort: 15556 }, phone: { connect_port: 41000, pair_port: null }, connections: 0, ...over });

test('tcli routes on the main engine: status, the endpoint of each kind, and what the person must do on the phone', async () => {
  const { app } = relayApp({ here: true, state: online() });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const headers = { 'x-t-agent-task': '1', 'x-t-agent-terminal': 'a', 'x-t-agent-token': 'x', 'content-type': 'application/json' };
  const base = `http://127.0.0.1:${server.address().port}/api/tcli/adb`;
  const get = async path => { const res = await fetch(base + path, { headers }); return { status: res.status, body: await res.json() }; };
  const post = async (path, body) => { const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
  const status = await get('/status');
  assert.equal(status.status, 200);
  assert.deepEqual([status.body.main_here, status.body.online, status.body.connect_port], [true, true, 15555]);
  assert.deepEqual((await post('/endpoint', { kind: 'connect' })).body, { host: '127.0.0.1', port: 15555, relayed: false });
  assert.equal((await post('/endpoint', { kind: 'connect', port: 15557 })).body.error, 'ADB_PORT_FIXED');
  assert.equal((await post('/endpoint', { kind: 'pair' })).body.error, 'ADB_NO_PAIRING_PORT');
  assert.equal((await post('/endpoint', { kind: 'nope' })).status, 400);
  assert.equal((await post('/endpoint', { kind: 'connect', port: 80 })).status, 400);
  // Without the terminal headers the request is passed on untouched.
  assert.equal((await fetch(`${base}/status`)).status, 404);
});

test('tcli routes: the phone offline, Wireless debugging off, and the relay of a linked engine', async () => {
  const states = { value: online({ online: false }) };
  const opened = [];
  const relay = { ensure: async (kind, port) => { opened.push([kind, port]); if (port === 15557) throw new Error('busy'); return { host: '127.0.0.1', port: port || 23456 }; }, list: () => [], stopAll: () => opened.push(['stopped']) };
  const holder = { app: null };
  const app = express();
  app.use((req, res, next) => holder.app(req, res, next));
  const make = (here, state) => { holder.app = relayApp({ here, state, relay }).app; };
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const headers = { 'x-t-agent-task': '1', 'x-t-agent-terminal': 'a', 'x-t-agent-token': 'x', 'content-type': 'application/json' };
  const post = async (path, body) => { const res = await fetch(`http://127.0.0.1:${server.address().port}/api/tcli/adb${path}`, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
  make(true, states.value);
  assert.equal((await post('/endpoint', { kind: 'connect' })).body.error, 'ADB_PHONE_OFFLINE');
  make(true, online({ phone: { connect_port: null, pair_port: null } }));
  assert.equal((await post('/endpoint', { kind: 'connect' })).body.error, 'ADB_NO_WIRELESS_DEBUGGING');
  // Another engine: it opens a local forwarder on the main engine's port when it can, else on a free one.
  make(false, online());
  assert.deepEqual((await post('/endpoint', { kind: 'connect' })).body, { host: '127.0.0.1', port: 15555, relayed: true });
  assert.deepEqual(opened.at(-1), ['connect', 15555]);
  assert.equal((await post('/endpoint', { kind: 'connect', port: 15557 })).body.error, 'ADB_PORT_BUSY');
  assert.equal((await post('/stop', {})).status, 200);
  assert.deepEqual(opened.at(-1), ['stopped']);
  // The main engine is not linked or offline.
  holder.app = relayApp({ here: false, state: online(), peer: null, relay }).app;
  assert.equal((await post('/endpoint', { kind: 'connect' })).body.error, 'ADB_MAIN_NOT_LINKED');
  holder.app = relayApp({ here: false, state: online(), peer: { online: false }, relay }).app;
  assert.equal((await post('/endpoint', { kind: 'connect' })).body.error, 'ADB_MAIN_OFFLINE');
});

// ---- tcli adb ----

test('tcli adb: the commands call the relay and run adb with the answer; usage errors and a missing adb are plain', async () => {
  const calls = [];
  const ran = [];
  const answers = { '/adb/endpoint': { host: '127.0.0.1', port: 15555, relayed: false }, '/adb/status': { main_here: true, online: true, device: 'Pixel 8', host: '127.0.0.1', connect_port: 15555, pair_port: 15556, wanted: { connect_port: 15555, pair_port: 15556 }, phone: { connect_port: 41000, pair_port: null }, connections: 2, relays: [] }, '/adb/stop': { ok: true } };
  const helpers = {
    parseArgs: tcli.parseArgs, usage: tcli.GROUPS && (message => { const error = new tcli.CliError(message, tcli.EXIT.usage); return error; }), EXIT: tcli.EXIT, CliError: tcli.CliError,
    callJson: async (relay, method, route, options) => { calls.push([method, route, options && options.body]); return answers[route]; },
  };
  let missing = false;
  const group = createAdbGroup({ ...helpers, run: (program, args, options, done) => { ran.push([program, args]); if (missing) done(Object.assign(new Error('spawn adb ENOENT'), { code: 'ENOENT' })); else done(null, 'connected to 127.0.0.1:15555\n', ''); } });
  const out = [];
  const ctx = { relay: () => ({}), env: {}, out: text => out.push(text), stdout: { write: text => out.push(text) } };
  assert.equal(await group.run('connect', [], ctx), 0);
  assert.deepEqual(ran.at(-1), ['adb', ['connect', '127.0.0.1:15555']]);
  assert.deepEqual(calls.at(-1), ['POST', '/adb/endpoint', { kind: 'connect' }]);
  assert.equal(await group.run('connect', ['--port', '16000'], ctx), 0);
  assert.deepEqual(calls.at(-1)[2], { kind: 'connect', port: 16000 });
  answers['/adb/endpoint'] = { host: '127.0.0.1', port: 15556, relayed: true };
  assert.equal(await group.run('pair', ['123456'], { ...ctx, env: { ADB: '/opt/adb' } }), 0);
  assert.deepEqual(ran.at(-1), ['/opt/adb', ['pair', '127.0.0.1:15556', '123456']]);
  assert.equal(calls.at(-1)[2].kind, 'pair');
  await assert.rejects(group.run('pair', ['12'], ctx), /6-digit code/);
  await assert.rejects(group.run('pair', [], ctx), /6-digit code/);
  await assert.rejects(group.run('connect', ['--port', '80'], ctx), /1024 to 65535/);
  await assert.rejects(group.run('connect', ['x'], ctx), /Usage/);
  await assert.rejects(group.run('nope', [], ctx), /Unknown command/);
  assert.equal(await group.run('status', [], ctx), 0);
  assert.match(out.join('\n'), /The phone is connected \(Pixel 8\)/);
  assert.match(out.join('\n'), /Mode: Wireless debugging, port 41000/);
  assert.match(out.join('\n'), /no pairing dialog is open/);
  assert.equal(await group.run('stop', [], ctx), 0);
  missing = true;
  await assert.rejects(group.run('connect', [], ctx), /adb is not installed/);
});

test('tcli adb tcpip: runs adb tcpip, waits for the phone to report TCP mode, connects again and tells about the prompt', async () => {
  const ran = [];
  const sequence = [];
  const statusOf = (mode, port) => ({ main_here: true, online: true, device: 'Pixel 8', host: '127.0.0.1', connect_port: 15555, pair_port: 15556, wanted: { connect_port: 15555, pair_port: 15556, tcp_port: 5555 }, mode, phone: { connect_port: port, pair_port: null, mode }, connections: 0, relays: [] });
  let phoneMode = 'wireless';
  let statusCalls = 0;
  const callJson = async (relay, method, route) => {
    if (route === '/adb/endpoint') return { host: '127.0.0.1', port: 15555, relayed: false };
    statusCalls += 1;
    sequence.push(phoneMode);
    return statusOf(phoneMode, phoneMode === 'tcp' ? 5555 : 41000);
  };
  const base = { parseArgs: tcli.parseArgs, usage: message => new tcli.CliError(message, tcli.EXIT.usage), EXIT: tcli.EXIT, CliError: tcli.CliError, callJson, sleep: async () => { if (statusCalls >= 3) phoneMode = 'tcp'; }, tcpWaitMs: 5000, tcpPollMs: 1000 };
  const group = createAdbGroup({ ...base, run: (program, args, options, done) => { ran.push([program, args]); done(null, 'ok\n', ''); } });
  const out = [];
  const ctx = { relay: () => ({}), env: { ADB: '/fake/adb' }, out: text => out.push(text), stdout: { write: text => out.push(text) } };
  assert.equal(await group.run('tcpip', [], ctx), 0);
  assert.deepEqual(ran.map(item => item[1]), [['-s', '127.0.0.1:15555', 'tcpip', '5555'], ['disconnect', '127.0.0.1:15555'], ['connect', '127.0.0.1:15555']]);
  assert.equal(ran[0][0], '/fake/adb');
  assert.ok(sequence.includes('tcp') && statusCalls >= 4, 'it polled the status until the phone said tcp');
  assert.match(out.join('\n'), /Allow USB debugging\?/);
  // Already in TCP mode: no adb tcpip, just the connect.
  ran.length = 0;
  assert.equal(await group.run('tcpip', ['5555'], ctx), 0);
  assert.deepEqual(ran.map(item => item[1][0]), ['disconnect', 'connect']);
  // The phone never reports TCP mode: a plain failure after the wait.
  phoneMode = 'wireless';
  const stuck = createAdbGroup({ ...base, sleep: async () => {}, tcpWaitMs: 3000, run: (program, args, options, done) => done(null, 'ok', '') });
  await assert.rejects(stuck.run('tcpip', [], ctx), /did not switch to TCP mode within 3 seconds/);
  // Usage and the phone not ready.
  await assert.rejects(group.run('tcpip', ['80'], ctx), /Usage/);
  await assert.rejects(group.run('tcpip', ['5600'], ctx), /looks for TCP mode on port 5555/);
  await assert.rejects(group.run('tcpip', ['1', '2'], ctx), /Usage/);
  phoneMode = 'none';
  await assert.rejects(group.run('tcpip', [], ctx), /Wireless debugging/);
  // The status line names the mode.
  phoneMode = 'tcp';
  out.length = 0;
  await group.run('status', [], ctx);
  assert.match(out.join('\n'), /Mode: TCP/);
  // adb failing is reported with a hint.
  phoneMode = 'wireless';
  const failing = createAdbGroup({ ...base, run: (program, args, options, done) => done(Object.assign(new Error('x'), { code: 1 }), '', 'error: device not found') });
  await assert.rejects(failing.run('tcpip', [], ctx), /device not found[\s\S]*tcli adb connect first/);
});

test('tcli adb help is a group of tcli, works with no terminal, and the real CLI refuses outside a T-Agent terminal', async () => {
  let out = '';
  assert.equal(await tcli.main(['adb', 'help'], { env: {}, stdout: { write: text => { out += text; } }, stderr: { write: () => {} } }), 0);
  assert.match(out, /Remote ADB/);
  assert.match(out, /127\.0\.0\.1 only/);
  assert.match(out, /tcpip \[port\]/);
  let err = '';
  assert.equal(await tcli.main(['adb', 'status'], { env: {}, stdout: { write: () => {} }, stderr: { write: text => { err += text; } } }), 2);
  assert.match(err, /works inside a T-Agent terminal/);
});

test('server.js mounts the routes and the upgrades, and the registry entry is an Android app that is off by default', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /app\.use\('\/api\/android-app\/adb', require\('\.\/routes\/remote-adb'\)\.createAndroidAdbRouter\(\)\)/);
  assert.ok(server.indexOf("app.use(['/api/android-notices', '/api/android-app'") < server.indexOf("'/api/android-app/adb'"), 'behind the main-engine gate of /api/android-app');
  assert.match(server, /app\.use\('\/api\/tcli', require\('\.\/routes\/remote-adb'\)\.createAdbRelayRouter\(\)\)/);
  assert.match(server, /engineUrl\.pathname === '\/v1\/remote-adb\/stream'/);
  assert.match(server, /engineUrl\.pathname === '\/api\/android-app\/adb\/ws'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'routes', 'engine-v1.js'), 'utf8'), /router\.use\('\/remote-adb', require\('\.\/remote-adb'\)\.createEngineAdbRouter\(\)\)/);
  const { appById } = await import('../lib/apps-registry.mjs');
  const entry = appById('remote-adb');
  assert.deepEqual([entry.kind, entry.default, entry.screen, entry.platforms, entry.pinnable, entry.tcli, entry.nav], ['app', 'off', 'native', ['android'], false, 'adb', null]);
  // Nothing in the engine's sources logs what a stream carries.
  for (const file of ['services/remote-adb.js', 'services/remote-adb-relay.js', 'services/remote-adb-relay-shared.js', 'routes/remote-adb.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), /console\.(log|warn|error|info)/, `${file} logs`);
  }
});
