#!/usr/bin/env node
// Builds dist/T-Agent.app, the native macOS front end of T-Agent, from apps/macos/*.swift with the command line tools only (no Xcode project), and
// optionally installs it into ~/Applications. Run by the person (`npm run build:mac-app`), and by the server after an update when an installed
// app's shell code changed (services/mac-app-autobuild.js, with --install and the host architecture); install.sh and the update never run it.
// See "Building and installing" and "Automatic rebuild after an update" in docs/design/mac-app.md.
//
//   npm run build:mac-app                       universal (x86_64 + arm64) dist/T-Agent.app
//   npm run build:mac-app -- --arch arm64       one architecture (faster while developing)
//   npm run build:mac-app -- --install          build, copy to ~/Applications/T-Agent.app, then remove dist/T-Agent.app
//   npm run build:mac-app -- --icon-preview <file.png>   also write the 1024 px icon there
//
// Steps: find swiftc safely (lib/swift-toolchain.js: never the /usr/bin/swiftc stub, which opens the install dialog on a Mac without the tools);
// compile the sorted sources once per architecture (`-O -swift-version 5 -target <arch>-apple-macos12.0` and the frameworks of FRAMEWORKS) and
// draw the icon (scripts/mac-app/make-icon.swift, from scripts/app-icons/t-agent.png -> .iconset -> `iconutil -c icns`), all at the same time; `lipo -create` the universal executable;
// lay out the bundle with Info.plist (written here, checked with `plutil -lint`) and PkgInfo; sign it (ad hoc, `codesign --force --deep --sign -
// --timestamp=none`; with --install with this Mac's own certificate, see "The local signing identity" below); verify it (`codesign --verify --strict`, `lipo -archs`); run `T-Agent --self-test` when the host architecture was built and
// the sources support that flag (the GUI is never launched); then replace dist/T-Agent.app in one step (the bundle is staged next to it).
// Info.plist carries TAgentSourceHash, the hash of the build inputs (lib/mac-app-source.js), read before compiling.
// Intermediate files go to a temporary folder that is removed at the end.
//
// TA_MAC_APP_HOME (tests only) replaces the home folder that --install copies into.
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findSwiftToolchain, firstLine } = require('../lib/swift-toolchain');
const { INFO_KEY, appSources, hashInputs } = require('../lib/mac-app-source');

const ROOT = path.resolve(__dirname, '..');
const ICON_SOURCE = path.join(__dirname, 'mac-app', 'make-icon.swift');
const ICON_ART = path.join(__dirname, 'app-icons', 't-agent.png');
const APP_NAME = 'T-Agent';
const BUNDLE_ID = 'local.t-agent.app';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const URL_SCHEME = 't-agent';
const MIN_MACOS = '12.0';
const ARCHS = ['x86_64', 'arm64'];
// The screenshot tools' frameworks. ScreenCaptureKit (12.3) and VisionKit (13) are newer than the minimum system, so they are linked weakly and
// their calls are behind availability checks ("Screenshot tools" in docs/design/mac-screenshot.md).
const FRAMEWORKS = ['-framework', 'AppKit', '-framework', 'WebKit', '-framework', 'Vision',
  '-Xlinker', '-weak_framework', '-Xlinker', 'ScreenCaptureKit', '-Xlinker', '-weak_framework', '-Xlinker', 'VisionKit'];
const COMPILE_TIMEOUT_MS = 15 * 60 * 1000;
const TOOL_TIMEOUT_MS = 2 * 60 * 1000;
const SELF_TEST_TIMEOUT_MS = 2 * 60 * 1000;
const NO_TOOLS = 'Install the Xcode command line tools: xcode-select --install';
const ICON_FILES = [
  ['icon_16x16', 16], ['icon_16x16@2x', 32], ['icon_32x32', 32], ['icon_32x32@2x', 64], ['icon_128x128', 128],
  ['icon_128x128@2x', 256], ['icon_256x256', 256], ['icon_256x256@2x', 512], ['icon_512x512', 512], ['icon_512x512@2x', 1024],
];

