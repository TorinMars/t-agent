// The restart of T-Agent Browser for a waiting update ("Asking to restart, with progress" in docs/design/browser-app-updates.md): the files
// between the service and the app (services/browser-app-update-link.js, apps/browser/main/update-exchange.js), the dialog's rules
// (update-controller.js), the one-time restore flag and the waiter (update-restart.js). No Electron; temporary folders and fake timers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const link = require('../services/browser-app-update-link');
const exchange = require('../apps/browser/main/update-exchange');
const restart = require('../apps/browser/main/update-restart');
const { createUpdateController, START_MS, NOTICE_MS, RETRY_MS } = require('../apps/browser/main/update-controller');
const { STAGED_NAME } = require('../scripts/build-browser-app');

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-update-')));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const folder = () => { const dir = path.join(temp, `f${counter += 1}`); fs.mkdirSync(dir); return dir; };

function fakeAutobuild(state) {
  const calls = [];
  const listeners = new Set();
  const service = {
    calls, current: state, hash: 'abc', reply: { ok: true },
    state: () => ({ ...service.current }), sourceHash: () => service.hash, active: () => true,
    onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    set(next) { service.current = next; for (const listener of listeners) listener({ ...next }); },
    startUpdate: async () => { calls.push('install'); return service.reply; },
    cancelUpdate: () => { calls.push('cancel'); return service.reply; },
    quitting: () => { calls.push('quitting'); return service.reply; },
  };
  return service;
}

test('both sides name the same folder and files', () => {
  assert.equal(exchange.FOLDER, link.FOLDER);
  assert.deepEqual([exchange.STATE_FILE, exchange.REQUEST_FILE], [link.STATE_FILE, link.REQUEST_FILE]);
  assert.equal(link.exchangeDir({ env: { TA_BROWSER_APP_HOME: '/h' } }), path.join('/h', link.FOLDER));
  assert.equal(restart.STAGED_NAME, STAGED_NAME);
});

test('the service publishes public facts only, and the app hears them', () => {
  const home = folder();
  const service = fakeAutobuild({ state: 'ready', at: new Date(1000).toISOString(), version: '1.2.3', reason: null, log_tail: 'secret log', install_dir: '/x' });
  const made = link.createUpdateLink({ autobuild: service, dir: path.join(home, link.FOLDER), now: () => 5000, watch: () => ({ close() {} }) });
  const heard = [];
  const app = exchange.createUpdateExchange({ fs, home, onState: state => heard.push(state) });
  made.start();
  try {
    app.start();
    assert.deepEqual(heard[0], { state: 'ready', version: '1.2.3', source_hash: 'abc', step: null, percent: null, reason: null, at: 5000 });
    assert.equal(fs.statSync(made.paths.stateFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(home, link.FOLDER)).mode & 0o777, 0o700);
  } finally { app.stop(); made.stop(); }
});

test('a request counts only when it is this user\'s regular file, for the waiting hash and not older than the state', async () => {
  const home = folder();
  const dir = path.join(home, link.FOLDER);
  let clock = 100_000;
  const service = fakeAutobuild({ state: 'ready', at: new Date(clock).toISOString(), version: '1' });
  const made = link.createUpdateLink({ autobuild: service, dir, now: () => clock, watch: () => ({ close() {} }) });
  made.start();
  const app = exchange.createUpdateExchange({ fs, home, now: () => clock, onState: () => {} });
  const file = made.paths.requestFile;
  const write = value => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  try {
    for (const bad of ['nonsense', { action: 'install', source_hash: 'other', at: clock }, { action: 'delete', source_hash: 'abc', at: clock }, { action: 'install', source_hash: 'abc', at: clock - 1 }, `{"action":"install","source_hash":"abc","at":${clock},"x":"${'x'.repeat(5000)}"}`]) {
      write(bad);
      assert.equal(await made.check(), null, JSON.stringify(bad).slice(0, 60));
      assert.ok(!fs.existsSync(file), 'removed');
    }
    const elsewhere = path.join(home, 'elsewhere.json');
    fs.writeFileSync(elsewhere, JSON.stringify({ action: 'install', source_hash: 'abc', at: clock }));
    fs.symlinkSync(elsewhere, file);
    assert.equal(await made.check(), null, 'a link is not followed');
    assert.ok(fs.existsSync(elsewhere));
    assert.equal(link.readOwnFile({ file: elsewhere, uid: process.getuid() + 1 }), null, 'another user');
    clock += link.MAX_AGE_MS + 1000;
    write({ action: 'install', source_hash: 'abc', at: clock - link.MAX_AGE_MS - 500 });
    assert.equal(await made.check(), null, 'too old');
    assert.deepEqual(service.calls, []);
    app.request('install', 'abc');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(await made.check(), 'install');
    app.request('cancel', 'abc');
    assert.equal(await made.check(), 'cancel');
    app.request('quitting', 'abc');
    assert.equal(await made.check(), 'quitting');
    assert.deepEqual(service.calls, ['install', 'cancel', 'quitting']);
    // A refusal is said in the state file.
    service.reply = { ok: false, reason: 'Another T-Agent server is rebuilding the app' };
    clock += 1;
    app.request('install', 'abc');
    await made.check();
    assert.equal(JSON.parse(fs.readFileSync(made.paths.stateFile, 'utf8')).reason, 'Another T-Agent server is rebuilding the app');
  } finally { made.stop(); }
});

