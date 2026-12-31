// Rebuilds and replaces an installed T-Input.app (the Mac input method) after an update when its sources changed: the rules of
// services/mac-app-autobuild.js (start, delay, lock, time limit, minimal environment, saved failure, off switches; TA_MAC_INPUT_AUTOBUILD=0),
// for ~/Library/Input Methods/T-Input.app. An input method that is not installed stays not installed. See "Updating" in docs/design/input.md.
//
// A running copy built from this change on (its bundle had TAgentSourceHash) ends by itself when it is not in use. An older running copy has no such
// code: it is ended here only while T-Input is not the selected input source (asked of the new binary, `--selected-input-source`), else the state
// says that a restart is needed and it is looked at again every RETRY_MS. state() adds `self_restart`: whether the running copy restarts by itself.
const path = require('node:path');
const { createMacAppAutobuild } = require('./mac-app-autobuild');
const { INFO_KEY, macInputSourceHash } = require('../lib/mac-input-source');

const BUNDLE_ID = 'com.torinmars.inputmethod.TInput';
const APP_NAME = 'T-Input.app';
const STATE_FILE = 'mac-input-autobuild.json';
const RETRY_MS = 65 * 1000;

// Whether T-Input is the selected input source; anything but a clear "no" counts as selected.
const isSelected = ({ execFile, executable }) => new Promise(resolve => {
  try {
    execFile(executable, ['--selected-input-source'], { timeout: 10000 }, (error, stdout) => resolve(Boolean(error) || String(stdout || '').trim() !== 'not-selected'));
  } catch { resolve(true); }
});

function inputTarget({ endProcess, onWaiting }) {
  // `old`: the processes that run a copy from before the replacement; `aware`: whether they end by themselves.
  async function settle(context, old, aware) {
    const running = await context.runningPids();
    const left = old.filter(id => running.includes(id));
    if (!left.length) { context.setCarry({}); return { restart_needed: false }; }
    if (!aware && !await isSelected(context)) {
      for (const id of left) { try { endProcess(id); } catch { /* gone */ } }
      context.setCarry({});
      return { restart_needed: false };
    }
    context.setCarry({ old_pids: left, aware });
    if (!aware) onWaiting();
    return { restart_needed: true, self_restart: aware };
  }
  return {
    label: APP_NAME,
    tag: 'mac-input',
    stateFile: STATE_FILE,
    offVariable: 'TA_MAC_INPUT_AUTOBUILD',
    bundleId: BUNDLE_ID,
    bundleParts: ['Library', 'Input Methods', APP_NAME],
    executable: 'TInput',
    notInstalled: 'Not installed in ~/Library/Input Methods',
    notOurs: `~/Library/Input Methods/${APP_NAME} is not this input method`,
    locked: 'Another T-Agent server is rebuilding an app',
    missingSource: 'The input method source is missing from this install',
    command: root => [path.join(root, 'scripts', 'build-mac-input.js'), '--install'],
    sourceHash: root => macInputSourceHash({ root }),
    envNames: ['T_INPUT_VENDOR'],
    // Kept through a later build, also a failed one: an old copy without the code may still run.
    carry: record => (record && Array.isArray(record.old_pids) && record.aware === false ? { old_pids: record.old_pids, aware: false } : {}),
    async afterInstall(context) {
      const running = await context.runningPids();
      const unaware = context.carry.old_pids || [];
      const aware = Boolean(context.previous && context.previous.hash) && !unaware.some(id => running.includes(id));
      return settle(context, running, aware);
    },
    async resume(context) {
      const old = context.record.old_pids || context.carry.old_pids;
      if (!Array.isArray(old) || !old.length) return null;
      const next = await settle(context, old, context.record.aware === true);
      return next;
    },
  };
}

function createMacInputAutobuild({ endProcess = id => process.kill(id, 'SIGTERM'), retryMs = RETRY_MS, schedule = setTimeout, cancel = clearTimeout, ...options } = {}) {
  let timer = null;
  let stopped = false;
  let service = null;
  // An old copy without the restart code is looked at again until it ended.
  function onWaiting() {
    if (stopped || timer) return;
    timer = schedule(() => {
      timer = null;
      service.refresh().catch(() => {});
    }, retryMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  service = createMacAppAutobuild({ ...options, schedule, cancel, target: inputTarget({ endProcess, onWaiting }) });
  return {
    ...service,
    stop() {
      stopped = true;
      if (timer) { cancel(timer); timer = null; }
      service.stop();
    },
  };
}

let shared = null;
const setShared = instance => { shared = instance; };
const sharedInputAutobuild = () => shared;

module.exports = { createMacInputAutobuild, setShared, sharedInputAutobuild, BUNDLE_ID, APP_NAME, STATE_FILE, RETRY_MS, INFO_KEY };
