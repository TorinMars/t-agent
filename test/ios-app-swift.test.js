// The iPhone shell app (apps/ios): a UIKit app around the T-Agent page, built in Xcode on the person's own Mac. See apps/ios/README.md.
// - Everywhere: the split of pure files (Foundation only) and UIKit files, top-level code only where Swift allows it, the README names
//   every Swift file, no CJK text in the folder, the Info.plist keys, the project file, the xcconfig and the icon.
// - On macOS with swiftc (the Command Line Tools are enough; no Xcode, no iOS SDK):
//   1. the pure files compile with apps/ios/SelfTest into a temporary folder and the self-test passes;
//   2. every file of apps/ios/TAgent type-checks for iOS 16 through Mac Catalyst (the same UIKit and WebKit API, the macOS SDK);
//   3. plutil accepts the project file and the Info.plist.
//   Nothing is built into the repository, no app is started, no simulator or device is used. Elsewhere (Linux CI) the Swift parts are
//   skipped with a message; set TA_SKIP_SWIFT_APP=1 to skip them on a Mac too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const FOLDER = path.join(ROOT, 'apps', 'ios');
const APP = path.join(FOLDER, 'TAgent');
const SELF_TEST = path.join(FOLDER, 'SelfTest');
const ICON_SCRIPT = path.join(ROOT, 'scripts', 'ios-app', 'make-icon.swift');
const swiftIn = dir => fs.readdirSync(dir).filter(name => name.endsWith('.swift')).sort().map(name => path.join(dir, name));
const APP_SOURCES = swiftIn(APP);
const TEST_SOURCES = swiftIn(SELF_TEST);
const importsOf = file => [...fs.readFileSync(file, 'utf8').matchAll(/^import (\w+)/gm)].map(match => match[1]);
// The files that import Foundation and nothing else: the self-test compiles exactly these.
const PURE = APP_SOURCES.filter(file => importsOf(file).length > 0 && importsOf(file).every(name => name === 'Foundation'));
const UI = APP_SOURCES.filter(file => !PURE.includes(file));
// CJK punctuation, kana, Han, Hangul and full-width forms.
const CJK = /[\u2e80-\u303f\u3040-\u30ff\u3100-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
}
const read = file => fs.readFileSync(file, 'utf8');

test('the sources: pure files import only Foundation, the others use UIKit', () => {
  const names = PURE.map(file => path.basename(file));
  for (const expected of ['Pairing.swift', 'URLPolicy.swift', 'EngineStore.swift', 'Reachability.swift', 'LockPolicy.swift', 'Provision.swift', 'AppSettings.swift']) {
    assert.ok(names.includes(expected), `${expected} must stay pure (Foundation only): ${names.join(' ')}`);
  }
  // Comments may name WebKit types; the code of a pure file may not use them.
  const withoutComments = file => read(file).split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n');
  for (const file of PURE) assert.ok(!/\bUI[A-Z][A-Za-z]+\b|\bWK[A-Z]|\bAV[A-Z]|\bLA[A-Z]/.test(withoutComments(file)), `${path.basename(file)} uses a UI framework type`);
  for (const file of UI) assert.ok(importsOf(file).includes('UIKit'), `${path.basename(file)} is not pure and does not import UIKit`);
  const uiNames = UI.map(file => path.basename(file));
  for (const expected of ['AppDelegate.swift', 'SceneDelegate.swift', 'WebViewController.swift', 'ConnectViewController.swift', 'ScanViewController.swift',
    'OfflineView.swift', 'SettingsViewController.swift', 'LockView.swift', 'Theme.swift', 'RootViewController.swift']) {
    assert.ok(uiNames.includes(expected), `${expected} is missing`);
  }
  assert.deepEqual(TEST_SOURCES.map(file => path.basename(file)), ['Checks.swift', 'main.swift']);
});

test('top-level code only in SelfTest/main.swift', () => {
  // Swift allows top-level statements only in main.swift; elsewhere a line at the left margin is a declaration, an import, a comment,
  // an attribute or the end of a block.
  const declaration = /^(?:$|\/\/|\/\*|\*|}|\)|]|@|import |(?:(?:private|fileprivate|final|public|internal|static) )*(?:func|let|var|class|struct|enum|extension|protocol|typealias) )/;
  for (const file of [...APP_SOURCES, ...TEST_SOURCES.filter(name => path.basename(name) !== 'main.swift')]) {
    const stray = read(file).split('\n').map((line, index) => [index + 1, line]).filter(([, line]) => !declaration.test(line) && !/^\s/.test(line));
    assert.deepEqual(stray, [], `top-level code outside main.swift in ${path.basename(file)}`);
  }
  assert.ok(fs.existsSync(path.join(SELF_TEST, 'main.swift')));
});

