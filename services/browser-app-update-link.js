'use strict';
// The hand-over between the update service and a running T-Agent Browser ("Asking to restart, with progress" in
// docs/design/browser-app-updates.md): two files of the same user in one fixed folder tied to the installed app. No pairing, no socket, no secret.
//   state.json    written by the service (0600): { state, version, source_hash, step, percent, reason, at }, public facts only
//   request.json  written by the app: { action: 'install' | 'cancel' | 'quitting', source_hash, at }
// The app's side is apps/browser/main/update-exchange.js, which names the same folder and files.
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FOLDER = path.join('Library', 'Application Support', 'T-Agent Browser Updates');
const STATE_FILE = 'state.json';
const REQUEST_FILE = 'request.json';
const ACTIONS = Object.freeze(['install', 'cancel', 'quitting']);
const POLL_MS = 2000; // fs.watch is the fast way; this catches what it misses
const MAX_AGE_MS = 60 * 1000;
const MAX_BYTES = 4096;

const exchangeDir = ({ env = process.env, homedir = os.homedir } = {}) => path.join(env.TA_BROWSER_APP_HOME || homedir(), FOLDER);

// The text of a small regular file of this user, or null: a link is not followed, anything else is not read.
function readOwnFile({ fs = nodeFs, file, uid = process.getuid?.() }) {
  let fd = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES || (uid !== undefined && stat.uid !== uid)) return null;
    return fs.readFileSync(fd, 'utf8');
  } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
}

// The request in `text` when it is well formed, is for the bundle that waits, and is not older than the state it answers; else null.
function checkRequest(text, { hash, since, now }) {
  let value = null;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || !ACTIONS.includes(value.action) || !hash || value.source_hash !== hash) return null;
  if (!Number.isFinite(value.at) || value.at < since || now - value.at > MAX_AGE_MS) return null;
  return value.action;
}

// createUpdateLink({ autobuild, dir, ... }): publishes every state of the service and carries out the app's requests. start() / stop().
function createUpdateLink({ autobuild, dir = exchangeDir(), fs = nodeFs, now = Date.now, watch = nodeFs.watch, log = message => console.log(message) }) {
  const stateFile = path.join(dir, STATE_FILE);
  const requestFile = path.join(dir, REQUEST_FILE);
  let name = null; // the published state's name, and since when it is that
  let since = 0;
  let watcher = null;
  let poll = null;
  let unsubscribe = null;

  function publish(state, extra = {}) {
    if (!state) return;
    if (state.state !== name) { name = state.state; since = Date.parse(state.at) || now(); }
    const facts = {
      state: state.state, version: state.version || null, source_hash: autobuild.sourceHash() || null,
      step: state.step || null, percent: state.step ? state.percent || 0 : null, reason: state.reason || null, at: now(), ...extra,
    };
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temp = `${stateFile}.${process.pid}.tmp`;
      fs.rmSync(temp, { force: true });
      fs.writeFileSync(temp, `${JSON.stringify(facts)}\n`, { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, stateFile);
    } catch (error) { log(`[browser-app] could not tell the app about the update: ${error.code || error.message}`); }
  }

  // Reads the app's request once; whatever it holds, the file is removed.
  async function check() {
    try { fs.lstatSync(requestFile); } catch { return null; }
    const text = readOwnFile({ fs, file: requestFile });
    try { fs.rmSync(requestFile, { force: true, recursive: false }); } catch { return null; }
    if (text === null) return null;
    const action = checkRequest(text, { hash: autobuild.sourceHash(), since, now: now() });
    if (!action) return null;
    const done = action === 'install' ? await autobuild.startUpdate() : action === 'cancel' ? autobuild.cancelUpdate() : autobuild.quitting();
    // A refusal is said in the state file, or the app would wait for nothing.
    if (!done.ok) publish(autobuild.state(), { reason: done.reason || 'The update could not be installed' });
    return action;
  }
  const look = () => { check().catch(error => log(`[browser-app] update request failed: ${error.message}`)); };

  return {
    start() {
      // Off macOS, or when the service never runs here (test mode, CI, a server started by hand), the files are another server's.
      if (unsubscribe || !autobuild.active()) return;
      try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (error) { log(`[browser-app] no folder for the app's update: ${error.code || error.message}`); return; }
      unsubscribe = autobuild.onChange(state => publish(state));
      publish(autobuild.state());
      try { watcher = watch(dir, { persistent: false }, look); watcher.on?.('error', () => {}); } catch { watcher = null; }
      poll = setInterval(look, POLL_MS);
      poll.unref?.();
    },
    stop() {
      if (unsubscribe) unsubscribe();
      unsubscribe = null;
      if (watcher) watcher.close();
      watcher = null;
      clearInterval(poll);
    },
    check,
    paths: { stateFile, requestFile },
  };
}

module.exports = { createUpdateLink, checkRequest, readOwnFile, exchangeDir, FOLDER, STATE_FILE, REQUEST_FILE, ACTIONS, POLL_MS, MAX_AGE_MS };
