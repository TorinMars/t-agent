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
//           The geo databases and provider files of the normal core are copied into home/ with the same checks; core.log beside it is the core's output.
//   safety: a shell watch started with the core ends it when this server's process is gone (nobody is asked at that moment); the core is only ever signalled
//           by pid after its command line was compared with the exact command we started (never by the name "mihomo").
//   status: { state: 'off' | 'starting' | 'ready' | 'failed' | 'unsupported', error: null | 'TUN_IN_USE' | 'TUN_NOT_AUTHORIZED' | 'TUN_START_FAILED' | 'TUN_CORE_VERIFY_FAILED' | 'TUN_STOP_FAILED' } and, when failed, { step, number? }
//           ("Why a start or stop failed" in docs/design/vpn-engine-proxy.md)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { twinConfig } = require('./vpn-core-config');

// Where the root core's program, folder and config live: root-owned, so a program of the person cannot change what runs as root.
const ROOT_DIR = '/Library/Application Support/T-Agent/tun-core';
const READY_MS = 60_000;
const READY_POLL_MS = 500;
// How many looks in a row must miss the core's command line before it counts as ended: right after the start the pid may still show the shell.
const ENDED_MISSES = 6;
// The root core's output (in ROOT_DIR, readable by the person only, replaced at each start, emptied by the watch above this size).
const LOG_NAME = 'core.log';
// The steps the root script reached, one fixed line each (same folder and owner as core.log, replaced at each start): the last one names what failed.
const SCRIPT_LOG_NAME = 'script.log';
// Data files of the core whose names may be logged; a provider file is named by the person or the profile, so it is only called that.
const GEO_NAME = /^(geoip|geosite|geo|asn|country)[A-Za-z0-9_-]*\.(metadb|mmdb|dat)$/i;
const LOG_MAX_BYTES = 1024 * 1024;
const LOG_READ_BYTES = 16 * 1024;
// The files of the normal core's folder that the root core starts from: the geo databases and the provider files. Without them it downloads them, and
// ends when it cannot. Never the config (it has the secret), the cache or our own notes.
const SEED_SKIP = new Set(['cache.db', 'subscription', 'twin.yaml']);
const SEED_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const SEED_LIMITS = Object.freeze({ files: 200, bytes: 200 * 1024 * 1024, depth: 3 });

// The files to copy from `folders` (the first folder that has a name wins): [{ source, rel, sha }]. Regular files only, never a symlink.
function seedFiles(folders) {
  const found = new Map();
  let bytes = 0;
  const walk = (folder, prefix, depth) => {
    let names = [];
    try { names = fs.readdirSync(folder).sort(); } catch { return; }
    for (const name of names) {
      if (!SEED_NAME.test(name) || SEED_SKIP.has(name) || /\.(log|tmp|part|new)$/.test(name)) continue;
      const source = path.join(folder, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      let stat;
      try { stat = fs.lstatSync(source); } catch { continue; }
      if (stat.isDirectory()) { if (depth < SEED_LIMITS.depth) walk(source, rel, depth + 1); continue; }
      if (!stat.isFile() || found.has(rel) || found.size >= SEED_LIMITS.files || bytes + stat.size > SEED_LIMITS.bytes) continue;
      let data;
      try { data = fs.readFileSync(source); } catch { continue; }
      bytes += data.length;
      found.set(rel, { source, rel, size: data.length, sha: crypto.createHash('sha256').update(data).digest('hex') });
    }
  };
  for (const folder of folders) if (folder) walk(folder, '', 0);
  return [...found.values()];
}

// The core's error text is free text that can name a node, a server or a site: only words of this list stay, everything else becomes "…".
const CORE_WORDS = new Set(('a access address already an and are argument at attempt bad be bind broken busy by cache can can\'t cannot certificate check closed command config configuration connect connection console context could create '
  + 'data database deadline denied detach device dial directory dns does download duplicate error exceeded exec exist exists exit expected failed failure fatal file find for format found from geodata geoip geosite get group '
  + 'has host i in inappropriate initial initialize input interface invalid io ioctl is killed limit line listen load lookup many mapping memory missing mmdb mode network no nohup not of on open operation or out panic parse path '
  + 'permission permitted port protocol provider proxy read refused required reset resource route rule rules runtime server set signal socket start stop such supported system tcp the timeout timed tls to too tun type udp unable '
  + 'unknown unmarshal unreachable unsupported update use value verify violation was with write yaml').split(' '));
function cleanCoreText(value) {
  const out = [];
  for (const token of String(value || '').replace(/"(?:\\.|[^"\\])*"/g, ' \u2026 ').replace(/\[[^\]]*\]/g, ' \u2026 ').split(/\s+/)) {
    if (!token) continue;
    const word = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    const keep = CORE_WORDS.has(word.toLowerCase()) && !/[\/\\@]|[A-Za-z0-9]\.[A-Za-z0-9]/.test(token);
    const next = keep ? `${word}${token.endsWith(':') ? ':' : ''}` : '\u2026';
    if (next !== '\u2026' || out[out.length - 1] !== '\u2026') out.push(next);
  }
  return out.join(' ').slice(0, 160);
}

