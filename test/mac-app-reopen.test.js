// When the running T-Agent.app is not the installed one (scripts/h5-shell/mac-app-reopen.mjs, mac-app-watch.mjs; "Running app" in
// docs/design/mac-app.md): the pure rule, and the watcher with a fake ui, api, window and document: the notice, "Later" and the no-sound message.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)));
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const ua = (version = '2.100.0', hash = null) => `Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) T-AgentApp/${version}${hash ? ` T-AgentBuild/${hash}` : ''}`;
const info = (over = {}, autobuild = null) => ({ app: { installed: true, version: '2.101.0', hash: null, ...over }, autobuild });

test('the running app from the user agent', async () => {
  const { runningApp } = await load('mac-app-reopen.mjs');
  assert.deepEqual(runningApp(ua('2.100.0', HASH_A)), { version: '2.100.0', hash: HASH_A });
  assert.deepEqual(runningApp(ua('2.100.0')), { version: '2.100.0', hash: null }, 'an app built before the hash key');
  assert.equal(runningApp('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'), null);
  assert.equal(runningApp(ua('2.1', 'xyz')).hash, null);
});

test('only this Mac\'s own server counts, never a linked engine\'s address', async () => {
  const { isOwnServer } = await load('mac-app-reopen.mjs');
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '127.0.1.1']) assert.equal(isOwnServer(host), true, host);
  for (const host of ['192.168.1.20', '10.8.8.10', 'k01.local', '127.example.com', '']) assert.equal(isOwnServer(host), false, host);
});

test('the rule: hashes when both are known, else versions; nothing without an installed app', async () => {
  const { reopenState } = await load('mac-app-reopen.mjs');
  const state = (userAgent, answer, hostname = '127.0.0.1') => reopenState({ userAgent, hostname, info: answer });
  assert.deepEqual(state(ua('2.100.0'), info()), { needed: true, build: '2.101.0' });
  assert.deepEqual(state(ua('2.101.0'), info()), { needed: false, build: null });
  // An app from before the hash key compares versions, even when the installed bundle has a hash.
  assert.deepEqual(state(ua('2.101.0'), info({ hash: HASH_B })), { needed: false, build: null });
  assert.deepEqual(state(ua('2.100.0'), info({ hash: HASH_B })), { needed: true, build: '2.101.0' });
  // Both hashes: they decide, whatever the versions say.
  assert.deepEqual(state(ua('2.100.0', HASH_A), info({ hash: HASH_A })), { needed: false, build: null });
  assert.deepEqual(state(ua('2.101.0', HASH_A), info({ hash: HASH_B })), { needed: true, build: HASH_B });
  assert.equal(state(ua('2.101.0', HASH_A), info({ hash: null, version: '2.102.0' })).build, '2.102.0', 'no hash installed: the versions');
  assert.equal(state(ua('2.100.0'), info({ installed: false, version: null })).needed, false, 'no app installed');
  assert.equal(state(ua('2.100.0'), { app: null }).needed, false, 'not a macOS server');
  assert.equal(state(ua('2.100.0'), null).needed, false);
  assert.equal(state(ua('2.100.0'), info(), '192.168.1.57').needed, false, 'the page of a linked engine');
  assert.equal(state('Mozilla/5.0 Safari', info()).needed, false, 'a browser');
  assert.equal(state(ua('dev'), info()).needed, false, 'a self-test build says dev');
  assert.equal(state(ua('2.100.0'), info({ version: null })).needed, false, 'an unreadable plist');
});

function harness({ userAgent = ua('2.100.0'), hostname = '127.0.0.1', handler = true, answer = info() } = {}) {
  const posted = [];
  const store = new Map();
  const listeners = {};
  let notices = [];
  let ids = 0;
  const world = { answer, calls: 0, clock: 100000 };
  const ui = {
    get: () => ({ notices }),
    notifyEvent: event => { notices = [...notices.filter(n => n.key !== event.key), { ...event, id: ++ids }]; return ids; },
    dismissNotices: key => { notices = notices.filter(n => n.key !== key); },
    dismiss: id => { notices = notices.filter(n => n.id !== id); },
  };
  const win = {
    navigator: { userAgent }, location: { hostname },
    webkit: handler ? { messageHandlers: { tagentReopen: { postMessage: value => posted.push(value) } } } : { messageHandlers: {} },
  };
  const doc = { addEventListener: (type, fn) => { listeners[type] = fn; } };
  const deps = { api: async () => { world.calls += 1; return world.answer; }, t: text => text, get: key => store.get(key) || null, set: (key, value) => store.set(key, value), win, doc, now: () => world.clock };
  return { world, ui, deps, posted, store, listeners, notices: () => notices };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the watcher: one notice with Reopen and Later; Later is remembered for that build only', async () => {
  const { startMacAppWatch } = await load('mac-app-watch.mjs');
  const h = harness();
  const watch = startMacAppWatch(h.ui, h.deps);
  await settle();
  const [notice] = h.notices();
  assert.equal(h.notices().length, 1);
  assert.equal(notice.title, 'The T-Agent app was updated');
  assert.equal(notice.message, 'Reopen it to use the new version. Until then the microphone may not work in it.');
  assert.equal(notice.sticky, true);
  assert.deepEqual(notice.actions.map(a => a.label), ['Reopen', 'Later']);
  notice.actions[0].run();
  assert.deepEqual(h.posted, ['reopen']);
  notice.actions[1].run();
  h.ui.dismiss(notice.id);
  assert.equal(h.store.get('h5-mac-app-reopen-later'), '2.101.0');
  await watch.check();
  assert.equal(h.notices().length, 0, 'the same build is not told again');
  h.world.answer = info({ version: '2.102.0' });
  await watch.check();
  assert.equal(h.notices().length, 1, 'a newer installed build shows it again');
  h.world.answer = info({ version: '2.100.0' });
  await watch.check();
  assert.equal(h.notices().length, 0, 'taken back when the installed build is the running one');
});

