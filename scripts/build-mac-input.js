#!/usr/bin/env node
// Builds apps/input-macos/dist/T-Input.app (apps/input-macos/scripts/build.sh) and, with --install, replaces an INSTALLED copy in
// ~/Library/Input Methods, signed with this Mac's own certificate (the one of T-Agent.app, scripts/build-mac-app.js), so that macOS keeps what
// it has allowed across rebuilds. It never installs where nothing is installed: the first install is by hand (apps/input-macos/README.md).
// Run by the server after an update (services/mac-input-autobuild.js). It never starts or ends a process of the input method.
// See "Updating" in docs/design/input.md.
//
//   node scripts/build-mac-input.js              build only
//   node scripts/build-mac-input.js --install    build, sign, replace the installed copy, remove dist/T-Input.app
//   node scripts/build-mac-input.js --print-hash the hash of the build inputs (build.sh writes it into Info.plist)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findSwiftToolchain, firstLine } = require('../lib/swift-toolchain');
const { INFO_KEY, macInputSourceHash } = require('../lib/mac-input-source');
const { signWithLocalIdentity, designatedRequirement, createRunner, bundleIdOf, errorLines, BuildError, NO_TOOLS } = require('./build-mac-app');

const ROOT = path.resolve(__dirname, '..');
const APP_NAME = 'T-Input.app';
const BUNDLE_ID = 'com.torinmars.inputmethod.TInput';
const BUILD_TIMEOUT_MS = 15 * 60 * 1000;
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

const installedPath = home => path.join(home, 'Library', 'Input Methods', APP_NAME);

// The installed copy, when it is this input method; else throws.
async function requireInstalled(home, run) {
  const dest = installedPath(home);
  let existing = null;
  try { existing = fs.lstatSync(dest); } catch { /* not there */ }
  if (!existing) throw new BuildError('T-Input is not installed: the first install is by hand (apps/input-macos/README.md)');
  const id = existing.isDirectory() ? await bundleIdOf(path.join(dest, 'Contents', 'Info.plist'), run) : null;
  if (id !== BUNDLE_ID) throw new BuildError(`~/Library/Input Methods/${APP_NAME} is not this input method (bundle id ${id ? `"${id}"` : 'unknown'})`);
  return dest;
}

// Signs `app` and puts it in place of the installed copy by copy and rename; a failure leaves the installed copy as it was.
async function replaceInstalled({ app, home, env = process.env, pid = process.pid, security = '/usr/bin/security', openssl = '/usr/bin/openssl', sign = signWithLocalIdentity, log = message => console.log(message) }) {
  const run = createRunner(env);
  const dest = await requireInstalled(home, run);
  // No ad hoc fallback: macOS would ask for the permissions again after every rebuild.
  await sign({ run, app, home, security, openssl, env, log });
  const verified = await run('codesign', ['--verify', '--deep', '--strict', app]);
  if (verified.error) throw new BuildError(`Checking the signature failed: ${firstLine(verified.stderr) || verified.error.message}`);
  const requirement = await designatedRequirement(run, app);
  if (requirement) log(`Signed with the local identity; designated requirement: ${requirement}`);
  const folder = path.dirname(dest);
  const temporary = path.join(folder, `.${APP_NAME}.install-${pid}`);
  const old = path.join(folder, `.${APP_NAME}.old-${pid}`);
  fs.rmSync(temporary, { recursive: true, force: true });
  try {
    fs.cpSync(app, temporary, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    fs.renameSync(dest, old);
    try { fs.renameSync(temporary, dest); } catch (error) {
      fs.renameSync(old, dest);
      throw error;
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
    if (fs.existsSync(dest)) fs.rmSync(old, { recursive: true, force: true });
  }
  await run('xattr', ['-dr', 'com.apple.quarantine', dest]);
  log(`Replaced ~/Library/Input Methods/${APP_NAME}`);
  return dest;
}

async function main(argv = process.argv.slice(2), {
  root = ROOT, env = process.env, platform = process.platform, lsregister = LSREGISTER, xcodeSelect, xcrun, replace = replaceInstalled,
  log = message => console.log(message), error = message => console.error(message),
} = {}) {
  try {
    const unknown = argv.find(arg => !['--install', '--print-hash', '--arch', 'arm64', 'x86_64'].includes(arg));
    if (unknown) throw new BuildError(`Unknown option "${unknown}"`);
    const hash = macInputSourceHash({ root });
    if (argv.includes('--print-hash')) {
      if (!hash) return 1;
      log(hash);
      return 0;
    }
    if (platform !== 'darwin') throw new BuildError('The input method can only be built on macOS');
    if (!hash) throw new BuildError('The input method source is missing from this install');
    const install = argv.includes('--install');
    const home = env.TA_MAC_APP_HOME || os.homedir();
    const run = createRunner(env);
    if (install) await requireInstalled(home, run);
    // Never the /usr/bin stubs on a Mac without the tools: they open the install dialog.
    if (!await findSwiftToolchain(run, { xcodeSelect, xcrun })) throw new BuildError(`swiftc was not found. ${NO_TOOLS}`);
    const built = await run('/bin/sh', [path.join(root, 'apps', 'input-macos', 'scripts', 'build.sh')], {
      cwd: root, env: { ...env, TAGENT_SOURCE_HASH: hash }, timeout: BUILD_TIMEOUT_MS,
    });
    if (built.stdout) log(built.stdout.trimEnd());
    if (built.error) throw new BuildError(`Building T-Input failed: ${built.error.killed ? 'timed out' : (errorLines(built.stderr || built.stdout) || built.error.message)}`);
    const app = path.join(root, 'apps', 'input-macos', 'dist', APP_NAME);
    let plist = '';
    try { plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8'); } catch { /* reported below */ }
    if (!plist.includes(hash)) throw new BuildError(`The built input method does not carry ${INFO_KEY}`);
    if (install) {
      await replace({ app, home, env, log });
      // So that macOS finds only the installed copy.
      await run(lsregister, ['-u', app]);
      fs.rmSync(app, { recursive: true, force: true });
    }
    return 0;
  } catch (failure) {
    error(failure instanceof BuildError ? failure.message : (failure && failure.stack) || String(failure));
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { main, replaceInstalled, requireInstalled, installedPath, APP_NAME, BUNDLE_ID };
