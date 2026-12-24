#!/usr/bin/env node
// Builds dist/T-Agent Browser.app, the Electron browser of apps/browser, and optionally installs it (default ~/Applications). Run by the person
// (`npm run build:browser-app`), and by services/browser-app-autobuild.js after an update. See "Packaging status (item 1.7)" and "Automatic
// rebuild after an update" in docs/design/browser-app-updates.md. The bundle's Info.plist carries TAgentBrowserSourceHash, the hash of the build inputs
// (lib/browser-app-source.js).
//
//   npm run build:browser-app                          arm64 (the host architecture) dist/T-Agent Browser.app, signed, self-tested
//   npm run build:browser-app -- --arch x64            the Intel build instead (the self-test is skipped on an arm64 Mac without Rosetta)
//   npm run build:browser-app -- --install             then copy to ~/Applications/T-Agent Browser.app
//   npm run build:browser-app -- --install --install-dir <folder>    ... into <folder> instead of ~/Applications
//   npm run build:browser-app -- --ad-hoc             sign ad hoc even when the local certificate exists (tests)
//   npm run build:browser-app -- --no-self-test        skip the launch check
//   node scripts/build-browser-app.js --install-only [--expect-hash <hex>] [--only-if-closed]
//                                                     install the bundle already built in dist/ (services/browser-app-autobuild.js); with
//                                                     --only-if-closed nothing is replaced while the installed app runs (exit code 3)
//   node scripts/build-browser-app.js --stage-only [--expect-hash <hex>]   the first half of an install while the app runs: check dist/ and copy it
//                                                     next to the installed app (prints "progress {json}" lines; nothing is replaced)
//   node scripts/build-browser-app.js --finish-only [--expect-hash <hex>] [--only-if-closed]   the second half: rename the staged copy into place
//                                                     ("Asking to restart, with progress" in docs/design/browser-app-updates.md)
//
// Steps: @electron/packager (apps/browser/node_modules, the pinned devDependency) copies the Electron runtime of the installed `electron` version
// and the app (apps/browser, production dependencies only, in an asar archive; apps/browser/ui/ is included when it exists) into a staging folder
// next to dist/, with the bundle id, name, icon (scripts/browser-app/make-icon.js -> iconutil) and the version of VERSION.json; then the whole
// bundle is signed again (packaging changes it): with the local certificate "T-Agent Browser Local Signing" when the login keychain has it
// (scripts/browser-app-cert.js makes it, once), else ad hoc (`codesign --sign -`); no notarization. `codesign --verify`, then the self-test: the
// packaged app is started with --self-test and TAGENT_BROWSER_HEADLESS=1 on a scratch profile and must exit 0 after printing its "ok" line. Last,
// dist/T-Agent Browser.app is replaced in one step (the bundle is staged next to it on the same disk). Intermediate files are removed at the end.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { IDENTITY_NAME, findIdentity, createRunner: createCertRunner } = require('./browser-app-cert');
const { ICON_FILES } = require('./browser-app/make-icon');
const { findSwiftToolchain } = require('../lib/swift-toolchain');
const { INFO_KEY, PACKAGE_IGNORE, SHARED_COPIES, browserAppSourceHash, runningPattern } = require('../lib/browser-app-source');

const ROOT = path.resolve(__dirname, '..');
const APP_NAME = 'T-Agent Browser';
const BUNDLE_ID = 'local.t-agent.browser';
const CATEGORY = 'public.app-category.productivity';
const ARCHS = ['arm64', 'x64'];
const TOOL_TIMEOUT_MS = 2 * 60 * 1000;
const PACKAGE_TIMEOUT_MS = 15 * 60 * 1000;
const SELF_TEST_TIMEOUT_MS = 90 * 1000;
const SELF_TEST_OK = /^T-Agent Browser self-test: ok\b/m;
const HELPER_NAME = 'set-default-browser';
const HELPER_SELF_TEST_OK = /^set-default-browser self-test: ok\b/m;
const MIN_MACOS = '12.0'; // NSWorkspace.setDefaultApplication needs macOS 12
const COMPILE_TIMEOUT_MS = 5 * 60 * 1000;

