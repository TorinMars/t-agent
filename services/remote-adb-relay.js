'use strict';
// Remote ADB on an engine that is not the main one ("Other computers" in docs/design/android-remote-adb.md). `tcli adb connect` there asks this relay for a
// listener on 127.0.0.1; every TCP connection to it is copied to a WebSocket that is opened to the main engine (/v1/remote-adb/stream, over the service link,
// with its Bearer token), where it becomes a stream of the phone's connection. The relay listens on 127.0.0.1 only and keeps no bytes.
const net = require('net');

const LOOPBACK = '127.0.0.1';
const OPEN_STATE = 1;

function createAdbRelay({ connectUpstream, host = LOOPBACK, createServer = () => net.createServer() } = {}) {
  const listeners = new Map(); // kind -> { server, port, sockets: Set }

  function onConnection(kind, entry, socket) {
    entry.sockets.add(socket);
    let upstream;
    try { upstream = connectUpstream(kind); } catch { socket.destroy(); return; }
    let open = false;
    const queue = [];
    const closeBoth = () => {
      entry.sockets.delete(socket);
      try { socket.destroy(); } catch { /* gone */ }
      try { if (upstream.readyState <= OPEN_STATE) upstream.close(); } catch { /* gone */ }
    };
    socket.on('data', chunk => {
      if (open) { try { upstream.send(chunk, { binary: true }); } catch { closeBoth(); } } else queue.push(chunk);
    });
    socket.on('close', closeBoth);
    socket.on('error', closeBoth);
    upstream.on('open', () => {
      open = true;
      for (const chunk of queue.splice(0)) { try { upstream.send(chunk, { binary: true }); } catch { return closeBoth(); } }
    });
    upstream.on('message', data => {
      const buffer = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      if (!socket.destroyed) socket.write(buffer);
    });
    upstream.on('close', closeBoth);
    upstream.on('error', closeBoth);
    // A refused upgrade (the phone is offline or has no such port) is an 'error' of the upstream: both sides close above.
  }

  // A listener for `kind` on `port` (0: the system picks one). One listener per kind: it stays while it is on the wanted port (or no port is wanted).
  function ensure(kind, port = 0) {
    const have = listeners.get(kind);
    if (have && (!port || have.port === port)) return Promise.resolve({ host, port: have.port });
    if (have) stop(kind);
    return new Promise((resolve, reject) => {
      const entry = { server: createServer(), port: 0, sockets: new Set() };
      entry.server.on('connection', socket => onConnection(kind, entry, socket));
      entry.server.once('error', error => { reject(error); });
      entry.server.listen(port, host, () => {
        entry.server.removeAllListeners('error');
        entry.server.on('error', () => {});
        entry.port = entry.server.address().port;
        listeners.set(kind, entry);
        resolve({ host, port: entry.port });
      });
    });
  }

  function stop(kind) {
    const entry = listeners.get(kind);
    if (!entry) return false;
    listeners.delete(kind);
    try { entry.server.close(); } catch { /* closed */ }
    for (const socket of entry.sockets) { try { socket.destroy(); } catch { /* gone */ } }
    return true;
  }
  const stopAll = () => { for (const kind of [...listeners.keys()]) stop(kind); };
  const list = () => [...listeners.entries()].map(([kind, entry]) => ({ kind, host, port: entry.port, connections: entry.sockets.size }));

  return { ensure, stop, stopAll, list };
}

module.exports = { createAdbRelay };
