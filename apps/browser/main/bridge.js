'use strict';
// Item 2.2: the bridge client of T-Agent Browser, the app's side of the v1 wire of services/browser-bridge.js (the extension's side is
// extensions/chrome/background.js). "Built: the bridge client (item 2.2)" in docs/design/browser-app-engine-connection.md.
//   - pairs (the pairing file of the data home, or a typed code) and keeps the token in the profile folder (pairing.js);
//   - connects to ws(s)://127.0.0.1:<port>/api/browser-ext/ws with the Origin t-agent-browser://app, says `hello` and waits for `welcome`;
//   - answers every `cmd` through dispatch(); pings every 20 s; reconnects with a growing, randomised delay;
//   - tells its state to a listener: not-paired, no-engine, connecting, online, refused, unsupported.
// Everything outside is injected (the WebSocket class, fs, fetch, timers, the clock), so the tests need no Electron and no network but loopback.
const pairing = require('./pairing');

const PROTOCOL = 1;
const PING_MS = 20_000;
const SILENT_MS = 60_000; // the engine answers every ping, so a minute without a message means the connection is dead
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const MAX_COMMAND_MS = 120_000;
const FILE_WATCH_MS = 2_000;
const BACKOFF = Object.freeze({ min: 1_000, max: 30_000 });
const CLOSE = Object.freeze({ UNAUTHORIZED: 4401, REPLACED: 4409, PROTOCOL: 4426 });
const STATES = Object.freeze(['not-paired', 'no-engine', 'connecting', 'online', 'refused', 'unsupported']);

