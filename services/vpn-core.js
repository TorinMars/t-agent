'use strict';
// The VPN core on the main engine ("Lifecycle" and "Node tests" in docs/design/vpn-engine-core.md): a twin of the phone's mihomo core (same profile,
// no tunnel, no inbound) that runs as a child process of this server while a phone's VPN is on, tests the url-test and fallback groups with real
// proxy requests on each group's interval, and tells the phone the choice mihomo made (the event `vpn-nodes`), so the phone's core does not probe
// the nodes on a timer. mihomo's own rules choose (tolerance, the fallback order); nothing here reimplements them.
//
// When it runs: only on the engine that serves the phone apps (middleware/phone-apps-main-only.js appsMain() is null), only while the switch is on (the
// `engine_core` field of the vpn setting, services/vpn.js), only with a profile and a program for this system (services/vpn-core-binary.js). A phone's
// poll with `vpn=1` (routes/android-notices.js) counts that phone's VPN as on until PHONE_ON_MS after its last such poll; the twin stops STOP_AFTER_MS
// after it. The program is downloaded only once a phone's VPN was seen, so an engine without a phone never fetches it.
//
// The twin: `mihomo -d <home> -f <home>/twin.yaml` (services/vpn-core-config.js), a clean environment, output kept in memory (the last lines, for the
// status) and never written to the server's log; the config holds node credentials, so it is 0600 and removed when the twin stops. A twin that dies
// is started again after a growing pause; the server's exit kills it (shutdownSync); a twin left by an earlier process (its pid file, checked against
// the process's command) is killed at start.
//
// The engine proxy ("The engine proxy" in docs/design/vpn-engine-core.md): while its switch is on (system_state `vpn_engine_proxy_v1`) the same process
// also has a `mixed-port` on 127.0.0.1, so it runs whenever the switch is on OR the twin is wanted. A switch that changes while it runs restarts it with
// the other config. Once the core answers and the port accepts a connection the state is `ready`, and then (and only then) the engine's own requests and
// its children go through the proxy (lib/engine-proxy.js); any other state puts everything back. The status field `proxy` is the page's contract.
//
// The push (`decidePush`): a test round never wakes the phone by itself; only a choice that differs from the one last sent is pushed, at most once per
// PUSH_GAP_MS unless the node sent before is dead now.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { twinConfig, readProfile, testedGroups } = require('./vpn-core-config');
const { listFiles, fileOf } = require('./vpn-core-files');
const { memoryProxySetting, createProxySetting, DEFAULT_PORT: PROXY_DEFAULT_PORT, MODES } = require('./vpn-core-proxy-setting');

const LIMITS = Object.freeze({
  tickMs: 15_000,
  phoneOnMs: 10 * 60 * 1000,
  stopAfterMs: 15 * 60 * 1000,
  readyMs: 180_000, // the first start may download the geo databases before the controller answers
  readyPollMs: 500,
  restartFirstMs: 5_000,
  restartMaxMs: 10 * 60 * 1000,
  stableMs: 10 * 60 * 1000, // a twin that ran this long starts the next restart pause from the beginning again
  pushGapMs: 10 * 60 * 1000,
  warmMs: 5 * 60 * 1000, // a warm run: the twin runs this long without a phone to bring its downloads up to date
  warmEveryMs: 24 * 60 * 60 * 1000, // once a day, and after a profile change
  warmPhoneMs: 7 * 24 * 60 * 60 * 1000, // only while a phone's VPN was seen this recently
  filesGapMs: 10 * 60 * 1000, // the event vpn-files at most this often
  dataMaxBytes: 3500, // the event's data is at most 4 KB (services/android-notices.js); larger choices are fetched by the app
  proxyReadyMisses: 3, // ticks in a row in which a ready proxy's port does not accept a connection before the core is started again
  outputLines: 20,
  outputChars: 300,
});

const FILES = Object.freeze({ pid: 'twin.pid', config: 'twin.yaml', home: 'home' });

