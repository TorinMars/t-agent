'use strict';
// The TUN mode of the engine proxy ("The three modes" in docs/design/vpn-engine-proxy.md): a second core process that runs as root with a `tun` section, so
// the traffic of the whole computer goes through the core's rules. It is the computer's "VPN" mode: a real macOS NetworkExtension VPN needs Apple
// entitlements this project does not have, so the tunnel device of the core is how it is done. This code never asks for or sees a password: the process
// is started, and later stopped, through macOS's own administrator prompt (`osascript` `do shell script ... with administrator privileges`), and only
// when the person has explicitly turned the mode on (or off). One attempt per request: a cancelled prompt or a failed start is `failed` and is not
// tried again until the person asks again.
//   files:  <dir>/tun.pid (our own pid file), <dir>/tun-stage.yaml (0600, the config before root copies it, removed by the start script).
//   root:   /Library/Application Support/T-Agent/tun-core/ (root:wheel 0755) holds mihomo-<version> (the pinned program copied there and checked by SHA-256 as
//           root; only that copy runs) and home/ (root:wheel 0700, the core's folder with tun.yaml 0600 copied there and checked), all written by the one prompt.
//   safety: a shell watch started with the core ends it when this server's process is gone (nobody is asked at that moment); the core is only ever signalled
//           by pid after its command line was compared with the exact command we started (never by the name "mihomo").
//   status: { state: 'off' | 'starting' | 'ready' | 'failed' | 'unsupported', error: null | 'TUN_IN_USE' | 'TUN_NOT_AUTHORIZED' | 'TUN_START_FAILED' | 'TUN_CORE_VERIFY_FAILED' | 'TUN_STOP_FAILED' }
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { twinConfig } = require('./vpn-core-config');

// Where the root core's program, folder and config live: root-owned, so a program of the person cannot change what runs as root.
const ROOT_DIR = '/Library/Application Support/T-Agent/tun-core';
const READY_MS = 60_000;
const READY_POLL_MS = 500;

const shQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const asQuote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// The part of the start that runs as root before the core: makes the root-owned folder, copies the pinned program and the config into it from the files of ours,
// and checks both there (the program's size and SHA-256 against the pin, the config's SHA-256 against the text we wrote). The copies, not the user-writable
// originals, are what runs. A mismatch prints TUN_CORE_VERIFY_FAILED and ends without starting anything. `owner` is `root:wheel` (a test passes its own).
// `tools` are the commands the script uses (the macOS paths by default; a test passes portable ones).
const MAC_TOOLS = { sha256: '/usr/bin/shasum -a 256', size: '/usr/bin/stat -f %z', chown: '/usr/sbin/chown' };
function prepareScript({ tools = {}, source, program, rootDir, home, config, stage, binarySha, binarySize, configSha, owner = 'root:wheel' }) {
  const q = shQuote;
  const t = { ...MAC_TOOLS, ...tools };
  const verify = (file, size, sha) => `if [ "$(${t.size} ${q(file)})" != ${q(size)} ] || [ "$(${t.sha256} ${q(file)} | /usr/bin/cut -d' ' -f1)" != ${q(sha)} ]; then /bin/rm -f ${q(file)}; echo TUN_CORE_VERIFY_FAILED; exit 0; fi`;
  const configTemp = `${config}.new`;
  const programTemp = `${program}.new`;
  return [
    'set -e',
    'umask 022',
    `/bin/mkdir -p ${q(rootDir)}`,
    `if [ -L ${q(rootDir)} ]; then echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
    `${t.chown} ${owner} ${q(rootDir)}`,
    `/bin/chmod 755 ${q(rootDir)}`,
    `/bin/rm -f ${q(programTemp)}`,
    `/bin/cp ${q(source)} ${q(programTemp)}`,
    `${t.chown} ${owner} ${q(programTemp)}`,
    `/bin/chmod 755 ${q(programTemp)}`,
    verify(programTemp, binarySize, binarySha),
    `/bin/mv -f ${q(programTemp)} ${q(program)}`,
    `if [ -L ${q(home)} ]; then echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
    `/bin/mkdir -p ${q(home)}`,
    `${t.chown} ${owner} ${q(home)}`,
    `/bin/chmod 700 ${q(home)}`,
    `/bin/rm -f ${q(configTemp)}`,
    `/bin/cp ${q(stage)} ${q(configTemp)}`,
    `${t.chown} ${owner} ${q(configTemp)}`,
    `/bin/chmod 600 ${q(configTemp)}`,
    `if [ "$(${t.sha256} ${q(configTemp)} | /usr/bin/cut -d' ' -f1)" != ${q(configSha)} ]; then /bin/rm -f ${q(configTemp)}; echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
    `/bin/mv -f ${q(configTemp)} ${q(config)}`,
    `/bin/rm -f ${q(stage)}`,
  ].join('; ');
}

// The shell script that starts the core detached and prints its pid. A watch ends the core when `serverPid` is gone, after comparing the command line.
function launchScript({ binary, home, config, serverPid }) {
  const command = [binary, '-d', home, '-f', config].join(' ');
  return [
    `cd ${shQuote(home)}`,
    `nohup ${shQuote(binary)} -d ${shQuote(home)} -f ${shQuote(config)} >/dev/null 2>&1 </dev/null & C=$!`,
    `( while kill -0 ${Number(serverPid)} 2>/dev/null && kill -0 $C 2>/dev/null; do sleep 2; done; if [ "$(ps -o command= -p $C)" = ${shQuote(command)} ]; then kill $C; fi ) >/dev/null 2>&1 </dev/null &`,
    'echo $C',
  ].join('; ');
}

// The whole start: prepare (as root, one prompt), then launch the root-owned copy.
function startScript(options) {
  return `${prepareScript(options)}; ${launchScript({ binary: options.program, home: options.home, config: options.config, serverPid: options.serverPid })}`;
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
  dir, binary, rootDir = ROOT_DIR, owner = 'root:wheel', now = Date.now, platform = process.platform, serverPid = process.pid, privileged = privilegedDefault, commandOf = () => null,
  freePort, controller, excludes = async () => ({ cidrs: [], hosts: [] }), tunActive = () => false, later = (fn, ms) => setTimeout(fn, ms), log = console,
} = {}) {
  const home = path.join(rootDir, 'home');
  const configPath = path.join(home, 'tun.yaml');
  const stagePath = path.join(dir, 'tun-stage.yaml'); // ours, 0600: the config before root copies it; removed by the start script
  const programPath = binary && binary.path ? path.join(rootDir, path.basename(binary.path)) : null;
  const pidPath = path.join(dir, 'tun.pid');
  const state = { state: 'off', error: null, run: null, attempted: false, busy: null };
  const supported = () => platform === 'darwin' && Boolean(binary && binary.supported);
  const commandFor = program => [program, '-d', home, '-f', configPath].join(' ');
  // A program of ours: the root-owned copy `mihomo-<version>` directly in the root folder.
  const ourProgram = file => typeof file === 'string' && path.dirname(file) === path.resolve(rootDir) && /^mihomo-[0-9]{1,4}(\.[0-9]{1,4}){2}$/.test(path.basename(file));

  const fail = code => { state.state = 'failed'; state.error = code; };
  const removeConfig = () => { try { fs.rmSync(stagePath, { force: true }); } catch { /* removed at the next start */ } };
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
    const asset = binary.asset;
    if (!asset || !programPath || !binary.path) { fail('TUN_START_FAILED'); return; }
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(stagePath, '', { mode: 0o600 });
      fs.chmodSync(stagePath, 0o600);
      fs.writeFileSync(stagePath, text, { mode: 0o600 });
    } catch { fail('TUN_START_FAILED'); return; }
    const result = await privileged(startScript({
      source: binary.path, program: programPath, rootDir, home, config: configPath, stage: stagePath, owner, serverPid,
      binarySha: asset.binary_sha256, binarySize: asset.binary_size, configSha: crypto.createHash('sha256').update(text).digest('hex'),
    }));
    const last = result && result.ok ? String(result.stdout).split('\n').pop().trim() : '';
    const pid = Number.parseInt(last, 10);
    if (last === 'TUN_CORE_VERIFY_FAILED') { removeConfig(); fail('TUN_CORE_VERIFY_FAILED'); return; }
    if (!Number.isInteger(pid) || pid < 2) {
      removeConfig();
      fail(result && result.cancelled ? 'TUN_NOT_AUTHORIZED' : 'TUN_START_FAILED');
      return;
    }
    const run = { pid, program: programPath, port, secret, startedAt: now(), ready: false };
    state.run = run;
    try { fs.writeFileSync(pidPath, `${JSON.stringify({ pid, binary: programPath, port })}\n`, { mode: 0o600 }); } catch { /* the watch of the shell still ends it */ }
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

  return { status, supported, request, check, adopt, sync, idle: () => state.busy || Promise.resolve(), get running() { return Boolean(state.run); }, get ready() { return Boolean(state.run && state.run.ready); }, paths: { home, configPath, pidPath, stagePath, programPath, rootDir } };
}

module.exports = { createTunCore, collectExcludes, startScript, prepareScript, launchScript, ROOT_DIR, stopScript, privilegedDefault, shQuote, asQuote };