const EXIT_APP_RUNNING = 3;

class BuildError extends Error {}
class AppRunningError extends BuildError {}
const INSTALL_HINT = 'cd apps/browser && npm install';

// What is left out of the packaged app (lib/browser-app-source.js, which hashes the same files).
const IGNORE = [...PACKAGE_IGNORE];

// Item 1.6, the default-browser role: the http and https URL scheme handlers and the HTML document types. They join the bundle through packager's
// `extendInfo`. LSHandlerRank "Owner" and the Viewer role are what a browser declares; macOS still asks the person before it changes the default
// (the helper apps/browser/mac/set-default-browser.swift, started by the app menu).
function defaultBrowserPlistKeys() {
  return {
    CFBundleURLTypes: [
      { CFBundleURLName: 'Web site URL', CFBundleURLSchemes: ['http', 'https'], CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Owner' },
    ],
    CFBundleDocumentTypes: [
      { CFBundleTypeName: 'HTML document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Default', LSItemContentTypes: ['public.html'], CFBundleTypeExtensions: ['htm', 'html'] },
      { CFBundleTypeName: 'XHTML document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Default', LSItemContentTypes: ['public.xhtml'], CFBundleTypeExtensions: ['xhtml', 'xht'] },
      { CFBundleTypeName: 'Web internet location', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Default', LSItemContentTypes: ['com.apple.web-internet-location'], CFBundleTypeExtensions: ['webloc'] },
    ],
  };
}

// The sentences macOS shows when it asks the person to let this app use a device (only after the person allowed a site, site-host.js).
function devicePlistKeys() {
  return {
    NSCameraUsageDescription: 'A website you allowed wants to use the camera.',
    NSMicrophoneUsageDescription: 'A website you allowed wants to use the microphone.',
    NSLocationUsageDescription: 'A website you allowed wants to know your location.',
    NSLocationWhenInUseUsageDescription: 'A website you allowed wants to know your location.',
  };
}

// The Info.plist keys added to what packager writes (identity, version and category come from packager's own options).
function extraInfo() {
  return { LSApplicationCategoryType: CATEGORY, ...devicePlistKeys(), ...defaultBrowserPlistKeys() };
}

// Item 2.2: the bridge commands load the shared modules of lib/browser-shared (ES modules, outside apps/browser). The packager copies only the
// app folder, so a hook puts them into the package as <app>/shared/ (main/bridge-commands.js looks there first). Item 2.4: recordings run the
// extension's page recorder (main/recording.js looks for this copy first). The list is SHARED_COPIES of lib/browser-app-source.js.
function copySharedHook(root) {
  return async ({ buildPath }) => {
    for (const [source, target] of SHARED_COPIES) {
      const from = path.join(root, ...source.split('/'));
      if (fs.existsSync(from)) fs.cpSync(from, path.join(buildPath, ...target.split('/')), { recursive: true });
    }
  };
}

const archOf = arch => (arch === 'x86_64' ? 'x64' : arch);

function parseArgs(argv) {
  const options = { arch: archOf(process.arch), install: false, installDir: null, selfTest: true, adHoc: false, help: false, installOnly: false, stageOnly: false, finishOnly: false, expectHash: null, onlyIfClosed: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++index];
      if (!next) throw new BuildError(`${arg.split('=')[0]} needs a value`);
      return next;
    };
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--install') options.install = true;
    else if (arg === '--no-self-test') options.selfTest = false;
    else if (arg === '--ad-hoc') options.adHoc = true;
    else if (arg === '--install-only') options.installOnly = true;
    else if (arg === '--stage-only') options.stageOnly = true;
    else if (arg === '--finish-only') options.finishOnly = true;
    else if (arg === '--only-if-closed') options.onlyIfClosed = true;
    else if (arg === '--expect-hash' || arg.startsWith('--expect-hash=')) options.expectHash = value();
    else if (arg === '--arch' || arg.startsWith('--arch=')) {
      const arch = archOf(value());
      if (!ARCHS.includes(arch)) throw new BuildError(`Unknown architecture "${arch}"; use --arch arm64 or --arch x64`);
      options.arch = arch;
    } else if (arg === '--install-dir' || arg.startsWith('--install-dir=')) { options.installDir = path.resolve(value()); options.install = true; }
    else throw new BuildError(`Unknown option "${arg}" (see --help)`);
  }
  return options;
}

