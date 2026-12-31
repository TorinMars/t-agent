#!/usr/bin/env node
// Builds the Android app (apps/android) into apps/android/dist/t-agent.apk with Gradle, and writes dist/t-agent.json beside it
// ({ version, version_code, built_at, size, sha256 }). See apps/android/README.md. A release build also writes dist/built-from.json, the record of the sources it was
// made from (scripts/build-record.js): scripts/release-publish.js builds again when it does not match.
// A release build is checked after R8 ("The release build" in docs/design/android-app-delta.md): every class the manifest and the app's XML name, the
// native methods and the library classes the app imports from the libraries kept whole are in R8's mapping, and every resource the app declares is in
// the APK. R8's mapping is kept as dist/mapping/t-agent-<version>-mapping.txt.gz, and a note says what a phone on the previous build fetches (a delta).
//
//   node scripts/android-app/build.js            release APK (signed with apps/android/signing.properties, else the debug keystore)
//   node scripts/android-app/build.js --debug    debug APK
//   node scripts/android-app/build.js --test     only the unit tests (testDebugUnitTest of :app, :keyboard, :rime and :browser)
//
// The keyboard's librime (apps/android/rime) also needs Python 3, the NDK and CMake 3.31.6; see docs/design/input-engine.md.
//
// It needs a JDK 17 or newer and the Android SDK (platform 35, build tools); nothing is installed by this script. The finders look at
// the environment first (JAVA_HOME, ANDROID_HOME, ANDROID_SDK_ROOT), then at the places T-Agent machines use.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { inputDigest, removeRecord, writeRecord } = require('../build-record');
const { androidVersion } = require('../../lib/product-version');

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
  const version = androidVersion(manifest);
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || ''));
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
  if (options.test) return [':app:testDebugUnitTest', ':keyboard:testDebugUnitTest', ':rime:testDebugUnitTest', ':browser:testDebugUnitTest'];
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

// --- Checks of the release build after R8 and resource shrinking. ---

// The class names in R8's mapping (the original names: "a.b.C -> x.y:").
function mappingClasses(text) {
  const names = new Set();
  for (const line of String(text).split('\n')) {
    const match = /^([^\s#][^\s]*) -> [^\s]+:$/.exec(line);
    if (match) names.add(match[1]);
  }
  return names;
}

// The lines of one class in R8's mapping (its members), without the class line.
function mappingBlock(mapping, name) {
  const lines = String(mapping).split('\n');
  const start = lines.findIndex(line => line.startsWith(`${name} -> `));
  const out = [];
  if (start < 0) return out;
  for (let index = start + 1; index < lines.length && /^[\s#]/.test(lines[index]); index += 1) out.push(lines[index]);
  return out;
}

// The classes a merged manifest names: the application and its components (activity-alias by its target), and androidx.startup's initializers.
function manifestClasses(xml) {
  const names = new Set();
  const pkg = (/<manifest\b[^>]*\bpackage="([^"]+)"/.exec(xml) || [])[1] || '';
  const full = name => (name.startsWith('.') ? pkg + name : name);
  for (const match of String(xml).matchAll(/<(application|activity-alias|activity|service|receiver|provider)\b([^>]*)>/g)) {
    const attribute = match[1] === 'activity-alias' ? 'targetActivity' : 'name';
    const value = (new RegExp(`android:${attribute}="([^"]+)"`).exec(match[2]) || [])[1];
    if (value) names.add(full(value));
  }
  for (const match of String(xml).matchAll(/<meta-data\b([^>]*)>/g)) {
    if (/android:value="androidx\.startup"/.test(match[1])) names.add((/android:name="([^"]+)"/.exec(match[1]) || [])[1]);
  }
  names.delete(undefined);
  return names;
}

const listFiles = dir => {
  const out = [];
  const walk = sub => {
    let entries = [];
    try { entries = fs.readdirSync(sub, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(sub, entry.name);
      if (entry.isDirectory()) walk(file); else out.push(file);
    }
  };
  walk(dir);
  return out.sort();
};

// The classes the app's own XML names: views by their tag, `class=`, `actionViewClass=` and `actionProviderClass=` (layouts, menus, res/xml).
function resourceClasses(resDir) {
  const names = new Set();
  for (const file of listFiles(resDir).filter(name => name.endsWith('.xml'))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/<([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_$]+)+)[\s/>]/g)) names.add(match[1]);
    for (const match of text.matchAll(/\b(?:class|actionViewClass|actionProviderClass)="([A-Za-z0-9_.$]+)"/g)) if (match[1].includes('.')) names.add(match[1]);
  }
  return names;
}

// The classes of the app's sources with native methods (the launcher library's JNI names: Java_<class>_<method>), with those methods.
function nativeClasses(javaDir) {
  const out = new Map();
  for (const file of listFiles(javaDir).filter(name => name.endsWith('.kt'))) {
    const text = fs.readFileSync(file, 'utf8');
    const methods = [...text.matchAll(/\bexternal fun (\w+)/g)].map(match => match[1]);
    if (!methods.length) continue;
    const pkg = (/^package ([\w.]+)/m.exec(text) || [])[1];
    out.set(`${pkg}.${path.basename(file, '.kt')}`, methods);
  }
  return out;
}

// The library classes the app's sources import from the libraries proguard-rules.pro keeps whole (the YAML engine of the VPN profile, the scanner).
const KEPT_LIBRARIES = /^import ((?:org\.snakeyaml|com\.journeyapps|com\.google\.zxing)\.[\w.]+)$/gm;
function importedKeptClasses(javaDir) {
  const names = new Set();
  for (const file of listFiles(javaDir).filter(name => name.endsWith('.kt'))) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(KEPT_LIBRARIES)) names.add(match[1]);
  }
  return names;
}

