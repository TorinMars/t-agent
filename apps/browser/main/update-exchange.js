'use strict';
// The app's side of the update hand-over ("Asking to restart, with progress" in docs/design/browser-app-updates.md): it reads the state the
// update service of this computer's T-Agent writes and writes its requests beside it. Two files of the same user; no pairing and no network.
// services/browser-app-update-link.js is the other side and names the same folder and files.
const path = require('node:path');

const FOLDER = path.join('Library', 'Application Support', 'T-Agent Browser Updates');
const STATE_FILE = 'state.json';
const REQUEST_FILE = 'request.json';
const POLL_MS = 2000;
const MAX_BYTES = 4096;

// The state in the file: a small regular file of this user (a link is not followed), else null.
function readState({ fs, file, uid = process.getuid?.() }) {
  let fd = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES || (uid !== undefined && stat.uid !== uid)) return null;
    const value = JSON.parse(fs.readFileSync(fd, 'utf8'));
    return value && typeof value.state === 'string' ? value : null;
  } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
}

// createUpdateExchange({ fs, home, onState }): onState(state) for every change of the service's file. start(), request(action, hash), stop().
function createUpdateExchange({ fs, home, onState, now = Date.now }) {
  const dir = path.join(home, FOLDER);
  const stateFile = path.join(dir, STATE_FILE);
  let watcher = null;
  let poll = null;
  let last = ''; // the state last heard

  function look() {
    const state = readState({ fs, file: stateFile });
    const text = state && JSON.stringify(state);
    if (!state || text === last) return;
    last = text;
    onState(state);
  }
  // The folder may not be there yet: watched as soon as it is.
  function watchFolder() {
    if (watcher) return;
    try {
      watcher = fs.watch(dir, { persistent: false }, look);
      watcher.on?.('error', () => { watcher = null; });
    } catch { watcher = null; }
  }

  return {
    start() {
      if (poll) return;
      watchFolder();
      look();
      poll = setInterval(() => { watchFolder(); look(); }, POLL_MS);
      poll.unref?.();
    },
    request(action, hash) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, REQUEST_FILE);
      const temp = `${file}.${process.pid}.tmp`;
      fs.rmSync(temp, { force: true });
      fs.writeFileSync(temp, `${JSON.stringify({ action, source_hash: hash, at: now() })}\n`, { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, file);
    },
    look,
    stop() { if (watcher) watcher.close(); watcher = null; clearInterval(poll); poll = null; },
  };
}

module.exports = { createUpdateExchange, readState, FOLDER, STATE_FILE, REQUEST_FILE, POLL_MS };
