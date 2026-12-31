const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const path = require('path');
const https = require('https');
const { githubRequestOptions } = require('../lib/local-proxy');
const { execFileSync } = require('child_process');
const { logUpdate, recentLog, clearLog, runUpdateCommand, runWithProgress } = require('../lib/update-command');
const { requiresRestart } = require('../lib/update-impact');
const db = require('../db');
const config = require('../config');
const {
  compareSemver,
  githubVersionUrlFromRemote,
  githubVersionUrlFromRepository,
  validateGithubVersionUrl,
  validateVersionManifest,
} = require('../lib/version-utils');
const { copyRelease, stageArchive, stageGithubArchive } = require('./archive-updater');
const { createUpdateSource } = require('./update-source');
const { PERMANENT, MAX_ATTEMPTS, createUpdatePrepare, updatesMayTouchCheckout, removeStalePrefetchFolders, PREFETCH_PREFIX } = require('./update-prepare');
const { createUpdateNotes } = require('./update-notes');
const { prepareWorkspace, trackedChanges, dirtyError } = require('../lib/git-update-workspace');
const { createUpdateWhenIdle, RESTART_REQUIRED, DEFAULT_QUIET_MS } = require('./update-when-idle');
const { detectSupervisor } = require('../lib/update-supervisor');
const { createServerRestart } = require('../lib/server-restart');
const { pruneBackups } = require('../lib/backup-retention');
const { classifyCheckError, githubUnreadable, withDeadline } = require('../lib/update-check-error');

const projectRoot = path.resolve(__dirname, '..');
const runningCommit = (() => {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
})();
const versionPath = path.join(projectRoot, 'VERSION.json');
const stateKey = 'update_state';
const MAX_RESPONSE_BYTES = 16 * 1024;
const HTTP_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
// Time limits of the network steps of a check ("A check that fails" in docs/design/update-check-and-versions.md). Without them a computer that cannot reach GitHub
// kept the page on "Checking..." for minutes. `git fetch`: the command ends after FETCH_TIMEOUT_MS, and git itself gives up when the transfer stays under 1 KB/s
// for FETCH_LOW_SPEED_SECONDS; the check also stops waiting FETCH_GRACE_MS later even if the command does not end. A manifest request: 10 s of silence (HTTP_TIMEOUT_MS),
// and MANIFEST_DEADLINE_MS for the whole request with its redirects.
const FETCH_TIMEOUT_MS = 45_000;
const FETCH_LOW_SPEED_SECONDS = 30;
const FETCH_GRACE_MS = 5_000;
const MANIFEST_DEADLINE_MS = 15_000;
const CHECK_FETCH_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_HTTP_LOW_SPEED_LIMIT: '1000', GIT_HTTP_LOW_SPEED_TIME: String(FETCH_LOW_SPEED_SECONDS) };

function defaultState() {
  return {
    status: 'idle',
    local_version: null,
    remote_version: null,
    last_checked_at: null, // the last check that worked; a failed try leaves it alone
    last_check_failed_at: null, // the last check that failed since then; null after a check that worked
    last_good_status: null, // the status of the last check that worked (available, current, ...), kept while a later check fails
    error: null,
    error_cause: null, // a failed check: the specific code behind UPDATE_CHECK_NETWORK / UPDATE_CHECK_FAILED, for diagnosis
    error_details: null,
    notice_version: null,
    manifest_etag: null,
    manifest_last_modified: null,
    remote_manifest: null,
    source: null, // where the last check looked: 'main' or 'github' (services/update-source.js)
    source_engine: null, // the main engine's name
    source_engine_id: null, // and its instance id, by which the page finds its row among the linked engines
    source_note: null, // why that source: CHOSEN, NO_MAIN, SELF, MAIN_CANNOT_SERVE (GitHub), GITHUB_UNREADABLE (the main engine)
    stage: null,
    message: null,
    restart_pending: false,
    restart_target: null,
    running_version: null,
    updated_at: new Date().toISOString(),
  };
}

function readPersistedState() {
  const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(stateKey);
  if (!row) return defaultState();
  try {
    const persisted = JSON.parse(row.value);
    if (persisted.status === 'updating') {
      persisted.status = persisted.stage === 'restarting' ? 'current' : 'failed';
      persisted.message = persisted.stage === 'restarting' ? 'Update complete' : 'The last update was interrupted unexpectedly';
      persisted.error = persisted.stage === 'restarting' ? null : 'UPDATE_INTERRUPTED';
      persisted.stage = null;
    }
    if (persisted.status === 'restart_pending') {
      persisted.status = 'current';
      persisted.restart_pending = false;
      persisted.message = 'Already up to date';
    }
    return { ...defaultState(), ...persisted };
  }
  catch { return defaultState(); }
}

let state = readPersistedState();
const updateSource = createUpdateSource({ db });
// The source of the last check that reached its source, for the apply that follows it: { from, commit }. An update takes target and files from this one.
let checkedSource = null;
let checkPromise = null;
let applyPromise = null;
// A restart for code already on disk is being prepared (npm ci, node-pty): it holds the update lock like applyPromise.
let restartPromise = null;
let timer = null;