// The resources the app declares in src/main/res, as "type/name" (file resources by folder, values by element).
const VALUE_TYPES = { string: 'string', color: 'color', dimen: 'dimen', style: 'style', plurals: 'plurals', 'string-array': 'array', 'integer-array': 'array', array: 'array', integer: 'integer', bool: 'bool' };
function declaredResources(resDir) {
  const names = new Set();
  for (const file of listFiles(resDir)) {
    const folder = path.basename(path.dirname(file));
    const type = folder.split('-')[0];
    if (type === 'values') {
      for (const match of fs.readFileSync(file, 'utf8').matchAll(/<([a-z-]+)\s+name="([^"]+)"/g)) if (VALUE_TYPES[match[1]]) names.add(`${VALUE_TYPES[match[1]]}/${match[2]}`);
    } else {
      names.add(`${type}/${path.basename(file).replace(/\..*$/, '')}`);
    }
  }
  return names;
}

// "type/name" of every resource in an APK, from `aapt2 dump resources`.
function apkResources(dump) {
  const names = new Set();
  for (const match of String(dump).matchAll(/^\s+resource 0x[0-9a-f]+ ([\w.-]+\/[\w.$-]+)/gm)) names.add(match[1]);
  return names;
}

// "type/name" of the resources an APK holds in the Chinese configuration `zh` (task 325's res/values-zh), from `aapt2 dump resources`: the language filter
// of the release build ("resourceConfigurations") must keep it.
function apkChinese(dump) {
  const names = new Set();
  let current = null;
  for (const line of String(dump).split('\n')) {
    const resource = /^\s+resource 0x[0-9a-f]+ ([\w.-]+\/[\w.$-]+)/.exec(line);
    if (resource) current = resource[1];
    else if (current && /^\s+\(zh\) /.test(line)) names.add(current);
  }
  return names;
}

// The resources the app declares in res/values-zh, as "type/name".
function declaredChinese(resDir) {
  const names = new Set();
  const folder = path.join(resDir, 'values-zh');
  if (!fs.existsSync(folder)) return names;
  for (const file of fs.readdirSync(folder).filter(name => name.endsWith('.xml'))) {
    for (const match of fs.readFileSync(path.join(folder, file), 'utf8').matchAll(/<([a-z-]+)\s+name="([^"]+)"/g)) if (VALUE_TYPES[match[1]]) names.add(`${VALUE_TYPES[match[1]]}/${match[2]}`);
  }
  return names;
}

// aapt2 of the newest build tools of the SDK, or null.
function findAapt2(sdk) {
  const dir = path.join(sdk, 'build-tools');
  let versions = [];
  try { versions = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })); } catch { return null; }
  for (const version of versions.reverse()) {
    const tool = path.join(dir, version, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2');
    if (fs.existsSync(tool)) return tool;
  }
  return null;
}