test('an app without the reopen handler is told to quit, with Later only', async () => {
  const { startMacAppWatch } = await load('mac-app-watch.mjs');
  const h = harness({ handler: false });
  startMacAppWatch(h.ui, h.deps);
  await settle();
  const [notice] = h.notices();
  assert.deepEqual(notice.actions.map(a => a.label), ['Later']);
  assert.match(notice.message, /may not work in it\. Quit it \(⌘Q\) and open it again\.$/);
});

test('nothing starts in a browser or on a linked engine\'s page', async () => {
  const { startMacAppWatch } = await load('mac-app-watch.mjs');
  for (const over of [{ userAgent: 'Mozilla/5.0 Safari' }, { hostname: '192.168.1.57' }]) {
    const h = harness(over);
    assert.equal(startMacAppWatch(h.ui, h.deps), null);
    await settle();
    assert.equal(h.world.calls, 0);
  }
});

test('it reads again after a restart, while a rebuild runs and when a recording starts', async () => {
  const { startMacAppWatch } = await load('mac-app-watch.mjs');
  const h = harness({ answer: info({ version: '2.100.0' }) });
  const watch = startMacAppWatch(h.ui, h.deps);
  await settle();
  assert.equal(h.world.calls, 1);
  watch.onStatus({ boot_id: 'a' });
  watch.onStatus({ boot_id: 'a' });
  await settle();
  assert.equal(h.world.calls, 1, 'the same process: nothing is read');
  h.world.answer = info({ version: '2.100.0' }, { state: 'waiting' });
  watch.onStatus({ boot_id: 'b' });
  await settle();
  assert.equal(h.world.calls, 2, 'restarted');
  h.world.answer = info({ version: '2.101.0' }, { state: 'updated' });
  watch.onStatus({ boot_id: 'b' });
  await settle();
  assert.equal(h.world.calls, 3, 'the rebuild was not finished');
  assert.equal(h.notices().length, 1);
  watch.onStatus({ boot_id: 'b' });
  await settle();
  assert.equal(h.world.calls, 3, 'finished: no more reads');
  h.listeners['voice-state']({ detail: { state: 'connecting' } });
  await settle();
  assert.equal(h.world.calls, 3, 'read less than ten seconds ago');
  h.world.clock += 20000;
  h.listeners['voice-state']({ detail: { state: 'recording' } });
  h.listeners['voice-state']({ detail: { state: 'connecting' } });
  await settle();
  assert.equal(h.world.calls, 4);
});

test('a silent recording gets the reopen sentence and the notice again, even after Later', async () => {
  const { startMacAppWatch } = await load('mac-app-watch.mjs');
  const h = harness();
  h.store.set('h5-mac-app-reopen-later', '2.101.0');
  const watch = startMacAppWatch(h.ui, h.deps);
  await settle();
  assert.equal(h.notices().length, 0);
  const silent = { detail: { silent: true, message: 'other' } };
  h.listeners['voice-fail'](silent);
  assert.equal(silent.detail.message, 'No sound from the microphone. The T-Agent app was updated while it was open: reopen it.');
  assert.equal(h.notices().length, 1);
  const other = { detail: { silent: false, message: 'denied' } };
  h.listeners['voice-fail'](other);
  assert.equal(other.detail.message, 'denied');
  h.world.answer = info({ version: '2.100.0' });
  await watch.check();
  const fine = { detail: { silent: true, message: 'settings' } };
  h.listeners['voice-fail'](fine);
  assert.equal(fine.detail.message, 'settings');
});
