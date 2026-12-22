'use strict';
// Keeps the installed copy of Claude Code (lib/claude-managed.js) at T-Agent's pinned version ("Claude Code of T-Agent" in docs/design/agent-homes.md). It
// also holds the one install that runs and the message of the last failed one, so the page shows the same state whether the person or T-Agent started it.
// An automatic install happens only when this computer already has a copy at another version, it is the chosen one, no operator override applies and the switch
// is on. server.js calls start(); a failure is tried again after 6 hours and then every 24 hours. Timers, `install` and `log` are replaceable in tests.
const managed = require('./claude-managed');

const START_DELAY_MS = 5_000;
const RETRY_MS = 6 * 60 * 60_000;
const DAILY_MS = 24 * 60 * 60_000;

function createUpdater({ home, env = process.env, install = managed.install, setTimer = setTimeout, clearTimer = clearTimeout, log = message => console.log(message) } = {}) {
  let running = null;
  let failure = '';
  let timer = null;
  let started = false;
  let failures = 0;

  const installing = () => Boolean(running) || managed.isInstalling();
  // Whether T-Agent would install the pinned version by itself now.
  function wanted() {
    const version = managed.installedVersion({ home });
    return Boolean(version) && version !== managed.PINNED_VERSION && managed.sourceChoice({ home }) === 'managed' && !managed.overridden(env) && managed.autoUpdate({ home });
  }
  // Installs the pinned version; a call while one runs gets that one.
  function update() {
    if (running) return running;
    failure = '';
    let job;
    try { job = Promise.resolve(install({ home, env })); } catch (error) { job = Promise.reject(error); }
    running = job.catch(error => {
      failure = error && error.message ? String(error.message).slice(0, 400) : 'Claude Code could not be installed.';
      throw error;
    }).finally(() => { running = null; });
    return running;
  }
  function schedule(delay) {
    clearTimer(timer);
    timer = setTimer(() => { timer = null; void check(); }, delay);
    timer?.unref?.();
  }
  // One automatic try, when one is wanted -> whether it installed.
  function check() {
    clearTimer(timer);
    timer = null;
    if (!wanted()) return Promise.resolve(false);
    const from = managed.installedVersion({ home });
    const to = managed.PINNED_VERSION;
    log(`Claude Code: updating T-Agent's copy from ${from} to ${to}.`);
    return update().then(() => {
      failures = 0;
      log(`Claude Code: T-Agent's copy is now ${to}.`);
      return true;
    }, error => {
      log(`Claude Code: the update from ${from} to ${to} failed (${(error && error.code) || 'error'}).`);
      schedule(failures ? DAILY_MS : RETRY_MS);
      failures += 1;
      return false;
    });
  }
  function start() {
    if (started) return;
    started = true;
    schedule(START_DELAY_MS);
  }
  // After the person changed a choice: a started updater looks again at once.
  const recheck = () => { if (started) void check(); };

  return { start, check, recheck, update, wanted, installing, failure: () => failure };
}

let instance = null;
// The updater of the running server: the routes and server.js use this one.
const shared = () => { instance = instance || createUpdater(); return instance; };

module.exports = { createUpdater, shared, START_DELAY_MS, RETRY_MS, DAILY_MS };
