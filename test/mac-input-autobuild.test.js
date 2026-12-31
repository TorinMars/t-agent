// services/mac-input-autobuild.js, lib/mac-input-source.js and scripts/build-mac-input.js: the automatic update of an installed T-Input ("Updating" in
// docs/design/input.md). The platform, environment, home (a temporary folder), spawn, process lookup, timers and clock are injected.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { INPUTS, inputEntries, macInputSourceHash } = require('../lib/mac-input-source');
const input = require('../services/mac-input-autobuild');
const { createBuildQueue, createMacAppAutobuild, DELAY_MS, LOCK_FILE } = require('../services/mac-app-autobuild');
const { replaceInstalled, main } = require('../scripts/build-mac-input');

const ROOT = path.join(__dirname, '..');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-mac-input-')));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const folder = name => { const dir = path.join(temp, `${name}-${counter += 1}`); fs.mkdirSync(dir, { recursive: true }); return dir; };
const write = (root, label, text) => { const file = path.join(root, ...label.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async check => { for (let i = 0; i < 200 && !check(); i += 1) await tick(); assert.ok(check()); };

function sourceRoot() {
  const root = folder('root');
  for (const label of INPUTS) {
    if (label.endsWith('Resources')) write(root, `${label}/Info.plist`, 'plist');
    else if (label.endsWith('Sources')) write(root, `${label}/TInput/main.swift`, '// main');
    else if (label.endsWith('rime')) write(root, `${label}/default.custom.yaml`, 'a: 1');
    else write(root, label, label);
  }
  write(root, 'VERSION.json', JSON.stringify({ app_version: '3.2.1' }));
  return root;
}

test('the source hash covers the build inputs, not the tests, the check tool, hidden files or the copied librime headers', () => {
  const root = sourceRoot();
  const first = macInputSourceHash({ root });
  assert.match(first, /^[0-9a-f]{64}$/);
  for (const label of ['apps/input-macos/Sources/rime-check/main.swift', 'apps/input-macos/Sources/CRime/include/rime_api.h',
    'apps/input-macos/Sources/CRime/include/rime_levers_api.h', 'apps/input-macos/Sources/.DS_Store', 'apps/input-macos/Tests/x.swift', 'apps/input-macos/README.md']) write(root, label, 'x');
  assert.equal(macInputSourceHash({ root }), first);
  write(root, 'apps/input-shared/pins.json', 'changed');
  assert.notEqual(macInputSourceHash({ root }), first);
  fs.rmSync(path.join(root, 'apps/input-macos/scripts/build.sh'));
  assert.equal(macInputSourceHash({ root }), null);
  assert.match(macInputSourceHash({ root: ROOT }), /^[0-9a-f]{64}$/);
  assert.ok(inputEntries({ root: ROOT }).some(entry => entry.label === 'apps/input-macos/Sources/TInput/SelfUpdate.swift'));
});

// A world with an installed (or not) input method and running processes.
function world({ installedHash = 'old', installed = true, bundleId = input.BUNDLE_ID, running = [], env = { pm_id: '1' }, dataDir = null, root = null, home = null, queue = undefined } = {}) {
  const w = { root: root || sourceRoot(), home: home || folder('home'), dataDir: dataDir || folder('data'), running: [...running], spawns: [], timers: [], clock: Date.parse('2026-12-31T10:00:00Z') };
  w.hash = macInputSourceHash({ root: w.root });
  w.bundle = path.join(w.home, 'Library', 'Input Methods', 'T-Input.app');
  w.plist = path.join(w.bundle, 'Contents', 'Info.plist');
  w.install = info => { fs.mkdirSync(path.dirname(w.plist), { recursive: true }); fs.writeFileSync(w.plist, JSON.stringify(info)); };
  if (installed) w.install({ CFBundleIdentifier: bundleId, ...(installedHash ? { TAgentInputSourceHash: installedHash === 'same' ? w.hash : installedHash } : {}) });
  w.options = {
    dataDir: w.dataDir, root: w.root, platform: 'darwin', env, arch: 'arm64', homedir: () => w.home, pid: 4242, execPath: '/node', ...(queue ? { queue } : {}),
    spawn: (file, args, options) => {
      const child = new EventEmitter();
      Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 5000 + w.spawns.length, kill() {} });
      w.spawns.push({ file, args, options, child });
      return child;
    },
    execFile: (file, args, options, done) => setImmediate(() => {
      // Looking for the processes is all the service runs besides the build.
      assert.equal(file, '/usr/bin/pgrep');
      return w.running.length ? done(null, `${w.running.join('\n')}\n`) : done(new Error('none'), '');
    }),
    readPlist: async file => JSON.parse(fs.readFileSync(file, 'utf8')),
    now: () => w.clock,
    schedule: (fn, ms) => { const timer = { fn, ms }; w.timers.push(timer); return timer; },
    cancel: timer => { if (timer) timer.cancelled = true; },
    isAlive: () => false,
    killGroup: () => {},
    log: () => {},
  };
  w.service = input.createMacInputAutobuild(w.options);
  w.fire = ms => { const timer = w.timers.find(item => item.ms === ms && !item.cancelled && !item.fired); assert.ok(timer); timer.fired = true; timer.fn(); };
  // Start, wait, and let the fake build replace the installed copy and succeed.
  w.build = async () => {
    await w.service.start();
    w.fire(DELAY_MS);
    await until(() => w.spawns.length === 1);
    w.install({ CFBundleIdentifier: input.BUNDLE_ID, TAgentInputSourceHash: w.hash });
    w.spawns[0].child.emit('close', 0, null);
    return w.service.idle();
  };
  return w;
}