class BuildError extends Error {}

// ---- The local signing identity ----
// With --install the app is signed with a self-signed certificate made on this Mac, so that macOS keeps the Screen Recording permission across
// rebuilds: the designated requirement names the certificate, not the hash of one build ("Building and installing" in docs/design/mac-app.md). It
// lives in a keychain of its own under <home>/Library/Application Support/T-Agent/signing/ (folder 0700, files 0600): the keychain, its random
// password and the certificate. macOS 26 finds no identity in a keychain that is not in the user's search list, even with --keychain, so for the
// codesign call that signs, and only then, the keychain is put after the existing entries of that list; the previous list is written back right
// after, also when signing fails or the build is interrupted. No other keychain is touched. Passwords and keys never reach the output; the key and
// the p12 are deleted right after the import.
const SIGNING_NAME = 'T-Agent local signing';
const SIGNING_FILES = { keychain: 'signing.keychain-db', password: 'password', certificate: 'certificate.pem' };
const signingFolder = home => path.join(home, 'Library', 'Application Support', 'T-Agent', 'signing');
const CERTIFICATE_CONFIG = [
  '[req]', 'distinguished_name = dn', 'prompt = no', 'x509_extensions = ext',
  '[dn]', `CN = ${SIGNING_NAME}`,
  '[ext]', 'basicConstraints = critical,CA:false', 'keyUsage = critical,digitalSignature', 'extendedKeyUsage = critical,codeSigning', '',
].join('\n');

// Runs a signing tool. A failure says the step and the tool's own first line, never the command (it carries the password).
async function signingStep(run, label, file, args, secret) {
  const result = await run(file, args);
  if (!result.error) return result;
  const said = result.error.code === 'ENOENT' ? `${path.basename(file)} was not found` : firstLine(result.stderr);
  const detail = secret ? String(said || '').split(secret).join('***') : said;
  throw new BuildError(`${label} failed${detail ? ` (${detail})` : ''}`);
}

// The keychain paths of `security list-keychains -d user`.
const keychainList = text => String(text).split('\n').map(line => line.trim().replace(/^"|"$/g, '')).filter(Boolean);

// Creating a keychain can add it to the user's search list: put the list back as it was. An empty list is never written.
async function restoreSearchList(run, security, before) {
  const after = keychainList((await signingStep(run, 'Reading the keychain list', security, ['list-keychains', '-d', 'user'])).stdout);
  if (before.length && after.join('\n') !== before.join('\n')) {
    await signingStep(run, 'Restoring the keychain list', security, ['list-keychains', '-d', 'user', '-s', ...before]);
  }
}

// A keychain path as `security` may print it: links resolved (/var is /private/var on macOS).
function realKeychain(file) {
  try { return fs.realpathSync(file); } catch { return path.resolve(file); }
}

// Runs `work` with `keychain` at the end of the user's search list, then writes the previous list back. An entry of our keychain left by an
// interrupted run is not part of the previous list, so it goes too. A list that cannot be read, or that holds nothing else, is left alone: an
// empty list is never written. SIGINT, SIGTERM and SIGHUP write the list back before the process ends (SIGKILL cannot: the next build cleans up).
async function withKeychainInSearchList({ run, security, env, keychain, log }, work) {
  const listed = await run(security, ['list-keychains', '-d', 'user']);
  const ours = realKeychain(keychain);
  const before = listed.error ? [] : keychainList(listed.stdout).filter(file => realKeychain(file) !== ours);
  if (!before.length) return work();
  const restore = ['list-keychains', '-d', 'user', '-s', ...before];
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const unhook = () => { for (const signal of signals) process.removeListener(signal, interrupted); };
  function interrupted(signal) {
    unhook();
    try { childProcess.execFileSync(security, restore, { env, stdio: 'ignore', timeout: TOOL_TIMEOUT_MS }); } catch { /* the next build cleans up */ }
    process.kill(process.pid, signal);
  }
  for (const signal of signals) process.on(signal, interrupted);
  try {
    await signingStep(run, 'Adding the keychain to the list', security, ['list-keychains', '-d', 'user', '-s', ...before, keychain]);
    return await work();
  } finally {
    // A failure here must not replace a good signature with an ad hoc one, so it is only reported.
    const restored = await run(security, restore);
    if (restored.error) log(`Note: could not restore the keychain list: ${firstLine(restored.stderr) || restored.error.message}`);
    unhook();
  }
}

