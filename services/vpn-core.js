'use strict';
// The VPN core on the main engine ("Lifecycle" and "Node tests" in docs/design/vpn-engine-core.md): a twin of the phone's mihomo core (same profile,
// no tunnel, no inbound) that runs as a child process of this server all the time, tests every node of the profile one by one with real proxy requests
// (a full round a minute), chooses the node of each url-test and fallback group from those results itself (stable nodes first, a smoothed delay, a
// limit on moves: `chooseGroupNode`; mihomo's own `now` is not read) and tells the phone the choices and the nodes that do not work (the event
// `vpn-nodes`), so the phone's core does not probe the nodes on a timer.
//
// When it runs: only on the engine that serves the phone apps (middleware/phone-apps-main-only.js appsMain() is null), only while the switch is on (the
// `engine_core` field of the vpn setting, services/vpn.js), only with a profile and a program for this system (services/vpn-core-binary.js). It does not
// wait for a phone: it runs whenever those hold. A phone's poll with `vpn=1` (routes/android-notices.js) is only noted (the status `phone_vpn_on`) and
// asks for a tick at once. The program is downloaded only once a phone's VPN was seen, so an engine without a phone never fetches it.
//
// The twin: `mihomo -d <home> -f <home>/twin.yaml` (services/vpn-core-config.js), a clean environment, output kept in memory (the last lines, for the
// status) and never written to the server's log; the config holds node credentials, so it is 0600 and removed when the twin stops. A twin that dies
// is started again after a growing pause; the server's exit kills it (shutdownSync); a twin left by an earlier process (its pid file, checked against
// the process's command) is killed at start.
//
// The engine proxy ("The engine proxy" in docs/design/vpn-engine-proxy.md): while its switch is on (system_state `vpn_engine_proxy_v1`) the same process
// also has a `mixed-port` on 127.0.0.1, so it runs whenever the switch is on OR the twin is wanted. A switch that changes while it runs restarts it with
// the other config. Once the core answers and the port accepts a connection the state is `ready`, and then (and only then) the engine's own requests and
// its children go through the proxy (lib/engine-proxy.js); any other state puts everything back. The status field `proxy` is the page's contract.
//
// Which profile the one core runs ("The chosen subscription" in docs/design/vpn-engine-proxy.md): the engine proxy of this engine may use another subscription of the
// shared list than the default (the setting's `subscription`). There is ONE core process at a time. While the proxy is on with a subscription other than the default, the
// core runs that profile for the proxy alone (its own folder `home-proxy`) and the phone's twin duties (node tests, the files the phone mirrors, the pushes) are paused:
// the phone then tests by itself, as when the switch is off. Otherwise (the proxy off or on with the default) it runs the default profile as before. The proxy and the
// phone's profile are never mixed in one process. "The phone's profile" is the subscription the person's phones use (`phoneSubscription`, "Several
// subscriptions" in docs/design/android-vpn.md): when it changes, what this process knows of the old one (node states, choices, the files) is dropped.
//
// The push (`decidePush`, `decideNodePush`, "Node tests" in docs/design/vpn-engine-core.md): a test round never wakes the phone by itself. Urgent, at once (one push per
// PUSH_DEBOUNCE_MS at most): the node sent before in a group is dead now, or a node the phones said they use (`vpn-in-use`) became dead. Everything else (an unused
// node dying, a recovery, a group moving) waits and goes out with the next push or, when something is still unsent, one push per PUSH_GAP_MS (30 minutes).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { twinConfig, readProfile, testedGroups } = require('./vpn-core-config');
const { listFiles, fileOf, GEO_FILES } = require('./vpn-core-files');
const { memoryProxySetting, createProxySetting, DEFAULT_PORT: PROXY_DEFAULT_PORT, MODES, DEFAULT_SUBSCRIPTION, validSubscription } = require('./vpn-core-proxy-setting');

const LIMITS = Object.freeze({
  tickMs: 15_000,
  phoneOnMs: 10 * 60 * 1000, // a phone's VPN counts as on this long after its last poll (the status only)
  readyMs: 180_000, // the first start may download the geo databases before the controller answers
  readyPollMs: 500,
  restartFirstMs: 5_000,
  restartMaxMs: 10 * 60 * 1000,
  stableMs: 10 * 60 * 1000, // a twin that ran this long starts the next restart pause from the beginning again
  pushGapMs: 30 * 60 * 1000, // what is not urgent goes out at most this often
  inUseMs: 10 * 60 * 1000, // a phone's list of the nodes it uses counts this long after it was sent
  inUseMaxNames: 64,
  inUseMaxChars: 200,
  forceGapMs: 30_000, // a forced round (the phone's "test now") at most this often per engine
  testNowWaitMs: 20_000, // the answer of a forced round waits this long
  pushCountMs: 24 * 60 * 60 * 1000, // the window of the counters pushes_24h and urgent_24h
  pushDebounceMs: 5000, // at most one push of the event vpn-nodes in this time; changes inside it go out together
  nodeRoundMs: 60_000, // every node is tested this often
  nodeRetryMs: 10_000, // a node that failed is tested again after this
  nodeFailsToDie: 2, // failed tests in a row that make a node dead
  nodeOksToLive: 3, // good tests in a row that make a dead node alive again
  nodeParallel: 8, // node tests at the same time
  nodeTimeoutMs: 5000,
  stableWindowMs: 60 * 60 * 1000, // the window of the state changes that count against a node
  stableOkRounds: 5, // good tests in a row before a node counts as stable
  stableMaxDeaths: 1, // alive-to-dead changes in the window that a stable node may have
  tierWindowMs: 6 * 60 * 60 * 1000, // the deaths of the last 6 hours rank the stable nodes: tier 0 none, tier 1 one, tier 2 more
  smoothTests: 5, // the delay of a node is the median of its last good delays
  fasterMinMs: 50, // a faster node must beat the current one by at least max(the group's tolerance, this)
  fasterMinRatio: 0.3, // and by at least this share of the current delay
  fasterGapMs: 30 * 60 * 1000, // a group moves because another node is faster at most this often
  returnStableMs: 10 * 60 * 1000, // a fallback group goes back to an earlier member after it was stable this long
  nodeTestUrl: 'https://www.gstatic.com/generate_204', // for a node that is in no url-test or fallback group
  filesGapMs: 10 * 60 * 1000, // the event vpn-files at most this often
  dataMaxBytes: 3500, // the event's data is at most 4 KB (services/android-notices.js); larger choices are fetched by the app
  proxyReadyMisses: 3, // ticks in a row in which a ready proxy's port does not accept a connection before the core is started again
  outputLines: 20,
  outputChars: 300,
});