// The end of a regular file of ours (never a link), or '' when there is none or it was not written since `since`.
function readEnd(file, since = 0) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.mtimeMs < since) return '';
    const fd = fs.openSync(file, 'r');
    try {
      const data = Buffer.alloc(Math.min(stat.size, LOG_READ_BYTES));
      const read = fs.readSync(fd, data, 0, data.length, stat.size - data.length);
      return data.subarray(0, read).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}
const coreLine = line => { const message = /\bmsg="((?:\\.|[^"\\])*)"/.exec(line); return cleanCoreText(message ? message[1].replace(/\\(.)/g, '$1') : line); };
// The last lines of the core's log, each cleaned.
const readCoreTail = file => readEnd(file).split('\n').filter(Boolean).slice(-5).map(coreLine).join(' | ');
// The last steps the root script wrote in this attempt.
const readMarks = (file, since) => readEnd(file, since).split('\n').filter(line => /^[a-z0-9 ]{1,60}$/.test(line)).slice(-8).join(', ');

// Why the core ended, from the end of its log: the last fatal or error line, else a line of the system (nohup, a panic). Cleaned; '' when there is none.
function readCoreError(file) {
  const lines = readEnd(file).split('\n').filter(Boolean);
  const line = [...lines].reverse().find(item => /\blevel=(fatal|error)\b/.test(item)) || lines.find(item => /^(panic|fatal error|nohup|sh):/.test(item)) || '';
  return coreLine(line);
}

const shQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const asQuote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// The part of the start that runs as root before the core: makes the root-owned folder, copies the pinned program and the config into it from the files of ours,
// and checks both there (the program's size and SHA-256 against the pin, the config's SHA-256 against the text we wrote). The copies, not the user-writable
// originals, are what runs. A mismatch prints TUN_CORE_VERIFY_FAILED and ends without starting anything. `owner` is `root:wheel` (a test passes its own).
// `tools` are the commands the script uses (the macOS paths by default; a test passes portable ones).
const MAC_TOOLS = { sha256: '/usr/bin/shasum -a 256', size: '/usr/bin/stat -f %z', chown: '/usr/sbin/chown' };
function prepareScript({ tools = {}, source, program, rootDir, home, config, stage, binarySha, binarySize, configSha, seed = [], owner = 'root:wheel', scriptLog = null, logOwner = '0' }) {
  const q = shQuote;
  const t = { ...MAC_TOOLS, ...tools };
  const verify = (file, size, sha) => `if [ "$(${t.size} ${q(file)})" != ${q(size)} ] || [ "$(${t.sha256} ${q(file)} | /usr/bin/cut -d' ' -f1)" != ${q(sha)} ]; then /bin/rm -f ${q(file)}; echo TUN_CORE_VERIFY_FAILED; exit 0; fi`;
  const mark = name => (scriptLog ? [`echo ${q(name)} >>${q(scriptLog)}`] : []);
  const configTemp = `${config}.new`;
  const programTemp = `${program}.new`;
  // The geo databases and provider files of the normal core, each copied and checked like the config. `home` is root's alone (0700).
  const seeded = seed.flatMap(({ source: from, rel, sha }, index) => {
    const to = path.join(home, rel);
    const temp = `${to}.new`;
    return [
      ...mark(`copy data file ${index + 1}`),
      ...(rel.includes('/') ? [`/bin/mkdir -p ${q(path.dirname(to))}`] : []),
      `if [ -L ${q(from)} ]; then echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
      `/bin/rm -f ${q(temp)}`,
      `/bin/cp ${q(from)} ${q(temp)}`,
      `${t.chown} ${owner} ${q(temp)}`,
      `/bin/chmod 600 ${q(temp)}`,
      `if [ "$(${t.sha256} ${q(temp)} | /usr/bin/cut -d' ' -f1)" != ${q(sha)} ]; then /bin/rm -f ${q(temp)}; echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
      `/bin/mv -f ${q(temp)} ${q(to)}`,
    ];
  });
  return [
    'set -e',
    'umask 022',
    `/bin/mkdir -p ${q(rootDir)}`,
    `if [ -L ${q(rootDir)} ]; then echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
    `${t.chown} ${owner} ${q(rootDir)}`,
    `/bin/chmod 755 ${q(rootDir)}`,
    ...(scriptLog ? [`/bin/rm -f ${q(scriptLog)}`, `: >${q(scriptLog)}`, `${t.chown} ${logOwner} ${q(scriptLog)}`, `/bin/chmod 600 ${q(scriptLog)}`] : []),
    ...mark('copy program'),
    `/bin/rm -f ${q(programTemp)}`,
    `/bin/cp ${q(source)} ${q(programTemp)}`,
    `${t.chown} ${owner} ${q(programTemp)}`,
    `/bin/chmod 755 ${q(programTemp)}`,
    ...mark('check program'),
    verify(programTemp, binarySize, binarySha),
    `/bin/mv -f ${q(programTemp)} ${q(program)}`,
    ...mark('make core folder'),
    `if [ -L ${q(home)} ]; then echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
    `/bin/mkdir -p ${q(home)}`,
    `${t.chown} ${owner} ${q(home)}`,
    `/bin/chmod 700 ${q(home)}`,
    ...seeded,
    ...mark('copy config'),
    `/bin/rm -f ${q(configTemp)}`,
    `/bin/cp ${q(stage)} ${q(configTemp)}`,
    `${t.chown} ${owner} ${q(configTemp)}`,
    `/bin/chmod 600 ${q(configTemp)}`,
    `if [ "$(${t.sha256} ${q(configTemp)} | /usr/bin/cut -d' ' -f1)" != ${q(configSha)} ]; then /bin/rm -f ${q(configTemp)}; echo TUN_CORE_VERIFY_FAILED; exit 0; fi`,
    ...mark('check config'),
    `/bin/mv -f ${q(configTemp)} ${q(config)}`,
    `/bin/rm -f ${q(stage)}`,
  ].join('; ');
}

// The shell script that starts the core detached and prints its pid. A watch ends the core when `serverPid` is gone, after comparing the command line.
// Its output goes to `logFile` (a new file owned by `logOwner` alone, in the root-owned folder), which the watch empties above LOG_MAX_BYTES.
function launchScript({ binary, home, config, serverPid, logFile = null, logOwner = '0', scriptLog = null, tools = {} }) {
  const t = { ...MAC_TOOLS, ...tools };
  const out = logFile ? `>>${shQuote(logFile)} 2>&1` : '>/dev/null 2>&1';
  const bound = logFile ? ` if [ "$(${t.size} ${shQuote(logFile)})" -gt ${LOG_MAX_BYTES} ]; then : >${shQuote(logFile)}; fi;` : '';
  const command = [binary, '-d', home, '-f', config].join(' ');
  return [
    `cd ${shQuote(home)}`,
    ...(logFile ? [`/bin/rm -f ${shQuote(logFile)}`, `: >${shQuote(logFile)}`, `${t.chown} ${logOwner} ${shQuote(logFile)}`, `/bin/chmod 600 ${shQuote(logFile)}`] : []),
    // Not `nohup`: under `do shell script` it has no console to leave and ends without running the program. An ignored HUP is inherited by both.
    "trap '' HUP",
    ...(scriptLog ? [`echo 'start core' >>${shQuote(scriptLog)}`] : []),
    `${shQuote(binary)} -d ${shQuote(home)} -f ${shQuote(config)} ${out} </dev/null & C=$!`,
    ...(scriptLog ? [`echo "core pid $C" >>${shQuote(scriptLog)}`] : []),
    // `&` already ends a command: a `;` after it is a syntax error, and the shell then runs nothing of the line. So the watch and the `echo` are one element.
    `( while kill -0 ${Number(serverPid)} 2>/dev/null && kill -0 $C 2>/dev/null; do sleep 2;${bound} done; if [ "$(ps -o command= -p $C)" = ${shQuote(command)} ]; then kill $C; fi ) >/dev/null 2>&1 </dev/null & echo $C`,
  ].join('; ');
}

