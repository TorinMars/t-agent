// Rebuilds and reinstalls an installed "T-Agent Browser.app" after an update when its build inputs changed. See "Automatic rebuild after an
// update" in docs/design/browser-app-updates.md. The shape is services/mac-app-autobuild.js; what differs:
// - the build needs apps/browser/node_modules (Electron and the packager), so `npm ci` runs there first when it is missing or out of date;
// - the build runs without --install, and the new bundle is installed only while the app is closed (an Electron app keeps loading files from its
//   bundle): until then the state is `ready` and `pgrep` looks every POLL_MS;
// - the signature must not get weaker (saved passwords and cookies are tied to it): an app signed with a certificate is only replaced by a
//   bundle signed with the same authority and identifier.
// The app, while it runs, may ask to restart and update (startUpdate, cancelUpdate, quitting; "Asking to restart, with progress" in the design
// doc; services/browser-app-update-link.js hands it over through two files): the install then runs in two phases, stage and finish.
//
// state(): { state: 'idle'|'waiting'|'installing_tools'|'building'|'ready'|'installing'|'updated'|'failed'|'skipped', at, version, reason,
// step?, percent? (while installing: 'checking'|'copying'|'restarting'), log_tail?, install_dir? } in GET /api/browser-ext as `app_update`; null off macOS. Never runs with NODE_ENV=test, TA_BROWSER_APP_AUTOBUILD=0, in CI, or
// in a server started by hand in a T-Agent terminal (no PM2). It never blocks the start and never throws.
const childProcess = require('node:child_process');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { INFO_KEY, APP_NAME, browserAppSourceHash, runningPattern } = require('../lib/browser-app-source');
const { scrubber, tailOf, reasonOf } = require('./mac-app-autobuild');
const { readPlistWithPlutil } = require('./app-info');

const ROOT = path.resolve(__dirname, '..');
const BUNDLE_ID = 'local.t-agent.browser';
const BUNDLE_NAME = `${APP_NAME}.app`;
const STATE_FILE = 'browser-app-autobuild.json';
const LOCK_FILE = 'browser-app-autobuild.lock';
const DELAY_MS = 90 * 1000;
const POLL_MS = 60 * 1000;
const TOOLS_TIMEOUT_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 20 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const NICENESS = 10;
const EXIT_POLL_MS = 300; // after the app was told to quit
const EXIT_WAIT_MS = 30 * 1000;
const STAGED_NAME = `.${APP_NAME}.app.staged`; // scripts/build-browser-app.js
const OUTPUT_KEEP = 16 * 1024;
const EXIT_APP_RUNNING = 3; // scripts/build-browser-app.js --only-if-closed
const STAGING = /^\.build-browser-([1-9]\d*)$/; // the build script's staging folder in dist/, named after its pid
const STATES = ['idle', 'waiting', 'installing_tools', 'building', 'ready', 'installing', 'updated', 'failed', 'skipped'];
const PROXY_NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];
const HAND_COMMAND = 'npm run build:browser-app -- --install';

// Why the automatic rebuild never runs in this process, or null. Another platform is not a reason here (it is simply idle).
function blockedReason(env) {
  if (env.NODE_ENV === 'test') return 'Off: the server runs in test mode';
  if (['0', 'false', 'off'].includes(String(env.TA_BROWSER_APP_AUTOBUILD || '').trim().toLowerCase())) return 'Off: TA_BROWSER_APP_AUTOBUILD=0';
  if (env.CI && env.CI !== 'false' && env.CI !== '0') return 'Off: the server runs in CI';
  if ((env.TA_PEER_TASK || env.TA_HOOK_TOKEN) && env.pm_id === undefined) return 'Off: the server runs inside a T-Agent terminal';
  return null;
}

// process.arch -> the --arch of the build script; null for one the app is not built for.
const hostArch = arch => (arch === 'arm64' || arch === 'x64' ? arch : null);