// `home`: the folder of the core of the default subscription (the phone's twin, and the proxy while it uses the default); `proxyHome`: the folder of a core that runs
// another subscription for the engine proxy alone, so its provider files and geo databases never mix with the files the phone mirrors.
const FILES = Object.freeze({ pid: 'twin.pid', config: 'twin.yaml', home: 'home', proxyHome: 'home-proxy' });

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

// ---- Which node a group chooses ("Node tests" in docs/design/vpn-engine-core.md) ----
// The engine chooses for every url-test and fallback group itself, from its own per-node results, so a node that just came back or flaps is not picked.
const medianOf = list => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

// What the log of one node's tests says now. `history`: { okRun (good tests in a row), delays (the last good ones), deaths ([ms] of alive-to-dead changes), changes ([ms] of every
// alive/dead change) } or undefined; `alive`: true, false or null (not known yet). `tier`: 0, 1 or 2 by the deaths of the last 6 hours (none, one, more); `stable`: alive, tested well LIMITS.stableOkRounds times in a row and at most
// LIMITS.stableMaxDeaths deaths in the window. `holdable`: alive (or not known) and not flapping: a current choice with one failure waiting for its retest is kept.
function stabilityOf(history, alive, now, limits = LIMITS) {
  const since = now - limits.stableWindowMs;
  const deaths = history ? history.deaths.filter(at => at > since).length : 0;
  const changes = history ? history.changes.filter(at => at > since).length : 0;
  const deaths6h = history ? history.deaths.filter(at => at > now - limits.tierWindowMs).length : 0;
  const holdable = alive !== false && deaths <= limits.stableMaxDeaths;
  const stable = alive === true && holdable && Boolean(history) && history.okRun >= limits.stableOkRounds;
  return { stable, holdable, deaths, changes, flapping: deaths > limits.stableMaxDeaths, tier: Math.min(2, deaths6h) };
}

// The choice of one group. `group`: { type: 'url-test' | 'fallback', tolerance (ms) }; `members`: [{ name, alive (true/false/null), stable, holdable, delay (smoothed ms),
// stableForMs, tier (0 best), special (DIRECT, REJECT ...) }] in the profile's order; `current`: the name chosen before or undefined; `fasterAt`: when this group last moved because
// another node was faster or steadier (ms) or undefined. Returns { choice, reason, fasterAt } with `reason` null when nothing moved, else 'dead' (the node before does not
// answer or left the group), 'unstable' (it flaps), 'faster' (url-test, within the same tier), 'steadier' (url-test, to a better tier: fewer deaths in 6 hours) or
// 'recovered' (fallback went back to an earlier member). A url-test group ranks its stable members by tier first, then by delay, and never moves to a worse tier for speed. With no usable member the current choice stays.
function chooseGroupNode({ group, members, current, now, fasterAt, limits = LIMITS }) {
  const keep = { choice: current, reason: null, fasterAt };
  const byName = new Map(members.map(member => [member.name, member]));
  const cur = current === undefined ? null : (byName.get(current) || null);
  const lost = current !== undefined && !cur; // the node left the group
  if (group.type === 'fallback') {
    const alive = members.filter(member => member.alive === true);
    const stable = alive.filter(member => member.stable);
    const first = stable[0] || alive[0];
    if (!first) return members.length && current === undefined ? { choice: members[0].name, reason: null, fasterAt } : keep;
    if (current === undefined) return { choice: first.name, reason: null, fasterAt };
    if (lost || cur.alive === false) return { choice: first.name, reason: 'dead', fasterAt };
    if (!cur.holdable) return first.name === cur.name ? keep : { choice: first.name, reason: 'unstable', fasterAt };
    const earlier = stable[0];
    if (earlier && earlier.name !== cur.name && members.indexOf(earlier) < members.indexOf(cur) && earlier.stableForMs >= limits.returnStableMs) return { choice: earlier.name, reason: 'recovered', fasterAt };
    return keep;
  }
  const real = members.filter(member => !member.special);
  const candidates = real.length ? real : members;
  const alive = candidates.filter(member => member.alive === true);
  const stable = alive.filter(member => member.stable);
  const bestTier = stable.length ? Math.min(...stable.map(member => member.tier || 0)) : 0;
  const pool = stable.length ? stable.filter(member => (member.tier || 0) === bestTier) : alive;
  if (!pool.length) return members.length && current === undefined ? { choice: candidates[0].name, reason: null, fasterAt } : keep;
  const lowest = list => list.reduce((best, member) => ((member.delay || Infinity) < (best.delay || Infinity) ? member : best), list[0]);
  let best = lowest(pool);
  if (current === undefined) return { choice: best.name, reason: null, fasterAt };
  if (lost || cur.alive === false) return { choice: best.name, reason: 'dead', fasterAt };
  if (!cur.holdable) return { choice: best.name, reason: 'unstable', fasterAt };
  const spaced = fasterAt === undefined || now - fasterAt >= limits.fasterGapMs;
  if (cur.stable && stable.length) {
    const curTier = cur.tier || 0;
    if (bestTier < curTier) return spaced ? { choice: best.name, reason: 'steadier', fasterAt: now } : keep; // a better tier needs no speed margin, but counts against the 30-minute limit
    // Speed: only among stable members of the current tier (never to a worse one).
    const same = stable.filter(member => (member.tier || 0) === curTier);
    best = lowest(same);
  }
  if (best.name === cur.name || cur.alive !== true || !(cur.delay > 0) || !(best.delay > 0)) return keep;
  const gain = cur.delay - best.delay;
  const need = Math.max(Number(group.tolerance) || 0, limits.fasterMinMs);
  if (gain >= need && gain >= cur.delay * limits.fasterMinRatio && spaced) return { choice: best.name, reason: 'faster', fasterAt: now };
  return keep;
}

// The kinds of the controller's `GET /proxies` that are not outbound nodes (groups and the built-in outbounds), and the names that are never tested.
const NOT_NODE_TYPES = new Set(['selector', 'urltest', 'fallback', 'loadbalance', 'relay', 'direct', 'reject', 'rejectdrop', 'pass', 'compatible', 'dns']);
const NOT_NODE_NAMES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL']);

