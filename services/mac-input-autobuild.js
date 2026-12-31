// Rebuilds and replaces an installed T-Input.app (the Mac input method) after an update when its sources changed: the rules of
// services/mac-app-autobuild.js (start, delay, lock, time limit, minimal environment, saved failure, off switches; TA_MAC_INPUT_AUTOBUILD=0),
// for ~/Library/Input Methods/T-Input.app. An input method that is not installed stays not installed. See "Updating" in docs/design/input.md.
//
// A running T-Input is never ended from here: apps that are open lose an input method that was restarted. The new copy starts at the next login,
// or when the person presses Restart in T-Input's own notice, which also quits and reopens the apps that used it.
// Until the old process is gone the state has `restart_needed`; it is looked at again when the state is asked for.
const path = require('node:path');
const { createMacAppAutobuild } = require('./mac-app-autobuild');
const { INFO_KEY, macInputSourceHash } = require('../lib/mac-input-source');

const BUNDLE_ID = 'com.torinmars.inputmethod.TInput';
const APP_NAME = 'T-Input.app';
const STATE_FILE = 'mac-input-autobuild.json';

function inputTarget() {
  // `old`: the processes that run a copy from before the replacement.
  async function settle(context, old) {
    const running = await context.runningPids();
    const left = old.filter(id => running.includes(id));
    context.setCarry(left.length ? { old_pids: left } : {});
    return { restart_needed: left.length > 0 };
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
    infoKey: INFO_KEY,
    async afterInstall(context) {
      return settle(context, await context.runningPids());
    },
    async resume(context) {
      const old = context.record.old_pids;
      return Array.isArray(old) && old.length ? settle(context, old) : null;
    },
  };
}

const createMacInputAutobuild = options => createMacAppAutobuild({ ...options, target: inputTarget() });

let shared = null;
const setShared = instance => { shared = instance; };
const sharedInputAutobuild = () => shared;

module.exports = { createMacInputAutobuild, setShared, sharedInputAutobuild, BUNDLE_ID, APP_NAME, STATE_FILE, INFO_KEY };
