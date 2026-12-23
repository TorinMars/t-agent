'use strict';
// The routes of Remote ADB ("Routes" in docs/design/android-remote-adb.md; services/remote-adb.js):
//   createAndroidAdbRouter, mounted at /api/android-app/adb (behind the login and the main-engine gate of /api/android-app):
//     GET /                      the state: { online, device, host, connect_port, pair_port, wanted, phone, mode, connections }
//     PATCH|POST /settings       { connect_port?, pair_port?, tcp_port? }: the ports this engine listens on (127.0.0.1 only; they apply at the next connection of the phone)
//                                and the phone's TCP-mode port (default 5555; the app gets it in the engine's state message)
//   createEngineAdbRouter, mounted at /v1/remote-adb (Bearer token, scope terminal:execute): GET /status, the same state, for a linked engine's tcli.
//   handleAdbUpgrade: the WebSocket of /v1/remote-adb/stream?kind=connect|pair (a linked engine's relay, same token and scope) and of the phone,
//     /api/android-app/adb/ws (the login cookie of the app; see handlePhoneUpgrade).
//   createAdbRelayRouter, mounted at /api/tcli (the terminal credential, this machine only; `tcli adb`):
//     GET  /adb/status           the state of the main engine, from this engine or through the link
//     POST /adb/endpoint         { kind: 'connect'|'pair', port? } -> { host, port, relayed }: where adb on this computer should connect (the main engine's own
//                                listener, or a local relay that goes to the main engine)
//     POST /adb/stop             stops the relay of this engine
// Errors are JSON { error, message }.
const express = require('express');
const WebSocket = require('ws');
const frames = require('../lib/remote-adb-frames');

const SCOPE = 'terminal:execute';
const defaultAdb = () => require('../services/remote-adb').sharedRemoteAdb();
const fail = (res, status, error, message) => res.status(status).set('Cache-Control', 'no-store').json({ error, message });

function publicStatus(status) {
  return {
    online: status.online, device: status.device, connected_at: status.connected_at, host: status.host,
    connect_port: status.connect_port, pair_port: status.pair_port, wanted: { connect_port: status.wanted.connectPort, pair_port: status.wanted.pairPort, tcp_port: status.wanted.tcpPort },
    mode: status.phone.mode,
    phone: status.phone, connections: status.connections,
  };
}

function createAndroidAdbRouter({ adb = defaultAdb, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/', (req, res) => res.set('Cache-Control', 'no-store').json(publicStatus(adb().status())));
  const save = (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const patch = {};
    if (body.connect_port !== undefined) patch.connectPort = body.connect_port;
    if (body.pair_port !== undefined) patch.pairPort = body.pair_port;
    if (body.tcp_port !== undefined) patch.tcpPort = body.tcp_port;
    try { adb().settings.write(patch); } catch { return fail(res, 400, 'ADB_PORT_INVALID', 'The engine ports are two different numbers from 1024 to 65535, and the phone port is a number from 1024 to 65535'); }
    return res.set('Cache-Control', 'no-store').json(publicStatus(adb().status()));
  };
  router.patch('/settings', express.json({ limit: '4kb' }), save);
  router.post('/settings', express.json({ limit: '4kb' }), save);
  return router;
}

function createEngineAdbRouter({ adb = defaultAdb, authenticate = require('../middleware/engine-auth')(SCOPE), servesApps = () => !require('../middleware/phone-apps-main-only').appsMain() } = {}) {
  const router = express.Router();
  router.use(authenticate);
  router.get('/status', (req, res) => {
    if (!servesApps()) return fail(res, 409, 'APP_MAIN_ENGINE_ONLY', 'The phone is served by the main engine');
    return res.set('Cache-Control', 'no-store').json(publicStatus(adb().status()));
  });
  return router;
}

// ---- The WebSockets ----
function refuse(socket, status, text) {
  if (!socket.destroyed) { socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); }
}

// /v1/remote-adb/stream?kind=connect|pair: the bytes of one TCP connection of a linked engine's adb, as binary messages, become one stream of the phone.
function handleStreamUpgrade(req, socket, head, wss, {
  adb = defaultAdb, servesApps = () => !require('../middleware/phone-apps-main-only').appsMain(),
  authorize = require('../middleware/engine-auth').authorizeBearer, lookup = null,
} = {}) {
  const auth = authorize(req.headers.authorization, SCOPE, { lookup });
  if (!auth.ok) return refuse(socket, auth.status, auth.status === 403 ? 'Forbidden' : 'Unauthorized');
  const kind = new URL(req.url, 'http://engine.local').searchParams.get('kind');
  if (!Object.prototype.hasOwnProperty.call(frames.KIND, kind || '')) return refuse(socket, 400, 'Bad Request');
  if (!servesApps()) return refuse(socket, 409, 'Conflict');
  const state = adb().status();
  if (!state.online || state.phone[kind === 'connect' ? 'connect_port' : 'pair_port'] === null) return refuse(socket, 409, 'Conflict');
  wss.handleUpgrade(req, socket, head, ws => {
    const duplex = WebSocket.createWebSocketStream(ws);
    if (!adb().openStream(kind, duplex)) { duplex.destroy(); ws.close(1013, 'unavailable'); }
  });
}

