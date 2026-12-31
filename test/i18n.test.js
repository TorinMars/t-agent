const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

const ROOT = path.join(__dirname, '..');
const JS = path.join(ROOT, 'public', 'js');
const HAN = /[\u4e00-\u9fff]/;
const DICTIONARIES = ['i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js'];

// Load the engine and the Chinese dictionaries in a sandbox without a DOM; stored is the language saved in localStorage.
function load(stored = null) {
  const sandbox = { TALocalKeys: { get: () => stored, set() {} } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n.js', ...DICTIONARIES]) vm.runInContext(fs.readFileSync(path.join(JS, file), 'utf8'), sandbox);
  return sandbox.I18n;
}

test('defaults to English and only switches to Chinese when stored', () => {
  assert.equal(load().get(), 'en');
  assert.equal(load('fr').get(), 'en');
  assert.equal(load('zh').get(), 'zh');
});

test('English mode leaves every string untouched', () => {
  assert.equal(load().t('Save'), 'Save');
  assert.equal(load('en').t('Saved README.md'), 'Saved README.md');
});

test('Chinese mode translates exact strings and keeps surrounding whitespace', () => {
  const I18n = load('zh');
  assert.equal(I18n.t('Save'), '保存');
  assert.equal(I18n.t('\n  Cancel '), '\n  取消 ');
  assert.equal(I18n.t('already translated 123'), 'already translated 123');
  assert.equal(I18n.t(42), 42);
});

test('placeholders keep the variable part and translate it when it is itself known', () => {
  const I18n = load('zh');
  assert.equal(I18n.t('Saved README.md'), '已保存 README.md');
  assert.equal(I18n.t('Stop api?'), '确定停止 api？');
  assert.equal(I18n.t('Update failed: Connection timed out'), `${I18n.t('Update failed')}：${I18n.t('Connection timed out')}`);
  assert.ok(HAN.test(I18n.t('Update failed: Connection timed out')));
});

test('the T-Attention note about running sub-agents is translated, singular and plural', () => {
  const I18n = load('zh');
  assert.equal(I18n.t('Note: Waiting for 1 sub-agent'), '\u5907\u6ce8\uff1a\u6b63\u5728\u7b49\u5f85 1 \u4e2a\u5b50\u667a\u80fd\u4f53');
  assert.equal(I18n.t('Note: Waiting for 3 sub-agents'), '\u5907\u6ce8\uff1a\u6b63\u5728\u7b49\u5f85 3 \u4e2a\u5b50\u667a\u80fd\u4f53');
  assert.equal(I18n.t('\u5907\u6ce8: Waiting for 3 sub-agents'), '\u5907\u6ce8\uff1a\u6b63\u5728\u7b49\u5f85 3 \u4e2a\u5b50\u667a\u80fd\u4f53', 'the page translates the first part before the text reaches the DOM');
});

test('the T-Attention note about background work is translated for every set of kinds', () => {
  const I18n = load('zh');
  const { waitingNote } = require('../plugins/listeners/claude/hook.js');
  const keys = ['subagents', 'shells', 'tasks', 'monitors'];
  for (let mask = 1; mask < 16; mask += 1) {
    const counts = {};
    keys.forEach((key, index) => { counts[key] = mask & (1 << index) ? index + 1 + (mask % 3) : 0; });
    const text = I18n.t(`Note: ${waitingNote(counts)}`);
    assert.ok(HAN.test(text), `${waitingNote(counts)} is translated`);
    assert.doesNotMatch(text, /[A-Za-z]/, `${waitingNote(counts)} has no English left: ${text}`);
    for (const key of keys) if (counts[key]) assert.ok(text.includes(String(counts[key])), 'the counts are kept');
  }
  assert.equal(I18n.t('Note: Waiting for background work: sub-agents 2, monitors 1'), '备注：正在等待后台工作：子智能体 2、监视器 1');
});

test('a prefix piece followed by a runtime message is translated, and the message is kept', () => {
  const I18n = load('zh');
  assert.equal(I18n.t('Cannot start the microphone: boom'), '无法启动麦克风：boom');
});

test('templates with almost no fixed text only match numbers', () => {
  const I18n = load('zh');
  assert.equal(I18n.t('5s'), '5 秒');
  assert.equal(I18n.t('docs'), 'docs', 'an unrelated word ending in s must not be read as a duration');
  assert.equal(I18n.t('Delete task “Write docs”? The task record and its to-dos will be deleted.').includes('Write docs'), true);
});

test('segments joined with a middle dot are translated one by one', () => {
  const I18n = load('zh');
  assert.equal(I18n.t('Local · Unknown version'), `${I18n.t('Local')} · ${I18n.t('Unknown version')}`);
  assert.notEqual(I18n.t('Local'), 'Local');
});

test('unknown text is shown unchanged rather than dropped', () => {
  assert.equal(load('zh').t('A sentence that is not in the dictionary'), 'A sentence that is not in the dictionary');
});

// A template whose fixed text is one word ("Service {1}", "{1} characters") matches whole sentences that only start or end with that word: a
// sentence with its own translation is then half translated as soon as something is added to it (" \u00b7 Docs"), since the templates are tried
// before a line is split at its dots. Such a template may not match the English of another key and translate it differently.
// Templates with more fixed text are not looked at. The names below did so when this check came in; do not add to the list, word a new template
// more specifically ("Speech service: {1}").
const OLD_ONE_WORD_COLLISIONS = [
  'Added {1}', 'Address: {1}', 'Apps: {1}', 'Check {1}', 'Clear {1}', 'Click {1}', 'Close {1}', 'Comment {1}', 'Create {1}', 'Delete {1}',
  'Deleted {1}', 'Edited {1}', 'Editing {1}', 'Every {1}', 'Exit {1}', 'From {1}', 'Installed {1}', 'Message {1}', 'Press {1}', 'Reading {1}',
  'Remembered: {1}', 'Remove {1}', 'Running {1}', 'Saved {1}', 'Screen {1}', 'Skipped {1}', 'Stopped {1}', 'Synced {1}', 'Terminal {1}',
  'Track {1}', 'Uncheck {1}', 'Update {1}', 'Updated {1}', 'Using {1}', 'Version {1}', 'Workspace {1}', 'Writing {1}', 'frpc {1}', 'then {1}',
  'until {1}', '{1} addresses', '{1} answer', '{1} answers', '{1} calls', '{1} card', '{1} cards', '{1} copy', '{1} days', '{1} deleted',
  '{1} failed', '{1} files', '{1} groups', '{1} hours', '{1} images', '{1} levels', '{1} lines', '{1} messages', '{1} missing', '{1} mistakes',
  '{1} more', '{1} notices', '{1} only', '{1} open', '{1} parts', '{1} path', '{1} results', '{1} running', '{1} screens', '{1} step', '{1} steps',
  '{1} tokens', '{1} topics', '{1} used', '{1} waiting', '{1} words', '{1} working',
];

function oneWordCollisions(entries) {
  const fill = text => text.replace(/\{(\d+)\}/g, '7$1');
  const found = new Map(); // template -> one key it takes over
  for (const [template, target] of Object.entries(entries)) {
    if (!/^(?:[A-Za-z]+:? \{\d+\}|\{\d+\} [A-Za-z]+)$/.test(template)) continue;
    const slot = /\{\d+\}/.exec(template)[0];
    // As in public/js/i18n.js: under four letters of fixed text, the variable part must be a number.
    const capture = template.replace(slot, '').trim().length < 4 ? '(\\d+(?:\\.\\d+)?)' : '([\\s\\S]*?)';
    const pattern = new RegExp(`^${template.replace(slot, '\u0000').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\u0000', capture)}$`);
    for (const [key, own] of Object.entries(entries)) {
      const match = key !== template && pattern.exec(fill(key));
      if (match && target.replace(slot, match[1]) !== fill(own)) { found.set(template, key); break; }
    }
  }
  return found;
}

function dictionaryEntries() {
  const entries = {};
  const I18n = { add: added => Object.assign(entries, added) };
  for (const file of DICTIONARIES) vm.runInNewContext(fs.readFileSync(path.join(JS, file), 'utf8'), { I18n, window: {} });
  return entries;
}

test('no new one-word template takes over a sentence that has its own translation', () => {
  const found = oneWordCollisions(dictionaryEntries());
  const fresh = [...found].filter(([template]) => !OLD_ONE_WORD_COLLISIONS.includes(template)).map(([template, key]) => `"${template}" matches "${key}"`);
  assert.deepEqual(fresh, []);
  assert.deepEqual(OLD_ONE_WORD_COLLISIONS.filter(template => !found.has(template)), [], 'these no longer collide: take them off the list');
  const caught = oneWordCollisions({ ...dictionaryEntries(), 'Service {1}': 'Speech {1}' });
  assert.ok(caught.has('Service {1}'), 'the check sees "Service {1}" against "Service restarted: ..."');
});

for (const page of ['h5.html', 'login.html']) {
  test(`${page}: every static label has a Chinese translation`, () => {
    const I18n = load('zh');
    const { document } = parseHTML(fs.readFileSync(path.join(ROOT, 'public', page), 'utf8'));
    // Names of keys, products, files and commands are the same in both languages.
    const SAME = /^(T-Agent|Tasks|Claude Code|Codex|Esc|Tab|Ctrl|Shift|Alt|Enter|Backspace|Command ⌘|Option ⌥|Option \+ ↑|Arrow(Left|Right|Up|Down)|\ud83d[\udcd8\udd16].*|root|Torin.s Tasks|https?:\/\/.*|app\.example\.com|frps Token|App ID|TAFS1:.*|.*\.md|[a-z_]+)$/;
    const missing = [];
    const check = text => {
      const value = text.replace(/\s+/g, ' ').trim();
      if (/[A-Za-z]{3}/.test(value) && !SAME.test(value) && I18n.t(value) === value) missing.push(value);
    };
    const walk = node => {
      if (node.nodeType === 3) { if (!['SCRIPT', 'STYLE', 'CODE'].includes(node.parentNode.nodeName)) check(node.nodeValue); return; }
      if (node.nodeType !== 1) return;
      for (const name of ['title', 'placeholder', 'aria-label', 'data-tip', 'alt']) if (node.getAttribute(name)) check(node.getAttribute(name));
      node.childNodes.forEach(walk);
    };
    walk(document.documentElement);
    assert.deepEqual([...new Set(missing)], []);
  });
}

test('pages load the engine before other scripts and expose a language toggle', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'public', 'login.html'), 'utf8'), /data-lang-toggle/);
  const h5 = fs.readFileSync(path.join(ROOT, 'public', 'h5.html'), 'utf8');
  assert.ok(h5.indexOf('/js/i18n.js') > 0 && h5.indexOf('/js/i18n.js') < h5.indexOf('/js/toast.js'));
  assert.ok(h5.indexOf('/js/i18n-zh-ui.js') < h5.indexOf('/js/h5.js'));
  // The phone page is drawn by the Material UI shell: its settings carry the language button, which switches with I18n.toggle().
  assert.ok(h5.indexOf('/js/h5-shell.js') > 0 && h5.indexOf('/js/h5-shell.js') < h5.indexOf('/js/h5.js'));
  const settings = fs.readFileSync(path.join(ROOT, 'scripts', 'h5-shell', 'Settings.jsx'), 'utf8');
  assert.match(settings, /id="h5-lang"/);
  assert.match(settings, /I18n\.toggle\(\)/);
});

