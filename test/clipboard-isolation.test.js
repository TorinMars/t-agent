// No test reads or writes the clipboard of the computer it runs on ("Agent homes of tests" in docs/design/page-bundles-and-tests.md): a scan of
// the test sources, and the runner's guard (scripts/run-tests.js) with a counter of its own, so nothing here touches a pasteboard.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const runner = require('../scripts/run-tests');

const ROOT = path.join(__dirname, '..');
// What reaches a clipboard from a test: the Mac's commands, Electron's module, AppKit, and a browser page's API.
const REACH = /\b(pbcopy|pbpaste|osascript)\b|\bclipboard\.(write\w*|read\w*|clear)\b|NSPasteboard/;
// Files that may name them, each with the reason why the system pasteboard is not reached.
const ALLOWED = {
  'test/browser-app-electron.test.js': 'the Chromium copy case runs only with TA_TEST_SYSTEM_CLIPBOARD=1',
  'test/browser-app-sites-electron.test.js': 'the Chromium copy case runs only with TA_TEST_SYSTEM_CLIPBOARD=1',
  'test/browser-app-menus-electron.test.js': "the app's main-process clipboard is replaced (uiWindow, and again here to read what was copied)",
  'test/clipboard-isolation.test.js': 'this scan',
  'test/clipboard-shims.test.js': 'fake commands; PATH holds them and test-support/shim-tools.js, never the system folders',
  'test/terminal-clipboard.test.js': 'names pbcopy only in the words of cases that use a fake terminal',
  'test/fixtures/browser-extensions/ta-test-extension/offscreen.js': 'runs only in the Chromium copy case above',
  'test/fixtures/browser-extensions/ta-test-extension/popup.js': 'runs only in the Chromium copy case above and on a click of its button, which no test makes',
};
// Browser scripts may use a page's navigator.clipboard only in a headless browser.
const PAGE_API = /navigator\.clipboard/;

function testSources() {
  const out = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(file); }
      else if (/\.(js|cjs|mjs)$/.test(entry.name)) out.push(file);
    }
  };
  for (const dir of ['test', 'test-support', 'extensions/chrome/test']) walk(dir);
  for (const name of fs.readdirSync(path.join(ROOT, 'scripts'))) if (/^test-.*\.cjs$/.test(name)) out.push(`scripts/${name}`);
  return out;
}
const code = file => fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').filter(line => !/^\s*(\/\/|\*)/.test(line)).join('\n');
const isBrowserScript = file => /^scripts\/.*-browser\.cjs$/.test(file);

test('a test names a clipboard command or API only where the list says why the system pasteboard is not reached', () => {
  const found = testSources().filter(file => {
    const text = code(file);
    return isBrowserScript(file) ? REACH.test(text.split('\n').filter(line => !PAGE_API.test(line)).join('\n')) : REACH.test(text) || PAGE_API.test(text);
  });
  assert.deepEqual(found.filter(file => !ALLOWED[file]), [], 'add the file to ALLOWED with its reason, or keep it away from the system clipboard');
  assert.deepEqual(Object.keys(ALLOWED).filter(file => !found.includes(file)), [], 'entries that are not needed any more');
});

test('every test that starts the browser app replaces its clipboard (uiWindow), and no browser script is headed', () => {
  for (const file of testSources()) {
    const text = code(file);
    if (file.startsWith('test/') && /_electron\.launch/.test(text) && file !== 'test/clipboard-isolation.test.js') assert.match(text, /uiWindow\(app\)/, file);
    if (isBrowserScript(file)) assert.doesNotMatch(text, /headless:\s*false/, `${file}: a headed browser uses the system clipboard`);
  }
});

test("the self-tests of the Mac apps leave the system pasteboard alone (they hand in their own list)", () => {
  for (const dir of ['apps/macos', 'widgets/macos']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir)).filter(file => /Test\.swift$/.test(file))) {
      assert.doesNotMatch(fs.readFileSync(path.join(ROOT, dir, name), 'utf8'), /NSPasteboard\.general/, `${dir}/${name}`);
    }
  }
});

test('the guard fails a file only when the pasteboard changes during both of two runs', async () => {
  const run = async counts => {
    let runs = 0;
    const result = await runner.guardClipboard('test/x.test.js', async () => { runs += 1; return { status: 'passed', output: '' }; }, { count: () => counts.shift(), write: () => {} });
    return [result.status, runs, result.output];
  };
  assert.deepEqual((await run(['4', '4'])).slice(0, 2), ['passed', 1]);
  assert.deepEqual((await run(['4', '5', '5', '5'])).slice(0, 2), ['passed', 2], 'one change: something was copied meanwhile');
  const [status, runs, output] = await run(['4', '5', '5', '6']);
  assert.deepEqual([status, runs], ['failed', 2]);
  assert.match(output, /during both runs of test\/x\.test\.js/);
  assert.deepEqual((await run([null, null])).slice(0, 2), ['passed', 1], 'no count to read: no check');
});

test('the change count is read on macOS only, and a failure to read it is no check', () => {
  assert.equal(runner.pasteboardCount({ platform: 'linux', exec: () => assert.fail('not run') }), null);
  assert.equal(runner.pasteboardCount({ platform: 'darwin', exec: () => '12\n' }), '12');
  assert.equal(runner.pasteboardCount({ platform: 'darwin', exec: () => { throw new Error('no osascript'); } }), null);
});