function saveState(patch) {
  if (patch.stage && patch.stage !== state.stage) logUpdate(patch.stage, patch.message || patch.status);
  if (patch.error) logUpdate('failed', `${patch.error}: ${patch.error_details || patch.message || ''}`);
  state = { ...state, ...patch, updated_at: new Date().toISOString() };
  db.prepare(`
    INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `).run(stateKey, JSON.stringify(state));
  return publicState();
}

function readLocalManifest() {
  const manifest = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
  return validateVersionManifest(manifest);
}

// The version on disk when the process started, i.e. the version this process is actually running.
// Update checks compare the remote version with the on-disk VERSION.json: after a manual git pull or an update that failed halfway, the on-disk code can be newer than the in-memory one,
// and then "restart needed" must be reported separately instead of "up to date".
// Generated once at every process start. The page uses it to tell "the old process has not exited yet" from "the new process is up": the on-disk version is already new before the restart, so it cannot be used for that.
const { bootId } = require('../lib/boot-id'); // the same id the terminal WebSocket tells (lib/boot-id.js)

const runningVersion = (() => {
  try { return readLocalManifest().app_version; } catch { return null; }
})();

function configuredVersionUrl() {
  if (config.githubVersionUrl) {
    const configured = validateGithubVersionUrl(config.githubVersionUrl).toString();
    const canonical = githubVersionUrlFromRepository(config.updateRepository, config.updateRef);
    const rawBase = `https://raw.githubusercontent.com/${config.updateRepository}`;
    const legacyRaw = `${rawBase}/${config.updateRef}/VERSION.json`;
    const explicitRaw = `${rawBase}/refs/heads/${config.updateRef}/VERSION.json`;
    return configured === legacyRaw || configured === explicitRaw ? canonical : configured;
  }
  let remote = '';
  try {
    remote = execFileSync('git', ['config', '--get', `remote.${config.gitRemote}.url`], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 3000,
    }).trim();
  } catch {}
  const derived = githubVersionUrlFromRemote(remote, config.gitBranch)
    || githubVersionUrlFromRepository(config.updateRepository, config.updateRef);
  if (!derived) throw new Error('VERSION_URL_NOT_CONFIGURED');
  return validateGithubVersionUrl(derived).toString();
}

function installationType() {
  return fs.existsSync(path.join(projectRoot, '.git')) ? 'git' : 'archive';
}