// createBridge({ WebSocketImpl, fs, fetchImpl, dataHome, tokenStore, dispatch, methods, features, name, version, userAgent, onState, timers, random, now, log })
//   dispatch   async ({ id, method, params, session, timeoutMs }) => result; throws an error with a `code` (BAD_PARAMS, TAB_NOT_FOUND, ...) to answer ok:false
//   dataHome   () => the folder of the engine's data (resolved at each use, so a changed preference or a new TAGENT_HOME is honoured)
function createBridge({
  WebSocketImpl = globalThis.WebSocket, fs, fetchImpl = globalThis.fetch, dataHome, tokenStore, dispatch,
  methods = [], features = [], name = 'T-Agent Browser', version = null, userAgent = null, onState = () => {}, onWelcome = () => {},
  // Item 2.5: the handovers to tell the engine in the hello, `approval.answer`, `rules.changed`, and the end of a connection.
  getHandovers = () => [], onApprovalAnswer = () => {}, onRulesChanged = () => {}, onDisconnect = () => {},
  timers = { setTimeout, clearTimeout, setInterval, clearInterval }, random = Math.random, now = Date.now, log = () => {},
}) {
  let state = { status: 'not-paired', paired: false, serverName: '', browserId: '', engineUrl: '', error: '', since: now() };
  let token = null;
  let socket = null;
  let generation = 0; // a closed socket of an earlier connection must not touch the current one
  let retry = 0;
  let retryTimer = null;
  let pingTimer = null;
  let watchTimer = null;
  let lastMessageAt = 0;
  let stopped = true;
  let pairing_ = null; // the pairing in progress, so two triggers (the file watch and a typed code) do not trade at once
  const welcome = { features: [], engine: null };
  const requests = new Map(); // `req` id -> { resolve, reject, timer }
  let requestSeq = 0;

  const failRequests = () => {
    for (const entry of requests.values()) { timers.clearTimeout(entry.timer); entry.reject(Object.assign(new Error('The connection to T-Agent closed'), { code: 'TIMEOUT' })); }
    requests.clear();
  };

  function setState(patch) {
    state = { ...state, ...patch, since: patch.status && patch.status !== state.status ? now() : state.since };
    try { onState({ ...state }); } catch { /* a listener must not stop the bridge */ }
  }

  const send = message => {
    if (!socket || socket.readyState !== 1) return false;
    try { socket.send(JSON.stringify(message)); return true; } catch { return false; }
  };

  function clearConnectionTimers() {
    timers.clearInterval(pingTimer);
    pingTimer = null;
  }

  function scheduleReconnect(minimum = 0) {
    timers.clearTimeout(retryTimer);
    if (stopped || !token) return;
    const base = Math.min(BACKOFF.max, BACKOFF.min * 2 ** Math.min(retry, 10));
    retry += 1;
    const delay = Math.max(minimum, Math.round(base * (0.5 + random() * 0.5)));
    retryTimer = timers.setTimeout(connect, delay);
    if (retryTimer && retryTimer.unref) retryTimer.unref();
  }

  function connect() {
    timers.clearTimeout(retryTimer);
    if (stopped || !token || socket) return;
    const folder = dataHome();
    const engineUrl = pairing.readServerUrl({ fs, dataHome: folder });
    if (!engineUrl) { setState({ status: 'no-engine', engineUrl: '', error: 'T-Agent is not running on this computer' }); scheduleReconnect(); return; }
    let ws;
    try { ws = new WebSocketImpl(pairing.socketUrl(engineUrl), { headers: { Origin: pairing.APP_ORIGIN } }); } catch (error) {
      setState({ status: 'no-engine', engineUrl, error: 'The connection could not be opened' });
      scheduleReconnect();
      return;
    }
    const mine = ++generation;
    socket = ws;
    setState({ status: 'connecting', engineUrl, error: '' });
    ws.onopen = () => {
      if (mine !== generation) return;
      lastMessageAt = now();
      const handovers = getHandovers();
      send({ type: 'hello', token, version, protocol: PROTOCOL, browser: { name, user_agent: userAgent }, methods, features, ...(handovers.length ? { handovers } : {}) });
      clearConnectionTimers();
      pingTimer = timers.setInterval(() => {
        if (mine !== generation) return;
        if (now() - lastMessageAt > SILENT_MS) { try { ws.close(); } catch { /* closing */ } return; }
        send({ type: 'ping' });
      }, PING_MS);
      if (pingTimer && pingTimer.unref) pingTimer.unref();
    };
    ws.onmessage = event => { if (mine === generation) onMessage(event.data); };
    ws.onerror = () => { /* the close event follows */ };
    ws.onclose = event => {
      if (mine !== generation) return;
      socket = null;
      clearConnectionTimers();
      failRequests();
      onDisconnect();
      onClosed(event && Number.isInteger(event.code) ? event.code : 1006);
    };
  }

  function onClosed(code) {
    if (stopped) return;
    if (code === CLOSE.UNAUTHORIZED) {
      // The engine does not know the token (removed in Settings, or another data home): the pairing is over.
      token = null;
      tokenStore.clear();
      setState({ status: 'not-paired', paired: false, serverName: '', browserId: '', error: 'T-Agent no longer knows this browser: pair it again' });
      startFileWatch();
      return;
    }
    if (code === CLOSE.PROTOCOL) { setState({ status: 'unsupported', error: 'This T-Agent speaks another protocol: update T-Agent or T-Agent Browser' }); return; }
    setState({ status: state.status === 'online' || state.status === 'connecting' ? 'refused' : state.status, error: code === CLOSE.REPLACED ? 'Another copy of this browser connected with the same pairing' : 'The connection to T-Agent closed' });
    scheduleReconnect(code === CLOSE.REPLACED ? 5_000 : 0);
  }

  function onMessage(data) {
    lastMessageAt = now();
    if (typeof data !== 'string' || data.length > MAX_FRAME_BYTES) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (message.type === 'welcome') {
      retry = 0;
      welcome.features = Array.isArray(message.features) ? message.features.filter(item => typeof item === 'string') : [];
      welcome.engine = message.engine && typeof message.engine === 'object' ? message.engine : null;
      setState({ status: 'online', error: '', serverName: String(message.server_name || state.serverName || ''), browserId: String(message.browser_id || state.browserId || '') });
      try { onWelcome({ features: [...welcome.features], engine: welcome.engine, ownOrigins: Array.isArray(message.own_origins) ? message.own_origins : [] }); } catch { /* ignored */ }
    } else if (message.type === 'cmd') void runCommand(message);
    else if (message.type === 'approval.answer') onApprovalAnswer({ id: message.id, answer: message.answer });
    else if (message.type === 'rules.changed') onRulesChanged();
    else if (message.type === 'res') {
      const entry = requests.get(message.id);
      if (!entry) return;
      requests.delete(message.id);
      timers.clearTimeout(entry.timer);
      if (message.ok) entry.resolve(message.result || {});
      else entry.reject(Object.assign(new Error(message.error?.message || 'The server refused the request'), { code: message.error?.code || 'INTERNAL' }));
    }
    // pong and reload: nothing to do.
  }

  async function runCommand(message) {
    const id = message.id;
    if (typeof id !== 'string' || typeof message.method !== 'string') return;
    const limit = Math.max(1, Math.min(Number.isFinite(message.timeout_ms) ? message.timeout_ms : 30_000, MAX_COMMAND_MS));
    // The command's own timer: a question to the person pauses it, an allowed answer starts it again with its full value.
    let timer;
    let expire;
    const expirers = [];
    const expired = new Promise((_, reject) => { expire = reject; });
    const unhold = () => {
      timers.clearTimeout(timer);
      timer = timers.setTimeout(() => {
        const error = Object.assign(new Error('The command took too long'), { code: 'TIMEOUT' });
        for (const each of expirers) each(error);
        expire(error);
      }, limit);
    };
    const hold = () => timers.clearTimeout(timer);
    try {
      unhold();
      const result = await Promise.race([
        Promise.resolve().then(() => dispatch({
          id, method: message.method, params: message.params && typeof message.params === 'object' ? message.params : {}, session: message.session && typeof message.session === 'object' ? message.session : null,
          timeoutMs: limit, cmdId: id, rules: message.rules, hold, unhold, onExpire: fn => expirers.push(fn),
        })),
        expired,
      ]);
      send({ type: 'result', id, ok: true, result: result === undefined ? {} : result });
    } catch (error) {
      const code = error && typeof error.code === 'string' && /^[A-Z_]{3,40}$/.test(error.code) ? error.code : 'INTERNAL';
      send({ type: 'result', id, ok: false, error: { code, message: String((error && error.message) || 'The command failed').slice(0, 500) } });
    } finally { timers.clearTimeout(timer); }
  }

  function closeSocket() {
    generation += 1; // the close event of this socket is ignored
    clearConnectionTimers();
    const old = socket;
    socket = null;
    if (old) { failRequests(); onDisconnect(); }
    if (old) { try { old.close(1000, 'bye'); } catch { /* closing */ } }
  }

  // ---- Pairing ----
  async function finishPairing(code, { fromFile }) {
    if (pairing_) return pairing_;
    pairing_ = (async () => {
      const folder = dataHome();
      const engineUrl = pairing.readServerUrl({ fs, dataHome: folder });
      if (!engineUrl) throw new pairing.PairingError('NO_ENGINE', 'T-Agent is not running on this computer');
      try {
        const paired = await pairing.pairWithCode({ fetchImpl, serverUrl: engineUrl, code, name, version, userAgent });
        tokenStore.save(paired, now);
        if (fromFile) pairing.removePairingFile({ fs, dataHome: folder });
        token = paired.token;
        stopFileWatch();
        setState({ status: 'connecting', paired: true, serverName: paired.serverName, browserId: paired.browserId, engineUrl, error: '' });
        retry = 0;
        closeSocket();
        connect();
        return { serverName: paired.serverName };
      } catch (error) {
        // A code the engine refused is useless: its file goes. A network failure keeps the file for the next look.
        if (fromFile && error && error.code !== 'PAIRING_UNREACHABLE') pairing.removePairingFile({ fs, dataHome: folder });
        throw error;
      }
    })().finally(() => { pairing_ = null; });
    return pairing_;
  }

  // Reads the pairing file once; resolves true when it paired. A bad or expired file is only removed.
  async function tryPairingFile() {
    if (token || pairing_) return false;
    const found = pairing.readPairingFile({ fs, dataHome: dataHome(), now });
    if (!found) return false;
    try { await finishPairing(found.code, { fromFile: true }); return true; } catch (error) {
      log(`Pairing file: ${error && error.code ? error.code : 'failed'}`);
      return false;
    }
  }

  function startFileWatch() {
    if (watchTimer || stopped) return;
    watchTimer = timers.setInterval(() => { void tryPairingFile(); }, FILE_WATCH_MS);
    if (watchTimer && watchTimer.unref) watchTimer.unref();
  }
  function stopFileWatch() { timers.clearInterval(watchTimer); watchTimer = null; }

  return {
    // Starts: connects when a token is stored, else looks for the pairing file now and then every 2 s.
    start() {
      if (!stopped) return;
      stopped = false;
      token = (tokenStore.load() || {}).token || null;
      if (token) {
        const stored = tokenStore.load();
        setState({ status: 'connecting', paired: true, serverName: stored.serverName, browserId: stored.browserId, error: '' });
        connect();
      } else {
        setState({ status: 'not-paired', paired: false, error: '' });
        void tryPairingFile();
        startFileWatch();
      }
    },
    stop() {
      stopped = true;
      timers.clearTimeout(retryTimer);
      stopFileWatch();
      closeSocket();
    },
    // The typed code of the pairing dialog. Rejects with a PairingError (its code is for the dialog, its message has no secret).
    pair: code => finishPairing(code, { fromFile: false }),
    tryPairingFile,
    // Forgets the pairing on this side (the engine's row stays until the person removes it in Settings).
    unpair() {
      token = null;
      tokenStore.clear();
      closeSocket();
      timers.clearTimeout(retryTimer);
      setState({ status: 'not-paired', paired: false, serverName: '', browserId: '', error: '' });
      if (!stopped) startFileWatch();
    },
    // Tells the engine something happened (an `event` of the wire); false while not connected.
    sendEvent: (event, data) => send({ type: 'event', event, data }),
    // A `req` of the wire (sessions.list, session.interrupt); needs `ext.req` in the welcome.
    request(method, params = {}) {
      return new Promise((resolve, reject) => {
        if (!welcome.features.includes('ext.req') || !socket || socket.readyState !== 1) { reject(Object.assign(new Error('T-Agent does not answer requests from the browser now'), { code: 'UNSUPPORTED' })); return; }
        const id = `q_${++requestSeq}`;
        const timer = timers.setTimeout(() => { requests.delete(id); reject(Object.assign(new Error('The server did not answer in time'), { code: 'TIMEOUT' })); }, 10_000);
        requests.set(id, { resolve, reject, timer });
        send({ type: 'req', id, method, params });
      });
    },
    state: () => ({ ...state }),
    welcome: () => ({ features: [...welcome.features], engine: welcome.engine }),
    isOnline: () => state.status === 'online',
  };
}

module.exports = { createBridge, STATES, PROTOCOL, PING_MS, SILENT_MS, BACKOFF, CLOSE, FILE_WATCH_MS };
