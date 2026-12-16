'use strict';
// The TUN mode of the engine proxy ("The three modes" in docs/design/vpn-engine-core.md): a second core process that runs as root with a `tun` section, so
// the traffic of the whole computer goes through the core's rules. It is the computer's "VPN" mode: a real macOS NetworkExtension VPN needs Apple
// entitlements this project does not have, so the tunnel device of the core is how it is done. This code never asks for or sees a password: the process
// is started, and later stopped, through macOS's own administrator prompt (`osascript` `do shell script ... with administrator privileges`), and only
// when the person has explicitly turned the mode on (or off). One attempt per request: a cancelled prompt or a failed start is `failed` and is not
// tried again until the person asks again.
//   files:  <dir>/tun.pid (our own pid file), <dir>/tun-home/ (the core's folder; what root writes there stays root's), tun-home/tun.yaml (0600, removed
//           when the core answers).
//   safety: a shell watch started with the core ends it when this server's process is gone (nobody is asked at that moment); the core is only ever signalled
//           by pid after its command line was compared with the exact command we started (never by the name "mihomo").
//   status: { state: 'off' | 'starting' | 'ready' | 'failed' | 'unsupported', error: null | 'TUN_IN_USE' | 'TUN_NOT_AUTHORIZED' | 'TUN_START_FAILED' | 'TUN_STOP_FAILED' }
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { twinConfig } = require('./vpn-core-config');

const READY_MS = 60_000;
const READY_POLL_MS = 500;

const shQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const asQuote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// The shell script that starts the core detached and prints its pid. A watch ends the core when `serverPid` is gone, after comparing the command line.
function startScript({ binary, home, config, serverPid }) {
  const command = [binary, '-d', home, '-f', config].join(' ');
  return [
    `cd ${shQuote(home)}`,
    `nohup ${shQuote(binary)} -d ${shQuote(home)} -f ${shQuote(config)} >/dev/null 2>&1 </dev/null & C=$!`,
    `( while kill -0 ${Number(serverPid)} 2>/dev/null && kill -0 $C 2>/dev/null; do sleep 2; done; if [ "$(ps -o command= -p $C)" = ${shQuote(command)} ]; then kill $C; fi ) >/dev/null 2>&1 </dev/null &`,
    'echo $C',
  ].join('; ');
}

// The shell script that stops the core with this pid, only when its command line is exactly ours.
function stopScript({ pid, command }) {
  const id = Number(pid);
  return `C=${id}; if [ "$(ps -o command= -p $C)" = ${shQuote(command)} ]; then kill $C; sleep 1; if kill -0 $C 2>/dev/null; then kill -9 $C; fi; fi; true`;
}

// The macOS administrator prompt. Never given a password; the answer says whether it worked and whether the person cancelled.
function privilegedDefault(script) {
  return new Promise(resolve => {
    require('node:child_process').execFile('osascript', ['-e', `do shell script ${asQuote(script)} with administrator privileges`], { encoding: 'utf8', timeout: 180_000 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || '').trim(), cancelled: Boolean(error) && /-128|user canceled|user cancelled/i.test(String(stderr || '')) });
    });
  });
}

