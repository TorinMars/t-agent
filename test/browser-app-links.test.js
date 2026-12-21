// Item 1.6 of T-Agent Browser: links from other programs (apps/browser/main/links.js) and the default-browser menu item
// (apps/browser/main/default-browser.js). "Opening links from other programs" in docs/design/browser-app.md.
// Injected app, window and execFile objects only: no Electron, and the real default browser of the Mac is never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const { validLink, linksFromArgv, createLinkInbox, openLinkInFront, MAX_LINK_LENGTH } = require('../apps/browser/main/links');
const { helperPath, makeDefaultBrowser, HELPER_NAME } = require('../apps/browser/main/default-browser');
const { buildTemplate, flattenTemplate, ACTIONS, createDispatcher } = require('../apps/browser/main/menu');

function fakeApp({ lock = true } = {}) {
  const handlers = {};
  const calls = [];
  return {
    handlers, calls,
    requestSingleInstanceLock() { calls.push('lock'); return lock; },
    exit(code) { calls.push(`exit ${code}`); },
    on(name, handler) { handlers[name] = handler; },
  };
}

test('validLink accepts http and https addresses and refuses everything else', () => {
  assert.equal(validLink('https://example.com/a b?q=1#x'), 'https://example.com/a%20b?q=1#x');
  assert.equal(validLink('  http://example.com  '), 'http://example.com/');
  assert.equal(validLink('HTTPS://Example.com'), 'https://example.com/');
  for (const bad of [
    'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'about:blank', 'ftp://example.com', 't-agent://x', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/a.html',
    '/relative/path', 'example.com', '', '   ', 'https://', 'http://exa\u0000mple.com', 'https://example.com/\nx', 'https://example.com/\u2028x', '--self-test', '.',
    null, undefined, 42, {},
  ]) assert.equal(validLink(bad), '', `refused: ${JSON.stringify(bad)}`);
  assert.equal(validLink(`https://example.com/${'a'.repeat(MAX_LINK_LENGTH)}`), '', 'too long');
  assert.notEqual(validLink(`https://example.com/${'a'.repeat(MAX_LINK_LENGTH - 30)}`), '', 'a long but sane link');
});

test('linksFromArgv takes the valid links of a command line and skips flags, paths and refused schemes', () => {
  assert.deepEqual(linksFromArgv(['/Applications/T-Agent Browser.app/Contents/MacOS/T-Agent Browser', '--flag', 'https://a.example/', 'file:///x', 'http://b.example/p']), ['https://a.example/', 'http://b.example/p']);
  assert.deepEqual(linksFromArgv(['electron', '.']), []);
  assert.deepEqual(linksFromArgv(undefined), []);
});

test('a cold start: links in argv wait until the window exists, then open in order', () => {
  const app = fakeApp();
  const inbox = createLinkInbox({ app, argv: ['--x', 'https://one.example/', 'file:///no', 'https://two.example/'] });
  assert.equal(inbox.owner, true);
  assert.deepEqual(inbox.pending(), ['https://one.example/', 'https://two.example/']);
  const opened = [];
  inbox.attach(url => opened.push(url));
  assert.deepEqual(opened, ['https://one.example/', 'https://two.example/']);
  assert.deepEqual(inbox.pending(), []);
});

test('open-url before and after the app is ready: queued, then delivered at once; refused links never arrive', () => {
  const app = fakeApp();
  const inbox = createLinkInbox({ app });
  let prevented = 0;
  app.handlers['open-url']({ preventDefault: () => { prevented += 1; } }, 'https://early.example/');
  const opened = [];
  inbox.attach(url => opened.push(url));
  assert.deepEqual(opened, ['https://early.example/']);
  app.handlers['open-url']({ preventDefault: () => { prevented += 1; } }, 'https://late.example/x');
  app.handlers['open-url']({ preventDefault: () => { prevented += 1; } }, 'file:///etc/hosts');
  app.handlers['open-url']({ preventDefault: () => { prevented += 1; } }, 'javascript:alert(1)');
  app.handlers['open-url'](undefined, 'https://nopreventdefault.example/');
  assert.deepEqual(opened, ['https://early.example/', 'https://late.example/x', 'https://nopreventdefault.example/']);
  assert.equal(prevented, 4);
});