// Whether to push the choices `current` ({ group: proxy }) given what was `sent` ({ groups, at } or null) and which proxies of each group answered in the
// last test (`alive`: { group: [proxy] }). Returns 'push' or 'none' (and the reason, for the tests and the status).
function decidePush({ current, sent, alive, now, gapMs = LIMITS.pushGapMs }) {
  const names = new Set([...Object.keys(current || {}), ...Object.keys((sent && sent.groups) || {})]);
  const changed = [...names].filter(name => (current || {})[name] !== ((sent && sent.groups) || {})[name]);
  if (!changed.length) return { push: false, reason: 'unchanged' };
  if (!sent) return { push: true, reason: 'first' };
  if (now - sent.at >= gapMs) return { push: true, reason: 'changed' };
  const dead = changed.some(name => {
    const before = sent.groups[name];
    return before !== undefined && Array.isArray(alive && alive[name]) && !alive[name].includes(before);
  });
  return dead ? { push: true, reason: 'dead' } : { push: false, reason: 'too soon' };
}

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

// The command line of a process, or null when it does not exist (to recognise a twin left by an earlier run before killing it).
function commandOf(pid) {
  if (process.platform === 'win32') return null;
  try {
    return require('node:child_process').execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim() || null;
  } catch { return null; }
}

const enc = value => encodeURIComponent(value);

// What a copy of the profile is compared by: its content key (the proxies, groups, rules and providers: `contentKeyOf` in services/vpn.js, "Refreshes" in
// docs/design/android-vpn.md), or its SHA-256 for a copy without one. A run, a warm run and a restart go by this key, never by the text alone.
const contentOf = copy => copy.content_key || copy.sha256;