// The phone page is drawn by the Material UI shell (scripts/h5-shell/*.jsx), so its texts are in the source, not in h5.html: every text it shows through t(),
// a label / title / placeholder attribute or a settings message has a Chinese translation.
test('h5 shell: every text the Material UI shell shows has a Chinese translation', () => {
  const I18n = load('zh');
  const dir = path.join(ROOT, 'scripts', 'h5-shell');
  const found = new Set();
  const unescape = text => text.replace(/\\u([0-9a-f]{4})/gi, (m, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\n/g, '\n').replace(/\\'/g, "'");
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.jsx'))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    const take = (pattern, group = 2) => { for (const match of source.matchAll(pattern)) found.add(unescape(match[group])); };
    take(/\bt\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g);
    take(/(?:label|title|placeholder)=(["'])((?:\\.|(?!\1).)*)\1/g);
    take(/(?:\bsay|\bshow)\(\s*(['`])((?:\\.|(?!\1).)*)\1/g);
    take(/\[\s*'((?:Rename|Reopen|Restart in the working directory|Delete|Open|New Terminal|Back))'/g, 1);
    take(/>\s*([A-Z][A-Za-z ,.:'\u2019-]{2,})\s*</g, 1);
  }
  // The saved commands presets (commands.mjs): the list titles and the descriptions shown under each command.
  const presets = fs.readFileSync(path.join(dir, 'commands.mjs'), 'utf8');
  for (const match of presets.matchAll(/\b(?:title|note):\s*'((?:\\.|[^'])*)'/g)) found.add(unescape(match[1]));
  // The long-press fan of the handle (fan-items.mjs): the label, the note and the group names of its buttons.
  const fanItems = fs.readFileSync(path.join(dir, 'fan-items.mjs'), 'utf8');
  for (const match of fanItems.matchAll(/\b(?:label|note):\s*'((?:\\.|[^'])*)'/g)) found.add(unescape(match[1]));
  for (const match of fanItems.matchAll(/\b(?:tool|view|input|app|handle):\s*'([^']*)'/g)) if (/^[A-Z]/.test(match[1])) found.add(unescape(match[1]));
  // The T-Attention labels (attention-model.mjs: statuses, priorities and group titles; plugins-model.mjs: plugin chips and modes;
  // market-model.mjs: marketplace badges, kind filter and the Git URL checks).
  for (const file of ['attention-model.mjs', 'plugins-model.mjs', 'market-model.mjs']) {
    const attention = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const match of attention.matchAll(/\b(?:\w+|label):\s*'([A-Z][^']*)'/g)) found.add(unescape(match[1]));
    for (const match of attention.matchAll(/\bt\('([^']*)'\)/g)) found.add(unescape(match[1]));
  }
  const SAME = /^(Tasks|T-Attention|Esc|Tab|Ctrl|Alt|Shift|Enter|Paste|Image|English|\^C|Anthropic|DeepSeek|GLM|VS Code|Claude|Claude Code|Telegram|App ID|T-Browser|T-Input)$/; // product names are the same in Chinese
  const missing = [...found].filter(text => /[A-Za-z]{3}/.test(text) && !text.includes('${') && !SAME.test(text) && I18n.t(text) === text);
  assert.ok(found.size > 60, `found ${found.size} texts to look at`);
  assert.deepEqual(missing, []);
});

const ANDROID_RES = 'apps/android/app/src/main/res';
const ANDROID_ZH_FILES = [`${ANDROID_RES}/values-zh/strings.xml`, `${ANDROID_RES}/values-zh/strings_music.xml`, `${ANDROID_RES}/values-zh/strings_line.xml`];

// The project source is English. Chinese text may only appear in the translation dictionaries and in a few fixtures that
// exist precisely to prove that Chinese user content (translator input, terminal output, file names) is handled.
const CJK_ALLOWED = new Set([
  'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js', 'test/i18n.test.js',
  'test/translator.test.js', 'test/terminal-clipboard.test.js', 'test/terminal-snapshot.test.js', 'test/install-script.test.js',
  'scripts/test-terminal-clipboard-browser.cjs', 'scripts/test-terminal-selection-browser.cjs', 'scripts/test-terminal-width-browser.cjs',
  'test/terminal-file-links.test.js', 'test/terminal-cwd.test.js', 'scripts/test-terminal-file-links-browser.cjs', 'scripts/test-h5-file-links-browser.cjs',
  'test/mindmap-note.test.js',
  // The Android app's Chinese ("The Android app" in docs/design/interface-language.md): its one Chinese resource folder, nothing else of the app.
  ...ANDROID_ZH_FILES,
  // The keyboard module's (test/input-app.test.js checks it against its English).
  'apps/android/keyboard/src/main/res/values-zh/strings.xml',
  // The browser module's (test/browser-android.test.js checks it against its English).
  'apps/android/browser/src/main/res/values-zh/strings.xml',
]);
function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'data', 'logs', 'tasks', 'vendor'].includes(entry.name)) continue;
    // Other git worktrees of this repository (agents' checkouts under .claude/worktrees) are copies of other branches, not files of this one.
    if (entry.name === 'worktrees' && path.basename(dir) === '.claude') continue;
    const full = path.join(dir, entry.name);
    // Gradle's output (the merged resources hold the Chinese again) and its cache are not source.
    if (['build', '.gradle', '.cache', '.cxx'].includes(entry.name) && path.relative(ROOT, full).startsWith(`apps${path.sep}android`)) continue;
    // What the native builds of T-Input copy or write there (ignored by git).
    if (['.build', 'dist'].includes(entry.name) && path.relative(ROOT, full).startsWith(`apps${path.sep}input-macos`)) continue;
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(js|cjs|html|css|sh|py|sql|md|json|yml|yaml|svg|example|swift|kt|kts|xml)$/.test(entry.name) && entry.name !== 'package-lock.json') out.push(full);
  }
  return out;
}
test('source files, comments and docs are English (Chinese only in dictionaries and CJK-handling fixtures)', () => {
  const offenders = [];
  for (const file of sourceFiles(ROOT)) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    if (CJK_ALLOWED.has(relative) || relative === 'public/js/markdown-view.js') continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => { if (HAN.test(line)) offenders.push(`${relative}:${index + 1}`); });
  }
  assert.deepEqual(offenders.slice(0, 20), []);
});

test('errorOf names the provider of a linked service that is offline, and leaves other errors as they are', () => {
  const I18n = load('zh');
  assert.equal(I18n.errorOf({ error: 'LINKED_PROVIDER_OFFLINE', provider: 'Studio' }), 'Studio is offline, so this is not available right now');
  assert.equal(I18n.t('Studio is offline, so this is not available right now'), 'Studio 当前离线，暂时无法使用此功能');
  assert.equal(I18n.errorOf({ error: 'LINKED_PROVIDER_OFFLINE' }), 'LINKED_PROVIDER_OFFLINE');
  assert.equal(I18n.errorOf({ error: 'Translation service not configured yet' }), 'Translation service not configured yet');
  assert.equal(I18n.errorOf(null), null);
  assert.equal(I18n.t('Provided by Studio (offline)'), '由 Studio 提供（当前离线）', 'the longer template wins');
});

// Two branches that add the same English key give an object literal with the key twice, and the later Chinese silently wins: no duplicates.
test('no Chinese dictionary has the same English key twice', () => {
  for (const file of ['public/js/i18n-zh-ui.js', 'public/js/i18n-zh-extra.js', 'public/js/i18n-zh-server.js']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const seen = new Map();
    const duplicates = [];
    const line = /^\s*(["'])((?:\\.|(?!\1).)+)\1\s*:/gm;
    for (let match = line.exec(text); match; match = line.exec(text)) {
      const key = match[2];
      if (seen.has(key)) duplicates.push(key);
      else seen.set(key, true);
    }
    assert.deepEqual(duplicates, [], `${file} has keys twice (keep one: the later one wins without a warning)`);
  }
});

// The lost connection is shown by a banner, not by lines written into the terminal output (Terminal.jsx `LostBanner`, h5.js `syncLink`).
test('a lost terminal connection writes no status line into the output, and the banner texts have Chinese', () => {
  const source = fs.readFileSync(path.join(JS, 'h5.js'), 'utf8');
  assert.ok(!/Terminal disconnected|Connection lost/.test(source));
  for (const text of ['Disconnected.', 'Disconnected. Reconnecting in 8 s', 'Reconnect now', 'Not sent: the terminal is not connected']) {
    assert.equal(load().t(text), text);
    const zh = load('zh').t(text);
    assert.notEqual(zh, text, text);
    assert.ok(HAN.test(zh), text);
  }
});

// ---- The Android app ("The Android app" in docs/design/interface-language.md) ----

// The translatable strings, plurals and arrays of a resource file: name -> the texts (one for a string, one per item otherwise).
function androidEntries(file) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const entries = new Map();
  for (const match of text.matchAll(/<(string|plurals|string-array|array|integer-array)\s+name="([^"]+)"([^>]*)>([\s\S]*?)<\/\1>/g)) {
    if (/translatable="false"/.test(match[3])) continue;
    const texts = match[1] === 'string' ? [match[4]] : [...match[4].matchAll(/<item[^>]*>([\s\S]*?)<\/item>/g)].map(item => item[1]);
    entries.set(`${match[1]}:${match[2]}`, texts);
  }
  return entries;
}
// The placeholders of the texts of one entry (%1$s, %d, %2$d ...), each once; %% is a percent sign, not a placeholder.
function placeholders(texts) {
  return [...new Set(texts.flatMap(text => [...text.replace(/%%/g, '').matchAll(/%(?:\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?[a-zA-Z]/g)].map(m => m[0])))].sort();
}

test('android: every string, plural and array has its Chinese, with the same placeholders, and nothing more', () => {
  const folder = path.join(ROOT, ANDROID_RES);
  const english = fs.readdirSync(path.join(folder, 'values')).filter(name => name.endsWith('.xml')).map(name => `${ANDROID_RES}/values/${name}`)
    .filter(file => androidEntries(file).size > 0);
  // Chinese lives in exactly one folder: values-zh (Simplified, the default for zh-*; no values-zh-rCN, no b+zh+Hans), with the same files as values.
  const zhFolders = fs.readdirSync(folder).filter(name => /^values-(zh|b\+zh)/.test(name));
  assert.deepEqual(zhFolders, ['values-zh']);
  assert.deepEqual(english.map(file => file.replace('/values/', '/values-zh/')).sort(), [...ANDROID_ZH_FILES].sort());
  let count = 0;
  const problems = [];
  for (const file of english) {
    const en = androidEntries(file);
    const zh = androidEntries(file.replace('/values/', '/values-zh/'));
    for (const [key, texts] of en) {
      count++;
      if (!zh.has(key)) { problems.push(`${file}: ${key} has no Chinese`); continue; }
      if (JSON.stringify(placeholders(texts)) !== JSON.stringify(placeholders(zh.get(key)))) problems.push(`${file}: ${key} placeholders ${placeholders(texts)} vs ${placeholders(zh.get(key))}`);
      if (!zh.get(key).every(text => HAN.test(text) || !/[A-Za-z]{3}/.test(text.replace(/%\d+\$[a-z]|T-Agent|T-Browser|T-Music|VPN|mihomo|Clash/g, '')))) problems.push(`${file}: ${key} is not Chinese`);
    }
    for (const key of zh.keys()) if (!en.has(key)) problems.push(`${file}: ${key} is only in Chinese`);
  }
  assert.ok(count > 800, `found ${count} entries`);
  assert.deepEqual(problems, []);
});

// A cheap net for English text written into the Kotlin of the app instead of a string resource. It catches a literal with words given straight to a
// place that shows text (setText, title, Toast, a dialog, a notification, a content description, the settings rows), and a sentence-like literal (three
// words or more) in the core models, which must return kinds or keys (docs: "No text in Kotlin"). It cannot see text built elsewhere and passed in a
// variable, a single word outside those places, or words in a template that is mostly placeholders; review still has to.
test('android: no user-facing English literals in the Kotlin', () => {
  const source = path.join(ROOT, 'apps/android/app/src/main/java/local/tagent/android');
  const files = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.kt')) files.push(full);
    }
  })(source);
  // The window titles of the ball's overlays are names for the system, never shown.
  const SINK = /(?:\b(?:setText|setTitle|setMessage|setContentTitle|setContentText|setSubText|setTicker|setPositiveButton|setNegativeButton|setNeutralButton|linesDialog|row|actionRow|section)\(\s*|Toast\.makeText\([^,]+,\s*|(?<!layout)\.(?:text|title|subtitle|label|hint|contentDescription|stateDescription)\s*=\s*|\b(?:contentDescription|hint)\s*=\s*)"((?:[^"\\]|\\.)*)"/g;
  // Deliberate English in the core: logs, the copied diagnostics (Battery, Last selection), and names that are data (stored or sent to the engine).
  const CORE_DATA = new Set(['PowerReport.kt', 'BallShot.kt', 'CoreProtect.kt', 'SelfRoute.kt', 'LogTail.kt']);
  const CORE_DATA_LINES = [/const val UNNAMED = /, /const val FALLBACK = /, /var name = "Imported rules"/, /file\["name"\] = "T-Agent rules"/];
  // Rules written into the VPN core's configuration, in the one file that writes them.
  const CORE_RULES = { file: 'core/MeshBeside.kt', line: /rules\.add\("(?:IP-CIDR|NETWORK),/ };
  const offenders = [];
  for (const file of files) {
    const relative = path.relative(source, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '));
    text.split('\n').forEach((raw, index) => {
      const line = raw.replace(/(^|[^:"])\/\/.*$/, '$1');
      for (const match of line.matchAll(SINK)) {
        if (/[A-Za-z]{2}/.test(match[1].replace(/\$\{[^}]*\}|\$\w+/g, ''))) offenders.push(`${relative}:${index + 1}: ${match[0]}`);
      }
      if (!relative.startsWith('core/') || CORE_DATA.has(relative.slice(5)) || CORE_DATA_LINES.some(rule => rule.test(line)) || (relative === CORE_RULES.file && CORE_RULES.line.test(line))) return;
      // DeltaRefused(reason): the reason of a delta update that is given up (the download then falls back to the whole file), never shown.
      if (/\b(?:Log\.[diwev]|log|appLog|throw|require|check|error)\(|Exception\(|DeltaRefused\(/.test(line)) return;
      for (const literal of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
        const words = literal[1].replace(/\$\{[^}]*\}|\$\w+/g, ' ');
        if (/[A-Za-z]{2,}[ ,:;!?']+[A-Za-z]{2,}[ ,:;!?']+[A-Za-z]{2,}/.test(words) && !/^(?:https?:|\(function)/.test(literal[1])) offenders.push(`${relative}:${index + 1}: "${literal[1]}"`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test('android: the page tells the app the chosen language with fixed words, and nothing without a choice', () => {
  const run = (stored, app) => {
    const sandbox = { TALocalKeys: { get: () => stored, set() {} } };
    sandbox.window = sandbox;
    if (app) sandbox.tagentApp = app;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(JS, 'i18n.js'), 'utf8'), sandbox);
  };
  const sent = [];
  const app = { postMessage: message => sent.push(message) };
  run('zh', app);
  run('en', app);
  run(null, app);
  run('fr', app);
  assert.deepEqual(sent, ['lang:zh', 'lang:en']);
  assert.doesNotThrow(() => run('zh', null), 'outside the app nothing is sent');
  assert.doesNotThrow(() => run('zh', { postMessage() { throw new Error('gone'); } }));
});