function executablePath() {
  return [
    path.dirname(process.execPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    process.env.PATH,
  ].filter(Boolean).join(path.delimiter);
}

function requestManifest(urlValue, headers = {}, redirects = 0) {
  const url = validateGithubVersionUrl(urlValue);
  return new Promise((resolve, reject) => {
    const requestHeaders = {
      Accept: 'application/vnd.github.raw+json',
      'Cache-Control': 'no-cache',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'torin-x-web-update-checker',
      ...headers,
    };
    if (config.githubToken) requestHeaders.Authorization = `Bearer ${config.githubToken}`;
    const req = https.get(url, { headers: requestHeaders, timeout: HTTP_TIMEOUT_MS, ...githubRequestOptions() }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        if (!res.headers.location || redirects >= MAX_REDIRECTS) return reject(new Error('TOO_MANY_REDIRECTS'));
        let next;
        try { next = validateGithubVersionUrl(new URL(res.headers.location, url).toString()).toString(); }
        catch (error) { return reject(error); }
        return resolve(requestManifest(next, headers, redirects + 1));
      }
      if (res.statusCode === 304) {
        res.resume();
        return resolve({ notModified: true, etag: res.headers.etag, lastModified: res.headers['last-modified'] });
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`GITHUB_HTTP_${res.statusCode}`));
      }
      const chunks = [];
      let length = 0;
      res.on('data', chunk => {
        length += chunk.length;
        if (length > MAX_RESPONSE_BYTES) {
          req.destroy(new Error('VERSION_RESPONSE_TOO_LARGE'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          const manifest = validateVersionManifest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          resolve({ manifest, etag: res.headers.etag || null, lastModified: res.headers['last-modified'] || null });
        } catch (error) { reject(error); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('VERSION_REQUEST_TIMEOUT')));
    req.on('error', reject);
  });
}

function safeError(error) {
  const message = String(error && error.message || 'UPDATE_CHECK_FAILED');
  return /^[A-Z0-9_]+$/.test(message) ? message : 'UPDATE_CHECK_FAILED';
}

// `quiet`: the check is not part of an update (the timer, or the page asking). It runs every half hour and nearly always finds nothing, so the starts and
// ends of its Git commands stay out of the service log (they used to be about 14 lines per check); a failure is printed as before.
// A server a test started reads what its checkout already has and fetches nothing ("Where it never runs" in docs/design/update-check-and-versions.md).
const checkoutWritable = () => updatesMayTouchCheckout(process.env, process.argv || []);

async function runCheck({ force = false, quiet = false } = {}) {
  const git = quiet ? quietGit : execGit;
  const local = readLocalManifest();
  const gitInstall = installationType() === 'git';
  let from = await updateSource.resolve();
  const sourceFields = () => ({ source: from.source, source_engine: from.engine ? from.engine.name : null, source_engine_id: from.engine ? from.engine.instance_id : null, source_note: from.note });
  const url = gitInstall || from.source === 'main' ? null : configuredVersionUrl();
  saveState({ status: 'checking', stage: gitInstall ? 'fetching' : 'checking_version', error: null, error_cause: null, error_details: null, local_version: local.app_version, message: null,
    ...sourceFields() });
  if (from.error) throw new Error(from.error);
  let commit = null;
  let result;
  let restartRequired = true;
  let pending = { pending: false, target: null };
  // Whether the workspace code is already newer than the running process (and the change needs a restart to take effect). Auxiliary information; a failure does not affect the check itself.
  const lookForRestart = async () => {
    try { pending = await pendingRestart(git); }
    catch (error) { logUpdate('checking', `Cannot tell whether a restart is needed: ${error.message}`); }
  };
  const readGithub = async () => {
    if (gitInstall) {
      // `+`: the tracking ref follows GitHub also when a bundle of the main engine set it to a commit GitHub does not have.
      if (checkoutWritable()) {
        await withDeadline(
          git(['fetch', config.gitRemote, `+refs/heads/${config.gitBranch}:refs/remotes/${config.gitRemote}/${config.gitBranch}`], FETCH_TIMEOUT_MS, { env: CHECK_FETCH_ENV }),
          FETCH_TIMEOUT_MS + FETCH_GRACE_MS,
        );
      }
      const target = `${config.gitRemote}/${config.gitBranch}`;
      const manifestText = await git(['show', `${target}:VERSION.json`]);
      result = { manifest: validateVersionManifest(JSON.parse(manifestText)) };
      restartRequired = await requiresRestart(git, runningCommit, target);
      await lookForRestart();
    } else {
      pending = await pendingRestart(git);
      const headers = {};
      if (!force && state.manifest_etag) headers['If-None-Match'] = state.manifest_etag;
      if (!force && state.manifest_last_modified) headers['If-Modified-Since'] = state.manifest_last_modified;
      const requestUrl = new URL(url);
      if (force) requestUrl.searchParams.set('_update_check', String(Date.now()));
      result = await withDeadline(requestManifest(requestUrl.toString(), headers), MANIFEST_DEADLINE_MS);
    }
  };
  let offered = from.source === 'main' ? await updateSource.version(from) : null;
  if (!offered) {
    try { await readGithub(); }
    catch (error) {
      // Automatic: the main engine for this check and the update that follows it. When none can serve, GitHub's own error stays.
      const other = githubUnreadable(error) ? await updateSource.fallback() : null;
      if (!other) throw error;
      try { offered = await updateSource.version(other); }
      catch (mainError) {
        logUpdate('checking', `The main engine gives no update either: ${mainError.message}`);
        throw error;
      }
      logUpdate('checking', `GitHub could not be read (${error.message}); this check uses the main engine`);
      from = other;
      saveState(sourceFields());
    }
  }
  const fromMain = from.source === 'main';
  if (fromMain) {
    result = { manifest: offered.manifest };
    // Only a newer version is fetched: a main engine that has not updated yet offers nothing.
    const newer = compareSemver(offered.manifest.app_version, local.app_version) > 0;
    if (gitInstall) {
      if (newer && checkoutWritable()) commit = await updateSource.fetchCommit(git, from, offered, { remote: config.gitRemote, branch: config.gitBranch });
      restartRequired = await requiresRestart(git, runningCommit, commit || 'HEAD');
      await lookForRestart();
    } else pending = await pendingRestart(git);
  }
  checkedSource = { from, commit };
  const restartPending = pending.pending;
  const remote = result.notModified ? state.remote_manifest : result.manifest;
  if (!remote) throw new Error('VERSION_CACHE_EMPTY');
  validateVersionManifest(remote);
  const comparison = compareSemver(remote.app_version, local.app_version);
  // When an update exists it stays available; when versions match but the running code is older than disk it is restart_pending, not "up to date".
  const status = comparison > 0 ? 'available' : comparison < 0 ? 'local_newer' : (restartPending ? 'restart_pending' : 'current');
  return saveState({
    status,
    stage: null,
    local_version: local.app_version,
    remote_version: remote.app_version,
    restart_required: restartRequired,
    restart_pending: restartPending,
    restart_target: status === 'restart_pending' ? pending.target : null,
    running_version: runningVersion,
    remote_manifest: remote,
    manifest_etag: gitInstall || fromMain ? null : result.etag || state.manifest_etag,
    manifest_last_modified: gitInstall || fromMain ? null : result.lastModified || state.manifest_last_modified,
    last_checked_at: new Date().toISOString(),
    last_check_failed_at: null,
    last_good_status: status,
    error: null,
    error_cause: null,
    error_details: null,
    version_url: fromMain ? null : url || `${config.gitRemote}/${config.gitBranch}:VERSION.json`,
    message: status === 'available' ? 'Update available'
      : status === 'restart_pending' ? `Code was updated to ${local.app_version}, but the service is still running ${runningVersion && runningVersion !== local.app_version ? ` the ${runningVersion}` : 'old'} code; restart the service for it to take effect`
        : status === 'current' ? 'Already up to date' : 'Local version is newer',
  });
}

// Whether the code on disk needs a restart to take effect, and what a restart would load: the HEAD commit (git) or the version on disk (archive).
// A restart for it does nothing when the target is unknown (HEAD could not be read).
async function pendingRestart(git = execGit) {
  if (installationType() !== 'git') {
    const disk = readLocalManifest().app_version;
    const pending = Boolean(runningVersion) && runningVersion !== disk;
    return { pending, target: pending ? disk : null };
  }
  if (!runningCommit || !(await requiresRestart(git, runningCommit, 'HEAD'))) return { pending: false, target: null };
  let head = '';
  try { head = String(await git(['rev-parse', 'HEAD'])).trim(); }
  catch (error) { logUpdate('checking', `Cannot read HEAD: ${error.message}`); }
  return { pending: true, target: head || null };
}

// A check someone asked for (the page, a nudge of a linked engine) downloads a new version at once; the engine's own timer checks leave that to
// services/update-prepare.js (`background`).
async function check({ background = false, ...options } = {}) {
  if (applyPromise || restartPromise) throw new Error('UPDATE_IN_PROGRESS');
  if (!checkPromise) checkPromise = runCheck({ ...options, quiet: true }).catch(error => {
    // One of two short codes for the page (lib/update-check-error.js). The output of the failed command stays in the service log: it is not put into the
    // status, so the page never shows it. The last good result (versions, last_checked_at, last_good_status) stays as it was.
    const { code, cause } = classifyCheckError(error);
    const own = code !== 'UPDATE_CHECK_NETWORK' && code !== 'UPDATE_CHECK_FAILED';
    saveState({ status: 'failed', stage: null, error: code, error_cause: cause, error_details: own ? error.details || null : null, last_check_failed_at: new Date().toISOString(), message: 'Update check failed' });
    throw Object.assign(new Error(code), { cause_code: cause });
  }).finally(() => { checkPromise = null; });
  const answer = await checkPromise;
  if (background || config.updateCheckEnabled === false) return answer;
  void prepareInBackground();
  return publicState();
}

function execGit(args, timeout = 60_000, { quiet = false, silent = false, env = {}, maxBuffer = 1024 * 1024 } = {}) {
  return runUpdateCommand('git', args, {
    cwd: projectRoot,
    env: { ...process.env, ...env, PATH: executablePath() },
    timeout,
    maxBuffer,
  }, { stage: `git:${args[0]}`, errorCode: `GIT_${String(args[0]).toUpperCase()}_FAILED`, quiet, silent });
}
// The same command with its start and end kept out of the service log (see runCheck).
const quietGit = (args, timeout, options) => execGit(args, timeout, { ...options, quiet: true });
// The Git commands of a background download: not in the update log either.
const silentGit = (args, timeout, options) => execGit(args, timeout, { ...options, silent: true });

// npm network requests during an update: few retries and a short timeout, so an unreachable network errors within a minute or two instead of waiting the full 10 minutes.
// Values the user already set in the environment are not overridden. The http log level prints a line for every download so the UI can see it is still moving
// (the progress text, and its "no output for 30s" hint when a download stalls). Those lines are for the Update dialog only: lib/update-command.js keeps them
// in its buffer and out of the service log.
const NPM_UPDATE_ENV = {
  npm_config_fetch_retries: '1',
  npm_config_fetch_retry_mintimeout: '2000',
  npm_config_fetch_retry_maxtimeout: '10000',
  npm_config_fetch_timeout: '60000',
  npm_config_loglevel: 'http',
};

function npmEnv() {
  const env = { ...process.env, PATH: executablePath() };
  for (const [key, value] of Object.entries(NPM_UPDATE_ENV)) if (env[key] === undefined) env[key] = value;
  return env;
}

// What an update installs: the packages the running service needs (`dependencies`), as install.sh does. The dev dependencies are the tools that build the
// page bundles and run the tests (esbuild, React, Material UI, Playwright ...); the bundles under public/js are committed, so an update builds nothing, and
// leaving them out halves the install. test/production-dependencies.test.js fails when a file the service runs needs one of them.
// The service must start with them present as well as absent: the update that brings this code in is run by the previous version, which installs everything.
// npm's own `include=dev` setting (npm_config_include=dev in the service's environment) still wins over --omit, for a checkout that is also developed in.
const NPM_INSTALL_ARGS = ['ci', '--omit=dev', '--ignore-scripts=false'];

function installDependencies() {
  const stage = 'installing';
  return runWithProgress(
    'Installing dependencies',
    onOutput => runUpdateCommand(process.platform === 'win32' ? 'npm.cmd' : 'npm', NPM_INSTALL_ARGS, {
      cwd: projectRoot,
      env: npmEnv(),
      timeout: 10 * 60_000,
      maxBuffer: 2 * 1024 * 1024,
    }, { stage, errorCode: 'NPM_INSTALLING_FAILED', streamOutput: true, onOutput }),
    message => saveState({ status: 'updating', stage, message }),
  );
}

async function runApply({ force = false, expectNoRestart = false } = {}) {
  clearLog();
  saveState({ status: 'updating', stage: 'refreshing_version', error: null, message: 'Confirming the remote version' });
  // A version that was downloaded ahead and is still the announced one is applied as it is, without asking the network again.
  const prepared = force ? null : await preparation.ready(state.remote_version);
  const checked = prepared
    ? { ...publicState(), status: 'available', remote_version: prepared.version, restart_required: prepared.restart_required }
    : await runCheck({ force: true });
  const source = checkedSource;
  if (checked.status !== 'available') {
    // Installed by itself a moment ago (installPrepared), while the person was about to press the button: the update they asked for is done.
    if (!force && checked.status === 'current' && installedByItself && installedByItself === checked.local_version) {
      return saveState({ status: 'current', stage: 'completed', restart_required: false, error: null, error_details: null, message: 'Already up to date' });
    }
    throw new Error('NO_UPDATE_AVAILABLE');
  }
  // The target was re-read just now: an update that was allowed to skip the idle check must not restart because the remote moved meanwhile.
  if (expectNoRestart && checked.restart_required !== false) throw new Error(RESTART_REQUIRED);

  let restartRequired = true;
  if (installationType() === 'archive') await applyArchiveUpdate(checked, source);
  else restartRequired = await applyGitUpdate(checked, force, source, prepared, expectNoRestart);

  if (!restartRequired) {
    await preparation.drop();
    logUpdate('completed', 'Frontend update finished; dependency install, build and service restart skipped, existing shell connections kept');
    return saveState({ status: 'current', stage: 'completed', restart_required: false,
      local_version: checked.remote_version, error: null, error_details: null,
      message: 'Frontend update finished; the service was not restarted and existing shell connections stay open. Refresh the page later to load the new UI.' });
  }

  await installDependencies();
  await verifyNodePty();
  saveState({ status: 'updating', stage: 'restarting', message: 'Update finished, restarting the service' });
  // A non-zero exit code makes both systemd Restart=on-failure and macOS KeepAlive bring the new version up.
  setTimeout(() => process.exit(75), 750).unref();
  return publicState();
}

// The packages of a new version, fetched ahead into npm's cache: an install of its two package files in a temporary folder of its own, without scripts, removed
// afterwards. node_modules of this install is not touched; the install at the restart finds the packages in the cache.
// The same npm, environment (the proxy variables included) and time limit as that install. `signal` ends npm: an Apply that takes over, or the setting
// turned off. The exit of the service ends it too and removes the folder; a folder of a service that died is removed at the next start.
async function prefetchDependencies(commit, signal) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFETCH_PREFIX}${process.pid}-`));
  const onExit = () => {
    preparation.stop();
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* the next start removes it */ }
  };
  process.on('exit', onExit);
  try {
    for (const file of ['package.json', 'package-lock.json']) fs.writeFileSync(path.join(folder, file), `${await silentGit(['show', `${commit}:${file}`])}\n`);
    if (signal.aborted) throw new Error('NPM_PREFETCH_STOPPED');
    await runUpdateCommand(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: folder,
      env: { ...npmEnv(), npm_config_loglevel: 'warn' },
      timeout: 10 * 60_000,
      maxBuffer: 8 * 1024 * 1024,
      signal,
    }, { stage: 'prefetching', errorCode: 'NPM_PREFETCH_FAILED', silent: true });
  } catch (error) {
    // The service log only (redacted by the runner): the update log of the page gets the one line with the code.
    if (!signal.aborted && error.details) console.error('[update] prefetch:', error.details);
    throw error;
  } finally {
    process.removeListener('exit', onExit);
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function verifyNodePty() {
  return runUpdateCommand(process.execPath, [path.join(projectRoot, 'scripts', 'verify-node-pty.js')], {
    cwd: projectRoot,
    env: { ...process.env, PATH: executablePath() },
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  }, { stage: 'verifying_terminal', errorCode: 'NODE_PTY_LOAD_FAILED', streamOutput: true });
}

async function backupDatabase(metadata = {}) {
  const backupDir = require('../lib/data-home').prepare().backupsDir;
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `db-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
  saveState({
    status: 'updating',
    stage: 'backing_up',
    message: 'Backing up the database',
    backup_path: backupPath,
    ...metadata,
  });
  const started = Date.now();
  await db.backup(backupPath);
  logUpdate('backing_up', `Backup finished in ${Date.now() - started}ms: ${backupPath}`);
  // Only after a backup that succeeded. The new one is protected, so it stays even when the clock went back.
  const { removed, kept } = pruneBackups(backupDir, { log: message => logUpdate('backing_up', message), protect: [path.basename(backupPath)] });
  const older = removed.filter(name => name.endsWith('.sqlite')).length;
  if (older) logUpdate('backing_up', `Removed ${older} older ${older === 1 ? 'backup' : 'backups'}, kept ${kept.length}`);
  return backupPath;
}