test('a service that never runs here leaves the files alone', () => {
  const dir = path.join(folder(), 'none');
  const service = fakeAutobuild({ state: 'idle' });
  service.active = () => false;
  link.createUpdateLink({ autobuild: service, dir }).start();
  assert.ok(!fs.existsSync(dir));
});

function rig({ confirm = true, ownHash = 'old', downloads = 0 } = {}) {
  const r = { sent: [], shown: [], closes: 0, ran: [], timers: [], blocked: false };
  r.controller = createUpdateController({
    ownHash,
    send: (action, hash) => r.sent.push([action, hash]),
    view: { show: model => r.shown.push(model), close: () => { r.closes += 1; } },
    blocked: () => r.blocked,
    downloads: () => downloads,
    restart: { confirm: async () => confirm, run: async facts => r.ran.push(facts) },
    timers: { setTimeout: (fn, ms) => { const timer = { fn, ms }; r.timers.push(timer); return timer; }, clearTimeout: timer => { if (timer) timer.cancelled = true; } },
  });
  r.fire = ms => { const timer = r.timers.find(item => item.ms === ms && !item.cancelled && !item.fired); assert.ok(timer, `a timer of ${ms}`); timer.fired = true; timer.fn(); };
  r.push = (state, extra = {}) => r.controller.pushed({ state, version: '2.0.0', source_hash: 'new', ...extra });
  r.last = () => r.shown.at(-1);
  return r;
}

test('the question comes once per version and run; Later leaves the button; not during a full screen', () => {
  const r = rig({ downloads: 2 });
  r.push('ready');
  assert.deepEqual(r.last(), { view: 'ask', version: '2.0.0', downloads: 2 });
  r.controller.later();
  r.push('ready');
  assert.equal(r.shown.length, 1);
  assert.equal(r.controller.state().waiting, '2.0.0');
  r.controller.open();
  assert.equal(r.shown.length, 2);
  r.controller.later();
  r.push('ready', { version: '2.0.1' });
  assert.equal(r.last().version, '2.0.1');
  r.push('updated');
  assert.equal(r.controller.state().waiting, null);

  const full = rig();
  full.blocked = true;
  full.push('ready');
  assert.equal(full.shown.length, 0);
  full.fire(RETRY_MS);
  full.blocked = false;
  full.fire(RETRY_MS);
  assert.equal(full.last().view, 'ask');

  const same = rig({ ownHash: 'new' });
  same.push('ready');
  assert.equal(same.shown.length, 0, 'the running app already is that build');
});

