// The build inputs of T-Agent Browser.app and their hash. scripts/build-browser-app.js takes from here what it leaves out of the package and what
// it adds to it, and writes the hash into the bundle's Info.plist (TAgentBrowserSourceHash); services/browser-app-autobuild.js compares the
// installed app's value with the current source after an update. See "Automatic rebuild after an update" in docs/design/browser-app-updates.md.
//
// Inputs: every file of apps/browser that goes into the package (all but PACKAGE_IGNORE and node_modules; package-lock.json stands for the
// packaged and the building dependencies), the helper's source in apps/browser/mac (compiled into the package), the SHARED_COPIES the build adds,
// scripts/build-browser-app.js, scripts/browser-app/** and this file. Not the app version.
// The hash is SHA-256 (hex) over, for each input sorted by label (the path inside the install folder), the label, the length in bytes and the
// bytes. A changed, added, removed or renamed file changes it; time stamps and the install folder do not.
const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const INFO_KEY = 'TAgentBrowserSourceHash';
const APP_NAME = 'T-Agent Browser';

// What is left out of the packaged app: paths relative to apps/browser (the regular expressions packager's `ignore` takes).
const PACKAGE_IGNORE = Object.freeze([/^\/spikes($|\/)/, /^\/mac($|\/)/, /^\/README\.md$/, /^\/node_modules\/\.cache($|\/)/, /(^|\/)\.DS_Store$/]);
// What the build adds from outside apps/browser: [path in the install folder, path in the package].
const SHARED_COPIES = Object.freeze([['lib/browser-shared', 'shared'], ['extensions/chrome/page.js', 'shared/recorder-page.js']]);
// The folder of apps/browser that is not packaged as it is but compiled into the package.
const COMPILED_DIR = 'mac';

// Every regular file below `file` (or `file` itself), as absolute paths. `skip` gets the path relative to `base`, with a leading "/".
function filesBelow(fs, file, { base = file, skip = () => false } = {}) {
  let stat;
  try { stat = fs.statSync(file); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (!stat.isDirectory()) return [file];
  return fs.readdirSync(file).flatMap(name => {
    const child = path.join(file, name);
    return skip(`/${path.relative(base, child).split(path.sep).join('/')}`) ? [] : filesBelow(fs, child, { base, skip });
  });
}

// The inputs as [{ label, file }], sorted by label.
function sourceInputs({ root = ROOT, fs = nodeFs } = {}) {
  const appDir = path.join(root, 'apps', 'browser');
  const ignored = relative => relative === '/node_modules' || PACKAGE_IGNORE.some(pattern => pattern.test(relative));
  const files = [
    ...filesBelow(fs, appDir, { skip: ignored }),
    ...filesBelow(fs, path.join(appDir, COMPILED_DIR), { skip: relative => relative.endsWith('/.DS_Store') }),
    ...[...SHARED_COPIES.map(([from]) => from), 'scripts/build-browser-app.js', 'scripts/browser-app', 'lib/browser-app-source.js']
      .flatMap(from => filesBelow(fs, path.join(root, ...from.split('/')), { skip: relative => relative.endsWith('/.DS_Store') })),
  ];
  return files.map(file => ({ label: path.relative(root, file).split(path.sep).join('/'), file }))
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

// The hash of the install folder `root`, or null when the app source is not complete there (no package.json or main/index.js, a file that cannot be read).
function browserAppSourceHash({ root = ROOT, fs = nodeFs } = {}) {
  try {
    const appDir = path.join(root, 'apps', 'browser');
    fs.statSync(path.join(appDir, 'package.json'));
    fs.statSync(path.join(appDir, 'main', 'index.js'));
    const hash = crypto.createHash('sha256');
    for (const { label, file } of sourceInputs({ root, fs })) {
      const bytes = fs.readFileSync(file);
      hash.update(`${label}\n${bytes.length}\n`);
      hash.update(bytes);
      hash.update('\n');
    }
    return hash.digest('hex');
  } catch { return null; }
}

// The `pgrep -f` pattern of the main process of the app bundle at `bundle` (its helper processes have other paths).
const runningPattern = bundle => `^${path.join(bundle, 'Contents', 'MacOS', APP_NAME).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`;

module.exports = { INFO_KEY, APP_NAME, PACKAGE_IGNORE, SHARED_COPIES, sourceInputs, browserAppSourceHash, runningPattern };
