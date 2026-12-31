'use strict';
// Updates are prepared in the background; a restart is the person's ("Updates are prepared in the background" in docs/design/update-check-and-versions.md).
// "Prepared" means: the objects of the announced commit are in this checkout, verified the way Apply verifies them, and kept under the ref PREPARED_REF; when
// its dependencies differ, npm's cache has them. HEAD, the working tree and node_modules are never touched. Everything is injected (git, the database, the
// timers), so this module has no process of its own and a test drives it with a temporary repository.
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { validateVersionManifest, compareSemver } = require('../lib/version-utils');
const { requiresRestart, runtimeMetadata } = require('../lib/update-impact');
const { trackedChanges, dirtyError } = require('../lib/git-update-workspace');
const { runningTests } = require('../lib/data-home');

const SETTING_KEY = 'update_background_v1'; // "Download updates in the background", per engine
const RECORD_KEY = 'update_prepared_v1'; // what is prepared and whether its dependencies were fetched
const PREPARED_REF = 'refs/t-agent/update-prepared';
const FIRST_MS = 2 * 60_000;
const EVERY_MS = 30 * 60_000;
const JITTER_MS = 3 * 60_000;
const MAX_ATTEMPTS = 3;
// A retry cannot fix these: a person has to look at the checkout (the same as "Update all").
const PERMANENT = new Set(['WORKTREE_DIRTY', 'BRANCH_DIVERGED', 'NO_GIT_CHANGES']);
// Whether the update code may fetch into and write refs of the checkout it runs from. Never under a test or in CI: a test server started in a worktree that
// is behind the remote would fetch into the developer's repository (the worktrees share one .git), keep a ref there and run npm. A test that exercises this
// on purpose, in a repository of its own, sets TA_UPDATE_IN_TESTS=1.
function updatesMayTouchCheckout(env = process.env, argv = process.argv) {
  if (env.TA_UPDATE_IN_TESTS === '1') return true;
  if (env.NODE_ENV === 'test' || runningTests(env, argv)) return false;
  return !(env.CI && env.CI !== 'false' && env.CI !== '0');
}
const codeOf = error => (error && /^[A-Z0-9_]+$/.test(error.message || '') ? error.message : 'UPDATE_PREPARE_FAILED');
// The temporary folders of the dependency pre-fetch carry the process id of the service that made them.
const PREFETCH_PREFIX = 't-agent-update-deps-';
const processAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
// Removes the folders a service left behind when it died. Called at the start: nothing of this process is under way yet, so its own id counts as left
// behind too (ids are reused). A folder of another running engine on this computer stays.
function removeStalePrefetchFolders(dir, { self = process.pid, alive = processAlive } = {}) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    const pid = Number((new RegExp(`^${PREFETCH_PREFIX}(\\d+)-`).exec(name) || [])[1]);
    if (!pid || (pid !== self && alive(pid))) continue;
    try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /* the next start tries again */ }
  }
}

