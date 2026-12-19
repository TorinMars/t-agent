'use strict';
// The engine proxy: while the engine's mihomo core serves a proxy on 127.0.0.1 and answers ("The engine proxy" in docs/design/vpn-engine-proxy.md), the
// engine's own outgoing traffic goes through it. Three parts, all driven by `activate(port)` and `deactivate()`:
//   1. The environment of this process: HTTP(S)_PROXY, ALL_PROXY and NO_PROXY, so everything started afterwards inherits them (git, Claude Code, curl,
//      the shells of the terminals). The variables that are there (the person's own, or the ones the start-up look for a proxy app set) are replaced
//      while the proxy is ready and given back exactly afterwards. A shell startup file of the person that sets them runs later and wins inside that terminal.
//   2. Node's own requests, which ignore these variables: `http.request`/`get`, `https.request`/`get` and the global dispatcher of `fetch` are wrapped by
//      code that decides for each request. A public host goes through the proxy; loopback, private ranges, link-local, `.local`, single-label names,
//      the engine's own addresses and the hosts of the engine's linked engines never do (`shouldProxy`). The decision is made for every request from the
//      state of the moment, so a core that is not ready makes every request direct (fail open).
//   3. Nothing else is touched: a request with an `agent` of its own (the GitHub calls of lib/local-proxy.js) is not changed, and the wrappers are
//      removed again when the proxy is deactivated.
const net = require('node:net');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const localProxy = require('./local-proxy');

const NO_PROXY = localProxy.NO_PROXY;
const HOST = '127.0.0.1';
// Undici's fetch reads its dispatcher from here (Node 24; `.2` is the one of the npm package, which Node's fetch does not read).
const DISPATCHER = Symbol.for('undici.globalDispatcher.1');
const PROXY_NAMES = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'];

// ---- Which hosts go through the proxy ----
const ipv4Parts = host => {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every(part => /^(0|[1-9][0-9]{0,2})$/.test(part))) return null;
  const numbers = parts.map(Number);
  return numbers.every(number => number <= 255) ? numbers : null;
};

// Whether an IPv4 address is one that never goes to a proxy: this host, loopback, the private ranges, the shared address space of carrier-grade NAT
// (100.64/10: Tailscale and similar links between engines), link-local, multicast and broadcast.
function localIpv4([a, b]) {
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || a >= 224;
}

