#!/usr/bin/env node
// Builds the Android app (apps/android) into apps/android/dist/t-agent.apk with Gradle, and writes dist/t-agent.json beside it
// ({ version, version_code, built_at, size, sha256 }). See apps/android/README.md.
//
//   node scripts/android-app/build.js            release APK (signed with apps/android/signing.properties, else the debug keystore)
//   node scripts/android-app/build.js --debug    debug APK
//   node scripts/android-app/build.js --test     only the unit tests (:app:testDebugUnitTest)
//
// It needs a JDK 17 or newer and the Android SDK (platform 35, build tools); nothing is installed by this script. The finders look at
// the environment first (JAVA_HOME, ANDROID_HOME, ANDROID_SDK_ROOT), then at the places T-Agent machines use.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const APP_DIR = path.join(ROOT, 'apps', 'android');
const DIST_DIR = path.join(APP_DIR, 'dist');
const MIN_JAVA = 17;

// The major version of the JDK in `home` (17 for "17.0.9", 8 for "1.8.0_392"), or 0 when `home` is no JDK.
function javaMajor(home) {
  const java = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (!fs.existsSync(java)) return 0;
  const run = spawnSync(java, ['-version'], { encoding: 'utf8', timeout: 20000 });
  if (run.error) return 0;
  const match = /version "(\d+)(?:\.(\d+))?/.exec(`${run.stderr || ''}${run.stdout || ''}`);
  if (!match) return 0;
  return match[1] === '1' ? Number(match[2] || 0) : Number(match[1]);
}

const isJdk = home => Boolean(home) && fs.existsSync(home) && javaMajor(home) >= MIN_JAVA;

// JAVA_HOME of a JDK 17 or newer: the environment, then ~/.local/jdk17 (macOS layout, then plain), then /usr/libexec/java_home.
function findJavaHome({ env = process.env, homedir = os.homedir(), platform = process.platform, javaHomeTool = '/usr/libexec/java_home' } = {}) {
  const candidates = [
    env.JAVA_HOME,
    path.join(homedir, '.local', 'jdk17', 'Contents', 'Home'),
    path.join(homedir, '.local', 'jdk17'),
  ];
  for (const candidate of candidates) if (candidate && isJdk(candidate)) return candidate;
  if (platform === 'darwin' && fs.existsSync(javaHomeTool)) {
    const run = spawnSync(javaHomeTool, ['-v', String(MIN_JAVA)], { encoding: 'utf8', timeout: 20000 });
    const found = run.status === 0 ? String(run.stdout || '').trim() : '';
    if (found && isJdk(found)) return found;
  }
  return null;
}

// An Android SDK folder has platforms/ (or build-tools/ or cmdline-tools/).
const isSdk = dir => Boolean(dir) && ['platforms', 'build-tools', 'cmdline-tools'].some(name => fs.existsSync(path.join(dir, name)));

// The SDK: ANDROID_HOME, ANDROID_SDK_ROOT, ~/.local/android-sdk, ~/Library/Android/sdk, ~/Android/Sdk.
function findAndroidSdk({ env = process.env, homedir = os.homedir() } = {}) {
  const candidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    path.join(homedir, '.local', 'android-sdk'),
    path.join(homedir, 'Library', 'Android', 'sdk'),
    path.join(homedir, 'Android', 'Sdk'),
  ];
  for (const candidate of candidates) if (candidate && isSdk(candidate)) return candidate;
  return null;
}

function readAppVersion(root = ROOT) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'VERSION.json'), 'utf8'));
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(manifest.app_version || ''));
  if (!match) throw new Error('VERSION.json has no app_version like 1.2.3');
  return match[0];
}

// The same rule as app/build.gradle.kts: major * 1000000 + minor * 1000 + patch.
function versionCodeOf(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return major * 1000000 + minor * 1000 + patch;
}

// `sdk.dir=...` for local.properties (backslashes and colons are escaped in a properties file).
const sdkLine = sdk => `sdk.dir=${sdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}\n`;

