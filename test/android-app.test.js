// The Android shell app (apps/android): a Kotlin app around the T-Agent page, built with Gradle on a machine with a JDK 17 and the Android SDK.
// See apps/android/README.md and scripts/android-app/build.js.
// - Everywhere: the split of pure files (core/, no android.* or androidx.* import) and screens, the README names every Kotlin file, no CJK
//   text in the folder but its Chinese resources (res/values-zh, the app's and the keyboard's), the manifest (link filter, permissions, cleartext), the version from VERSION.json, the four bridge names, the Material
//   Design 2 theme, the ignore file, the Gradle wrapper, and the finders of scripts/android-app/build.js with fake folders.
// - When a JDK 17 or newer and the Android SDK are found, and CI and TA_SKIP_ANDROID_APP=1 are not set: Gradle runs the unit tests and builds
//   the debug APK. Nothing is installed, no device or emulator is used. Elsewhere that part is skipped with a message.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const FOLDER = path.join(ROOT, 'apps', 'android');
const MAIN = path.join(FOLDER, 'app', 'src', 'main');
const KOTLIN = path.join(MAIN, 'java', 'local', 'tagent', 'android');
const CORE = path.join(KOTLIN, 'core');
const UNIT = path.join(FOLDER, 'app', 'src', 'test', 'java', 'local', 'tagent', 'android', 'core');
const SCRIPT_DIR = path.join(ROOT, 'scripts', 'android-app');
const build = require(path.join(SCRIPT_DIR, 'build.js'));
// CJK punctuation, kana, Han, Hangul and full-width forms.
const CJK = /[\u2e80-\u303f\u3040-\u30ff\u3100-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;

const read = file => fs.readFileSync(file, 'utf8');
const kotlinIn = dir => fs.readdirSync(dir).filter(name => name.endsWith('.kt')).sort().map(name => path.join(dir, name));
const CORE_FILES = kotlinIn(CORE);
const UI_FILES = kotlinIn(KOTLIN);
const TEST_FILES = kotlinIn(UNIT);
// jniLibs and .cache hold the built VPN core (never committed), .cxx the native build.
const IGNORED_DIRS = new Set(['build', '.gradle', '.kotlin', 'dist', '.idea', 'jniLibs', '.cache', '.cxx']);
const BINARY = /\.(png|jpe?g|ico|jar|apk|keystore|jks|zip)$/i;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) return IGNORED_DIRS.has(entry.name) ? [] : walk(path.join(dir, entry.name));
    return [path.join(dir, entry.name)];
  });
}

test('the sources: core files import no android or androidx, the screens are outside core', () => {
  const names = CORE_FILES.map(file => path.basename(file));
  for (const expected of ['Pairing.kt', 'Urls.kt', 'UrlPolicy.kt', 'EngineStore.kt', 'Reachability.kt', 'LockPolicy.kt', 'VersionCompare.kt', 'Notices.kt', 'Calls.kt', 'FilePick.kt', 'SkipAd.kt', 'SkipRules.kt', 'SkipAdStats.kt', 'FloatBall.kt', 'BallShot.kt', 'VpnConfig.kt', 'VpnApps.kt', 'AppListTransfer.kt', 'VpnEngine.kt', 'MihomoApi.kt', 'LogTail.kt', 'Capture.kt', 'CaptureUid.kt', 'SpeechMessages.kt', 'SpeechController.kt']) {
    assert.ok(names.includes(expected), `${expected} is missing from core/: ${names.join(' ')}`);
  }
  for (const file of CORE_FILES) {
    const code = read(file).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
    assert.doesNotMatch(code, /^import (android|androidx|com\.google|com\.journeyapps)\./m, `${path.basename(file)} imports a platform library`);
    // Text in quotes is data (the package names of other apps), not a use of the platform.
    assert.doesNotMatch(code.replace(/"(?:\\.|[^"\\\n])*"/g, '""'), /\bandroid\.[a-z]+\./, `${path.basename(file)} uses an android.* name`);
    assert.match(code, /^package local\.tagent\.android\.core$/m, `${path.basename(file)} has the wrong package`);
  }
  const uiNames = UI_FILES.map(file => path.basename(file));
  for (const expected of ['MainActivity.kt', 'WebPage.kt', 'ScanActivity.kt', 'SettingsScreen.kt', 'SettingsActivity.kt', 'NotificationsActivity.kt', 'SkipAdsActivity.kt', 'FloatBallActivity.kt', 'AccountActivity.kt', 'AboutActivity.kt', 'AppLock.kt', 'Downloads.kt', 'Platform.kt', 'Updater.kt', 'NotificationService.kt', 'Notifier.kt', 'CallRinger.kt', 'IncomingCallActivity.kt', 'BootReceiver.kt', 'SkipAdService.kt', 'SkipRulesFile.kt', 'SkipRulesSync.kt', 'FloatBallService.kt', 'FloatBallHub.kt', 'BallView.kt', 'MouseView.kt', 'BallShots.kt', 'MihomoVpnService.kt', 'VpnActivity.kt', 'AppsActivity.kt', 'VpnTile.kt', 'VpnStore.kt', 'VpnRuntime.kt', 'VpnSync.kt', 'VpnController.kt', 'NativeLauncher.kt', 'OpenSourceActivity.kt', 'CaptureActivity.kt', 'CaptureRecordActivity.kt', 'CaptureClient.kt', 'CaptureStore.kt', 'UidServer.kt', 'SpeechBridge.kt']) {
    assert.ok(uiNames.includes(expected), `${expected} is missing`);
  }
  // The unit tests exercise the pure files only.
  for (const file of TEST_FILES) assert.doesNotMatch(read(file), /^import (android|androidx)\./m, `${path.basename(file)} imports android`);
  const tests = TEST_FILES.map(file => (read(file).match(/^\s*@Test\b/gm) || []).length).reduce((a, b) => a + b, 0);
  assert.ok(tests >= 60, `only ${tests} unit tests`);
});

test('apps/android/README.md names every Kotlin file and the build and install commands', () => {
  const readme = read(path.join(FOLDER, 'README.md'));
  for (const file of [...CORE_FILES, ...UI_FILES, ...TEST_FILES, path.join(SCRIPT_DIR, 'build.js')]) {
    assert.ok(readme.includes(`${path.basename(file)}\``), `README.md does not name ${path.basename(file)}`);
  }
  for (const word of ['npm run build:android', 'adb install -r apps/android/dist/t-agent.apk', 'signing.properties', 'JDK 17', 'Android SDK', 'Settings > Apps > Android app',
    'tagentOpen', 'tagentHaptic', 'tagentKeyboard', 'tagentApp', 'VERSION.json', 'versionCode', 'Material Design 2']) {
    assert.ok(readme.includes(word), `README.md does not mention ${word}`);
  }
});

// The Chinese of the native screens is in res/values-zh only ("The Android app" in docs/design/interface-language.md; test/i18n.test.js checks it against
// the English); everything else, Kotlin and tests included, has no CJK (write Chinese test text as \u escapes).
test('the texts of the app are resources: English in values, Chinese only in values-zh (no CJK anywhere else in apps/android or scripts/android-app)', () => {
  let files = 0;
  const zhFolders = [MAIN, path.join(FOLDER, 'keyboard', 'src', 'main'), path.join(FOLDER, 'browser', 'src', 'main')].map(main => path.join(main, 'res', 'values-zh') + path.sep);
  for (const file of [...walk(FOLDER), ...walk(SCRIPT_DIR)]) {
    if (BINARY.test(file) || zhFolders.some(folder => file.startsWith(folder))) continue;
    files += 1;
    const lines = read(file).split('\n').map((line, index) => [index + 1, line]).filter(([, line]) => CJK.test(line));
    assert.deepEqual(lines, [], `CJK text in ${path.relative(ROOT, file)}`);
  }
  assert.ok(files > 30, `only ${files} files were checked`);
  // English, and Simplified Chinese in one folder (values-zh serves zh-CN, zh-SG and zh-Hans; no other translation).
  const values = fs.readdirSync(path.join(MAIN, 'res')).filter(name => name.startsWith('values')).sort();
  assert.deepEqual(values, ['values', 'values-zh'], 'the app has English and Simplified Chinese resources');
  assert.match(read(path.join(MAIN, 'res', 'values-zh', 'strings.xml')), /<string name="connect_title">[^<]*T-Agent[^<]*<\/string>/);
  const locales = read(path.join(MAIN, 'res', 'xml', 'locales_config.xml'));
  assert.match(locales, /<locale android:name="en" \/>/);
  assert.match(locales, /<locale android:name="zh-CN" \/>/);
  assert.match(read(path.join(MAIN, 'AndroidManifest.xml')), /android:localeConfig="@xml\/locales_config"/);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  for (const text of ['Scan the code', 'Connect and sign in', 'Scan again', 'Try again', 'App settings', 'Sign out of this app', 'Lock the app',
    'Address or setup link', 'Connect to another T-Agent', 'Settings \u203A Apps \u203A Android app', 'is not reachable',
    'Sign in to the main engine %1$s',
    'The app checks %1$s again every 5 seconds.', 'No app can pick files', 'Choose a file']) {
    assert.ok(strings.includes(text), `strings.xml lacks "${text}"`);
  }
  // The app knows one engine, the main engine: no other engine is offered while it is down ("Phone apps" in docs/design/settings-sync.md).
  assert.ok(!strings.includes('Continue on'), 'strings.xml still offers to continue on another engine');
});

test('the app-first link t-agent://open: its own intent filter, the pure path rule in core/, the same rule as the engine, used by MainActivity', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  assert.match(manifest, /<intent-filter>\s*<action android:name="android\.intent\.action\.VIEW" \/>\s*<category android:name="android\.intent\.category\.DEFAULT" \/>\s*<category android:name="android\.intent\.category\.BROWSABLE" \/>\s*<data android:scheme="t-agent" android:host="open" \/>\s*<\/intent-filter>/);
  const core = read(path.join(CORE, 'OpenLink.kt'));
  assert.doesNotMatch(core, /^import android\./m, 'the rule has no android.* import: the JVM tests cover it');
  assert.match(core, /const val MAX_PATH = 2048/);
  const server = read(path.join(ROOT, 'lib', 'app-first-link.js'));
  assert.match(server, /MAX_TO_LENGTH = 2048/);
  assert.match(server, /ANDROID_PACKAGE = 'local\.tagent\.android'/);
  assert.match(server, /ANDROID_SCHEME = 't-agent'/);
  const activity = read(path.join(MAIN, 'java', 'local', 'tagent', 'android', 'MainActivity.kt'));
  // Only the path of the link is used, through the same code as a tap on a notice, and after the unlock when the lock cover is up.
  assert.match(activity, /OpenLink\.pathOf\(text\) \?: return\s+val run = \{ openNotice\(path\) \}\s+if \(lockView\.visibility == View\.VISIBLE\) deferredAction = run else run\(\)/);
});