async function applyGitUpdate(checked, force, source, prepared = null, expectNoRestart = false) {
  saveState({ status: 'updating', stage: 'checking_workspace', message: 'Checking the Git workspace' });
  const changes = await trackedChanges(execGit);
  if (changes.length && !force) throw dirtyError(changes);

  // From the main engine the check that ran just before has fetched and verified the commit; a prepared one is here already.
  const fromMain = checked.source === 'main';
  if (!prepared) {
    saveState({ status: 'updating', stage: 'fetching', message: 'Fetching Git updates' });
    if (!fromMain) await execGit(['fetch', config.gitRemote, `+refs/heads/${config.gitBranch}:refs/remotes/${config.gitRemote}/${config.gitBranch}`]);
  }
  const target = prepared ? prepared.commit : fromMain ? source.commit : `${config.gitRemote}/${config.gitBranch}`;
  if (!target) throw new Error('NO_GIT_CHANGES');
  const remoteVersionText = await execGit(['show', `${target}:VERSION.json`]);
  const targetManifest = validateVersionManifest(JSON.parse(remoteVersionText));
  if (targetManifest.app_version !== checked.remote_version) throw new Error('VERSION_SOURCE_MISMATCH');
  const restartRequired = await requiresRestart(execGit, runningCommit, target);
  saveState({ restart_required: restartRequired });
  if (expectNoRestart && restartRequired) throw new Error(RESTART_REQUIRED); // nothing was changed yet
  const counts = (await execGit(['rev-list', '--left-right', '--count', `HEAD...${target}`])).split(/\s+/).map(Number);
  if (counts[0] > 0) throw new Error('BRANCH_DIVERGED');
  if (!counts[1]) throw new Error('NO_GIT_CHANGES');

  const previousCommit = await execGit(['rev-parse', 'HEAD']);
  await backupDatabase({ previous_commit: previousCommit, install_type: 'git' });
  const codeBackup = await prepareWorkspace(execGit, force);
  if (codeBackup) saveState({ code_backup: codeBackup, message: 'Local changes were backed up to a Git stash' });

  saveState({ status: 'updating', stage: 'merging', message: 'Fast-forwarding the code' });
  await execGit(['merge', '--ff-only', '--no-overwrite-ignore', target]);
  return restartRequired;
}

