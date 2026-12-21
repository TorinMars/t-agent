'use strict';
// Remote ADB, the engine's side ("The engine" in docs/design/android-remote-adb.md). The Android app keeps one WebSocket open to the main engine while its
// "Remote ADB" switch is on (the upgrade of server.js, /api/android-app/adb/ws). While it is open this engine listens on 127.0.0.1 (never another address)
// on two ports, a connect port and a pairing port, and every TCP connection to them becomes a stream of that WebSocket: the app opens a TCP connection to
// the adb daemon of the phone (Wireless debugging) and copies the bytes both ways. The frames are lib/remote-adb-frames.js: per-stream credit, so a slow side
// stops the other after one window. A computer on another linked engine reaches the same streams through bridgeStream (the /v1/remote-adb/stream socket).
// The bytes of a stream are never logged or stored.
const net = require('net');
const { EventEmitter } = require('events');
const frames = require('../lib/remote-adb-frames');

const STATE_KEY = 'remote_adb_v1';
const DEFAULT_PORTS = Object.freeze({ connect: 15555, pair: 15556 });
// The port of the phone's adb daemon in TCP mode (`adb tcpip 5555`, "Without Wi-Fi" in docs/design/android-remote-adb.md): the app dials it on the phone's own loopback.
const DEFAULT_TCP_PORT = 5555;
const MODES = Object.freeze(['wireless', 'tcp', 'none']);
const LOOPBACK = '127.0.0.1';
const HEARTBEAT_MS = 20_000;
const BUFFER_LIMIT = 1024 * 1024; // the WebSocket's own send buffer above which a stream waits
const FALLBACK_TRIES = 8;

// ---- The setting: the two ports this engine listens on (device scope: they describe this computer's free ports) ----
// Two different ports from 1024 to 65535; throws TypeError('port') otherwise.
function checkPorts(next) {
  if (!frames.validPort(next.connectPort) || !frames.validPort(next.pairPort) || next.connectPort < 1024 || next.pairPort < 1024) throw new TypeError('port');
  if (next.connectPort === next.pairPort) throw new TypeError('port');
  if (!frames.validPort(next.tcpPort) || next.tcpPort < 1024) throw new TypeError('port');
}

function createSettings({ db }) {
  function read() {
    const fallback = { connectPort: DEFAULT_PORTS.connect, pairPort: DEFAULT_PORTS.pair, tcpPort: DEFAULT_TCP_PORT };
    try {
      const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY);
      if (!row) return fallback;
      const value = JSON.parse(row.value);
      return {
        connectPort: frames.validPort(value.connectPort) ? value.connectPort : fallback.connectPort,
        pairPort: frames.validPort(value.pairPort) ? value.pairPort : fallback.pairPort,
        tcpPort: frames.validPort(value.tcpPort) && value.tcpPort >= 1024 ? value.tcpPort : fallback.tcpPort,
      };
    } catch { return fallback; }
  }
  // `patch`: { connectPort?, pairPort?, tcpPort? }; a port that is the default is stored as nothing.
  function write(patch) {
    const next = { ...read(), ...patch };
    checkPorts(next);
    if (next.connectPort === DEFAULT_PORTS.connect && next.pairPort === DEFAULT_PORTS.pair && next.tcpPort === DEFAULT_TCP_PORT) {
      db.prepare('DELETE FROM system_state WHERE key = ?').run(STATE_KEY);
    } else {
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify({ connectPort: next.connectPort, pairPort: next.pairPort, tcpPort: next.tcpPort }));
    }
    return next;
  }
  return { read, write };
}

function memorySettings(initial = {}) {
  let value = { connectPort: DEFAULT_PORTS.connect, pairPort: DEFAULT_PORTS.pair, tcpPort: DEFAULT_TCP_PORT, ...initial };
  return { read: () => ({ ...value }), write: patch => { const next = { ...value, ...patch }; checkPorts(next); value = next; return { ...value }; } };
}