async function createIdentity({ run, security, openssl, folder, files }) {
  // A half-made folder is made again from nothing.
  if (fs.existsSync(files.keychain)) await run(security, ['delete-keychain', files.keychain]);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.chmodSync(folder, 0o700);
  const password = crypto.randomBytes(32).toString('hex');
  const key = path.join(folder, 'key.pem');
  const certificate = path.join(folder, 'certificate.new.pem');
  const bundle = path.join(folder, 'identity.p12');
  const config = path.join(folder, 'certificate.cnf');
  const before = keychainList((await signingStep(run, 'Reading the keychain list', security, ['list-keychains', '-d', 'user'])).stdout);
  try {
    // Made empty first with their mode, which the tools keep.
    for (const file of [files.password, key, certificate, bundle, config]) fs.writeFileSync(file, '', { mode: 0o600 });
    fs.writeFileSync(files.password, password);
    fs.writeFileSync(config, CERTIFICATE_CONFIG);
    await signingStep(run, 'Making the certificate', openssl,
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-keyout', key, '-out', certificate, '-config', config], password);
    await signingStep(run, 'Packing the certificate', openssl,
      ['pkcs12', '-export', '-inkey', key, '-in', certificate, '-name', SIGNING_NAME, '-out', bundle, '-passout', `file:${files.password}`], password);
    try {
      await signingStep(run, 'Creating the keychain', security, ['create-keychain', '-p', password, files.keychain], password);
    } finally {
      await restoreSearchList(run, security, before);
    }
    await signingStep(run, 'Setting up the keychain', security, ['set-keychain-settings', files.keychain], password);
    await signingStep(run, 'Unlocking the keychain', security, ['unlock-keychain', '-p', password, files.keychain], password);
    await signingStep(run, 'Importing the certificate', security, ['import', bundle, '-k', files.keychain, '-P', password, '-T', '/usr/bin/codesign'], password);
    await signingStep(run, 'Allowing codesign', security,
      ['set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, files.keychain], password);
    // The certificate's name is the mark of a complete folder, so it comes last.
    fs.renameSync(certificate, files.certificate);
  } finally {
    for (const file of [key, bundle, config, certificate]) fs.rmSync(file, { force: true });
  }
}

// Signs `app` with the identity of <home>, making it first when it is not there. Throws with a reason when it cannot.
async function signWithLocalIdentity({ run, app, home, security, openssl, env, log }) {
  const folder = signingFolder(home);
  const files = Object.fromEntries(Object.entries(SIGNING_FILES).map(([name, file]) => [name, path.join(folder, file)]));
  if (!Object.values(files).every(file => fs.existsSync(file))) await createIdentity({ run, security, openssl, folder, files });
  fs.chmodSync(folder, 0o700);
  const password = fs.readFileSync(files.password, 'utf8').trim();
  // Locked again after a restart of the Mac.
  await signingStep(run, 'Unlocking the keychain', security, ['unlock-keychain', '-p', password, files.keychain], password);
  const print = await signingStep(run, 'Reading the certificate', openssl, ['x509', '-in', files.certificate, '-noout', '-fingerprint', '-sha1'], password);
  const sha1 = (print.stdout.split('=')[1] || '').replace(/[:\s]/g, '').toUpperCase();
  if (!/^[0-9A-F]{40}$/.test(sha1)) throw new BuildError('Reading the certificate failed (no fingerprint)');
  await withKeychainInSearchList({ run, security, env, keychain: files.keychain, log }, () =>
    signingStep(run, 'Signing', 'codesign', ['--force', '--deep', '--keychain', files.keychain, '--sign', sha1, '--timestamp=none', app], password));
  await signingStep(run, 'Checking the signature', 'codesign', ['--verify', '--strict', app], password);
  for (const file of Object.values(files)) fs.chmodSync(file, 0o600);
}

// The designated requirement as codesign prints it, or ''.
async function designatedRequirement(run, app) {
  const result = await run('codesign', ['-d', '-r-', app]);
  const line = `${result.stdout}\n${result.stderr}`.split('\n').find(text => text.includes('designated =>'));
  return line ? line.slice(line.indexOf('designated =>') + 'designated =>'.length).trim() : '';
}

// process.arch -> the architecture name of swiftc and lipo.
const archName = arch => (arch === 'x64' ? 'x86_64' : arch);

function parseArgs(argv) {
  const options = { archs: ARCHS.slice(), install: false, iconPreview: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++index];
      if (!next) throw new BuildError(`${arg.split('=')[0]} needs a value`);
      return next;
    };
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--install') options.install = true;
    else if (arg === '--arch' || arg.startsWith('--arch=')) {
      const arch = value();
      if (!ARCHS.includes(arch)) throw new BuildError(`Unknown architecture "${arch}"; use --arch x86_64 or --arch arm64`);
      options.archs = [arch];
    } else if (arg === '--icon-preview' || arg.startsWith('--icon-preview=')) options.iconPreview = path.resolve(value());
    else throw new BuildError(`Unknown option "${arg}" (see --help)`);
  }
  return options;
}

const USAGE = `Usage: npm run build:mac-app [-- options]
  --arch x86_64|arm64     build one architecture instead of both
  --install               sign with this Mac's own certificate and copy the app to ~/Applications/T-Agent.app
  --icon-preview <file>   also write the 1024 px icon to <file>
`;

const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A property list value as XML, indented by `depth` tabs.
function plistValue(value, depth) {
  const pad = '\t'.repeat(depth);
  if (value === true || value === false) return `${pad}<${value}/>`;
  if (Array.isArray(value)) return [`${pad}<array>`, ...value.map(item => plistValue(item, depth + 1)), `${pad}</array>`].join('\n');
  if (value && typeof value === 'object') {
    const lines = [`${pad}<dict>`];
    for (const [key, item] of Object.entries(value)) lines.push(`${pad}\t<key>${xml(key)}</key>`, plistValue(item, depth + 1));
    lines.push(`${pad}</dict>`);
    return lines.join('\n');
  }
  return `${pad}<string>${xml(value)}</string>`;
}

// The keys of Contents/Info.plist (the contract of the app: identity, URL scheme, microphone text, category, minimum system), and the hash
// of the build inputs when given (TAgentSourceHash: services/mac-app-autobuild.js rebuilds an installed app whose value differs).
function infoDictionary(version, sourceHash = null) {
  return {
    CFBundleDevelopmentRegion: 'en',
    CFBundleDisplayName: APP_NAME,
    CFBundleExecutable: APP_NAME,
    CFBundleIconFile: 'AppIcon',
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: APP_NAME,
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    CFBundleURLTypes: [{ CFBundleURLName: BUNDLE_ID, CFBundleURLSchemes: [URL_SCHEME] }],
    LSApplicationCategoryType: 'public.app-category.developer-tools',
    LSMinimumSystemVersion: MIN_MACOS,
    NSHighResolutionCapable: true,
    NSMicrophoneUsageDescription: 'T-Agent uses the microphone for voice input.',
    NSPrincipalClass: 'NSApplication',
    // The page is served over plain http on this Mac (127.0.0.1) or the local network.
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    ...(sourceHash ? { [INFO_KEY]: sourceHash } : {}),
  };
}

function infoPlist(version, sourceHash = null) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistValue(infoDictionary(version, sourceHash), 0),
    '</plist>',
    '',
  ].join('\n');
}