async function applyArchiveUpdate(checked, source) {
  saveState({ status: 'updating', stage: 'downloading', message: 'Downloading the update package', install_type: 'archive' });
  let staged;
  if (checked.source === 'main') {
    const { from } = source;
    const offered = await updateSource.version(from, { archive: true });
    staged = await stageArchive({ expectedVersion: checked.remote_version, fetchTo: file => updateSource.downloadArchive(from, offered, file) });
  } else {
    staged = await stageGithubArchive({
      repository: config.updateRepository,
      ref: config.updateRef,
      expectedVersion: checked.remote_version,
      token: config.githubToken,
    });
  }
  try {
    await backupDatabase({ previous_version: checked.local_version, install_type: 'archive' });
    saveState({ status: 'updating', stage: 'copying', message: 'Installing the update files' });
    copyRelease(staged.sourceRoot, projectRoot);
  } finally {
    staged.cleanup();
  }
}

async function apply(options = {}) {
  if (applyPromise) return applyPromise;
  // A restart was accepted and the process exits within a second, or a restart is being prepared: an update started now would be cut off halfway.
  // Nothing is saved, the state stays as it is.
  if (serverRestart.pending() || restartPromise) throw Object.assign(new Error('RESTART_PENDING'), { statusCode: 409 });
  // A download that is under way is waited for: the two never run beside each other.
  const downloading = preparation.running();
  // Its Git steps finish; a dependency pre-fetch is ended, since the install of the update does that work.
  preparation.hurry();
  if (downloading) saveState({ status: 'updating', stage: 'waiting_for_download', error: null, message: 'Waiting for the background download to finish' });
  applyPromise = (downloading ? downloading.then(() => runApply(options)) : runApply(options)).catch(error => {
    if (error.message === RESTART_REQUIRED) {
      // The state is what the re-check saved (available); one that applied a prepared version had already said "updating".
      if (state.status === 'updating') saveState({ status: 'available', stage: null, message: 'Update available' });
      throw error;
    }
    saveState({
      status: 'blocked',
      stage: null,
      error: safeError(error),
      error_details: error.details || null,
      message: error.message === 'WORKTREE_DIRTY' ? 'Local uncommitted changes prevent updating' : 'Update blocked',
    });
    throw error;
  }).finally(() => { applyPromise = null; });
  return applyPromise;
}

