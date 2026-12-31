// T-Input inside the T-Agent app ("T-Input" in docs/design/input.md, docs/design/app-merge.md): what must hold without Android or Swift, so CI checks it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ANDROID = path.join(ROOT, 'apps/android');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out); else out.push(full);
  }
  return out;
}
const sources = ['keyboard/src/main', 'rime/src/main/java'].flatMap(dir => walk(path.join(ANDROID, dir)));
const kotlin = sources.filter(file => file.endsWith('.kt'));
const manifest = read('apps/android/keyboard/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');

test('the only network code of the keyboard is the dictionary download from GitHub and voice input, and it has no web view or cookies', () => {
  assert.ok(kotlin.length > 10, `found ${kotlin.length} Kotlin files`);
  const network = /\b(?:java\.net\.(?!URLDecoder)|HttpURLConnection|HttpsURLConnection|OkHttp|Socket\(|WebSocket)/;
  // Comments may name what they are about.
  const code = file => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  assert.deepEqual(kotlin.filter(file => network.test(code(file))).map(file => path.basename(file)).sort(), ['DictionaryDownload.kt', 'VoiceInput.kt']);
  assert.deepEqual(kotlin.filter(file => /\b(?:WebView|CookieManager)\b/.test(fs.readFileSync(file, 'utf8'))).map(file => path.basename(file)), []);
});

test('the keyboard asks for no permission and every component of it runs in the process :ime', () => {
  assert.doesNotMatch(manifest, /<uses-permission/);
  const components = manifest.match(/<(?:service|activity|receiver|provider)\b[\s\S]*?>/g) || [];
  assert.ok(components.length >= 3);
  for (const component of components) assert.match(component, /android:process=":ime"/, component);
});

test('every resource of the keyboard is named input_, so it cannot replace one of the app', () => {
  const problems = [];
  for (const file of walk(path.join(ANDROID, 'keyboard/src/main/res'))) {
    const folder = path.basename(path.dirname(file));
    if (!folder.startsWith('values')) {
      if (!path.basename(file).startsWith('input_')) problems.push(path.basename(file));
      continue;
    }
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/<(?:string|color|dimen|style|plurals|string-array)\s+name="([^"]+)"/g)) {
      if (!/^(?:input_|Theme\.input_)/.test(match[1])) problems.push(match[1]);
    }
  }
  assert.deepEqual(problems, []);
});

test('the Chinese resources of the keyboard have the same names and placeholders as the English', () => {
  const entries = folder => new Map([...read(`apps/android/keyboard/src/main/res/${folder}/strings.xml`).replace(/<!--[\s\S]*?-->/g, '')
    .matchAll(/<string\s+name="([^"]+)"([^>]*)>([\s\S]*?)<\/string>/g)].filter(m => !/translatable="false"/.test(m[2]))
    .map(m => [m[1], (m[3].match(/%(?:\d+\$)?[a-z]/g) || []).sort().join()]));
  assert.deepEqual([...entries('values-zh')].sort(), [...entries('values')].sort());
});

test('the app starts nothing of its own in the keyboard process', () => {
  const app = read('apps/android/app/src/main/java/local/tagent/android/TAgentApp.kt');
  const onCreate = app.slice(app.indexOf('override fun onCreate'));
  const guard = onCreate.indexOf('if (!mainProcess(this))');
  assert.ok(guard > 0);
  for (const call of ['CrashRecord.onStart', 'BluetoothBatteryMonitor.sync']) assert.ok(onCreate.indexOf(call) > guard, `${call} comes after the guard`);
  assert.match(app, /if \(mainProcess\(base\)\) CrashRecord\.install/);
});