function createUpdatePrepare({
  db, git, isGit, runningCommit = null, remote = 'origin', branch = 'main',
  prefetch, allowed = () => updatesMayTouchCheckout(), busy = () => false, log = () => {}, checksEnabled = true, lastCheckedAt = () => null, check = async () => {}, state = () => ({}),
  onReady = () => {},
  now = () => Date.now(), random = Math.random, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = handle => clearTimeout(handle),
}) {
  let running = null;
  let timer = null;
  let started = false;
  let attempts = null; // { version, count, gave_up, code }
  let fetching = null; // the AbortController of the preparation under way: it ends the dependency pre-fetch

  const hurry = () => { fetching?.abort(); };
  // Only a Git install, and only where the checkout may be written: else nothing is ever prepared, and the state says it is not supported.
  const supported = () => allowed() && isGit();

  const parsed = row => { try { return JSON.parse(row?.value || 'null'); } catch { return null; } };
  const writeSetting = value => db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(SETTING_KEY, JSON.stringify(value));
  const writeRecord = value => db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(RECORD_KEY, JSON.stringify(value));

  const enabled = () => parsed(db.prepare('SELECT value FROM system_state WHERE key = ?').get(SETTING_KEY))?.enabled !== false;
  // The stored row: { prepared: { version, commit, at, deps, restart_required } | null, deps: { version, result } | null }.
  const stored = () => parsed(db.prepare('SELECT value FROM system_state WHERE key = ?').get(RECORD_KEY)) || {};
  let record = stored().prepared || null;
  let verified = false; // the record was checked against the ref in this process
  const setRecord = next => { record = next; verified = Boolean(next); writeRecord({ ...stored(), prepared: next }); };

  const sha = async name => String(await git(['rev-parse', '--verify', `${name}^{commit}`])).trim();
  const versionOf = async commit => validateVersionManifest(JSON.parse(await git(['show', `${commit}:VERSION.json`]))).app_version;
  // Behind the commit and nothing of its own: what a fast-forward needs.
  async function ahead(commit) {
    const [own, incoming] = String(await git(['rev-list', '--left-right', '--count', `HEAD...${commit}`])).split(/\s+/).map(Number);
    if (own > 0) throw new Error('BRANCH_DIVERGED');
    if (!incoming) throw new Error('NO_GIT_CHANGES');
  }

  async function drop() {
    const had = record;
    record = null;
    verified = false;
    if (had || stored().prepared) writeRecord({ ...stored(), prepared: null });
    if (!allowed()) return;
    try { await git(['update-ref', '-d', PREPARED_REF]); } catch { /* there was none */ }
  }

  // The prepared update of `version`, only while the ref still holds that commit and it is still a fast-forward; else null.
  async function ready(version) {
    const prepared = record;
    if (!prepared || prepared.version !== version) return null;
    try {
      if (await sha(PREPARED_REF) !== prepared.commit) throw new Error('PREPARED_REF_MOVED');
      await ahead(prepared.commit);
      return prepared;
    } catch {
      await drop();
      return null;
    }
  }

  // After a restart: what the ref holds, when it is still newer than HEAD and still the announced version; anything else is dropped.
  async function restore() {
    if (!supported()) return;
    if (!enabled()) { await drop(); return; }
    let commit;
    try { commit = await sha(PREPARED_REF); } catch { if (record) await drop(); return; }
    try {
      const version = await versionOf(commit);
      await ahead(commit);
      const announced = state().remote_version;
      if (announced && announced !== version) throw new Error('SUPERSEDED');
      const known = stored().prepared;
      // Asked again: the stored answer was about the commit an earlier process was running.
      const restartRequired = await requiresRestart(git, runningCommit, commit);
      if (known && known.commit === commit) setRecord({ ...known, restart_required: restartRequired });
      else setRecord({ version, commit, at: new Date(now()).toISOString(), deps: 'skipped', restart_required: restartRequired });
    } catch { await drop(); }
  }

  // Fetches the packages of the new lock file into npm's cache, at most once a version.
  async function dependencies(commit, version, signal) {
    const lockOf = async rev => runtimeMetadata('package-lock.json', await git(['show', `${rev}:package-lock.json`]));
    let same = false;
    try { same = isDeepStrictEqual(await lockOf(runningCommit || 'HEAD'), await lockOf(commit)); } catch { /* unreadable: treated as different */ }
    if (same) return 'none';
    const tried = stored().deps;
    if (tried && tried.version === version) return tried.result;
    if (signal.aborted) return 'skipped';
    const note = result => writeRecord({ ...stored(), deps: { version, result } });
    note('skipped'); // written before the start, so an interrupted fetch is not started again
    try {
      await prefetch(commit, signal);
      note('cached');
      return 'cached';
    } catch (error) {
      log(`The new dependencies could not be fetched ahead (${codeOf(error)}); the restart installs them`);
      return 'skipped';
    }
  }

  async function work(version, source) {
    const abort = new AbortController();
    fetching = abort;
    try {
      const target = source && source.from && source.from.source === 'main' ? source.commit : `${remote}/${branch}`;
      if (!target) throw new Error('NO_GIT_CHANGES');
      const commit = await sha(target);
      if (await versionOf(commit) !== version) throw new Error('VERSION_SOURCE_MISMATCH');
      await ahead(commit);
      const changes = await trackedChanges(git);
      if (changes.length) throw dirtyError(changes);
      await git(['update-ref', PREPARED_REF, commit]);
      const restartRequired = await requiresRestart(git, runningCommit, commit);
      const deps = restartRequired ? await dependencies(commit, version, abort.signal) : 'none';
      if (!enabled()) { await drop(); return; }
      setRecord({ version, commit, at: new Date(now()).toISOString(), deps, restart_required: restartRequired });
      attempts = null;
      log(`v${version} is downloaded and ready (dependencies: ${deps})`);
    } catch (error) {
      const code = codeOf(error);
      const count = (attempts && attempts.version === version ? attempts.count : 0) + 1;
      attempts = { version, count, code, gave_up: PERMANENT.has(code) || count >= MAX_ATTEMPTS };
      await drop();
      log(`v${version} could not be downloaded ahead: ${code}${attempts.gave_up ? '' : '; tried again at the next check'}`);
    } finally {
      fetching = null;
    }
  }

  // After every look that leaves a verified preparation, `onReady` is told (services/update-manager.js installs one that needs no restart).
  function prepare(source) {
    const job = step(source);
    void job.then(() => {
      if (running || !record || !verified) return;
      try { onReady(); } catch (error) { log(`The downloaded version could not be installed: ${codeOf(error)}`); }
    });
    return job;
  }

  // Called after a check that worked. Resolves when there is nothing (more) to do. One preparation at a time; `preparing` is true from this call on.
  function step(source) {
    if (running) return running;
    if (!supported() || !enabled() || busy()) return Promise.resolve();
    const { status, remote_version: version } = state();
    // A check that failed, or an update that is blocked, says nothing about what is announced: what is prepared stays.
    if (!['available', 'current', 'local_newer', 'restart_pending'].includes(status)) return Promise.resolve();
    const available = status === 'available' && Boolean(version);
    if (record && (!available || record.version !== version)) return run(async () => { await drop(); if (available) await work(version, source); });
    if (!available || (attempts && attempts.version === version && attempts.gave_up)) return Promise.resolve();
    if (record && verified) return Promise.resolve();
    return run(async () => { if (!await ready(version)) await work(version, source); });
  }
  function run(job) {
    running = job().catch(error => log(`Background download failed: ${codeOf(error)}`)).finally(() => { running = null; });
    return running;
  }

  // ---- The engine's own look, only while the setting is on. ----
  function schedule(delay) {
    timer = setTimer(() => {
      timer = null;
      void tick().finally(() => { if (started && enabled() && !timer) schedule(EVERY_MS + Math.floor(random() * JITTER_MS)); });
    }, delay);
    timer?.unref?.();
  }
  async function tick() {
    const last = Date.parse(lastCheckedAt() || '');
    try { if (!(now() - last < EVERY_MS / 2)) await check(); } catch { /* the check says why; the next one tries again */ }
    await prepare(state().checked_source);
  }
  function start() {
    started = true;
    if (!checksEnabled || !supported() || !enabled() || timer) return;
    schedule(FIRST_MS);
  }
  function stop() {
    hurry();
    if (timer) clearTimer(timer);
    timer = null;
  }
  async function setEnabled(value) {
    writeSetting({ enabled: Boolean(value) });
    attempts = null;
    if (value) { if (started) start(); return; }
    stop();
    await drop();
  }

  // What the update status says. `local` is the version on disk: an update that was merged is not "prepared" any more.
  function publicState(local) {
    const fresh = record && verified && local && compareSemver(record.version, local) > 0 && enabled();
    return {
      prepared: fresh ? { ...record } : null,
      preparing: Boolean(running),
      prepare_error: attempts && attempts.version === state().remote_version ? attempts.code : null,
      background_updates: { enabled: enabled(), supported: supported() },
    };
  }

  return { enabled, supported, setEnabled, prepare, ready, restore, drop, start, stop, hurry, publicState, running: () => running };
}

module.exports = { PERMANENT, createUpdatePrepare, updatesMayTouchCheckout, removeStalePrefetchFolders, PREFETCH_PREFIX, SETTING_KEY, RECORD_KEY, PREPARED_REF, FIRST_MS, EVERY_MS, JITTER_MS, MAX_ATTEMPTS };