const USAGE = `Usage: npm run build:browser-app [-- options]
  --arch arm64|x64        the architecture (default: this Mac's)
  --install               then copy the app to ~/Applications/T-Agent Browser.app
  --install-dir <folder>  install into <folder> instead of ~/Applications (implies --install)
  --ad-hoc                sign ad hoc even when the local certificate exists
  --no-self-test          do not start the built app to check it
  --install-only          install the app already built in dist/, without building
  --expect-hash <hex>     with --install-only: only a bundle with this source hash
  --only-if-closed        with --install-only or --finish-only: replace nothing while the installed app runs (exit code 3)
  --stage-only            check dist/ and copy it next to the installed app, without replacing it (prints progress lines)
  --finish-only           rename the staged copy into place
`;

function readVersion(root) {
  let version;
  try { version = JSON.parse(fs.readFileSync(path.join(root, 'VERSION.json'), 'utf8')).app_version; } catch (error) {
    throw new BuildError(`Cannot read the version from VERSION.json: ${error.message}`);
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new BuildError(`VERSION.json has no valid app_version (${version})`);
  return version;
}

const createRunner = createCertRunner;

// The lines of a tool's output worth showing: its errors (at most 20), else its last lines.
function errorLines(text) {
  const lines = String(text || '').split('\n').map(line => line.trimEnd()).filter(Boolean);
  const errors = lines.filter(line => /\berror\b/i.test(line));
  return (errors.length ? errors : lines.slice(-10)).slice(0, 20).join('\n');
}

async function must(run, label, file, args, options) {
  const result = await run(file, args, options);
  if (result.error) {
    if (result.error.code === 'ENOENT') throw new BuildError(`${path.basename(file)} was not found (it is part of macOS: ${label})`);
    const detail = result.error.killed ? 'timed out' : (errorLines(result.stderr || result.stdout) || result.error.message);
    throw new BuildError(`${label} failed: ${detail}`);
  }
  return result;
}

// The default packager: @electron/packager of apps/browser/node_modules (an ES module package, loaded with import()). Tests inject a fake.
async function loadPackager(appDir) {
  const entry = path.join(appDir, 'node_modules', '@electron', 'packager', 'dist', 'index.js');
  if (!fs.existsSync(entry)) throw new BuildError(`@electron/packager is not installed. Run: ${INSTALL_HINT}`);
  const loaded = await import(require('node:url').pathToFileURL(entry).href);
  return loaded.packager || loaded.default;
}

function electronVersionOf(appDir) {
  try { return JSON.parse(fs.readFileSync(path.join(appDir, 'node_modules', 'electron', 'package.json'), 'utf8')).version; } catch {
    throw new BuildError(`Electron is not installed. Run: ${INSTALL_HINT}`);
  }
}

// The `download` option of packager: the checksums that the electron package of apps/browser ships for its own version (none when unreadable).
function electronChecksums(appDir) {
  try { return { checksums: JSON.parse(fs.readFileSync(path.join(appDir, 'node_modules', 'electron', 'checksums.json'), 'utf8')) }; } catch { return {}; }
}

// The identity that signs: { kind: 'certificate', identity, name } when the login keychain has the local certificate, else { kind: 'adhoc', identity: '-' }.
async function chooseSigning(run, { adHoc = false } = {}) {
  if (adHoc) return { kind: 'adhoc', identity: '-', name: null };
  const found = await findIdentity(run, IDENTITY_NAME);
  return found ? { kind: 'certificate', identity: found.hash, name: found.name } : { kind: 'adhoc', identity: '-', name: null };
}

// Compiles apps/browser/mac/set-default-browser.swift into <work>/set-default-browser, signs it and runs its --self-test (when it can run here).
// Resolves its path, or null when there is no source or no swiftc (a note is logged).
async function buildHelper({ run, source, arch, hostArch, work, signing, env, xcodeSelect, xcrun, log }) {
  if (!fs.existsSync(source)) { log(`Note: ${path.basename(source)} is missing; the app is built without the default-browser helper`); return null; }
  const toolchain = await findSwiftToolchain(run, { ...(xcodeSelect ? { xcodeSelect } : {}), ...(xcrun ? { xcrun } : {}) });
  if (!toolchain) { log('Note: swiftc was not found (xcode-select --install); the app is built without the default-browser helper'); return null; }
  const out = path.join(work, HELPER_NAME);
  const target = `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos${MIN_MACOS}`;
  await must(run, 'Building the default-browser helper', toolchain.swiftc, ['-O', '-swift-version', '5', '-target', target, '-framework', 'AppKit', source, '-o', out],
    { env: { ...env, ...(toolchain.sdkRoot ? { SDKROOT: toolchain.sdkRoot } : {}) }, timeout: COMPILE_TIMEOUT_MS });
  await must(run, 'codesign (helper)', 'codesign', ['--force', '--sign', signing.identity, '--timestamp=none', out]);
  if (arch === hostArch) {
    const result = await run(out, ['--self-test'], { timeout: TOOL_TIMEOUT_MS });
    if (result.error || !HELPER_SELF_TEST_OK.test(result.stdout)) throw new BuildError(`The self-test of the default-browser helper failed: ${errorLines(result.stderr || result.stdout) || (result.error && result.error.message) || 'no "ok" line'}`);
  }
  return out;
}

// Builds the bundle and puts it at <distDir>/T-Agent Browser.app. Every path, tool and the packager can be replaced (tests). Resolves
// { app, version, arch, signing, seconds, selfTest, size }.
async function buildApp({
  root = ROOT,
  appDir = path.join(root, 'apps', 'browser'),
  distDir = path.join(root, 'dist'),
  arch = archOf(process.arch),
  selfTest = true,
  adHoc = false,
  env = process.env,
  platform = process.platform,
  hostArch = archOf(process.arch),
  packager,
  electronVersion,
  makeIcon = path.join(__dirname, 'browser-app', 'make-icon.js'),
  tmpDir = os.tmpdir(),
  pid = process.pid,
  log = message => console.log(message),
  now = Date.now,
  helperSource = path.join(appDir, 'mac', `${HELPER_NAME}.swift`),
  xcodeSelect,
  xcrun,
} = {}) {
  const started = now();
  if (platform !== 'darwin') throw new BuildError('T-Agent Browser can only be built on macOS');
  if (!ARCHS.includes(arch)) throw new BuildError(`Unknown architecture "${arch}"`);
  const version = readVersion(root);
  // Read before anything is copied: the files this build packages.
  const sourceHash = browserAppSourceHash({ root });
  if (!fs.existsSync(path.join(appDir, 'package.json')) || !fs.existsSync(path.join(appDir, 'main', 'index.js'))) {
    throw new BuildError(`No app sources: ${path.relative(root, appDir) || appDir} needs package.json and main/index.js`);
  }
  const electron = electronVersion || electronVersionOf(appDir);
  const pack = packager || await loadPackager(appDir);
  const run = createRunner(env);
  const signing = await chooseSigning(run, { adHoc });
  log(`Building ${APP_NAME}.app ${version} for ${arch} (Electron ${electron}), signing ${signing.kind === 'certificate' ? `with "${signing.name}"` : 'ad hoc (no local certificate; see scripts/browser-app-cert.js)'}`);

  const work = fs.mkdtempSync(path.join(tmpDir, 'ta-browser-app-'));
  fs.mkdirSync(distDir, { recursive: true });
  const stagingRoot = path.join(distDir, `.build-browser-${pid}`);
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  try {
    // 1. The icon.
    const iconset = path.join(work, 'AppIcon.iconset');
    await must(run, 'Drawing the icon', process.execPath, [makeIcon, iconset]);
    const missing = ICON_FILES.map(([name]) => `${name}.png`).filter(name => !fs.existsSync(path.join(iconset, name)));
    if (missing.length) throw new BuildError(`Drawing the icon failed: missing ${missing.join(', ')}`);
    const icns = path.join(work, 'AppIcon.icns');
    await must(run, 'iconutil', 'iconutil', ['-c', 'icns', iconset, '-o', icns]);
    if (!fs.existsSync(icns)) throw new BuildError('iconutil failed: no AppIcon.icns was written');

    // 1b. The default-browser helper (item 1.6): compiled for the same architecture, signed like the app, put into Resources by packager. A Mac
    // without the command line tools builds the app without it (the menu item then says so); a helper that does not compile stops the build.
    const helper = await buildHelper({ run, source: helperSource, arch, hostArch, work, signing, env, xcodeSelect, xcrun, log });

    // 2. The runtime and the app, packaged into the staging folder (packager makes <out>/<name>-darwin-<arch>/<name>.app).
    let outputs;
    try {
      outputs = await pack({
        dir: appDir, out: path.join(stagingRoot, 'out'), name: APP_NAME, executableName: APP_NAME, platform: 'darwin', arch, electronVersion: electron,
        appBundleId: BUNDLE_ID, appVersion: version, buildVersion: version, appCategoryType: CATEGORY, icon: icns, extendInfo: { ...extraInfo(), ...(sourceHash ? { [INFO_KEY]: sourceHash } : {}) },
        // The checksums of the installed `electron` package (checksums.json) let @electron/get take the zip from its cache without asking GitHub
        // for the SHASUMS file; the download itself (not cached yet) needs ELECTRON_GET_USE_PROXY=1 behind a proxy (apps/browser/README.md).
        download: electronChecksums(appDir),
        ...(helper ? { extraResource: [helper] } : {}), asar: true, prune: true, overwrite: true, ignore: IGNORE, quiet: true, osxSign: false, afterCopy: [copySharedHook(root)],
      });
    } catch (error) { throw new BuildError(`Packaging failed: ${error && error.message ? error.message : error}`); }
    const packaged = (outputs || []).map(folder => path.join(folder, `${APP_NAME}.app`)).find(candidate => fs.existsSync(path.join(candidate, 'Contents', 'Info.plist')));
    if (!packaged) throw new BuildError(`Packaging made no ${APP_NAME}.app (output: ${(outputs || []).join(', ') || 'none'})`);
    const app = path.join(stagingRoot, `${APP_NAME}.app`);
    fs.renameSync(packaged, app);
    await must(run, 'plutil -lint', 'plutil', ['-lint', path.join(app, 'Contents', 'Info.plist')]);

    // 3. The signature (packaging changed the bundle) and checks. --deep signs the helper apps and frameworks of Electron first.
    await must(run, 'codesign', 'codesign', ['--force', '--deep', '--sign', signing.identity, '--timestamp=none', app], { timeout: PACKAGE_TIMEOUT_MS });
    await must(run, 'codesign --verify', 'codesign', ['--verify', '--deep', '--strict', app]);
    const lipo = await must(run, 'lipo -archs', 'lipo', ['-archs', path.join(app, 'Contents', 'MacOS', APP_NAME)]);
    const wantedArch = arch === 'x64' ? 'x86_64' : 'arm64';
    const found = lipo.stdout.trim().split(/\s+/).filter(Boolean);
    if (found.join(' ') !== wantedArch) throw new BuildError(`The executable has the architecture "${found.join(' ')}" instead of "${wantedArch}"`);

    // 4. The self-test: the packaged app starts headless on a scratch profile, builds its window and quits by itself.
    let testResult;
    if (!selfTest) testResult = 'skipped: --no-self-test';
    else if (arch !== hostArch) testResult = `skipped: this Mac runs ${hostArch}`;
    else {
      const profile = path.join(work, 'self-test-profile');
      fs.mkdirSync(profile);
      const result = await run(path.join(app, 'Contents', 'MacOS', APP_NAME), ['--self-test'], {
        env: { ...env, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_USER_DATA: profile, ELECTRON_ENABLE_LOGGING: '0' }, timeout: SELF_TEST_TIMEOUT_MS,
      });
      if (result.error || !SELF_TEST_OK.test(result.stdout)) {
        const why = result.error && result.error.killed ? 'timed out' : (errorLines(result.stderr || result.stdout) || (result.error && result.error.message) || 'no "ok" line');
        throw new BuildError(`The self-test of the built app failed: ${why}`);
      }
      testResult = `passed (${result.stdout.trim().split('\n').filter(line => SELF_TEST_OK.test(line)).pop()})`;
    }

    // 5. Replace the old bundle: two renames on the same disk, the old copy is removed afterwards.
    const final = path.join(distDir, `${APP_NAME}.app`);
    const old = path.join(stagingRoot, `${APP_NAME}.old.app`);
    if (fs.existsSync(final)) fs.renameSync(final, old);
    fs.renameSync(app, final);
    const seconds = (now() - started) / 1000;
    log(`Built ${final} (${version}, ${found.join(' + ')}, ${signing.kind === 'certificate' ? 'signed with the local certificate' : 'signed ad hoc'}) in ${seconds.toFixed(1)} s; self-test ${testResult}`);
    return { app: final, version, arch, signing: signing.kind, seconds, selfTest: testResult, sourceHash };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

// The CFBundleIdentifier of an Info.plist (XML, or binary through plutil), or null when it cannot be read.
async function bundleIdOf(plist, run) {
  const converted = await run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist]);
  if (converted.error) return null;
  return converted.stdout.trim() || null;
}

// The copy that waits next to the installed app between the two phases of an install (stageApp, finishApp).
const STAGED_NAME = `.${APP_NAME}.app.staged`;
const PROGRESS_MS = 150;

// The bytes of every regular file below `dir` (links are not followed).
function treeSize(dir) {
  let total = 0;
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of names) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) total += treeSize(file);
    else if (entry.isFile()) { try { total += fs.lstatSync(file).size; } catch { /* just written or gone */ } }
  }
  return total;
}