test('the dictionary is pinned, stays out of the APK and leaves out the same files on the phone and on the Mac', () => {
  const pin = JSON.parse(read('apps/input-shared/pins.json'))['rime-ice'];
  assert.match(pin.url, /^https:\/\/github\.com\//);
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  const phone = [...read('apps/android/rime/src/main/java/local/tagent/android/rime/Dictionary.kt').match(/val LEFT_OUT = listOf\(([^)]*)\)/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
  const mac = [...read('apps/input-shared/assemble.py').match(/^LEFT_OUT = \(([^)]*)\)/m)[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
  // .t-input-pin is the mark the Mac's vendor folder keeps; it is not part of the release.
  assert.deepEqual(phone, mac.filter(name => name !== '.t-input-pin'));
});

test('the word frequency list is pinned at a commit, is not committed and is credited', () => {
  const pin = JSON.parse(read('apps/input-shared/pins.json'))['frequency-words'];
  assert.match(pin.url, /^https:\/\/raw\.githubusercontent\.com\/hermitdave\/FrequencyWords\/[0-9a-f]{40}\//);
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  assert.equal(pin.licence, 'CC-BY-SA-4.0');
  for (const folder of ['values', 'values-zh']) {
    const notice = read(`apps/android/keyboard/src/main/res/${folder}/strings.xml`).match(/name="input_notices_frequency">([^<]*)</)[1];
    for (const needed of ['Hermit Dave', 'github.com/hermitdave/FrequencyWords', 'CC BY-SA 4.0', 'creativecommons.org/licenses/by-sa/4.0']) assert.ok(notice.includes(needed), needed);
  }
  assert.equal(sources.filter(file => /en_50k/.test(path.basename(file)) && file.endsWith('.txt')).length, 0);
});

test('T-Input has an app icon of its own: the Mac bundle and the Android keyboard', () => {
  assert.match(read('apps/input-macos/Resources/Info.plist'), /<key>CFBundleIconFile<\/key><string>AppIcon<\/string>/);
  assert.match(read('apps/input-macos/scripts/build.sh'), /make-icon\.swift[\s\S]*app-icons\/t-input\.png[\s\S]*AppIcon\.icns/);
  for (const name of ['\\.ime\\.TInputService', '\\.KeyboardSettingsActivity']) {
    assert.match(manifest, new RegExp(`android:name="${name}"[^>]*android:icon="@mipmap/input_ic_launcher"`), name);
  }
  assert.match(read('apps/android/keyboard/src/main/res/mipmap-anydpi/input_ic_launcher.xml'), /@drawable\/input_ic_launcher_foreground/);
});

test('the Mac input menu icon is a template, so macOS colours it for a dark and a light menu bar', () => {
  const plist = read('apps/input-macos/Resources/Info.plist').replace(/<!--[\s\S]*?-->/g, '');
  assert.match(plist, /<key>tsInputMethodIconFileKey<\/key>\s*<string>icon\.tiff<\/string>/);
  assert.match(plist, /<key>TISIconIsTemplate<\/key>\s*<true\/>/);
  // A template icon is drawn from its alpha, so the drawing it comes from stays black only.
  const drawing = read('apps/input-macos/Sources/TInput/InputMenu.swift').match(/static func icon\([\s\S]*?\n    }/)[0];
  assert.deepEqual([...new Set(drawing.match(/NSColor\.\w+/g))], ['NSColor.black']);
});

test('T-Input and the Mac app use the same notification names, keys and identifiers for the one menu bar item', () => {
  const input = read('apps/input-macos/Sources/TInputKit/AgentLink.swift');
  const app = read('apps/macos/InputLink.swift');
  const constants = source => new Map([...source.matchAll(/static let (\w+) = "([^"]*)"/g)].map(m => [m[1], m[2]]));
  const ours = constants(input);
  const theirs = constants(app);
  for (const key of ['stateName', 'queryName', 'commandName', 'jsonKey', 'pidKey', 'commandKey']) {
    assert.ok(ours.get(key), key);
    assert.equal(theirs.get(key), ours.get(key), key);
  }
  assert.match(read('apps/input-macos/Resources/Info.plist'), new RegExp(`<string>${theirs.get('inputBundleID').replaceAll('.', '\\.')}</string>`));
  assert.ok(ours.get('shownName'));
  assert.equal(theirs.get('shownName'), ours.get('shownName'));
  assert.equal(ours.get('appBundleID'), 'local.t-agent.app');
  // The app sends back the ids it was given and knows none of its own; T-Input's list is the only one.
  const ids = [...input.matchAll(/case \w+ = "([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, 10);
});

test('a newly started T-Input types English, and the Mac app shows English until it says otherwise', () => {
  assert.match(read('apps/input-macos/Sources/TInputKit/KeyHandler.swift'), /var mode: InputMode = \.english/);
  const link = read('apps/macos/InputLink.swift');
  assert.deepEqual([...link.matchAll(/\benglish = (true|false)\b/g)].map(m => m[1]), ['true', 'true'], 'at the start and after T-Input ends');
});

test('one menu bar icon of one size shows the mode while T-Input is the selected input source', () => {
  const mark = read('apps/macos/StatusMark.swift');
  assert.equal(read('apps/input-macos/Sources/TInput/StatusMark.swift'), mark, 'both apps draw the same marks');
  assert.match(mark, /chinese \? "\\u\{4E2D\}" : "A"/);
  assert.deepEqual([...new Set(mark.match(/NSColor\.\w+/g))], ['NSColor.black'], 'a template image');
  for (const file of ['apps/macos/StatusMenu.swift', 'apps/input-macos/Sources/TInput/InputMenu.swift']) {
    const source = read(file);
    assert.match(source, /statusItem\(withLength: NSStatusItem\.squareLength\)/, file);
    assert.doesNotMatch(source, /variableLength|button\??\.title|imageLeading/, file);
  }
  // Selected follows the system's input source, not the text field.
  for (const file of ['apps/macos/InputLink.swift', 'apps/input-macos/Sources/TInput/AgentBridge.swift']) {
    assert.match(read(file), /TISCopyCurrentKeyboardInputSource/, file);
    assert.match(read(file), /kTISNotifySelectedKeyboardInputSourceChanged/, file);
  }
  // The app reads the mode from the checked entry, by T-Input's command ids.
  for (const id of ['mode.pinyin', 'mode.english']) assert.ok(read('apps/macos/InputLink.swift').includes(`"${id}"`), id);
});

test('the label under the text cursor reads no text from the app and watches mouse events only', () => {
  const label = read('apps/input-macos/Sources/TInput/ModeLabel.swift');
  assert.match(label, /chinese \? "\\u\{4E2D\}" : "A"/);
  assert.doesNotMatch(label, /attributedSubstring|attributedString\(from|client\.string\(|markedRange|length\(\)/);
  const watched = label.match(/addGlobalMonitorForEvents\(matching: \[([^\]]*)\]/)[1];
  assert.deepEqual(watched.split(',').map(name => name.trim()), ['.leftMouseDown', '.rightMouseDown', '.otherMouseDown', '.scrollWheel']);
});