// /api/android-app/adb/ws: the app's connection. The app is signed in with the cookie of its web view and says so with its user agent; like the page's own
// routes this is the main engine only (middleware/phone-apps-main-only.js).
function handlePhoneUpgrade(req, socket, head, wss, {
  adb = defaultAdb, authenticate, appsMain = () => require('../middleware/phone-apps-main-only').appsMain(), isPhoneApp = require('../middleware/phone-apps-main-only').isPhoneApp,
} = {}) {
  const fakeRes = { getHeader: () => {}, setHeader: () => {}, end: () => {} };
  if (!isPhoneApp({ get: name => req.headers[String(name).toLowerCase()] })) return refuse(socket, 403, 'Forbidden');
  authenticate(req, fakeRes, signedIn => {
    if (!signedIn) return refuse(socket, 404, 'Not Found');
    if (appsMain()) return refuse(socket, 409, 'Conflict');
    wss.handleUpgrade(req, socket, head, ws => {
      const device = String(req.headers['x-t-agent-device'] || '').replace(/[\u0000-\u001f]/g, '').slice(0, 64);
      adb().attachPhone(ws, { device });
    });
  });
}

// ---- tcli ----
function createAdbRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = require('../lib/terminal-relay-auth').fromThisMachine,
  adb = defaultAdb,
  mainEngine = () => require('../services/main-engine').getMainEngine(),
  appsMain = () => require('../middleware/phone-apps-main-only').appsMain(),
  relay = () => require('../services/remote-adb-relay-shared').sharedRelay(),
  askMain = (peer, path) => require('../services/remote-client').request(peer.baseUrl, path, peer.token, { timeoutMs: 10_000 }),
} = {}) {
  const { isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
  const router = express.Router();
  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'adb', scope: null, what: 'tcli adb', grants: undefined });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      return res.status(status).json({ error: code, message });
    }
    return next();
  };

  // The state of the phone's connection on the main engine, from here or through the link: { here: boolean, main_name, state }.
  async function mainState() {
    const main = appsMain();
    if (!main) return { here: true, main_name: null, state: publicStatus(adb().status()) };
    const peer = mainEngine().peerFor(main.instance_id);
    if (!peer) { const error = new Error('The main engine is not linked to this one'); error.status = 409; error.code = 'ADB_MAIN_NOT_LINKED'; throw error; }
    if (!peer.online) { const error = new Error(`${main.name}, the main engine, is offline`); error.status = 502; error.code = 'ADB_MAIN_OFFLINE'; throw error; }
    try { return { here: false, main_name: main.name, peer, state: await askMain(peer, '/v1/remote-adb/status') }; } catch (cause) {
      const error = new Error(`${main.name}, the main engine, did not answer (it may need an update)`);
      error.status = 502; error.code = 'ADB_MAIN_FAILED';
      throw error;
    }
  }
  const failed = (res, error) => fail(res, error.status || 500, error.code || 'ADB_FAILED', error.status ? error.message : 'The request failed');

  router.get('/adb/status', gate, async (req, res) => {
    try {
      const answer = await mainState();
      return res.set('Cache-Control', 'no-store').json({ main_here: answer.here, main_name: answer.main_name, ...answer.state, relays: answer.here ? [] : relay().list() });
    } catch (error) { return failed(res, error); }
  });

  router.post('/adb/endpoint', gate, express.json({ limit: '4kb' }), async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const kind = body.kind;
      if (!Object.prototype.hasOwnProperty.call(frames.KIND, kind || '')) return fail(res, 400, 'ADB_KIND_INVALID', 'kind is connect or pair');
      if (body.port !== undefined && !(Number.isInteger(body.port) && body.port >= 1024 && body.port <= 65535)) return fail(res, 400, 'ADB_PORT_INVALID', 'port is a number from 1024 to 65535');
      const answer = await mainState();
      const key = kind === 'connect' ? 'connect_port' : 'pair_port';
      if (!answer.state.online) return fail(res, 409, 'ADB_PHONE_OFFLINE', 'The phone is not connected: turn on Remote ADB in the T-Agent app on the phone');
      if (answer.state.phone[key] === null) {
        return fail(res, 409, kind === 'connect' ? 'ADB_NO_WIRELESS_DEBUGGING' : 'ADB_NO_PAIRING_PORT',
          kind === 'connect' ? 'The phone has Wireless debugging off: turn it on in Developer options' : 'The phone shows no pairing code: open "Pair device with pairing code" in Wireless debugging');
      }
      if (answer.here) {
        if (body.port !== undefined && body.port !== answer.state[key]) return fail(res, 409, 'ADB_PORT_FIXED', `This engine listens on ${answer.state[key]}; change the port in the Remote ADB settings`);
        return res.set('Cache-Control', 'no-store').json({ host: answer.state.host, port: answer.state[key], relayed: false });
      }
      // The same port as on the main engine when it is free here, so the commands are the same on every computer.
      const wanted = body.port !== undefined ? body.port : answer.state[key];
      let endpoint;
      try { endpoint = await relay().ensure(kind, wanted, answer.peer); } catch (error) {
        if (body.port !== undefined) return fail(res, 409, 'ADB_PORT_BUSY', `Port ${body.port} is not free on this computer`);
        endpoint = await relay().ensure(kind, 0, answer.peer);
      }
      return res.set('Cache-Control', 'no-store').json({ host: endpoint.host, port: endpoint.port, relayed: true });
    } catch (error) { return failed(res, error); }
  });

  router.post('/adb/stop', gate, (req, res) => {
    relay().stopAll();
    return res.set('Cache-Control', 'no-store').json({ ok: true });
  });
  return router;
}

module.exports = { createAndroidAdbRouter, createEngineAdbRouter, createAdbRelayRouter, handleStreamUpgrade, handlePhoneUpgrade, publicStatus, SCOPE };