const shownPath = (installDir, dest) => (installDir === path.join(os.homedir(), 'Applications') ? `~/Applications/${APP_NAME}.app` : dest);

// What is at `dest` may be replaced only when it is nothing or this app. Returns whether there is one.
async function replaceable(dest, shown, run) {
  let existing = null;
  try { existing = fs.lstatSync(dest); } catch { /* not there */ }
  if (!existing) return false;
  const id = existing.isDirectory() ? await bundleIdOf(path.join(dest, 'Contents', 'Info.plist'), run) : null;
  if (id !== BUNDLE_ID) {
    throw new BuildError(`${shown} exists but is not this app (bundle id ${id ? `"${id}"` : 'unknown'}, expected "${BUNDLE_ID}"). Move it away, then install again.`);
  }
  return true;
}

// The first phase of an install while the app runs: the built bundle is checked (hash, codesign --verify), copied next to the installed app and
// checked again there. The installed app is not touched. `onProgress({ step: 'checking' | 'copying', copied, total })`. A failure, or an ended
// process, leaves at most the staged copy, which the service removes. Resolves the staged path.
async function stageApp({
  app = path.join(ROOT, 'dist', `${APP_NAME}.app`),
  installDir = path.join(os.homedir(), 'Applications'),
  expectHash = null,
  env = process.env,
  onProgress = () => {},
} = {}) {
  const run = createRunner(env);
  const dest = path.join(installDir, `${APP_NAME}.app`);
  const staged = path.join(installDir, STAGED_NAME);
  onProgress({ step: 'checking', copied: 0, total: 0 });
  await checkBuilt({ app, expectHash, env });
  await replaceable(dest, shownPath(installDir, dest), run);
  fs.mkdirSync(installDir, { recursive: true });
  fs.rmSync(staged, { recursive: true, force: true });
  const total = treeSize(app);
  const report = () => onProgress({ step: 'copying', copied: Math.min(treeSize(staged), total), total });
  report();
  const timer = setInterval(report, PROGRESS_MS);
  try {
    await must(run, 'ditto', 'ditto', [app, staged], { timeout: PACKAGE_TIMEOUT_MS });
    clearInterval(timer);
    onProgress({ step: 'copying', copied: total, total });
    await checkBuilt({ app: staged, expectHash, env });
    await run('xattr', ['-dr', 'com.apple.quarantine', staged]); // "no such xattr" is not an error
  } catch (error) {
    fs.rmSync(staged, { recursive: true, force: true });
    throw error;
  } finally { clearInterval(timer); }
  return staged;
}

