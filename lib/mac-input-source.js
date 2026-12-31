// The hash of the build inputs of T-Input.app, the Mac input method: apps/input-macos (without its tests and the rime-check tool, and without the two
// librime headers the build copies in), apps/input-shared (the pins, the fetch and assemble scripts, the rime patches), the icon tool and master
// picture, and scripts/build-mac-input.js. apps/input-macos/scripts/build.sh writes it into the bundle's Info.plist (TAgentInputSourceHash), and
// services/mac-input-autobuild.js compares the installed copy's value with the current source after an update. See "Updating" in docs/design/input.md.
const nodeFs = require('node:fs');
const path = require('node:path');
const { hashEntries } = require('./mac-app-source');

// Not the Mac app's TAgentSourceHash: a running T-Input of v2.419.0 and earlier ends itself when it finds another value of that key on disk.
const INFO_KEY = 'TAgentInputSourceHash';

const ROOT = path.resolve(__dirname, '..');
// Files and folders (walked) that are inputs, as paths in the install folder.
const INPUTS = [
  'apps/input-macos/Package.swift', 'apps/input-macos/VERSION', 'apps/input-macos/Resources', 'apps/input-macos/Sources',
  'apps/input-macos/scripts/build.sh', 'apps/input-shared/fetch.py', 'apps/input-shared/assemble.py', 'apps/input-shared/pins.json',
  'apps/input-shared/rime', 'scripts/build-mac-input.js', 'scripts/mac-app/make-icon.swift', 'scripts/app-icons/t-input.png',
];
const LEFT_OUT = /^apps\/input-macos\/Sources\/(rime-check|CRime\/include\/rime(_levers)?_api\.h)(\/|$)/;
// Without these the source is not complete.
const REQUIRED = ['apps/input-macos/Sources/TInput/main.swift', 'apps/input-macos/scripts/build.sh'];

// [{ label, file }] in label order. Hidden files (.DS_Store) are no inputs.
function inputEntries({ root = ROOT, fs = nodeFs } = {}) {
  const found = [];
  const add = label => {
    if (LEFT_OUT.test(label)) return;
    const file = path.join(root, ...label.split('/'));
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file)) if (!name.startsWith('.')) add(`${label}/${name}`);
    } else found.push({ label, file });
  };
  for (const label of INPUTS) add(label);
  return found.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

// The hash of the install folder `root`, or null when the source is not complete there.
function macInputSourceHash({ root = ROOT, fs = nodeFs } = {}) {
  try {
    const entries = inputEntries({ root, fs });
    if (!REQUIRED.every(label => entries.some(entry => entry.label === label))) return null;
    return hashEntries(entries, fs);
  } catch { return null; }
}

module.exports = { INFO_KEY, INPUTS, inputEntries, macInputSourceHash };