// The restart for code already on disk (status restart_pending), asked for by "Update all". The idle wait has passed for a quiet window; this checks again that
// `target` is still what a restart would load, makes sure that code can start (npm ci as in runApply when package-lock.json changed since the running
// commit, then node-pty), and asks lib/server-restart.js for the exit, so pending() and the page's reload work as for a restart from the page.
// Resolves { stage: 'stale' } when there is nothing to restart for any more, { stage: 'restarting', version } once the exit is scheduled; throws a code otherwise.
async function prepareRestart(target) {
  let current = null;
  // A git error here says nothing about the new code: no restart now, and the next check decides again.
  try { current = await pendingRestart(); }
  catch (error) { logUpdate('restart', `Cannot tell whether a restart is still needed: ${error.message}`); }
  if (!current || !current.target || current.target !== target) return { stage: 'stale' };
  const pendingState = { status: state.status, message: state.message };
  try {
    clearLog();
    saveState({ status: 'updating', stage: 'preparing_restart', error: null, error_details: null, message: 'Checking that the new code can start' });
    if (installationType() === 'git') {
      const lockChanged = String(await execGit(['diff', '--name-only', runningCommit, 'HEAD', '--', 'package-lock.json'])).trim();
      if (lockChanged) await installDependencies();
    }
    await verifyNodePty();
    saveState({ status: 'updating', stage: 'restarting', message: 'Restarting the service to load the new code' });
    // The handover: the update lock is released and the restart is accepted in the same synchronous step, so nothing can start in between.
    restartPromise = null;
    serverRestart.request();
    return { stage: 'restarting', version: readLocalManifest().app_version };
  } catch (error) {
    // The service keeps running the old code; the status says why it was not restarted.
    saveState({ status: pendingState.status, stage: null, error: safeError(error), error_details: error.details || null, message: pendingState.message });
    throw error;
  }
}