// The second phase: the staged copy takes the installed app's place by two renames (with onlyIfClosed only while no process of it runs).
async function finishApp({
  installDir = path.join(os.homedir(), 'Applications'),
  expectHash = null,
  env = process.env,
  pid = process.pid,
  onlyIfClosed = false,
  log = message => console.log(message),
} = {}) {
  const run = createRunner(env);
  const dest = path.join(installDir, `${APP_NAME}.app`);
  const staged = path.join(installDir, STAGED_NAME);
  const shown = shownPath(installDir, dest);
  if (!fs.existsSync(path.join(staged, 'Contents', 'Info.plist'))) throw new BuildError('There is no staged copy to install');
  if (expectHash) {
    const found = await run('plutil', ['-extract', INFO_KEY, 'raw', '-o', '-', path.join(staged, 'Contents', 'Info.plist')]);
    if (found.error || found.stdout.trim() !== expectHash) throw new BuildError('The staged copy is not from the expected source');
  }
  const existing = await replaceable(dest, shown, run);
  if (onlyIfClosed && existing) {
    const result = await run('pgrep', ['-f', runningPattern(dest)]);
    if (!(result.error && result.code === 1)) throw new AppRunningError(`${APP_NAME} is running; it was not replaced`);
  }
  const old = path.join(installDir, `.${APP_NAME}.app.old-${pid}`);
  try {
    if (existing) fs.renameSync(dest, old);
    try { fs.renameSync(staged, dest); } catch (error) {
      if (existing) fs.renameSync(old, dest);
      throw error;
    }
  } finally {
    fs.rmSync(old, { recursive: true, force: true });
  }
  log(`Installed ${shown}`);
  return dest;
}