test('AndroidManifest.xml: the pairing link, cleartext traffic, permissions, no backup', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  assert.match(manifest, /<intent-filter>\s*<action android:name="android\.intent\.action\.VIEW" \/>\s*<category android:name="android\.intent\.category\.DEFAULT" \/>\s*<category android:name="android\.intent\.category\.BROWSABLE" \/>\s*<data android:scheme="t-agent" android:host="pair" \/>/);
  assert.match(manifest, /android\.intent\.category\.LAUNCHER/);
  assert.match(manifest, /android:usesCleartextTraffic="true"/);
  assert.match(manifest, /android:allowBackup="false"/);
  for (const permission of ['INTERNET', 'ACCESS_NETWORK_STATE', 'CAMERA', 'RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS', 'VIBRATE', 'USE_BIOMETRIC', 'REQUEST_INSTALL_PACKAGES', 'BLUETOOTH_CONNECT']) {
    assert.ok(manifest.includes(`<uses-permission android:name="android.permission.${permission}" />`), `no ${permission} permission`);
  }
  assert.match(manifest, /android:name="\.MainActivity"[\s\S]*?android:launchMode="singleTask"/);
  // stateHidden: coming back to the app never opens the keyboard by itself. Android shows it for any focused editor after a forward move to the window,
  // also the terminal's inputmode="none" textarea ("The page" in docs/design/android-app.md).
  const main = manifest.match(/<activity\s[^>]*android:name="\.MainActivity"[^>]*>/)[0];
  assert.match(main, /android:windowSoftInputMode="stateHidden\|adjustResize"/);
  assert.match(manifest, /android:configChanges="[^"]*orientation[^"]*screenSize[^"]*keyboard/);
  // The camera is not required: a phone without one can still type an address.
  assert.match(manifest, /android\.hardware\.camera" android:required="false"/);
  // Only the main activity, the boot receiver (a protected broadcast of the system) and the two accessibility services (only the system can bind them: they hold
  // BIND_ACCESSIBILITY_SERVICE, which only the system can hold), the VPN service (BIND_VPN_SERVICE) and the Quick Settings tile (BIND_QUICK_SETTINGS_TILE) are exported,
  // and T-Music's launcher alias, its media session service and Media3's media button receiver (see the T-Music test), and the private network's VPN service
  // (BIND_VPN_SERVICE, no intent filter), the shared clipboard's share target (ACTION_SEND text and pictures) and its Quick Settings tile (BIND_QUICK_SETTINGS_TILE).
  assert.equal((manifest.match(/android:exported="true"/g) || []).length, 12);
  assert.match(manifest, /<activity\s+android:name="\.ClipboardSendActivity"\s+android:exported="false"/, 'the activity that reads the clipboard is not exported');
  assert.match(manifest, /<receiver\s+android:name="\.BootReceiver"\s+android:exported="true">/);
  assert.ok(fs.existsSync(path.join(MAIN, 'res', 'mipmap', 'ic_launcher.xml')), 'the adaptive icon');
  const icon = read(path.join(MAIN, 'res', 'mipmap', 'ic_launcher.xml'));
  assert.match(icon, /<adaptive-icon/);
  assert.match(read(path.join(MAIN, 'res', 'drawable', 'ic_launcher_background.xml')), /#FFF5EE[\s\S]*#FFE6D5/);
  assert.match(read(path.join(MAIN, 'res', 'drawable', 'ic_launcher_foreground.xml')), /<vector[\s\S]*#FF7452/);
  assert.match(read(path.join(MAIN, 'res', 'drawable', 'ic_launcher_monochrome.xml')), /#FFFFFF/);
  assert.ok(!fs.readdirSync(path.join(MAIN, 'res')).some(name => fs.readdirSync(path.join(MAIN, 'res', name)).some(file => /\.(png|jpe?g|webp)$/.test(file))), 'no binary pictures');
});

test('the debug door of the clipboard bubble is in debug builds only', () => {
  // The receiver that raises the bubble from adb lives in the debug source set, so no release build compiles or declares it.
  for (const file of walk(path.join(FOLDER, 'app', 'src', 'main'))) {
    if (/\.(kt|xml)$/.test(file)) assert.doesNotMatch(read(file), /ClipBubbleDebug/, `${file} names the debug receiver`);
  }
  assert.match(read(path.join(FOLDER, 'app', 'src', 'debug', 'AndroidManifest.xml')), /ClipBubbleDebugReceiver[\s\S]*?android\.permission\.DUMP/);
});

test('app/build.gradle.kts: version from VERSION.json, SDK levels, dependencies, signing', () => {
  const gradle = read(path.join(FOLDER, 'app', 'build.gradle.kts'));
  assert.match(gradle, /\.\.\/\.\.\/VERSION\.json/);
  // android_version of VERSION.json, else app_version (lib/product-version.js).
  assert.match(gradle, /versionField\("android_version"\) \?: versionField\("app_version"\)/);
  assert.match(gradle, /major \* 1_000_000 \+ minor \* 1_000 \+ patch/);
  assert.match(gradle, /namespace = "local\.tagent\.android"/);
  assert.match(gradle, /applicationId = "local\.tagent\.android"/);
  assert.match(gradle, /compileSdk = 35/);
  assert.match(gradle, /targetSdk = 35/);
  assert.match(gradle, /minSdk = 26/);
  for (const dependency of ['androidx.core:core-ktx', 'androidx.appcompat:appcompat', 'com.google.android.material:material', 'androidx.webkit:webkit',
    'androidx.biometric:biometric', 'com.journeyapps:zxing-android-embedded:4.3.0', 'junit:junit']) {
    assert.ok(gradle.includes(dependency), `no dependency ${dependency}`);
  }
  // No Google Play Services and no ML Kit: many phones in China have none.
  assert.doesNotMatch(gradle, /play-services|mlkit|firebase/);
  assert.match(gradle, /signing\.properties/);
  assert.match(gradle, /\.android\/debug\.keystore/);
  const root = read(path.join(FOLDER, 'build.gradle.kts'));
  assert.match(root, /com\.android\.application"\) version "8\.7\.3"/);
  assert.match(root, /org\.jetbrains\.kotlin\.android"\) version "2\.0\.21"/);
  assert.match(read(path.join(FOLDER, 'gradle', 'wrapper', 'gradle-wrapper.properties')), /gradle-8\.11\.1-bin\.zip/);
  for (const name of ['gradlew', 'gradlew.bat', path.join('gradle', 'wrapper', 'gradle-wrapper.jar')]) assert.ok(fs.existsSync(path.join(FOLDER, name)), `${name} is missing`);
  // The key of a release is never in the repository.
  const ignore = read(path.join(FOLDER, '.gitignore')).split('\n');
  for (const entry of ['build/', '.gradle/', 'local.properties', 'signing.properties', 'dist/', '*.keystore', 'app/build/']) assert.ok(ignore.includes(entry), `.gitignore lacks ${entry}`);
  assert.ok(!fs.existsSync(path.join(FOLDER, 'signing.properties')) || spawnSync('git', ['check-ignore', '-q', 'signing.properties'], { cwd: FOLDER }).status === 0);
});

test('the Material Design 2 theme: Material Components, dark, the project colours, no Material 3', () => {
  const themes = read(path.join(MAIN, 'res', 'values', 'themes.xml'));
  assert.match(themes, /parent="Theme\.MaterialComponents\.NoActionBar"/);
  assert.doesNotMatch(themes, /Material3|primaryContainer|surfaceContainer/);
  assert.doesNotMatch(read(path.join(FOLDER, 'app', 'build.gradle.kts')), /material3/);
  const colors = read(path.join(MAIN, 'res', 'values', 'colors.xml'));
  for (const [name, value] of [['background', '#121212'], ['surface', '#1E1E1E'], ['primary', '#90CAF9'], ['on_primary', '#0D1B2A'], ['error', '#EF9A9A']]) {
    assert.match(colors, new RegExp(`<color name="${name}">${value}</color>`), `colour ${name}`);
  }
  assert.match(themes, /android:textAllCaps">false/);
  assert.match(themes, /android:minHeight">48dp/);
  assert.match(themes, /cornerRadius">8dp/);
});

test('choosing files: our own intent and result, the camera through a private FileProvider, never silent', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  // The photo of the camera goes to one cache folder through a provider that is not exported.
  assert.match(manifest, /<provider\s+android:name="androidx\.core\.content\.FileProvider"\s+android:authorities="\$\{applicationId\}\.fileprovider"\s+android:exported="false"\s+android:grantUriPermissions="true">/);
  assert.match(manifest, /android:resource="@xml\/file_paths"/);
  const paths = read(path.join(MAIN, 'res', 'xml', 'file_paths.xml'));
  // Three narrow folders of the cache: the camera's photo, the rule file Settings › Skip ads shares (SkipAdsActivity.kt) and the pictures of the shared clipboard.
  assert.deepEqual(paths.match(/<[a-z-]+-path\b[^>]*>/g), ['<cache-path name="camera" path="camera/" />', '<cache-path name="export" path="export/" />', '<cache-path name="clipboard" path="clipboard/" />'], 'three narrow paths');
  assert.match(read(path.join(KOTLIN, 'SkipAdsActivity.kt')), /File\(cacheDir, "export"\)/);
  const page = read(path.join(KOTLIN, 'WebPage.kt'));
  // The intent and the answer are ours: createIntent builds a different intent on each WebView, parseResult drops the ClipData.
  assert.doesNotMatch(page.split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n'), /createIntent|parseResult/);
  for (const part of ['ACTION_GET_CONTENT', 'CATEGORY_OPENABLE', 'EXTRA_ALLOW_MULTIPLE', 'MODE_OPEN_MULTIPLE', 'EXTRA_MIME_TYPES', 'createChooser', 'ACTION_IMAGE_CAPTURE',
    'EXTRA_OUTPUT', 'EXTRA_INITIAL_INTENTS', 'FileProvider.getUriForFile', '.fileprovider', 'data?.clipData', 'FilePick.result', 'page_no_file_picker', 'Manifest.permission.CAMERA']) {
    assert.ok(page.includes(part), `WebPage.kt lacks ${part}`);
  }
  assert.match(page, /if \(answered\) return/, 'a chooser is answered once');
  assert.match(read(path.join(CORE, 'FilePick.kt')), /fun types\(/);
});

test('the Android-only apps: the registry, the Kotlin doors (core/AppDoors.kt) and the page agree', () => {
  const registry = require(path.join(ROOT, 'lib', 'apps-registry.mjs'));
  const doors = read(path.join(CORE, 'AppDoors.kt'));
  const pairs = [...doors.matchAll(/^\s+"([a-z][a-z0-9-]*)" to SettingsItem\.([A-Z_]+),$/gm)].map(match => [match[1], match[2]]);
  const android = registry.appsFor('android');
  // The same ids in the same order: adding an Android entry to the registry without its door (or the reverse) fails here.
  assert.deepEqual(pairs.map(pair => pair[0]), android.map(entry => entry.id));
  // The Android-only entries are native screens; `browser`, `mesh`, `clipboard` and `input` are apps of the web too, with a native screen for the phone.
  const androidOnly = android.filter(entry => !entry.platforms.includes('web'));
  assert.deepEqual(android.map(entry => entry.id).filter(id => !['browser', 'mesh', 'clipboard', 'input'].includes(id)), androidOnly.map(entry => entry.id));
  assert.deepEqual(androidOnly.map(entry => entry.id), registry.REGISTRY.filter(entry => entry.screen === 'native').map(entry => entry.id), 'every native entry is Android-only and the reverse');
  for (const entry of androidOnly) assert.deepEqual([entry.platforms, entry.screen, entry.nav, entry.pinnable], [['android'], 'native', null, false], `${entry.id} is a native screen of the app, not on the bar or the rail`);
  // Each door leads to an item of App settings (the screens are opened through SettingsActivity: MainActivity.onOpenAppRequested).
  const settings = read(path.join(CORE, 'AppSettings.kt'));
  const items = (settings.match(/enum class SettingsItem \{([^}]*)\}/) || [, ''])[1].split(',').map(name => name.trim()).filter(Boolean);
  const listed = (settings.match(/val ITEMS: List<SettingsItem> = listOf\(([\s\S]*?)\n    \)/) || [, ''])[1].match(/SettingsItem\.([A-Z_]+)/g).map(name => name.slice('SettingsItem.'.length));
  for (const [id, item] of pairs) {
    assert.ok(items.includes(item) && listed.includes(item), `${id} -> ${item} is not an item of App settings`);
    assert.match(read(path.join(KOTLIN, 'SettingsActivity.kt')), new RegExp(`SettingsItem\\.${item} ->`), `${item} has no screen in SettingsActivity`);
  }
  // Two apps share a screen only when one of them leads to a part of it (AppDoors.PARTS): the private network is a part of the VPN screen.
  const parts = new Map([...doors.matchAll(/"([a-z][a-z0-9-]*)" to ScreenPart\.([A-Z_]+)/g)].map(match => [match[1], match[2]]));
  assert.deepEqual([...parts], [['mesh', 'PRIVATE_NETWORK']]);
  assert.equal(new Set(pairs.map(pair => `${pair[1]} ${parts.get(pair[0]) || ''}`)).size, pairs.length, 'two apps open the same place');
  assert.match(read(path.join(KOTLIN, 'SettingsActivity.kt')), /VpnActivity\.EXTRA_MESH, part == ScreenPart\.PRIVATE_NETWORK/);
  // Everything that leads to the private network opens the VPN screen.
  assert.match(read(path.join(KOTLIN, 'Notifier.kt')), /Notices\.ID_MESH_RESTORE,[\s\S]{0,400}VpnActivity\.EXTRA_MESH_START, true/);
  assert.match(read(path.join(KOTLIN, 'MeshVpnService.kt')), /setConfigureIntent\([^\n]*VpnActivity\.EXTRA_MESH, true/);
  assert.match(read(path.join(KOTLIN, 'VpnActivity.kt')), /mesh\.addTo\(list\)/);
  // The message: the page posts `openApp:<id>` only to an app that says `T-AgentApps/1` in its user agent; the app takes the same prefix.
  assert.match(doors, /const val PREFIX = "openApp:"/);
  const h5 = read(path.join(ROOT, 'public', 'js', 'h5.js'));
  assert.match(h5, /app\.postMessage\(`openApp:\$\{id\}`\)/);
  assert.match(h5, /T-AgentApps\\\/\\d\+/);
  assert.match(read(path.join(KOTLIN, 'MainActivity.kt')), /override fun onOpenAppRequested\(id: String\) \{\s+val item = AppDoors\.screenOf\(id\)\s+if \(item == null\) \{\s+Log\.w\([^)]*\)\s+return\s+\}\s+openAppSettings\(item, direct = true, part = AppDoors\.partOf\(id\)\)/);
  assert.match(read(path.join(FOLDER, 'README.md')), /\| `tagentApp` \| `openApp:<id>` \(/);
  assert.match(read(path.join(FOLDER, 'README.md')), /core\/AppDoors\.kt`/);
});

test('the page bridge: exactly eight listeners, named as the page calls them', () => {
  const policy = read(path.join(CORE, 'UrlPolicy.kt'));
  assert.match(policy, /MESSAGE_NAMES = listOf\(MESSAGE_OPEN, MESSAGE_HAPTIC, MESSAGE_KEYBOARD, MESSAGE_APP, MESSAGE_GESTURE, MESSAGE_SHOT, MESSAGE_SPEECH, MESSAGE_MIC\)/);
  for (const [constant, name] of [['MESSAGE_OPEN', 'tagentOpen'], ['MESSAGE_HAPTIC', 'tagentHaptic'], ['MESSAGE_KEYBOARD', 'tagentKeyboard'], ['MESSAGE_APP', 'tagentApp'], ['MESSAGE_GESTURE', 'tagentGesture'], ['MESSAGE_SHOT', 'tagentShot'], ['MESSAGE_SPEECH', 'tagentSpeech'], ['MESSAGE_MIC', 'tagentMic']]) {
    assert.ok(policy.includes(`const val ${constant} = "${name}"`), `${constant} is not ${name}`);
  }
  // No other tagent* name is defined anywhere in the Kotlin code.
  const all = [...CORE_FILES, ...UI_FILES].map(read).join('\n');
  assert.deepEqual([...new Set(all.match(/"tagent[A-Z][A-Za-z]*"/g))].sort(), ['"tagentApp"', '"tagentGesture"', '"tagentHaptic"', '"tagentKeyboard"', '"tagentMic"', '"tagentOpen"', '"tagentShot"', '"tagentSpeech"']);
  const page = read(path.join(KOTLIN, 'WebPage.kt'));
  assert.match(page, /WebViewFeature\.WEB_MESSAGE_LISTENER/);
  assert.match(page, /addWebMessageListener\(webView, name, setOf\(rule\)\)/);
  assert.match(page, /removeWebMessageListener/);
  assert.match(page, /UrlPolicy\.pageMessage\(name, message\.data, isMainFrame, sourceOrigin\.toString\(\), server\)/);
  assert.match(page, /T-AgentAndroid\//);
  assert.match(page, /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(page, /setSupportMultipleWindows\(true\)/);
  assert.match(page, /onShowFileChooser/);
  assert.match(page, /grantsMediaCapture/);
  assert.match(read(path.join(FOLDER, 'README.md')), /\| `tagentApp` \| `settings` \|/);
  assert.match(read(path.join(FOLDER, 'README.md')), /\| `tagentGesture` \|/);
  // The floating ball's bridge (tagentBall, tagentCopy) was removed on 2026-12-10: no row for it.
  assert.doesNotMatch(read(path.join(FOLDER, 'README.md')), /\| `tagent(Ball|Copy)` \|/);
  assert.match(read(path.join(FOLDER, 'README.md')), /\| `tagentShot` \|/);
  assert.match(read(path.join(FOLDER, 'README.md')), /\| `tagentSpeech` \|/);
  assert.match(read(path.join(FOLDER, 'README.md')), /\| `tagentMic` \|/);
  // Music comes back when the page that recorded is gone or out of sight.
  for (const at of ['private fun rebuild()', 'fun wentToBackground()', 'fun destroy()', 'override fun onPageStarted']) {
    const from = page.indexOf(at);
    assert.match(page.slice(from, from + 700), /sound\.give\(\)/, at);
  }
  // The handle's place leaves the system's edge swipe (Android 10+), and Back is held back for a touch that began on it.
  assert.match(page, /systemGestureExclusionRects/);
  const activity = read(path.join(KOTLIN, 'MainActivity.kt'));
  assert.match(activity, /override fun dispatchTouchEvent/);
  assert.match(activity, /if \(backGuard\.blocks\(now\)\) return/);
  // The left edge ("The left edge opens the task list" in docs/design/android-edge-drawer.md): its Back callback needs the new Back of Android 14.
  assert.match(activity, /override fun handleOnBackStarted/);
  assert.match(read(path.join(MAIN, 'AndroidManifest.xml')), /android:name="\.MainActivity"\s+android:exported="true"\s+android:enableOnBackInvokedCallback="true"/);
});

test('notifications: the live connection and the VPN share one ongoing row (one id, one channel, one builder)', () => {
  const service = read(path.join(KOTLIN, 'NotificationService.kt'));
  const vpn = read(path.join(KOTLIN, 'MihomoVpnService.kt'));
  const ongoing = read(path.join(KOTLIN, 'OngoingNotice.kt'));
  const notifier = read(path.join(KOTLIN, 'Notifier.kt'));
  const notices = read(path.join(CORE, 'Notices.kt'));
  // Both services go into the foreground with the same id and the row of OngoingNotice, each with its own type.
  assert.match(service, /startForeground\(Notices\.ID_ONGOING, first, ServiceInfo\.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING\)/);
  assert.match(service, /OngoingNotice\.forStart\(this, connection = true\)/);
  assert.match(vpn, /ServiceCompat\.startForeground\(this, Notices\.ID_ONGOING, OngoingNotice\.forStart\(this, vpn = true\), [^\n]*FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED/);
  // A state change of either side and the stop of either posts the row again from both states; the VPN leaves the row with STOP_FOREGROUND_REMOVE and
  // posts it again at once (Android keeps a row another foreground service of the app still uses).
  assert.match(service, /publish\(this, next\)\s*OngoingNotice\.refresh\(this\)/);
  assert.match(service, /publish\(this, NotifyConnection\.OFF\)\s*\/\/[^\n]*\n\s*OngoingNotice\.refresh\(this\)\s*super\.onDestroy\(\)/);
  assert.match(vpn, /STOP_FOREGROUND_REMOVE\)\s*OngoingNotice\.refresh\(this\)\s*stopSelf\(\)/);
  assert.match(vpn, /private fun showNotification\(\) = OngoingNotice\.refresh\(this\)/);
  // No second id, no channel of its own, no notification built anywhere else.
  for (const [name, text] of [['NotificationService.kt', service], ['MihomoVpnService.kt', vpn], ['Notifier.kt', notifier]]) {
    assert.doesNotMatch(text, /NotificationChannel\(\s*CHANNEL|NOTIFICATION_ID|4711|ID_CONNECTION|CONNECTION_CHANNEL_ID|fun connection\(/, `${name} has an ongoing notification of its own`);
  }
  assert.match(notices, /const val ID_ONGOING = 1\b/);
  assert.match(notices, /const val ONGOING_CHANNEL_ID = "connection"/);
  assert.match(notices, /const val RETIRED_VPN_CHANNEL_ID = "vpn"/);
  // One channel, low (Android raises a foreground service's min channel to low anyway), the retired VPN channel deleted; the row reads both states.
  assert.match(ongoing, /NotificationChannel\(Notices\.ONGOING_CHANNEL_ID, [^\n]*IMPORTANCE_LOW\)/);
  assert.match(ongoing, /deleteNotificationChannel\(Notices\.RETIRED_VPN_CHANNEL_ID\)/);
  assert.match(ongoing, /OngoingRows\.of\(/);
  assert.match(ongoing, /NotificationService\.state/);
  assert.match(ongoing, /VpnRuntime\.status/);
  // Posted only when it changes (no speed: the row changes with a state only), and not at all while the person turned the channel off ("Hiding the ongoing
  // notification": only startForeground posts then).
  assert.match(ongoing, /OngoingRows\.post\(row, if \(again\) null else shown, hidden\(app\)\)/);
  assert.match(ongoing, /RowPost\.LEAVE_OUT ->/);
  assert.match(ongoing, /IMPORTANCE_NONE/);
  assert.doesNotMatch(ongoing, /Traffic|_speed\b/, 'the row shows no speed');
  assert.doesNotMatch(vpn, /\/traffic|readTraffic/, 'the VPN service reads no speed');
  for (const text of ['setOngoing(true)', 'setSilent(true)', 'VISIBILITY_SECRET', 'CATEGORY_SERVICE', 'FLAG_IMMUTABLE', 'MihomoVpnService.ACTION_STOP', 'MainActivity.ACTION_OPEN_SETTINGS', 'VpnActivity::class.java']) {
    assert.ok(ongoing.includes(text), `OngoingNotice.kt lacks ${text}`);
  }
  assert.doesNotMatch(ongoing, /FLAG_MUTABLE/);
  // The decision is pure and tested on the JVM.
  assert.match(read(path.join(CORE, 'OngoingRow.kt')), /fun of\(connection: NotifyConnection, engineName: String, vpn: VpnPhase, adb: Boolean = false, clipboard: Boolean = false\): OngoingRow\?/);
  assert.ok(fs.existsSync(path.join(FOLDER, 'app', 'src', 'test', 'java', 'local', 'tagent', 'android', 'core', 'OngoingRowTest.kt')));
});

test('notifications: a foreground service of the type remoteMessaging keeps a long poll to the engine, with its own permissions, receiver and channels', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  for (const permission of ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_REMOTE_MESSAGING', 'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED']) {
    assert.ok(manifest.includes(`<uses-permission android:name="android.permission.${permission}" />`), `no ${permission} permission`);
  }
  assert.match(manifest, /android:name="android\.permission\.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"/);
  assert.match(manifest, /<service\s+android:name="\.NotificationService"\s+android:exported="false"\s+android:foregroundServiceType="remoteMessaging" \/>/);
  assert.match(manifest, /android\.intent\.action\.BOOT_COMPLETED/);
  assert.match(manifest, /android\.intent\.action\.MY_PACKAGE_REPLACED/);
  // No push service and no wake lock: the open request is the connection.
  const gradle = read(path.join(FOLDER, 'app', 'build.gradle.kts'));
  assert.doesNotMatch(gradle, /firebase|play-services|messaging/);
  assert.doesNotMatch(manifest, /WAKE_LOCK/);
  const service = read(path.join(KOTLIN, 'NotificationService.kt'));
  assert.doesNotMatch(service, /WakeLock|PowerManager/);
  assert.match(service, /FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING/);
  // The wait is learnt per kind of network (core/PollWait.kt), and the read time-out follows it; a change of the default network ends the open poll.
  assert.match(service, /Notices\.pollUrl\(base, NoticeSeq\.after\(saved\), asked\)/);
  assert.match(service, /readTimeoutMs = PollWait\.readTimeoutMs\(asked\)/);
  assert.match(service, /registerDefaultNetworkCallback/);
  assert.match(service, /PollWait\.Outcome\.NETWORK_CHANGED/);
  // A cut needs evidence (two failures of an idle-cut kind): the failure's kind comes from the call and the answer's status, and the ceilings of the old rule are dropped once.
  assert.match(service, /PollFailure\.http\(it\.status\)[^\n]*poll\.failure/);
  assert.match(service, /PollWait\.upgradeStored\(waits, waits\.keys\(\), WAIT_KEY_PREFIX\)/);
  assert.match(read(path.join(KOTLIN, 'Platform.kt')), /failure = PollFailure\.of\(e\)/);
  assert.doesNotMatch(read(path.join(CORE, 'PollWait.kt')), /minOf\(elapsedS, askedS\)/);
  assert.match(service, /X-T-Agent-Device/);
  assert.match(service, /"T-AgentAndroid\/" \+ BuildConfig\.VERSION_NAME/);
  assert.match(service, /CookieManager\.getInstance\(\)\.getCookie\(base\)/);
  assert.match(service, /catch \(e: IllegalStateException\)/);
  assert.match(read(path.join(KOTLIN, 'BootReceiver.kt')), /ACTION_BOOT_COMPLETED[\s\S]*ACTION_MY_PACKAGE_REPLACED/);
  // The four channels, a private lock screen, one notification per key, grouped, immutable pending intents with an explicit component.
  const notifier = read(path.join(KOTLIN, 'Notifier.kt'));
  for (const text of ['IMPORTANCE_HIGH', 'IMPORTANCE_DEFAULT', 'VISIBILITY_PRIVATE', 'setPublicVersion', 'setGroupSummary', 'FLAG_IMMUTABLE', 'MainActivity::class.java', 'OngoingNotice.ensureChannel(context, force)']) {
    assert.ok(notifier.includes(text), `Notifier.kt lacks ${text}`);
  }
  assert.doesNotMatch(notifier, /FLAG_MUTABLE/);
  const notices = read(path.join(CORE, 'Notices.kt'));
  for (const id of ['needs_you', 'updates', 'messages', 'connection']) assert.ok(notices.includes(`"${id}"`), `no channel ${id}`);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  for (const text of ['>Needs you<', '>Updates<', '>Messages<', '>Running in the background<', 'T-Agent connected to %1$s', '>Turn off<', '>Turn off VPN<', '>Notification settings<', 'Sign in again in T-Agent', 'Allow running in the background', 'Send a test notification']) {
    assert.ok(strings.includes(text), `strings.xml lacks ${text}`);
  }
  assert.match(read(path.join(MAIN, 'res', 'drawable', 'ic_stat_tagent.xml')), /<vector[\s\S]*#FFFFFF/);
  // Start on sign-in and at app start, stop on sign-out and when switched off; the lock comes before a tapped notice opens; the permission is asked once.
  const activity = read(path.join(KOTLIN, 'MainActivity.kt'));
  assert.match(activity, /NotificationService\.sync\(this\)/);
  assert.match(activity, /deferredAction = run/);
  assert.match(activity, /NoticeTarget\.decide\(target, engine\.urls\)/);
  assert.match(activity, /MaterialAlertDialogBuilder\(this\)\s*\.setTitle\(R\.string\.notify_permission_title\)/);
  // App settings › Notifications (NotificationsActivity.kt); "Turn off" of the permanent notification opens it.
  const settings = read(path.join(KOTLIN, 'NotificationsActivity.kt'));
  for (const text of ['ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'isIgnoringBatteryOptimizations', 'ACTION_APP_NOTIFICATION_SETTINGS', 'OemHint.needed', 'Notices.testUrl(base)']) {
    assert.ok(settings.includes(text), `NotificationsActivity.kt lacks ${text}`);
  }
  assert.match(activity, /ACTION_OPEN_SETTINGS -> openAppSettings\(SettingsItem\.NOTIFICATIONS\)/);
});

test('calls: a strong alert rings like an incoming call, on its own channel, with a call screen over the lock screen, and asks for no Do Not Disturb access', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT" />'));
  assert.match(manifest, /<activity\s+android:name="\.IncomingCallActivity"\s+android:excludeFromRecents="true"\s+android:exported="false"/);
  assert.match(manifest, /<receiver\s+android:name="\.CallDeclineReceiver"\s+android:exported="false" \/>/);
  assert.doesNotMatch(manifest.replace(/<!--[\s\S]*?-->/g, ''), /ACCESS_NOTIFICATION_POLICY|SYSTEM_ALERT_WINDOW/);
  const notifier = read(path.join(KOTLIN, 'Notifier.kt'));
  for (const text of ['CallStyle.forIncomingCall', 'setFullScreenIntent', 'CATEGORY_CALL', 'setTimeoutAfter(Calls.SYSTEM_TIMEOUT_MS)',
    'VISIBILITY_PRIVATE', 'canUseFullScreenIntent', 'CallDeclineReceiver::class.java', 'IncomingCallActivity::class.java']) {
    assert.ok(notifier.includes(text), `Notifier.kt lacks ${text}`);
  }
  assert.doesNotMatch(notifier, /FLAG_MUTABLE/);
  // The Calls channel is silent (the app rings the call itself), it replaces the first one, which is deleted, and the notification is not insistent.
  assert.match(notifier, /calls\.setSound\(null, null\)\s+calls\.enableVibration\(false\)/);
  assert.match(notifier, /deleteNotificationChannel\(Calls\.RETIRED_CHANNEL_ID\)/);
  assert.doesNotMatch(notifier, /FLAG_INSISTENT|TYPE_RINGTONE/);
  assert.match(read(path.join(CORE, 'Notices.kt')), /CALLS\("calls_v2"\)/);
  // The app rings: the default ringtone at the ring volume (fallbacks), transient audio focus given back, the call's waveform as a ringtone vibration,
  // as the ringer and Do Not Disturb allow; started with the call and stopped whenever it ends.
  const sound = read(path.join(KOTLIN, 'CallSound.kt'));
  for (const text of ['USAGE_NOTIFICATION_RINGTONE', 'CONTENT_TYPE_SONIFICATION', 'DEFAULT_RINGTONE_URI', 'DEFAULT_NOTIFICATION_URI', 'DEFAULT_ALARM_ALERT_URI', 'isLooping = true',
    'AUDIOFOCUS_GAIN_TRANSIENT', 'abandonAudioFocusRequest', 'VibrationAttributes.USAGE_RINGTONE', 'Calls.VIBRATION, Calls.VIBRATION_REPEAT', 'CallAlerts.decide(audio.ringerMode, system.currentInterruptionFilter',
    'postDelayed(safety, Calls.SYSTEM_TIMEOUT_MS)']) {
    assert.ok(sound.includes(text), `CallSound.kt lacks ${text}`);
  }
  const screen = read(path.join(KOTLIN, 'IncomingCallActivity.kt'));
  for (const text of ['setShowWhenLocked(true)', 'setTurnScreenOn(true)', 'requestDismissKeyguard', 'Calls.textVisible', 'CallRinger.dismiss']) assert.ok(screen.includes(text), `IncomingCallActivity.kt lacks ${text}`);
  const layout = read(path.join(MAIN, 'res', 'layout', 'activity_incoming_call.xml'));
  assert.equal((layout.match(/<com\.google\.android\.material\.button\.MaterialButton/g) || []).length, 2, 'two buttons');
  assert.equal((layout.match(/android:minWidth="72dp"/g) || []).length, 2, 'both at least 72dp wide');
  assert.equal((layout.match(/android:minHeight="72dp"/g) || []).length, 2, 'both at least 72dp tall');
  assert.equal((layout.match(/app:cornerRadius="36dp"/g) || []).length, 2, 'both round');
  assert.match(layout, /app:backgroundTint="@color\/error"/);
  assert.match(layout, /app:backgroundTint="@color\/primary"/);
  // One call at a time, one minute, the same item stops it, and the service hands calls to the ringer.
  assert.match(read(path.join(CORE, 'Calls.kt')), /const val RING_MS = 60_000L/);
  const ringer = read(path.join(KOTLIN, 'CallRinger.kt'));
  for (const text of ['postDelayed(over, Calls.RING_MS)', 'Calls.missed(call)', 'missed = true', 'state.stoppedBy(incoming)', 'Calls.stale(notice.at, System.currentTimeMillis())']) assert.ok(ringer.includes(text), `CallRinger.kt lacks ${text}`);
  assert.match(ringer, /CallSound\.start\(app, CallSound\.alertNow\(app\)\)/);
  assert.equal((ringer.match(/CallSound\.stop\(\)/g) || []).length, 2, 'the ringing stops when the call is missed and whenever it ends');
  // Decline, Answer and the call screen stop the call notification even when the process was restarted and nothing rings in it.
  assert.match(ringer, /CallSound\.stop\(\)\n\s+Notifier\(app\)\.cancelCall\(\)\n\s+if \(state\.end\(\) == null\) return/);
  const service = read(path.join(KOTLIN, 'NotificationService.kt'));
  assert.match(service, /CallRinger\.noticeCame\(this, notice\)/);
  assert.match(service, /if \(Calls\.isCall\(notice\)\) CallRinger\.ring\(this, notice, bases\) else notifier\.show\(notice, bases\)/);
  assert.match(read(path.join(KOTLIN, 'MainActivity.kt')), /ACTION_ANSWER_CALL/);
  // App settings › Notifications: the Android 14 full-screen row, the local test call, the maker hint.
  const settings = read(path.join(KOTLIN, 'NotificationsActivity.kt'));
  for (const text of ['ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT', 'Calls.needsFullScreenGrant', 'testCall()', 'settings_call_oem']) assert.ok(settings.includes(text), `NotificationsActivity.kt lacks ${text}`);
  // Why the phone stays quiet: rows under the test notification and the test call, and the reason at once after "Test call".
  for (const text of ['QuietReasons.forNotices(QuietCheck.read(this))', 'QuietReasons.forCalls(QuietCheck.read(this))', 'showCallQuietReasons()', 'callQuietReasons().firstOrNull()', 'settings_quiet_oem']) {
    assert.ok(settings.includes(text), `NotificationsActivity.kt lacks ${text}`);
  }
  const quiet = read(path.join(KOTLIN, 'QuietCheck.kt'));
  for (const text of ['ACTION_CHANNEL_NOTIFICATION_SETTINGS', 'EXTRA_CHANNEL_ID', 'currentInterruptionFilter', 'ringerMode', 'STREAM_NOTIFICATION', 'STREAM_RING', 'canBypassDnd()', 'ACTION_SOUND_SETTINGS']) {
    assert.ok(quiet.includes(text), `QuietCheck.kt lacks ${text}`);
  }
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  for (const text of ['>Calls<', '>Full-screen calls are off<', '>Test call<', 'Calls stay quiet: the phone is on silent', 'Calls only vibrate: the phone is on vibrate', 'Calls stay quiet: the ring volume is off',
    'Calls stay quiet: Do Not Disturb is on', 'floating notifications and lock-screen display are switches for each app', 'Missed alert: %1$s', '>T-Agent needs you<', '>Open<', '>Dismiss<', 'Show on lock screen', 'Display pop-up windows while running in the background']) {
    assert.ok(strings.includes(text), `strings.xml lacks ${text}`);
  }
});

test('updates: the app installs the engine\'s newer app with the PackageInstaller, by itself where Android allows it', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION" />'));
  assert.match(manifest, /<receiver\s+android:name="\.UpdateReceiver"\s+android:exported="false" \/>/);
  const updater = read(path.join(KOTLIN, 'Updater.kt'));
  assert.match(updater, /USER_ACTION_NOT_REQUIRED/);
  // The download: by delta against the installed app (read only) when it can, else whole; checked by size and SHA-256 either way (core/ApkDelta.kt).
  assert.match(updater, /ApkDownload\(part, record\)\.run\(offer, installed, EngineApk\(/);
  assert.match(updater, /context\.applicationInfo\.sourceDir/);
  assert.match(updater, /setRequestProperty\("Range", range\)/);
  assert.match(read(path.join(CORE, 'ApkDelta.kt')), /MessageDigest\.getInstance\("SHA-256"\)[\s\S]*== offer\.sha256/);
  assert.match(updater, /AppUpdate\.infoUrl\(base\)/);
  assert.match(updater, /PendingIntent\.FLAG_MUTABLE/);
  const activity = read(path.join(KOTLIN, 'MainActivity.kt'));
  assert.match(activity, /postDelayed\(installInBackground, AppUpdate\.INSTALL_DELAY_MS\)/);
  assert.match(activity, /removeCallbacks\(installInBackground\)/);
  // The switch "Install updates automatically": every install without the person goes through one gate, and the 60 s timer is not even set when off.
  assert.match(updater, /if \(!AppUpdate\.mayInstall\(byPerson, autoInstall\)\) return false/);
  assert.match(activity, /updater\.ready != null && updater\.autoInstall\) main\.postDelayed\(installInBackground/);
  assert.match(activity, /updater\.waitsForPerson/);
  assert.match(read(path.join(KOTLIN, 'core', 'EngineStore.kt')), /AUTO_INSTALL_KEY = "tagent\.update\.autoInstall"[\s\S]*getBoolean\(AUTO_INSTALL_KEY, true\)/);
  // "Check for updates", the switch and "Open the release page" in App settings › About (the release page opens through the browser, after AppUpdate.releaseUrl).
  const settings = read(path.join(KOTLIN, 'AboutActivity.kt'));
  for (const text of ['R.string.settings_check', 'R.string.settings_auto_install', 'R.string.settings_release_page', 'updater.inspect(', 'inspect(base, engineVersion)', 'AppUpdate.releaseUrl(', 'Intent.ACTION_VIEW', 'CATEGORY_BROWSABLE']) {
    assert.ok(settings.includes(text) || (text === 'updater.inspect(' && settings.includes('.inspect(')), `AboutActivity.kt lacks ${text}`);
  }
  const updateStrings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  for (const text of ['>Check for updates<', 'Up to date (%1$s)', 'Version %1$s is available', 'Version %1$s is downloaded', '>Install now<', 'which is older than this app', 'The engine could not be reached', '>Install updates automatically<', '>Open the release page<']) {
    assert.ok(updateStrings.includes(text), `strings.xml lacks ${text}`);
  }
  // The engine's answer and file are the ones of services/android-apk.js.
  const core = read(path.join(CORE, 'AppUpdate.kt'));
  assert.ok(core.includes('"/api/system/android-app"') && core.includes('"/api/system/android-app/apk"'));
});

test('the pairing link contract matches the server (services/app-pairing.js)', () => {
  const server = read(path.join(ROOT, 'services', 'app-pairing.js'));
  const pairing = read(path.join(CORE, 'Pairing.kt'));
  assert.match(server, /v: 1/);
  assert.match(pairing, /version != 1\.0/);
  assert.match(server, /\{43\}/);
  assert.match(pairing, /text\.length == 43/);
  assert.match(server, /MAX_URLS = 6/);
  assert.match(pairing, /rawUrls\.size > 6/);
  // One engine, the main engine: the server sends no `linked` list and the app does not read one.
  assert.doesNotMatch(server, /linked:/);
  assert.doesNotMatch(pairing, /obj\["linked"\]/);
  assert.match(pairing, /text\.length <= 64/);
  assert.match(server, /t-agent:\/\/pair\?d=/);
  assert.match(pairing, /"t-agent:\/\/pair\?"/);
});

// ---- scripts/android-app/build.js

function fakeJdk(dir, version) {
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  const java = path.join(dir, 'bin', 'java');
  fs.writeFileSync(java, `#!/bin/sh\necho 'openjdk version "${version}" 2023-10-17' >&2\n`);
  fs.chmodSync(java, 0o755);
  return dir;
}

const unixOnly = process.platform === 'win32' ? 'the fake JDK is a shell script' : false;

test('build.js: the JDK finder takes JAVA_HOME of 17 or newer, else ~/.local/jdk17, and refuses an older one', { skip: unixOnly }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-android-jdk-'));
  try {
    const none = path.join(tmp, 'no-java-home-tool');
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    assert.equal(build.javaMajor(fakeJdk(path.join(tmp, 'jdk17'), '17.0.9')), 17);
    assert.equal(build.javaMajor(fakeJdk(path.join(tmp, 'jdk8'), '1.8.0_392')), 8);
    assert.equal(build.javaMajor(fakeJdk(path.join(tmp, 'jdk21'), '21.0.1')), 21);
    assert.equal(build.javaMajor(path.join(tmp, 'missing')), 0);
    const options = env => ({ env, homedir: home, platform: 'linux', javaHomeTool: none });
    assert.equal(build.findJavaHome(options({ JAVA_HOME: path.join(tmp, 'jdk17') })), path.join(tmp, 'jdk17'));
    assert.equal(build.findJavaHome(options({ JAVA_HOME: path.join(tmp, 'jdk21') })), path.join(tmp, 'jdk21'));
    assert.equal(build.findJavaHome(options({ JAVA_HOME: path.join(tmp, 'jdk8') })), null, 'JDK 8 is too old');
    assert.equal(build.findJavaHome(options({})), null);
    // The place T-Agent machines use, macOS layout and plain layout.
    fakeJdk(path.join(home, '.local', 'jdk17', 'Contents', 'Home'), '17.0.9');
    assert.equal(build.findJavaHome(options({ JAVA_HOME: path.join(tmp, 'jdk8') })), path.join(home, '.local', 'jdk17', 'Contents', 'Home'));
    fs.rmSync(path.join(home, '.local'), { recursive: true });
    fakeJdk(path.join(home, '.local', 'jdk17'), '17.0.2');
    assert.equal(build.findJavaHome(options({})), path.join(home, '.local', 'jdk17'));
    // java_home -v 17 (macOS) answers a folder.
    const tool = path.join(tmp, 'java_home');
    fs.writeFileSync(tool, `#!/bin/sh\necho ${path.join(tmp, 'jdk17')}\n`);
    fs.chmodSync(tool, 0o755);
    const empty = path.join(tmp, 'empty-home');
    fs.mkdirSync(empty);
    assert.equal(build.findJavaHome({ env: {}, homedir: empty, platform: 'darwin', javaHomeTool: tool }), path.join(tmp, 'jdk17'));
    assert.equal(build.findJavaHome({ env: {}, homedir: empty, platform: 'linux', javaHomeTool: tool }), null, 'java_home is for macOS only');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('build.js: the SDK finder looks at ANDROID_HOME, ANDROID_SDK_ROOT, then the usual folders', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-android-sdk-'));
  try {
    const sdk = (...parts) => {
      const dir = path.join(tmp, ...parts);
      fs.mkdirSync(path.join(dir, 'platforms'), { recursive: true });
      return dir;
    };
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    assert.equal(build.findAndroidSdk({ env: {}, homedir: home }), null);
    const plain = path.join(tmp, 'plain');
    fs.mkdirSync(plain);
    assert.equal(build.findAndroidSdk({ env: { ANDROID_HOME: plain }, homedir: home }), null, 'a folder without platforms is no SDK');
    const first = sdk('first');
    const second = sdk('second');
    assert.equal(build.findAndroidSdk({ env: { ANDROID_HOME: first, ANDROID_SDK_ROOT: second }, homedir: home }), first);
    assert.equal(build.findAndroidSdk({ env: { ANDROID_SDK_ROOT: second }, homedir: home }), second);
    const local = sdk('home', '.local', 'android-sdk');
    assert.equal(build.findAndroidSdk({ env: {}, homedir: home }), local);
    fs.rmSync(local, { recursive: true });
    const library = sdk('home', 'Library', 'Android', 'sdk');
    assert.equal(build.findAndroidSdk({ env: {}, homedir: home }), library);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('build.js: the version, the version code, local.properties text, the options and the Gradle tasks', () => {
  const manifest = JSON.parse(read(path.join(ROOT, 'VERSION.json')));
  const current = manifest.android_version || manifest.app_version;
  assert.equal(build.readAppVersion(), current);
  const [major, minor, patch] = current.split('.').map(Number);
  assert.equal(build.versionCodeOf(current), major * 1000000 + minor * 1000 + patch);
  // The product version wins; without the field (older trees) the app is app_version.
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-version-'));
  try {
    const write = value => fs.writeFileSync(path.join(tree, 'VERSION.json'), JSON.stringify(value));
    write({ app_version: '3.1.0', android_version: '3.0.2' });
    assert.equal(build.readAppVersion(tree), '3.0.2');
    write({ app_version: '3.1.0' });
    assert.equal(build.readAppVersion(tree), '3.1.0');
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
  assert.equal(build.versionCodeOf('2.213.0'), 2213000);
  assert.equal(build.versionCodeOf('2.214.1'), 2214001);
  assert.equal(build.sdkLine('/Users/me/.local/android-sdk'), 'sdk.dir=/Users/me/.local/android-sdk\n');
  assert.equal(build.sdkLine('C:\\Android\\sdk'), 'sdk.dir=C\\:\\\\Android\\\\sdk\n');
  assert.deepEqual(build.parseArgs([]), { debug: false, test: false, help: false });
  assert.equal(build.parseArgs(['--debug']).debug, true);
  assert.equal(build.parseArgs(['--test']).test, true);
  assert.throws(() => build.parseArgs(['--wat']), /Unknown option/);
  assert.deepEqual(build.gradleTasks({ debug: false, test: false }), [':app:assembleRelease']);
  assert.deepEqual(build.gradleTasks({ debug: true, test: false }), [':app:assembleDebug']);
  assert.deepEqual(build.gradleTasks({ debug: false, test: true }), [':app:testDebugUnitTest', ':keyboard:testDebugUnitTest', ':rime:testDebugUnitTest', ':browser:testDebugUnitTest']);
  assert.match(build.apkPath({ debug: true }), /outputs\/apk\/debug\/app-debug\.apk$/);
  assert.match(build.apkPath({ debug: false }), /outputs\/apk\/release\/app-release\.apk$/);
  const script = read(path.join(SCRIPT_DIR, 'build.js'));
  assert.match(script, /'--no-daemon'/);
  assert.match(script, /t-agent\.apk/);
  assert.match(script, /t-agent\.json/);
  assert.match(script, /sha256/);
});

test('the release build: R8 with the app kept whole, resource shrinking, only English and Chinese, the core packed as built', () => {
  const gradle = read(path.join(FOLDER, 'app', 'build.gradle.kts'));
  assert.match(gradle, /isMinifyEnabled = true/);
  assert.match(gradle, /isShrinkResources = true/);
  // Chinese with its regions: aapt2 keeps a region only when it is named.
  assert.match(gradle, /resourceConfigurations \+= listOf\("en", "zh", "zh-rCN", "zh-rTW", "zh-rHK", "b\+zh\+Hans", "b\+zh\+Hant"\)/);
  // Delta updates reuse the core's compressed bytes: it stays compressed in the APK and unstripped.
  assert.match(gradle, /jniLibs\.useLegacyPackaging = true/);
  const rules = read(path.join(FOLDER, 'app', 'proguard-rules.pro'));
  assert.match(rules, /^-dontobfuscate$/m);
  assert.match(rules, /^-keep class local\.tagent\.android\.\*\* \{ \*; \}$/m, 'every class of the app, with its R classes and native methods');
  assert.match(rules, /^-keepattributes SourceFile,LineNumberTable/m, 'stack traces keep their lines');
  for (const kept of ['org.snakeyaml.engine', 'com.google.zxing', 'com.journeyapps.barcodescanner']) assert.ok(rules.includes(`-keep class ${kept}.** { *; }`), kept);
  assert.match(read(path.join(ROOT, 'apps', 'android', '.gitignore')), /^dist\/$/m, 'the kept mappings in dist/ are not committed');
});

test('build.js: the checks of a release build after R8 find a lost class, a renamed native method and a removed resource', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-release-check-'));
  try {
    const res = path.join(tmp, 'res');
    const java = path.join(tmp, 'java', 'local', 'tagent', 'android');
    fs.mkdirSync(path.join(res, 'layout'), { recursive: true });
    fs.mkdirSync(path.join(res, 'values'), { recursive: true });
    fs.mkdirSync(path.join(res, 'menu'), { recursive: true });
    fs.mkdirSync(path.join(res, 'values-zh'), { recursive: true });
    fs.mkdirSync(java, { recursive: true });
    fs.writeFileSync(path.join(res, 'values-zh', 'strings.xml'), '<resources>\n  <string name="app_name">T-Agent</string>\n</resources>\n');
    fs.writeFileSync(path.join(res, 'layout', 'activity_scan.xml'), '<FrameLayout>\n  <com.journeyapps.barcodescanner.DecoratedBarcodeView android:id="@+id/scan"/>\n</FrameLayout>\n');
    fs.writeFileSync(path.join(res, 'menu', 'music.xml'), '<menu><item app:actionViewClass="androidx.appcompat.widget.SearchView"/></menu>\n');
    fs.writeFileSync(path.join(res, 'values', 'strings.xml'), '<resources>\n  <string name="app_name">T-Agent</string>\n  <string-array name="modes"><item>a</item></string-array>\n</resources>\n');
    fs.writeFileSync(path.join(java, 'NativeLauncher.kt'), 'package local.tagent.android\nobject NativeLauncher {\n  @JvmStatic external fun start(a: String): Int\n}\n');
    fs.writeFileSync(path.join(java, 'VpnConfig.kt'), 'package local.tagent.android\nimport org.snakeyaml.engine.v2.api.Load\nimport androidx.core.content.ContextCompat\n');
    const manifest = '<manifest package="local.tagent.android">\n<application android:name=".App">\n<activity\n  android:name=".MainActivity" />\n'
      + '<activity-alias android:name=".TMusic" android:targetActivity=".MusicActivity" />\n<service android:name="androidx.media3.session.MediaSessionService" />\n'
      + '<provider android:name="androidx.startup.InitializationProvider"><meta-data android:name="androidx.emoji2.text.EmojiCompatInitializer" android:value="androidx.startup" /></provider>\n'
      + '<meta-data android:name="android.app.shortcuts" android:resource="@xml/shortcuts" />\n</application></manifest>';
    const classes = ['local.tagent.android.App', 'local.tagent.android.MainActivity', 'local.tagent.android.MusicActivity', 'androidx.media3.session.MediaSessionService',
      'androidx.startup.InitializationProvider', 'androidx.emoji2.text.EmojiCompatInitializer', 'com.journeyapps.barcodescanner.DecoratedBarcodeView',
      'androidx.appcompat.widget.SearchView', 'org.snakeyaml.engine.v2.api.Load', 'local.tagent.android.NativeLauncher'];
    const mappingOf = names => `# compiler: R8\n${names.map(name => `${name} -> ${name}:\n# {"id":"sourceFile"}\n    1:4:void <init>():8:8 -> <init>`).join('\n')}\n`;
    const seeds = 'local.tagent.android.NativeLauncher\nlocal.tagent.android.NativeLauncher: int start(java.lang.String)\n';
    const resources = new Set(['string/app_name', 'array/modes', 'layout/activity_scan', 'menu/music']);
    const args = { mapping: mappingOf(classes), seeds, manifest, resources, resDir: res, javaDir: path.join(tmp, 'java') };
    assert.deepEqual(build.manifestClasses(manifest), new Set(['local.tagent.android.App', 'local.tagent.android.MainActivity', 'local.tagent.android.MusicActivity',
      'androidx.media3.session.MediaSessionService', 'androidx.startup.InitializationProvider', 'androidx.emoji2.text.EmojiCompatInitializer']));
    assert.deepEqual(build.releaseProblems(args), []);
    // A class the manifest names was removed; the YAML engine's class too (it is imported); ContextCompat may go (its library is not kept whole).
    assert.deepEqual(build.releaseProblems({ ...args, mapping: mappingOf(classes.filter(name => !/MainActivity|snakeyaml/.test(name))) }), [
      'local.tagent.android.MainActivity (named by the manifest, the app\'s XML or its sources) is not in the release build',
      'org.snakeyaml.engine.v2.api.Load (named by the manifest, the app\'s XML or its sources) is not in the release build',
    ]);
    // A native method without its keep rule, or renamed.
    assert.match(build.releaseProblems({ ...args, seeds: 'local.tagent.android.NativeLauncher\n' }).join(), /native method local\.tagent\.android\.NativeLauncher\.start/);
    const renamed = `${mappingOf(classes)}local.tagent.android.NativeLauncher -> local.tagent.android.NativeLauncher:\n    int start(java.lang.String) -> a\n`;
    assert.match(build.releaseProblems({ ...args, mapping: renamed.replace(/local\.tagent\.android\.NativeLauncher -> local\.tagent\.android\.NativeLauncher:\n# \{"id":"sourceFile"\}\n    1:4:void <init>\(\):8:8 -> <init>\n/, '') }).join(), /NativeLauncher\.start/);
    // A resource the app declares was removed; without aapt2 the check says so.
    assert.deepEqual(build.releaseProblems({ ...args, resources: new Set(['string/app_name', 'layout/activity_scan', 'menu/music']) }), ['the resource array/modes was removed from the release build']);
    // The Chinese strings must survive the language filter: the APK dump shows them in the (zh) configuration.
    const dump = 'Package name=local.tagent.android id=7f\n  type string id=13 entryCount=2\n    resource 0x7f130000 string/app_name\n      () "T-Agent"\n      (zh) "T-Agent"\n    resource 0x7f130001 string/other\n      () "Other"\n';
    assert.deepEqual(build.apkChinese(dump), new Set(['string/app_name']));
    assert.deepEqual(build.declaredChinese(res), new Set(['string/app_name']));
    assert.deepEqual(build.releaseProblems({ ...args, chinese: build.apkChinese(dump) }), []);
    assert.deepEqual(build.releaseProblems({ ...args, chinese: new Set() }), ['the Chinese of string/app_name was removed from the release build (the language filter)']);
    assert.deepEqual(build.releaseProblems({ ...args, resources: null }), ['aapt2 was not found: the resources of the release build were not checked']);
    assert.deepEqual(build.releaseProblems({ ...args, mapping: '' }), ['R8 wrote no mapping']);
    assert.deepEqual(build.apkResources('Package name=local.tagent.android id=7f\n  type string id=13 entryCount=2\n    resource 0x7f130000 string/app_name\n      () "T-Agent"\n'), new Set(['string/app_name']));

    // R8's mapping is kept gzipped under the version, the newest 60.
    const mapping = path.join(tmp, 'mapping.txt');
    fs.writeFileSync(mapping, mappingOf(classes));
    const kept = path.join(tmp, 'kept');
    for (let patch = 0; patch < 62; patch += 1) build.keepMapping(mapping, `2.240.${patch}`, kept);
    const names = fs.readdirSync(kept).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    assert.equal(names.length, 60);
    assert.equal(names[0], 't-agent-2.240.2-mapping.txt.gz');
    assert.equal(require('node:zlib').gunzipSync(fs.readFileSync(path.join(kept, names.at(-1)))).toString(), mappingOf(classes));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('build.js: the note of a release build says what a phone on the previous build fetches, and names a core that is not reused', () => {
  const { makeZip, noise } = require('./helpers/zip-fixture');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-delta-note-'));
  try {
    const core = noise(400 * 1024, 3);
    const old = path.join(tmp, 'old.apk');
    const next = path.join(tmp, 'next.apk');
    fs.writeFileSync(old, makeZip([{ name: 'classes.dex', data: noise(1000, 1) }, { name: 'lib/arm64-v8a/libtagentcore.so', data: core }]));
    fs.writeFileSync(next, makeZip([{ name: 'classes.dex', data: noise(1200, 2) }, { name: 'lib/arm64-v8a/libtagentcore.so', data: core }]));
    assert.match(build.deltaNote(old, '2.240.0', next), /^a phone on 2\.240\.0 fetches 0\.0 MB of 0\.4 MB \(\d+% reused: lib\/arm64-v8a\/libtagentcore\.so\)$/);
    fs.writeFileSync(next, makeZip([{ name: 'classes.dex', data: noise(1200, 2) }, { name: 'lib/arm64-v8a/libtagentcore.so', data: noise(400 * 1024, 4) }]));
    assert.match(build.deltaNote(old, '2.240.0', next), /reused: nothing\)\nthe VPN core is not reused/);
    assert.equal(build.deltaNote(path.join(tmp, 'none.apk'), null, next), null);
    fs.writeFileSync(old, 'not a zip');
    assert.match(build.deltaNote(old, '2.240.0', next), /^no delta from 2\.240\.0: /);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- The Gradle build

function gradleSkipReason() {
  if (process.env.CI) return 'CI is set';
  if (process.env.TA_SKIP_ANDROID_APP === '1') return 'TA_SKIP_ANDROID_APP=1';
  if (process.platform === 'win32') return 'the Gradle build is run on macOS and Linux';
  if (!build.findJavaHome()) return 'no JDK 17 or newer found (set JAVA_HOME)';
  if (!build.findAndroidSdk()) return 'no Android SDK found (set ANDROID_HOME)';
  return null;
}

const skip = gradleSkipReason();

test('Gradle runs the unit tests and builds the debug APK', { skip: skip || false, timeout: 570000 }, () => {
  const javaHome = build.findJavaHome();
  const sdk = build.findAndroidSdk();
  const env = { ...process.env, JAVA_HOME: javaHome, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
  const gradlew = path.join(FOLDER, 'gradlew');
  fs.chmodSync(gradlew, 0o755);
  const run = spawnSync(gradlew, ['--no-daemon', ':app:testDebugUnitTest', ':keyboard:testDebugUnitTest', ':browser:testDebugUnitTest', ':app:assembleDebug'], { cwd: FOLDER, env, encoding: 'utf8', timeout: 540000, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(run.status, 0, `Gradle failed:\n${String(run.stdout).split('\n').slice(-40).join('\n')}\n${String(run.stderr).split('\n').slice(-40).join('\n')}`);
  const apk = path.join(FOLDER, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  assert.ok(fs.existsSync(apk), 'the debug APK exists');
  assert.ok(fs.statSync(apk).size > 1000000, 'the debug APK has its libraries');
  // The VPN core is in the APK byte for byte as built (not stripped again), with the launcher for both ABIs.
  assert.equal(build.checkCoreInApk(apk), null);
  const listing = spawnSync('unzip', ['-l', apk], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).stdout;
  for (const entry of ['lib/arm64-v8a/libtagentlauncher.so', 'lib/x86_64/libtagentlauncher.so', 'assets/licenses/tagent-core-GPL-3.0.txt', 'assets/licenses/tagent-core.json']) assert.ok(listing.includes(entry), `the APK lacks ${entry}`);
  // Every unit test ran and passed.
  const results = path.join(FOLDER, 'app', 'build', 'test-results', 'testDebugUnitTest');
  let tests = 0;
  let failures = 0;
  for (const name of fs.readdirSync(results).filter(file => file.endsWith('.xml'))) {
    const match = /tests="(\d+)" skipped="(\d+)" failures="(\d+)" errors="(\d+)"/.exec(read(path.join(results, name)));
    tests += Number(match[1]);
    failures += Number(match[3]) + Number(match[4]);
  }
  assert.equal(failures, 0);
  assert.ok(tests >= 60, `only ${tests} unit tests ran`);
});

test('skipping of splash ads and pop-ups: the service, its configuration and its walls', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  assert.match(manifest, /<service\s+android:name="\.SkipAdService"\s+android:exported="true"\s+android:label="@string\/skip_ads_service_label"\s+android:permission="android\.permission\.BIND_ACCESSIBILITY_SERVICE">/);
  assert.match(manifest, /<action android:name="android\.accessibilityservice\.AccessibilityService" \/>/);
  assert.match(manifest, /android:resource="@xml\/skip_ad_service"/);
  // No permission was added for it, and the app cannot list every package (the package queries are the ones the screens need).
  const manifestCode = manifest.replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(manifestCode, /QUERY_ALL_PACKAGES|SYSTEM_ALERT_WINDOW|BIND_ACCESSIBILITY_SERVICE" \/>/);
  assert.match(manifestCode, /<queries>[\s\S]*category\.HOME/);
  const config = read(path.join(MAIN, 'res', 'xml', 'skip_ad_service.xml'));
  // At rest only window state changes; content changes are added at run time while a scan window is open ("Events on demand").
  assert.match(config, /android:accessibilityEventTypes="typeWindowStateChanged"/);
  assert.match(config, /android:accessibilityFeedbackType="feedbackGeneric"/);
  assert.match(config, /android:canRetrieveWindowContent="true"/);
  assert.match(config, /android:canPerformGestures="true"/);
  assert.match(config, /flagReportViewIds/);
  assert.match(config, /android:notificationTimeout="\d+"/);
  assert.match(config, /android:description="@string\/skip_ads_service_description"/);
  assert.doesNotMatch(config, /typeAllMask|typeViewTextChanged|typeViewTextSelectionChanged|flagRequestFilterKeyEvents|canRequestFilterKeyEvents|flagRetrieveInteractiveWindows|canRequestTouchExplorationMode|canTakeScreenshot/);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  const description = /<string name="skip_ads_service_description">([^<]*)<\/string>/.exec(strings);
  assert.ok(description, 'the service description exists');
  assert.match(description[1], /Skip/);
  assert.match(description[1], /reads nothing else/);
  assert.match(description[1], /nothing leaves the phone/);
  for (const name of ['settings_skip_ads', 'settings_skip_state_on', 'settings_skip_state_off', 'settings_skip_open', 'settings_skip_restricted_detail', 'settings_skip_counts', 'settings_skip_reset_title', 'settings_skip_import', 'settings_skip_export', 'settings_skip_convert', 'settings_skip_off_add']) {
    assert.ok(strings.includes(`name="${name}"`), `strings.xml lacks ${name}`);
  }
  assert.match(strings, /Allow restricted settings/);
  // The walls of the service: it can reach no network, web view, bridge, engine, notification or login code, and it reads only its own two stores.
  const service = read(path.join(KOTLIN, 'SkipAdService.kt'));
  const code = service.split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  for (const word of ['HttpCall', 'HttpURLConnection', 'java.net', 'okhttp', 'Socket', 'WebView', 'WebPage', 'CookieManager', 'JavascriptInterface', 'addJavascriptInterface', 'Live',
    'SkipRulesSync', 'NotificationService', 'Notifier', 'NotificationManager', 'EngineStore', 'SavedEngine', 'startActivity', 'sendBroadcast', 'startService', 'ContentResolver',
    'Settings.Secure', 'ClipboardManager', 'getSharedPreferences', 'SecretStore', 'AppLock']) {
    assert.ok(!code.includes(word), `SkipAdService.kt refers to ${word}`);
  }
  assert.match(code, /PrefsStore\(this, SkipAdFiles\.PREFS\)/, 'the counts are in the file of their own');
  assert.match(code, /SkipRulesFile\(this\)/, 'the rules are read from the copy on the phone');
  assert.match(code, /AccessibilityService\(\)/);
  assert.match(code, /SkipAd\.eventNeed\(splashRules, popupRules, /);
  assert.match(code, /TYPE_WINDOW_STATE_CHANGED or AccessibilityEvent\.TYPE_WINDOW_CONTENT_CHANGED else AccessibilityEvent\.TYPE_WINDOW_STATE_CHANGED/);
  assert.match(code, /serviceInfo = info/);
  // The file of the copy and of the fetch hold no network code either side of the wall: only SkipRulesSync fetches, and the app (not the service) calls it.
  const sync = read(path.join(KOTLIN, 'SkipRulesSync.kt'));
  assert.match(sync, /CookieManager/);
  assert.doesNotMatch(read(path.join(KOTLIN, 'SkipRulesFile.kt')), /HttpCall|HttpURLConnection|java\.net|CookieManager/);
  for (const file of [...CORE_FILES, ...UI_FILES].filter(name => !/(SkipRulesSync|SkipAdsActivity|MainActivity|EngineEventRunner)\.kt$/.test(name))) {
    assert.doesNotMatch(read(file), /SkipRulesSync\.(fetch|setOffApp)/, `${path.basename(file)} uses SkipRulesSync`);
  }
  // The counts file is not the file of the engine's settings.
  assert.doesNotMatch(read(path.join(KOTLIN, 'SkipRulesFile.kt')).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n'), /"tagent"/);
  assert.match(read(path.join(CORE, 'SkipAdStats.kt')), /per phone|per device|this phone/i, 'a comment says why the counts are kept per device');
  // The pure files read nothing from the screen: the one node comes in as data (SkipNode), and nothing is written but a count.
  assert.match(read(path.join(CORE, 'SkipAd.kt')), /class SkipNode\(/);
});

test('the floating ball: its own accessibility service, an overlay without SYSTEM_ALERT_WINDOW, an honest description, its walls and no bridge to the page', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  // A second service, apart from skipping ads, that only the system can bind.
  assert.match(manifest, /<service\s+android:name="\.FloatBallService"\s+android:exported="true"\s+android:label="@string\/float_ball_service_label"\s+android:permission="android\.permission\.BIND_ACCESSIBILITY_SERVICE">/);
  assert.match(manifest, /android:resource="@xml\/float_ball_service"/);
  assert.equal((manifest.match(/android\.accessibilityservice\.AccessibilityService"/g) || []).length, 2, 'two accessibility services');
  assert.doesNotMatch(manifest.replace(/<!--[\s\S]*?-->/g, ''), /SYSTEM_ALERT_WINDOW/);
  const config = read(path.join(MAIN, 'res', 'xml', 'float_ball_service.xml'));
  assert.match(config, /android:accessibilityEventTypes="typeWindowsChanged\|typeWindowStateChanged"/);
  // The window list, and the views an app marks as not important for accessibility in the mouse's reads (a picture without a description).
  assert.match(config, /android:accessibilityFlags="flagRetrieveInteractiveWindows\|flagIncludeNotImportantViews"/);
  // One gesture only, the person's own tap on the line performed on the window below (TapPasser.kt, checked below): canPerformGestures.
  assert.match(config.replace(/<!--[\s\S]*?-->/g, ''), /android:canPerformGestures="true"/);
  assert.match(config, /android:description="@string\/float_ball_service_description"/);
  // The select tool reads nodes and takes screenshots, only through BallShots.kt (walled below); still no text events or key filtering.
  assert.match(config, /android:canRetrieveWindowContent="true"/);
  assert.match(config, /android:canTakeScreenshot="true"/);
  assert.doesNotMatch(config, /typeAllMask|typeViewTextChanged|typeWindowContentChanged|flagReportViewIds|flagRequestFilterKeyEvents|canRequestFilterKeyEvents|canRequestTouchExplorationMode/);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  const description = /<string name="float_ball_service_description">([^<]*)<\/string>/.exec(strings);
  assert.ok(description, 'the service description exists');
  // It says plainly what it does: the system actions of its gestures, opening T-Agent, the select tool's reads and screenshots, and the one tap it passes on.
  for (const words of [/floating ball/, /system actions you choose/, /Back/, /Home/, /recent apps/, /notifications/, /opens T-Agent or goes back to the app you were in/,
    /quick settings, locking the screen, a screenshot of the whole screen, opening T-Music, the recent entries of the shared clipboard \(a list; a tap on one copies it to this phone\\'s clipboard\), and the media keys play \/ pause, next and previous/, /which windows are shown/, /screenshot of the region you chose/,
    /reads the screen\\'s elements only while this tool is out, and takes screenshots only of what you chose/,
    /no network access and sends nothing anywhere/,
    /A tap on the line .*is passed to the app below: the service performs that one tap for you at the same point, and no other tap or swipe/]) assert.match(description[1], words);
  assert.doesNotMatch(description[1], /Wheel|swipe gesture|performs a tap|drag along the path/, 'no word of the forms or their gestures');
  for (const name of ['settings_float_ball', 'settings_float_line_intro', 'settings_float_ball_show', 'settings_float_ball_gestures',
    'settings_float_ball_reset', 'settings_float_ball_capabilities', 'float_ball_service_label', 'gesture_slot_long_press', 'settings_float_line_place']) {
    assert.ok(strings.includes(`name="${name}"`), `strings.xml lacks ${name}`);
  }
  // The settings page of the line ("Settings page (2026-12-13)" in docs/design/android-floating-ball.md): the rows of the older ball that no longer apply are gone,
  // the page reads and writes the line through LineSettings and LinePage, and its drawings are the line and the lens, not the ball.
  for (const gone of ['settings_float_ball_intro', 'settings_float_ball_long_left', 'settings_float_ball_long_right', 'gesture_move_ball']) {
    assert.ok(!strings.includes(`name="${gone}"`), `strings.xml still has ${gone}`);
  }
  const linePage = read(path.join(KOTLIN, 'FloatBallActivity.kt'));
  assert.match(linePage, /for \(size in LinePage\.SIZES\)/);
  assert.match(linePage, /LinePage\.resetSizes\(settings, line\)/);
  assert.match(linePage, /LinePage\.pullOutNote\(hold, chosen\)/);
  assert.doesNotMatch(linePage, /BallSize\.|BallView\.drawBall/, 'the page speaks PageSize and draws the line and the lens, not the ball');
  for (const gone of ['float_ball_wheel', 'float_ball_normal', 'float_ball_wheel_hint', 'float_ball_normal_hint', 'settings_float_ball_forms', 'settings_float_ball_wheel_detail']) {
    assert.ok(!strings.includes(`name="${gone}"`), `strings.xml still has ${gone}`);
  }
  // The ball itself is drawn on the canvas as vectors (the slate disc and its ring in BallView, with core/BallLook.kt's sizes): no drawable, no bitmap,
  // no marks. The Settings entry's, the card's and the drag signs' icons: self-drawn vectors, outlined with a 1.5 stroke.
  for (const gone of ['ic_ball_wheel', 'ic_ball_cursor']) assert.ok(!fs.existsSync(path.join(MAIN, 'res', 'drawable', `${gone}.xml`)), `${gone} is gone`);
  const ballView = read(path.join(KOTLIN, 'BallView.kt'));
  assert.doesNotMatch(ballView, /R\.drawable\.|Bitmap|BitmapFactory|ImageDecoder|getDrawable/, 'the ball is drawn without a bitmap or a drawable');
  assert.match(ballView, /canvas\.drawCircle\(x, y, BallLook\.RADIUS_DP \* scale, paint\)/);
  // The one round rect is the line at an edge (drawLine, below); the Wheel form's drawing is gone.
  assert.doesNotMatch(ballView, /drawWheel|\bform\b/, 'no Wheel form');
  assert.equal((ballView.match(/drawRoundRect\(/g) || []).length, 5, 'drawRoundRect only for the line: a segment\'s fill, an off segment\'s tint and thin line, its outline, and the outline of a line picked up');
  assert.doesNotMatch(ballView, /Badge|BallDot|DotColor|drawDot|\bdot\b/, 'no Wheel badge and no status dot');
  for (const icon of ['ic_ball_normal', 'ic_shot_copy', 'ic_shot_share', 'ic_shot_screenshot', 'ic_shot_expand', 'ic_shot_send', 'ic_shot_close',
    'ic_gesture_back', 'ic_gesture_home', 'ic_gesture_recents', 'ic_gesture_notifications', 'ic_gesture_quick_settings', 'ic_gesture_open_app', 'ic_gesture_lock',
    'ic_gesture_play_pause', 'ic_gesture_recent_clipboard', 'ic_clip_picture', 'ic_music_next', 'ic_music_previous', 'ic_music_note']) {
    const xml = read(path.join(MAIN, 'res', 'drawable', `${icon}.xml`));
    assert.match(xml, /android:viewportWidth="24"/);
    assert.match(xml, /android:strokeWidth="1\.5"/);
  }
  // The walls of the service: the overlay and the global actions, no network, no web view, no engine, no clipboard, no screen content, no gesture of its own.
  const code = read(path.join(KOTLIN, 'FloatBallService.kt')).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  assert.match(code, /TYPE_ACCESSIBILITY_OVERLAY/);
  // Every system action it performs is one of the model's global actions (core/BallGestures.kt), and the model lists no other.
  const gestures = read(path.join(CORE, 'BallGestures.kt'));
  const globalList = /val GLOBAL: List<GestureAction> = listOf\(([^)]*)\)/.exec(gestures);
  assert.ok(globalList, 'BallGestures.GLOBAL is declared');
  const modelGlobals = globalList[1].split(',').map(part => part.trim().replace(/^GestureAction\./, '')).filter(Boolean).sort();
  const used = [...code.matchAll(/GestureAction\.([A-Z_]+) -> [^\n]*performGlobalAction\(GLOBAL_ACTION_([A-Z_]+)\)/g)];
  assert.deepEqual(used.map(match => match[1]).sort(), modelGlobals, 'the service performs exactly the model\'s global actions');
  for (const [, action, global] of used) assert.equal(global, action, `${action} performs GLOBAL_ACTION_${action}`);
  assert.equal((code.match(/performGlobalAction\(/g) || []).length, modelGlobals.length, 'no other global action');
  assert.doesNotMatch(code, /dispatchGesture|GestureDescription/, 'the service dispatches no gesture itself');
  // The one gesture of the floating line: a single tap at a given point, in TapPasser.kt alone, called only from the tap's path.
  const lineSources = [...fs.readdirSync(KOTLIN), ...fs.readdirSync(CORE).map(name => path.join('core', name))]
    .filter(name => /(^|\/)(FloatBall|Ball|Line|Lens|Mouse|Fan|ClipBubble|TapPass)\w*\.kt$/.test(name));
  assert.ok(lineSources.includes('TapPasser.kt') && lineSources.includes('BallShots.kt'), 'the floating line\'s sources are listed');
  const stripped = name => read(path.join(KOTLIN, name)).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  assert.deepEqual(lineSources.filter(name => /dispatchGesture|GestureDescription/.test(stripped(name))), ['TapPasser.kt']);
  const passer = stripped('TapPasser.kt');
  assert.equal((passer.match(/dispatchGesture\(/g) || []).length, 1);
  assert.equal((passer.match(/addStroke\(/g) || []).length, 1, 'one stroke');
  assert.doesNotMatch(passer, /lineTo|quadTo|cubicTo|willContinue|continueStroke/, 'a tap, never a swipe');
  assert.match(passer, /private fun tap\(x: Float, y: Float, mine: Int\) \{\s+val path = Path\(\)\.apply \{ moveTo\(x\.coerceAtLeast\(0f\), y\.coerceAtLeast\(0f\)\) \}/);
  assert.equal((code.match(/passer\.pass\(/g) || []).length, 1);
  assert.equal((code.match(/passTap\(/g) || []).length, 2, 'its declaration and the tap\'s path');
  assert.match(code, /is LineEvent\.Tapped -> \{\s+val action = assignment\[event\.slot\]\s+if \(action == GestureAction\.PASS_TAP\) passTap\(event\.x, event\.y\) else run\(action\)/);
  assert.match(code, /if \(!TapPass\.allowed\(isLocked\(\), /);
  // Every action runs through one gate: never on the lock screen, never None, never an action this phone cannot do.
  assert.match(code, /private fun run\(action: GestureAction\) \{\s+if \(!BallGestures\.runs\(action, isLocked\(\), Build\.VERSION\.SDK_INT, canScreenshot\(\), ClipboardSync\.active\(this\)\)\) return/);
  assert.match(code, /GestureAction\.SCREENSHOT -> shots\.screen\(\)/, 'the whole-screen screenshot goes through BallShots');
  // The activities it starts, the named exception: T-Agent's MainActivity for "Open T-Agent", with the launcher's intent, after the toggle said so, and
  // T-Music's screen for "Open T-Music", the same way.
  assert.equal((code.match(/startActivity\(/g) || []).length, 4, 'four activity starts: T-Agent, T-Music, the clipboard send and the ball\'s own settings');
  assert.match(code, /private fun sendClipboard\(\) \{\s+try \{\s+startActivity\(ClipboardSendActivity\.intent\(this\)\)/);
  assert.match(code, /private fun openSettings\(\) \{\s+val open = Intent\(this, FloatBallActivity::class\.java\)\.addFlags\(Intent\.FLAG_ACTIVITY_NEW_TASK\)\s+try \{\s+startActivity\(open\)/);
  assert.match(code, /private fun openMusic\(\) \{\s+val music = Intent\(Intent\.ACTION_MAIN\)\.addCategory\(Intent\.CATEGORY_LAUNCHER\)\.setClass\(this, MusicActivity::class\.java\)\s+\.addFlags\(Intent\.FLAG_ACTIVITY_NEW_TASK or Intent\.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED\)\s+try \{\s+startActivity\(music\)/);
  // The media keys of the model (BallGestures.MEDIA), each as its KEYCODE_MEDIA_*, pressed and released through AudioManager; no other key.
  const mediaList = /val MEDIA: List<GestureAction> = listOf\(([^)]*)\)/.exec(gestures);
  assert.ok(mediaList, 'BallGestures.MEDIA is declared');
  const modelMedia = mediaList[1].split(',').map(part => part.trim().replace(/^GestureAction\./, '')).filter(Boolean).sort();
  const keys = [...code.matchAll(/GestureAction\.([A-Z_]+) -> mediaKey\(KeyEvent\.KEYCODE_([A-Z_]+)\)/g)];
  assert.deepEqual(keys.map(match => match[1]).sort(), modelMedia, 'the service sends exactly the model\'s media keys');
  for (const [, action, key] of keys) assert.equal(key, action, `${action} sends KEYCODE_${action}`);
  assert.match(code, /audio\.dispatchMediaKeyEvent\(KeyEvent\(KeyEvent\.ACTION_DOWN, code\)\)\s+audio\.dispatchMediaKeyEvent\(KeyEvent\(KeyEvent\.ACTION_UP, code\)\)/);
  assert.equal((code.match(/dispatchMediaKeyEvent\(/g) || []).length, 2, 'no other key');
  assert.match(code, /private fun openApp\(\) \{\s+when \(AppToggle\.of\(FloatBallHub\.inFront, isLocked\(\)\)\) \{[\s\S]*?val open = Intent\(Intent\.ACTION_MAIN\)\.addCategory\(Intent\.CATEGORY_LAUNCHER\)\.setClass\(this, MainActivity::class\.java\)\s+\.addFlags\(Intent\.FLAG_ACTIVITY_NEW_TASK or Intent\.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED\)\s+try \{\s+startActivity\(open\)/);
  assert.match(code, /val store = PrefsStore\(this, FloatBallSettings\.PREFS\)\s+settings = FloatBallSettings\(store\)\s+line = LineSettings\(store\)/, 'its settings are in a file of their own');
  for (const word of ['HttpCall', 'HttpURLConnection', 'java.net', 'Socket', 'WebView', 'WebPage', 'evaluateJavascript', 'CookieManager', 'JavascriptInterface', 'Live.',
    'SkipRulesSync', 'NotificationService', 'Notifier', 'EngineStore', 'SavedEngine', 'sendBroadcast', 'startService', 'ContentResolver',
    'Settings.Secure', 'ClipboardManager', 'SecretStore', 'AppLock', 'rootInActiveWindow', 'getRoot', '.root', 'AccessibilityNodeInfo', 'findAccessibilityNodeInfos', 'takeScreenshot',
    'Toast', 'BallScript', 'TAMouse', 'runBallScript']) {
    assert.ok(!code.includes(word), `FloatBallService.kt refers to ${word}`);
  }
  // BallShots.kt, the select tool: it reads nodes, takes the screenshot, saves it, writes the clipboard and opens the share sheet, and
  // nothing else: no network, no web view, no engine, no logs; the screenshot only after the ball is hidden, never on the lock screen.
  const shots = read(path.join(KOTLIN, 'BallShots.kt')).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  for (const word of ['HttpCall', 'HttpURLConnection', 'java.net', 'Socket', 'WebView', 'WebPage', 'evaluateJavascript', 'CookieManager', 'Live.', 'EngineStore',
    'SavedEngine', 'sendBroadcast', 'startService', 'Settings.Secure', 'SecretStore', 'Log.', 'println', 'getSharedPreferences', 'PrefsStore', 'performAction',
    'dispatchGesture', 'MainActivity']) {
    assert.ok(!shots.includes(word), `BallShots.kt refers to ${word}`);
  }
  assert.match(shots, /host\.hideForCapture\(true\)[\s\S]*service\.takeScreenshot\(/, 'the ball is hidden before the capture');
  assert.equal((shots.match(/service\.takeScreenshot\(/g) || []).length, 1, 'one place captures the screen');
  assert.equal((shots.match(/setPrimaryClip\(/g) || []).length, 1, 'one place writes the clipboard');
  // No nodes read on the lock screen, and only while the mouse is out (beginReads to endReads): every way in checks both.
  assert.match(shots, /fun beginReads\(\) \{\s+if \(host\.locked\(\)\) return/, 'no reads begin on the lock screen');
  assert.match(shots, /fun pickAt\([^\n]*\) \{\s+if \(!reads \|\| host\.locked\(\)\) return/, 'no hover read on the lock screen');
  assert.match(shots, /fun lockAt\([^\n]*\) \{\s+if \(!reads \|\| host\.locked\(\)\) return/, 'no press read on the lock screen');
  assert.match(shots, /private fun readOn\([^\n]*\): NodeRead \{\s+val started = SystemClock\.uptimeMillis\(\)\s+if \(host\.locked\(\)\) return NodeRead\(\)/, 'the read itself checks the lock');
  assert.match(shots, /if \(reads\) worker\.execute \{ text = NodePick\.textIn\(readOn\(rect, complete = false\)/, 'the region\'s text only while reads are allowed');
  assert.equal((shots.match(/readOn\(/g) || []).length, 5, 'the reads: the hover, the press twice, the region, and the function itself');
  // Every Android call of a read is guarded on its own (a node that throws costs that node): each line that asks Android for a node or a window
  // is inside guard(...) or a try within the two lines before it.
  const shotLines = shots.split('\n');
  shotLines.forEach((line, i) => {
    if (!/getChild\(|\.childCount|getBoundsInScreen\(|isVisibleToUser|window\.root|\.packageName|service\.windows|\.layer\b|node\.text/.test(line)) return;
    const near = shotLines.slice(Math.max(0, i - 2), i + 1).join('\n');
    assert.match(near, /guard\((this|walk)\)|try \{/, `BallShots.kt: an unguarded node call: ${line.trim()}`);
  });
  // The node cache (Android 13 and later) is on only while the mouse is out: on at beginReads, off at endReads and when the service stops, and
  // off from the start; the service ends the reads with every mouse.
  assert.match(shots, /fun beginReads\(\) \{[^}]*worker\.execute \{ cache\(true\) \}/);
  assert.match(shots, /fun endReads\(\) \{[^}]*worker\.execute \{ cache\(false\) \}/);
  assert.match(shots, /init \{[^}]*worker\.execute \{ cache\(false\) \}/);
  assert.match(shots, /fun shutDown\(\) \{[^}]*cache\(false\)/);
  assert.match(shots, /if \(Build\.VERSION\.SDK_INT < 33\) return\s+try \{\s+service\.setCacheEnabled\(on\)/);
  const ballService = code;
  // The tool reads from the hold on (beginReads) to its end or its cancel (endReads); the hover and its refresh only while the tool is out.
  assert.match(ballService, /private fun startMouse\([^)]*\) \{[\s\S]*?mouse = m\s+shots\.beginReads\(\)/, 'reads begin with the tool');
  assert.match(ballService, /private fun endMouse\([\s\S]*?shots\.endReads\(\)\s+\}/);
  assert.match(ballService, /private fun cancelMouse\(\) \{[^}]*shots\.endReads\(\)/);
  assert.match(ballService, /if \(!m\.pressed && t - m\.hoverAt >= HOVER_REFRESH_MS\)/);
  assert.match(ballService, /private fun isLocked\(\): Boolean = \(getSystemService\(Context\.KEYGUARD_SERVICE\) as\? KeyguardManager\)\?\.isKeyguardLocked == true/);
  // BallShots never starts the main activity (above); the hub's way back moves T-Agent's own task behind, nothing else.
  const hubCode = read(path.join(KOTLIN, 'FloatBallHub.kt'));
  assert.match(hubCode, /moveTaskToBack\(true\)/);
  assert.doesNotMatch(hubCode, /startActivity|performGlobalAction/);
  // The panel "Recent clipboard": an accessibility overlay that never takes the focus, writes the clipboard only through ClipboardSync and never reads it.
  const panel = read(path.join(KOTLIN, 'RecentClipboardWindow.kt'));
  assert.match(panel, /TYPE_ACCESSIBILITY_OVERLAY/);
  assert.match(panel, /FLAG_NOT_FOCUSABLE/);
  assert.match(panel, /ClipboardSync\.copy\(/);
  assert.doesNotMatch(panel, /ClipboardManager|getPrimaryClip|TYPE_APPLICATION_OVERLAY|performGlobalAction|startActivity|android\.util\.Log/);
  // Skip ads: the node cache follows its content changes (on with them, off without them and after a scan that ran without them; Android 13+).
  const skip = read(path.join(KOTLIN, 'SkipAdService.kt')).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  assert.match(skip, /serviceInfo = info\s+contentAsked = content\s+cache\(content\)/);
  assert.match(skip, /private fun cache\(on: Boolean\) \{\s+if \(Build\.VERSION\.SDK_INT < 33\) return\s+try \{\s+setCacheEnabled\(on\)/);
  assert.match(skip, /recycle\(root\)\s+if \(contentAsked != true\) cache\(false\)/);
  assert.match(skip, /override fun onServiceConnected\(\) \{[^}]*askForContent\(false\)/);
  // The cursor: the app keeps its own plus (MouseView.kt, which this change did not touch); the page's ball has the mouse pointer arrow since 2026-12-10, so the two
  // are no longer the same shape ("The page's own mouse ball" in docs/design/android-floating-ball.md).
  const mouseView = read(path.join(KOTLIN, 'MouseView.kt'));
  const ballPage = read(path.join(ROOT, 'scripts', 'h5-shell', 'MouseBall.jsx'));
  const arm = /const val CURSOR_ARM_DP = ([\d.]+)f/.exec(mouseView);
  assert.ok(arm, 'the app\'s cursor is declared');
  assert.equal(Number(arm[1]), 5.5, 'the app\'s plus is 11 dp across, the football\'s size');
  assert.ok(Number(/const val CURSOR_CORE_DP = ([\d.]+)f/.exec(mouseView)[1]) > 0 && Number(/const val CURSOR_OUTLINE_DP = ([\d.]+)f/.exec(mouseView)[1]) > 0);
  assert.match(mouseView, /strokeWidth = CURSOR_OUTLINE_DP \* density/);
  assert.match(mouseView, /strokeWidth = CURSOR_CORE_DP \* density/);
  assert.doesNotMatch(ballPage, /const CURSOR = 'M-/, 'the page\'s ball no longer draws the plus');
  assert.match(ballPage, /<path d=\{POINTER\.path\} className="h5-mouse-ball-outline"[\s\S]*<path d=\{POINTER\.path\} className="h5-mouse-pointer-fill" \/>/, 'the page draws the pointer arrow');
  // "Last selection": kept in memory only, words and numbers, never written or sent.
  const lastPick = read(path.join(CORE, 'BallShot.kt'));
  assert.match(lastPick, /object LastPick \{\s+@Volatile\s+var report: PickReport\? = null\s+\}/);
  assert.match(read(path.join(KOTLIN, 'FloatBallActivity.kt')), /val last = LastPick\.report/);
  assert.match(shots, /if \(capturing \|\| host\.locked\(\)\) return/, 'no screenshot on the lock screen');
  // The pure rules of the mouse are the page's numbers (scripts/h5-shell/mouse-ball-model.mjs).
  const model = read(path.join(ROOT, 'scripts', 'h5-shell', 'mouse-ball-model.mjs'));
  const rules = read(path.join(CORE, 'FloatBall.kt'));
  for (const name of ['AXIS_SLOP', 'HOLD_SLOP', 'OFFSET', 'EDGE_MARGIN', 'EDGE_GAIN', 'EDGE_SPAN', 'DWELL_MS', 'DWELL_SLOP']) {
    const page = new RegExp(`export const ${name} = (\\d+);`).exec(model);
    const app = new RegExp(`const val ${name} = (\\d+)[fL]`).exec(rules);
    assert.ok(page && app, `${name} in both`);
    assert.equal(app[1], page[1], `MouseRules.${name} is the page's ${name}`);
  }
  // No bridge to the page any more (task 320): no hub script, no ball script in WebPage; the page's own mouse ball works by itself.
  const hub = read(path.join(KOTLIN, 'FloatBallHub.kt'));
  assert.doesNotMatch(hub.split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n'), /WebView|evaluateJavascript|BallScript|runBallScript/);
  const page = read(path.join(KOTLIN, 'WebPage.kt'));
  assert.doesNotMatch(page, /runBallScript|onBallMessage|onCopyMessage|TerminalBox|PageFrame/);
  // The other script: "Service settings" of App settings (core/AppSettings.kt, a fixed text), on the engine's own origin too.
  assert.match(page, /fun runAppScript\(script: String, then: \(String\?\) -> Unit\) \{\s+val url = webView\.url\s+if \(url == null \|\| server\.isEmpty\(\) \|\| !Urls\.sameOrigin\(url, server\)\) \{/);
  assert.equal((page.match(/evaluateJavascript/g) || []).length, 1, 'the one script the app runs in its page: App settings\'');
  // The page sends its Settings button to the app only when the app says it has its own settings (h5.js appHasSettings).
  assert.match(page, /" T-AgentAndroid\/" \+ BuildConfig\.VERSION_NAME \+ " T-AgentSettings\/1 T-AgentApps\/1"/);
  assert.match(read(path.join(KOTLIN, 'MainActivity.kt')), /page\.runAppScript\(AppSettings\.SERVICE_SETTINGS_SCRIPT\)/);
  for (const file of [...CORE_FILES, ...UI_FILES].filter(name => !/WebPage\.kt$/.test(name))) {
    const code = read(file).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
    assert.doesNotMatch(code, /evaluateJavascript/, `${path.basename(file)} runs a script in the page`);
  }
  const ball = read(path.join(CORE, 'FloatBall.kt'));
  for (const file of [...CORE_FILES, ...UI_FILES]) assert.doesNotMatch(read(file), /TAMouse|tagentBall|tagentCopy/, `${path.basename(file)} still speaks to the page's ball`);
  assert.match(ball, /per device on purpose/i, 'a comment says why the ball\'s settings are kept per device');
  assert.match(ball, /fun storeKey|BallGestures\.storeKey|BallGestures\.read/, 'the gestures are stored with the ball\'s other settings');
  assert.match(ball, /const val PREFS = "tagent_floatball"/);
  const activity = read(path.join(KOTLIN, 'MainActivity.kt'));
  assert.doesNotMatch(activity, /FloatBallHub\.attach|takeCopy|onCopyMessage|onBallMessage/);
  assert.match(activity, /FloatBallHub\.watch\(application\)/);
  assert.match(read(path.join(KOTLIN, 'FloatBallActivity.kt')), /FloatBallService::class\.java\.name/);
  assert.match(read(path.join(KOTLIN, 'SettingsActivity.kt')), /FloatBallService::class\.java\.name/);
});

test('the floating ball\'s status on the edge: in-process states through listeners, no timer, no animation, watched only while the ball is shown', () => {
  const strip = text => text.split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  // The watch reads the states in this process and writes nothing: no network, no engine call, no timer or polling.
  const watch = strip(read(path.join(KOTLIN, 'BallStatusWatch.kt')));
  // The one delay is the deadline of a short break of the connection ("Short breaks stay calm" in docs/design/android-app.md).
  assert.deepEqual(watch.match(/postDelayed\([^)]*\)/g), ['postDelayed(deadline, it)']);
  assert.match(watch, /main\.removeCallbacks\(deadline\)\s+PowerCounters\.offScreenOn\(screenCameOn\)/);
  for (const word of ['HttpCall', 'HttpURLConnection', 'java.net', 'Socket', 'WebView', 'CookieManager', 'Live.', 'Timer(', 'Executor',
    'Thread', 'ValueAnimator', 'ObjectAnimator', 'Choreographer', 'putString', 'putBoolean', 'remove(', '.edit(', 'startService', 'sync(']) {
    assert.ok(!watch.includes(word), `BallStatusWatch.kt refers to ${word}`);
  }
  assert.match(watch, /VpnRuntime\.listen\(vpnChanged\)[\s\S]*NotificationService\.listen\(connectionChanged\)[\s\S]*registerOnSharedPreferenceChangeListener\(prefsChanged\)/);
  assert.match(watch, /fun stop\(\) \{[\s\S]*VpnRuntime\.unlisten\(vpnChanged\)[\s\S]*NotificationService\.unlisten\(connectionChanged\)[\s\S]*unregisterOnSharedPreferenceChangeListener\(prefsChanged\)[\s\S]*main\.removeCallbacks\(report\)/);
  assert.match(watch, /main\.removeCallbacks\(report\)\s+main\.post\(report\)/, 'a burst of changes makes one report');
  // The connection's state has a list of listeners beside App settings' one.
  const notices = read(path.join(KOTLIN, 'NotificationService.kt'));
  assert.match(notices, /fun listen\(watcher: \(NotifyConnection\) -> Unit\)/);
  assert.match(notices, /fun unlisten\(watcher: \(NotifyConnection\) -> Unit\)/);
  assert.match(notices, /watchers\.forEach \{ it\(next\) \}/);
  // The service watches while the ball's window exists and the switch is on, and stops with the window.
  const service = strip(read(path.join(KOTLIN, 'FloatBallService.kt')));
  assert.match(service, /val wanted = view != null && settings\.statusEdge/);
  assert.match(service, /edgeParts = EdgeParts\.of\(status, shown\)\s+line\.parts = edgeParts/);
  assert.match(service, /val shown = settings\.statusParts/);
  // Skipping ads: the service reports its own state in this process (SkipAdsRuntime, kept apart from the service) and the ball's watch hears Android's list of
  // switched-on services through a content observer, with no timer.
  assert.match(watch, /SkipAdsRuntime\.listen\(skipChanged\)/);
  assert.match(watch, /registerContentObserver\(Settings\.Secure\.getUriFor\(Settings\.Secure\.ENABLED_ACCESSIBILITY_SERVICES\), false, servicesObserver\)/);
  assert.match(watch, /unregisterContentObserver\(servicesObserver\)/);
  assert.match(read(path.join(KOTLIN, 'SkipAdService.kt')), /SkipAdsRuntime\.connected\(true\)/);
  assert.match(read(path.join(KOTLIN, 'SkipAdService.kt')), /SkipAdsRuntime\.connected\(false\)/);
  assert.match(service, /private fun removeLine\(\) \{\s+stopStatus\(\)/);
  assert.match(service, /private fun stopStatus\(\) \{\s+statusWatch\?\.stop\(\)\s+statusWatch = null/);
  // The ring is drawn in the ball's own onDraw, the plain one while the mouse is out, with no animation at all in the view (the Wheel badge's scale-in
  // went with the badge): one redraw per change.
  const view = strip(read(path.join(KOTLIN, 'BallView.kt')));
  assert.match(view, /if \(mouseOut\) null else parts/);
  for (const word of ['ValueAnimator', 'ObjectAnimator', 'Animator', 'postDelayed', 'postInvalidateDelayed', 'Choreographer', 'animate()', 'repeatCount', 'RepeatMode', 'INFINITE']) {
    assert.ok(!view.includes(word), `BallView.kt refers to ${word}`);
  }
  // The settings screen stops its watch when it is not shown; the switch is declared with the ball's per-device settings.
  const screen = read(path.join(KOTLIN, 'FloatBallActivity.kt'));
  assert.match(screen, /override fun onStop\(\) \{\s+watch\.stop\(\)/);
  const rules = read(path.join(CORE, 'FloatBall.kt'));
  // The switch keeps the stored key of the status dot it replaced, so the person's choice survives the update.
  assert.match(rules, /const val KEY_STATUS_EDGE = "tagent\.floatball\.statusDot"/);
  assert.match(rules, /The status\s+\* on the edge reports this phone's own connection, VPN and skipping ads/);
  // The three parts of the status are chosen per device, one boolean key each, shown by default.
  for (const key of ['statusVpn', 'statusNotify', 'statusSkip']) assert.match(rules, new RegExp(`const val KEY_STATUS_[A-Z]+ = "tagent\\.floatball\\.${key}"`));
  assert.doesNotMatch(rules, /object BallBadge|SCALE_IN_MS/);
  const colors = read(path.join(MAIN, 'res', 'values', 'colors.xml'));
  for (const name of ['ball_edge_orange', 'ball_edge_red']) assert.match(colors, new RegExp(`<color name="${name}">`));
  assert.doesNotMatch(colors, /ball_dot_/);
  assert.doesNotMatch(read(path.join(CORE, 'BallStatus.kt')), /DotColor|object BallDot/);
});

test('the floating ball is a thin line at an edge: the numbers, the narrow window, the pull that touches only the line, the ball only for the fan and the tool, and the Back gesture', () => {
  const look = read(path.join(CORE, 'BallLook.kt'));
  // The user's numbers (2026-12-10): a 4 x 40 dp bar 2 dp from the edge, a 1 dp outline, the 16 x 64 dp touch box.
  for (const [name, value] of [['WIDTH_DP', '4f'], ['HEIGHT_DP', '40f'], ['INSET_DP', '2f'], ['OUTLINE_DP', '1f'], ['BOX_WIDTH_DP', '16f'], ['BOX_HEIGHT_DP', '64f'], ['FILL_ALPHA', '0.85f'], ['EXCLUSION_LIMIT_DP', '200f']]) {
    assert.match(look, new RegExp(`const val ${name} = ${value}`), `LineLook.${name}`);
  }
  assert.match(look, /const val LIGHT_RGB = 0xE3E8F0/);
  assert.match(look, /const val OUTLINE_RGB = 0x1C2229/);
  // The free ball is gone: no old touch machine, no dock of a free ball, no pop-out.
  const rules = read(path.join(CORE, 'FloatBall.kt'));
  assert.doesNotMatch(rules, /class BallTouch|sealed class BallEvent|data class TouchPlan|SNAP_DP|fun snap\(/);
  // The view draws it from those numbers with vectors only; the service holds the window, the touch and the Back gesture.
  const view = read(path.join(KOTLIN, 'BallView.kt'));
  assert.match(view, /fun drawLine\(context: Context, canvas: Canvas, paint: Paint, bar: Area, scale: Float, parts: EdgeParts\?\)/);
  assert.match(view, /LineLook\.radiusPx\(scale\)/);
  const service = read(path.join(KOTLIN, 'FloatBallService.kt')).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  assert.doesNotMatch(service, /BallTouch|BallEvent|EdgeDock\.of|EdgeDock\.snap|popOut|goHome|snapGrab|Swipe\b|MouseView\.Sign/);
  // The window is the line's narrow box at rest (so the rest of the edge stays the app's); the ball's 48 dp window is a second one that takes no touch.
  assert.match(service, /return Area\(raw\.left\.roundToInt\(\)/);
  assert.match(service, /val box = lineBoxAt\(edge, y\)/);
  assert.match(service, /layout\.width = box\.width\.roundToInt\(\)/);
  assert.match(service, /WindowManager\.LayoutParams\(windowPx, windowPx, WindowManager\.LayoutParams\.TYPE_ACCESSIBILITY_OVERLAY/);
  assert.match(service, /private fun showBall\([^)]*\) \{[\s\S]*?FLAG_NOT_TOUCHABLE/);
  // The touch box, the inset and the long pulls are the ones chosen in App settings, read when the window is placed and at each touch.
  assert.match(service, /LinePlace\.box\(edge, y, area\(\), density, line\.inset\.toFloat\(\), settings\.size\(BallSize\.LINE_WIDTH\)\.toFloat\(\), settings\.size\(BallSize\.LINE_HEIGHT\)\.toFloat\(\)\)/);
  assert.match(service, /LinePlan\.of\(assignment, x, y, screen\(\), density, line\.pullDistances, lineEdge, fan = settings\.fanOnLongPress\)/);
  assert.match(service, /LongLine\.at\(way, line\.pullDistances\.of\(way\), x, y, screen\(\), density\)/);
  assert.match(service, /if \(view != null && !busy\(\)\) placeLine\(animate = false\)/);
  // A touch on the line is the line's pull; the points stay the raw screen ones, so a window change does not offset a gesture.
  assert.match(service, /touch\.down\(event\.rawX, event\.rawY, t, now\)/);
  const onTouch = /private fun onTouch\(event: MotionEvent\) \{[\s\S]*?\n    \}\n/.exec(service);
  assert.ok(onTouch, 'onTouch is there');
  assert.doesNotMatch(onTouch[0], /event\.x\b|event\.y\b|getX\(|getY\(/, 'every point is a raw screen point, so a window change does not offset a gesture');
  // The lens is a window of its own that takes no touch; the haptics are the rules' and no other.
  assert.match(service, /private fun startPull\(\) \{[\s\S]*?FLAG_NOT_TOUCHABLE[\s\S]*?TYPE_ACCESSIBILITY_OVERLAY/);
  assert.match(service, /is LineEvent\.StageChanged -> \{\s+haptic\(event\.haptic\)/);
  assert.match(service, /LineWire\.spec\(lineEdge, region, event\.stage/);
  assert.match(service, /private fun ballFor\(x: Float, y: Float\)/);
  // The animation of the ball coming out is the service's (BallView has none) and waits for nothing when the system's animations are off.
  assert.match(service, /if \(!ValueAnimator\.areAnimatorsEnabled\(\)\) return/);
  // Place the line: dropped at its edge and height, stored as the line's home; the hand-over from the fan keeps the edge for a while.
  assert.match(service, /line\.home = LinePlace\.dropped\(shown, y, area\(\), placePx, keyboardTop, KEYBOARD_MARGIN_DP \* density\)/);
  assert.match(service, /PlaceHandover\(lastRawX, lastRawY, lineEdge, PlaceHandover\.RELEASE_DP \* density\)/);
  // The migration of a free ball is told once, in the service's own way of telling.
  assert.match(service, /if \(!line\.migrationNoticeDue\) return\s+line\.clearMigrationNotice\(\)\s+handler\.postDelayed\(\{ shots\.tell\(R\.string\.line_migrated\) \}/);
  // The keyboard: the line moves up only when it would cover its box, with a glide.
  assert.match(service, /LinePlace\.centreY\(home, area\(\), placePx, boxHeightPx, keyboardTop, KEYBOARD_MARGIN_DP \* density\)/);
  // The Back gesture: the line's box is kept out of it, on Android 10 and later, a few dp tall.
  assert.match(service, /if \(Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.Q\) return\s+bar\.systemGestureExclusionRects = /);
  assert.match(service, /TYPE_ACCESSIBILITY_OVERLAY/);
  assert.match(service, /FLAG_NOT_TOUCH_MODAL/);
  // The sentence for a ROM that ignores the exclusion is in the settings text, and the design document records it under "Limits".
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  assert.match(strings, /If pulling it goes Back by itself, turn off the back gesture on that side in the system settings, or move the line away from the edge with \\"Line inset\\" below\./);
  const doc = read(path.join(ROOT, 'docs', 'design', 'android-floating-ball.md'));
  assert.match(doc, /honours it for a `TYPE_ACCESSIBILITY_OVERLAY` window/, 'the document says what the AOSP source shows');
  assert.match(doc, /### Limits[\s\S]*setSystemGestureExclusionRects[\s\S]*may ignore it/);
});

test('the VPN: the pinned official core, its notice, the fd launcher, the service and its walls', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  assert.match(manifest, /<service\s+android:name="\.MihomoVpnService"\s+android:exported="true"\s+android:foregroundServiceType="systemExempted"\s+android:permission="android\.permission\.BIND_VPN_SERVICE">\s*<intent-filter>\s*<action android:name="android\.net\.VpnService" \/>/);
  assert.match(manifest, /android:name="\.VpnTile"[\s\S]*?android:permission="android\.permission\.BIND_QUICK_SETTINGS_TILE"[\s\S]*?android\.service\.quicksettings\.action\.QS_TILE/);
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SYSTEM_EXEMPTED" />'));
  // The subscription's address is edited only in the app (Settings › VPN): it is never logged, never kept on the phone, and masked in the edit form until the eye button.
  for (const file of ['VpnActivity.kt', 'VpnSync.kt', 'SubscriptionDialog.kt', path.join('core', 'Subscription.kt'), path.join('core', 'Subscriptions.kt')]) {
    const code = read(path.join(KOTLIN, file)).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
    assert.doesNotMatch(code, /\bLog\.|println|printStackTrace/, `${file} logs`);
  }
  assert.doesNotMatch(read(path.join(KOTLIN, 'VpnStore.kt')).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n'), /subscriptionUrl|subscription_url|\.url\b|https?:/i, 'the phone keeps no subscription address (only ids and group choices)');
  assert.match(read(path.join(KOTLIN, 'SubscriptionDialog.kt')), /END_ICON_PASSWORD_TOGGLE/);
  for (const activity of ['VpnActivity', 'AppsActivity', 'OpenSourceActivity', 'CaptureActivity', 'CaptureRecordActivity', 'SettingsActivity', 'SkipAdsActivity', 'FloatBallActivity', 'NotificationsActivity', 'AccountActivity', 'AboutActivity']) assert.match(manifest, new RegExp(`<activity\\s+android:name="\\.${activity}"\\s+android:exported="false"`));
  // The core is built from its source in apps/android/core (GPL-3.0, its own LICENSE and NOTICE); the program and the licence text are build outputs, never committed.
  for (const file of ['LICENSE', 'NOTICE', 'core.json', 'go.mod', 'go.sum', 'main.go']) assert.ok(fs.existsSync(path.join(FOLDER, 'core', file)), `apps/android/core lacks ${file}`);
  const tracked = spawnSync('git', ['ls-files', 'apps/android'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n');
  assert.deepEqual(tracked.filter(name => /jniLibs|assets\/licenses|libtagentcore|libmihomo|\.cache|\.so$/.test(name)), [], 'the core and the licence text are built, not committed');
  const ignore = read(path.join(FOLDER, '.gitignore')).split('\n');
  for (const entry of ['app/src/main/jniLibs/', 'app/src/main/assets/licenses/', '.cache/', '.cxx/']) assert.ok(ignore.includes(entry), `.gitignore lacks ${entry}`);
  const gradle = read(path.join(FOLDER, 'app', 'build.gradle.kts'));
  assert.match(gradle, /jniLibs\.useLegacyPackaging = true/);
  assert.match(gradle, /abiFilters \+= setOf\("arm64-v8a", "x86_64"\)/);
  assert.match(gradle, /ndkVersion = "27\.2\.12479018"/);
  assert.match(gradle, /tasks\.named\("preBuild"\) \{ dependsOn\(buildCore\) \}/);
  assert.match(gradle, /jniLibs\.keepDebugSymbols \+= "\*\*\/libtagentcore\.so"/);
  assert.match(gradle, /org\.snakeyaml:snakeyaml-engine/);
  // The launcher: the JNI names are those of NativeLauncher.kt, and its one job is to keep the tun descriptor open for the child.
  const c = read(path.join(MAIN, 'cpp', 'launcher.c'));
  const kotlin = read(path.join(KOTLIN, 'NativeLauncher.kt'));
  for (const name of ['start', 'poll', 'waitFor', 'stop']) {
    assert.ok(c.includes(`Java_local_tagent_android_NativeLauncher_${name}(`), `launcher.c lacks ${name}`);
    assert.ok(new RegExp(`@JvmStatic external fun ${name}\\(`).test(kotlin), `NativeLauncher.kt lacks ${name}`);
  }
  for (const part of ['fork()', 'execv(', 'fcntl(tun_fd, F_SETFD, 0)', 'SIGTERM', 'SIGKILL', 'waitpid', 'O_CLOEXEC']) assert.ok(c.includes(part), `launcher.c lacks ${part}`);
  assert.doesNotMatch(c, /\b(socket|connect|system|popen)\(/, 'the launcher does no network and runs no shell');
  assert.match(read(path.join(MAIN, 'cpp', 'CMakeLists.txt')), /add_library\(tagentlauncher SHARED launcher\.c\)/);
  assert.match(kotlin, /System\.loadLibrary\("tagentlauncher"\)/);
  // The service sets up the tunnel as designed: the apps of the choice (T-Agent itself like any other), the addresses of the config, no mixing of allowed and
  // disallowed, and the protect socket that keeps the core's own sockets out of the tunnel.
  const service = read(path.join(KOTLIN, 'MihomoVpnService.kt'));
  for (const part of ['setSession("T-Agent VPN")', 'addAddress("172.19.0.1", 30)', 'addAddress("fdfe:dcba:9876::1", 126)', 'addRoute("0.0.0.0", 0)', 'addRoute("::", 0)', 'addDnsServer(VpnConfig.DNS_ADDRESS)',
    'setMtu(VpnConfig.MTU)', 'VpnApps.scope(store.apps)', 'VpnApps.captureScope(store.apps,', 'ProtectServer(this, protectPath)', '"-protect", protectPath.absolutePath', 'protectServer?.corePid = started', 'R.string.vpn_error_protect', 'addAllowedApplication', 'addDisallowedApplication', 'NameNotFoundException', 'FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED', 'onRevoke', 'CONTROLLER_WAIT_MS = 10_000L']) {
    assert.ok(service.includes(part), `MihomoVpnService.kt lacks ${part}`);
  }
  // The core is watched by one blocking wait for its end, not a poll every second ("The service" in docs/design/android-vpn.md).
  assert.match(service, /NativeLauncher\.waitFor\(/);
  assert.equal(service.split('NativeLauncher.poll(').length, 2, 'poll only in the start-up wait for the controller');
  const vpnConfig = read(path.join(CORE, 'VpnConfig.kt'));
  // TCP keep-alive off (as mihomo does on Android builds) and a quiet log unless the person turns the detailed log on.
  assert.match(vpnConfig, /root\["disable-keep-alive"\] = true/);
  assert.match(vpnConfig, /QUIET_LOG_LEVEL = "warning"/);
  assert.ok(vpnConfig.includes('TUN_ADDRESS_V4 = "172.19.0.1/30"') && vpnConfig.includes('TUN_ADDRESS_V6 = "fdfe:dcba:9876::1/126"') && vpnConfig.includes('DNS_ADDRESS = "172.19.0.2"'));
  // The secret and the port of the controller exist in memory only; nothing writes them to a file or a preference.
  for (const file of ['VpnStore.kt', 'VpnSync.kt', 'VpnActivity.kt']) assert.doesNotMatch(read(path.join(KOTLIN, file)).split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n'), /VpnRuntime\.secret/, `${file} reads the controller secret`);
  // The engine's calls use the login cookie of the web view. The apps screen lists T-Agent itself like any other app, and no rule drops the own package.
  assert.match(read(path.join(KOTLIN, 'VpnSync.kt')), /CookieManager\.getInstance\(\)\.getCookie\(base\)/);
  assert.doesNotMatch(read(path.join(KOTLIN, 'AppsActivity.kt')), /app\.packageName == packageName/);
  assert.doesNotMatch(read(path.join(CORE, 'VpnApps.kt')), /\bown\b\s*[:)]/, 'VpnApps.kt has no own-package parameter');
  // The picker's overflow menu pastes and copies the app list in the fork's format; a paste asks first and goes the way of a change by hand.
  const picker = read(path.join(KOTLIN, 'AppsActivity.kt'));
  for (const part of ['toolbar.inflateMenu(R.menu.apps)', 'AppListTransfer.decode(', 'AppListTransfer.encode(selection)', 'R.string.vpn_apps_replace_title', 'change(next)']) assert.ok(picker.includes(part), `AppsActivity.kt lacks ${part}`);
  const pickerMenu = read(path.join(MAIN, 'res', 'menu', 'apps.xml'));
  for (const id of ['apps_paste', 'apps_copy']) assert.match(pickerMenu, new RegExp(`android:id="@\\+id/${id}"[\\s\\S]*?app:showAsAction="never"`));
  // The protect server answers only the core and the private network's helper beside it (the app's UID and their pids), takes the descriptor from the bytes it reads, and answers one byte; the core installs its
  // hook before it reads the config (a first start may download the geo databases while parsing).
  const protectServer = read(path.join(KOTLIN, 'ProtectServer.kt'));
  for (const part of ['peerCredentials', 'CoreProtect.accepts(peer.uid, Process.myUid(), peer.pid, corePid, helperPid)', 'ancillaryFileDescriptors', 'service.protect(', 'Os.close(fd)', 'Namespace.FILESYSTEM']) {
    assert.ok(protectServer.includes(part), `ProtectServer.kt lacks ${part}`);
  }
  const coreMain = read(path.join(ROOT, 'apps', 'android', 'core', 'main.go'));
  assert.ok(coreMain.indexOf('protect.Install(*protectPath,') > 0 && coreMain.indexOf('protect.Install(*protectPath,') < coreMain.indexOf('err := run('), 'main.go installs the protect hook before run');
  const protectGo = read(path.join(ROOT, 'apps', 'android', 'core', 'protect', 'protect.go'));
  assert.match(protectGo, /dialer\.DefaultSocketHook = client\.Control/);
  // T-Agent outside on this phone: the core ends with its own exit code when protected connections get no answer while the app is inside (-self-inside),
  // the app's code is the same, and the service starts again with T-Agent outside once, remembered per phone and version, with the line on the screen.
  assert.match(coreMain, /flag\.Bool\("self-inside"/);
  assert.match(coreMain, /os\.Exit\(protect\.ExitCode\)/);
  const exitGo = protectGo.match(/const ExitCode = (\d+)/);
  const exitKt = read(path.join(CORE, 'CoreProtect.kt')).match(/const val EXIT_NOT_OUTSIDE = (\d+)/);
  assert.ok(exitGo && exitKt && exitGo[1] === exitKt[1], 'the core and the app agree on the exit code');
  for (const part of ['if (selfInside) args += "-self-inside"', 'SelfRoute.fallBack(selfInside, code, "")', 'SelfRoute.fallBack(selfInside, null, logSince(store, logStart))', 'store.selfOutsideVersion = BuildConfig.VERSION_CODE.toLong()', 'SelfRoute.outside(chosen, packageName)', 'LogTail.appLine(']) {
    assert.ok(service.includes(part), `MihomoVpnService.kt lacks ${part}`);
  }
  for (const part of ['log("info", "protect: first socket of the core protected', 'CoreProtect.refusal(', 'VpnService.protect returned false', 'client.outputStream.write(CoreProtect.FAILED)']) {
    assert.ok(protectServer.includes(part), `ProtectServer.kt lacks ${part}`);
  }
  assert.match(read(path.join(KOTLIN, 'VpnStore.kt')), /Per phone on purpose/);
  assert.match(read(path.join(KOTLIN, 'VpnActivity.kt')), /R\.string\.vpn_self_try_again/);
  // The notice screen shows the pinned version's licence text and source addresses.
  const notice = read(path.join(KOTLIN, 'OpenSourceActivity.kt'));
  for (const part of ['licenses/tagent-core.json', 'licenses/tagent-core-GPL-3.0.txt', 'source_url', 'mihomo_source_url', 'mihomo_source_archive_url']) assert.ok(notice.includes(part), `OpenSourceActivity.kt lacks ${part}`);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  for (const text of ['T-Agent connects directly on this phone: the VPN could not take its own connections out of the tunnel.', 'T-Agent itself goes through the VPN', 'T-Agent itself connects directly (it is not among the apps the VPN carries).', 'Every app goes through the VPN, T-Agent itself included.', 'Open source notices', 'GNU General Public License, version 3', 'Show system apps', 'Only selected apps', 'All apps except selected']) {
    assert.ok(strings.includes(text), `strings.xml lacks ${text}`);
  }
  // Material Design 2 widgets only.
  for (const layout of ['item_vpn_mode.xml', 'activity_apps.xml', 'item_app.xml']) assert.doesNotMatch(read(path.join(MAIN, 'res', 'layout', layout)), /material3|com\.google\.android\.material\.(chip|slider)/i);
});

test('events of the engine: the app knows the same topics as the engine, asks for them, runs each with the fetch of its screen, and adds no timer', () => {
  // The topic lists of both sides are the same, in both directions.
  const { TOPICS } = require('../services/engine-events');
  const core = read(path.join(CORE, 'EngineEvents.kt'));
  const table = core.slice(core.indexOf('val ACTIONS'), core.indexOf(')', core.indexOf('linkedMapOf(')));
  const appTopics = [...table.matchAll(/"([a-z0-9-]+)" to EventAction\./g)].map(match => match[1]);
  assert.deepEqual(appTopics.slice().sort(), Object.keys(TOPICS).sort(), 'core/EngineEvents.kt ACTIONS and services/engine-events.js TOPICS name the same topics');
  // The poll asks for events; the answer's events are run through the one table.
  assert.match(read(path.join(CORE, 'Notices.kt')), /wait=\$waitSeconds&events=1/);
  const service = read(path.join(KOTLIN, 'NotificationService.kt'));
  assert.match(service, /EngineEvents\.fresh\(saved, answer\.events\)/);
  assert.match(service, /EngineEventRunner\.handle\(this, base, events\)/);
  // Each topic runs the fetch its screen runs, with the address of the live connection; the rules are fetched now, the update checked now.
  const runner = read(path.join(KOTLIN, 'EngineEventRunner.kt'));
  for (const text of ['VpnSync.fetchProfile(app, base)', 'VpnSync.fetchApps(app, base)', 'SkipRulesSync.fetch(app, base, force = true)', 'updater.check(base, force = true)',
    'PowerCounters.engineEvent(event.topic)', 'VpnApply.onNewData(VpnRuntime.running, screenOn(app), what)', 'MihomoVpnService.reload(app)', 'VpnApply.onReloadFailed(VpnRuntime.running, screenOn(app))', 'PowerCounters.onScreenOff']) {
    assert.ok(runner.includes(text), `EngineEventRunner.kt lacks ${text}`);
  }
  assert.doesNotMatch(runner, /refresh = true|fetchProfile\(app, base, true/, 'no forced refresh of the subscription: the engine just did it');
  // Nothing here runs on a timer: the screen's going off is the broadcast PowerCounters receives, the update's install is the existing minute in the background.
  for (const word of ['postDelayed', 'Timer', 'scheduleAtFixedRate', 'Thread.sleep', 'AlarmManager', 'WorkManager']) {
    assert.ok(!runner.includes(word), `EngineEventRunner.kt uses ${word}`);
  }
  const updater = read(path.join(KOTLIN, 'Updater.kt'));
  assert.match(updater, /fun installWhenAway\(\) \{\s+if \(pageInFront \|\| ready == null \|\| !autoInstall\) return/);
  assert.match(updater, /postDelayed\(installWhileAway, AppUpdate\.INSTALL_DELAY_MS\)/);
  assert.match(read(path.join(KOTLIN, 'MainActivity.kt')), /updater\.pageShown\(true\)[\s\S]*updater\.pageShown\(false\)/);
  // A running VPN takes a change at its next start: every start clears what waits; the VPN screen offers Apply now.
  assert.match(read(path.join(KOTLIN, 'MihomoVpnService.kt')), /VpnRuntime\.setPendingApply\(null\)\s+VpnRuntime\.set\(VpnRuntime\.Status\.STARTING\)/);
  assert.match(read(path.join(KOTLIN, 'VpnActivity.kt')), /VpnApplier\.applyNow\(this\)/);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  for (const text of ['>A new profile is ready<', '>The app list changed<', '>Apply now<']) assert.ok(strings.includes(text), `strings.xml lacks ${text}`);
  // The Battery section counts the events per topic.
  assert.match(read(path.join(CORE, 'PowerReport.kt')), /Engine events: /);
});

test('the VPN comes back after a restart, an update and the end of its process while the person wants it on', () => {
  // The receiver hands both broadcasts to the VPN as well as to the notifications, and returns at once.
  const receiver = read(path.join(KOTLIN, 'BootReceiver.kt'));
  assert.match(receiver, /Intent\.ACTION_BOOT_COMPLETED -> VpnRestore\.Reason\.BOOT/);
  assert.match(receiver, /Intent\.ACTION_MY_PACKAGE_REPLACED -> VpnRestore\.Reason\.UPDATE/);
  // The private network decides before the VPN (docs/design/private-network.md).
  assert.match(receiver, /NotificationService\.sync\(context\)[\s\S]{0,250}MeshRestorer\.restore\(context, [^\n]+\)\s+VpnRestorer\.restore\(context, reason\)/);
  // The wish: the person's stop and Android's revoke clear it, a stop with an error does not touch it.
  const service = read(path.join(KOTLIN, 'MihomoVpnService.kt'));
  assert.match(service, /ACTION_STOP -> \{\s+store\.wantedOn = VpnRestore\.next\(store\.wantedOn, VpnRestore\.Event\.TURNED_OFF\)/);
  assert.match(service, /override fun onRevoke\(\) \{[\s\S]{0,300}VpnRestore\.Event\.REVOKED/);
  for (const name of ['fail', 'stopAll']) {
    const body = service.slice(service.indexOf(`private fun ${name}(`), service.indexOf('\n    }\n', service.indexOf(`private fun ${name}(`)));
    assert.ok(body.length > 0, `MihomoVpnService.kt lacks ${name}`);
    assert.doesNotMatch(body, /wantedOn/, `${name} changes the wish`);
  }
  // Sticky only while wanted; Android's restart (a null intent) is a restore with the same rules and a limit.
  assert.match(service, /return if \(VpnRestore\.sticky\(store\.wantedOn\)\) START_STICKY else START_NOT_STICKY/);
  assert.match(service, /if \(intent == null\) VpnRestore\.Reason\.RESTART/);
  assert.match(service, /VpnRestore\.allowRestart\(store\.restartTimes, now\)/);
  assert.match(service, /VpnRestore\.startNeeded\(pid > 0, VpnRuntime\.running\)/);
  // A refused foreground start falls back to the notification instead of crashing.
  assert.match(service, /catch \(e: IllegalStateException\)/);
  assert.match(service, /if \(restore != null\) VpnRestorer\.ask\(this, VpnRestore\.Missing\.REFUSED\)/);
  const restorer = read(path.join(KOTLIN, 'VpnRestorer.kt'));
  assert.match(restorer, /VpnRestore\.Action\.START -> if \(!MihomoVpnService\.start\(app, reason\)\) ask\(app, VpnRestore\.Missing\.REFUSED\)/);
  assert.match(restorer, /VpnService\.prepare\(context\) == null/);
  // The network wait is one callback for one wait, with a time limit, not a timer that polls.
  assert.match(restorer, /registerNetworkCallback\(request, callback\)/);
  assert.match(restorer, /unregisterNetworkCallback\(callback\)/);
  assert.match(restorer, /VpnRestore\.NETWORK_WAIT_MS/);
  assert.doesNotMatch(restorer, /scheduleAtFixedRate|Timer\(\)/);
  // The wish is a preference of this phone, with its reason.
  assert.match(read(path.join(KOTLIN, 'VpnStore.kt')), /Per phone on purpose, not shared: it describes this phone's VPN/);
  // The notification opens the VPN screen, which starts it; the screen says that it comes back.
  const notifier = read(path.join(KOTLIN, 'Notifier.kt'));
  assert.match(notifier, /Notices\.ID_VPN_RESTORE,\s+Intent\(context, VpnActivity::class\.java\)[^\n]*VpnActivity\.EXTRA_START, true/);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  for (const text of ['>Tap to turn the VPN back on<', '>Comes back after a restart and after an update.<', 'allow Autostart for T-Agent, or the system will not start it after a restart']) {
    assert.ok(strings.includes(text), `strings.xml lacks ${text}`);
  }
});

test('T-Music: a local player with a media session, its own launcher icon, no storage-wide access and no network', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  // Reading the music: READ_MEDIA_AUDIO, and the storage permission only before Android 13. Never all files.
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />'));
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />'));
  assert.doesNotMatch(manifest, /android\.permission\.MANAGE_EXTERNAL_STORAGE/);
  // The playback: a foreground service of the type mediaPlayback with its permission, found by the system through the session service's action.
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />'));
  assert.match(manifest, /<service\s+android:name="\.MusicService"\s+android:exported="true"\s+android:foregroundServiceType="mediaPlayback">\s*<intent-filter>\s*<action android:name="androidx\.media3\.session\.MediaSessionService" \/>/);
  assert.match(manifest, /<receiver\s+android:name="androidx\.media3\.session\.MediaButtonReceiver"\s+android:exported="true">\s*<intent-filter>\s*<action android:name="android\.intent\.action\.MEDIA_BUTTON" \/>/);
  // Its own launcher icon: an alias of the music screen, on by default, in a task of its own; a shortcut on the main icon.
  assert.match(manifest, /<activity-alias\s+android:name="\.TMusic"\s+android:enabled="true"\s+android:exported="true"\s+android:icon="@mipmap\/ic_music"\s+android:label="@string\/music_app_name"[\s\S]*?android:targetActivity="\.MusicActivity">\s*<intent-filter>\s*<action android:name="android\.intent\.action\.MAIN" \/>\s*<category android:name="android\.intent\.category\.LAUNCHER" \/>/);
  for (const activity of ['MusicActivity', 'MusicSongsActivity', 'NowPlayingActivity', 'MusicSettingsActivity']) {
    assert.match(manifest, new RegExp(`<activity\\s+android:name="\\.${activity}"\\s+android:exported="false"\\s+android:taskAffinity="local\\.tagent\\.android\\.music"`));
  }
  assert.match(manifest, /android:name="android\.app\.shortcuts"\s+android:resource="@xml\/shortcuts"/);
  assert.match(read(path.join(MAIN, 'res', 'xml', 'shortcuts.xml')), /android:targetClass="local\.tagent\.android\.MusicActivity"/);
  assert.match(read(path.join(MAIN, 'res', 'mipmap', 'ic_music.xml')), /<adaptive-icon[\s\S]*<monochrome/);
  assert.match(read(path.join(KOTLIN, 'MusicSettingsActivity.kt')), /const val LAUNCHER_ALIAS = "local\.tagent\.android\.TMusic"[\s\S]*PackageManager\.DONT_KILL_APP/);
  // The playback library: Media3's player and session only, at the version that fits compileSdk 35 and Kotlin 2.0; R8 strips what is not used.
  const gradle = read(path.join(FOLDER, 'app', 'build.gradle.kts'));
  assert.deepEqual(gradle.match(/androidx\.media3:[a-z0-9-]+:[0-9.]+/g), ['androidx.media3:media3-exoplayer:1.9.4', 'androidx.media3:media3-session:1.9.4']);
  assert.match(gradle, /isMinifyEnabled = true/);
  // No network, no engine, no login in any of its files: the player reads content:// addresses of MediaStore only.
  const musicFiles = [...UI_FILES, ...CORE_FILES].filter(file => /^(Music|NowPlaying|Lyrics|EmbeddedLyrics)/.test(path.basename(file)));
  assert.ok(musicFiles.length >= 18, `only ${musicFiles.length} music files`);
  for (const file of musicFiles) {
    const code = read(file);
    assert.doesNotMatch(code, /HttpCall|HttpURLConnection|java\.net\.|okhttp|CookieManager|WebView|engineCall|engineBase|DefaultHttpDataSource|DefaultDataSource|tagentApp/, `${path.basename(file)} reaches the network or the engine`);
  }
  const service = read(path.join(KOTLIN, 'MusicService.kt'));
  assert.match(service, /ProgressiveMediaSource\.Factory\(\{ ContentDataSource\(context\) \}, extractors\)/);
  assert.match(service, /setNotificationId\(Notices\.ID_MUSIC\)/);
  assert.match(service, /setHandleAudioBecomingNoisy\(true\)/);
  assert.match(service, /setAudioAttributes\(attributes, \/\* handleAudioFocus= \*\/ true\)/);
  // Nothing runs while nothing plays: no timer; the service stops itself some time after a pause.
  for (const name of ['MusicService.kt', 'MusicPlayback.kt', 'MusicLibrarySource.kt']) {
    assert.doesNotMatch(read(path.join(KOTLIN, name)), /scheduleAtFixedRate|Timer\(\)|WorkManager|AlarmManager/, `${name} has a timer`);
  }
  assert.match(service, /pauseAllPlayersAndStopSelf\(\)/);
  // Music that was on when the process ended comes back after an update and on the next opening, never after a start of the phone.
  assert.match(read(path.join(KOTLIN, 'BootReceiver.kt')), /if \(reason == VpnRestore\.Reason\.UPDATE\) \{\s+val pending = goAsync\(\)\s+MusicResume\.check\(context, foreground = true\)/);
  for (const name of ['MainActivity.kt', 'MusicScreen.kt']) assert.match(read(path.join(KOTLIN, name)), /MusicResume\.check\(this\)/, `${name} does not resume`);
  assert.match(read(path.join(KOTLIN, 'Updater.kt')), /MusicService\.saveBeforeInstall\(\)\s+session\.commit\(/);
  // The playlists and the settings are of this phone, with the reason.
  assert.match(read(path.join(KOTLIN, 'MusicPlaylistStore.kt')), /Per device on purpose/);
  assert.match(read(path.join(CORE, 'MusicSettings.kt')), /Per device on purpose/);
  // App settings opens T-Music behind its own lock (the person passed the main screen's lock); the music screens ask for it otherwise.
  assert.match(read(path.join(KOTLIN, 'SettingsActivity.kt')), /MusicLock\.markUnlocked\(\)\s+startActivity\(Intent\(this, MusicActivity::class\.java\)\)/);
  assert.match(read(path.join(KOTLIN, 'MusicScreen.kt')), /AppLock\.authenticate\(/);
  const strings = read(path.join(MAIN, 'res', 'values', 'strings_music.xml'));
  for (const text of ['>Allow access to music<', '>There is no music on this phone.<', '>Show short audio<', '>Lyrics files (.lrc)<', '>Export playlists<', '>Import playlists<',
    '>Show T-Music on the home screen<', '>Favourites<', '>No lyrics<', '>Not allowed yet<', '>Playing: %1$s<']) {
    assert.ok(strings.includes(text), `strings_music.xml lacks ${text}`);
  }
  for (const name of ['MusicLibraryTest.kt', 'MusicQueueTest.kt', 'MusicPlaylistsTest.kt', 'LyricsTest.kt', 'EmbeddedLyricsTest.kt']) {
    assert.ok(TEST_FILES.map(file => path.basename(file)).includes(name), `${name} is missing`);
  }
});

test('the floating ball\'s long-press fan: a window that takes no touch, the same touch stream, the keyboard through the accessibility service, no literals, the settings', () => {
  const strip = text => text.split('\n').filter(line => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  const service = strip(read(path.join(KOTLIN, 'FloatBallService.kt')));
  const view = strip(read(path.join(KOTLIN, 'FanView.kt')));
  const geometry = read(path.join(CORE, 'FanGeometry.kt'));
  // The numbers of the prototype pr-j3kqiv6mny, measured on the reference picture, in dp.
  for (const [name, value] of [['BUTTON_DP', '36f'], ['HOVER_DP', '48f'], ['ARC1_DP', '74.75f'], ['ARC_STEP_DP', '45.7f'], ['CHORD_DP', '45.1f'], ['COLUMN_X_DP', '33f'], ['COLUMN_STEP_DP', '46.2f'], ['MARGIN_DP', '8f']]) {
    assert.match(geometry, new RegExp(`const val ${name} = ${value}`), `FanRules.${name}`);
  }
  assert.match(geometry, /const val STAY_MS = 300L/);
  // The fan is drawn in a full-screen window that takes no touch and no focus, as an accessibility overlay (no SYSTEM_ALERT_WINDOW); the ball's window keeps the touch.
  assert.match(service, /private fun openFan\(\) \{[\s\S]*?FLAG_NOT_FOCUSABLE or WindowManager\.LayoutParams\.FLAG_NOT_TOUCHABLE[\s\S]*?TYPE_ACCESSIBILITY_OVERLAY/);
  assert.match(service, /private fun closeFan\(fade: Boolean\) \{\s+Choreographer\.getInstance\(\)\.removeFrameCallback\(fanFrame\)/);
  assert.match(service, /is LineEvent\.FanOpen -> openFan\(\)/);
  assert.match(service, /fan = settings\.fanOnLongPress/);
  // A window with no touch is hidden from TalkBack; no bitmap, only vectors; the view has no touch handler.
  assert.match(view, /IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS/);
  assert.doesNotMatch(view, /Bitmap|BitmapFactory|ImageDecoder|onTouchEvent|setOnTouchListener/);
  // The fan's closing and the service's end leave no window behind.
  assert.match(service, /private fun shutDown\(\) \{\s+closeFan\(fade = false\)/);
  assert.match(service, /private fun removeLine\(\) \{\s+stopStatus\(\)\s+closeFan\(fade = false\)/);
  // The keyboard button uses the accessibility service's soft keyboard controller and puts the mode back when the service stops.
  assert.match(service, /controller\?\.setShowMode\(if \(hide\) SHOW_MODE_HIDDEN else SHOW_MODE_AUTO\)/);
  assert.match(service, /private fun restoreKeyboard\(\) \{\s+if \(!keyboardHiddenByBall\) return/);
  // Hide the line is the "Show the ball" switch turned off, told through the screenshot's Toast path (the service itself has no Toast).
  assert.match(service, /settings\.show = false\s+refresh\(\)\s+shots\.tell\(R\.string\.fan_line_hidden\)/);
  // Every action of the fan goes through the same gate as a gesture's.
  assert.match(service, /else -> button\.action\?\.let \{ run\(it\) \}/);
  // Texts: English and Chinese with the same names; Kotlin has no user-facing literal for them.
  const en = read(path.join(MAIN, 'res', 'values', 'strings.xml'));
  const zh = read(path.join(MAIN, 'res', 'values-zh', 'strings.xml'));
  for (const name of ['settings_float_ball_fan', 'settings_float_ball_fan_detail', 'settings_float_ball_fan_hints', 'settings_float_ball_fan_hints_detail', 'gesture_show_all_actions',
    'fan_ball_settings', 'fan_keyboard_show', 'fan_keyboard_hide', 'fan_stay_to_start', 'fan_keyboard_failed']) {
    assert.ok(en.includes(`name="${name}"`), `strings.xml lacks ${name}`);
    assert.ok(zh.includes(`name="${name}"`), `values-zh/strings.xml lacks ${name}`);
  }
  // The line's own texts are in their own files (the fan's Hide and Place the line, the migration notice).
  const lineEn = read(path.join(MAIN, 'res', 'values', 'strings_line.xml'));
  const lineZh = read(path.join(MAIN, 'res', 'values-zh', 'strings_line.xml'));
  for (const name of ['fan_hide_line', 'fan_place_line', 'fan_stay_to_place_line', 'fan_line_hidden', 'line_migrated']) {
    assert.ok(lineEn.includes(`name="${name}"`), `strings_line.xml lacks ${name}`);
    assert.ok(lineZh.includes(`name="${name}"`), `values-zh/strings_line.xml lacks ${name}`);
  }
  for (const icon of ['ic_fan_select', 'ic_fan_hide', 'ic_fan_place', 'ic_fan_settings', 'ic_fan_keyboard']) {
    const xml = read(path.join(MAIN, 'res', 'drawable', `${icon}.xml`));
    assert.match(xml, /android:viewportWidth="24"/);
    assert.match(xml, /android:strokeWidth="1\.5"/);
  }
  for (const group of ['fan_system', 'fan_capture', 'fan_device', 'fan_app', 'fan_ball']) assert.match(read(path.join(MAIN, 'res', 'values', 'colors.xml')), new RegExp(`<color name="${group}">`));
  // The two switches are on by default and kept per device with the ball's other settings.
  const rules = read(path.join(CORE, 'FloatBall.kt'));
  assert.match(rules, /const val KEY_FAN = "tagent\.floatball\.fan"/);
  assert.match(rules, /const val KEY_FAN_HINTS = "tagent\.floatball\.fanHints"/);
  assert.match(rules, /get\(\) = store\.getBoolean\(KEY_FAN, true\)/);
  assert.match(rules, /get\(\) = store\.getBoolean\(KEY_FAN_HINTS, true\)/);
  const screen = read(path.join(KOTLIN, 'FloatBallActivity.kt'));
  assert.match(screen, /R\.string\.settings_float_ball_fan\b/);
  assert.match(screen, /R\.string\.settings_float_ball_fan_hints\b/);
  for (const file of ['FanGeometryTest.kt', 'FanContentTest.kt', 'FanTouchTest.kt']) assert.ok(TEST_FILES.map(f => path.basename(f)).includes(file), `${file} is missing`);
});

test('the phone\'s own voice for the page: the tagentSpeech listener, the engine query, no new permission, a lazy engine, audio focus, no spoken text in the log', () => {
  const manifest = read(path.join(MAIN, 'AndroidManifest.xml'));
  const code = manifest.replace(/<!--[\s\S]*?-->/g, '');
  // The engines are found through a package query (Android 11 and later), and nothing else was added for it: no permission, no service of ours.
  assert.match(code, /<queries>[\s\S]*<action android:name="android\.intent\.action\.TTS_SERVICE" \/>[\s\S]*<\/queries>/);
  assert.doesNotMatch(code, /QUERY_ALL_PACKAGES/);
  assert.equal([...code.matchAll(/<uses-permission/g)].length, 22, 'the phone\'s own voice needs no permission');
  // The listener is registered like the others: the same restricted origin rule, never addJavascriptInterface.
  const page = read(path.join(KOTLIN, 'WebPage.kt'));
  assert.doesNotMatch(page, /addJavascriptInterface/);
  assert.match(page, /addWebMessageListener\(webView, name, setOf\(rule\)\)/);
  assert.match(page, /is PageMessage\.Speech -> speech\(\)\.onCommand\(accepted\.command, reply\)/);
  assert.match(page, /speechBridge\?\.destroy\(\)/);
  assert.match(page, /speechBridge\?\.pageChanged\(\)/);
  const policy = read(path.join(CORE, 'UrlPolicy.kt'));
  assert.match(policy, /MESSAGE_SPEECH -> SpeechMessages\.parse\(body\)\?\.let \{ PageMessage\.Speech\(it\) \}/);
  // The engine is made lazily (at a question of the page, never at the app's start), is let go at the end and speaks on the media stream with ducking focus.
  const bridge = read(path.join(KOTLIN, 'SpeechBridge.kt'));
  assert.doesNotMatch(read(path.join(KOTLIN, 'TAgentApp.kt')) + read(path.join(KOTLIN, 'MainActivity.kt')), /SpeechBridge|TextToSpeech/);
  assert.match(bridge, /TextToSpeech\(context\)/);
  assert.match(bridge, /engine\?\.shutdown\(\)/);
  assert.match(bridge, /USAGE_MEDIA/);
  assert.match(bridge, /AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK/);
  assert.match(bridge, /abandonAudioFocusRequest/);
  assert.match(bridge, /com\.android\.settings\.TTS_SETTINGS/);
  assert.match(bridge, /Settings\.ACTION_SETTINGS/);
  assert.match(bridge, /const val TAG = "TAgentSpeech"/);
  // The log lines name the length of the text, never the text.
  const controller = read(path.join(CORE, 'SpeechController.kt'));
  assert.match(controller, /length=\$\{command\.text\.length\}/);
  assert.doesNotMatch(controller, /driver\.log\([^)]*\.text[^.l]/);
  // The README says what it is and names the new files.
  const readme = read(path.join(FOLDER, 'README.md'));
  for (const name of ['SpeechBridge.kt', 'core/SpeechMessages.kt', 'core/SpeechController.kt', 'SpeechMessagesTest.kt', 'SpeechControllerTest.kt']) assert.ok(readme.includes(name), `README.md does not name ${name}`);
});

test('no drawable XML uses a theme attribute as a child drawable', () => {
  // `android:drawable="?attr/..."` inside a selector, layer-list or inset is resolved without a theme: music_row_background crashed every T-Music row
  // in 2.276.0 (Resources$NotFoundException, "Failed to resolve attribute"). Use colours, or put the ripple on the view's foreground.
  const res = path.join(MAIN, 'res');
  for (const dir of fs.readdirSync(res).filter(name => name.startsWith('drawable'))) {
    for (const file of fs.readdirSync(path.join(res, dir)).filter(name => name.endsWith('.xml'))) {
      assert.doesNotMatch(read(path.join(res, dir, file)), /android:drawable\s*=\s*"\?/, `${dir}/${file} uses a theme attribute as a drawable (crashed T-Music rows in 2.276.0)`);
    }
  }
});

test('the Bluetooth battery reminder: its receiver, its notification tap, and a made-up device only in debug builds', () => {
  const monitor = read(path.join(KOTLIN, 'BluetoothBatteryMonitor.kt'));
  assert.match(monitor, /ContextCompat\.RECEIVER_EXPORTED/, 'the Bluetooth process is not the system user');
  assert.doesNotMatch(monitor + read(path.join(KOTLIN, 'BluetoothBatteryActivity.kt')), /\bLog\.|CrashRecord/, 'no device name or address is written anywhere');
  assert.match(read(path.join(KOTLIN, 'TAgentApp.kt')), /BluetoothBatteryMonitor\.sync\(this\)/);
  assert.match(read(path.join(KOTLIN, 'MainActivity.kt')), /ACTION_OPEN_BLUETOOTH_BATTERY -> openAppSettings\(SettingsItem\.BLUETOOTH_BATTERY, direct = true\)/);
  assert.match(read(path.join(MAIN, 'AndroidManifest.xml')), /<uses-permission android:name="android\.permission\.BLUETOOTH" android:maxSdkVersion="30" \/>/);
  assert.doesNotMatch(read(path.join(MAIN, 'AndroidManifest.xml')), /BluetoothBatteryDebugReceiver/, 'the release build has no made-up devices');
  assert.match(read(path.join(MAIN, '..', 'debug', 'AndroidManifest.xml')), /\.BluetoothBatteryDebugReceiver"\s+android:exported="true"\s+android:permission="android\.permission\.DUMP"/);
});

test('the page\'s timers (a process-wide switch): every destroyed activity destroys its page, and a page in front always resumes them', () => {
  const activity = read(path.join(KOTLIN, 'MainActivity.kt'));
  const page = read(path.join(KOTLIN, 'WebPage.kt'));
  const destroyed = activity.slice(activity.indexOf('override fun onDestroy()')).split('super.onDestroy()')[0];
  assert.match(destroyed, /^\s+page\.destroy\(\)$/m);
  for (const name of ['cameToFront', 'destroy']) {
    const body = page.match(new RegExp(`\\n    fun ${name}\\(\\) \\{\\n([\\s\\S]*?)\\n    \\}`))[1];
    assert.match(body, /main\.removeCallbacks\(pauseTimersLater\)/, `${name} drops the pending pause`);
    assert.match(body, /^ {8}webView\.resumeTimers\(\)$/m, `${name} resumes without a condition`);
  }
});