// The addresses that must stay outside the tunnel: the linked engines (service links and remote servers), and the peers of the connections `ssh`
// holds now (the person's reverse tunnels). `db` reads the tables; `run` is `lsof`; `resolve4` turns a name into addresses.
async function collectExcludes({ db, run = () => '', resolve4 = async () => [] } = {}) {
  const hosts = new Set();
  const cidrs = new Set();
  const addUrl = value => { try { const url = new URL(String(value)); if (/^(https?|wss?):$/.test(url.protocol) && url.hostname) hosts.add(url.hostname.replace(/^\[|\]$/g, '')); } catch { /* tunnel:// and others */ } };
  try {
    for (const row of db.prepare('SELECT base_url FROM remote_servers').all()) addUrl(row.base_url);
  } catch { /* no table */ }
  try {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get('service_links_v1');
    const value = row ? JSON.parse(row.value) : null;
    const links = Array.isArray(value) ? value : (value && Array.isArray(value.links) ? value.links : []);
    for (const link of links) if (link && link.peer_url) addUrl(link.peer_url);
  } catch { /* none */ }
  try {
    for (const line of String(run('lsof', ['-nP', '-a', '-c', 'ssh', '-iTCP', '-sTCP:ESTABLISHED', '-Fn']) || '').split('\n')) {
      const match = /^n.*->((?:\d{1,3}\.){3}\d{1,3}):\d+$/.exec(line.trim());
      if (match) cidrs.add(match[1]);
    }
  } catch { /* best effort */ }
  const names = [];
  for (const host of hosts) {
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) { cidrs.add(host); continue; }
    if (host.includes(':')) continue; // an IPv6 literal: the tunnel carries no IPv6 route here
    names.push(host);
    try { for (const address of await resolve4(host)) cidrs.add(address); } catch { /* the name rule still keeps it direct */ }
  }
  return { cidrs: [...cidrs], hosts: names };
}

