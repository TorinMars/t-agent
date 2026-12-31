// services/mac-input-autobuild.js, lib/mac-input-source.js and scripts/build-mac-input.js: the automatic update of an installed T-Input ("Updating" in
// docs/design/input.md). The platform, environment, home (a temporary folder), spawn, process lookup, process end, timers and clock are injected.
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
function world({ installedHash = 'old', installed = true, bundleId = input.BUNDLE_ID, running = [], selected = false, env = { pm_id: '1' }, dataDir = null, root = null, home = null, queue = undefined } = {}) {
  const w = { root: root || sourceRoot(), home: home || folder('home'), dataDir: dataDir || folder('data'), running: [...running], selected, ended: [], spawns: [], timers: [], clock: Date.parse('2026-12-31T10:00:00Z') };
  w.hash = macInputSourceHash({ root: w.root });
  w.bundle = path.join(w.home, 'Library', 'Input Methods', 'T-Input.app');
  w.plist = path.join(w.bundle, 'Contents', 'Info.plist');
  w.install = info => { fs.mkdirSync(path.dirname(w.plist), { recursive: true }); fs.writeFileSync(w.plist, JSON.stringify(info)); };
  if (installed) w.install({ CFBundleIdentifier: bundleId, ...(installedHash ? { TAgentSourceHash: installedHash === 'same' ? w.hash : installedHash } : {}) });
  w.options = {
    dataDir: w.dataDir, root: w.root, platform: 'darwin', env, arch: 'arm64', homedir: () => w.home, pid: 4242, execPath: '/node', ...(queue ? { queue } : {}),
    spawn: (file, args, options) => {
      const child = new EventEmitter();
      Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 5000 + w.spawns.length, kill() {} });
      w.spawns.push({ file, args, options, child });
      return child;
    },
    execFile: (file, args, options, done) => setImmediate(() => {
      if (file === '/usr/bin/pgrep') return w.running.length ? done(null, `${w.running.join('\n')}\n`) : done(new Error('none'), '');
      assert.deepEqual([file, ...args], [path.join(w.bundle, 'Contents', 'MacOS', 'TInput'), '--selected-input-source']);
      done(null, w.selected ? 'selected\n' : 'not-selected\n');
    }),
    readPlist: async file => JSON.parse(fs.readFileSync(file, 'utf8')),
    now: () => w.clock,
    schedule: (fn, ms) => { const timer = { fn, ms }; w.timers.push(timer); return timer; },
    cancel: timer => { if (timer) timer.cancelled = true; },
    isAlive: () => false,
    killGroup: () => {},
    log: () => {},
  };
  w.service = input.createMacInputAutobuild({ ...w.options, endProcess: id => { w.ended.push(id); w.running = w.running.filter(other => other !== id); } });
  w.fire = ms => { const timer = w.timers.find(item => item.ms === ms && !item.cancelled && !item.fired); assert.ok(timer); timer.fired = true; timer.fn(); };
  // Start, wait, and let the fake build replace the installed copy and succeed.
  w.build = async () => {
    await w.service.start();
    w.fire(DELAY_MS);
    await until(() => w.spawns.length === 1);
    w.install({ CFBundleIdentifier: input.BUNDLE_ID, TAgentSourceHash: w.hash });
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

test('a running copy with the restart code is left to restart by itself, and the need goes when it ended', async () => {
  const w = world({ installedHash: 'old', running: [71] });
  const state = await w.build();
  assert.deepEqual([state.restart_needed, state.self_restart, w.ended], [true, true, []]);
  assert.equal(w.timers.filter(timer => timer.ms === input.RETRY_MS).length, 0);
  assert.equal((await w.service.refresh()).restart_needed, true);
  w.running = [99]; // the new copy, started by macOS
  assert.equal((await w.service.refresh()).restart_needed, false);
});

test('an older running copy is ended only while T-Input is not the selected input source', async () => {
  const idle = world({ installedHash: null, running: [71] });
  const done = await idle.build();
  assert.deepEqual([done.restart_needed, idle.ended], [false, [71]]);

  const busy = world({ installedHash: null, running: [72], selected: true });
  const state = await busy.build();
  assert.deepEqual([state.restart_needed, state.self_restart, busy.ended], [true, false, []]);
  busy.fire(input.RETRY_MS);
  await until(() => busy.timers.filter(timer => timer.ms === input.RETRY_MS).length === 2);
  busy.selected = false;
  busy.fire(input.RETRY_MS);
  await until(() => !busy.service.state().restart_needed);
  assert.deepEqual(busy.ended, [72]);
});

test('an older copy that still runs is remembered over a server restart and a later rebuild', async () => {
  const w = world({ installedHash: null, running: [73], selected: true });
  await w.build();
  const next = world({ dataDir: w.dataDir, root: w.root, home: w.home, installedHash: 'same', running: [73], selected: true });
  const state = await next.service.start();
  assert.deepEqual([state.state, state.restart_needed, state.self_restart], ['updated', true, false]);
  // A new source: the bundle on disk now has a hash, but the running process is still the old one.
  write(w.root, 'apps/input-macos/VERSION', '9');
  const later = world({ dataDir: w.dataDir, root: w.root, home: w.home, installedHash: 'old', running: [73], selected: true });
  const rebuilt = await later.build();
  assert.deepEqual([rebuilt.restart_needed, rebuilt.self_restart], [true, false]);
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