// Copies <app> to <installDir>/T-Agent Browser.app (default ~/Applications). An existing copy is replaced only when it is this app (bundle id
// local.t-agent.browser); anything else there is left alone and the install stops. The copy is made next to the final place and renamed into it.
// Resolves the installed path.
async function installApp({
  app = path.join(ROOT, 'dist', `${APP_NAME}.app`),
  installDir = path.join(os.homedir(), 'Applications'),
  env = process.env,
  pid = process.pid,
  log = message => console.log(message),
  onlyIfClosed = false,
} = {}) {
  const run = createRunner(env);
  if (!fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) throw new BuildError(`Nothing to install: ${app} was not built`);
  const dest = path.join(installDir, `${APP_NAME}.app`);
  const shown = shownPath(installDir, dest);
  const existing = await replaceable(dest, shown, run);
  // Whether the installed app runs; only "no process matches" (pgrep exit code 1) counts as closed.
  const assertClosed = async () => {
    if (!onlyIfClosed || !existing) return;
    const result = await run('pgrep', ['-f', runningPattern(dest)]);
    if (!(result.error && result.code === 1)) throw new AppRunningError(`${APP_NAME} is running; it was not replaced`);
  };
  await assertClosed();
  fs.mkdirSync(installDir, { recursive: true });
  const temporary = path.join(installDir, `.${APP_NAME}.app.install-${pid}`);
  const old = path.join(installDir, `.${APP_NAME}.app.old-${pid}`);
  fs.rmSync(temporary, { recursive: true, force: true });
  try {
    // ditto keeps symlinks, permissions and extended attributes of the signed bundle as they are.
    await must(run, 'ditto', 'ditto', [app, temporary], { timeout: PACKAGE_TIMEOUT_MS });
    // Looked at again right before the rename: an Electron app keeps loading files from its bundle.
    await assertClosed();
    if (existing) fs.renameSync(dest, old);
    try { fs.renameSync(temporary, dest); } catch (error) {
      if (existing) fs.renameSync(old, dest);
      throw error;
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
  }
  // A copy made from a downloaded checkout could carry the quarantine flag, which Gatekeeper would act on. "No such xattr" is not an error.
  const cleared = await run('xattr', ['-dr', 'com.apple.quarantine', dest]);
  if (cleared.error && !/no such xattr/i.test(cleared.stderr)) log(`Note: could not clear the quarantine flag: ${String(cleared.stderr).trim().split('\n')[0] || cleared.error.message}`);
  log(`Installed ${shown}. Open it with: open ${shown.includes(' ') ? `"${shown}"` : shown}`);
  return dest;
}

// Throws unless the built bundle at `app` is whole (codesign --verify) and carries `expectHash`.
async function checkBuilt({ app, expectHash, env = process.env }) {
  const run = createRunner(env);
  const plist = path.join(app, 'Contents', 'Info.plist');
  if (!fs.existsSync(plist)) throw new BuildError(`Nothing to install: ${app} was not built`);
  if (expectHash) {
    const found = await run('plutil', ['-extract', INFO_KEY, 'raw', '-o', '-', plist]);
    if (found.error || found.stdout.trim() !== expectHash) throw new BuildError('The built app is not from the expected source; build it again');
  }
  await must(run, 'codesign --verify', 'codesign', ['--verify', '--deep', '--strict', app]);
}

// `buildOptions` and `installOptions` replace paths and tools of buildApp and installApp (tests only).
async function main(argv = process.argv.slice(2), { env = process.env, log = message => console.log(message), error = message => console.error(message), buildOptions = {}, installOptions = {} } = {}) {
  try {
    const options = parseArgs(argv);
    if (options.help) { log(USAGE.trimEnd()); return 0; }
    const installDir = options.installDir || env.TA_BROWSER_APP_INSTALL_DIR || path.join(os.homedir(), 'Applications');
    const app_ = () => path.join(buildOptions.distDir || path.join(buildOptions.root || ROOT, 'dist'), `${APP_NAME}.app`);
    if (options.stageOnly) {
      await stageApp({
        app: app_(), installDir, expectHash: options.expectHash, env,
        onProgress: progress => log(`progress ${JSON.stringify(progress)}`), ...installOptions,
      });
      return 0;
    }
    if (options.finishOnly) {
      await finishApp({ installDir, expectHash: options.expectHash, env, log, onlyIfClosed: options.onlyIfClosed, ...installOptions });
      return 0;
    }
    if (options.installOnly) {
      const app = path.join(buildOptions.distDir || path.join(buildOptions.root || ROOT, 'dist'), `${APP_NAME}.app`);
      await checkBuilt({ app, expectHash: options.expectHash, env });
      await installApp({ app, installDir, env, log, onlyIfClosed: options.onlyIfClosed, ...installOptions });
      return 0;
    }
    const built = await buildApp({ ...buildOptions, arch: options.arch, selfTest: options.selfTest, adHoc: options.adHoc, env, log });
    if (options.install) await installApp({ app: built.app, installDir, env, log, ...installOptions });
    return 0;
  } catch (failure) {
    error(failure instanceof BuildError ? failure.message : (failure && failure.stack) || String(failure));
    return failure instanceof AppRunningError ? EXIT_APP_RUNNING : 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { buildApp, installApp, stageApp, finishApp, STAGED_NAME, main, parseArgs, chooseSigning, extraInfo, devicePlistKeys, defaultBrowserPlistKeys, BuildError, buildHelper, ARCHS, BUNDLE_ID, APP_NAME, CATEGORY, IGNORE, SELF_TEST_OK, HELPER_NAME, AppRunningError, EXIT_APP_RUNNING };
