// "Update all" of the Update dialog: a person asks this engine to update when nothing is lost by it. See "Update when idle" in docs/design/update-check-and-versions.md.
// Nothing here runs by itself. `request()` is the only way in: it marks the update as asked for and starts a one-minute look that ends as soon as there is nothing
// left to update (or the process ends). Without a request there is no timer and no state.
// An update that needs no restart is applied at once. One that needs a restart waits until lib/update-idle.js has found nothing to lose for a whole quiet window.
// Code on disk that is newer than the running process (status restart_pending, for example after a manual git pull) is loaded the same way: the same wait, then a restart.
// Everything it needs is injected, so it has no database, git or process.exit of its own. Its memory (attempts, given-up targets) lives and dies with the process.
const { idleBlockers } = require('../lib/update-idle');

const TICK_MS = 60_000;
const DEFAULT_QUIET_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
// A retry cannot fix these: a person has to look at the checkout.
const PERMANENT_FAILURES = new Set(['WORKTREE_DIRTY', 'BRANCH_DIVERGED', 'NO_GIT_CHANGES']);
// The remote moved between the decision and the update, and the new target needs a restart: not a failure, the normal waiting starts.
const RESTART_REQUIRED = 'UPDATE_NEEDS_RESTART';
// Something else holds the update lock, or a restart from the page was accepted meanwhile: not a failure of the restart.
const RESTART_BUSY = new Set(['UPDATE_IN_PROGRESS', 'RESTART_PENDING']);
// The answer code of a service that cannot restart itself. It keeps the name older pages and engines know.
const UNSUPPORTED = 'AUTO_UPDATE_UNSUPPORTED';