test('Restart and update follows the states, quits when staged, and can be cancelled before', async () => {
  const r = rig();
  r.push('ready');
  r.controller.restartNow();
  assert.deepEqual(r.sent, [['install', 'new']]);
  assert.deepEqual(r.last(), { view: 'progress', step: 'checking', percent: 0, cancellable: true });
  r.push('installing', { step: 'copying', percent: 40 });
  assert.deepEqual([r.last().step, r.last().percent], ['copying', 40]);
  r.controller.later();
  assert.equal(r.closes, 0, 'the progress cannot be dismissed');
  r.push('installing', { step: 'restarting', percent: 100 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.last().cancellable, false);
  assert.deepEqual(r.sent.at(-1), ['quitting', 'new']);
  assert.deepEqual(r.ran, [{ hash: 'new', version: '2.0.0' }]);
  r.controller.cancel();
  assert.equal(r.sent.length, 2);

  const cancelled = rig();
  cancelled.push('ready');
  cancelled.controller.restartNow();
  cancelled.push('installing', { step: 'copying', percent: 10 });
  cancelled.controller.cancel();
  assert.equal(cancelled.last().cancelling, true);
  cancelled.push('installing', { step: 'copying', percent: 20 });
  cancelled.push('ready');
  assert.equal(cancelled.closes, 1);
  assert.equal(cancelled.controller.state().waiting, '2.0.0');
  assert.equal(cancelled.controller.model(), null);

  const stays = rig({ confirm: false });
  stays.push('ready');
  stays.controller.restartNow();
  stays.push('installing', { step: 'restarting', percent: 100 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([stays.sent.at(-1)[0], stays.ran.length, stays.controller.model()], ['cancel', 0, null]);
});

test('failures are shown with their reason; a service that does not answer too', () => {
  const r = rig();
  r.push('ready');
  r.controller.restartNow();
  r.push('installing', { step: 'copying', percent: 40 });
  r.push('ready', { reason: 'ditto failed' });
  assert.deepEqual(r.last(), { view: 'failed', reason: 'ditto failed' });
  r.controller.later();
  assert.equal(r.controller.model(), null);

  const silent = rig();
  silent.push('ready');
  silent.controller.restartNow();
  silent.fire(START_MS);
  assert.deepEqual(silent.last(), { view: 'failed', reason: 'T-Agent did not answer' });
});

test('after the restart: a short notice, or the failure with the service\'s reason behind it', () => {
  const ok = rig();
  ok.controller.restarted({ ok: true, version: '2.0.0' });
  assert.equal(ok.controller.state().notice.ok, true);
  ok.fire(NOTICE_MS);
  assert.equal(ok.controller.state().notice, null);
  const bad = rig();
  bad.controller.restarted({ ok: false, version: '2.0.0' });
  bad.push('failed', { reason: 'The disk is full' });
  assert.equal(bad.controller.state().notice.reason, 'The disk is full');
  bad.controller.openNotice();
  assert.deepEqual(bad.last(), { view: 'failed', reason: 'The disk is full' });
  assert.equal(bad.controller.state().notice, null);
});

test('the restore flag counts once, and not when old', () => {
  const dir = folder();
  restart.writeFlag({ fs, dir, hash: 'abc', version: '2', now: () => 1000 });
  assert.deepEqual(restart.takeFlag({ fs, dir, now: () => 2000 }), { hash: 'abc', version: '2' });
  assert.equal(restart.takeFlag({ fs, dir, now: () => 2000 }), null);
  restart.writeFlag({ fs, dir, hash: 'abc', version: '2', now: () => 1000 });
  assert.equal(restart.takeFlag({ fs, dir, now: () => 1000 + restart.FLAG_MAX_AGE_MS }), null);
  assert.ok(!fs.existsSync(path.join(dir, restart.FLAG_FILE)));
});

test('the waiter gets everything as arguments and opens the app once the old process is gone and the new version is in place', async () => {
  const dir = folder();
  const bundle = path.join(dir, "it's $(here)", 'T-Agent Browser.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  const plist = path.join(bundle, 'Contents', 'Info.plist');
  fs.writeFileSync(plist, '<key>TAgentBrowserSourceHash</key>\n<string>abc123</string>');
  assert.equal(restart.infoHash({ fs, bundle }), 'abc123');
  assert.equal(restart.bundleOf(`${bundle}/Contents/MacOS/T-Agent Browser`), bundle);
  assert.equal(restart.bundleOf('/usr/bin/node'), null);
  const [file, args] = restart.waiterCommand({ bundle, hash: 'abc123', opener: '/bin/echo', pid: 99999999 });
  assert.equal(file, '/bin/sh');
  assert.equal(args[1], restart.WAITER_SCRIPT);
  assert.ok(!args[1].includes('abc123') && !args[1].includes(dir), 'nothing is put into the script text');
  const run = () => new Promise((resolve, reject) => childProcess.execFile(file, args, { timeout: 10_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout))));
  assert.equal(await run(), `${bundle}\n`);
  // While the staged copy waits and the old version is still there, it waits.
  fs.writeFileSync(plist, 'old');
  fs.mkdirSync(path.join(path.dirname(bundle), restart.STAGED_NAME));
  const started = Date.now();
  setTimeout(() => fs.rmdirSync(path.join(path.dirname(bundle), restart.STAGED_NAME)), 700);
  await run();
  assert.ok(Date.now() - started >= 600);
});