// The whole start: prepare (as root, one prompt), then launch the root-owned copy.
function startScript(options) {
  return `${prepareScript(options)}; ${launchScript({ binary: options.program, home: options.home, config: options.config, serverPid: options.serverPid, logFile: options.logFile, logOwner: options.logOwner, scriptLog: options.scriptLog, tools: options.tools })}`;
}

// The shell script that stops the core with this pid, only when its command line is exactly ours.
function stopScript({ pid, command, scriptLog = null }) {
  const id = Number(pid);
  const mark = name => (scriptLog ? `echo ${shQuote(name)} >>${shQuote(scriptLog)}; ` : '');
  return `C=${id}; if [ "$(ps -o command= -p $C)" = ${shQuote(command)} ]; then ${mark('stop signal')}kill $C; sleep 1; if kill -0 $C 2>/dev/null; then ${mark('stop kill')}kill -9 $C; fi; fi; true`;
}

// A message of the system as it may be logged: the first line, with quoted text, paths, addresses, host names and long digit strings taken out.
function safeMessage(value) {
  return String(value || '').split(/[\r\n]/)[0]
    .replace(/"[^"]*"|'[^']*'|\u201c[^\u201d]*\u201d/g, '<text>')
    .replace(/~?\/[^:]*/g, '<path>')
    .replace(/\b[\w-]+(\.[\w-]+)+\b/g, '<name>')
    .replace(/\b(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}\b|\b[0-9a-f]{16,}\b/gi, '<value>')
    .replace(/\s+/g, ' ').trim().slice(0, 120);
}

// AppleScript error numbers that mean the person did not authorize: the window was cancelled (-128, -60006), the name or password was refused (-60005,
// -60007, which is also "no window can be shown here") or the window timed out (-1712).
const NOT_AUTHORIZED = new Set([-128, -1712, -60005, -60006, -60007]);

// What `osascript` said when it failed: { number (or null), message (safe to log), cancelled (not authorized), timedOut }.
function promptFailure(error, stderr) {
  const text = String(stderr || '');
  const found = /execution error: ([\s\S]*?)\s*\((-?\d+)\)\s*$/.exec(text);
  const number = found ? Number(found[2]) : null;
  const timedOut = Boolean(error && error.killed); // our own limit ran out while the window waited
  const cancelled = timedOut || NOT_AUTHORIZED.has(number) || /user cancell?ed/i.test(text);
  const message = timedOut ? 'The password window was not answered in time' : safeMessage(found ? found[1] : (text || (error && error.code) || ''));
  const lines = String(found ? found[1] : text).split(/[\r\n]+/).map(safeMessage).filter(Boolean).slice(-6);
  return { number, message, cancelled, timedOut, ...(lines.length > 1 ? { lines } : {}) };
}

// The macOS administrator prompt. Never given a password; the answer says whether it worked and, if not, why.
function privilegedDefault(script, execFile = require('node:child_process').execFile) {
  return new Promise(resolve => {
    execFile('osascript', ['-e', `do shell script ${asQuote(script)} with administrator privileges`], { encoding: 'utf8', timeout: 180_000 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || '').trim(), ...(error ? promptFailure(error, stderr) : { cancelled: false }) });
    });
  });
}