// The 16 bit groups of an IPv6 address (any valid text form), or null.
function ipv6Groups(host) {
  if (!net.isIPv6(host)) return null;
  let text = host.split('%')[0].toLowerCase();
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const v4 = ipv4Parts(tail[2]);
    if (!v4) return null;
    text = `${tail[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const [head, rest] = text.split('::');
  const first = head ? head.split(':') : [];
  const second = rest === undefined ? [] : (rest ? rest.split(':') : []);
  const fill = rest === undefined ? 0 : 8 - first.length - second.length;
  const groups = [...first, ...new Array(Math.max(0, fill)).fill('0'), ...second].map(group => parseInt(group, 16));
  return groups.length === 8 && groups.every(Number.isInteger) ? groups : null;
}

function localIpv6(groups) {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (groups.every(group => group === 0)) return true; // ::
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true; // ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return localIpv4([g6 >> 8, g6 & 255, g7 >> 8, g7 & 255]); // ::ffff:a.b.c.d
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  return (g0 & 0xff00) === 0xff00; // ff00::/8 multicast
}

const cleanHost = host => String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

// Whether a request to `host` goes through the proxy. Public host names and public IP addresses do. Never: loopback, the private ranges, link-local,
// `localhost`, `.local`, a name without a dot (a computer of the local network), a host that looks like a number but is not an address, the addresses
// and name of this computer (`own`), and the hosts the engine is linked with (`direct`, exact names). Pure.
function shouldProxy(host, { own = [], direct = [] } = {}) {
  const name = cleanHost(host);
  if (!name) return false;
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local')) return false;
  if ([...own].some(item => cleanHost(item) === name) || [...direct].some(item => cleanHost(item) === name)) return false;
  const v4 = ipv4Parts(name);
  if (v4) return !localIpv4(v4);
  if (net.isIPv6(name)) { const groups = ipv6Groups(name); return groups ? !localIpv6(groups) : false; }
  // 2130706433, 0x7f.1, 127.1: forms some network stacks read as an address; they never go to a proxy
  if (/^(0x[0-9a-f]+|[0-9]+)(\.(0x[0-9a-f]+|[0-9]+))*$/.test(name)) return false;
  return name.includes('.');
}

// The names and addresses of this computer, for `own`.
function ownAddresses({ interfaces = os.networkInterfaces, hostname = os.hostname } = {}) {
  const out = [];
  try { for (const list of Object.values(interfaces())) for (const item of list || []) out.push(item.address); } catch { /* none */ }
  try { out.push(hostname()); } catch { /* none */ }
  return out;
}

// The host of a request as the global agents see it (`options.hostname` or `options.host`; the port is not part of it).
const requestHost = options => cleanHost((options && (options.hostname || options.host)) || '');
// The host of a dispatcher request (`origin` is a string or a URL).
function originHost(origin) {
  try { return cleanHost(new URL(typeof origin === 'string' ? origin : origin.href || String(origin)).hostname); } catch { return ''; }
}

// ---- The engine proxy ----
// options: env (process.env), directHosts() -> [host] (the engine's linked engines), own() -> [address], now, log, protocols { http, https } (tests).
function createEngineProxy({
  env = process.env,
  directHosts = () => [],
  own = ownAddresses,
  log = console,
  now = Date.now,
  agents = { http, https },
  globals = globalThis,
} = {}) {
  const state = {
    active: false,
    port: null,
    envMode: null, // 'applied' (the variables are ours), 'own' (the person's variables were left alone) or null
    saved: null, // name -> the value before we set it (undefined: there was none)
    installed: null, // { http, https, dispatcher, originals }
    proxies: null, // { url, http, https, dispatcher }
    cache: { at: 0, own: [], direct: [] },
    routed: 0, // the requests sent through the proxy since it was activated (the status of the tests)
  };

  // The own and linked hosts, looked at most every 30 s (a request must not wait for a database read).
  function lists() {
    if (now() - state.cache.at > 30_000 || !state.cache.at) {
      let ownList = [];
      let directList = [];
      try { ownList = own() || []; } catch { ownList = []; }
      try { directList = directHosts() || []; } catch { directList = []; }
      state.cache = { at: now(), own: ownList, direct: directList };
    }
    return state.cache;
  }
  const decide = host => {
    if (!state.active) return false;
    const { own: ownList, direct } = lists();
    return shouldProxy(host, { own: ownList, direct });
  };

  // ---- 1. The environment ----
  // The engine proxy is the person's explicit choice, so it takes over the proxy variables of this process while it is ready, whoever set them (the person,
  // or the start-up look for a proxy app of lib/local-proxy.js), and gives back exactly what was there when it leaves `ready`. Only `process.env` is
  // changed; no file of the person is ever written.
  function applyEnv(port) {
    const url = `http://${HOST}:${port}`;
    const values = {
      HTTP_PROXY: url, http_proxy: url, HTTPS_PROXY: url, https_proxy: url,
      ALL_PROXY: `socks5h://${HOST}:${port}`, all_proxy: `socks5h://${HOST}:${port}`,
      NO_PROXY, no_proxy: NO_PROXY,
    };
    state.saved = {};
    for (const [name, value] of Object.entries(values)) { state.saved[name] = env[name]; env[name] = value; }
    state.envMode = 'applied';
  }

  function restoreEnv() {
    if (state.saved) {
      for (const [name, value] of Object.entries(state.saved)) { if (value === undefined) delete env[name]; else env[name] = value; }
    }
    state.saved = null;
    state.envMode = null;
  }

  // The proxy variables of this process as they were before the engine proxy took them over (the live ones while it is not active).
  const previousEnv = () => state.saved || env;

  // ---- 2. Node's own requests ----
  // `http.request`, `http.get`, `https.request` and `https.get` are wrapped: a request that names no agent of its own gets the proxy's agent when its host
  // goes through the proxy. (A router installed as `globalAgent` cannot do this: a request to a proxy is written in another form, which Node decides when
  // the request is built, from the agent it was given.) A request with an `agent` option, `false` included, is left as it is.
  function wrapRequest(original, which) {
    return function engineProxyRequest(...args) {
      try {
        const proxied = withProxyAgent(args, which);
        if (proxied) return original.apply(this, proxied);
      } catch { /* the request goes as it was asked */ }
      return original.apply(this, args);
    };
  }
  // The arguments of http.request with the proxy's agent added, or null when the request stays as it is.
  function withProxyAgent(args, which) {
    if (!state.active || !state.proxies) return null;
    const first = args[0];
    const hasUrl = typeof first === 'string' || first instanceof URL;
    const optionsAt = hasUrl ? 1 : 0;
    const given = args[optionsAt];
    const options = given && typeof given === 'object' && typeof given !== 'function' ? given : null;
    if (options && options.agent !== undefined) return null;
    let host = options && (options.hostname || options.host);
    if (!host && hasUrl) { try { host = new URL(first).hostname; } catch { return null; } }
    if (!host && options && options.socketPath) return null;
    if (!decide(cleanHost(host || 'localhost'))) return null;
    const next = args.slice();
    if (options) next[optionsAt] = { ...options, agent: state.proxies[which] };
    else next.splice(optionsAt, typeof given === 'function' || given === undefined ? 0 : 1, { agent: state.proxies[which] });
    return next;
  }

  // A dispatcher of fetch that looks like the one installed before (it IS that one for every property but `dispatch`).
  function routerDispatcher(original, pick) {
    return new Proxy(original, {
      get(target, property) {
        if (property === 'dispatch') {
          return (options, handler) => {
            const proxied = options && options.origin ? pick(originHost(options.origin)) : null;
            return (proxied || target).dispatch(options, handler);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  // The agents and the dispatcher of the proxy at `url`: Node builds them for us (`http.setGlobalProxyFromEnv`, whose result is captured and then taken
  // back), so the same code that Node uses for NODE_USE_ENV_PROXY does the tunnelling and the absolute-form requests.
  function capture(url) {
    const before = { http: agents.http.globalAgent, https: agents.https.globalAgent, dispatcher: globals[DISPATCHER] };
    const restore = agents.http.setGlobalProxyFromEnv({ HTTP_PROXY: url, HTTPS_PROXY: url });
    const made = { http: agents.http.globalAgent, https: agents.https.globalAgent, dispatcher: globals[DISPATCHER] };
    restore();
    // Taking it back also created Node's default dispatcher when none existed yet. What was installed before (our dispatcher, at a change of port) is
    // set again by hand: Node puts back what it read through its own accessor.
    if (before.dispatcher) globals[DISPATCHER] = before.dispatcher;
    agents.http.globalAgent = before.http;
    agents.https.globalAgent = before.https;
    return { before: { ...before, dispatcher: before.dispatcher || globals[DISPATCHER] }, made };
  }

  function install(url) {
    if (state.installed) {
      if (state.proxies && state.proxies.url === url) return;
      const { made } = capture(url);
      state.proxies = { url, ...made };
      return;
    }
    const { before, made } = capture(url);
    state.proxies = { url, ...made };
    const pickDispatcher = host => (decide(host) ? state.proxies.dispatcher : null);
    const originals = { httpRequest: agents.http.request, httpGet: agents.http.get, httpsRequest: agents.https.request, httpsGet: agents.https.get };
    const wrapped = {
      httpRequest: wrapRequest(originals.httpRequest, 'http'),
      httpsRequest: wrapRequest(originals.httpsRequest, 'https'),
      dispatcher: before.dispatcher ? routerDispatcher(before.dispatcher, pickDispatcher) : null,
    };
    wrapped.httpGet = function engineProxyGet(...args) { const request = wrapped.httpRequest(...args); request.end(); return request; };
    wrapped.httpsGet = function engineProxyGet(...args) { const request = wrapped.httpsRequest(...args); request.end(); return request; };
    agents.http.request = wrapped.httpRequest;
    agents.http.get = wrapped.httpGet;
    agents.https.request = wrapped.httpsRequest;
    agents.https.get = wrapped.httpsGet;
    if (wrapped.dispatcher) globals[DISPATCHER] = wrapped.dispatcher;
    state.installed = { before, originals, wrapped };
  }

  // Puts back what was there before, for each function and dispatcher that is still ours (anything installed over it is left alone).
  function uninstall() {
    const installed = state.installed;
    if (!installed) return;
    const { originals, wrapped, before } = installed;
    if (agents.http.request === wrapped.httpRequest) agents.http.request = originals.httpRequest;
    if (agents.http.get === wrapped.httpGet) agents.http.get = originals.httpGet;
    if (agents.https.request === wrapped.httpsRequest) agents.https.request = originals.httpsRequest;
    if (agents.https.get === wrapped.httpsGet) agents.https.get = originals.httpsGet;
    if (wrapped.dispatcher && globals[DISPATCHER] === wrapped.dispatcher) globals[DISPATCHER] = before.dispatcher;
    const proxies = state.proxies;
    state.installed = null;
    state.proxies = null;
    // Requests still on the proxy finish; the pools of the proxy's agents are closed a little later.
    if (proxies && proxies.dispatcher && typeof proxies.dispatcher.close === 'function') Promise.resolve().then(() => proxies.dispatcher.close()).catch(() => {});
    for (const agent of [proxies && proxies.http, proxies && proxies.https]) {
      if (agent && typeof agent.destroy === 'function') { const timer = setTimeout(() => { try { agent.destroy(); } catch { /* gone */ } }, 5000); if (timer.unref) timer.unref(); }
    }
  }

  // ---- The switch ----
  // The proxy answers on 127.0.0.1:<port>: the environment and the routers are set (again, for a new port).
  function activate(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('port');
    if (state.active && state.port === port) return;
    if (state.active) restoreEnv();
    const url = `http://${HOST}:${port}`;
    install(url);
    state.active = true;
    state.port = port;
    applyEnv(port);
  }

  // The proxy is gone or off: the routers go, the variables we set are removed (or given back), and every request is direct again.
  function deactivate() {
    if (!state.active && !state.installed && !state.saved) return;
    state.active = false;
    state.port = null;
    restoreEnv();
    uninstall();
  }

  return {
    activate, deactivate, decide,
    isActive: () => state.active,
    port: () => state.port,
    // 'applied': the proxy variables of this process are the engine proxy's (children and terminals started now get them); null: not active.
    envMode: () => state.envMode,
    previousEnv,
    installed: () => Boolean(state.installed),
    _state: state,
  };
}

// ---- Another proxy on this computer ----
// What the status says as `proxy.other`: the kind of proxy that exists besides the engine proxy, never its address. In this order:
//   'env'        a proxy variable (HTTP(S)_PROXY, ALL_PROXY) that the engine proxy did not set and the start-up look for a proxy app did not set (the
//                person's own); read from `process.env`, or from what the engine proxy replaced while it is ready
//   'local_app'  the start-up look found a proxy app (lib/local-proxy.js), or something listens on 127.0.0.1:7897 or :7890 now
//   'system'     the macOS system proxy (`scutil --proxy`, read only; any failure, and any other system, is null)
// The listener and the system proxy are looked at in the background (`refresh`, at most every `everyMs`); the rest is read at each call.
// The engine proxy wins over all of them for the engine's requests and for terminals started afterwards; none of them is changed or stopped.
const SYSTEM_PROXY_KEYS = ['HTTPEnable', 'HTTPSEnable', 'SOCKSEnable', 'ProxyAutoConfigEnable'];

// True when the output of `scutil --proxy` has one of the proxy kinds switched on.
function systemProxyOn(text) {
  const keys = new Set();
  for (const line of String(text || '').split('\n')) {
    const match = /^\s*([A-Za-z]+)\s*:\s*1\s*$/.exec(line);
    if (match) keys.add(match[1]);
  }
  return SYSTEM_PROXY_KEYS.some(key => keys.has(key));
}

function scutilDefault() {
  return new Promise(resolve => {
    require('node:child_process').execFile('scutil', ['--proxy'], { timeout: 3000, encoding: 'utf8', windowsHide: true }, (error, out) => resolve(error ? null : out));
  });
}

function createOtherProxy({
  engine,
  autoApplied = localProxy.autoApplied,
  env = process.env,
  probe = localProxy.tcpProbe,
  ports = localProxy.PORTS,
  scutil = scutilDefault,
  platform = process.platform,
  now = Date.now,
  everyMs = 60_000,
} = {}) {
  const cache = { at: 0, listener: false, system: false, running: null };
  const kind = () => {
    const auto = autoApplied();
    const before = engine ? engine.previousEnv() : env;
    for (const name of PROXY_NAMES) {
      const value = before[name];
      if (typeof value === 'string' && value.trim() !== '' && !(auto && auto[name] === value)) return 'env';
    }
    if (auto || cache.listener) return 'local_app';
    if (cache.system) return 'system';
    return null;
  };
  function refresh({ force = false } = {}) {
    if (cache.running) return cache.running;
    if (!force && cache.at && now() - cache.at < everyMs) return Promise.resolve(kind());
    cache.running = (async () => {
      let listener = false;
      for (const port of ports) { try { if (await probe(port)) { listener = true; break; } } catch { /* not listening */ } }
      let system = false;
      if (platform === 'darwin') { try { system = systemProxyOn(await scutil()); } catch { system = false; } }
      Object.assign(cache, { at: now(), listener, system });
      return kind();
    })().finally(() => { cache.running = null; });
    return cache.running;
  }
  return { kind, refresh };
}

// The engine's own instance. The linked engines' hosts are read from the table of remote servers (the service links are rows of it).
let shared = null;
function sharedEngineProxy() {
  if (shared) return shared;
  shared = createEngineProxy({
    directHosts: () => {
      const rows = require('../db').prepare('SELECT base_url FROM remote_servers').all();
      const hosts = [];
      for (const row of rows) { try { const url = new URL(row.base_url); if (url.hostname) hosts.push(url.hostname); } catch { /* tunnel:// and others */ } }
      return hosts;
    },
  });
  return shared;
}
const setSharedEngineProxy = value => { shared = value; };

module.exports = { createOtherProxy, systemProxyOn, shouldProxy, ownAddresses, createEngineProxy, sharedEngineProxy, setSharedEngineProxy, NO_PROXY, DISPATCHER, PROXY_NAMES };
