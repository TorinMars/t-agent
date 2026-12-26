'use strict';
// The mihomo core of this engine, run for one purpose: the engine proxy ("Lifecycle" in docs/design/vpn-engine-core.md, "The engine proxy" in
// docs/design/vpn-engine-proxy.md). While the proxy's switch is on (system_state `vpn_engine_proxy_v1`, a device setting) and a profile of the chosen
// subscription is cached on this engine, the core runs as a child process with a `mixed-port` on 127.0.0.1; while it is off no core runs, nothing is
// tested and the program is not downloaded. Any engine with a program for its system can run it (services/vpn-core-binary.js). The phone's VPN core is
// not this one: the phone chooses its nodes itself ("What was removed and why" in docs/design/vpn-engine-core.md).
//
// The process: `mihomo -d <home> -f <home>/twin.yaml` (services/vpn-core-config.js), a clean environment, output kept in memory (the last lines, for the
// status) and never written to the server's log; the config holds node credentials, so it is 0600 and removed when the core stops. A core that dies
// is started again after a growing pause; the server's exit kills it (shutdownSync); a core left by an earlier process (its pid file, checked against
// the process's command) is killed at start. The file names keep `twin`, from the time the core was also a twin of the phone's.
//
// Once the core answers and the port accepts a connection the state is `ready`, and then (and only then) the engine's own requests and its children go
// through the proxy (lib/engine-proxy.js); any other state puts everything back. The status field `proxy` is the page's contract.
//
// Which profile the core runs ("The chosen subscription" in docs/design/vpn-engine-proxy.md): the subscription of the shared list the setting names. The
// folder it runs in is `home` when that is the subscription the person's phones use, else `home-proxy`.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { twinConfig } = require('./vpn-core-config');
const { memoryProxySetting, createProxySetting, DEFAULT_PORT: PROXY_DEFAULT_PORT, MODES, DEFAULT_SUBSCRIPTION, validSubscription } = require('./vpn-core-proxy-setting');

const LIMITS = Object.freeze({
  tickMs: 15_000,
  readyMs: 180_000, // the first start may download the geo databases before the controller answers
  readyPollMs: 500,
  restartFirstMs: 5_000,
  restartMaxMs: 10 * 60 * 1000,
  stableMs: 10 * 60 * 1000, // a core that ran this long starts the next restart pause from the beginning again
  proxyReadyMisses: 3, // ticks in a row in which a ready proxy's port does not accept a connection before the core is started again
  outputLines: 20,
  outputChars: 300,
});

// `home`: the folder of a core that runs the subscription the phones use; `proxyHome`: the folder of a core that runs another one.
const FILES = Object.freeze({ pid: 'twin.pid', config: 'twin.yaml', home: 'home', proxyHome: 'home-proxy' });
// The geo databases mihomo keeps in its folder: they belong to no subscription, so they stay when the folder gets another one.
const GEO_FILES = Object.freeze(['Country.mmdb', 'geoip.metadb', 'geoip.db', 'GeoIP.dat', 'GeoSite.dat', 'ASN.mmdb']);

// ---- Defaults for the real process ----
function controllerCall({ port, secret }, method, urlPath, { timeoutMs = 10_000, body = null } = {}) {
  return new Promise(resolve => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, method, path: urlPath, timeout: timeoutMs,
      headers: { Authorization: `Bearer ${secret}`, ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}) },
    }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => { size += chunk.length; if (size <= 4 * 1024 * 1024) chunks.push(chunk); });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, json });
      });
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    if (payload) req.write(payload);
    req.end();
  });
}

function freePortDefault() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