function readVersion(root) {
  let version;
  try { version = JSON.parse(fs.readFileSync(path.join(root, 'VERSION.json'), 'utf8')).app_version; } catch (error) {
    throw new BuildError(`Cannot read the version from VERSION.json: ${error.message}`);
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new BuildError(`VERSION.json has no valid app_version (${version})`);
  return version;
}

// `run(file, args, options)` -> { error, code, stdout, stderr }; never rejects. A command name is looked up in options.env.PATH.
function createRunner(env) {
  return (file, args, options = {}) => new Promise(resolve => {
    try {
      childProcess.execFile(file, args, { maxBuffer: 16 * 1024 * 1024, env, timeout: TOOL_TIMEOUT_MS, ...options }, (error, stdout, stderr) => resolve({
        error, code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''),
      }));
    } catch (error) { resolve({ error, code: null, stdout: '', stderr: '' }); }
  });
}

// The lines of a compiler's output worth showing: its errors (at most 20), else its last lines.
function errorLines(text) {
  const lines = String(text || '').split('\n').map(line => line.trimEnd()).filter(Boolean);
  const errors = lines.filter(line => /\berror\b/i.test(line));
  return (errors.length ? errors : lines.slice(-10)).slice(0, 20).join('\n');
}

// Runs a tool that must succeed; throws a BuildError naming it otherwise.
async function must(run, label, file, args, options) {
  const result = await run(file, args, options);
  if (result.error) {
    if (result.error.code === 'ENOENT') throw new BuildError(`${path.basename(file)} was not found. ${NO_TOOLS}`);
    const detail = result.error.killed ? 'timed out' : (errorLines(result.stderr || result.stdout) || result.error.message);
    throw new BuildError(`${label} failed: ${detail}`);
  }
  return result;
}