// The problems of a release build after R8 (an empty list when it is sound). `mapping`: R8's mapping text; `seeds`: R8's seeds.txt (what the keep rules
// kept, with its name); `manifest`: the merged manifest; `resources`: the APK's resource names (null when aapt2 is missing: then it says so).
function releaseProblems({ mapping, seeds, manifest, resources, chinese, resDir, javaDir, libraries = [] }) {
  const problems = [];
  const classes = mappingClasses(mapping);
  if (!classes.size) return ['R8 wrote no mapping'];
  // The app's own sources and resources, and those of its library modules (keyboard, rime).
  const modules = [{ resDir, javaDir }, ...libraries];
  for (const name of [...manifestClasses(manifest), ...modules.flatMap(module => [...resourceClasses(module.resDir), ...importedKeptClasses(module.javaDir)])]) {
    if (!classes.has(name)) problems.push(`${name} (named by the manifest, the app's XML or its sources) is not in the release build`);
  }
  for (const [name, methods] of modules.flatMap(module => [...nativeClasses(module.javaDir)])) {
    if (!classes.has(name)) { problems.push(`${name} with native methods is not in the release build`); continue; }
    // A native method has no code, so the mapping lists it only when it is renamed; seeds.txt lists it when a keep rule holds its name.
    const block = mappingBlock(mapping, name);
    for (const method of methods) {
      const kept = String(seeds).split('\n').some(line => line.startsWith(`${name}: `) && new RegExp(`\\s${method}\\(`).test(line));
      const renamed = block.some(line => new RegExp(`[\\s:.]${method}\\(.*\\) -> (?!${method}$)`).test(line));
      if (!kept || renamed) problems.push(`the native method ${name}.${method} is not kept with its name (the launcher's JNI name)`);
    }
  }
  if (resources === null) problems.push('aapt2 was not found: the resources of the release build were not checked');
  else for (const name of modules.flatMap(module => [...declaredResources(module.resDir)])) if (!resources.has(name)) problems.push(`the resource ${name} was removed from the release build`);
  // The Chinese strings must survive the language filter (undefined: not checked, null with the English ones: aapt2 is missing, said above).
  if (resources !== null && chinese) for (const name of modules.flatMap(module => [...declaredChinese(module.resDir)])) if (!chinese.has(name)) problems.push(`the Chinese of ${name} was removed from the release build (the language filter)`);
  return problems;
}

// R8's mapping of a release build, kept in dist/mapping/ (git-ignored) so that a stack trace of that version can be read; the newest KEEP_MAPPINGS stay.
const KEEP_MAPPINGS = 60;
function keepMapping(mappingFile, version, dir = path.join(DIST_DIR, 'mapping')) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `t-agent-${version}-mapping.txt.gz`);
  fs.writeFileSync(target, zlib.gzipSync(fs.readFileSync(mappingFile), { level: 9 }));
  const kept = fs.readdirSync(dir).filter(name => /^t-agent-\d+\.\d+\.\d+-mapping\.txt\.gz$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const name of kept.slice(0, Math.max(0, kept.length - KEEP_MAPPINGS))) fs.rmSync(path.join(dir, name), { force: true });
  return target;
}

const megabytes = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