function parseArgs(argv) {
  const options = { debug: false, test: false, help: false };
  for (const arg of argv) {
    if (arg === '--debug') options.debug = true;
    else if (arg === '--test') options.test = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown option ${arg}`);
  }
  return options;
}

function gradleTasks(options) {
  if (options.test) return [':app:testDebugUnitTest'];
  return [options.debug ? ':app:assembleDebug' : ':app:assembleRelease'];
}

function apkPath(options) {
  return options.debug
    ? path.join(APP_DIR, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')
    : path.join(APP_DIR, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
}

// The VPN core inside a built APK must be byte for byte the tagent-core that scripts/android-app/build-core.js put in place ("The capture core" in
// docs/design/android-vpn.md): null when it is, else what is wrong. `unzip` reads the entry (macOS and Linux have it); without it the check says so instead of
// passing silently.
function checkCoreInApk(apk, { core = path.join(APP_DIR, 'app', 'src', 'main', 'jniLibs', 'arm64-v8a', 'libtagentcore.so'), unzip = 'unzip' } = {}) {
  const entry = 'lib/arm64-v8a/libtagentcore.so';
  let expected;
  try { expected = crypto.createHash('sha256').update(fs.readFileSync(core)).digest('hex'); } catch { return `the built core ${core} is missing`; }
  const run = spawnSync(unzip, ['-p', apk, entry], { maxBuffer: 256 * 1024 * 1024 });
  if (run.error) return `cannot read ${entry} from the APK (${run.error.message})`;
  if (run.status !== 0 || !run.stdout || !run.stdout.length) return `the APK has no ${entry}`;
  const actual = crypto.createHash('sha256').update(run.stdout).digest('hex');
  if (actual !== expected) return `${entry} in the APK is not the built tagent-core (sha256 ${actual}, expected ${expected})`;
  return null;
}

function fail(message) {
  console.error(`build-android: ${message}`);
  process.exit(1);
}

function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    return fail(error.message);
  }
  if (options.help) {
    console.log('usage: node scripts/android-app/build.js [--debug] [--test]');
    return;
  }
  const javaHome = findJavaHome();
  if (!javaHome) {
    return fail(`no JDK ${MIN_JAVA} or newer found. Set JAVA_HOME to one, or unpack a JDK ${MIN_JAVA} to ~/.local/jdk${MIN_JAVA} (nothing is installed by this script).`);
  }
  const sdk = findAndroidSdk();
  if (!sdk) {
    return fail('no Android SDK found. Set ANDROID_HOME (or ANDROID_SDK_ROOT) to it, or put it in ~/.local/android-sdk. It needs platform 35 and build tools (sdkmanager "platforms;android-35" "build-tools;34.0.0").');
  }
  let version;
  try {
    version = readAppVersion();
  } catch (error) {
    return fail(error.message);
  }

  const properties = path.join(APP_DIR, 'local.properties');
  const line = sdkLine(sdk);
  if (!fs.existsSync(properties) || fs.readFileSync(properties, 'utf8') !== line) fs.writeFileSync(properties, line);

  const gradlew = path.join(APP_DIR, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  if (!fs.existsSync(gradlew)) return fail(`${path.relative(ROOT, gradlew)} is missing`);
  if (process.platform !== 'win32') fs.chmodSync(gradlew, 0o755);
  const env = { ...process.env, JAVA_HOME: javaHome, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
  console.log(`build-android: version ${version}, JDK ${javaHome}, SDK ${sdk}`);
  const run = spawnSync(gradlew, ['--no-daemon', ...gradleTasks(options)], { cwd: APP_DIR, env, stdio: 'inherit' });
  if (run.error) return fail(`cannot run Gradle: ${run.error.message}`);
  if (run.status !== 0) return fail(`Gradle failed (exit ${run.status})`);
  if (options.test) return;

  const built = apkPath(options);
  if (!fs.existsSync(built)) return fail(`Gradle finished but ${path.relative(ROOT, built)} does not exist`);
  const coreProblem = checkCoreInApk(built);
  if (coreProblem) return fail(coreProblem);
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const target = path.join(DIST_DIR, 't-agent.apk');
  fs.copyFileSync(built, target);
  const bytes = fs.readFileSync(target);
  const info = {
    version,
    version_code: versionCodeOf(version),
    built_at: new Date().toISOString(),
    size: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
  fs.writeFileSync(path.join(DIST_DIR, 't-agent.json'), `${JSON.stringify(info, null, 2)}\n`);
  console.log(`build-android: ${path.relative(ROOT, target)} (${info.size} bytes, sha256 ${info.sha256.slice(0, 12)}...)`);
}

module.exports = { checkCoreInApk, findJavaHome, findAndroidSdk, javaMajor, readAppVersion, versionCodeOf, sdkLine, parseArgs, gradleTasks, apkPath, APP_DIR, DIST_DIR };

if (require.main === module) main();
