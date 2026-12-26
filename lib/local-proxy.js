'use strict';
// The person's local proxy app, found at the engine's start ("Local proxy app" in docs/design/update-check-and-versions.md).
//
// An engine started without proxy variables (pm2 from a shell that has none) cannot reach GitHub and Anthropic on a computer where those sites are
// only reachable through a proxy app. At start the engine looks for the mixed port of Clash Verge (7897) or Clash (7890) on 127.0.0.1 and, when one
// answers, puts the proxy variables into its own environment, so that child processes (git, Claude Code, tcli) inherit them. Variables the person
// already set are never changed. Node's own https requests ignore the variables: the engine's requests to GitHub use `githubAgent()` below.
const net = require('node:net');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

const PORTS = [7897, 7890];
const PROBE_MS = 300;
const TOTAL_MS = 1000;
const HOST = '127.0.0.1';
// What stays direct: the engine's own address, other engines on the LAN (service links), the phone's connection. curl and git read this list as host
// names, domain suffixes (a leading dot) and, from curl 7.86, CIDR ranges.
const NO_PROXY = 'localhost,127.0.0.1,::1,.local,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';
const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'];

// A proxy variable counts as set when it has a value; NO_PROXY counts as set even when it is empty (the person decided what stays direct).
function proxySetBy(env) {
  return PROXY_VARIABLES.some(name => String(env[name] || '').trim() !== '')
    || env.NO_PROXY !== undefined || env.no_proxy !== undefined;
}

function wanted(env) {
  return !proxySetBy(env) && String(env.TA_AUTO_PROXY || '').trim() !== '0';
}

// True when a TCP connection to 127.0.0.1:<port> is accepted within `ms`.
function tcpProbe(port, ms = PROBE_MS) {
  return new Promise(resolve => {
    const socket = net.connect({ host: HOST, port });
    let done = false;
    const finish = result => { if (done) return; done = true; clearTimeout(timer); socket.destroy(); resolve(result); };
    const timer = setTimeout(() => finish(false), ms);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

// { applied, port, env }: `env` holds the variables to add (empty when nothing applies). Never touches process.env. `probe(port)` answers true or
// false; `totalMs` is the limit of the whole look (the start never waits longer).
async function detectLocalProxy({ env = process.env, probe = tcpProbe, ports = PORTS, totalMs = TOTAL_MS } = {}) {
  const none = { applied: false, port: null, env: {} };
  if (!wanted(env)) return none;
  const look = (async () => {
    for (const port of ports) {
      let answered = false;
      try { answered = await probe(port); } catch { answered = false; }
      if (answered) return port;
    }
    return null;
  })();
  let timer;
  const limit = new Promise(resolve => { timer = setTimeout(() => resolve(null), totalMs); });
  const port = await Promise.race([look, limit]);
  clearTimeout(timer);
  if (!port) return none;
  const url = `http://${HOST}:${port}`;
  return {
    applied: true,
    port,
    env: { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY, no_proxy: NO_PROXY },
  };
}

// The start code: the look runs in a short child process so that it finishes before anything else of the engine starts (a connection cannot be tried
// synchronously in this process). The child is started only when the look is wanted. Applies the result to `env` and logs one line with the port.
function applyAtStartSync({ env = process.env, log = message => console.log(message), run = defaultRun } = {}) {
  if (!wanted(env)) return { applied: false, port: null };
  let result = null;
  try { result = run(); } catch { result = null; }
  if (!result || !result.applied || !result.env) return { applied: false, port: null };
  Object.assign(env, result.env);
  autoEnv = { ...result.env };
  log(`[proxy] no proxy variables were set; using the local proxy app on ${HOST}:${result.port} (TA_AUTO_PROXY=0 turns this off)`);
  return { applied: true, port: result.port };
}

// The variables this module itself put into the environment at start (a copy), or null when it set none. lib/engine-proxy.js uses it to tell such a
// variable from one the person set: the engine proxy may take it over while it runs and gives it back after ("The engine proxy" in
// docs/design/vpn-engine-proxy.md).
let autoEnv = null;
const autoApplied = () => (autoEnv ? { ...autoEnv } : null);

function defaultRun() {
  const script = `require(${JSON.stringify(__filename)}).detectLocalProxy().then(r => process.stdout.write(JSON.stringify(r)))`;
  const out = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: TOTAL_MS + 1000, windowsHide: true });
  return out.status === 0 ? JSON.parse(out.stdout) : null;
}

// The agent for the engine's own requests to GitHub: with an HTTPS_PROXY the requests go through the proxy app (Node reads no proxy variable by
// itself); without one, undefined, which keeps the default direct route. Only the GitHub call sites use it: links between engines and the phone's
// connection stay direct.
const agents = new Map();
function githubAgent(env = process.env) {
  const proxy = String(env.HTTPS_PROXY || env.https_proxy || '').trim();
  if (!proxy) return undefined;
  const noProxy = String(env.NO_PROXY ?? env.no_proxy ?? '');
  const key = `${proxy}\n${noProxy}`;
  if (!agents.has(key)) agents.set(key, new https.Agent({ proxyEnv: { HTTPS_PROXY: proxy, NO_PROXY: noProxy } }));
  return agents.get(key);
}

// Options of an https request to GitHub: `{ agent }` when a proxy variable is set, else nothing.
function githubRequestOptions(env = process.env) {
  const agent = githubAgent(env);
  return agent ? { agent } : {};
}

module.exports = { detectLocalProxy, applyAtStartSync, autoApplied, githubAgent, githubRequestOptions, tcpProbe, NO_PROXY, PORTS, PROBE_MS, TOTAL_MS };