async function restartForPending({ target } = {}) {
  if (applyPromise || restartPromise || preparation.running()) throw new Error('UPDATE_IN_PROGRESS');
  if (serverRestart.pending()) throw new Error('RESTART_PENDING');
  const run = prepareRestart(target).finally(() => { if (restartPromise === run) restartPromise = null; });
  restartPromise = run;
  return run;
}

const supervisor = () => detectSupervisor({ env: process.env, ppid: process.ppid, hasIpc: typeof process.send === 'function', platform: process.platform });

// POST /api/system/restart. The exit and the timer are this module's own, as in runApply, so a test that runs this file in a sandbox sees them.
const serverRestart = createServerRestart({
  supervisor,
  isApplying: () => Boolean(applyPromise || restartPromise),
  bootId,
  log: logUpdate,
  exit: code => process.exit(code),
  schedule: (fn, ms) => setTimeout(fn, ms).unref(),
});

// ---- A version that needs no restart installs by itself ("Updates are prepared in the background" in docs/design/update-check-and-versions.md). ----
// The same apply as a press: database backup, clean-tree check, fast-forward; never forced. Only a Git install where the checkout may be written
// (preparation.supported()), only while the setting is on, never beside another update or restart. A version that fails is tried at most MAX_ATTEMPTS
// times, at least one check interval apart, and not again after a failure a person has to look at.
let tried = null; // { version, count, at, gave_up }, in memory only
let installedByItself = null; // the version
function installPrepared() {
  if (!preparation.supported() || !preparation.enabled()) return;
  if (applyPromise || restartPromise || serverRestart.pending() || preparation.running()) return;
  if (checkPromise) { void checkPromise.then(installPrepared, () => {}); return; }
  if (state.status !== 'available') return;
  let local;
  try { local = readLocalManifest().app_version; } catch { return; }
  const { prepared } = preparation.publicState(local);
  if (!prepared || prepared.restart_required !== false || prepared.version !== state.remote_version) return;
  const known = tried && tried.version === prepared.version ? tried : null;
  if (known && (known.gave_up || Date.now() - known.at < config.updateCheckIntervalMs)) return;
  const attempt = { version: prepared.version, count: (known ? known.count : 0) + 1, at: Date.now(), gave_up: false };
  tried = attempt;
  logUpdate('background', `v${attempt.version} needs no restart: installing it`);
  apply({ expectNoRestart: true }).then(result => {
    if (result && result.stage === 'completed') installedByItself = attempt.version;
  }, error => {
    const code = safeError(error);
    attempt.gave_up = PERMANENT.has(code) || attempt.count >= MAX_ATTEMPTS;
    logUpdate('background', `v${attempt.version} was not installed: ${code}`);
  });
}

// "Download updates in the background" (services/update-prepare.js).
const preparation = createUpdatePrepare({
  db,
  git: silentGit,
  isGit: () => installationType() === 'git',
  allowed: checkoutWritable,
  runningCommit,
  remote: config.gitRemote,
  branch: config.gitBranch,
  prefetch: prefetchDependencies,
  onReady: installPrepared,
  busy: () => Boolean(applyPromise || restartPromise) || serverRestart.pending(),
  log: message => logUpdate('background', message),
  checksEnabled: config.updateCheckEnabled !== false,
  lastCheckedAt: () => state.last_checked_at,
  check: () => check({ background: true }),
  state: () => ({ status: state.status, remote_version: state.remote_version, checked_source: checkedSource }),
});
// One preparation for the newest version that was announced; a version announced while it ran is taken next.
async function prepareInBackground() {
  const version = state.remote_version;
  await preparation.prepare(checkedSource);
  if (state.remote_version !== version) await preparation.prepare(checkedSource);
}
const background = {
  view: () => ({ enabled: preparation.enabled(), supported: preparation.supported() }),
  async set(enabled) {
    await preparation.setEnabled(enabled);
    // Turned on: what is known to be available is downloaded now.
    if (enabled) void prepareInBackground();
    return background.view();
  },
};