function createTunCore({
  dir, binary, now = Date.now, platform = process.platform, serverPid = process.pid, privileged = privilegedDefault, commandOf = () => null,
  freePort, controller, excludes = async () => ({ cidrs: [], hosts: [] }), tunActive = () => false, later = (fn, ms) => setTimeout(fn, ms), log = console,
} = {}) {
  const home = path.join(dir, 'tun-home');
  const configPath = path.join(home, 'tun.yaml');
  const pidPath = path.join(dir, 'tun.pid');
  const state = { state: 'off', error: null, run: null, attempted: false, busy: null };
  const supported = () => platform === 'darwin' && Boolean(binary && binary.supported);
  const commandFor = program => [program, '-d', home, '-f', configPath].join(' ');
  // A program of ours: a file `mihomo-<version>` directly in this core's folder (the same rule as the twin's, services/vpn-core.js).
  const ourProgram = file => typeof file === 'string' && path.dirname(file) === path.resolve(dir) && /^mihomo-[0-9]{1,4}(\.[0-9]{1,4}){2}$/.test(path.basename(file));

  const fail = code => { state.state = 'failed'; state.error = code; };
  const removeConfig = () => { try { fs.rmSync(configPath, { force: true }); } catch { /* removed at the next start */ } };
  const removePid = () => { try { fs.rmSync(pidPath, { force: true }); } catch { /* removed at the next start */ } };

  // Called by the request that turns the mode on or off: the next tick may try once.
  function request() {
    state.attempted = false;
    if (!state.run) { state.state = supported() ? 'off' : 'unsupported'; state.error = null; }
  }

  // Refuses the mode while another tunnel carries the traffic (unless the core is ours). Returns an error code or null.
  function check() {
    if (!supported()) return 'unsupported';
    if (!state.run && tunActive()) return 'TUN_IN_USE';
    return null;
  }

  // At the start of the server: a core of an earlier run that still runs (its pid file, and the exact command line) is taken over. Returns whether one was.
  function adopt() {
    let info = null;
    try { info = JSON.parse(fs.readFileSync(pidPath, 'utf8')); } catch { info = null; }
    if (info && Number.isInteger(info.pid) && info.pid > 1 && info.pid !== process.pid && ourProgram(info.binary) && commandOf(info.pid) === commandFor(info.binary)) {
      state.run = { pid: info.pid, program: info.binary, port: Number.isInteger(info.port) ? info.port : null, secret: null, startedAt: now(), ready: true, adopted: true }; // its config is gone, so there is no controller to ask: alive with our command line is enough
      state.state = 'ready';
      return true;
    }
    removePid();
    removeConfig();
    return false;
  }

  async function waitReady(run) {
    const limit = now() + READY_MS;
    while (state.run === run && now() < limit) {
      const call = await controller(run, 'GET', '/version', { timeoutMs: 2000 });
      if (call && call.status === 200) { run.ready = true; state.state = 'ready'; state.error = null; removeConfig(); return true; }
      if (commandOf(run.pid) !== commandFor(run.program)) return false;
      await new Promise(resolve => later(resolve, READY_POLL_MS));
    }
    return false;
  }

  async function start(profile) {
    state.attempted = true;
    state.state = 'starting';
    state.error = null;
    let text;
    let port;
    const secret = crypto.randomBytes(32).toString('hex');
    try {
      port = await freePort();
      text = twinConfig(profile.text, { port, secret, tun: await excludes() });
    } catch { fail('TUN_START_FAILED'); return; }
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.writeFileSync(configPath, '', { mode: 0o600 });
    fs.chmodSync(configPath, 0o600);
    fs.writeFileSync(configPath, text, { mode: 0o600 });
    const result = await privileged(startScript({ binary: binary.path, home, config: configPath, serverPid }));
    const pid = result && result.ok ? Number.parseInt(String(result.stdout).split('\n').pop(), 10) : NaN;
    if (!Number.isInteger(pid) || pid < 2) {
      removeConfig();
      fail(result && result.cancelled ? 'TUN_NOT_AUTHORIZED' : 'TUN_START_FAILED');
      return;
    }
    const run = { pid, program: binary.path, port, secret, startedAt: now(), ready: false };
    state.run = run;
    try { fs.writeFileSync(pidPath, `${JSON.stringify({ pid, binary: binary.path, port })}\n`, { mode: 0o600 }); } catch { /* the watch of the shell still ends it */ }
    if (!(await waitReady(run)) && state.run === run) {
      await stopRun(run);
      if (state.state === 'off') fail('TUN_START_FAILED');
    }
  }

  // Stops the core through the administrator prompt; the state is `off` when it is gone, `failed` (TUN_STOP_FAILED) when it still runs.
  async function stopRun(run) {
    state.attempted = true;
    const command = commandFor(run.program);
    if (commandOf(run.pid) === command) {
      const result = await privileged(stopScript({ pid: run.pid, command }));
      if (!result || !result.ok) { fail('TUN_STOP_FAILED'); return; }
      if (commandOf(run.pid) === command) { fail('TUN_STOP_FAILED'); return; }
    }
    if (state.run === run) state.run = null;
    removePid();
    removeConfig();
    state.state = 'off';
    state.error = null;
  }

  // One look per tick. `wanted`: the person wants the mode; `canStart`: the proxy core is ready; `profile`: { text }. Starting and stopping are slow (a prompt waits
  // for a person), so they run in the background; `idle()` is that work, for the tests.
  function sync({ wanted, canStart = true, profile }) {
    if (!supported()) { state.state = 'unsupported'; state.error = state.run ? state.error : null; return; }
    if (state.busy) return;
    const run = state.run;
    if (run && commandOf(run.pid) !== commandFor(run.program)) { // the core ended on its own
      state.run = null;
      removePid();
      removeConfig();
      if (wanted) fail('TUN_START_FAILED'); else { state.state = 'off'; state.error = null; }
      return;
    }
    let work = null;
    if (run && !run.ready) work = async () => { if (!(await waitReady(run)) && state.run === run) { await stopRun(run); if (state.state === 'off') fail('TUN_START_FAILED'); } };
    else if (run && !wanted && !state.attempted) work = () => stopRun(run);
    else if (!run && wanted && canStart && !state.attempted && profile && profile.text) { state.state = 'starting'; state.error = null; work = () => start(profile); }
    else if (!run && !wanted && state.state !== 'failed') { state.state = 'off'; state.error = null; }
    if (!work) return;
    state.busy = Promise.resolve().then(work).catch(error => { log.warn(`VPN core: ${error && error.message}`); fail('TUN_START_FAILED'); }).finally(() => { state.busy = null; });
  }

  const status = () => ({ state: supported() ? state.state : 'unsupported', error: supported() ? state.error : null });

  return { status, supported, request, check, adopt, sync, idle: () => state.busy || Promise.resolve(), get running() { return Boolean(state.run); }, get ready() { return Boolean(state.run && state.run.ready); }, paths: { home, configPath, pidPath } };
}

module.exports = { createTunCore, collectExcludes, startScript, stopScript, privilegedDefault, shQuote, asQuote };