// Whether nothing listens on 127.0.0.1:<port> (a probe that binds it and lets it go).
function portFreeDefault(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

// Whether 127.0.0.1:<port> accepts a connection.
function portAcceptsDefault(port, ms = 1000) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = result => { if (done) return; done = true; clearTimeout(timer); socket.destroy(); resolve(result); };
    const timer = setTimeout(() => finish(false), ms);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function spawnDefault(binary, args, options) {
  return require('node:child_process').spawn(binary, args, options);
}

// The command line of a process, or null when it does not exist (to recognise a core left by an earlier run before killing it).
function commandOf(pid) {
  if (process.platform === 'win32') return null;
  try {
    return require('node:child_process').execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim() || null;
  } catch { return null; }
}

// What a copy of the profile is compared by: its content key (the proxies, groups, rules and providers: `contentKeyOf` in services/vpn.js, "Refreshes" in
// docs/design/android-vpn.md), or its SHA-256 for a copy without one. A run and a restart go by this key, never by the text alone.
const contentOf = copy => copy.content_key || copy.sha256;

// options: dir (<data home>/vpn-core), binary (services/vpn-core-binary.js), profile() -> { text, sha256, content_key?, quiet? } | null (the engine's copy of
// the phones' subscription; never fetches), now, timers { setInterval, clearInterval }, spawn, controller(run, method, path, options), freePort(),
// commandOf(pid), kill(pid, signal), log.
function createVpnCore({
  dir,
  binary,
  profile,
  phoneSubscription = () => DEFAULT_SUBSCRIPTION, // the id of the subscription the person's phones use: `profile` is its copy
  subscription = () => null, // (id) -> { id, name, copy: { text, sha256, content_key } | null, failed, proxies, groups } | null: an added subscription of the shared list (services/vpn.js subscriptionState)
  ensureProfile = () => {}, // (id): fetches an added subscription that was never tried (the timer takes over the retries)
  now = Date.now,
  timers = { setInterval, clearInterval },
  spawn = spawnDefault,
  controller = controllerCall,
  freePort = freePortDefault,
  commandOf: commandOfPid = commandOf,
  kill = (pid, signal) => process.kill(pid, signal),
  log = console,
  kick = fn => setImmediate(fn), // runs a tick soon after a change (tests pass their own)
  proxySetting = memoryProxySetting(), // services/vpn-core-proxy-setting.js: { read() -> { enabled, port }, write(patch) }
  engineProxy = null, // lib/engine-proxy.js: { activate(port), deactivate() }; null: the traffic of this process is not changed
  otherProxy = null, // lib/engine-proxy.js createOtherProxy: { kind(), refresh() }: another proxy on this computer (the status says which kind)
  portFree = portFreeDefault,
  portAccepts = portAcceptsDefault,
  systemProxy = null, // services/vpn-core-system-proxy.js: the computer's network proxy settings (null: the mode is unavailable)
  tun = null, // services/vpn-core-tun.js: the core as root with a tun device (null: the mode is unavailable)
  physicalInterface = () => null, // the real interface of the default route (services/vpn-core-host.js), for the core that runs next to a TUN
  later = (fn, ms) => { const timer = setTimeout(fn, ms); if (timer.unref) timer.unref(); return timer; }, // the quick follow-up ticks of a starting proxy
  vpnLog = null, // services/vpn-log.js: { engine(kind, fields) }, "The VPN log" in docs/design/vpn-log.md (null: nothing is recorded)
} = {}) {
  const home = path.join(dir, FILES.home);
  const proxyHome = path.join(dir, FILES.proxyHome);
  const configIn = folder => path.join(folder, FILES.config);
  const configPath = configIn(home);
  const pidPath = path.join(dir, FILES.pid);
  const state = {
    run: null, // { child, pid, port, proxyPort, profileId, home, sha, startedAt, ready, proxyReady, exited, output: [] }
    restartPauseMs: LIMITS.restartFirstMs,
    restartAt: 0,
    error: null, // { message, at }: why the core is not running (its last end, a bad profile)
    busy: false,
    interval: null,
    proxyError: null, // { code, at }: why the engine proxy is not ready (PROXY_START_FAILED, PROXY_PORT_BUSY)
    proxyState: null, // the state last seen, with its time (the status's `since`)
    proxySince: null,
    proxyApplied: null, // the port the engine's traffic goes through now, or null
    proxyWasOn: false, // the switch as the last look saw it (a new switch clears an old error)
    proxyMisses: 0,
    stopping: null, // the run that was told to stop, until it has ended
    systemError: null, // SYSTEM_PROXY_FAILED and the like: why the system proxy mode is not applied (cleared by the next request)
    physical: null, // the last real interface seen: a core next to a TUN binds its connections to it
  };

  // The VPN log: never a reason for anything to fail.
  const note = (kind, fields) => { if (!vpnLog) return; try { vpnLog.engine(kind, fields); } catch { /* the log is optional */ } };

  const outputLine = text => String(text).replace(/\s+/g, ' ').trim().slice(0, LIMITS.outputChars);
  const lastOutput = run => (run && run.output.length ? run.output[run.output.length - 1] : '');

  const profileNow = () => { try { return profile() || null; } catch { return null; } };
  const subscriptionNow = id => { try { return subscription(id) || null; } catch { return null; } };
  const phoneId = () => { try { return phoneSubscription() || DEFAULT_SUBSCRIPTION; } catch { return DEFAULT_SUBSCRIPTION; } };
  // Which subscription the files in `home` are of (absent: the default).
  const homeMarker = path.join(home, 'subscription');
  const homeSubscription = () => { try { return fs.readFileSync(homeMarker, 'utf8').trim() || DEFAULT_SUBSCRIPTION; } catch { return DEFAULT_SUBSCRIPTION; } };
  // Before a core of another subscription uses `home`: its provider files and cache go (the geo databases stay), so a provider of the same
  // path in the new profile never reads the old one's nodes.
  function prepareHome(id) {
    if (homeSubscription() === id) return;
    let names = [];
    try { names = fs.readdirSync(home); } catch { names = []; }
    for (const name of names) if (!GEO_FILES.includes(name)) fs.rmSync(path.join(home, name), { recursive: true, force: true });
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeMarker, `${id}\n`, { mode: 0o600 });
  }
  // What this engine's proxy wants of the shared list now: { id (the subscription it names), copy (its profile when the core is to run, else null),
  // chosen: { id, name, exists, copy, failed, proxies, groups }, enabled (the switch) }.
  function plan() {
    const setting = proxySetting.read();
    const wantId = setting.subscription || DEFAULT_SUBSCRIPTION;
    let chosen;
    if (wantId === phoneId()) {
      chosen = { id: wantId, name: wantId === DEFAULT_SUBSCRIPTION ? 'Default' : null, exists: true, copy: profileNow(), failed: false, proxies: 0, groups: 0 };
      if (wantId !== DEFAULT_SUBSCRIPTION) { const found = subscriptionNow(wantId); if (found) chosen = { ...found, exists: true }; }
    } else {
      const found = subscriptionNow(wantId);
      chosen = found ? { ...found, exists: true } : { id: wantId, name: wantId === DEFAULT_SUBSCRIPTION ? 'Default' : null, exists: wantId === DEFAULT_SUBSCRIPTION, copy: null, failed: false, proxies: 0, groups: 0 };
    }
    const copy = setting.enabled && binary.supported && chosen.copy && chosen.copy.text ? chosen.copy : null;
    return { id: wantId, copy, chosen, enabled: setting.enabled };
  }
  const homeFor = id => (id === phoneId() ? home : proxyHome);
  // The mode of the engine proxy; a mode this engine cannot run counts as 'process'.
  const modeNow = () => {
    const mode = proxySetting.read().mode || 'process';
    if (mode === 'system') return systemProxy && systemProxy.supported() ? 'system' : 'process';
    if (mode === 'tun') return tun && tun.supported() ? 'tun' : 'process';
    return 'process';
  };

  // ---- The core process ----
  function writePid(pid, folder) {
    try { fs.writeFileSync(pidPath, `${JSON.stringify({ pid, binary: binary.path, ...(folder === home ? {} : { home: folder }) })}\n`, { mode: 0o600 }); } catch { /* the next start still checks the command */ }
  }
  function removeFiles() {
    fs.rmSync(configIn(home), { force: true });
    fs.rmSync(configIn(proxyHome), { force: true });
    fs.rmSync(pidPath, { force: true });
  }

  // The exact command line of a core this module starts with the program at [programPath] in the folder [folder] (the order of startTwin's spawn).
  const twinCommand = (programPath, folder = home) => [programPath, '-d', folder, '-f', configIn(folder)].join(' ');
  // A program of ours: a file `mihomo-<version>` directly in this core's folder (an earlier version counts too: it may have run before an update).
  const ourProgram = file => typeof file === 'string' && path.dirname(file) === path.resolve(dir) && /^mihomo-[0-9]{1,4}(\.[0-9]{1,4}){2}$/.test(path.basename(file));

  // A core of an earlier process of this server (it was killed without its exit handler): killed only when all hold: its pid comes from OUR pid file,
  // the program the file names is ours (in this core's folder), and the process's command line is exactly that program with OUR `-d` folder and
  // config. Never by the name "mihomo": another mihomo on the computer (a proxy app of the person) is never touched, even when a stale pid file
  // holds its pid. Our files are removed either way.
  function cleanStray() {
    let info = null;
    try { info = JSON.parse(fs.readFileSync(pidPath, 'utf8')); } catch { info = null; }
    if (info && Number.isInteger(info.pid) && info.pid > 1 && info.pid !== process.pid && ourProgram(info.binary)) {
      const command = commandOfPid(info.pid);
      const folder = [home, proxyHome].find(candidate => candidate === info.home) || home; // a pid file of an earlier version has no folder: the default one
      if (command && command === twinCommand(info.binary, folder)) {
        try { kill(info.pid, 'SIGKILL'); log.warn('VPN core: stopped a core left by an earlier run'); } catch { /* gone already */ }
      }
    }
    removeFiles();
  }

  // The port of the proxy: the stored one, else the default; another free one (and stored) when that is busy. null when no port could be found.
  async function chooseProxyPort(controllerPort) {
    const setting = proxySetting.read();
    const wanted = setting.port || PROXY_DEFAULT_PORT;
    if (wanted !== controllerPort && await portFree(wanted)) return wanted;
    for (let tries = 0; tries < 5; tries += 1) {
      const port = await freePort();
      if (port !== controllerPort && port >= 1024) { proxySetting.write({ port }); return port; }
    }
    return null;
  }

  // Starts the core that `wanted` (a plan) describes: its profile, with the proxy port.
  async function startTwin(wanted) {
    const copy = wanted.copy;
    const runHome = homeFor(wanted.id);
    const runConfig = configIn(runHome);
    if (!copy || !copy.text) return;
    let text;
    const secret = crypto.randomBytes(32).toString('hex');
    const port = await freePort();
    const proxyPort = await chooseProxyPort(port);
    if (proxyPort === null) {
      state.proxyError = { code: 'PROXY_PORT_BUSY', at: now() };
      scheduleRestart();
      return;
    }
    try {
      const tunMode = modeNow() === 'tun';
      if (tunMode) { try { state.physical = physicalInterface() || state.physical; } catch { /* the last one stays */ } }
      text = twinConfig(copy.text, { port, secret, proxyPort, ...(tunMode && state.physical ? { interfaceName: state.physical } : {}) });
    } catch (error) {
      state.error = { message: error.message || 'The profile could not be read', at: now() };
      state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
      state.restartAt = now() + LIMITS.restartMaxMs;
      return;
    }
    fs.mkdirSync(runHome, { recursive: true, mode: 0o700 });
    if (runHome === home) prepareHome(wanted.id);
    fs.writeFileSync(runConfig, '', { mode: 0o600 });
    fs.chmodSync(runConfig, 0o600);
    fs.writeFileSync(runConfig, text, { mode: 0o600 });
    const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: runHome };
    for (const name of ['SSL_CERT_FILE', 'SSL_CERT_DIR']) if (process.env[name]) env[name] = process.env[name];
    let child;
    try {
      child = spawn(binary.path, ['-d', runHome, '-f', runConfig], { cwd: runHome, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      fs.rmSync(runConfig, { force: true });
      state.error = { message: 'The core could not be started', at: now() };
      state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
      scheduleRestart();
      return;
    }
    const run = { child, pid: child.pid, port, proxyPort, profileId: wanted.id, home: runHome, configPath: runConfig, tunMode: modeNow() === 'tun', proxyReady: false, secret, sha: contentOf(copy), startedAt: now(), ready: false, exited: false, output: [] };
    const keep = chunk => {
      for (const line of String(chunk).split(/\r?\n/)) {
        const clean = outputLine(line);
        if (!clean) continue;
        run.output.push(clean);
        if (run.output.length > LIMITS.outputLines) run.output.shift();
      }
    };
    if (child.stdout) child.stdout.on('data', keep);
    if (child.stderr) child.stderr.on('data', keep);
    child.on('error', () => { run.exited = true; });
    child.on('exit', code => {
      run.exited = true;
      run.code = code;
      if (state.run === run) note('twin', { event: 'exit', code: typeof code === 'number' ? code : -1 });
      if (state.stopping === run) state.stopping = null;
      if (state.run !== run && proxySetting.read().enabled) kick(() => { tick().catch(() => {}); }); // a start that waited for this one to end
      if (state.run === run) {
        state.proxyError = { code: busyIn(run) ? 'PROXY_PORT_BUSY' : 'PROXY_START_FAILED', at: now() };
        state.run = null;
        fs.rmSync(run.configPath, { force: true });
        fs.rmSync(pidPath, { force: true });
        state.error = { message: `The core stopped (code ${code === null ? 'signal' : code})${lastOutput(run) ? `: ${lastOutput(run)}` : ''}`, at: now() };
        if (now() - run.startedAt >= LIMITS.stableMs) state.restartPauseMs = LIMITS.restartFirstMs;
        scheduleRestart();
        syncProxy();
      }
    });
    state.run = run;
    note('twin', { event: 'start', profile: String(contentOf(copy)).slice(0, 8), proxy: true });
    state.proxyError = null; // a new start is `starting` again; its own failure sets the error again
    if (run.pid) writePid(run.pid, runHome);
    followUp(run);
  }

  // A quiet change of the profile (only the servers of proxies moved): the running core takes the new config in place (`PUT /configs?force=false`, as the phone's core does)
  // instead of a restart. Any failure: false, and the caller restarts the core. "Lifecycle" in docs/design/vpn-engine-core.md.
  async function reloadTwin(run, copy) {
    if (!run.ready || !run.proxyReady || run.exited) return false;
    try {
      const text = twinConfig(copy.text, { port: run.port, secret: run.secret, proxyPort: run.proxyPort, ...(run.tunMode && state.physical ? { interfaceName: state.physical } : {}) });
      fs.writeFileSync(run.configPath, text, { mode: 0o600 });
      const call = await controller(run, 'PUT', '/configs?force=false', { timeoutMs: 15_000, body: { path: run.configPath, payload: '' } });
      if (state.run !== run || run.exited) return true; // the core ended meanwhile: its exit handler restarts it
      if (!call || (call.status !== 204 && call.status !== 200)) throw new Error(`status ${call ? call.status : 'none'}`);
      run.sha = contentOf(copy);
      note('twin', { event: 'reload', ok: true, profile: String(contentOf(copy)).slice(0, 8) });
      return true;
    } catch {
      note('twin', { event: 'reload', ok: false, fallback: true, profile: String(contentOf(copy)).slice(0, 8) });
      return false;
    }
  }

  // A starting proxy is looked at again soon, not at the next 15 s tick: the core answers within a second or two.
  function followUp(run, tries = 0) {
    if (tries > 240) return;
    later(() => {
      if (state.run !== run || run.exited || (run.ready && run.proxyReady)) return;
      tick().catch(() => {}).then(() => followUp(run, tries + 1));
    }, LIMITS.readyPollMs);
  }

  // mihomo logs a failed bind of an inbound and goes on without it.
  const busyIn = run => run.output.some(line => /address already in use|only one usage of each socket|bind: |permission denied/i.test(line));

  function scheduleRestart() {
    state.restartAt = now() + state.restartPauseMs;
    state.restartPauseMs = Math.min(state.restartPauseMs * 2, LIMITS.restartMaxMs);
  }

  // Stops the core (SIGTERM, then SIGKILL after 3 s) and removes its config.
  function stopTwin(reason = 'stop') {
    const run = state.run;
    state.run = null;
    if (run) note('twin', { event: 'stop', reason });
    fs.rmSync(run ? run.configPath : configPath, { force: true });
    fs.rmSync(pidPath, { force: true });
    if (!run || run.exited) { syncProxy(); return; }
    state.stopping = run;
    try { run.child.kill('SIGTERM'); } catch { /* gone */ }
    const timer = setTimeout(() => { if (!run.exited) { try { run.child.kill('SIGKILL'); } catch { /* gone */ } } }, 3000);
    if (timer.unref) timer.unref();
    syncProxy();
  }

  // The server is exiting: no waiting is possible, the core is killed at once.
  function shutdownSync() {
    if (state.interval) { timers.clearInterval(state.interval); state.interval = null; }
    const run = state.run;
    state.run = null;
    if (run && !run.exited) { try { run.child.kill('SIGKILL'); } catch { /* gone */ } }
    try { removeFiles(); } catch { /* the next start removes them */ }
    if (engineProxy) { try { engineProxy.deactivate(); } catch { /* the process is ending */ } }
    if (systemProxy) { try { systemProxy.restore(); } catch { /* the next start restores it from the saved file */ } }
  }

  async function waitReady(run) {
    if (!run.ready) {
      const call = await controller(run, 'GET', '/version', { timeoutMs: 2000 });
      if (call && call.status === 200) { run.ready = true; state.error = null; }
    }
    if (run.ready && !run.proxyReady) {
      if (busyIn(run)) {
        // The port was taken between the look and the start: another one is chosen at the next start.
        state.proxyError = { code: 'PROXY_PORT_BUSY', at: now() };
        proxySetting.write({ port: null });
        stopTwin('port-busy');
        state.restartAt = 0;
        return false;
      }
      if (await portAccepts(run.proxyPort)) {
        run.proxyReady = true;
        state.proxyMisses = 0;
        state.proxyError = null;
        const stored = proxySetting.read();
        if (stored.port !== run.proxyPort && run.proxyPort !== PROXY_DEFAULT_PORT) proxySetting.write({ port: run.proxyPort });
      }
    }
    if (run.ready && run.proxyReady) return true;
    if (now() - run.startedAt > LIMITS.readyMs) {
      state.error = { message: `The core did not answer${lastOutput(run) ? `: ${lastOutput(run)}` : ''}`, at: now() };
      state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
      stopTwin('not-ready');
      scheduleRestart();
    }
    return false;
  }

  // ---- The tick: every decision, one at a time ----
  async function tick() {
    if (state.busy) return;
    state.busy = true;
    try { await step(); } finally { state.busy = false; settleModes(syncProxy()); }
  }

  async function step() {
    const wanted = plan();
    const copy = wanted.copy;
    // An added subscription that was never fetched on this engine: one fetch now (the timer retries a failure); the core starts when it has the profile.
    if (wanted.enabled && binary.supported && wanted.chosen.exists && !wanted.chosen.copy && !wanted.chosen.failed && wanted.chosen.id !== DEFAULT_SUBSCRIPTION) {
      const id = wanted.chosen.id;
      Promise.resolve().then(() => ensureProfile(id)).then(done => { if (done) kick(() => { tick().catch(() => {}); }); }, () => {});
    }
    if (otherProxy) { try { otherProxy.refresh().catch(() => {}); } catch { /* the look is optional */ } }
    if (!copy) {
      if (state.run) stopTwin('off');
      return;
    }
    if (!state.run) {
      if (now() < state.restartAt) return;
      // A start waits for the run that was told to stop: it may still hold the port.
      if (state.stopping && !state.stopping.exited) return;
      // The program first: downloaded on demand (its status says how far), checked once per process.
      if (!(await binary.ready())) {
        const download = binary.ensure();
        if (download && typeof download.then === 'function') download.then(() => kick(() => { tick().catch(() => {}); }), () => {});
        return;
      }
      await startTwin(wanted);
      return;
    }
    const run = state.run;
    // The folder the core belongs in changes when the phones take or leave its subscription.
    const moved = run.profileId !== wanted.id || run.home !== homeFor(wanted.id);
    if (!moved && run.sha !== contentOf(copy) && copy.quiet === true && await reloadTwin(run, copy)) return; // a quiet change (only servers moved): in place
    if (moved || run.sha !== contentOf(copy)) { // another subscription or folder, or a profile with other proxies, groups or rules: the core starts again with it (a changed comment or `dns` does not restart it)
      note('twin', { event: 'profile', profile: String(contentOf(copy)).slice(0, 8) });
      stopTwin('profile');
      state.restartAt = 0;
      if (moved) kick(() => { tick().catch(() => {}); });
      return;
    }
    if (run.tunMode !== (modeNow() === 'tun')) { // next to a TUN the core binds to the real interface; the other way round it does not
      stopTwin('tun-mode');
      state.restartAt = 0;
      kick(() => { tick().catch(() => {}); });
      return;
    }
    if ((!run.ready || !run.proxyReady) && !(await waitReady(run))) return;
    await watchProxy(run);
  }

  // A proxy that was ready and stops accepting connections for a few ticks in a row is started again (the process is still there, so no exit tells).
  async function watchProxy(run) {
    if (await portAccepts(run.proxyPort)) { state.proxyMisses = 0; return; }
    state.proxyMisses += 1;
    if (state.proxyMisses < LIMITS.proxyReadyMisses) return;
    state.proxyMisses = 0;
    state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
    state.error = { message: 'The proxy port stopped answering', at: now() };
    run.proxyReady = false;
    stopTwin('proxy-port-silent');
    scheduleRestart();
  }

  // ---- The engine proxy ----
  // The state of the proxy as the page sees it, from what is known now ("States" in docs/design/vpn-engine-proxy.md).
  function proxyView() {
    const setting = proxySetting.read();
    const wanted = plan();
    const chosen = wanted.chosen;
    const profile = Boolean(chosen.copy && chosen.copy.text);
    // The engine proxy runs on any engine that has a program for its system ("The engine proxy" in docs/design/vpn-engine-proxy.md).
    const available = Boolean(binary.supported);
    if (setting.enabled !== state.proxyWasOn) { state.proxyWasOn = setting.enabled; state.proxyError = null; state.proxyMisses = 0; }
    let view = 'off';
    let error = null;
    const run = state.run;
    if (!available) { view = 'unsupported'; if (setting.enabled) error = 'PROXY_UNSUPPORTED'; }
    else if (!setting.enabled) view = 'off';
    else if (!chosen.exists) { view = 'no_profile'; error = 'PROXY_SUBSCRIPTION_MISSING'; } // deleted: never another one in its place
    else if (!profile) {
      if (chosen.id !== DEFAULT_SUBSCRIPTION && chosen.failed) { view = 'failed'; error = 'PROXY_SUBSCRIPTION_FAILED'; }
      else if (chosen.id !== DEFAULT_SUBSCRIPTION) view = 'starting'; // its first fetch is on the way
      else view = 'no_profile';
    }
    else if (run && run.ready && run.proxyReady && run.profileId === wanted.id) view = 'ready';
    else {
      const download = binary.status();
      if (!run && (download.state === 'failed' || (download.state === 'missing' && binary.canDownload === false))) { view = 'failed'; error = 'PROXY_DOWNLOAD_FAILED'; }
      else if (state.proxyError) { view = 'failed'; error = state.proxyError.code; }
      else view = 'starting';
    }
    return { state: view, error, port: run ? run.proxyPort : setting.port, enabled: setting.enabled, available, profile, chosen, subscriptionId: setting.subscription || DEFAULT_SUBSCRIPTION };
  }

  // Looks at the state and, when it changed, records its time and tells lib/engine-proxy.js: the variables and the routers are on exactly while `ready`.
  function syncProxy() {
    let view;
    try { view = proxyView(); } catch (error) { log.warn(`VPN core: ${error && error.message}`); return null; }
    if (view.state !== state.proxyState) { state.proxyState = view.state; state.proxySince = now(); }
    // The engine's own traffic follows the proxy in the process and system modes; with a TUN the tunnel carries it.
    const port = view.state === 'ready' && modeNow() !== 'tun' ? state.run.proxyPort : null;
    if (systemProxy && systemProxy.applied !== null && !(view.state === 'ready' && modeNow() === 'system')) {
      try { systemProxy.restore(); } catch (error) { state.systemError = { code: 'SYSTEM_PROXY_RESTORE_FAILED' }; log.warn(`VPN core: ${error && error.message}`); }
    }
    if (port !== state.proxyApplied && engineProxy) {
      state.proxyApplied = port;
      try { if (port) engineProxy.activate(port); else engineProxy.deactivate(); } catch (error) { log.warn(`VPN core: the engine proxy could not be switched: ${error && error.message}`); }
    }
    return view;
  }

  // After a tick: the system proxy settings are applied while the core is ready, and the TUN core is started or stopped (in the background).
  function settleModes(view) {
    if (!view) return;
    const mode = modeNow();
    const on = view.enabled && view.state === 'ready';
    if (systemProxy && mode === 'system' && on && !state.systemError && systemProxy.applied !== state.run.proxyPort) {
      try { systemProxy.apply(state.run.proxyPort); } catch (error) { state.systemError = { code: (error && error.code) || 'SYSTEM_PROXY_FAILED' }; log.warn(`VPN core: ${error && error.message}`); }
    }
    if (tun) tun.sync({ wanted: view.enabled && mode === 'tun' && view.profile && view.available, canStart: on, profile: plan().copy || profileNow() });
  }

  function systemView() {
    if (!systemProxy || !systemProxy.supported()) return { state: 'unsupported', error: null };
    if (state.systemError) return { state: 'failed', error: state.systemError.code };
    if (systemProxy.applied !== null) return { state: 'on', error: null };
    return { state: proxySetting.read().enabled && modeNow() === 'system' ? 'starting' : 'off', error: null };
  }

  // The `proxy` object of the status: { available, enabled, state, port, error, since, profile, other, terminals }. No address, path or secret.
  function proxyStatus() {
    const view = syncProxy() || proxyView();
    const counts = view.chosen.id === DEFAULT_SUBSCRIPTION ? (subscriptionNow(DEFAULT_SUBSCRIPTION) || view.chosen) : view.chosen;
    return {
      available: view.available,
      enabled: view.enabled,
      state: view.state,
      port: view.port,
      error: view.error,
      since: state.proxySince === null ? null : new Date(state.proxySince).toISOString(),
      profile: view.profile,
      // The subscription this engine's proxy uses (a short id and its name; null name: it was deleted) and the counts of its profile. `twin_paused` is always false: it
      // told that the phone's node tests were off meanwhile, and there are none; the field stays for the page.
      subscription: { id: view.subscriptionId, name: view.chosen.name, proxies: counts.proxies, groups: counts.groups },
      twin_paused: false,
      other: otherProxy ? (() => { try { return otherProxy.kind() || null; } catch { return null; } })() : null,
      mode: modeNow(),
      system_proxy: systemView(),
      tun: tun ? tun.status() : { state: 'unsupported', error: null },
    };
  }

  // The switch and the mode of the page. Turning the engine proxy on needs an engine that can run the core; turning it off always works. A mode other than
  // 'process' needs the system it is made for (409 VPN_PROXY_MODE_UNAVAILABLE), and when it is being turned on, no other proxy in the way: another network
  // proxy setting is kept unless `force` (409 SYSTEM_PROXY_IN_USE; one with a user name is never replaced, SYSTEM_PROXY_AUTH), another tunnel is never
  // joined (409 TUN_IN_USE). Returns the new proxy status.
  const refuse = (code, message) => Object.assign(new Error(message), { code, statusCode: 409 });
  function setProxy({ enabled: on, mode, force = false, subscription: choice }) {
    if (on !== undefined && typeof on !== 'boolean') throw Object.assign(new Error('proxy_enabled must be true or false'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
    if (mode !== undefined && !MODES.includes(mode)) throw Object.assign(new Error('proxy_mode must be process, system or tun'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
    if (typeof force !== 'boolean') throw Object.assign(new Error('force must be true or false'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
    if (choice !== undefined && !validSubscription(choice)) throw Object.assign(new Error('proxy_subscription must be the id of a subscription'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
    const before = proxySetting.read();
    const next = { enabled: on === undefined ? before.enabled : on, mode: mode === undefined ? before.mode : mode, subscription: choice === undefined ? before.subscription : choice };
    if (choice !== undefined && choice !== DEFAULT_SUBSCRIPTION && !subscriptionNow(choice)) throw Object.assign(new Error('No such subscription'), { code: 'VPN_SUBSCRIPTION_NOT_FOUND', statusCode: 404 });
    // A running TUN core keeps the profile it started with ("The three modes"): another subscription would show but not apply, so it waits until the TUN is off.
    if (next.subscription !== before.subscription && before.enabled && next.enabled && next.mode === 'tun' && before.mode === 'tun' && tun && ['starting', 'ready'].includes(tun.status().state)) {
      throw refuse('VPN_SUBSCRIPTION_TUN_ACTIVE', 'Turn the VPN (TUN) off before choosing another subscription');
    }
    if (next.enabled && !binary.supported) throw refuse('VPN_PROXY_UNAVAILABLE', 'This engine cannot run the proxy');
    if (next.mode === 'system' && !(systemProxy && systemProxy.supported())) throw refuse('VPN_PROXY_MODE_UNAVAILABLE', 'The system proxy mode is only available on macOS');
    if (next.mode === 'tun' && !tun) throw refuse('VPN_PROXY_MODE_UNAVAILABLE', 'The TUN mode is only available on macOS');
    const turningOn = next.enabled && next.mode !== 'process' && !(before.enabled && before.mode === next.mode);
    if (turningOn && next.mode === 'system' && systemProxy.applied === null) {
      let seen;
      try { seen = systemProxy.inspect(); } catch { throw refuse('SYSTEM_PROXY_FAILED', 'The network settings could not be read'); }
      if (seen.auth) throw refuse('SYSTEM_PROXY_AUTH', 'A network proxy with a password is set and cannot be restored');
      if (seen.inUse && !force) throw refuse('SYSTEM_PROXY_IN_USE', 'Another network proxy is set');
    }
    if (turningOn && next.mode === 'tun') {
      const problem = tun.check();
      if (problem === 'TUN_IN_USE') throw refuse('TUN_IN_USE', 'Another tunnel already carries the traffic');
      if (problem) throw refuse('VPN_PROXY_MODE_UNAVAILABLE', 'The TUN mode is only available on macOS');
    }
    proxySetting.write(next);
    state.systemError = null;
    if (tun && (next.mode === 'tun' || before.mode === 'tun')) tun.request();
    if (next.enabled) state.restartAt = 0;
    const view = proxyStatus();
    kick(() => { tick().catch(() => {}); });
    return view;
  }
  const setProxyEnabled = on => setProxy({ enabled: on });
  const setProxyMode = (mode, options = {}) => setProxy({ mode, force: options.force === true });

  function start() {
    if (state.interval) return;
    try { cleanStray(); } catch (error) { log.warn(`VPN core: ${error && error.message}`); }
    // Network proxy settings left by a run that ended without restoring them are put back; they are applied again once the core is ready. A TUN core of
    // an earlier run is taken over; without one the stored TUN mode cannot be on (it is only ever started by a request), so it is stored as 'process'.
    if (systemProxy) { try { systemProxy.recover(); } catch (error) { log.warn(`VPN core: ${error && error.message}`); } }
    if (tun) {
      let adopted = false;
      try { adopted = tun.adopt(); } catch (error) { log.warn(`VPN core: ${error && error.message}`); }
      if (!adopted && proxySetting.read().mode === 'tun') proxySetting.write({ mode: 'process' });
    }
    state.interval = timers.setInterval(() => { tick().catch(error => log.warn(`VPN core: ${error && error.message}`)); }, LIMITS.tickMs);
    if (state.interval && state.interval.unref) state.interval.unref();
  }

  function stop() {
    if (state.interval) { timers.clearInterval(state.interval); state.interval = null; }
    stopTwin('stop');
  }

  // GET /api/vpn/engine-core: the program, the core's process and the engine proxy.
  function status() {
    let twin = 'off';
    if (state.run) twin = state.run.ready ? 'running' : 'starting';
    return {
      supported: binary.supported,
      core: binary.status(),
      twin,
      error: state.error ? state.error.message : null,
      proxy: proxyStatus(),
    };
  }

  return { start, stop, shutdownSync, tick, setProxyEnabled, setProxyMode, setProxy, proxyStatus, status, get state() { return state; }, paths: { home, configPath, pidPath } };
}

// ---- The engine's own instance ----
let shared = null;
function sharedVpnCore() {
  if (shared) return shared;
  const dataHome = require('../lib/data-home');
  const dir = path.join(dataHome.paths().root, 'vpn-core');
  const vpn = () => require('./vpn').getVpn();
  const { createCoreBinary } = require('./vpn-core-binary');
  const config = require('../config');
  // A test process never downloads the program (dataHome.runningTests), nor does an engine with update checks off (the test servers).
  const download = config.updateCheckEnabled && !dataHome.runningTests();
  const binary = createCoreBinary({ dir: download ? dir : null });
  const engineProxy = require('../lib/engine-proxy');
  const proxy = engineProxy.sharedEngineProxy();
  shared = createVpnCore({
    dir,
    binary,
    // The engine proxy (lib/engine-proxy.js): its switch is a device setting; a test process never changes its own traffic or looks at this computer.
    proxySetting: createProxySetting({ db: require('../db') }),
    engineProxy: dataHome.runningTests() ? null : proxy,
    otherProxy: dataHome.runningTests() ? null : engineProxy.createOtherProxy({ engine: proxy }),
    // The computer-wide modes (macOS, never in a test process): the network proxy settings, and the core with a tun device.
    ...(dataHome.runningTests() || process.platform !== 'darwin' ? {} : (() => {
      const host = require('./vpn-core-host');
      const { createSystemProxy } = require('./vpn-core-system-proxy');
      const { createTunCore, collectExcludes } = require('./vpn-core-tun');
      const run = (command, args) => { try { return require('node:child_process').execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }); } catch { return ''; } };
      return {
        systemProxy: createSystemProxy({ dir }),
        physicalInterface: () => host.physicalInterfaceMac(),
        tun: createTunCore({
          dir, binary, freePort: freePortDefault, controller: controllerCall, commandOf,
          tunActive: () => host.tunActiveMac(),
          excludes: () => collectExcludes({ db: require('../db'), run, resolve4: name => require('node:dns').promises.resolve4(name) }),
        }),
      };
    })()),
    profile: () => vpn().cachedProfile(vpn().owner(), vpn().appId(vpn().owner())),
    phoneSubscription: () => vpn().appId(vpn().owner()),
    subscription: id => vpn().subscriptionState(vpn().owner(), id),
    ensureProfile: id => vpn().ensureProfile(vpn().owner(), id),
    vpnLog: dataHome.runningTests() ? null : require('./vpn-log').sharedVpnLog(),
  });
  return shared;
}
const setSharedVpnCore = value => { shared = value; };

module.exports = { createVpnCore, sharedVpnCore, setSharedVpnCore, controllerCall, LIMITS, FILES };