test('a second launch hands its links to the first instance, which comes forward; the second quits', () => {
  const first = fakeApp();
  let forward = 0;
  const inbox = createLinkInbox({ app: first, argv: [], onSecondInstance: () => { forward += 1; } });
  const opened = [];
  inbox.attach(url => opened.push(url));
  first.handlers['second-instance']({}, ['/path/app', '--x', 'https://from-second.example/', 'about:blank'], '/cwd');
  assert.deepEqual(opened, ['https://from-second.example/']);
  assert.equal(forward, 1);
  assert.deepEqual(first.calls, ['lock']);

  const second = fakeApp({ lock: false });
  const loser = createLinkInbox({ app: second, argv: ['https://x.example/'] });
  assert.equal(loser.owner, false);
  assert.deepEqual(second.calls, ['lock', 'exit 0'], 'the second instance exits at once');
  assert.deepEqual(Object.keys(second.handlers), [], 'and listens to nothing');

  const test = fakeApp({ lock: false });
  assert.equal(createLinkInbox({ app: test, takeLock: false }).owner, true, 'the self-test takes no lock');
  assert.deepEqual(test.calls, []);
});

test('openLinkInFront: a new active tab in the front window, a new window when there is none', () => {
  const log = [];
  const win = { isDestroyed: () => false, isMinimized: () => true, restore: () => log.push('restore'), show: () => log.push('show'), focus: () => log.push('focus') };
  const browser = { frontWindow: () => ({ tabs: { create: url => log.push(`tab ${url}`) }, win }), openWindow: options => log.push(`window ${options.startUrl}`) };
  assert.equal(openLinkInFront(browser, 'https://a.example/'), 'tab');
  assert.deepEqual(log, ['tab https://a.example/', 'restore', 'show', 'focus']);
  log.length = 0;
  assert.equal(openLinkInFront({ ...browser, frontWindow: () => null }, 'https://b.example/'), 'window');
  assert.deepEqual(log, ['window https://b.example/']);
});

test('the menu item "Make T-Agent Browser the Default Browser..." is in the app menu and has a handler', () => {
  const items = flattenTemplate(buildTemplate());
  const item = items.find(entry => entry.id === 'makeDefaultBrowser');
  assert.equal(item.label, 'Make T-Agent Browser the Default Browser\u2026');
  assert.equal(item.action, 'makeDefaultBrowser');
  assert.ok(ACTIONS.includes('makeDefaultBrowser'));
  const app = buildTemplate().find(entry => entry.id === 'app');
  assert.ok(app.submenu.some(entry => entry.id === 'makeDefaultBrowser'));
  let ran = 0;
  const dispatcher = createDispatcher({ current: () => null, zoom: { get: () => 1, set() {} }, openWindow: () => {}, handlers: { makeDefaultBrowser: () => { ran += 1; } } });
  dispatcher.dispatch('makeDefaultBrowser');
  assert.equal(ran, 1);
});

test('the helper is found in Resources, started with --set, and its failure is shown to the person', async () => {
  assert.equal(helperPath({ resourcesPath: '/App/Contents/Resources', exists: file => file === `/App/Contents/Resources/${HELPER_NAME}` }), '/App/Contents/Resources/set-default-browser');
  assert.equal(helperPath({ resourcesPath: '/App/Contents/Resources', exists: () => false }), null);
  assert.equal(helperPath({ resourcesPath: undefined }), null);

  const started = [];
  const shown = [];
  const ok = await makeDefaultBrowser({ helper: '/h', showError: (...args) => shown.push(args), execFile: (file, args, options, done) => { started.push([file, args, options.timeout > 120000]); done(null, 'Default browser set to /A.app\n', ''); } });
  assert.deepEqual(started, [['/h', ['--set'], true]]);
  assert.equal(ok.ok, true);
  assert.deepEqual(shown, []);

  const failed = await makeDefaultBrowser({ helper: '/h', showError: (...args) => shown.push(args), execFile: (file, args, options, done) => done(new Error('exit 1'), '', 'Could not set the default for http: refused\n') });
  assert.equal(failed.ok, false);
  assert.deepEqual(shown, [['The default browser was not changed', 'Could not set the default for http: refused']]);

  shown.length = 0;
  const missing = await makeDefaultBrowser({ helper: null, showError: (...args) => shown.push(args), execFile: () => assert.fail('not started without a helper') });
  assert.equal(missing.reason, 'no-helper');
  assert.match(shown[0][1], /npm run build:browser-app/);
});
