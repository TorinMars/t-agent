// T-Agent Browser inside the T-Agent app ("The phone browser joins the app" in docs/design/app-merge.md): what must hold without Android, so CI checks it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BROWSER = path.join(ROOT, 'apps/android/browser');
const APP_MAIN = path.join(ROOT, 'apps/android/app/src/main');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out); else out.push(full);
  }
  return out;
}
// Comments may name what they are about.
const code = file => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|^\s*\/\/.*$/gm, '');
const sources = walk(path.join(BROWSER, 'src/main'));
const kotlin = sources.filter(file => file.endsWith('.kt'));
const manifest = code(path.join(BROWSER, 'src/main/AndroidManifest.xml'));

test('the browser is one activity in the process :browser with a task, launcher entry and icon of its own, off until turned on', () => {
  const components = manifest.match(/<(?:service|activity|activity-alias|receiver|provider)\b[\s\S]*?>/g) || [];
  assert.equal(components.length, 1);
  for (const part of ['android:name=".ui.BrowserActivity"', 'android:process=":browser"', 'android:taskAffinity="local.tagent.android.browser"',
    'android:enabled="false"', 'android:label="@string/browser_app_name"', 'android:icon="@mipmap/browser_ic_launcher"']) assert.ok(components[0].includes(part), part);
  assert.match(manifest, /android\.intent\.category\.LAUNCHER/);
  for (const scheme of ['http', 'https']) assert.ok(manifest.includes(`<data android:scheme="${scheme}" />`), scheme);
  const component = read('apps/android/browser/src/main/java/local/tagent/android/browser/BrowserComponent.kt');
  assert.match(component, /SDK_INT >= 29/, 'the browser role is Android 10');
});

test('the browser never reads the app’s sign-in: a data folder of its own and no code of the app', () => {
  const application = code(path.join(APP_MAIN, 'java/local/tagent/android/TAgentApp.kt'));
  assert.match(application, /ProcessRole\.isBrowser\([\s\S]{0,80}WebView\.setDataDirectorySuffix\("browser"\)/);
  const guard = application.indexOf('if (!mainProcess(this))', application.indexOf('override fun onCreate'));
  assert.ok(guard > 0 && application.indexOf('setDataDirectorySuffix', guard) > guard);
  // The module depends on no part of the app, and nothing in it names the main process's classes or a bridge into them.
  assert.doesNotMatch(read('apps/android/browser/build.gradle.kts'), /project\(/);
  for (const file of kotlin) {
    assert.doesNotMatch(code(file), /import local\.tagent\.android\.(?!browser\.)|addJavascriptInterface|addWebMessageListener|EngineStore/, path.basename(file));
  }
});

test('no DevTools socket for the main process: the browser never turns debugging on, the app only in debug builds', () => {
  const calls = [];
  for (const file of walk(path.join(ROOT, 'apps/android')).filter(f => f.endsWith('.kt') && /\/src\/main\//.test(f))) {
    for (const match of code(file).matchAll(/setWebContentsDebuggingEnabled\(([^)]*)\)/g)) calls.push([path.basename(file), match[1]]);
  }
  assert.deepEqual(calls, [['WebPage.kt', 'BuildConfig.DEBUG']]);
});

test('every resource of the browser is named browser_, so it cannot replace one of the app', () => {
  const problems = [];
  for (const file of walk(path.join(BROWSER, 'src/main/res'))) {
    const folder = path.basename(path.dirname(file));
    if (!folder.startsWith('values')) {
      if (!path.basename(file).startsWith('browser_')) problems.push(path.basename(file));
      continue;
    }
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/<(?:string|color|dimen|style|plurals|string-array|item)\s+name="([^"]+)"(?: type="id")?/g)) {
      // Items inside a style set attributes of the theme.
      if (/^(?:android:|color[A-Z]|shapeAppearance|materialAlert|buttonBar|corner)/.test(match[1])) continue;
      if (!/^(?:browser_)/.test(match[1])) problems.push(match[1]);
    }
  }
  assert.deepEqual(problems, []);
});

test('the Chinese resources of the browser have the same names and placeholders as the English', () => {
  const entries = folder => new Map([...read(`apps/android/browser/src/main/res/${folder}/strings.xml`).replace(/<!--[\s\S]*?-->/g, '')
    .matchAll(/<string\s+name="([^"]+)"([^>]*)>([\s\S]*?)<\/string>/g)].filter(m => !/translatable="false"/.test(m[2]))
    .map(m => [m[1], (m[3].match(/%(?:\d+\$)?[a-z]/g) || []).sort().join()]));
  const english = entries('values');
  assert.ok(english.size > 80, `${english.size} strings`);
  assert.deepEqual([...entries('values-zh')].sort(), [...english].sort());
  assert.ok(sources.length > 30);
});

test('the web page offers the phone’s browser only inside the Android app, and the registry says Android has it', () => {
  const registry = require(path.join(ROOT, 'lib/apps-registry.mjs'));
  assert.ok(registry.appById('browser').platforms.includes('android'));
  assert.match(read('scripts/h5-shell/BrowserPhoneApp.jsx'), /inAndroidApp\(\) \? \([\s\S]*openNativeApp\('browser'\)/);
});

test('bookmark sync: the browser has only a token the main process wrote, through a provider that is not exported', () => {
  const provider = code(path.join(APP_MAIN, 'AndroidManifest.xml')).match(/<provider\s+android:name="\.BrowserSyncProvider"[\s\S]*?\/>/);
  assert.ok(provider);
  assert.match(provider[0], /android:exported="false"/);
  assert.doesNotMatch(provider[0], /android:process/);
  const transport = code(path.join(BROWSER, 'src/main/java/local/tagent/android/browser/data/EngineTransport.kt'));
  assert.doesNotMatch(transport, /CookieManager|Cookie/);
  const file = /FILE = "([^"]+)"/.exec(read('apps/android/app/src/main/java/local/tagent/android/core/BrowserSyncLink.kt'))[1];
  assert.ok(transport.includes(`"${file}"`), 'both sides name the same file');
  assert.match(code(path.join(APP_MAIN, 'java/local/tagent/android/MainActivity.kt')), /BrowserSyncProvider\.forget\(this\)/);
  for (const source of kotlin) assert.doesNotMatch(code(source), /\bLog\.[dewiv]\(/, path.basename(source));
});