function createUpdateWhenIdle({
  updateState, isApplying, apply, restart = async () => { throw new Error('RESTART_UNAVAILABLE'); },
  log, supervisor, restartPending = () => false,
  checksEnabled, checkIntervalMs, quietMs = DEFAULT_QUIET_MS,
  now = () => Date.now(), setIntervalFn = setInterval, clearIntervalFn = clearInterval,
}) {
  let probe = null;
  let probeError = null;
  let quietStart = null;
  let quietAction = null; // what the running quiet window is for: 'update' or 'restart'
  let waitingFor = [];
  let lastLogged = null;
  let applying = false;
  let applyingAction = null;
  let ticking = false;
  let timer = null;
  let requested = false;
  let attempts = null; // { version, count, last_at, gave_up, last_error } for the version asked for
  let restartRecord = null; // { target, last_at, gave_up, last_error } for the code on disk asked for

  function support() {
    if (!checksEnabled) return { supported: false, unsupported_reason: 'CHECKS_DISABLED' };
    if (!supervisor()) return { supported: false, unsupported_reason: 'NO_PROCESS_MANAGER' };
    return { supported: true, unsupported_reason: null };
  }

  function logChange(signature, message) {
    if (signature === lastLogged) return;
    lastLogged = signature;
    log('idle', message);
  }

  function clearWait() {
    quietStart = null;
    quietAction = null;
    waitingFor = [];
    probeError = null;
    lastLogged = null;
  }

  function attemptsFor(version) {
    return attempts && attempts.version === version ? attempts : null;
  }

  function restartsFor(target) {
    return target && restartRecord && restartRecord.target === target ? restartRecord : null;
  }

  // The reasons not to restart, or null when they cannot be known (then nothing restarts).
  function readBlockers() {
    if (!probe) {
      probeError = 'IDLE_PROBE_UNAVAILABLE';
      return null;
    }
    try {
      const reasons = idleBlockers(probe(), { quietMs, now: now() });
      probeError = null;
      return reasons;
    } catch (error) {
      console.error('[update-when-idle] idle check failed:', error.message);
      probeError = 'IDLE_PROBE_FAILED';
      return null;
    }
  }

  function noteBlocked(reasons) {
    quietStart = null;
    quietAction = null;
    waitingFor = reasons || [];
    if (!reasons) return logChange(`probe:${probeError}`, `Update when idle: the idle check gave no answer (${probeError}), not restarting`);
    const codes = reasons.map(reason => reason.code).join(', ');
    return logChange(`blocked:${codes}`, `Update when idle: waiting for ${codes}`);
  }

  // The idle gate shared by an update that needs a restart and a restart for code already on disk.
  // True once nothing has blocked for a whole quiet window, `retryAt` has passed, and a last look still finds nothing.
  function quietGate(action, label, retryAt) {
    if (quietAction !== action) { quietStart = null; quietAction = action; }
    const reasons = readBlockers();
    if (!reasons || reasons.length) { noteBlocked(reasons); return false; }
    waitingFor = [];
    if (quietStart === null) {
      quietStart = now();
      quietAction = action;
      logChange(`quiet:${action}`, `Update when idle: quiet window started, restarting for ${label} at ${new Date(quietStart + quietMs).toISOString()} if nothing changes`);
    }
    if (now() - quietStart < quietMs || now() < retryAt) return false;
    // The last look before the restart that ends the terminals.
    const finalReasons = readBlockers();
    if (!finalReasons || finalReasons.length) { noteBlocked(finalReasons); return false; }
    return true;
  }

  async function attempt(version, restartRequired) {
    const previous = attemptsFor(version);
    const count = (previous ? previous.count : 0) + 1;
    attempts = { version, count, last_at: now(), gave_up: false, last_error: null };
    applying = true;
    applyingAction = 'update';
    clearWait();
    log('idle', `Update when idle: applying ${version}, attempt ${count}`);
    let restarting = false;
    try {
      // Never `force`: local changes stop it.
      const result = await apply(restartRequired ? {} : { expectNoRestart: true });
      if (!result || !['restarting', 'completed'].includes(result.stage)) throw new Error('UPDATE_NOT_COMPLETED');
      restarting = result.stage === 'restarting'; // the process exits in a moment: it stays "applying" until then
      attempts = null;
      if (!restarting) stop(); // an update that needs no restart is done; one that restarts ends this process
      log('idle', `Update when idle: finished ${result.remote_version || version}`);
    } catch (error) {
      const message = String(error && error.message || '');
      if (message === RESTART_REQUIRED) {
        attempts = previous;
        log('idle', 'Update when idle: the new version needs a restart, waiting for a quiet time');
        return;
      }
      const code = /^[A-Z0-9_]+$/.test(message) ? message : 'UPDATE_FAILED';
      const gaveUp = PERMANENT_FAILURES.has(code) || count >= MAX_ATTEMPTS;
      attempts = { version, count, last_at: now(), gave_up: gaveUp, last_error: code };
      log('idle', gaveUp ? `Update when idle: stopped for ${version}: ${code}` : `Update when idle: attempt ${count} for ${version} failed: ${code}`);
    } finally {
      applying = restarting;
      if (!restarting) applyingAction = null;
    }
  }

  async function attemptRestart(target) {
    const previous = restartsFor(target);
    restartRecord = { target, last_at: now(), gave_up: false, last_error: null };
    applying = true;
    applyingAction = 'restart';
    clearWait();
    log('idle', `Update when idle: restarting to load ${target}`);
    let restarting = false;
    try {
      // Checks the target again, installs dependencies when the lock file changed, checks node-pty, then asks lib/server-restart.js for the exit.
      const result = await restart({ target });
      if (result && result.stage === 'stale') {
        restartRecord = previous;
        log('idle', 'Update when idle: the code on disk changed or is already running, not restarting');
        return;
      }
      if (!result || result.stage !== 'restarting') throw new Error('RESTART_NOT_COMPLETED');
      restarting = true;
      log('idle', `Update when idle: restarting the service for ${result.version || target}`);
    } catch (error) {
      const message = String(error && error.message || '');
      if (RESTART_BUSY.has(message)) {
        restartRecord = previous;
        log('idle', `Update when idle: not restarting now: ${message}`);
        return;
      }
      // The code on disk cannot start as it is (npm ci or node-pty failed): restarting into it would break the service, so this target is given up.
      const code = /^[A-Z0-9_]+$/.test(message) ? message : 'RESTART_FAILED';
      restartRecord = { ...restartRecord, gave_up: true, last_error: code };
      log('idle', `Update when idle: stopped restarting for ${target}: ${code}`);
    } finally {
      applying = restarting;
      if (!restarting) applyingAction = null;
    }
  }

  async function evaluateUpdate(update) {
    const version = update.remote_version;
    const known = attemptsFor(version);
    if (known && known.gave_up) return clearWait();
    const retryAt = known ? known.last_at + checkIntervalMs : 0;
    if (update.restart_required === false) {
      clearWait();
      if (now() >= retryAt) await attempt(version, false);
      return undefined;
    }
    if (!quietGate('update', version, retryAt)) return undefined;
    return attempt(version, true);
  }

  async function evaluateRestart(update) {
    const target = update.restart_target;
    const record = restartsFor(target);
    if (record && record.gave_up) return clearWait();
    if (!quietGate('restart', target, 0)) return undefined;
    return attemptRestart(target);
  }

  function stop() {
    requested = false;
    attempts = null;
    restartRecord = null;
    clearWait();
    if (timer) { clearIntervalFn(timer); timer = null; }
  }

  async function evaluate() {
    // A restart asked for from the page exits within a second: skip this look, and keep the wait as it is.
    if (restartPending()) return undefined;
    if (!requested) return stop();
    if (!support().supported || isApplying()) return clearWait();
    const update = updateState();
    // An available update goes first: it restarts as well when it needs to.
    if (update.status === 'available' && update.remote_version) return evaluateUpdate(update);
    if (update.status === 'restart_pending' && update.restart_target) return evaluateRestart(update);
    return stop(); // nothing (left) to update: the request is done
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try { await evaluate(); }
    catch (error) { console.error('[update-when-idle]', error.message); }
    finally { ticking = false; }
  }

  // "Update all": apply what is available (or load the code on disk) under the idle rule. Throws when this service cannot restart itself;
  // false when there is nothing to update.
  function request() {
    const { supported, unsupported_reason: reason } = support();
    if (!supported) throw Object.assign(new Error(UNSUPPORTED), { statusCode: 409, reason });
    const update = updateState();
    const due = (update.status === 'available' && update.remote_version) || (update.status === 'restart_pending' && update.restart_target);
    if (!due) return false;
    if (!requested) log('idle', 'Update when idle: asked to update when idle');
    requested = true;
    if (!timer) {
      timer = setIntervalFn(() => void tick(), TICK_MS);
      if (timer && timer.unref) timer.unref();
    }
    void tick();
    return true;
  }

  function setIdleProbe(fn) {
    probe = fn || null;
  }

  // What is to be done about the current status: { state, action, last_error, retryAt }.
  function plan(update) {
    const known = attemptsFor(update.remote_version);
    const pendingAfterFailure = update.status === 'blocked' && Boolean(known);
    if (update.status === 'available' || pendingAfterFailure) {
      const gaveUp = Boolean(known && known.gave_up);
      return { state: gaveUp ? 'gave_up' : 'waiting', action: 'update', last_error: (known && known.last_error) || null, retryAt: known ? known.last_at + checkIntervalMs : 0 };
    }
    if (update.status === 'restart_pending' && update.restart_target) {
      const record = restartsFor(update.restart_target);
      if (record && record.gave_up) return { state: 'gave_up', action: 'restart', last_error: record.last_error, retryAt: 0 };
      return { state: 'waiting', action: 'restart', last_error: null, retryAt: 0 };
    }
    return { state: 'idle', action: null, last_error: null, retryAt: 0 };
  }

  // What "Update all" would wait for before it restarts for the available update, said before anyone asked (the Update dialog's rows). Only when
  // the update needs a restart; nothing when the look gives no answer.
  function blockedBeforeRequest(update) {
    if (requested || !probe || update.status !== 'available' || update.restart_required === false) return [];
    try { return idleBlockers(probe(), { quietMs, now: now() }); }
    catch { return []; }
  }

  // The `idle` of the update status: whether nothing would be lost by a restart right now. `at_idle` null: the check gave no answer (or there is
  // nothing to restart for), which never reads as idle. Restart all (services/restart-all.js) waits for this.
  function idleNow() {
    const update = updateState();
    if (!probe || !['available', 'restart_pending'].includes(update.status)) return { at_idle: null, reasons: [] };
    try {
      const reasons = idleBlockers(probe(), { quietMs, now: now() });
      return { at_idle: reasons.length === 0, reasons };
    } catch {
      return { at_idle: null, reasons: [] };
    }
  }

  // The `update_when_idle` of the update status. `requested` is false (and the state `idle`) until a person pressed "Update all".
  function publicState() {
    const { supported, unsupported_reason: unsupportedReason } = support();
    const next = plan(updateState());
    let current = next.state;
    let action = next.action;
    if (!supported) { current = 'unsupported'; action = null; }
    else if (applying) { current = 'applying'; action = applyingAction; }
    else if (!requested) { current = 'idle'; action = null; }
    const counting = current === 'waiting' && quietStart !== null && quietAction === action;
    const blocked = current === 'idle' ? blockedBeforeRequest(updateState()) : [];
    return {
      ...(blocked.length ? { blocked_by: blocked } : {}),
      requested,
      supported,
      unsupported_reason: unsupportedReason,
      state: current,
      action,
      waiting_for: current === 'waiting' ? waitingFor.map(reason => ({ ...reason })) : [],
      quiet_until: counting ? new Date(Math.max(quietStart + quietMs, next.retryAt)).toISOString() : null,
      last_error: current === 'waiting' || current === 'gave_up' ? next.last_error || probeError : null,
    };
  }

  return { tick, request, setIdleProbe, publicState, idleNow };
}

module.exports = { createUpdateWhenIdle, RESTART_REQUIRED, DEFAULT_QUIET_MS, MAX_ATTEMPTS, TICK_MS, UNSUPPORTED };