test('apps/ios/README.md names every Swift file', () => {
  const readme = read(path.join(FOLDER, 'README.md'));
  for (const file of [...APP_SOURCES, ...TEST_SOURCES, ICON_SCRIPT]) assert.ok(readme.includes(`${path.basename(file)}\``), `README.md does not name ${path.basename(file)}`);
  for (const word of ['Xcode', 'Developer Mode', 'Signing.local.xcconfig', 'TAGENT_TEAM', 'TAGENT_BUNDLE_ID', '7 days', 'macOS']) {
    assert.ok(readme.includes(word), `README.md does not mention ${word}`);
  }
});

test('every string the app shows is English (no CJK anywhere in apps/ios or scripts/ios-app)', () => {
  let literals = 0;
  for (const file of [...walk(FOLDER), ...walk(path.join(ROOT, 'scripts', 'ios-app'))]) {
    if (/\.(png|jpe?g|ico|icns)$/i.test(file)) continue;
    const text = read(file);
    const lines = text.split('\n').map((line, index) => [index + 1, line]).filter(([, line]) => CJK.test(line));
    assert.deepEqual(lines, [], `CJK text in ${path.relative(ROOT, file)}`);
    if (file.endsWith('.swift')) {
      for (const match of text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
        literals += 1;
        assert.doesNotMatch(match[1], CJK, `${path.basename(file)}: ${match[1]}`);
      }
    }
  }
  assert.ok(literals > 200, `only ${literals} string literals found`);
});