// Builds the bundle and puts it at <distDir>/T-Agent.app. Every path and tool location can be replaced (tests). Resolves
// { app, version, archs, seconds, selfTest: 'passed' | 'skipped: ...', sourceHash }.
async function buildApp({
  root = ROOT,
  sourceDir = path.join(root, 'apps', 'macos'),
  distDir = path.join(root, 'dist'),
  iconSource = ICON_SOURCE,
  iconArt = ICON_ART,
  buildScript = __filename,
  archs = ARCHS.slice(),
  iconPreview = null,
  signingHome = null, // the home folder whose local signing identity signs the app (--install); null: ad hoc
  security = '/usr/bin/security',
  openssl = '/usr/bin/openssl', // the system LibreSSL: `security` cannot read the p12 of a newer OpenSSL
  env = process.env,
  platform = process.platform,
  hostArch = archName(process.arch),
  xcodeSelect,
  xcrun,
  tmpDir = os.tmpdir(),
  pid = process.pid,
  log = message => console.log(message),
  now = Date.now,
} = {}) {
  const started = now();
  if (platform !== 'darwin') throw new BuildError('The Mac app can only be built on macOS');
  const version = readVersion(root);
  const sources = appSources(sourceDir);
  if (!sources.some(file => path.basename(file) === 'main.swift')) {
    throw new BuildError(`No app sources: ${path.relative(root, sourceDir) || sourceDir} needs main.swift (and the other *.swift files of the app)`);
  }
  // The hash of exactly the files this build compiles, read before compiling (lib/mac-app-source.js).
  let sourceHash;
  try { sourceHash = hashInputs({ sources, buildScript, iconSource, iconArt }); } catch (error) { throw new BuildError(`Cannot read the build inputs: ${error.message}`); }
  const run = createRunner(env);
  const toolchain = await findSwiftToolchain(run, { xcodeSelect, xcrun });
  if (!toolchain) throw new BuildError(`swiftc was not found. ${NO_TOOLS}`);
  const compileEnv = { ...env, ...(toolchain.sdkRoot ? { SDKROOT: toolchain.sdkRoot } : {}) };
  log(`Building ${APP_NAME}.app ${version} for ${archs.join(' + ')} from ${sources.length} Swift file(s) with ${toolchain.swiftc}`);

  const work = fs.mkdtempSync(path.join(tmpDir, 'ta-mac-app-'));
  fs.mkdirSync(distDir, { recursive: true });
  const stagingRoot = path.join(distDir, `.build-${pid}`);
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  try {
    // 1. The executables (one per architecture) and the icon, at the same time.
    const compileArch = async arch => {
      const out = path.join(work, `${APP_NAME}-${arch}`);
      const result = await run(toolchain.swiftc, [
        '-O', '-swift-version', '5', '-target', `${arch}-apple-macos${MIN_MACOS}`, ...FRAMEWORKS, ...sources, '-o', out,
      ], { env: compileEnv, timeout: COMPILE_TIMEOUT_MS });
      if (result.error) return { arch, error: result.error.killed ? 'timed out' : (errorLines(result.stderr || result.stdout) || result.error.message) };
      return { arch, out };
    };
    const icon = (async () => {
      const tool = path.join(work, 'make-icon');
      await must(run, 'Building the icon tool', toolchain.swiftc, ['-Onone', '-swift-version', '5', '-framework', 'AppKit', iconSource, '-o', tool],
        { env: compileEnv, timeout: COMPILE_TIMEOUT_MS });
      const iconset = path.join(work, 'AppIcon.iconset');
      await must(run, 'Drawing the icon', tool, [iconset, iconArt]);
      const missing = ICON_FILES.map(([name]) => `${name}.png`).filter(name => !fs.existsSync(path.join(iconset, name)));
      if (missing.length) throw new BuildError(`Drawing the icon failed: missing ${missing.join(', ')}`);
      const icns = path.join(work, 'AppIcon.icns');
      await must(run, 'iconutil', 'iconutil', ['-c', 'icns', iconset, '-o', icns]);
      if (!fs.existsSync(icns)) throw new BuildError('iconutil failed: no AppIcon.icns was written');
      return { icns, preview: path.join(iconset, 'icon_512x512@2x.png') };
    })();
    // Both finish before anything is reported, so no compiler still writes into the temporary folder when it is removed.
    const [compiled, drawn] = await Promise.all([Promise.all(archs.map(compileArch)), icon.then(value => ({ value }), failure => ({ failure }))]);
    const failed = compiled.filter(item => item.error);
    if (failed.length) {
      const built = compiled.filter(item => !item.error).map(item => item.arch);
      // The same error for every architecture (a mistake in the source) is shown once.
      const groups = new Map();
      for (const item of failed) groups.set(item.error, [...(groups.get(item.error) || []), item.arch]);
      const lines = [...groups].map(([text, names]) => `Could not build for ${names.join(' and ')}:\n${text}`);
      if (built.length) lines.push(`Build only ${built.join(' and ')} with: npm run build:mac-app -- --arch ${built[0]}`);
      throw new BuildError(lines.join('\n'));
    }
    if (drawn.failure) throw drawn.failure;
    const { icns, preview } = drawn.value;

    // 2. The bundle, staged next to its final place.
    const app = path.join(stagingRoot, `${APP_NAME}.app`);
    const contents = path.join(app, 'Contents');
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
    const executable = path.join(contents, 'MacOS', APP_NAME);
    if (compiled.length > 1) await must(run, 'lipo', 'lipo', ['-create', '-output', executable, ...compiled.map(item => item.out)]);
    else fs.copyFileSync(compiled[0].out, executable);
    fs.chmodSync(executable, 0o755);
    fs.copyFileSync(icns, path.join(contents, 'Resources', 'AppIcon.icns'));
    const plist = path.join(contents, 'Info.plist');
    fs.writeFileSync(plist, infoPlist(version, sourceHash));
    fs.writeFileSync(path.join(contents, 'PkgInfo'), 'APPL????');
    await must(run, 'plutil -lint', 'plutil', ['-lint', plist]);

    // 3. Signature and checks: the local identity with --install, else (and when that fails) ad hoc.
    let signed = false;
    if (signingHome) {
      try {
        await signWithLocalIdentity({ run, app, home: signingHome, security, openssl, env, log });
        signed = true;
      } catch (failure) {
        // A file error names paths only; the steps' own errors never carry the password.
        log(`signed ad hoc: ${failure.message}; macOS may ask for Screen Recording again`);
      }
    }
    if (!signed) {
      await must(run, 'codesign', 'codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app]);
      await must(run, 'codesign --verify', 'codesign', ['--verify', '--strict', app]);
    }
    if (signingHome) {
      const requirement = await designatedRequirement(run, app);
      if (requirement) log(`Signed ${signed ? `with "${SIGNING_NAME}"` : 'ad hoc'}; designated requirement: ${requirement}`);
    }
    const lipo = await must(run, 'lipo -archs', 'lipo', ['-archs', executable]);
    const found = lipo.stdout.trim().split(/\s+/).filter(Boolean).sort();
    if (found.join(' ') !== archs.slice().sort().join(' ')) {
      throw new BuildError(`The executable has the architectures "${found.join(' ')}" instead of "${archs.join(' ')}"`);
    }

    // 4. The self-test: pure logic checks of the app, no window, no network. Only for the host architecture, and only when the sources have it
    // (an app without the flag would open its window).
    let selfTest;
    const supportsSelfTest = sources.some(file => fs.readFileSync(file, 'utf8').includes('--self-test'));
    if (!archs.includes(hostArch)) selfTest = `skipped: this Mac runs ${hostArch}`;
    else if (!supportsSelfTest) selfTest = 'skipped: the app sources do not support --self-test yet';
    else {
      const home = path.join(work, 'self-test-home');
      fs.mkdirSync(home);
      const result = await run(executable, ['--self-test'], { env: { ...env, TAGENT_HOME: home, T_AGENT_DATA_DIR: home }, timeout: SELF_TEST_TIMEOUT_MS });
      const summary = result.stdout.split('\n').map(line => line.trim()).filter(line => /^\d+ passed, \d+ failed$/.test(line)).pop();
      if (result.error) {
        const failures = result.stdout.split('\n').filter(line => /^FAIL/.test(line)).slice(0, 20).join('\n');
        throw new BuildError(`The self-test of the built app failed${result.error.killed ? ' (timed out)' : ''}: ${summary || firstLine(result.stderr) || result.error.message}${failures ? `\n${failures}` : ''}`);
      }
      selfTest = `passed${summary ? ` (${summary})` : ''}`;
    }
    if (iconPreview) {
      fs.mkdirSync(path.dirname(iconPreview), { recursive: true });
      fs.copyFileSync(preview, iconPreview);
    }

    // 5. Replace the old bundle: two renames on the same disk, the old copy is removed afterwards.
    const final = path.join(distDir, `${APP_NAME}.app`);
    const old = path.join(stagingRoot, `${APP_NAME}.old.app`);
    if (fs.existsSync(final)) fs.renameSync(final, old);
    fs.renameSync(app, final);
    const seconds = (now() - started) / 1000;
    log(`Built ${final} (${version}, ${found.join(' + ')}) in ${seconds.toFixed(1)} s; self-test ${selfTest}`);
    return { app: final, version, archs: found, seconds, selfTest, sourceHash };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

// The CFBundleIdentifier of an Info.plist (XML, or binary through plutil), or null when it cannot be read.
async function bundleIdOf(plist, run) {
  let text;
  try { text = fs.readFileSync(plist, 'utf8'); } catch { return null; }
  if (text.startsWith('bplist')) {
    const converted = await run('plutil', ['-convert', 'xml1', '-o', '-', plist]);
    if (converted.error) return null;
    text = converted.stdout;
  }
  const match = text.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/);
  return match ? match[1].trim() : null;
}

// After a successful install: unregisters the built bundle from Launch Services and removes it, so that the search of macOS finds only the
// installed app. A failure here never fails the install. lsregister also fails for a bundle it does not know, so its result is not looked at.
async function removeBuiltApp({ app, env = process.env, lsregister = LSREGISTER, log = message => console.log(message) }) {
  await createRunner(env)(lsregister, ['-u', app]);
  try {
    fs.rmSync(app, { recursive: true, force: true });
    log(`Removed ${app}, so that only the installed app is found`);
  } catch (error) { log(`Note: could not remove ${app}: ${error.message}`); }
}

// Copies <distDir>/T-Agent.app to <home>/Applications/T-Agent.app. An existing copy is replaced only when it is this app (bundle id
// local.t-agent.app); anything else there is left alone and the install stops. Never writes to /Applications. Resolves the installed path.
async function installApp({
  app = path.join(ROOT, 'dist', `${APP_NAME}.app`),
  home = os.homedir(),
  env = process.env,
  pid = process.pid,
  log = message => console.log(message),
} = {}) {
  const run = createRunner(env);
  if (!fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) throw new BuildError(`Nothing to install: ${app} was not built`);
  const folder = path.join(home, 'Applications');
  const dest = path.join(folder, `${APP_NAME}.app`);
  const shown = home === os.homedir() ? `~/Applications/${APP_NAME}.app` : dest;
  let existing = null;
  try { existing = fs.lstatSync(dest); } catch { /* not there */ }
  if (existing) {
    const id = existing.isDirectory() ? await bundleIdOf(path.join(dest, 'Contents', 'Info.plist'), run) : null;
    if (id !== BUNDLE_ID) {
      throw new BuildError(`${shown} exists but is not this app (bundle id ${id ? `"${id}"` : 'unknown'}, expected "${BUNDLE_ID}"). Move it away, then install again.`);
    }
  }
  fs.mkdirSync(folder, { recursive: true });
  const temporary = path.join(folder, `.${APP_NAME}.app.install-${pid}`);
  const old = path.join(folder, `.${APP_NAME}.app.old-${pid}`);
  fs.rmSync(temporary, { recursive: true, force: true });
  try {
    fs.cpSync(app, temporary, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    if (existing) fs.renameSync(dest, old);
    fs.renameSync(temporary, dest);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
  }
  // A copy made from a downloaded checkout could carry the quarantine flag, which would make Gatekeeper refuse the ad-hoc signed app. "No such
  // xattr" when there is none is not an error.
  const cleared = await run('xattr', ['-dr', 'com.apple.quarantine', dest]);
  if (cleared.error && !/no such xattr/i.test(cleared.stderr)) log(`Note: could not clear the quarantine flag: ${firstLine(cleared.stderr) || cleared.error.message}`);
  log(`Installed ${shown}. Open it with: open ${shown.includes(' ') ? `"${shown}"` : shown}`);
  log('The T-Agent web service keeps running when the app quits, and browsers can still use it.');
  return dest;
}

// `buildOptions` replaces paths and tool locations of buildApp and `lsregister` that tool's location (tests only).
async function main(argv = process.argv.slice(2), { env = process.env, log = message => console.log(message), error = message => console.error(message), buildOptions = {}, lsregister } = {}) {
  try {
    const options = parseArgs(argv);
    if (options.help) { log(USAGE.trimEnd()); return 0; }
    const home = env.TA_MAC_APP_HOME || os.homedir();
    const built = await buildApp({ ...buildOptions, archs: options.archs, iconPreview: options.iconPreview, signingHome: options.install ? home : null, env, log });
    if (options.install) {
      await installApp({ app: built.app, home, env, log });
      await removeBuiltApp({ app: built.app, env, lsregister, log });
    }
    return 0;
  } catch (failure) {
    error(failure instanceof BuildError ? failure.message : (failure && failure.stack) || String(failure));
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

// The signing and runner helpers are shared with scripts/build-mac-input.js.
module.exports = { signWithLocalIdentity, designatedRequirement, createRunner, bundleIdOf, errorLines, FRAMEWORKS, SIGNING_NAME, signingFolder, buildApp, installApp, main, parseArgs, infoPlist, infoDictionary, appSources, BuildError, ARCHS, BUNDLE_ID, APP_NAME, ICON_FILES, NO_TOOLS };