// The text of `codesign -dvv` -> { kind: 'certificate'|'adhoc'|'unsigned'|'unknown', authority, identifier }.
function parseSignature(text) {
  const value = String(text || '');
  const identifier = (/^Identifier=(.*)$/m.exec(value) || [])[1] || null;
  if (/code object is not signed at all/.test(value)) return { kind: 'unsigned', authority: null, identifier: null };
  if (/^Signature=adhoc$/m.test(value)) return { kind: 'adhoc', authority: null, identifier };
  const authority = (/^Authority=(.*)$/m.exec(value) || [])[1] || null;
  if (authority && authority !== '(unavailable)') return { kind: 'certificate', authority, identifier };
  return { kind: 'unknown', authority: null, identifier };
}

// Why `built` may not replace an app signed as `installed`, or null.
function signatureProblem(installed, built) {
  if (installed.kind === 'unknown') return `How the installed app is signed could not be read, so the new build was not installed. Run ${HAND_COMMAND} in a terminal once`;
  if (built.kind !== 'certificate' && built.kind !== 'adhoc') return 'The signature of the new build could not be read, so it was not installed';
  if (installed.kind === 'certificate' && !(built.kind === 'certificate' && built.authority === installed.authority && built.identifier === installed.identifier)) {
    return `The new build is not signed like the installed app (the local signing key could not be used by the service), so it was not installed. Run ${HAND_COMMAND} in a terminal once`;
  }
  return null;
}