test('only an installed copy of this input method with another source is rebuilt', async () => {
  for (const [options, state] of [[{ installed: false }, 'idle'], [{ installedHash: 'same' }, 'idle'], [{ bundleId: 'other' }, 'skipped']]) {
    const w = world(options);
    assert.equal((await w.service.start()).state, state);
    assert.equal(w.timers.length, 0);
  }
  for (const installedHash of ['old', null]) assert.equal((await world({ installedHash }).service.start()).state, 'waiting');
  const off = world({ env: { pm_id: '1', TA_MAC_INPUT_AUTOBUILD: '0' } });
  assert.equal((await off.service.start()).reason, 'Off: TA_MAC_INPUT_AUTOBUILD=0');
  assert.equal(off.timers.length, 0);
});

test('the build command, its environment and the state without a running copy', async () => {
  const w = world({ env: { pm_id: '1', HOME: '/h', TA_HOOK_TOKEN: 'secret', T_INPUT_VENDOR: '/v' } });
  const state = await w.build();
  assert.deepEqual(w.spawns[0].args, ['-n', '10', '/node', path.join(w.root, 'scripts', 'build-mac-input.js'), '--install']);
  assert.equal(w.spawns[0].options.env.T_INPUT_VENDOR, '/v');
  assert.ok(!('TA_HOOK_TOKEN' in w.spawns[0].options.env));
  assert.equal(state.state, 'updated');
  assert.equal(state.restart_needed, false);
});

test('a failed build leaves the state failed and is not tried again for the same source', async () => {
  const w = world();
  await w.service.start();
  w.fire(DELAY_MS);
  await until(() => w.spawns.length === 1);
  w.spawns[0].child.stderr.emit('data', 'Building T-Input failed: no\n');
  w.spawns[0].child.emit('close', 1, null);
  assert.equal((await w.service.idle()).state, 'failed');
  const again = world({ dataDir: w.dataDir, root: w.root, home: w.home });
  assert.equal((await again.service.start()).state, 'failed');
  assert.equal(again.timers.length, 0);
});

// Records every signal a test sends; signal 0 only asks whether a process exists.
function signals(t) {
  const sent = [];
  t.mock.method(process, 'kill', (id, signal) => { if (signal !== 0) sent.push([id, signal]); return true; });
  return sent;
}

test('a running copy is never ended: the state asks for a restart until its process is gone', async t => {
  const sent = signals(t);
  for (const installedHash of ['old', null]) {
    const w = world({ installedHash, running: [71] });
    const state = await w.build();
    assert.equal(state.restart_needed, true);
    assert.ok(!('self_restart' in state));
    assert.equal((await w.service.refresh()).restart_needed, true);
    assert.deepEqual(w.timers.filter(timer => !timer.fired && !timer.cancelled && timer.ms < 15 * 60 * 1000), [], 'no timer looks for a chance to end it');
    w.running = [99]; // the new copy, after the next login
    assert.equal((await w.service.refresh()).restart_needed, false);
  }
  assert.deepEqual(sent, []);
});

test('an old copy that still runs is remembered over a server restart and a later rebuild', async t => {
  const sent = signals(t);
  const w = world({ running: [73] });
  await w.build();
  const next = world({ dataDir: w.dataDir, root: w.root, home: w.home, installedHash: 'same', running: [73] });
  const state = await next.service.start();
  assert.deepEqual([state.state, state.restart_needed], ['updated', true]);
  write(w.root, 'apps/input-macos/VERSION', '9');
  const later = world({ dataDir: w.dataDir, root: w.root, home: w.home, running: [73] });
  assert.equal((await later.build()).restart_needed, true);
  assert.deepEqual(sent, []);
});

