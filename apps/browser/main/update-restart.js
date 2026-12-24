'use strict';
// The pure parts of the restart for an update ("Asking to restart, with progress" in docs/design/browser-app-updates.md): the one-time flag that
// brings the windows back, the source hash of a bundle, and the waiter that opens the app again. No Electron here.
const path = require('node:path');

const FLAG_FILE = 'update-restart.json';
const FLAG_MAX_AGE_MS = 10 * 60 * 1000;
const WAIT_TRIES = 120; // of 0.5 s: 60 s

// The waiter's script is fixed; everything it needs comes as arguments: the installed Info.plist, the expected source hash, the app, the program
// that opens it, the process id of the app that quits, and the staged copy (gone once the new version is in place, or given up).
const WAITER_SCRIPT = `plist=$1; expect=$2; app=$3; opener=$4; pid=$5; staged=$6
i=0
while [ "$i" -lt ${WAIT_TRIES} ]; do
  if ! kill -0 "$pid" 2>/dev/null; then
    if [ ! -d "$staged" ] || grep -qF -- "$expect" "$plist" 2>/dev/null; then break; fi
  fi
  sleep 0.5
  i=$((i+1))
done
exec "$opener" "$app"
`;

const STAGED_NAME = '.T-Agent Browser.app.staged'; // scripts/build-browser-app.js

// The app bundle an executable is in, or null when it is not in one.
const bundleOf = exe => { const match = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(String(exe || '')); return match ? match[1] : null; };

// The source hash written into a bundle's Info.plist (XML, as the packager writes it), or null.
function infoHash({ fs, bundle }) {
  try {
    const text = fs.readFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'utf8');
    return (/<key>TAgentBrowserSourceHash<\/key>\s*<string>([0-9a-f]+)<\/string>/.exec(text) || [])[1] || null;
  } catch { return null; }
}

function writeFlag({ fs, dir, hash, version, now = Date.now }) {
  fs.writeFileSync(path.join(dir, FLAG_FILE), JSON.stringify({ hash, version: version || null, at: now() }), { mode: 0o600 });
}

const clearFlag = ({ fs, dir }) => { try { fs.rmSync(path.join(dir, FLAG_FILE), { force: true }); } catch { /* none */ } };

// The flag of the run before, once: { hash, version }, or null. It is removed whatever it holds.
function takeFlag({ fs, dir, now = Date.now }) {
  let flag = null;
  try { flag = JSON.parse(fs.readFileSync(path.join(dir, FLAG_FILE), 'utf8')); } catch { flag = null; }
  clearFlag({ fs, dir });
  if (!flag || typeof flag.hash !== 'string' || !flag.hash || !(now() - flag.at < FLAG_MAX_AGE_MS)) return null;
  return { hash: flag.hash, version: typeof flag.version === 'string' ? flag.version : null };
}

// The command of the waiter: ['/bin/sh', args]. Without a hash there is nothing to wait for.
function waiterCommand({ bundle, hash, opener = '/usr/bin/open', pid }) {
  return ['/bin/sh', ['-c', WAITER_SCRIPT, 'tagent-update-waiter', path.join(bundle, 'Contents', 'Info.plist'), String(hash), bundle, opener, String(pid), path.join(path.dirname(bundle), STAGED_NAME)]];
}

// Starts the waiter on its own: it lives on when the app has quit.
function startWaiter({ spawn, ...options }) {
  const [file, args] = waiterCommand(options);
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  child.on?.('error', () => {});
  child.unref();
  return child;
}

module.exports = { FLAG_FILE, FLAG_MAX_AGE_MS, STAGED_NAME, WAITER_SCRIPT, bundleOf, infoHash, writeFlag, clearFlag, takeFlag, waiterCommand, startWaiter };