function createBrowserAppAutobuild({
  dataDir,
  root = ROOT,
  platform = process.platform,
  env = process.env,
  arch = process.arch,
  homedir = () => env.TA_BROWSER_APP_HOME || os.homedir(),
  systemApps = '/Applications',
  tmpdir = os.tmpdir,
  pid = process.pid,
  execPath = process.execPath,
  spawn = childProcess.spawn,
  execFile = childProcess.execFile,
  readPlist = readPlistWithPlutil,
  sourceHash = () => browserAppSourceHash({ root }),
  fs = nodeFs,
  now = Date.now,
  schedule = setTimeout,
  cancel = clearTimeout,
  delayMs = DELAY_MS,
  pollMs = POLL_MS,
  toolsTimeoutMs = TOOLS_TIMEOUT_MS,
  timeoutMs = TIMEOUT_MS,
  isAlive = otherPid => { try { process.kill(otherPid, 0); return true; } catch (error) { return error.code === 'EPERM'; } },
  killGroup = (groupPid, signal) => process.kill(-groupPid, signal),
  log = message => console.warn(message),
} = {}) {
  if (!dataDir) throw new Error('createBrowserAppAutobuild needs the data folder');
  const supported = platform === 'darwin';
  const blocked = blockedReason(env);
  const stateFile = path.join(dataDir, STATE_FILE);
  const lockFile = path.join(dataDir, LOCK_FILE);
  const appDir = path.join(root, 'apps', 'browser');
  const bundle = () => path.join(homedir(), 'Applications', BUNDLE_NAME);
  const distBundle = path.join(root, 'dist', BUNDLE_NAME);
  const executable = app => path.join(app, 'Contents', 'MacOS', APP_NAME);
  const scrub = text => {
    const dir = tmpdir();
    let real = null;
    try { real = fs.realpathSync(dir); } catch { /* none */ }
    return scrubber({ homedir: homedir(), tmpdirs: [dir, real, `/private${dir}`] })(text);
  };
  let current = { state: 'idle', at: null, version: null, reason: blocked || null };
  let hash = null;
  let version = null;
  let timer = null;
  let child = null;
  let stopped = false;
  let buildPid = null; // the running build script, whose staging folder goes when it is ended
  let running = null; // the promise of the step in progress
  let ownLock = false;
  let session = null; // the update the running app asked for: { phase: 'staging'|'staged'|'finishing', cancelled, quitting, deadline, timer }
  const listeners = new Set();
  const stagedPath = () => path.join(path.dirname(bundle()), STAGED_NAME);

  const iso = () => new Date(now()).toISOString();
  function setState(next, { persist = false } = {}) {
    current = {
      state: next.state, at: iso(), version, reason: next.reason || null, ...(next.log_tail ? { log_tail: next.log_tail } : {}),
      ...(next.step ? { step: next.step, percent: next.percent || 0 } : {}),
    };
    if (persist) {
      try {
        fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
        const temp = `${stateFile}.${pid}.tmp`;
        fs.writeFileSync(temp, `${JSON.stringify({ ...current, hash }, null, 2)}\n`, { mode: 0o600 });
        fs.renameSync(temp, stateFile);
      } catch (error) { log(`[browser-app] could not save ${STATE_FILE}: ${error.message}`); }
    }
    for (const listener of listeners) { try { listener(state()); } catch (error) { log(`[browser-app] update listener failed: ${error.message}`); } }
    return current;
  }
  function fail(reason, output) {
    const shown = scrub(reason);
    log(`[browser-app] could not update ${BUNDLE_NAME}: ${shown}`);
    const logTail = output ? scrub(tailOf(output)) : '';
    return setState({ state: 'failed', reason: shown, ...(logTail ? { log_tail: logTail } : {}) }, { persist: true });
  }
  const readJson = file => {
    try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' ? value : null; } catch { return null; }
  };

  // A bundle's { id, hash }, or null when it is not there.
  async function bundleInfo(app) {
    const plist = path.join(app, 'Contents', 'Info.plist');
    if (!fs.existsSync(plist)) return null;
    let info = null;
    try { info = await readPlist(plist); } catch { info = null; }
    return { id: info ? info.CFBundleIdentifier : null, hash: info && typeof info[INFO_KEY] === 'string' ? info[INFO_KEY] : null };
  }

  // What the installed app needs: 'none' (with the state to show) or 'update'.
  async function decide() {
    const app = await bundleInfo(bundle());
    if (!app) {
      if (fs.existsSync(path.join(systemApps, BUNDLE_NAME))) {
        return { action: 'none', state: 'skipped', reason: 'T-Agent Browser in /Applications is not updated automatically; only the one in ~/Applications is' };
      }
      return { action: 'none', state: 'idle', reason: 'Not installed in ~/Applications' };
    }
    if (app.id !== BUNDLE_ID) return { action: 'none', state: 'skipped', reason: `~/Applications/${BUNDLE_NAME} is not this app` };
    if (app.hash === hash) return { action: 'none', state: 'idle', reason: null };
    return { action: 'update' };
  }

  function takeLock() {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = fs.openSync(lockFile, 'wx', 0o600);
        try { fs.writeSync(fd, JSON.stringify({ pid, at: iso() })); } finally { fs.closeSync(fd); }
        ownLock = true;
        return true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const holder = readJson(lockFile);
        const age = holder && holder.at ? now() - Date.parse(holder.at) : Infinity;
        const live = holder && Number.isInteger(holder.pid) && holder.pid !== pid && isAlive(holder.pid);
        // A lock of a process that is gone, or older than the tools and the build can take, is stale.
        if (live && age < toolsTimeoutMs + timeoutMs + 60 * 1000) return false;
        try { fs.rmSync(lockFile, { force: true }); } catch { /* taken again below */ }
      }
    }
    return false;
  }
  function releaseLock() {
    if (!ownLock) return;
    ownLock = false;
    const holder = readJson(lockFile);
    try { if (holder && holder.pid === pid) fs.rmSync(lockFile, { force: true }); } catch { /* already gone */ }
  }

  // Runs a tool and resolves { error, code, stdout, stderr }.
  const tool = (file, args) => new Promise(resolve => {
    const done = (error, stdout, stderr) => resolve({ error, code: error ? error.code : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    try { execFile(file, args, { timeout: 60 * 1000 }, done); } catch (error) { done(error); }
  });
  // Only "no process matches" (exit code 1) counts as closed: when pgrep cannot tell, the app is not replaced.
  async function appRunning() {
    const result = await tool('/usr/bin/pgrep', ['-f', runningPattern(bundle())]);
    return !(result.error && result.code === 1);
  }
  async function signatureOf(app) {
    const result = await tool('/usr/bin/codesign', ['-dvv', app]);
    const text = `${result.stdout}\n${result.stderr}`;
    const signature = parseSignature(text);
    return result.error && signature.kind !== 'unsigned' ? { kind: 'unknown', authority: null, identifier: null } : signature;
  }

  // Whether apps/browser/node_modules holds what package-lock.json names (npm records what it installed in node_modules/.package-lock.json).
  function toolsReady() {
    const lock = readJson(path.join(appDir, 'package-lock.json'));
    const have = readJson(path.join(appDir, 'node_modules', '.package-lock.json'));
    if (!lock || !lock.packages || !have || !have.packages) return false;
    for (const [name, entry] of Object.entries(lock.packages)) {
      if (!name.startsWith('node_modules/')) continue;
      const found = have.packages[name];
      if (!found) { if (entry.optional || entry.devOptional || entry.peer) continue; return false; }
      if (found.version !== entry.version) return false;
    }
    return fs.existsSync(path.join(appDir, 'node_modules', 'electron', 'package.json'))
      && fs.existsSync(path.join(appDir, 'node_modules', '@electron', 'packager', 'dist', 'index.js'));
  }

  // The environment of the children: what the tools need and the proxy settings, nothing else (no tokens of the server).
  function childEnv() {
    const keep = {};
    for (const name of ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'DEVELOPER_DIR', 'TA_BROWSER_APP_HOME', ...PROXY_NAMES]) if (env[name]) keep[name] = env[name];
    if (PROXY_NAMES.some(name => !/^no_proxy$/i.test(name) && env[name])) keep.ELECTRON_GET_USE_PROXY = '1';
    // Node's own folder, so that npm and its scripts find the same node.
    keep.PATH = [env.PATH, path.dirname(execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean).join(':');
    return keep;
  }

  // One command at low priority, as its own process group, with a time limit.
  function runChild(command, { cwd, limitMs, onLine = null }) {
    return new Promise(resolve => {
      let output = '';
      let stderr = '';
      let timedOut = false;
      let finished = false;
      let killTimer = null;
      let partial = '';
      const finish = (code, signal, error) => {
        if (finished) return;
        finished = true;
        if (killTimer) cancel(killTimer);
        child = null;
        resolve({ code, signal, error, timedOut, output, stderr, ok: !error && code === 0 && !timedOut });
      };
      let started;
      try {
        started = spawn('/usr/bin/nice', ['-n', String(NICENESS), ...command], { cwd, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
      } catch (error) { finish(null, null, error); return; }
      child = started;
      const keep = (text, chunk) => (text + chunk).slice(-OUTPUT_KEEP);
      if (started.stdout) started.stdout.on('data', chunk => {
        output = keep(output, chunk);
        if (!onLine) return;
        const lines = (partial + chunk).split('\n');
        partial = lines.pop();
        lines.forEach(onLine);
      });
      if (started.stderr) started.stderr.on('data', chunk => { output = keep(output, chunk); stderr = keep(stderr, chunk); });
      killTimer = schedule(() => {
        timedOut = true;
        try { killGroup(started.pid, 'SIGKILL'); } catch { try { started.kill('SIGKILL'); } catch { /* gone */ } }
      }, limitMs);
      if (killTimer && typeof killTimer.unref === 'function') killTimer.unref();
      started.on('error', error => finish(null, null, error));
      started.on('close', (code, signal) => finish(code, signal, null));
    });
  }
  const whyOf = result => (result.error ? result.error.message
    : reasonOf(result.stderr) || (result.signal ? `stopped by ${result.signal}` : `exit code ${result.code}`));

  const buildScript = path.join(root, 'scripts', 'build-browser-app.js');

  // The bundle already built in dist/ when it can be installed as it is: the wanted source, this Mac's architecture, a signature that will do.
  async function builtBundleReady(buildArch) {
    const built = await bundleInfo(distBundle);
    if (!built || built.id !== BUNDLE_ID || built.hash !== hash) return false;
    const archs = await tool('/usr/bin/lipo', ['-archs', executable(distBundle)]);
    if (archs.error || archs.stdout.trim() !== (buildArch === 'x64' ? 'x86_64' : 'arm64')) return false;
    return !signatureProblem(await signatureOf(bundle()), await signatureOf(distBundle));
  }

  // Removes a staging folder of the build in dist/: only a real folder of that exact name, never through a link.
  function removeStaging(name) {
    const dist = path.dirname(distBundle);
    try {
      if (!STAGING.test(name) || !fs.lstatSync(dist).isDirectory() || !fs.lstatSync(path.join(dist, name)).isDirectory()) return;
      fs.rmSync(path.join(dist, name), { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'ENOENT') log(`[browser-app] could not remove dist/${name}: ${scrub(error.message)}`);
    }
  }
  // What a build that was killed left behind (a few hundred MB): the folders whose process is gone.
  function removeLeftovers() {
    let names = [];
    try { names = fs.readdirSync(path.dirname(distBundle)); } catch { return; }
    for (const name of names) {
      const match = STAGING.exec(name);
      if (match && !isAlive(Number(match[1]))) removeStaging(name);
    }
  }

  // npm ci when needed, then the build. Returns false when it ended in another state.
  async function build(buildArch) {
    removeLeftovers();
    if (!toolsReady()) {
      setState({ state: 'installing_tools' }, { persist: true });
      log('[browser-app] installing the build tools in apps/browser (npm ci)');
      const beside = path.join(path.dirname(execPath), 'npm');
      const npm = fs.existsSync(beside) ? beside : 'npm';
      const result = await runChild([npm, 'ci', '--include=dev', '--no-audit', '--no-fund'], { cwd: appDir, limitMs: toolsTimeoutMs });
      if (stopped) return false;
      if (!result.ok) {
        const why = result.timedOut ? `took longer than ${Math.round(toolsTimeoutMs / 60000)} minutes` : whyOf(result);
        fail(`Could not install the build tools (${why}). To do it by hand: cd apps/browser && npm install`, result.output);
        return false;
      }
    }
    setState({ state: 'building' }, { persist: true });
    log(`[browser-app] building ${BUNDLE_NAME} ${version || ''} for ${buildArch}: its sources changed`);
    const ending = runChild([execPath, buildScript, '--arch', buildArch], { cwd: root, limitMs: timeoutMs });
    buildPid = child ? child.pid : null; // nice execs node: the same pid
    const result = await ending;
    if (stopped) return false;
    if (result.timedOut && buildPid) removeStaging(`.build-browser-${buildPid}`);
    buildPid = null;
    if (!result.ok) {
      fail(result.timedOut ? `The build took longer than ${Math.round(timeoutMs / 60000)} minutes` : whyOf(result), result.output);
      return false;
    }
    const built = await bundleInfo(distBundle);
    if (!built || built.hash !== hash) {
      fail('The build finished, but the new app does not carry the new source hash', result.output);
      return false;
    }
    const problem = signatureProblem(await signatureOf(bundle()), await signatureOf(distBundle));
    if (problem) { fail(problem, result.output); return false; }
    return true;
  }

  function later(ms, step) {
    timer = schedule(() => {
      timer = null;
      running = step().catch(error => fail(error.message)).finally(() => { running = null; });
    }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  // The new bundle waits for the app to be closed.
  function waitForClose() {
    if (stopped) return current;
    if (current.state !== 'ready') setState({ state: 'ready' }, { persist: true });
    later(pollMs, install);
    return current;
  }

  // Installs the built bundle when the app is closed.
  async function install() {
    if (stopped || session) return current;
    const decision = await decide();
    if (decision.action !== 'update') return setState(decision);
    if (await appRunning()) return waitForClose();
    const problem = signatureProblem(await signatureOf(bundle()), await signatureOf(distBundle));
    if (problem) return fail(problem);
    let locked;
    try { locked = takeLock(); } catch (error) { return setState({ state: 'skipped', reason: scrub(`Could not take the build lock: ${error.message}`) }); }
    if (!locked) return waitForClose();
    let result;
    try {
      result = await runChild([execPath, buildScript, '--install-only', '--only-if-closed', '--expect-hash', hash, '--install-dir', path.dirname(bundle())],
        { cwd: root, limitMs: INSTALL_TIMEOUT_MS });
    } finally { releaseLock(); }
    if (stopped) return current;
    if (result.code === EXIT_APP_RUNNING && !result.timedOut) return waitForClose();
    if (!result.ok) return fail(result.timedOut ? 'Installing the new version took too long' : whyOf(result), result.output);
    const after = await bundleInfo(bundle());
    if (!after || after.hash !== hash) return fail('The install finished, but the installed app does not carry the new source hash', result.output);
    log(`[browser-app] ${BUNDLE_NAME} updated to ${version}`);
    return setState({ state: 'updated' }, { persist: true });
  }

  // ---- The update the running app asked for ----------------------------------------------------------------------------------------
  // Removes the staged copy: only a real folder of that exact name, next to the installed app.
  function removeStaged() {
    try {
      const staged = stagedPath();
      if (!fs.lstatSync(staged).isDirectory()) return;
      fs.rmSync(staged, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'ENOENT') log(`[browser-app] could not remove the staged copy: ${scrub(error.message)}`);
    }
  }
  function endSession() {
    if (!session) return;
    if (session.timer) cancel(session.timer);
    session = null;
    releaseLock();
  }
  // The update ends without installing: the staged copy goes, the bundle keeps waiting for the app to close.
  function giveUp(reason) {
    removeStaged();
    endSession();
    if (stopped) return current;
    setState({ state: 'ready', ...(reason ? { reason: scrub(reason) } : {}) }, { persist: true });
    later(pollMs, install);
    return current;
  }
  function giveUpForGood(reason, output) {
    removeStaged();
    endSession();
    return stopped ? current : fail(reason, output);
  }

  // What the stage phase printed: "progress {json}".
  function noteProgress(mine, line) {
    if (session !== mine || mine.cancelled || !line.startsWith('progress ')) return;
    let value = null;
    try { value = JSON.parse(line.slice(9)); } catch { return; }
    const step = value && value.step === 'copying' ? 'copying' : 'checking';
    const percent = step === 'copying' && value.total > 0 ? Math.max(0, Math.min(100, Math.floor((value.copied / value.total) * 100))) : 0;
    if (current.state !== 'installing' || current.step !== step || current.percent !== percent) setState({ state: 'installing', step, percent });
  }

  async function stagePhase(mine) {
    const decision = await decide();
    if (mine.cancelled) return giveUp();
    if (decision.action !== 'update') { removeStaged(); endSession(); return setState(decision); }
    const before = signatureProblem(await signatureOf(bundle()), await signatureOf(distBundle));
    if (mine.cancelled) return giveUp();
    if (before) return giveUpForGood(before);
    const result = await runChild([execPath, buildScript, '--stage-only', '--expect-hash', hash, '--install-dir', path.dirname(bundle())],
      { cwd: root, limitMs: INSTALL_TIMEOUT_MS, onLine: line => noteProgress(mine, line) });
    if (stopped) return current;
    if (mine.cancelled) return giveUp();
    if (!result.ok) return giveUp(result.timedOut ? 'Copying the new version took too long' : whyOf(result));
    // The copy that will be installed, not only the bundle in dist/, must be signed like the installed app.
    const problem = signatureProblem(await signatureOf(bundle()), await signatureOf(stagedPath()));
    if (mine.cancelled) return giveUp();
    if (problem) return giveUpForGood(problem);
    mine.phase = 'staged';
    mine.deadline = now() + EXIT_WAIT_MS;
    setState({ state: 'installing', step: 'restarting', percent: 100 });
    awaitExit(mine);
    return current;
  }

  // Looks every 300 ms whether the app has ended, for 30 s at most (again from the moment it says it quits).
  function awaitExit(mine) {
    mine.timer = schedule(() => {
      mine.timer = null;
      running = (async () => {
        if (session !== mine || stopped) return current;
        if (!await appRunning()) return session === mine ? finishPhase(mine) : current;
        if (session !== mine) return current;
        if (now() >= mine.deadline) return giveUp('T-Agent Browser did not close in time');
        awaitExit(mine);
        return current;
      })().catch(error => giveUp(error.message)).finally(() => { running = null; });
    }, EXIT_POLL_MS);
    if (mine.timer && typeof mine.timer.unref === 'function') mine.timer.unref();
  }

  async function finishPhase(mine) {
    mine.phase = 'finishing';
    const result = await runChild([execPath, buildScript, '--finish-only', '--only-if-closed', '--expect-hash', hash, '--install-dir', path.dirname(bundle())],
      { cwd: root, limitMs: INSTALL_TIMEOUT_MS });
    if (stopped) return current;
    if (result.code === EXIT_APP_RUNNING && !result.timedOut) return giveUp('T-Agent Browser was opened again before the new version was in place');
    if (!result.ok) return giveUpForGood(result.timedOut ? 'Installing the new version took too long' : whyOf(result), result.output);
    const after = await bundleInfo(bundle());
    if (!after || after.hash !== hash) return giveUpForGood('The install finished, but the installed app does not carry the new source hash', result.output);
    endSession();
    log(`[browser-app] ${BUNDLE_NAME} updated to ${version}`);
    return setState({ state: 'updated' }, { persist: true });
  }

  // The app asks to restart and update. Resolves { ok } once the work started (it goes on in the background), or { ok: false, reason }.
  async function startUpdate() {
    if (!supported || stopped) return { ok: false, reason: 'Updates are off' };
    if (session) return { ok: true };
    if (running) await running.catch(() => {});
    if (session) return { ok: true };
    if (current.state !== 'ready' || stopped) return { ok: false, reason: current.reason || 'No new version is waiting' };
    const mine = { phase: 'staging', cancelled: false, quitting: false, deadline: 0, timer: null };
    session = mine;
    let locked;
    try { locked = takeLock(); } catch (error) { session = null; return { ok: false, reason: scrub(`Could not take the build lock: ${error.message}`) }; }
    if (!locked) { session = null; return { ok: false, reason: 'Another T-Agent server is rebuilding the app' }; }
    if (timer) { cancel(timer); timer = null; }
    setState({ state: 'installing', step: 'checking', percent: 0 });
    running = stagePhase(mine).catch(error => giveUp(error.message)).finally(() => { running = null; });
    return { ok: true };
  }

  // Safe until the app was told to quit; then { ok: false }.
  function cancelUpdate() {
    const mine = session;
    if (!mine) return { ok: true };
    if (mine.quitting || mine.phase === 'finishing') return { ok: false, reason: 'The update is already being installed' };
    mine.cancelled = true;
    if (mine.phase === 'staged') giveUp();
    else if (child) {
      try { killGroup(child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    }
    return { ok: true };
  }

  // The app says it quits now for the update: the wait for its end starts again.
  function quitting() {
    const mine = session;
    if (!mine || mine.phase === 'staging' || mine.cancelled) return { ok: false, reason: 'The update was stopped' };
    mine.quitting = true;
    mine.deadline = now() + EXIT_WAIT_MS;
    return { ok: true };
  }

  // What an update that was interrupted (a server that was killed) left next to the installed app.
  function removeStagedLeftover() {
    if (!fs.existsSync(stagedPath())) return;
    try { if (!takeLock()) return; } catch { return; }
    removeStaged();
    releaseLock();
  }

  async function update() {
    if (stopped) return current;
    const decision = await decide();
    if (decision.action !== 'update') return setState(decision);
    const buildArch = hostArch(arch);
    if (!buildArch) return setState({ state: 'skipped', reason: `No build for the architecture ${arch}` });
    let locked;
    try { locked = takeLock(); } catch (error) { return setState({ state: 'skipped', reason: scrub(`Could not take the build lock: ${error.message}`) }); }
    if (!locked) return setState({ state: 'skipped', reason: 'Another T-Agent server is rebuilding the app' });
    let built;
    try { built = await builtBundleReady(buildArch) || await build(buildArch); } finally { releaseLock(); }
    return built && !stopped ? install() : current;
  }

  // After the server listens. Resolves the state once the first look is done; the work itself runs DELAY_MS later.
  async function start() {
    if (!supported) return null;
    if (blocked || stopped || timer || running) return current;
    try {
      const release = readJson(path.join(root, 'VERSION.json'));
      version = (release && release.app_version) || null;
      removeStagedLeftover();
      hash = sourceHash();
      if (!hash) return setState({ state: 'idle', reason: 'The app source is missing from this install' });
      const decision = await decide();
      if (decision.action !== 'update') return setState(decision);
      // A failure for this same source is not tried again; a start with another hash tries once more.
      const record = readJson(stateFile);
      if (record && record.state === 'failed' && record.hash === hash) {
        current = { state: 'failed', at: record.at || null, version: record.version || version, reason: record.reason || null, ...(record.log_tail ? { log_tail: String(record.log_tail) } : {}) };
        return current;
      }
      setState({ state: 'waiting' });
      later(delayMs, update);
      return current;
    } catch (error) {
      log(`[browser-app] automatic rebuild check failed: ${error.message}`);
      return setState({ state: 'skipped', reason: scrub(error.message) });
    }
  }

  // At the server's shutdown (synchronous): a waiting step is dropped, a running command is ended.
  function stop() {
    stopped = true;
    if (timer) { cancel(timer); timer = null; }
    if (child) {
      const ending = child;
      child = null;
      try { killGroup(ending.pid, 'SIGTERM'); } catch { try { ending.kill('SIGTERM'); } catch { /* gone */ } }
      // When it is still writing, the sweep before the next build removes the rest.
      if (ending.pid === buildPid) removeStaging(`.build-browser-${buildPid}`);
    }
    if (session) { if (session.timer) cancel(session.timer); session = null; removeStaged(); }
    releaseLock();
    if (['waiting', 'installing_tools', 'building', 'installing'].includes(current.state)) current = { ...current, state: 'skipped', reason: 'The server stopped first' };
  }

  // install_dir is the folder of the command the page offers after a failure.
  const state = () => (supported ? { ...current, ...(current.state === 'failed' ? { install_dir: root } : {}) } : null);
  const onChange = listener => { listeners.add(listener); return () => listeners.delete(listener); };
  const sourceHashNow = () => hash;
  return {
    start, stop, state, startUpdate, cancelUpdate, quitting, onChange, sourceHash: sourceHashNow, active: () => supported && !blocked,
    idle: () => running || Promise.resolve(current), paths: { stateFile, lockFile },
  };
}

let shared = null;
const setShared = instance => { shared = instance; };
const sharedAutobuild = () => shared;

module.exports = { EXIT_POLL_MS, EXIT_WAIT_MS, STAGED_NAME, createBrowserAppAutobuild, blockedReason, hostArch, parseSignature, signatureProblem, setShared, sharedAutobuild, STATES, DELAY_MS, POLL_MS, TOOLS_TIMEOUT_MS, TIMEOUT_MS, STATE_FILE, LOCK_FILE, NICENESS };