test('the bundle carries its hash under a key no running copy of v2.419.0 and earlier reads', async () => {
  // Those copies end themselves when the Info.plist on disk has another TAgentSourceHash.
  assert.equal(input.INFO_KEY, 'TAgentInputSourceHash');
  const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  assert.match(read('apps/input-macos/scripts/build.sh'), /plutil -insert TAgentInputSourceHash /);
  assert.doesNotMatch(read('apps/input-macos/scripts/build.sh'), /TAgentSourceHash/);
  assert.match(read('apps/input-macos/Sources/TInputKit/UpdateRules.swift'), /hashKey = "TAgentInputSourceHash"/);
  // A copy installed with the old key only is rebuilt, which writes the new one.
  const w = world({ installed: false });
  w.install({ CFBundleIdentifier: input.BUNDLE_ID, TAgentSourceHash: w.hash });
  assert.equal((await w.service.start()).state, 'waiting');
  w.service.stop();
});

test('nothing ends the input method by itself: only after Restart in its notice, and apps get the normal quit', () => {
  const folder = 'apps/input-macos/Sources/TInput';
  const sources = fs.readdirSync(path.join(ROOT, folder)).map(name => [name, fs.readFileSync(path.join(ROOT, folder, name), 'utf8')]);
  const ends = sources.flatMap(([name, text]) => (text.match(/\.terminate\(|forceTerminate|\bkill\((?!pid, 0\))|raise\(SIG/g) || []).map(() => name));
  // The apps' normal quit and the input method's own end.
  assert.deepEqual(ends, ['SelfUpdate.swift', 'SelfUpdate.swift']);
  const update = sources.find(([name]) => name === 'SelfUpdate.swift')[1];
  // One way into the restart: the second button of the offer. One way to the end: after that restart's wait.
  assert.match(update, /if case \.offer\(let listed, _\) = state, button == 1 \{ return restart\(listed\) \}/);
  assert.equal(update.match(/\brestart\(/g).length, 2, 'the definition and the button');
  assert.equal(update.match(/\bend\(asked:/g).length, 2, 'the definition and the end of the wait');
  assert.equal(update.match(/NSApp\.terminate/g).length, 1);
  const callers = sources.filter(([, text]) => /update\.open\(\)/.test(text)).map(([name]) => name).sort();
  assert.deepEqual(callers, ['InputController.swift', 'InputMenu.swift']);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'services/mac-input-autobuild.js'), 'utf8'), /\.kill\(|SIGTERM|SIGKILL|killall|pkill/);
});

test('the queue keeps the Mac app and input method builds apart', async () => {
  const queue = createBuildQueue();
  const dataDir = folder('data');
  const w = world({ queue, dataDir });
  const order = [];
  let release;
  const first = queue(() => new Promise(resolve => { order.push('first'); release = resolve; }));
  await w.service.start();
  w.fire(DELAY_MS);
  for (let i = 0; i < 20; i += 1) await tick();
  assert.equal(w.spawns.length, 0, 'waits for the job before it');
  release();
  await first;
  await until(() => w.spawns.length === 1);
  assert.ok(fs.existsSync(path.join(dataDir, LOCK_FILE)), 'the lock of the Mac app rebuild, so two servers never build at once');
  w.service.stop();
  assert.equal(typeof createMacAppAutobuild, 'function');
});

test('replacing: signed, then copy and rename; a failure keeps the installed copy; nothing is installed where nothing is', async () => {
  const home = folder('home');
  const app = path.join(folder('dist'), 'T-Input.app');
  write(app, 'Contents/new', 'new');
  const dest = path.join(home, 'Library', 'Input Methods', 'T-Input.app');
  const bin = folder('bin');
  for (const name of ['codesign', 'xattr']) { write(bin, name, '#!/bin/sh\nexit 0\n'); fs.chmodSync(path.join(bin, name), 0o755); }
  const env = { PATH: bin };
  const signed = [];
  const sign = async options => { signed.push(options.home); };
  await assert.rejects(replaceInstalled({ app, home, env, sign, log: () => {} }), /not installed/);
  assert.ok(!fs.existsSync(dest));
  write(dest, 'Contents/Info.plist', `<key>CFBundleIdentifier</key><string>${input.BUNDLE_ID}</string>`);
  write(dest, 'Contents/old', 'old');
  await assert.rejects(replaceInstalled({ app, home, env, sign: async () => { throw new Error('no identity'); }, log: () => {} }), /no identity/);
  assert.ok(fs.existsSync(path.join(dest, 'Contents', 'old')));
  await replaceInstalled({ app, home, env, sign, log: () => {} });
  assert.ok(fs.existsSync(path.join(dest, 'Contents', 'new')));
  assert.ok(!fs.existsSync(path.join(dest, 'Contents', 'old')));
  assert.deepEqual(fs.readdirSync(path.dirname(dest)), ['T-Input.app']);
  assert.deepEqual(signed, [home]);
});

test('the script refuses --install without an installed copy, before any build', async () => {
  const errors = [];
  const code = await main(['--install'], { platform: 'darwin', env: { TA_MAC_APP_HOME: folder('home'), PATH: '' }, log: () => {}, error: text => errors.push(text) });
  assert.equal(code, 1);
  assert.match(errors[0], /not installed/);
});