// The step of a failed prompt: a positive number is the exit status of the script itself (it was authorized), anything else is the authorization.
const promptStep = result => (result && !result.cancelled && result.number > 0 ? 'script' : 'authorization');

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
  freePort, controller, excludes = async () => ({ cidrs: [], hosts: [] }), tunActive = () => false, later = (fn, ms) => setTimeout(fn, ms), log = console, vpnLog = null,
} = {}) {
  const home = path.join(rootDir, 'home');
  const configPath = path.join(home, 'tun.yaml');
  const stagePath = path.join(dir, 'tun-stage.yaml'); // ours, 0600: the config before root copies it; removed by the start script
  const programPath = binary && binary.path ? path.join(rootDir, path.basename(binary.path)) : null;
  const pidPath = path.join(dir, 'tun.pid');
  const logFile = path.join(rootDir, LOG_NAME);
  const scriptLog = path.join(rootDir, SCRIPT_LOG_NAME);
  const logOwner = String(typeof process.getuid === 'function' ? process.getuid() : 0);
  const state = { state: 'off', error: null, failure: null, stepAt: null, run: null, attempted: false, busy: null };
  const supported = () => platform === 'darwin' && Boolean(binary && binary.supported);
  const commandFor = program => [program, '-d', home, '-f', configPath].join(' ');
  // A program of ours: the root-owned copy `mihomo-<version>` directly in the root folder.
  const ourProgram = file => typeof file === 'string' && path.dirname(file) === path.resolve(rootDir) && /^mihomo-[0-9]{1,4}(\.[0-9]{1,4}){2}$/.test(path.basename(file));

  // One event of the VPN log and one server log line. Only fixed words, numbers, hash prefixes, data file names and cleaned texts are passed in.
  function trace(event, fields = {}) {
    if (vpnLog) { try { vpnLog.engine('tun', { event, ...fields }); } catch { /* the log is optional */ } }
    if (log.log) log.log(`VPN core: TUN ${event}${Object.entries(fields).map(([name, value]) => ` ${name}=${value}`).join('')}`);
  }
  // Records that `name` began; the answer records how long it took when it ends well (a failure is recorded by `fail`, with the same time).
  function begin(name, info = '') {
    const at = Date.now();
    state.stepAt = { name, at };
    trace('step', { step: name, result: 'begin', ...(info ? { info } : {}) });
    return (done = '', result = 'ok') => trace('step', { step: name, result, ms: Date.now() - at, ...(done ? { info: done } : {}) });
  }

  // Records why a start or a stop failed (the VPN log and the server log), then marks the state. `step`: port, excludes, config, program, stage,
  // authorization, script, verify, ready or internal. `number` is AppleScript's; `message` must already be safe (no profile text, address, name or path).
  // `output`: what the core itself said (cleaned by readCoreError), also shown on the card.
  function fail(code, step, { number = null, message = '', output = '' } = {}) {
    state.state = 'failed';
    state.error = code;
    state.failure = { step, ...(Number.isInteger(number) ? { number } : {}), ...(output ? { detail: output } : {}) };
    const event = code === 'TUN_STOP_FAILED' ? 'stop-failed' : 'start-failed';
    if (vpnLog) { try { vpnLog.engine('tun', { event, error: code, step, ...(state.stepAt && state.stepAt.name === step ? { ms: Date.now() - state.stepAt.at } : {}), ...(Number.isInteger(number) ? { number } : {}), ...(message ? { message } : {}), ...(output ? { output } : {}) }); } catch { /* the log is optional */ } }
    log.warn(`VPN core: TUN ${event === 'stop-failed' ? 'stop' : 'start'} failed: ${code} at ${step}${Number.isInteger(number) ? `, error ${number}` : ''}${message ? `: ${message}` : ''}${output ? ` (core: ${output})` : ''}`);
  }
  const clear = next => { state.state = next; state.error = null; state.failure = null; };
  // An exception as it may be logged: its code or name only (its text could hold a path or a piece of the profile).
  const exceptionOf = error => ({ message: safeMessage((error && (error.code || error.name)) || 'Error') });
  const removeConfig = () => { try { fs.rmSync(stagePath, { force: true }); } catch { /* removed at the next start */ } };
  const removePid = () => { try { fs.rmSync(pidPath, { force: true }); } catch { /* removed at the next start */ } };

  // Called by the request that turns the mode on or off: the next tick may try once.
  function request() {
    state.attempted = false;
    if (supported()) trace('requested', { info: state.run ? 'running' : 'not running' });
    if (!state.run) clear(supported() ? 'off' : 'unsupported');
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
      trace('adopted', { pid: info.pid });
      return true;
    }
    removePid();
    removeConfig();
    return false;
  }

  async function waitReady(run) {
    const limit = now() + READY_MS;
    let misses = 0;
    let looks = 0;
    let missed = 0;
    const done = begin('ready');
    const summary = () => `${looks} looks, ${missed} without the command line`;
    while (state.run === run && now() < limit) {
      const call = await controller(run, 'GET', '/version', { timeoutMs: 2000 });
      looks += 1;
      if (call && call.status === 200) { run.ready = true; clear('ready'); removeConfig(); done(summary()); trace('ready', { pid: run.pid }); return true; }
      const seen = commandOf(run.pid) === commandFor(run.program);
      misses = seen ? 0 : misses + 1;
      if (!seen) missed += 1;
      if (misses >= ENDED_MISSES) break;
      await new Promise(resolve => later(resolve, READY_POLL_MS));
    }
    done(summary(), 'failed');
    return false;
  }

  // A core that did not get ready: it is stopped, and the failed start stays the answer unless the stop failed too.
  async function giveUp(run) {
    const message = commandOf(run.pid) === commandFor(run.program) ? 'The core did not answer in time' : 'The core ended';
    if (message === 'The core ended') trace('core-ended', { output: readCoreTail(logFile) });
    fail('TUN_START_FAILED', 'ready', { message, output: readCoreError(logFile) });
    const reason = { error: state.error, failure: state.failure };
    await stopRun(run);
    if (state.state === 'off') { state.state = 'failed'; state.error = reason.error; state.failure = reason.failure; }
  }

  async function start(profile) {
    state.attempted = true;
    clear('starting');
    let text;
    let port;
    const secret = crypto.randomBytes(32).toString('hex');
    trace('start');
    let step = 'port';
    let done = begin(step);
    try {
      port = await freePort();
      done();
      step = 'excludes';
      done = begin(step);
      const tun = await excludes();
      done(`${((tun && tun.cidrs) || []).length} addresses, ${((tun && tun.hosts) || []).length} names`);
      step = 'config';
      done = begin(step);
      text = twinConfig(profile.text, { port, secret, tun });
      done(`${Buffer.byteLength(text)} bytes, sha ${crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)}`);
    } catch (error) {
      // TwinConfigError has fixed texts of ours.
      fail('TUN_START_FAILED', step, error && error.name === 'TwinConfigError' ? { message: error.message } : exceptionOf(error));
      return;
    }
    const asset = binary.asset;
    if (!asset || !programPath || !binary.path) { fail('TUN_START_FAILED', 'program', { message: 'No pinned program' }); return; }
    done = begin('stage');
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(stagePath, '', { mode: 0o600 });
      fs.chmodSync(stagePath, 0o600);
      fs.writeFileSync(stagePath, text, { mode: 0o600 });
    } catch (error) { removeConfig(); fail('TUN_START_FAILED', 'stage', exceptionOf(error)); return; }
    done();
    done = begin('data');
    // The normal core's folder first (the one that runs this profile), then the other one.
    let seed;
    try { seed = seedFiles([profile.home, path.join(dir, 'home'), path.join(dir, 'home-proxy')]); } catch (error) { removeConfig(); fail('TUN_START_FAILED', 'stage', exceptionOf(error)); return; }
    done(seed.map(item => `${GEO_NAME.test(item.rel) ? item.rel : 'provider file'} ${item.size}`).join(', ') || 'none');
    const since = Date.now() - 2000;
    done = begin('authorization', 'asked');
    let result;
    try {
      result = await privileged(startScript({
        seed, logFile, logOwner, scriptLog,
        source: binary.path, program: programPath, rootDir, home, config: configPath, stage: stagePath, owner, serverPid,
        binarySha: asset.binary_sha256, binarySize: asset.binary_size, configSha: crypto.createHash('sha256').update(text).digest('hex'),
      }));
    } catch (error) { removeConfig(); fail('TUN_START_FAILED', 'authorization', exceptionOf(error)); return; }
    const last = result && result.ok ? String(result.stdout).split('\n').pop().trim() : '';
    const pid = Number.parseInt(last, 10);
    const started = Boolean(result && result.ok && Number.isInteger(pid) && pid >= 2);
    if (!(result && result.cancelled)) {
      done(result && Number.isInteger(result.number) && !result.ok ? `answered, error ${result.number}` : 'answered');
      const marks = readMarks(scriptLog, since);
      const said = last === 'TUN_CORE_VERIFY_FAILED' ? 'a check failed' : (started ? 'pid' : (last ? 'other output' : 'no output'));
      const lines = (result && result.lines ? result.lines : [result && !result.ok ? result.message : '']).filter(Boolean).join(' | ');
      trace('script', { result: started ? 'ok' : 'failed', ...(started ? { pid } : {}), ...(result && Number.isInteger(result.number) ? { number: result.number } : {}), info: `${said}${marks ? `; steps: ${marks}` : ''}`, ...(lines ? { output: lines } : {}) });
    }
    if (last === 'TUN_CORE_VERIFY_FAILED') { removeConfig(); fail('TUN_CORE_VERIFY_FAILED', 'verify'); return; }
    if (!Number.isInteger(pid) || pid < 2) {
      removeConfig();
      if (result && result.ok) fail('TUN_START_FAILED', 'script', { message: 'The script gave no process id' });
      else fail(result && result.cancelled ? 'TUN_NOT_AUTHORIZED' : 'TUN_START_FAILED', promptStep(result), result || {});
      return;
    }
    const run = { pid, program: programPath, port, secret, startedAt: now(), ready: false };
    state.run = run;
    try { fs.writeFileSync(pidPath, `${JSON.stringify({ pid, binary: programPath, port })}\n`, { mode: 0o600 }); } catch { /* the watch of the shell still ends it */ }
    if (!(await waitReady(run)) && state.run === run) await giveUp(run);
  }

  // Stops the core through the administrator prompt; the state is `off` when it is gone, `failed` (TUN_STOP_FAILED) when it still runs.
  async function stopRun(run) {
    state.attempted = true;
    const command = commandFor(run.program);
    trace('stop', { pid: run.pid });
    if (commandOf(run.pid) === command) {
      const done = begin('authorization', 'asked');
      const since = Date.now() - 2000;
      const result = await privileged(stopScript({ pid: run.pid, command, scriptLog }));
      if (result && !result.cancelled) {
        const marks = readMarks(scriptLog, since);
        done(`answered${marks ? `; steps: ${marks}` : ''}`);
      }
      if (!result || !result.ok) { fail('TUN_STOP_FAILED', promptStep(result), result || {}); return; }
      if (commandOf(run.pid) === command) { fail('TUN_STOP_FAILED', 'verify', { message: 'The core still runs' }); return; }
    }
    if (state.run === run) state.run = null;
    removePid();
    removeConfig();
    clear('off');
    trace('stopped');
  }

  // One look per tick. `wanted`: the person wants the mode; `canStart`: the proxy core is ready; `profile`: { text }. Starting and stopping are slow (a prompt waits
  // for a person), so they run in the background; `idle()` is that work, for the tests.
  function sync({ wanted, canStart = true, profile }) {
    if (!supported()) { state.state = 'unsupported'; if (!state.run) { state.error = null; state.failure = null; } return; }
    if (state.busy) return;
    const run = state.run;
    if (run && commandOf(run.pid) !== commandFor(run.program)) { // the core ended on its own
      state.run = null;
      removePid();
      removeConfig();
      trace('core-ended', { output: readCoreTail(logFile) });
      if (wanted) fail('TUN_START_FAILED', 'ready', { message: 'The core ended', output: readCoreError(logFile) }); else clear('off');
      return;
    }
    let work = null;
    if (run && !run.ready) work = async () => { if (!(await waitReady(run)) && state.run === run) await giveUp(run); };
    else if (run && !wanted && !state.attempted) work = () => stopRun(run);
    else if (!run && wanted && canStart && !state.attempted && profile && profile.text) { clear('starting'); work = () => start(profile); }
    else if (!run && !wanted && state.state !== 'failed') clear('off');
    if (!work) return;
    state.busy = Promise.resolve().then(work).catch(error => { fail(run && !wanted ? 'TUN_STOP_FAILED' : 'TUN_START_FAILED', 'internal', exceptionOf(error)); }).finally(() => { state.busy = null; });
  }

  // A failed state also says the `step` and, from the password prompt, AppleScript's error `number`.
  const status = () => (supported() ? { state: state.state, error: state.error, ...(state.state === 'failed' ? state.failure : {}) } : { state: 'unsupported', error: null });

  return { status, supported, request, check, adopt, sync, idle: () => state.busy || Promise.resolve(), get running() { return Boolean(state.run); }, get ready() { return Boolean(state.run && state.run.ready); }, paths: { home, configPath, pidPath, stagePath, programPath, rootDir, logFile, scriptLog } };
}

module.exports = { createTunCore, collectExcludes, startScript, prepareScript, launchScript, ROOT_DIR, stopScript, privilegedDefault, promptFailure, safeMessage, seedFiles, cleanCoreText, readCoreError, readCoreTail, readMarks, shQuote, asQuote };