// options: dir (<data home>/vpn-core), binary (services/vpn-core-binary.js), profile() -> { text, sha256, content_key? } | null (the engine's copy; never fetches),
// owner() (the login of the profile), enabled() (the switch), servesApps() (this engine serves the phone apps), emit(topic, { owner, data }),
// now, timers { setInterval, clearInterval }, spawn, controller(run, method, path, options), freePort(), commandOf(pid), kill(pid, signal), log.
function createVpnCore({
  dir,
  binary,
  profile,
  owner,
  enabled = () => true,
  servesApps = () => true,
  emit = () => {},
  now = Date.now,
  timers = { setInterval, clearInterval },
  spawn = spawnDefault,
  controller = controllerCall,
  freePort = freePortDefault,
  commandOf: commandOfPid = commandOf,
  kill = (pid, signal) => process.kill(pid, signal),
  log = console,
  kick = fn => setImmediate(fn), // runs a tick soon after a phone's VPN shows up (tests pass their own)
  hostProxy = () => null, // services/vpn-core-host.js: whether this computer runs a proxy of its own (the status says so)
  proxySetting = memoryProxySetting(), // services/vpn-core-proxy-setting.js: { read() -> { enabled, port }, write(patch) }
  engineProxy = null, // lib/engine-proxy.js: { activate(port), deactivate() }; null: the traffic of this process is not changed
  otherProxy = null, // lib/engine-proxy.js createOtherProxy: { kind(), refresh() }: another proxy on this computer (the status says which kind)
  portFree = portFreeDefault,
  portAccepts = portAcceptsDefault,
  systemProxy = null, // services/vpn-core-system-proxy.js: the computer's network proxy settings (null: the mode is unavailable)
  tun = null, // services/vpn-core-tun.js: the core as root with a tun device (null: the mode is unavailable)
  physicalInterface = () => null, // the real interface of the default route (services/vpn-core-host.js), for the twin that runs next to a TUN
  later = (fn, ms) => { const timer = setTimeout(fn, ms); if (timer.unref) timer.unref(); return timer; }, // the quick follow-up ticks of a starting proxy
} = {}) {
  const home = path.join(dir, FILES.home);
  const configPath = path.join(home, FILES.config);
  const pidPath = path.join(dir, FILES.pid);
  const state = {
    phoneSeenAt: null, // the last poll of a phone whose VPN is on
    run: null, // { child, pid, port, secret, sha, startedAt, ready, exited, output: [] }
    restartPauseMs: LIMITS.restartFirstMs,
    restartAt: 0,
    error: null, // { message, at }: why the twin is not running (its last end, a bad profile)
    groups: [], // testedGroups of the profile the twin runs
    lastTested: new Map(), // group -> ms
    current: {}, // group -> proxy (what the twin chose after its last test)
    alive: {}, // group -> [proxy] (the proxies that answered the last test)
    testedAt: null,
    sent: null, // { groups, at }: the choice last pushed
    busy: false,
    interval: null,
    warmUntil: 0, // a warm run lasts until then
    warmSha: null, // the profile of the last warm run, and when it started
    warmAt: 0,
    fileCache: new Map(), // path -> { stamp, sha256 }
    filesSig: null, // the list last told to the phones (names and hashes), and when
    filesSentAt: 0,
    proxyError: null, // { code, at }: why the engine proxy is not ready (PROXY_START_FAILED, PROXY_PORT_BUSY)
    proxyState: null, // the state last seen, with its time (the status's `since`)
    proxySince: null,
    proxyApplied: null, // the port the engine's traffic goes through now, or null
    proxyWasOn: false, // the switch as the last look saw it (a new switch clears an old error)
    proxyMisses: 0,
    stopping: null, // the run that was told to stop, until it has ended
    systemError: null, // SYSTEM_PROXY_FAILED and the like: why the system proxy mode is not applied (cleared by the next request)
    physical: null, // the last real interface seen: a twin next to a TUN binds its connections to it
  };

  const outputLine = text => String(text).replace(/\s+/g, ' ').trim().slice(0, LIMITS.outputChars);
  const lastOutput = run => (run && run.output.length ? run.output[run.output.length - 1] : '');

  const servesNow = () => { try { return Boolean(servesApps()); } catch { return false; } };
  const enabledNow = () => { try { return Boolean(enabled()); } catch { return false; } };
  const profileNow = () => { try { return profile() || null; } catch { return null; } };
  const ownerNow = () => { try { return owner(); } catch { return null; } };
  // The mode of the engine proxy; a mode this engine cannot run counts as 'process'.
  const modeNow = () => {
    const mode = proxySetting.read().mode || 'process';
    if (mode === 'system') return systemProxy && systemProxy.supported() ? 'system' : 'process';
    if (mode === 'tun') return tun && tun.supported() ? 'tun' : 'process';
    return 'process';
  };

  // ---- The phone ----
  // A poll of a phone whose VPN is on (at its start and at its end): the twin starts (or keeps running).
  function phoneVpn() {
    state.phoneSeenAt = now();
    if (!state.run && !state.busy) kick(() => { tick().catch(() => {}); });
  }
  const phoneOn = () => state.phoneSeenAt !== null && now() - state.phoneSeenAt < LIMITS.phoneOnMs;
  const phoneWanted = () => state.phoneSeenAt !== null && now() - state.phoneSeenAt < LIMITS.stopAfterMs;

  // ---- The twin process ----
  function writePid(pid) {
    try { fs.writeFileSync(pidPath, `${JSON.stringify({ pid, binary: binary.path })}\n`, { mode: 0o600 }); } catch { /* the next start still checks the command */ }
  }
  function removeFiles() {
    fs.rmSync(configPath, { force: true });
    fs.rmSync(pidPath, { force: true });
  }

  // The exact command line of a twin this core starts with the program at [programPath] (the order of startTwin's spawn).
  const twinCommand = programPath => [programPath, '-d', home, '-f', configPath].join(' ');
  // A program of ours: a file `mihomo-<version>` directly in this core's folder (an earlier version counts too: it may have run before an update).
  const ourProgram = file => typeof file === 'string' && path.dirname(file) === path.resolve(dir) && /^mihomo-[0-9]{1,4}(\.[0-9]{1,4}){2}$/.test(path.basename(file));

  // A twin of an earlier process of this server (it was killed without its exit handler): killed only when all hold: its pid comes from OUR pid file,
  // the program the file names is ours (in this core's folder), and the process's command line is exactly that program with OUR `-d` folder and
  // config. Never by the name "mihomo": another mihomo on the computer (a proxy app of the person) is never touched, even when a stale pid file
  // holds its pid. Our files are removed either way.
  function cleanStray() {
    let info = null;
    try { info = JSON.parse(fs.readFileSync(pidPath, 'utf8')); } catch { info = null; }
    if (info && Number.isInteger(info.pid) && info.pid > 1 && info.pid !== process.pid && ourProgram(info.binary)) {
      const command = commandOfPid(info.pid);
      if (command && command === twinCommand(info.binary)) {
        try { kill(info.pid, 'SIGKILL'); log.warn('VPN core: stopped a twin left by an earlier run'); } catch { /* gone already */ }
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

  async function startTwin(withProxy = false) {
    const copy = profileNow();
    if (!copy || !copy.text) return;
    let groups;
    let text;
    const secret = crypto.randomBytes(32).toString('hex');
    const port = await freePort();
    let proxyPort = null;
    if (withProxy) {
      proxyPort = await chooseProxyPort(port);
      if (proxyPort === null) {
        state.proxyError = { code: 'PROXY_PORT_BUSY', at: now() };
        scheduleRestart();
        return;
      }
    }
    try {
      groups = testedGroups(readProfile(copy.text));
      const tunMode = modeNow() === 'tun';
      if (tunMode) { try { state.physical = physicalInterface() || state.physical; } catch { /* the last one stays */ } }
      text = twinConfig(copy.text, { port, secret, ...(proxyPort ? { proxyPort } : {}), ...(tunMode && state.physical ? { interfaceName: state.physical } : {}) });
    } catch (error) {
      state.error = { message: error.message || 'The profile could not be read', at: now() };
      state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
      state.restartAt = now() + LIMITS.restartMaxMs;
      return;
    }
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.writeFileSync(configPath, '', { mode: 0o600 });
    fs.chmodSync(configPath, 0o600);
    fs.writeFileSync(configPath, text, { mode: 0o600 });
    const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: home };
    for (const name of ['SSL_CERT_FILE', 'SSL_CERT_DIR']) if (process.env[name]) env[name] = process.env[name];
    let child;
    try {
      child = spawn(binary.path, ['-d', home, '-f', configPath], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      fs.rmSync(configPath, { force: true });
      state.error = { message: 'The core could not be started', at: now() };
      state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
      scheduleRestart();
      return;
    }
    const run = { child, pid: child.pid, port, proxyPort, tunMode: modeNow() === 'tun', proxyReady: false, secret, sha: contentOf(copy), startedAt: now(), ready: false, exited: false, output: [] };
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
      if (state.stopping === run) state.stopping = null;
      if (state.run !== run && proxySetting.read().enabled) kick(() => { tick().catch(() => {}); }); // a start that waited for this one to end
      if (state.run === run) {
        if (run.proxyPort) state.proxyError = { code: busyIn(run) ? 'PROXY_PORT_BUSY' : 'PROXY_START_FAILED', at: now() };
        state.run = null;
        fs.rmSync(configPath, { force: true });
        fs.rmSync(pidPath, { force: true });
        state.error = { message: `The core stopped (code ${code === null ? 'signal' : code})${lastOutput(run) ? `: ${lastOutput(run)}` : ''}`, at: now() };
        if (now() - run.startedAt >= LIMITS.stableMs) state.restartPauseMs = LIMITS.restartFirstMs;
        scheduleRestart();
        syncProxy();
      }
    });
    state.run = run;
    state.proxyError = null; // a new start is `starting` again; its own failure sets the error again
    state.groups = groups;
    state.lastTested = new Map();
    if (run.pid) writePid(run.pid);
    if (proxyPort) followUp(run);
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

  // Stops the twin (SIGTERM, then SIGKILL after 3 s) and removes its config.
  function stopTwin() {
    const run = state.run;
    state.run = null;
    fs.rmSync(configPath, { force: true });
    fs.rmSync(pidPath, { force: true });
    if (!run || run.exited) { syncProxy(); return; }
    state.stopping = run;
    try { run.child.kill('SIGTERM'); } catch { /* gone */ }
    const timer = setTimeout(() => { if (!run.exited) { try { run.child.kill('SIGKILL'); } catch { /* gone */ } } }, 3000);
    if (timer.unref) timer.unref();
    syncProxy();
  }

  // The server is exiting: no waiting is possible, the twin is killed at once.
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
    if (run.ready && run.proxyPort && !run.proxyReady) {
      if (busyIn(run)) {
        // The port was taken between the look and the start: another one is chosen at the next start.
        state.proxyError = { code: 'PROXY_PORT_BUSY', at: now() };
        proxySetting.write({ port: null });
        stopTwin();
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
    if (run.ready && (!run.proxyPort || run.proxyReady)) return true;
    if (now() - run.startedAt > LIMITS.readyMs) {
      state.error = { message: `The core did not answer${lastOutput(run) ? `: ${lastOutput(run)}` : ''}`, at: now() };
      if (run.proxyPort) state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
      stopTwin();
      scheduleRestart();
    }
    return false;
  }

  // ---- Node tests ----
  // Tests one group through the twin's controller and reads what mihomo chose. The delay test also clears a pinned choice (mihomo does that for a url-test
  // and a fallback group), so `now` is mihomo's own choice after the test.
  async function testGroup(run, group) {
    const delay = await controller(run, 'GET', `/group/${enc(group.name)}/delay?url=${enc(group.url)}&timeout=${group.timeout}`, { timeoutMs: group.timeout + 5000 });
    if (!delay) return false;
    const alive = delay.status === 200 && delay.json && typeof delay.json === 'object' ? Object.keys(delay.json) : [];
    const info = await controller(run, 'GET', `/proxies/${enc(group.name)}`, { timeoutMs: 5000 });
    if (!info || info.status !== 200 || !info.json || typeof info.json.now !== 'string') return false;
    state.current[group.name] = info.json.now;
    state.alive[group.name] = alive;
    return true;
  }

  async function testRound(run) {
    let tested = false;
    for (const group of state.groups) {
      if (state.run !== run || !phoneOn()) return;
      const last = state.lastTested.get(group.name);
      if (last !== undefined && now() - last < group.interval * 1000) continue;
      state.lastTested.set(group.name, now());
      if (await testGroup(run, group)) tested = true;
    }
    if (!tested) return;
    state.testedAt = now();
    // Groups that left the profile are no longer pushed.
    const names = new Set(state.groups.map(group => group.name));
    for (const name of Object.keys(state.current)) if (!names.has(name)) { delete state.current[name]; delete state.alive[name]; }
    push();
  }

  function push() {
    const decision = decidePush({ current: state.current, sent: state.sent, alive: state.alive, now: now() });
    if (!decision.push) return decision;
    const at = now();
    const groups = { ...state.current };
    state.sent = { groups, at };
    const data = { groups, at: new Date(at).toISOString() };
    const fits = Buffer.byteLength(JSON.stringify(data), 'utf8') <= LIMITS.dataMaxBytes;
    const name = ownerNow();
    if (name) {
      try { emit('vpn-nodes', { owner: name, ...(fits ? { data } : {}) }); } catch (error) { log.warn(`VPN core: ${error && error.message}`); }
    }
    return decision;
  }

  // ---- The tick: every decision, one at a time ----
  async function tick() {
    if (state.busy) return;
    state.busy = true;
    try { await step(); } finally { state.busy = false; settleModes(syncProxy()); }
  }

  // A warm run: after a profile change and once a day, the twin runs for LIMITS.warmMs without a phone, so the provider files and geo databases are
  // fresh when a phone asks; only while a phone's VPN was seen within LIMITS.warmPhoneMs (an engine without a phone downloads nothing).
  function warmWanted(copy) {
    if (now() < state.warmUntil) return true;
    if (state.phoneSeenAt === null || now() - state.phoneSeenAt >= LIMITS.warmPhoneMs) return false;
    if (state.warmSha === contentOf(copy) && now() - state.warmAt < LIMITS.warmEveryMs) return false;
    state.warmSha = contentOf(copy);
    state.warmAt = now();
    state.warmUntil = now() + LIMITS.warmMs;
    return true;
  }

  // The provider files and geo databases in the twin's folder (services/vpn-core-files.js), for the routes vpn-files and vpn-file.
  function files() {
    if (!testing()) return []; // the switch off: the phone downloads everything itself
    const copy = profileNow();
    if (!copy || !copy.text) return [];
    let doc;
    try { doc = readProfile(copy.text); } catch { return []; }
    return listFiles({ home, doc, cache: state.fileCache });
  }

  // Tells the phones (the event vpn-files, no data) when the list changed, at most every LIMITS.filesGapMs; the first look only remembers it.
  function checkFiles() {
    const list = files();
    const sig = list.map(file => `${file.name}:${file.sha256}`).sort().join('|');
    if (state.filesSig === null) { state.filesSig = sig; return; }
    if (sig === state.filesSig || now() - state.filesSentAt < LIMITS.filesGapMs) return;
    state.filesSig = sig;
    state.filesSentAt = now();
    const who = ownerNow();
    if (who) { try { emit('vpn-files', { owner: who }); } catch (error) { log.warn(`VPN core: ${error && error.message}`); } }
  }

  async function step() {
    const copy = profileNow();
    const capable = Boolean(servesNow() && binary.supported && copy && copy.text);
    const twinOn = capable && enabledNow();
    const proxyOn = capable && proxySetting.read().enabled === true;
    if (otherProxy) { try { otherProxy.refresh().catch(() => {}); } catch { /* the look is optional */ } }
    // A run for a phone counts as a warm run of its profile (its downloads are fresh).
    if (twinOn && phoneWanted() && state.run && state.run.ready) { state.warmSha = contentOf(copy); state.warmAt = now(); }
    if (!(twinOn && (phoneWanted() || warmWanted(copy))) && !proxyOn) {
      if (state.run) stopTwin();
      return;
    }
    if (!state.run) {
      if (now() < state.restartAt) return;
      // A start with a port of its own waits for the run that was told to stop: it may still hold the port.
      if (proxyOn && state.stopping && !state.stopping.exited) return;
      // The program first: downloaded on demand (its status says how far), checked once per process.
      if (!(await binary.ready())) {
        const download = binary.ensure();
        if (proxyOn && download && typeof download.then === 'function') download.then(() => kick(() => { tick().catch(() => {}); }), () => {});
        return;
      }
      await startTwin(proxyOn);
      return;
    }
    const run = state.run;
    if (run.sha !== contentOf(copy)) { // a profile with other proxies, groups or rules: the twin starts again with it (a changed comment or `dns` does not restart it)
      stopTwin();
      state.restartAt = 0;
      return;
    }
    if (Boolean(run.proxyPort) !== proxyOn) { // the switch changed: the core starts again with or without the proxy port
      stopTwin();
      state.restartAt = 0;
      kick(() => { tick().catch(() => {}); });
      return;
    }
    if (run.proxyPort && run.tunMode !== (modeNow() === 'tun')) { // next to a TUN the twin binds to the real interface; the other way round it does not
      stopTwin();
      state.restartAt = 0;
      kick(() => { tick().catch(() => {}); });
      return;
    }
    if ((!run.ready || (run.proxyPort && !run.proxyReady)) && !(await waitReady(run))) return;
    if (run.proxyPort) await watchProxy(run);
    if (state.run !== run) return;
    if (phoneOn() && twinOn) await testRound(run);
    checkFiles();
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
    stopTwin();
    scheduleRestart();
  }

  // ---- The engine proxy ----
  // The state of the proxy as the page sees it, from what is known now ("States" in docs/design/vpn-engine-core.md).
  function proxyView() {
    const setting = proxySetting.read();
    const copy = profileNow();
    const profile = Boolean(copy && copy.text);
    const available = Boolean(servesNow() && binary.supported);
    if (setting.enabled !== state.proxyWasOn) { state.proxyWasOn = setting.enabled; state.proxyError = null; state.proxyMisses = 0; }
    let view = 'off';
    let error = null;
    const run = state.run;
    if (!available) { view = 'unsupported'; if (setting.enabled) error = 'PROXY_UNSUPPORTED'; }
    else if (!setting.enabled) view = 'off';
    else if (!profile) view = 'no_profile';
    else if (run && run.proxyPort && run.ready && run.proxyReady) view = 'ready';
    else {
      const download = binary.status();
      if (!run && (download.state === 'failed' || (download.state === 'missing' && binary.canDownload === false))) { view = 'failed'; error = 'PROXY_DOWNLOAD_FAILED'; }
      else if (state.proxyError) { view = 'failed'; error = state.proxyError.code; }
      else view = 'starting';
    }
    return { state: view, error, port: run && run.proxyPort ? run.proxyPort : setting.port, enabled: setting.enabled, available, profile };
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
    if (tun) tun.sync({ wanted: view.enabled && mode === 'tun' && view.profile && view.available, canStart: on, profile: profileNow() });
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
    return {
      available: view.available,
      enabled: view.enabled,
      state: view.state,
      port: view.port,
      error: view.error,
      since: state.proxySince === null ? null : new Date(state.proxySince).toISOString(),
      profile: view.profile,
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
  function setProxy({ enabled: on, mode, force = false }) {
    if (on !== undefined && typeof on !== 'boolean') throw Object.assign(new Error('proxy_enabled must be true or false'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
    if (mode !== undefined && !MODES.includes(mode)) throw Object.assign(new Error('proxy_mode must be process, system or tun'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
    if (typeof force !== 'boolean') throw Object.assign(new Error('force must be true or false'), { code: 'VPN_PROXY_INVALID', statusCode: 400 });
    const before = proxySetting.read();
    const next = { enabled: on === undefined ? before.enabled : on, mode: mode === undefined ? before.mode : mode };
    if (next.enabled && !(servesNow() && binary.supported)) throw refuse('VPN_PROXY_UNAVAILABLE', 'This engine cannot run the proxy');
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
    stopTwin();
  }

  // ---- What the app reads ----
  // Whether the engine tests the nodes for the phone now: the switch on, this engine serves the apps, mihomo exists for its system, a profile exists.
  const testing = () => Boolean(servesNow() && enabledNow() && binary.supported && (profileNow() || {}).text);

  // GET /api/android-app/vpn-nodes: { enabled, testing, groups, at, tested_ago_s }. `at`: when the choice in `groups` was made (ISO), null before the first.
  function nodes() {
    return {
      enabled: enabledNow(),
      testing: testing(),
      groups: { ...state.current },
      at: state.testedAt === null ? null : new Date(state.testedAt).toISOString(),
      tested_ago_s: state.testedAt === null ? null : Math.max(0, Math.round((now() - state.testedAt) / 1000)),
    };
  }

  // The part of a poll's answer for a phone whose VPN is on: whether the engine tests, and how long ago it last did (the app's staleness rule).
  function pollInfo() {
    return { testing: testing(), tested_ago_s: state.testedAt === null ? null : Math.max(0, Math.round((now() - state.testedAt) / 1000)) };
  }

  // GET /api/android-app/vpn-engine-core: the status lines of the VPN screen.
  function status() {
    const core = binary.status();
    let twin = 'off';
    if (state.run) twin = state.run.ready ? 'running' : 'starting';
    return {
      enabled: enabledNow(),
      serves_apps: servesNow(),
      supported: binary.supported,
      has_profile: Boolean((profileNow() || {}).text),
      core,
      twin,
      phone_vpn_on: phoneOn(),
      error: state.error ? state.error.message : null,
      nodes: nodes(),
      files: files().length,
      host_proxy: (() => { try { return hostProxy() || null; } catch { return null; } })(),
      proxy: proxyStatus(),
    };
  }

  // One file of the list by its name, with its full path; null for any other name.
  const file = name => (typeof name === 'string' && name ? fileOf({ home, files: files(), name }) : null);

  return { start, stop, shutdownSync, tick, setProxyEnabled, setProxyMode, setProxy, proxyStatus, phoneVpn, nodes, pollInfo, status, testing, decidePush, files, file, get state() { return state; }, paths: { home, configPath, pidPath } };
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
  const { createHostProxyCheck } = require('./vpn-core-host');
  const engineProxy = require('../lib/engine-proxy');
  const proxy = engineProxy.sharedEngineProxy();
  shared = createVpnCore({
    dir,
    binary,
    // The engine proxy (lib/engine-proxy.js): its switch is a device setting; a test process never changes its own traffic or looks at this computer.
    proxySetting: createProxySetting({ db: require('../db') }),
    engineProxy: dataHome.runningTests() ? null : proxy,
    otherProxy: dataHome.runningTests() ? null : engineProxy.createOtherProxy({ engine: proxy }),
    // Read-only and cached for 10 minutes; a test process does not look at its computer.
    hostProxy: dataHome.runningTests() ? () => null : createHostProxyCheck({ ownPrograms: () => [binary.path] }),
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
    profile: () => vpn().cachedProfile(vpn().owner()),
    owner: () => vpn().owner(),
    enabled: () => vpn().engineCoreEnabled(vpn().owner()),
    servesApps: () => !require('../middleware/phone-apps-main-only').appsMain(),
    emit: (topic, options) => require('./engine-events').emit(topic, options),
  });
  return shared;
}
const setSharedVpnCore = value => { shared = value; };

module.exports = { createVpnCore, sharedVpnCore, setSharedVpnCore, decidePush, controllerCall, LIMITS, FILES };