function createRemoteAdb({
  settings = memorySettings(), host = LOOPBACK, createServer = () => net.createServer({ allowHalfOpen: false }),
  heartbeatMs = HEARTBEAT_MS, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now,
} = {}) {
  const events = new EventEmitter();
  let phone = null; // { ws, device, connectedAt, connectPort, pairPort, mode, streams, nextId, timer, alive }
  const listeners = { connect: null, pair: null }; // { server, port }
  let starting = null;

  const phonePorts = () => ({ connect: phone ? phone.connectPort : null, pair: phone ? phone.pairPort : null });
  // The phone's mode: what it said, else (an app of 2.276.0 says nothing) from the connect port it has.
  const phoneMode = () => (!phone ? 'none' : phone.mode || (phone.connectPort !== null ? 'wireless' : 'none'));
  const countStreams = () => (phone ? phone.streams.size : 0);

  function status() {
    const mine = { connect: listeners.connect ? listeners.connect.port : null, pair: listeners.pair ? listeners.pair.port : null };
    return {
      online: Boolean(phone), device: phone ? phone.device : null, connected_at: phone ? new Date(phone.connectedAt).toISOString() : null,
      host, connect_port: mine.connect, pair_port: mine.pair,
      wanted: settings.read(),
      phone: { connect_port: phonePorts().connect, pair_port: phonePorts().pair, mode: phoneMode() },
      connections: countStreams(),
    };
  }
  function changed() {
    events.emit('change', status());
    if (phone) sendText({ type: 'state', tcp_port: settings.read().tcpPort, connect_port: listeners.connect ? listeners.connect.port : null, pair_port: listeners.pair ? listeners.pair.port : null, connections: countStreams() });
  }

  function sendText(object) {
    if (!phone || phone.ws.readyState !== 1) return;
    try { phone.ws.send(JSON.stringify(object), { binary: false }); } catch { /* the socket closes by itself */ }
  }
  function sendFrame(buffer) {
    if (!phone || phone.ws.readyState !== 1) return false;
    try { phone.ws.send(buffer, { binary: true }); return true; } catch { return false; }
  }

  // ---- The listeners on this machine ----
  function listenOn(kind, wanted) {
    return new Promise(resolve => {
      const candidates = [];
      for (let i = 0; i < FALLBACK_TRIES; i += 1) { const port = wanted + i * 2; if (port <= 65535) candidates.push(port); }
      candidates.push(0); // the system picks one when all of those are busy
      const attempt = () => {
        if (!candidates.length) return resolve(null);
        const port = candidates.shift();
        const server = createServer();
        server.on('connection', socket => onLocalConnection(kind, socket));
        server.once('error', () => { try { server.close(); } catch { /* not listening */ } attempt(); });
        server.listen(port, host, () => {
          server.removeAllListeners('error');
          server.on('error', () => {});
          resolve({ server, port: server.address().port });
        });
      };
      attempt();
    });
  }

  async function startListeners() {
    if (starting) return starting;
    starting = (async () => {
      const wanted = settings.read();
      for (const kind of ['connect', 'pair']) {
        if (listeners[kind]) continue;
        const one = await listenOn(kind, kind === 'connect' ? wanted.connectPort : wanted.pairPort);
        if (!phone) { if (one) one.server.close(); return; } // the phone went away while the port was opened
        listeners[kind] = one;
      }
      changed();
    })().finally(() => { starting = null; });
    return starting;
  }

  function stopListeners() {
    for (const kind of ['connect', 'pair']) {
      const one = listeners[kind];
      listeners[kind] = null;
      if (!one) continue;
      try { one.server.close(); } catch { /* already closed */ }
    }
  }

  function onLocalConnection(kind, socket) {
    if (!phone || !openStream(kind, socket)) socket.destroy();
  }

  // ---- The streams ----
  // `duplex`: a TCP socket or a stream made of a WebSocket. Returns false when the stream was not opened (no phone, no such port on the phone, too many).
  function openStream(kind, duplex) {
    if (!phone || !Object.prototype.hasOwnProperty.call(frames.KIND, kind)) return false;
    // The phone has no pairing port while the system's "Pair device with pairing code" dialog is closed: nothing to connect to.
    if (phonePorts()[kind] === null || phone.streams.size >= frames.MAX_STREAMS) return false;
    const owner = phone;
    phone.nextId = (phone.nextId % 0xfffffffe) + 1;
    const stream = {
      id: phone.nextId, kind, duplex, sendCredit: frames.WINDOW, queue: [], queued: 0, ended: false, closeSent: false,
      received: 0, owed: 0, retry: null,
    };
    owner.streams.set(stream.id, stream);
    if (!sendFrame(frames.open(stream.id, frames.KIND[kind]))) { owner.streams.delete(stream.id); return false; }
    duplex.on('data', chunk => {
      for (let at = 0; at < chunk.length; at += frames.MAX_DATA) {
        const piece = chunk.subarray(at, at + frames.MAX_DATA);
        stream.queue.push(piece);
        stream.queued += piece.length;
      }
      pump(owner, stream);
      if (stream.queued >= frames.WINDOW) duplex.pause();
    });
    const finish = () => { stream.ended = true; pump(owner, stream); };
    duplex.on('end', finish);
    duplex.on('close', finish);
    duplex.on('error', () => { stream.ended = true; stream.failed = true; pump(owner, stream); });
    changed();
    return true;
  }

  // Sends what the credit and the WebSocket's buffer allow, then the end of the stream when the local side is done and nothing is left.
  function pump(owner, stream) {
    if (stream.retry) { clearTimer(stream.retry); stream.retry = null; }
    if (phone !== owner || !owner.streams.has(stream.id)) return;
    while (stream.queue.length && stream.sendCredit > 0) {
      if (owner.ws.bufferedAmount > BUFFER_LIMIT) { stream.retry = setTimer(() => pump(owner, stream), 20); if (stream.retry.unref) stream.retry.unref(); return; }
      let out = stream.queue[0];
      if (out.length > stream.sendCredit) { stream.queue[0] = out.subarray(stream.sendCredit); out = out.subarray(0, stream.sendCredit); } else stream.queue.shift();
      if (!sendFrame(frames.data(stream.id, out))) return endStream(owner, stream, frames.REASON.failed, false);
      stream.sendCredit -= out.length;
      stream.queued -= out.length;
    }
    if (stream.queued < frames.WINDOW && !stream.ended && stream.duplex.isPaused && stream.duplex.isPaused()) stream.duplex.resume();
    if (stream.ended && !stream.queue.length) endStream(owner, stream, stream.failed ? frames.REASON.failed : frames.REASON.normal, true);
  }

  // `graceful`: what was written to the local side is flushed first (the phone's side ended, the answer may still be on its way out).
  function endStream(owner, stream, reason, tellPhone, graceful = false) {
    if (!owner.streams.delete(stream.id)) return;
    if (stream.retry) { clearTimer(stream.retry); stream.retry = null; }
    if (tellPhone && phone === owner) sendFrame(frames.close(stream.id, reason));
    if (graceful) {
      try { stream.duplex.end(); } catch { /* gone */ }
      const late = setTimer(() => { try { stream.duplex.destroy(); } catch { /* gone */ } }, 2000);
      if (late.unref) late.unref();
      stream.duplex.once('close', () => clearTimer(late));
    } else {
      try { stream.duplex.destroy(); } catch { /* gone */ }
    }
    if (phone === owner) changed();
  }

  function onFrame(owner, frame) {
    const stream = owner.streams.get(frame.id);
    if (!stream) return; // a frame for a stream that is gone (it crossed the close)
    if (frame.type === frames.TYPE.DATA) {
      stream.received += frame.data.length;
      if (stream.received > frames.WINDOW) return endStream(owner, stream, frames.REASON.failed, true); // more than the credit allowed
      stream.duplex.write(frame.data, () => {
        stream.received -= frame.data.length;
        stream.owed += frame.data.length;
        if (stream.owed >= frames.WINDOW / 4 && phone === owner && owner.streams.has(stream.id)) {
          sendFrame(frames.credit(stream.id, stream.owed));
          stream.owed = 0;
        }
      });
    } else if (frame.type === frames.TYPE.CREDIT) {
      stream.sendCredit = Math.min(frames.WINDOW, stream.sendCredit + frame.n);
      pump(owner, stream);
    } else if (frame.type === frames.TYPE.CLOSE) {
      endStream(owner, stream, frames.REASON.normal, false, true);
    }
  }

  // ---- The phone ----
  // `ws`: the phone's WebSocket (a `ws` socket; the tests use a fake with the same members).
  function attachPhone(ws, { device = '' } = {}) {
    if (phone) detach(phone, 4000, 'replaced');
    const owner = { ws, device: String(device || '').slice(0, 64), connectedAt: now(), connectPort: null, pairPort: null, mode: null, streams: new Map(), nextId: 0, timer: null, alive: true };
    phone = owner;
    sendText({ type: 'hello', v: 1, window: frames.WINDOW, host, tcp_port: settings.read().tcpPort });
    ws.on('message', (message, isBinary) => {
      if (phone !== owner) return;
      owner.alive = true;
      const asBuffer = Buffer.isBuffer(message) ? message : Array.isArray(message) ? Buffer.concat(message) : Buffer.from(message);
      if (isBinary === false || (isBinary === undefined && typeof message === 'string')) return onText(owner, asBuffer.toString('utf8'));
      const frame = frames.decode(asBuffer);
      if (!frame) return detach(owner, 1002, 'bad frame');
      onFrame(owner, frame);
    });
    ws.on('pong', () => { owner.alive = true; });
    ws.on('close', () => detach(owner, null));
    ws.on('error', () => detach(owner, null));
    const beat = () => {
      if (phone !== owner) return;
      if (!owner.alive) return detach(owner, 1001, 'silent');
      owner.alive = false;
      try { ws.ping(); } catch { /* the close event follows */ }
      owner.timer = setTimer(beat, heartbeatMs);
      if (owner.timer.unref) owner.timer.unref();
    };
    owner.timer = setTimer(beat, heartbeatMs);
    if (owner.timer.unref) owner.timer.unref();
    startListeners().catch(() => {});
    changed();
    return owner;
  }

  function onText(owner, text) {
    let message;
    try { message = JSON.parse(text); } catch { return detach(owner, 1002, 'bad message'); }
    if (!message || typeof message !== 'object') return detach(owner, 1002, 'bad message');
    if (message.type === 'hello' || message.type === 'ports') {
      const connect = frames.validPort(message.connect_port) ? message.connect_port : null;
      const pair = frames.validPort(message.pair_port) ? message.pair_port : null;
      const lost = [];
      if (connect !== owner.connectPort) lost.push('connect');
      if (pair !== owner.pairPort) lost.push('pair');
      owner.mode = MODES.includes(message.mode) ? message.mode : null;
      owner.connectPort = connect;
      owner.pairPort = pair;
      // A stream of a port that changed or went away is over: the phone's adb daemon moved or stopped.
      for (const stream of [...owner.streams.values()]) if (lost.includes(stream.kind)) endStream(owner, stream, frames.REASON.off, true);
      changed();
    }
  }

  function detach(owner, code, reason) {
    if (phone !== owner) return;
    phone = null;
    if (owner.timer) clearTimer(owner.timer);
    for (const stream of [...owner.streams.values()]) {
      owner.streams.delete(stream.id);
      if (stream.retry) clearTimer(stream.retry);
      try { stream.duplex.destroy(); } catch { /* gone */ }
    }
    stopListeners();
    if (code) { try { owner.ws.close(code, reason); } catch { /* closed */ } }
    changed();
  }

  // Turn everything off (the engine stops, or a test ends).
  function stop() { if (phone) detach(phone, 1001, 'stopping'); else stopListeners(); }

  return { attachPhone, openStream, status, stop, events, settings, ready: () => starting || Promise.resolve() };
}

let shared = null;
function sharedRemoteAdb() {
  if (!shared) shared = createRemoteAdb({ settings: createSettings({ db: require('../db') }) });
  return shared;
}

module.exports = { createRemoteAdb, createSettings, memorySettings, sharedRemoteAdb, STATE_KEY, DEFAULT_PORTS, DEFAULT_TCP_PORT, MODES, LOOPBACK };