// The release notes of the versions after the running one, up to `version` (services/update-notes.js).
const updateNotes = createUpdateNotes({
  // The archive of the version notes grows with every release, so it gets more room than the other commands.
  git: args => silentGit(args, undefined, { maxBuffer: 8 * 1024 * 1024 }),
  isGit: () => installationType() === 'git',
  root: projectRoot,
  runningVersion: () => runningVersion,
  diskVersion: () => { try { return readLocalManifest().app_version; } catch { return null; } },
  revisions: version => {
    const prepared = preparation.publicState(runningVersion).prepared;
    return [prepared && prepared.version === version ? prepared.commit : null, checkedSource && checkedSource.commit, `${config.gitRemote}/${config.gitBranch}`];
  },
});
async function releaseNotes(version) {
  return { version, previous_version: runningVersion, notes: await updateNotes(version) };
}

// "Update all" (updateWhenIdle below): the idle wait that updates or restarts this service once a person asked for it. Nothing starts it by itself.
const idleUpdate = createUpdateWhenIdle({
  updateState: () => state,
  isApplying: () => Boolean(applyPromise || restartPromise),
  restartPending: () => serverRestart.pending(),
  apply,
  restart: restartForPending,
  log: logUpdate,
  supervisor,
  checksEnabled: config.updateCheckEnabled !== false,
  checkIntervalMs: config.updateCheckIntervalMs,
  quietMs: config.updateIdleQuietMs || DEFAULT_QUIET_MS,
  setIntervalFn: (fn, ms) => setInterval(fn, ms),
});

function publicState() {
  let localManifest = null;
  try { localManifest = readLocalManifest(); } catch {}
  return {
    ...state,
    // After the update files are written, and when recovering after a restart, use the actual manifest version, so a state cache never keeps showing the old version.
    local_version: (localManifest && localManifest.app_version) || state.local_version,
    local_manifest: localManifest,
    boot_id: bootId,
    version_url: state.source === 'main' ? null : state.version_url || (() => { try { return configuredVersionUrl(); } catch { return null; } })(),
    install_type: installationType(),
    update_repository: config.updateRepository,
    update_ref: config.updateRef,
    check_interval_seconds: config.updateCheckIntervalMs / 1000,
    log: recentLog(),
    update_when_idle: idleUpdate.publicState(),
    idle: idleUpdate.idleNow(),
    restart_now: serverRestart.support().supported, // a linked engine's page may ask for the restart of code on disk (restartNow)
    ...preparation.publicState((localManifest && localManifest.app_version) || state.local_version),
  };
}

function markNotified(version) {
  if (version && version === state.remote_version) saveState({ notice_version: version });
  return publicState();
}

function start() {
  removeStalePrefetchFolders(os.tmpdir());
  if (!config.updateCheckEnabled || timer) return;
  void preparation.restore().catch(error => console.error('[update-check]', safeError(error))).finally(() => preparation.start());
  const schedule = () => check({ background: true }).catch(error => console.error('[update-check]', safeError(error) + (error.cause_code && error.cause_code !== error.message ? ` (${error.cause_code})` : '')));
  setTimeout(schedule, Math.min(config.updateCheckStartupDelayMs, config.updateCheckIntervalMs)).unref();
  timer = setInterval(schedule, config.updateCheckIntervalMs);
  timer.unref();
}

const setIdleProbe = fn => idleUpdate.setIdleProbe(fn);
// "Update all" of the Update dialog (POST /api/system/update-when-idle and /v1/update/when-idle): check now, then update under the idle rule when a
// person asks. The state says what happens (`update_when_idle.requested`, `state`, `waiting_for`).
async function updateWhenIdle() {
  try { await check({ force: true }); } catch { /* a failed check leaves the last known state, which may still have an update */ }
  const requested = idleUpdate.request();
  return { ...publicState(), requested };
}

// "Restart now" of a linked engine's row (POST /v1/update/restart): load the code already on disk at once, with no idle wait. Refused with a code when
// there is nothing to restart for or it cannot run now; otherwise the restart is prepared in the background (restartForPending).
function restartNow() {
  const refuse = code => Object.assign(new Error(code), { statusCode: 409 });
  if (!serverRestart.support().supported) throw refuse('NO_PROCESS_MANAGER');
  if (applyPromise || restartPromise || preparation.running()) throw refuse('UPDATE_IN_PROGRESS');
  if (serverRestart.pending()) throw refuse('RESTART_PENDING');
  const target = state.status === 'restart_pending' ? state.restart_target : null;
  if (!target) throw refuse('NO_RESTART_NEEDED');
  restartForPending({ target }).catch(error => console.error('[restart-now]', error.message));
}
const restartSupport = () => serverRestart.support();
const requestRestart = () => serverRestart.request();
// True from an accepted restart until the exit, and while a restart is being prepared: POST /api/system/apply-update answers 409 RESTART_PENDING.
const restartPending = () => serverRestart.pending() || Boolean(restartPromise);

module.exports = { apply, check, releaseNotes, markNotified, publicState, readLocalManifest, start, npmEnv, bootId, runningVersion, setIdleProbe, updateWhenIdle, restartNow, restartSupport, requestRestart, restartPending, background };