// The nodes to test from the body of the controller's `GET /proxies` ({ proxies: { name: { type, all? } } }) and the tested groups of the profile
// ({ name, url }): [{ name, url }]. The address of a node is the `url` of the first url-test or fallback group that lists it, else the default one.
function nodesToTest(body, groups, defaultUrl = LIMITS.nodeTestUrl) {
  const proxies = body && typeof body === 'object' && body.proxies && typeof body.proxies === 'object' ? body.proxies : {};
  const urlOf = new Map(groups.map(group => [group.name, group.url]));
  const out = [];
  for (const [name, info] of Object.entries(proxies)) {
    if (!info || typeof info !== 'object' || NOT_NODE_NAMES.has(name)) continue;
    if (typeof info.type !== 'string' || NOT_NODE_TYPES.has(info.type.toLowerCase())) continue;
    out.push({ name, url: defaultUrl });
  }
  const byName = new Map(out.map(node => [node.name, node]));
  const seen = new Set();
  for (const [name, info] of Object.entries(proxies)) { // the profile's order of groups is the object's order
    if (!urlOf.has(name) || !info || !Array.isArray(info.all)) continue;
    for (const member of info.all) {
      const node = byName.get(member);
      if (node && !seen.has(member)) { seen.add(member); node.url = urlOf.get(name); }
    }
  }
  return out;
}

// What a test of one node changes ({ alive, delay, fails, oks, at, nextAt } or null before the first). `delay`: the milliseconds of a good answer, or null for a
// failure. A node that fails is tested again after nodeRetryMs; the second failure in a row makes it dead. A dead node needs nodeOksToLive good tests in a row
// to live again (`oks` counts them; a failure in between starts the count again); any other node is alive after one good test.
function nextNodeState(before, delay, now, limits = LIMITS) {
  if (delay) {
    if (before && before.alive === false) {
      const oks = (before.oks || 0) + 1;
      if (oks < limits.nodeOksToLive) return { alive: false, delay: 0, fails: before.fails, oks, at: now, nextAt: now + limits.nodeRoundMs };
    }
    return { alive: true, delay, fails: 0, oks: 0, at: now, nextAt: now + limits.nodeRoundMs };
  }
  const fails = (before ? before.fails : 0) + 1;
  if (fails >= limits.nodeFailsToDie || (before && before.alive === false)) return { alive: false, delay: 0, fails, oks: 0, at: now, nextAt: now + limits.nodeRoundMs };
  // The first failure: what was known stays (an unknown node stays unknown) until the second test.
  return { alive: before ? before.alive : null, delay: before ? before.delay : 0, fails, oks: 0, at: now, nextAt: now + limits.nodeRetryMs };
}