test('Info.plist: URL scheme, scene manifest, launch screen, usage texts, dark style', () => {
  const plist = read(path.join(FOLDER, 'Info.plist'));
  for (const key of ['CFBundleURLTypes', 'CFBundleURLSchemes', 'UIApplicationSceneManifest', 'UISceneConfigurations', 'UISceneDelegateClassName', 'UILaunchScreen',
    'NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSFaceIDUsageDescription', 'UIStatusBarStyle', 'UIUserInterfaceStyle',
    'UISupportedInterfaceOrientations', 'UISupportedInterfaceOrientations~ipad', 'UIRequiresFullScreen', 'ITSAppUsesNonExemptEncryption']) {
    assert.ok(plist.includes(`<key>${key}</key>`), `Info.plist has no ${key}`);
  }
  assert.match(plist, /<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>t-agent<\/string>/);
  assert.match(plist, /\$\(PRODUCT_MODULE_NAME\)\.SceneDelegate/);
  assert.match(plist, /<key>UIColorName<\/key>\s*<string>LaunchBackground<\/string>/);
  assert.match(plist, /<key>UIUserInterfaceStyle<\/key>\s*<string>Dark<\/string>/);
  // "Update now" of Settings › About: empty here; AppSettings.swift opens only an App Store or TestFlight page.
  assert.match(plist, /<key>TAgentUpdateURL<\/key>\s*<string><\/string>/);
  assert.match(plist, /<key>UIStatusBarStyle<\/key>\s*<string>UIStatusBarStyleLightContent<\/string>/);
  assert.match(plist, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
  assert.match(plist, /<key>UIRequiresFullScreen<\/key>\s*<false\/>/);
  assert.match(plist, /The camera scans the pairing code shown on your computer\./);
  assert.match(plist, /Voice input in the page uses the microphone\./);
  assert.match(plist, /Face ID unlocks the app when the lock is on\./);
  assert.doesNotMatch(plist, /LSApplicationQueriesSchemes/);
  const iphone = plist.match(/<key>UISupportedInterfaceOrientations<\/key>\s*<array>([\s\S]*?)<\/array>/)[1];
  assert.match(iphone, /Portrait</);
  assert.match(iphone, /LandscapeLeft/);
  assert.match(iphone, /LandscapeRight/);
  const assets = path.join(APP, 'Assets.xcassets');
  const color = JSON.parse(read(path.join(assets, 'LaunchBackground.colorset', 'Contents.json')));
  assert.deepEqual(['red', 'green', 'blue'].map(channel => color.colors[0].color.components[channel]), ['0x12', '0x12', '0x12']);
});

test('the Xcode project: synchronized folder, one app target, iOS 16.0, the xcconfig, the version script, the shared scheme', () => {
  const project = read(path.join(FOLDER, 'T-Agent.xcodeproj', 'project.pbxproj'));
  assert.match(project, /objectVersion = 77;/);
  assert.match(project, /isa = PBXFileSystemSynchronizedRootGroup;\s*path = TAgent;/);
  assert.match(project, /fileSystemSynchronizedGroups = \(\s*\w{24} \/\* TAgent \*\/,/);
  assert.match(project, /productType = "com\.apple\.product-type\.application";/);
  assert.match(project, /name = "T-Agent";/);
  assert.equal((project.match(/IPHONEOS_DEPLOYMENT_TARGET = 16\.0;/g) || []).length, 4, 'the deployment target is 16.0 in every configuration');
  assert.match(project, /path = Signing\.xcconfig;/);
  assert.equal((project.match(/baseConfigurationReference = /g) || []).length, 2);
  for (const setting of ['TARGETED_DEVICE_FAMILY = "1,2";', 'SWIFT_VERSION = 5.0;', 'INFOPLIST_FILE = Info.plist;', 'GENERATE_INFOPLIST_FILE = YES;',
    'PRODUCT_NAME = "T-Agent";', 'PRODUCT_BUNDLE_IDENTIFIER = "$(TAGENT_BUNDLE_ID)";', 'DEVELOPMENT_TEAM = "$(TAGENT_TEAM)";', 'CODE_SIGN_STYLE = Automatic;',
    'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;', 'ENABLE_USER_SCRIPT_SANDBOXING = NO;', 'MARKETING_VERSION', 'CURRENT_PROJECT_VERSION']) {
    assert.ok(project.includes(setting), `project.pbxproj lacks ${setting}`);
  }
  // The version comes from VERSION.json: the run script runs after Resources and writes both version keys of the built Info.plist.
  assert.match(project, /buildPhases = \(\s*\w{24} \/\* Sources \*\/,\s*\w{24} \/\* Frameworks \*\/,\s*\w{24} \/\* Resources \*\/,\s*\w{24} \/\* Set the version from VERSION\.json \*\/,/);
  for (const piece of ['app_version', 'VERSION.json', 'PlistBuddy', 'CFBundleShortVersionString', 'CFBundleVersion', 'INFOPLIST_PATH']) assert.ok(project.includes(piece), `the run script lacks ${piece}`);
  // Every object id (24 hex characters) that is used is defined.
  const defined = new Set([...project.matchAll(/^\t\t([0-9A-F]{24})(?: \/\*[^*]*\*\/)? = /gm)].map(match => match[1]));
  const used = new Set(project.match(/\b[0-9A-F]{24}\b/g));
  for (const id of used) assert.ok(defined.has(id), `object id ${id} is used but not defined`);
  const target = project.match(/^\t\t([0-9A-F]{24}) \/\* T-Agent \*\/ = \{\s*isa = PBXNativeTarget;/m)[1];
  const scheme = read(path.join(FOLDER, 'T-Agent.xcodeproj', 'xcshareddata', 'xcschemes', 'T-Agent.xcscheme'));
  assert.ok(scheme.includes(`BlueprintIdentifier = "${target}"`), 'the shared scheme builds the target');
  assert.ok(scheme.includes('container:T-Agent.xcodeproj'));
  // Info.plist stays outside the synchronized folder, so it is not copied into the app as a resource.
  assert.ok(fs.existsSync(path.join(FOLDER, 'Info.plist')) && !fs.existsSync(path.join(APP, 'Info.plist')));
});

test('Signing.xcconfig holds no personal value and includes the local file, which git ignores', () => {
  const config = read(path.join(FOLDER, 'Signing.xcconfig'));
  assert.match(config, /^TAGENT_BUNDLE_ID = local\.t-agent\.ios$/m);
  assert.match(config, /^TAGENT_TEAM =\s*$/m);
  assert.match(config, /^#include\? "Signing\.local\.xcconfig"$/m);
  const ignore = read(path.join(FOLDER, '.gitignore')).split('\n');
  for (const entry of ['Signing.local.xcconfig', 'xcuserdata/', '*.xcuserstate']) assert.ok(ignore.includes(entry), `.gitignore lacks ${entry}`);
  assert.ok(!fs.existsSync(path.join(FOLDER, 'Signing.local.xcconfig')), 'a local signing file must not be in the folder of a test run');
});

test('the app icon is one 1024 x 1024 PNG without an alpha channel', () => {
  const set = path.join(APP, 'Assets.xcassets', 'AppIcon.appiconset');
  const contents = JSON.parse(read(path.join(set, 'Contents.json')));
  assert.equal(contents.images.length, 1);
  assert.equal(contents.images[0].size, '1024x1024');
  assert.equal(contents.images[0].idiom, 'universal');
  const png = fs.readFileSync(path.join(set, contents.images[0].filename));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'a PNG signature');
  assert.equal(png.subarray(12, 16).toString('latin1'), 'IHDR');
  assert.equal(png.readUInt32BE(16), 1024, 'width');
  assert.equal(png.readUInt32BE(20), 1024, 'height');
  const colorType = png[25];
  assert.ok(colorType === 2 || colorType === 0 || colorType === 3, `colour type ${colorType} has an alpha channel`);
  assert.ok(!png.includes(Buffer.from('tRNS')), 'a transparency chunk');
  assert.ok(read(ICON_SCRIPT).includes('noneSkipLast'), 'the generator draws without alpha');
});

function swiftSkipReason() {
  if (process.platform !== 'darwin') return 'the Swift checks need macOS';
  if (process.env.TA_SKIP_SWIFT_APP === '1') return 'TA_SKIP_SWIFT_APP=1';
  const probe = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return 'swiftc is not installed (xcode-select --install)';
  return null;
}

const skip = swiftSkipReason();

test('the pure files compile with the self-test and every check passes', { skip: skip || false, timeout: 300000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-ios-app-'));
  try {
    const binary = path.join(dir, 'ios-selftest');
    const build = spawnSync('swiftc', ['-Onone', '-swift-version', '5', ...PURE, ...TEST_SOURCES, '-o', binary], { encoding: 'utf8', timeout: 240000 });
    assert.equal(build.status, 0, `swiftc failed:\n${build.stderr}`);
    assert.doesNotMatch(build.stderr, /warning:/, `swiftc warnings:\n${build.stderr}`);
    // The self-test uses a defaults suite of its own and removes it; it opens no connection and shows nothing.
    const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TAGENT_HOME: dir } });
    const lines = run.stdout.split('\n');
    const failed = lines.filter(line => line.startsWith('FAIL'));
    assert.deepEqual(failed, [], `self-test failures:\n${failed.join('\n')}\n${run.stderr}`);
    assert.equal(run.status, 0, `self-test exit ${run.status}\n${run.stderr}`);
    const passed = lines.filter(line => line.startsWith('ok   ')).length;
    assert.ok(passed >= 300, `only ${passed} checks ran`);
    assert.match(run.stdout, new RegExp(`^${passed} passed, 0 failed$`, 'm'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every file of apps/ios/TAgent type-checks for iOS 16 (Mac Catalyst stands in for the iOS SDK)', { skip: skip || false, timeout: 300000 }, t => {
  const sdkProbe = spawnSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' });
  const sdk = sdkProbe.status === 0 ? sdkProbe.stdout.trim() : '';
  const frameworks = path.join(sdk, 'System', 'iOSSupport', 'System', 'Library', 'Frameworks');
  if (!sdk || !fs.existsSync(path.join(frameworks, 'UIKit.framework'))) {
    t.skip('the macOS SDK has no Mac Catalyst UIKit');
    return;
  }
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const check = spawnSync('swiftc', ['-typecheck', '-swift-version', '5', '-target', `${arch}-apple-ios16.0-macabi`, '-sdk', sdk, '-Fsystem', frameworks, ...APP_SOURCES],
    { encoding: 'utf8', timeout: 240000 });
  // Errors fail the test. Warnings do not: a newer SDK deprecates API the 16.0 target still needs.
  assert.equal(check.status, 0, `type-check failed:\n${check.stderr}`);
  assert.doesNotMatch(check.stderr, /error:/);
});

test('plutil accepts the project file and the Info.plist', { skip: skip || !fs.existsSync('/usr/bin/plutil') ? 'plutil is not available' : false }, () => {
  for (const file of [path.join(FOLDER, 'T-Agent.xcodeproj', 'project.pbxproj'), path.join(FOLDER, 'Info.plist')]) {
    const lint = spawnSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' });
    assert.equal(lint.status, 0, `plutil -lint ${path.basename(file)}:\n${lint.stdout}${lint.stderr}`);
  }
});