// The note about delta updates: what a phone with the previous build (dist/t-agent.apk before this build) fetches to get this one. A core that is not
// reused any more (its compressed bytes changed: a new core, another deflater from an AGP or JDK change) is named, so the loss is seen.
function deltaNote(previousApk, previousVersion, builtApk) {
  if (!fs.existsSync(previousApk)) return null;
  let result;
  try { result = require('../../services/apk-delta').compareFiles(previousApk, builtApk); } catch (error) { return `no delta from ${previousVersion || 'the previous build'}: ${error.reason || error.message}`; }
  const share = Math.round((result.reused / result.size) * 100);
  const core = 'lib/arm64-v8a/libtagentcore.so';
  const lines = [`a phone on ${previousVersion || 'the previous build'} fetches ${megabytes(result.fetch)} of ${megabytes(result.size)} (${share}% reused: ${result.entries.join(', ') || 'nothing'})`];
  if (!result.entries.includes(core)) lines.push(`the VPN core is not reused: its compressed bytes differ from ${previousVersion || 'the previous build'} (a new core, or another deflater after an AGP or JDK change), so this update fetches it whole`);
  return lines.join('\n');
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
  const inputs = options.test ? null : inputDigest(ROOT, 'android'); // before the build: a source changed while it runs makes the record stale
  const run = spawnSync(gradlew, ['--no-daemon', ...gradleTasks(options)], { cwd: APP_DIR, env, stdio: 'inherit' });
  if (run.error) return fail(`cannot run Gradle: ${run.error.message}`);
  if (run.status !== 0) return fail(`Gradle failed (exit ${run.status})`);
  if (options.test) return;

  const built = apkPath(options);
  if (!fs.existsSync(built)) return fail(`Gradle finished but ${path.relative(ROOT, built)} does not exist`);
  const coreProblem = checkCoreInApk(built);
  if (coreProblem) return fail(coreProblem);
  let mappingFile = null;
  if (!options.debug) {
    mappingFile = path.join(APP_DIR, 'app', 'build', 'outputs', 'mapping', 'release', 'mapping.txt');
    const manifestFile = path.join(APP_DIR, 'app', 'build', 'intermediates', 'merged_manifests', 'release', 'processReleaseManifest', 'AndroidManifest.xml');
    const aapt2 = findAapt2(sdk);
    const dump = aapt2 ? spawnSync(aapt2, ['dump', 'resources', built], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }) : null;
    let problems;
    try {
      problems = releaseProblems({
        mapping: fs.readFileSync(mappingFile, 'utf8'),
        seeds: fs.readFileSync(path.join(path.dirname(mappingFile), 'seeds.txt'), 'utf8'),
        manifest: fs.readFileSync(manifestFile, 'utf8'),
        resources: dump && dump.status === 0 ? apkResources(dump.stdout) : null,
        chinese: dump && dump.status === 0 ? apkChinese(dump.stdout) : undefined,
        resDir: path.join(APP_DIR, 'app', 'src', 'main', 'res'),
        javaDir: path.join(APP_DIR, 'app', 'src', 'main', 'java'),
        libraries: ['keyboard', 'rime', 'browser'].map(name => ({ resDir: path.join(APP_DIR, name, 'src', 'main', 'res'), javaDir: path.join(APP_DIR, name, 'src', 'main', 'java') })),
      });
    } catch (error) {
      problems = [`the release build could not be checked: ${error.message}`];
    }
    if (problems.length) return fail(`the release build lost what the app needs:\n  ${problems.join('\n  ')}`);
    console.log('build-android: the classes the manifest, the XML and the sources name, the native methods and the app\'s resources are in the release build');
  }
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const target = path.join(DIST_DIR, 't-agent.apk');
  if (!options.debug) {
    let previous = null;
    try { previous = JSON.parse(fs.readFileSync(path.join(DIST_DIR, 't-agent.json'), 'utf8')).version; } catch { previous = null; }
    const note = deltaNote(target, previous, built);
    if (note) console.log(note.split('\n').map(line => `build-android: ${line}`).join('\n'));
  }
  removeRecord(ROOT, 'android'); // a debug build writes none, so a release never attaches it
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
  const made = ['t-agent.apk', 't-agent.json'];
  if (mappingFile) {
    const kept = keepMapping(mappingFile, version);
    console.log(`build-android: R8's mapping kept as ${path.relative(ROOT, kept)}`);
    made.push(path.relative(DIST_DIR, kept).split(path.sep).join('/'));
  }
  if (!options.debug && !writeRecord(ROOT, 'android', inputs, made)) console.log('build-android: no record of the sources written (git could not list them): a release will build again');
}

module.exports = {
  mappingClasses, manifestClasses, resourceClasses, nativeClasses, importedKeptClasses, declaredResources, apkResources, apkChinese, declaredChinese, releaseProblems, keepMapping, deltaNote, findAapt2,
  checkCoreInApk, findJavaHome, findAndroidSdk, javaMajor, readAppVersion, versionCodeOf, sdkLine, parseArgs, gradleTasks, apkPath, APP_DIR, DIST_DIR };

if (require.main === module) main();