// Whether to push the event now. Urgent (`urgent: true`): the group rule's 'dead' (the node sent before is dead now) or a node of `inUse` (the names the phones
// use, or null when no phone told) or a node sent as a choice before that is dead now and was not in the dead list last sent. A choice that moved only because
// another node got faster is not urgent. Not urgent: the first push, and anything else that differs from
// what was sent (a group move, a dead node nobody uses, a recovery), at most once per `gapMs` since the last push. One push per `debounceMs` at most
// (`waitMs`: the time left, so the caller tries again then; the changes of the pause go out in that one push).
function decideNodePush({ current, sent, alive, dead, inUse = null, now, lastPushAt = null, gapMs = LIMITS.pushGapMs, debounceMs = LIMITS.pushDebounceMs }) {
  const group = decidePush({ current, sent, alive, now, gapMs });
  const sentDead = new Set((sent && sent.dead) || []);
  const nowDead = new Set(dead || []);
  const deadChanged = nowDead.size !== sentDead.size || [...nowDead].some(name => !sentDead.has(name));
  if (!group.push && !deadChanged) return group;
  // In use: what the phones said they use, and the nodes this engine sent as choices (the phone's groups are on them without any report).
  const used = new Set([...(inUse || []), ...Object.values((sent && sent.groups) || {})]);
  const usedDied = [...nowDead].some(name => used.has(name) && !sentDead.has(name));
  let result;
  if (group.push && group.reason === 'dead') result = { push: true, reason: 'dead', urgent: true };
  else if (usedDied) result = { push: true, reason: 'in use dead', urgent: true };
  else if (!sent) result = { push: true, reason: group.push ? group.reason : 'first', urgent: false };
  else if (now - sent.at >= gapMs) result = { push: true, reason: group.push ? group.reason : 'batch', urgent: false };
  else return { push: false, reason: 'too soon' };
  if (lastPushAt !== null && now - lastPushAt < debounceMs) return { push: false, reason: 'debounce', waitMs: debounceMs - (now - lastPushAt) };
  return result;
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
  phoneSubscription = () => DEFAULT_SUBSCRIPTION, // the id of the subscription the person's phones use: `profile` is its copy
  subscription = () => null, // (id) -> { id, name, copy: { text, sha256, content_key } | null, failed, proxies, groups } | null: an added subscription of the shared list (services/vpn.js subscriptionState)
  ensureProfile = () => {}, // (id): fetches an added subscription that was never tried (the timer takes over the retries)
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
  vpnLog = null, // services/vpn-log.js: { engine(kind, fields) }, "The VPN log" in docs/design/vpn-log.md (null: nothing is recorded)
} = {}) {
  const home = path.join(dir, FILES.home);
  const proxyHome = path.join(dir, FILES.proxyHome);
  const homeFor = id => (id === phoneId() ? home : proxyHome);
  const configIn = folder => path.join(folder, FILES.config);
  const configPath = configIn(home);
  const pidPath = path.join(dir, FILES.pid);
  const state = {
    phoneSeenAt: null, // the last poll of a phone whose VPN is on
    run: null, // { child, pid, port, secret, sha, startedAt, ready, exited, output: [] }
    restartPauseMs: LIMITS.restartFirstMs,
    restartAt: 0,
    error: null, // { message, at }: why the twin is not running (its last end, a bad profile)
    groups: [], // testedGroups of the profile the twin runs
    current: {}, // group -> proxy (what the engine chose after its last node round)
    alive: {}, // group -> [proxy] (the members that answer, by the node tests)
    nodes: new Map(), // node name -> { alive (null before it is known), delay, fails, at (ms), nextAt (ms) }: the one-by-one tests ("Node tests" in docs/design/vpn-engine-core.md)
    history: new Map(), // node name -> { okRun, delays, deaths, changes, stableSince }: what the stability rule reads (memory only)
    lookGroups: new Map(), // group name -> { all, now } of every group in the last look at the controller (the members of a group, nested groups too)
    fasterAt: new Map(), // group -> ms of its last move to a faster node
    stability: { stable: 0, flapping: 0 }, // the counts of the last evaluation
    nodeTargets: [], // [{ name, url }] the nodes of the last look at the controller
    nodeLookAt: null, // the last look at the controller's list of proxies
    nodeJob: null, // the node tests running now (a promise)
    nodesAt: null, // when the last node tests finished
    lastPushAt: null, // the last push of vpn-nodes, for the debounce
    pushTimer: null, // the follow-up push that waits for the debounce
    forcedLog: [], // [ms] the forced rounds of the last 24 hours (the phone's "test now")
    phoneFailLog: [], // [ms] the reports of a phone's dial failures that the engine's own test did not confirm (the node works from here)
    pushLog: [], // [{ at, urgent }] the pushes of the last 24 hours, for the counters of the status
    inUse: new Map(), // phone key -> { names, at }: the nodes each phone said it uses (memory only)
    testedAt: null, // the end of the last finished node round (the age the phone reads: tested_ago_s)
    sent: null, // { groups, dead, at }: the choice and the dead nodes last pushed
    busy: false,
    interval: null,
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
    heldLoggedAt: null, // the last `push-held` line of the VPN log (at most one per 5 minutes)
    twinWasOn: null, // whether the phone's duties were on at the last look (the log notes a change)
  };

  // The VPN log: never a reason for anything to fail.
  const note = (kind, fields) => { if (!vpnLog) return; try { vpnLog.engine(kind, fields); } catch { /* the log is optional */ } };

  const outputLine = text => String(text).replace(/\s+/g, ' ').trim().slice(0, LIMITS.outputChars);
  const lastOutput = run => (run && run.output.length ? run.output[run.output.length - 1] : '');

  const servesNow = () => { try { return Boolean(servesApps()); } catch { return false; } };
  const enabledNow = () => { try { return Boolean(enabled()); } catch { return false; } };
  const profileNow = () => { try { return profile() || null; } catch { return null; } };
  const subscriptionNow = id => { try { return subscription(id) || null; } catch { return null; } };
  const phoneId = () => { try { return phoneSubscription() || DEFAULT_SUBSCRIPTION; } catch { return DEFAULT_SUBSCRIPTION; } };
  // What is known of nodes and groups belongs to one subscription: dropped when the phones' subscription changes, so a choice or a dead node of one list is
  // never told for another one with the same names.
  let knownFor = null;
  function followPhone() {
    const id = phoneId();
    if (knownFor !== null && knownFor !== id) {
      // A core of the old or the new subscription in the wrong folder or with the old nodes stops now; the next tick starts the right one.
      if (state.run && (state.run.profileId === knownFor || state.run.profileId === id)) { stopTwin('profile'); state.restartAt = 0; }
      state.current = {}; state.alive = {}; state.groups = [];
      state.nodes.clear(); state.history.clear(); state.lookGroups.clear(); state.fasterAt.clear(); state.inUse.clear();
      state.stability = { stable: 0, flapping: 0 };
      state.nodeTargets = []; state.nodeLookAt = null; state.nodesAt = null; state.testedAt = null;
      state.sent = null; state.phoneFailLog = []; state.filesSig = null;
      if (state.pushTimer) { clearTimeout(state.pushTimer); state.pushTimer = null; }
    }
    knownFor = id;
    return id;
  }
  // Which subscription the files in the phone's folder are of (absent: the default).
  const homeMarker = path.join(home, 'subscription');
  const homeSubscription = () => { try { return fs.readFileSync(homeMarker, 'utf8').trim() || DEFAULT_SUBSCRIPTION; } catch { return DEFAULT_SUBSCRIPTION; } };
  // Before a core of another subscription uses the phone's folder: its provider files and cache go (the geo databases stay), so a provider of the same
  // path in the new profile never reads the old one's nodes.
  function prepareHome(id) {
    if (homeSubscription() === id) return;
    let names = [];
    try { names = fs.readdirSync(home); } catch { names = []; }
    for (const name of names) if (!GEO_FILES.includes(name)) fs.rmSync(path.join(home, name), { recursive: true, force: true });
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeMarker, `${id}\n`, { mode: 0o600 });
  }
  // What this engine's proxy wants of the shared list now, and what the one core runs for it: { id (the profile the core runs), copy, proxy (the proxy port is wanted),
  // twin (the phone's duties are on), chosen: { id, name, exists, copy, failed, proxies, groups } | null (null while the proxy is off) }.
  function plan() {
    const setting = proxySetting.read();
    const wantId = setting.subscription || DEFAULT_SUBSCRIPTION;
    const mine = phoneId();
    const phoneCopy = profileNow();
    const phone = Boolean(servesNow() && enabledNow() && binary.supported && phoneCopy && phoneCopy.text);
    let chosen;
    if (wantId === mine) {
      chosen = { id: wantId, name: wantId === DEFAULT_SUBSCRIPTION ? 'Default' : null, exists: true, copy: phoneCopy, failed: false, proxies: 0, groups: 0 };
      if (wantId !== DEFAULT_SUBSCRIPTION) { const found = subscriptionNow(wantId); if (found) chosen = { ...found, exists: true }; }
    } else {
      const found = subscriptionNow(wantId);
      chosen = found ? { ...found, exists: true } : { id: wantId, name: wantId === DEFAULT_SUBSCRIPTION ? 'Default' : null, exists: wantId === DEFAULT_SUBSCRIPTION, copy: null, failed: false, proxies: 0, groups: 0 };
    }
    const chosenCopy = setting.enabled && binary.supported && chosen.copy && chosen.copy.text ? chosen.copy : null;
    if (chosenCopy) return { id: wantId, copy: chosenCopy, proxy: true, twin: wantId === mine && phone, chosen, enabled: true };
    return { id: mine, copy: phoneCopy, proxy: false, twin: phone, chosen, enabled: setting.enabled };
  }
  // Whether the core runs another profile than the phone's for the proxy alone (the phone's twin duties are paused).
  const separate = () => { const p = plan(); return p.proxy && p.id !== phoneId(); };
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

  // ---- The twin process ----
  function writePid(pid, folder) {
    try { fs.writeFileSync(pidPath, `${JSON.stringify({ pid, binary: binary.path, ...(folder === home ? {} : { home: folder }) })}\n`, { mode: 0o600 }); } catch { /* the next start still checks the command */ }
  }
  function removeFiles() {
    fs.rmSync(configIn(home), { force: true });
    fs.rmSync(configIn(proxyHome), { force: true });
    fs.rmSync(pidPath, { force: true });
  }

  // The exact command line of a twin this core starts with the program at [programPath] in the folder [folder] (the order of startTwin's spawn).
  const twinCommand = (programPath, folder = home) => [programPath, '-d', folder, '-f', configIn(folder)].join(' ');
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
      const folder = [home, proxyHome].find(candidate => candidate === info.home) || home; // a pid file of an earlier version has no folder: the default one
      if (command && command === twinCommand(info.binary, folder)) {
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

  // Starts the core that `wanted` (a plan) describes: its profile, with the proxy port when the proxy is wanted.
  async function startTwin(wanted) {
    const copy = wanted.copy;
    const withProxy = wanted.proxy;
    const runHome = homeFor(wanted.id);
    const runConfig = configIn(runHome);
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
        if (run.proxyPort) state.proxyError = { code: busyIn(run) ? 'PROXY_PORT_BUSY' : 'PROXY_START_FAILED', at: now() };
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
    note('twin', { event: 'start', profile: String(contentOf(copy)).slice(0, 8), proxy: Boolean(proxyPort) });
    state.proxyError = null; // a new start is `starting` again; its own failure sets the error again
    state.groups = groups;
    state.nodeTargets = []; state.nodeLookAt = null; // the nodes are looked at again; what is known of them stays (a restart does not make dead nodes look alive)
    if (run.pid) writePid(run.pid, runHome);
    if (proxyPort) followUp(run);
  }

  // A quiet change of the profile (only the servers of proxies moved): the running core takes the new config in place (`PUT /configs?force=false`, as the phone's core does)
  // instead of a restart. The node states stay (they are keyed by name). Any failure: false, and the caller restarts the core. "Lifecycle" in docs/design/vpn-engine-core.md.
  async function reloadTwin(run, copy) {
    if (!run.ready || (run.proxyPort && !run.proxyReady) || run.exited) return false;
    let groups;
    try {
      groups = testedGroups(readProfile(copy.text));
      const text = twinConfig(copy.text, { port: run.port, secret: run.secret, ...(run.proxyPort ? { proxyPort: run.proxyPort } : {}), ...(run.tunMode && state.physical ? { interfaceName: state.physical } : {}) });
      fs.writeFileSync(run.configPath, text, { mode: 0o600 });
      const call = await controller(run, 'PUT', '/configs?force=false', { timeoutMs: 15_000, body: { path: run.configPath, payload: '' } });
      if (state.run !== run || run.exited) return true; // the core ended meanwhile: its exit handler restarts it
      if (!call || (call.status !== 204 && call.status !== 200)) throw new Error(`status ${call ? call.status : 'none'}`);
      run.sha = contentOf(copy);
      state.groups = groups;
      state.nodeTargets = []; state.nodeLookAt = null; // the nodes are looked at again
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

  // Stops the twin (SIGTERM, then SIGKILL after 3 s) and removes its config.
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
    if (run.ready && (!run.proxyPort || run.proxyReady)) return true;
    if (now() - run.startedAt > LIMITS.readyMs) {
      state.error = { message: `The core did not answer${lastOutput(run) ? `: ${lastOutput(run)}` : ''}`, at: now() };
      if (run.proxyPort) state.proxyError = { code: 'PROXY_START_FAILED', at: now() };
      stopTwin('not-ready');
      scheduleRestart();
    }
    return false;
  }

  // ---- Node tests ----
  // The engine chooses for the url-test and fallback groups itself ("Node tests" in docs/design/vpn-engine-core.md); mihomo's own `now` is not read, and the groups are
  // not tested on their own interval: every member that is a node is tested by the round below, and a nested group is followed through its own choice.
  const histOf = name => {
    let entry = state.history.get(name);
    if (!entry) { entry = { okRun: 0, delays: [], deaths: [], changes: [], stableSince: null }; state.history.set(name, entry); }
    return entry;
  };

  // What one test of a node adds to its history (the caller also keeps the node's state).
  function recordTest(name, before, next, delay) {
    const entry = histOf(name);
    if (delay) {
      entry.okRun += 1;
      entry.delays.push(delay);
      if (entry.delays.length > LIMITS.smoothTests) entry.delays.shift();
    } else entry.okRun = 0;
    const was = before ? before.alive : null;
    if (was !== null && next.alive !== null && next.alive !== was) {
      entry.changes.push(now());
      if (was === true) entry.deaths.push(now());
    }
    entry.changes = entry.changes.filter(at => at > now() - LIMITS.stableWindowMs);
    entry.deaths = entry.deaths.filter(at => at > now() - LIMITS.tierWindowMs); // 6 hours: the tiers; the 60-minute rule filters it again
  }

  // A member of a group as the choice rule sees it: a node by its tests, a nested group by what it chose, the built-in outbounds as alive but never stable (a last resort).
  function memberOf(name, depth = 0, seen = new Set()) {
    const node = state.nodes.get(name);
    if (node) {
      const entry = state.history.get(name);
      const stability = stabilityOf(entry, node.alive, now());
      const delay = entry && entry.delays.length ? medianOf(entry.delays) : node.delay;
      return { name, alive: node.alive, stable: stability.stable, holdable: stability.holdable, tier: stability.tier, delay, stableForMs: stability.stable && entry && entry.stableSince !== null ? now() - entry.stableSince : 0, special: false };
    }
    const nested = state.lookGroups.get(name);
    if (nested && depth < 8 && !seen.has(name)) {
      seen.add(name);
      const target = state.current[name] !== undefined ? state.current[name] : nested.now;
      if (typeof target === 'string' && target) return { ...memberOf(target, depth + 1, seen), name };
      return { name, alive: null, stable: false, holdable: true, tier: 2, delay: 0, stableForMs: 0, special: false };
    }
    const builtIn = NOT_NODE_NAMES.has(name) || name === 'DIRECT';
    if (builtIn) return { name, alive: true, stable: false, holdable: true, tier: 2, delay: 0, stableForMs: 0, special: true }; // always answers, but is a last resort: never counts as a stable node
    return { name, alive: null, stable: false, holdable: true, tier: 2, delay: 0, stableForMs: 0, special: false }; // a node not tested yet
  }

  // Chooses for every group from the node results; logs the moves. Returns the counts for the round's line.
  function chooseAll() {
    const t = now();
    let stable = 0;
    let flapping = 0;
    for (const [name, node] of state.nodes) {
      const entry = histOf(name);
      const stability = stabilityOf(entry, node.alive, t);
      entry.stableSince = stability.stable ? (entry.stableSince === null ? t : entry.stableSince) : null;
      if (stability.stable) stable += 1;
      if (stability.flapping) flapping += 1;
    }
    for (const group of state.groups) {
      const info = state.lookGroups.get(group.name);
      if (!info || !info.all.length) continue;
      const members = info.all.map(member => memberOf(member));
      const before = state.current[group.name];
      const result = chooseGroupNode({ group, members, current: before, now: t, fasterAt: state.fasterAt.get(group.name) });
      if (result.choice === undefined) continue;
      if (result.fasterAt !== undefined) state.fasterAt.set(group.name, result.fasterAt);
      state.current[group.name] = result.choice;
      state.alive[group.name] = members.filter(member => member.alive === true).map(member => member.name);
      if (before !== undefined && before !== result.choice) note('choice', { group: group.name, from: before, to: result.choice, reason: result.reason || 'dead' });
    }
    // Groups that left the profile are no longer pushed.
    const names = new Set(state.groups.map(group => group.name));
    for (const name of Object.keys(state.current)) if (!names.has(name)) { delete state.current[name]; delete state.alive[name]; state.fasterAt.delete(name); }
    state.stability = { stable, flapping };
    return state.stability;
  }

  // ---- The nodes, one by one ----
  const deadNames = () => [...state.nodes].filter(([, node]) => node.alive === false).map(([name]) => name).sort();

  // The log line of a node that became dead or alive (an unknown node that answers is not news).
  function noteNode(name, before, next) {
    const was = before ? before.alive : null;
    if (next.alive === was || next.alive === null || (next.alive === true && was === null)) return;
    note('node', { node: name, from: was === null ? 'unknown' : (was ? 'alive' : 'dead'), to: next.alive ? 'alive' : 'dead', ...(next.delay ? { delay: next.delay } : {}), fails: next.fails, oks: next.oks });
  }

  // One test of one node: its delay in ms, or null when it did not answer (or the controller did not).
  async function testNode(run, node) {
    const call = await controller(run, 'GET', `/proxies/${enc(node.name)}/delay?url=${enc(node.url)}&timeout=${LIMITS.nodeTimeoutMs}`, { timeoutMs: LIMITS.nodeTimeoutMs + 5000 });
    if (!call || call.status !== 200 || !call.json || typeof call.json !== 'object') return null;
    const delay = Number(call.json.delay);
    return Number.isFinite(delay) && delay > 0 ? Math.round(delay) : null;
  }

  // The nodes that are due now (all of them once a round), tested with at most nodeParallel at the same time; then the push when the dead nodes changed.
  async function runNodeTests(run) {
    state.nodeLookAt = now();
    const look = await controller(run, 'GET', '/proxies', { timeoutMs: 10_000 });
    if (!look || look.status !== 200 || state.run !== run) return;
    state.nodeTargets = nodesToTest(look.json, state.groups);
    state.lookGroups = new Map();
    for (const [name, info] of Object.entries(look.json && look.json.proxies && typeof look.json.proxies === 'object' ? look.json.proxies : {})) {
      if (info && typeof info === 'object' && Array.isArray(info.all)) state.lookGroups.set(name, { all: info.all.filter(member => typeof member === 'string'), now: typeof info.now === 'string' ? info.now : undefined });
    }
    const names = new Set(state.nodeTargets.map(node => node.name));
    for (const name of [...state.nodes.keys()]) if (!names.has(name)) { state.nodes.delete(name); state.history.delete(name); } // a node that left the profile
    const due = state.nodeTargets.filter(node => { const known = state.nodes.get(node.name); return !known || known.nextAt <= now(); });
    if (!due.length) return;
    let index = 0;
    const startedAt = now();
    const retests = due.filter(node => { const known = state.nodes.get(node.name); return known && known.fails > 0; }).length;
    const worker = async () => {
      while (index < due.length && state.run === run) {
        const node = due[index]; index += 1;
        const delay = await testNode(run, node);
        if (state.run !== run) return;
        const before = state.nodes.get(node.name);
        const next = nextNodeState(before, delay, now());
        state.nodes.set(node.name, next);
        recordTest(node.name, before, next, delay);
        noteNode(node.name, before, next);
        if (delay === null && next.alive !== false) later(() => { tick().catch(() => {}); }, LIMITS.nodeRetryMs); // the retry of a first failure comes at 10 s, not at the next tick
      }
    };
    await Promise.all(Array.from({ length: Math.min(LIMITS.nodeParallel, due.length) }, worker));
    if (state.run !== run) return;
    state.nodesAt = now();
    state.testedAt = state.nodesAt;
    const stability = chooseAll();
    note('round', { ms: now() - startedAt, ...nodeCounts(), retests, stability });
    push();
  }

  // Starts the node tests when some node is due and none run; does not wait for them (a round of many nodes takes most of a minute).
  function startNodeTests(run) {
    if (state.nodeJob) return;
    const due = state.nodeTargets.length ? state.nodeTargets.some(node => { const known = state.nodes.get(node.name); return !known || known.nextAt <= now(); }) : (state.nodeLookAt === null || now() - state.nodeLookAt >= LIMITS.nodeRoundMs); // no list yet: look at once, then every round
    if (!due) return;
    state.nodeJob = runNodeTests(run).catch(error => log.warn(`VPN core: ${error && error.message}`)).then(() => { state.nodeJob = null; });
  }

  // The nodes the phones use: the union of the lists sent in the last LIMITS.inUseMs, or null when no phone sent one (an older app: the sent group choices rule alone).
  function inUseNames() {
    const t = now();
    for (const [key, entry] of state.inUse) if (t - entry.at >= LIMITS.inUseMs) state.inUse.delete(key);
    if (!state.inUse.size) return null;
    return [...new Set([...state.inUse.values()].flatMap(entry => entry.names))];
  }

  // POST /api/android-app/vpn-in-use: one phone's list (replaces its earlier list). Returns false for a list that is not valid.
  function setInUse(key, names) {
    followPhone();
    if (!Array.isArray(names) || names.length > LIMITS.inUseMaxNames) return false;
    if (!names.every(name => typeof name === 'string' && name.length > 0 && name.length <= LIMITS.inUseMaxChars)) return false;
    const before = inUseNames() || [];
    state.inUse.set(String(key), { names: [...new Set(names)], at: now() });
    const after = inUseNames() || []; // also drops the lists that ran out
    const added = after.filter(name => !before.includes(name));
    const removed = before.filter(name => !after.includes(name));
    if (added.length || removed.length) note('in-use', { count: after.length, added: added.slice(0, 64), removed: removed.slice(0, 64) });
    return true;
  }

  // The counters of the status: the pushes of the last 24 hours and how many of them were urgent, and the phone reports the engine did not confirm.
  function pushCounts() {
    const t = now();
    state.pushLog = state.pushLog.filter(entry => t - entry.at < LIMITS.pushCountMs);
    state.phoneFailLog = state.phoneFailLog.filter(at => t - at < LIMITS.pushCountMs);
    state.forcedLog = state.forcedLog.filter(at => t - at < LIMITS.pushCountMs);
    return { pushes_24h: state.pushLog.length, urgent_24h: state.pushLog.filter(entry => entry.urgent).length, phone_failures_24h: state.phoneFailLog.length, forced_24h: state.forcedLog.length };
  }

  // POST /api/android-app/vpn-test-now: a full node round and the group tests at once ("The app can ask the engine to test now"). A round that runs is joined, not
  // started again; at most one forced round per LIMITS.forceGapMs (inside it the latest result is answered at once, `fresh: false`). Resolves the route's answer of
  // `nodes()` with `fresh: true` when the round ended, `{ running: true }` when it did not within LIMITS.testNowWaitMs (the result goes out by the usual push rules).
  async function testNow() {
    followPhone();
    const t = now();
    const run = state.run;
    if (!run || !run.ready || (state.forcedLog.length && t - state.forcedLog[state.forcedLog.length - 1] < LIMITS.forceGapMs)) {
      note('test-now', { fresh: false, ms: 0, joined: false });
      return { ...nodes(), fresh: false };
    }
    state.forcedLog.push(t);
    const joined = Boolean(state.nodeJob);
    if (!state.nodeJob) {
      for (const node of state.nodes.values()) node.nextAt = 0; // every node is due
      await tick();
      if (!state.nodeJob && state.run === run) startNodeTests(run);
    }
    const job = state.nodeJob || Promise.resolve();
    let timer = null;
    const timeout = new Promise(resolve => { timer = later(() => resolve(true), LIMITS.testNowWaitMs); });
    const timedOut = await Promise.race([job.then(() => false), timeout]);
    if (!timedOut && timer && typeof clearTimeout === 'function') { try { clearTimeout(timer); } catch { /* a fake timer */ } }
    note('test-now', { fresh: !timedOut, ms: now() - t, joined });
    return timedOut ? { running: true } : { ...nodes(), fresh: true };
  }

  // POST /api/android-app/vpn-node-failed: a phone's core could not dial through `name`. The engine tests that node at once, outside the round: a failure counts
  // as one failed test (two in a row make it dead, and the usual push follows); a good answer means the problem is the phone's network, which is only counted.
  // Resolves { known, alive }: `known` false for a node the engine does not test (or no running twin).
  async function nodeFailed(name) {
    followPhone();
    const run = state.run;
    const target = typeof name === 'string' ? state.nodeTargets.find(node => node.name === name) : null;
    if (!run || !run.ready || !target) { note('node-failed', { node: String(name).slice(0, 200), retest: 'error', ms: 0 }); return { known: false, alive: null }; }
    const startedAt = now();
    const delay = await testNode(run, target);
    if (state.run !== run) { note('node-failed', { node: name, retest: 'error', ms: now() - startedAt }); return { known: false, alive: null }; }
    const before = state.nodes.get(name);
    const next = nextNodeState(before, delay, now());
    state.nodes.set(name, next);
    recordTest(name, before, next, delay);
    noteNode(name, before, next);
    note('node-failed', { node: name, retest: delay === null ? 'dead' : 'alive', ms: now() - startedAt });
    if (delay === null && next.alive !== false) later(() => { tick().catch(() => {}); }, LIMITS.nodeRetryMs);
    if (delay !== null) state.phoneFailLog.push(now());
    chooseAll();
    push();
    return { known: true, alive: next.alive !== false };
  }

  function push() {
    const dead = deadNames();
    const decision = decideNodePush({ current: state.current, sent: state.sent, alive: state.alive, dead, inUse: inUseNames(), now: now(), lastPushAt: state.lastPushAt });
    if (!decision.push) {
      if ((decision.reason === 'too soon' || decision.reason === 'debounce') && (state.heldLoggedAt === null || now() - state.heldLoggedAt >= 5 * 60 * 1000)) {
        state.heldLoggedAt = now();
        note('push-held', { reason: decision.reason });
      }
      if (decision.waitMs && !state.pushTimer) state.pushTimer = later(() => { state.pushTimer = null; push(); }, decision.waitMs);
      return decision;
    }
    const at = now();
    const groups = { ...state.current };
    state.sent = { groups, dead, at };
    state.lastPushAt = at;
    state.pushLog.push({ at, urgent: decision.urgent === true });
    const data = { groups, dead, at: new Date(at).toISOString() };
    const bytes = Buffer.byteLength(JSON.stringify(data), 'utf8');
    const fits = bytes <= LIMITS.dataMaxBytes;
    note('push', { urgent: decision.urgent === true, reason: decision.reason, bytes, with_data: fits, dead_count: dead.length });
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

  // The provider files and geo databases in the twin's folder (services/vpn-core-files.js), for the routes vpn-files and vpn-file.
  function files() {
    followPhone();
    if (!testing() || homeSubscription() !== phoneId()) return []; // the switch off, or the folder still holds another subscription's files: the phone downloads everything itself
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
    followPhone();
    const wanted = plan();
    const copy = wanted.copy;
    const twinOn = wanted.twin;
    const proxyOn = wanted.proxy;
    // An added subscription that was never fetched on this engine: one fetch now (the timer retries a failure); the core starts when it has the profile.
    if (wanted.enabled && binary.supported && wanted.chosen.exists && !wanted.chosen.copy && !wanted.chosen.failed && wanted.chosen.id !== DEFAULT_SUBSCRIPTION) {
      const id = wanted.chosen.id;
      Promise.resolve().then(() => ensureProfile(id)).then(done => { if (done) kick(() => { tick().catch(() => {}); }); }, () => {});
    }
    if (otherProxy) { try { otherProxy.refresh().catch(() => {}); } catch { /* the look is optional */ } }
    if (state.twinWasOn !== twinOn) { if (state.twinWasOn !== null) note('twin', { event: 'switch', on: twinOn }); state.twinWasOn = twinOn; }
    if (!twinOn && !proxyOn) {
      if (state.run) stopTwin('off');
      return;
    }
    if (!state.run) {
      if (now() < state.restartAt) return;
      // A start with a port of its own waits for the run that was told to stop: it may still hold the port.
      if (proxyOn && state.stopping && !state.stopping.exited) return;
      // The program first: downloaded on demand (its status says how far), checked once per process.
      if (!(await binary.ready())) {
        // Only an engine that saw a phone's VPN (or whose proxy is on) fetches the program.
        const download = proxyOn || state.phoneSeenAt !== null ? binary.ensure() : null;
        if (proxyOn && download && typeof download.then === 'function') download.then(() => kick(() => { tick().catch(() => {}); }), () => {});
        return;
      }
      await startTwin(wanted);
      return;
    }
    const run = state.run;
    if (run.profileId === wanted.id && run.sha !== contentOf(copy) && copy.quiet === true && await reloadTwin(run, copy)) return; // a quiet change (only servers moved): in place
    if (run.profileId !== wanted.id || run.sha !== contentOf(copy)) { // another subscription, or a profile with other proxies, groups or rules: the twin starts again with it (a changed comment or `dns` does not restart it)
      note('twin', { event: 'profile', profile: String(contentOf(copy)).slice(0, 8) });
      stopTwin('profile');
      state.restartAt = 0;
      if (run.profileId !== wanted.id) kick(() => { tick().catch(() => {}); });
      return;
    }
    if (Boolean(run.proxyPort) !== proxyOn) { // the switch changed: the core starts again with or without the proxy port
      stopTwin('proxy-switch');
      state.restartAt = 0;
      kick(() => { tick().catch(() => {}); });
      return;
    }
    if (run.proxyPort && run.tunMode !== (modeNow() === 'tun')) { // next to a TUN the twin binds to the real interface; the other way round it does not
      stopTwin('tun-mode');
      state.restartAt = 0;
      kick(() => { tick().catch(() => {}); });
      return;
    }
    if ((!run.ready || (run.proxyPort && !run.proxyReady)) && !(await waitReady(run))) return;
    if (run.proxyPort) await watchProxy(run);
    if (state.run !== run) return;
    if (twinOn) startNodeTests(run);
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
    // The engine proxy runs on any engine that has a program for its system; the phone's duties are the main engine's ("The engine proxy" in docs/design/vpn-engine-proxy.md).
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
    else if (run && run.proxyPort && run.ready && run.proxyReady && run.profileId === wanted.id) view = 'ready';
    else {
      const download = binary.status();
      if (!run && (download.state === 'failed' || (download.state === 'missing' && binary.canDownload === false))) { view = 'failed'; error = 'PROXY_DOWNLOAD_FAILED'; }
      else if (state.proxyError) { view = 'failed'; error = state.proxyError.code; }
      else view = 'starting';
    }
    return { state: view, error, port: run && run.proxyPort ? run.proxyPort : setting.port, enabled: setting.enabled, available, profile, chosen, separate: wanted.proxy && wanted.id !== phoneId(), subscriptionId: setting.subscription || DEFAULT_SUBSCRIPTION };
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
    if (tun) { const p = plan(); tun.sync({ wanted: view.enabled && mode === 'tun' && view.profile && view.available, canStart: on, profile: p.proxy ? p.copy : profileNow() }); }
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
      // The subscription this engine's proxy uses (a short id and its name; null name: it was deleted) and the counts of its profile; `twin_paused`: the core runs it for the
      // proxy alone, so the phone's node tests and mirrored files are off meanwhile.
      subscription: { id: view.subscriptionId, name: view.chosen.name, proxies: counts.proxies, groups: counts.groups },
      twin_paused: view.separate,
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

  // ---- What the app reads ----
  // Whether the engine tests the nodes for the phone now: the switch on, this engine serves the apps, mihomo exists for its system, a profile exists.
  const testing = () => Boolean(servesNow() && enabledNow() && binary.supported && (profileNow() || {}).text && !separate());

  // The nodes whose state is known: { name: { alive, delay } } (a node with one failure so far and no earlier answer is not in it).
  function nodeStates() {
    const out = {};
    for (const [name, node] of [...state.nodes].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (node.alive !== null) out[name] = { alive: node.alive, delay: node.alive ? node.delay : 0 };
    return out;
  }
  const nodeCounts = () => {
    const states = Object.values(nodeStates());
    const alive = states.filter(node => node.alive).length;
    return { total: states.length, alive, dead: states.length - alive };
  };

  // How fresh the engine's results are, for the phone ("The hint" in docs/design/vpn-engine-core.md): `tested_ago_s`, the age of the last finished node round (null before the first);
  // `round_s`, how often a round runs; `twin_started_s`, how long ago the twin started (null with no twin), so the phone gives a restarting twin a few minutes.
  function freshness() {
    return {
      tested_ago_s: state.testedAt === null ? null : Math.max(0, Math.round((now() - state.testedAt) / 1000)),
      round_s: Math.round(LIMITS.nodeRoundMs / 1000),
      twin_started_s: state.run && Number.isFinite(state.run.startedAt) ? Math.max(0, Math.round((now() - state.run.startedAt) / 1000)) : null,
      // How long ago the first quiet change of the profile the phone has not taken yet (null: none), so the phone fetches it at a wake-up it has anyway when it is old.
      profile_quiet_s: (() => { const copy = profileNow(); return copy && Number.isFinite(copy.quiet_since) ? Math.max(0, Math.round((now() - copy.quiet_since) / 1000)) : null; })(),
    };
  }

  // GET /api/android-app/vpn-nodes: { enabled, testing, groups, at, tested_ago_s, nodes: { name: { alive, delay } }, nodes_at }. `at`: when the choice in `groups` was
  // made (ISO), null before the first; `nodes_at`: when the last node tests finished (ISO), null before the first.
  function nodes() {
    followPhone();
    return {
      enabled: enabledNow(),
      testing: testing(),
      groups: { ...state.current },
      at: state.testedAt === null ? null : new Date(state.testedAt).toISOString(),
      ...freshness(),
      nodes: nodeStates(),
      nodes_at: state.nodesAt === null ? null : new Date(state.nodesAt).toISOString(),
    };
  }

  // The part of a poll's answer for a phone whose VPN is on: whether the engine tests, and how long ago it last did (the app's staleness rule).
  function pollInfo() {
    followPhone();
    return { testing: testing(), ...freshness() };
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
      // The route's answer without the node list, with the counts; `at` is the time of the last finished node tests (the choice's time is `groups_at`).
      nodes: (() => {
        const { nodes: _list, nodes_at: roundAt, at: groupsAt, ...rest } = nodes();
        return { ...rest, groups_at: groupsAt, ...nodeCounts(), ...pushCounts(), at: roundAt };
      })(),
      files: files().length,
      host_proxy: (() => { try { return hostProxy() || null; } catch { return null; } })(),
      proxy: proxyStatus(),
    };
  }

  // One file of the list by its name, with its full path; null for any other name.
  const file = name => (typeof name === 'string' && name ? fileOf({ home, files: files(), name }) : null);

  return { start, stop, shutdownSync, tick, setProxyEnabled, setProxyMode, setProxy, proxyStatus, phoneVpn, nodes, setInUse, inUseNames, nodeFailed, testNow, pollInfo, status, testing, decidePush, decideNodePush, nodesIdle: () => state.nodeJob || Promise.resolve(), files, file, get state() { return state; }, paths: { home, configPath, pidPath } };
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
    profile: () => vpn().cachedProfile(vpn().owner(), vpn().appId(vpn().owner())),
    phoneSubscription: () => vpn().appId(vpn().owner()),
    subscription: id => vpn().subscriptionState(vpn().owner(), id),
    ensureProfile: id => vpn().ensureProfile(vpn().owner(), id),
    owner: () => vpn().owner(),
    enabled: () => vpn().engineCoreEnabled(vpn().owner()),
    servesApps: () => !require('../middleware/phone-apps-main-only').appsMain(),
    emit: (topic, options) => require('./engine-events').emit(topic, options),
    vpnLog: dataHome.runningTests() ? null : require('./vpn-log').sharedVpnLog(),
  });
  return shared;
}
const setSharedVpnCore = value => { shared = value; };

module.exports = { createVpnCore, sharedVpnCore, setSharedVpnCore, decidePush, decideNodePush, nodesToTest, nextNodeState, chooseGroupNode, stabilityOf, medianOf, controllerCall, LIMITS, FILES };
