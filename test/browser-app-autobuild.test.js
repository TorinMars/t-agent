// services/browser-app-autobuild.js and lib/browser-app-source.js: the automatic rebuild of an installed T-Agent Browser.app after an update
// ("Automatic rebuild after an update" in docs/design/browser-app.md). Everything outside is injected: the platform, the environment, the home
// and /Applications folders (temporary ones), spawn (fake children, so nothing is built or installed), execFile (pgrep, codesign, lipo), the
// Info.plist reader, the timers and the clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { browserAppSourceHash, sourceInputs, runningPattern, INFO_KEY, PACKAGE_IGNORE, SHARED_COPIES } = require('../lib/browser-app-source');
const autobuild = require('../services/browser-app-autobuild');
const build = require('../scripts/build-browser-app');
const { requiresRestart } = require('../lib/update-impact');

const ROOT = path.join(__dirname, '..');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-autobuild-')));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const folder = name => { const dir = path.join(temp, `${name}-${counter += 1}`); fs.mkdirSync(dir, { recursive: true }); return dir; };
const write = (root, name, text) => { const file = path.join(root, ...name.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

const LOCKFILE = { packages: { '': {}, 'node_modules/electron': { version: '45.8.2', dev: true }, 'node_modules/@electron/packager': { version: '20.3.1', dev: true }, 'node_modules/fsevents': { version: '1.0.0', optional: true } } };
const INPUTS = ['apps/browser/package.json', 'apps/browser/main/index.js', 'apps/browser/ui/dist/ui.js', 'apps/browser/mac/set-default-browser.swift',
  'lib/browser-shared/risk.js', 'extensions/chrome/page.js', 'scripts/build-browser-app.js', 'scripts/browser-app/make-icon.js', 'lib/browser-app-source.js'];

function sourceRoot() {
  const root = folder('root');
  for (const name of INPUTS) write(root, name, `// ${name}\n`);
  write(root, 'apps/browser/package-lock.json', JSON.stringify(LOCKFILE));
  write(root, 'VERSION.json', JSON.stringify({ app_version: '3.2.1' }));
  return root;
}
// What `npm ci` leaves behind.
function installTools(root) {
  write(root, 'apps/browser/node_modules/.package-lock.json', JSON.stringify({ packages: { 'node_modules/electron': { version: '45.8.2' }, 'node_modules/@electron/packager': { version: '20.3.1' } } }));
  write(root, 'apps/browser/node_modules/electron/package.json', '{}');
  write(root, 'apps/browser/node_modules/@electron/packager/dist/index.js', '');
}

test('the source hash covers what the package is built from, and nothing else', () => {
  const root = sourceRoot();
  const first = browserAppSourceHash({ root });
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(browserAppSourceHash({ root: sourceRoot() }), first, 'the same files in another folder');
  write(root, 'apps/browser/node_modules/x/index.js', 'x');
  write(root, 'apps/browser/README.md', 'x');
  write(root, 'apps/browser/spikes/a.js', 'x');
  write(root, 'apps/browser/main/.DS_Store', 'x');
  write(root, 'test/browser-app.test.js', 'x');
  write(root, 'VERSION.json', JSON.stringify({ app_version: '9.0.0' }));
  fs.utimesSync(path.join(root, 'apps/browser/main/index.js'), new Date(0), new Date(0));
  assert.equal(browserAppSourceHash({ root }), first, 'node_modules, README, spikes, tests, the version and time stamps are not inputs');
  const seen = new Set([first]);
  const changes = [
    ...[...INPUTS, 'apps/browser/package-lock.json'].map(name => () => fs.appendFileSync(path.join(root, name), ' ')),
    () => write(root, 'apps/browser/main/added.js', ''),
    () => fs.renameSync(path.join(root, 'apps/browser/main/added.js'), path.join(root, 'apps/browser/main/renamed.js')),
  ];
  for (const change of changes) {
    change();
    const next = browserAppSourceHash({ root });
    assert.ok(!seen.has(next), 'a new hash for every change');
    seen.add(next);
  }
  const before = browserAppSourceHash({ root });
  fs.rmSync(path.join(root, 'apps/browser/main/renamed.js'));
  assert.notEqual(browserAppSourceHash({ root }), before, 'a file removed');
  fs.rmSync(path.join(root, 'apps/browser/main/index.js'));
  assert.equal(browserAppSourceHash({ root }), null);
  // The real install folder: a hash, the shared copies included, and the build leaves out the same files as the hash.
  assert.match(browserAppSourceHash({ root: ROOT }), /^[0-9a-f]{64}$/);
  const labels = sourceInputs({ root: ROOT }).map(entry => entry.label);
  for (const [from] of SHARED_COPIES) assert.ok(labels.some(label => label === from || label.startsWith(`${from}/`)), from);
  assert.ok(labels.includes('apps/browser/mac/set-default-browser.swift'));
  assert.ok(!labels.some(label => label.includes('node_modules') || label.startsWith('apps/browser/spikes')));
  assert.deepEqual(build.IGNORE, [...PACKAGE_IGNORE]);
});

test('an update that changes only the app’s inputs restarts the server, so the check runs', async () => {
  for (const file of ['apps/browser/main/index.js', 'apps/browser/ui/dist/ui.js', 'apps/browser/package-lock.json', 'lib/browser-shared/risk.js', 'extensions/chrome/page.js', 'scripts/browser-app/make-icon.js']) {
    const git = async args => (args[0] === 'diff' ? `${file}\0` : JSON.stringify(args[1].startsWith('a:') ? { v: 1 } : { v: 2 }));
    assert.equal(await requiresRestart(git, 'a', 'b'), true, file);
  }
});

const CERT = 'Executable=/x\nIdentifier=local.t-agent.browser\nAuthority=T-Agent Browser Local Signing\n';
const ADHOC = 'Executable=/x\nIdentifier=local.t-agent.browser\nSignature=adhoc\n';

// A world: the source, a home with or without an installed app, a data folder, fake tools and timers.
function world({ installedHash = 'old', bundleId = 'local.t-agent.browser', installed = true, tools = true, env = { pm_id: '3' }, platform = 'darwin', arch = 'arm64',
  running = false, signature = ADHOC, builtSignature = null, dataDir = null, root = null, home = null } = {}) {
  const w = { root: root || sourceRoot(), home: home || folder('home'), system: folder('system'), dataDir: dataDir || folder('data'), spawns: [], timers: [], logs: [], kills: [], tools: [], running, signature, builtSignature: builtSignature || signature, arch, clock: Date.parse('2026-12-23T10:00:00Z') };
  if (tools) installTools(w.root);
  w.hash = browserAppSourceHash({ root: w.root });
  w.bundle = path.join(w.home, 'Applications', 'T-Agent Browser.app');
  w.dist = path.join(w.root, 'dist', 'T-Agent Browser.app');
  w.put = (app, info) => write(app, 'Contents/Info.plist', JSON.stringify(info));
  w.built = (hash = w.hash) => w.put(w.dist, { CFBundleIdentifier: 'local.t-agent.browser', [INFO_KEY]: hash });
  w.installedNow = (hash = w.hash) => w.put(w.bundle, { CFBundleIdentifier: 'local.t-agent.browser', [INFO_KEY]: hash });
  if (installed && !home) w.put(w.bundle, { CFBundleIdentifier: bundleId, ...(installedHash ? { [INFO_KEY]: installedHash === 'same' ? w.hash : installedHash } : {}) });
  w.service = autobuild.createBrowserAppAutobuild({
    dataDir: w.dataDir, root: w.root, platform, env, arch, homedir: () => w.home, systemApps: w.system, pid: 4242, execPath: '/opt/node/bin/node',
    spawn: (file, args, options) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 5000 + w.spawns.length;
      child.kill = signal => w.kills.push(['child', signal]);
      w.spawns.push({ file, args, options, child });
      return child;
    },
    execFile: (file, args, options, done) => {
      w.tools.push([file, ...args]);
      const none = Object.assign(new Error('none'), { code: 1 });
      setImmediate(() => {
        if (file.endsWith('pgrep')) return w.running === 'broken' ? done(Object.assign(new Error('x'), { code: 3 }), '', '') : w.running ? done(null, '777\n', '') : done(none, '', '');
        if (file.endsWith('lipo')) return done(null, `${arch === 'x64' ? 'x86_64' : 'arm64'}\n`, '');
        return done(null, '', args[1] === w.bundle ? w.signature : w.builtSignature);
      });
    },
    readPlist: async file => JSON.parse(fs.readFileSync(file, 'utf8')),
    now: () => w.clock,
    schedule: (fn, ms) => { const timer = { fn, ms, unref() { this.unreffed = true; } }; w.timers.push(timer); return timer; },
    cancel: timer => { if (timer) timer.cancelled = true; },
    isAlive: otherPid => otherPid === 9999,
    killGroup: (pid, signal) => w.kills.push([pid, signal]),
    log: line => w.logs.push(line),
  });
  w.pending = ms => w.timers.find(item => item.ms === ms && !item.cancelled && !item.fired);
  w.fire = ms => {
    const timer = w.pending(ms);
    assert.ok(timer, `a pending timer of ${ms} ms`);
    timer.fired = true;
    assert.ok(timer.unreffed, 'the timer never keeps the process');
    timer.fn();
    return w.service.idle();
  };
  w.spawned = async (count = 1) => { for (let i = 0; i < 200 && w.spawns.length < count; i += 1) await new Promise(resolve => setImmediate(resolve)); assert.equal(w.spawns.length, count); return w.spawns[count - 1]; };
  w.lock = path.join(w.dataDir, autobuild.LOCK_FILE);
  w.record = () => JSON.parse(fs.readFileSync(path.join(w.dataDir, autobuild.STATE_FILE), 'utf8'));
  return w;
}

// Ends the build child (it leaves dist/) and, when `install`, the install child (it leaves the installed app).
async function succeed(w, count = 1) {
  const { child } = await w.spawned(count);
  w.built();
  child.emit('close', 0, null);
}
async function installs(w, count) {
  const { child, args } = await w.spawned(count);
  assert.ok(args.includes('--install-only'));
  w.installedNow();
  child.emit('close', 0, null);
}

test('not installed, another app, only /Applications, or the same hash: nothing is built', async () => {
  const none = world({ installed: false });
  assert.deepEqual([(await none.service.start()).state, none.service.state().reason], ['idle', 'Not installed in ~/Applications']);
  const system = world({ installed: false });
  system.put(path.join(system.system, 'T-Agent Browser.app'), { CFBundleIdentifier: 'local.t-agent.browser' });
  const skipped = await system.service.start();
  assert.equal(skipped.state, 'skipped');
  assert.match(skipped.reason, /in \/Applications is not updated/);
  const other = world({ bundleId: 'com.example.other' });
  assert.match((await other.service.start()).reason, /is not this app/);
  const same = world({ installedHash: 'same' });
  assert.equal((await same.service.start()).state, 'idle');
  for (const w of [none, system, other, same]) assert.deepEqual([w.timers.length, w.spawns.length], [0, 0]);
});

test('another hash, the app closed: build without --install after the delay, then install; the environment has no server secret', async () => {
  const w = world({ env: { pm_id: '3', PATH: '/opt/homebrew/bin', HOME: '/Users/me', SESSION_SECRET: 's', TA_HOOK_URL: 'x', https_proxy: 'http://127.0.0.1:7890', NO_PROXY: 'localhost', NODE_ENV: 'production' } });
  assert.equal((await w.service.start()).state, 'waiting');
  assert.equal(w.spawns.length, 0);
  assert.equal(w.timers[0].ms, 90 * 1000);
  const done = w.fire(autobuild.DELAY_MS);
  const { file, args, options } = await w.spawned(1);
  assert.equal(file, '/usr/bin/nice');
  assert.deepEqual(args, ['-n', '10', '/opt/node/bin/node', path.join(w.root, 'scripts', 'build-browser-app.js'), '--arch', 'arm64']);
  assert.deepEqual([options.cwd, options.detached], [w.root, true]);
  assert.deepEqual(Object.keys(options.env).sort(), ['ELECTRON_GET_USE_PROXY', 'HOME', 'NO_PROXY', 'PATH', 'https_proxy']);
  assert.match(options.env.PATH, /^\/opt\/homebrew\/bin:\/opt\/node\/bin:/);
  assert.equal(w.service.state().state, 'building');
  assert.equal(JSON.parse(fs.readFileSync(w.lock, 'utf8')).pid, 4242);
  assert.ok(w.pending(20 * 60 * 1000), 'a 20 minute limit');
  await succeed(w, 1);
  const install = await w.spawned(2);
  assert.deepEqual(install.args, ['-n', '10', '/opt/node/bin/node', path.join(w.root, 'scripts', 'build-browser-app.js'), '--install-only', '--only-if-closed', '--expect-hash', w.hash, '--install-dir', path.dirname(w.bundle)]);
  await installs(w, 2);
  const state = await done;
  assert.deepEqual([state.state, state.version], ['updated', '3.2.1']);
  assert.ok(!fs.existsSync(w.lock));
  assert.equal(w.record().hash, w.hash);
  assert.equal(fs.statSync(path.join(w.dataDir, autobuild.STATE_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(w.tools.find(call => call[0] === '/usr/bin/pgrep'), ['/usr/bin/pgrep', '-f', runningPattern(w.bundle)]);
  // Without a proxy the download variable is not set; a bundle without the key counts as different once.
  const plain = world({ installedHash: null, env: { NO_PROXY: 'x' }, arch: 'x64' });
  assert.equal((await plain.service.start()).state, 'waiting');
  const second = plain.fire(autobuild.DELAY_MS);
  const built = await plain.spawned(1);
  assert.equal(built.args.at(-1), 'x64');
  assert.equal(built.options.env.ELECTRON_GET_USE_PROXY, undefined);
  built.child.emit('close', 1, null);
  await second;
});

test('the app runs: the new bundle waits (ready) and is installed after it closes; a running check that cannot tell counts as running', async () => {
  const w = world({ running: true });
  await w.service.start();
  const done = w.fire(autobuild.DELAY_MS);
  await succeed(w, 1);
  assert.equal((await done).state, 'ready');
  assert.equal(w.record().state, 'ready');
  assert.ok(!fs.existsSync(w.lock), 'no lock while waiting');
  assert.equal((await w.fire(autobuild.POLL_MS)).state, 'ready');
  w.running = 'broken';
  assert.equal((await w.fire(autobuild.POLL_MS)).state, 'ready');
  assert.equal(w.spawns.length, 1, 'nothing is replaced');
  // Closed at the look, open again right before the rename: the script says so with exit code 3.
  w.running = false;
  let step = w.fire(autobuild.POLL_MS);
  (await w.spawned(2)).child.emit('close', 3, null);
  assert.equal((await step).state, 'ready');
  step = w.fire(autobuild.POLL_MS);
  await installs(w, 3);
  assert.equal((await step).state, 'updated');
  assert.equal(w.pending(autobuild.POLL_MS), undefined);
});

test('a bundle that waits in dist/ survives a restart and is installed without building; a stale or weaker one is built again', async () => {
  const w = world();
  w.built();
  await w.service.start();
  const done = w.fire(autobuild.DELAY_MS);
  await installs(w, 1);
  assert.equal((await done).state, 'updated');
  for (const make of [world(), world({ signature: CERT, builtSignature: ADHOC })]) {
    make.built(make.signature === CERT ? make.hash : 'other');
    await make.service.start();
    const running = make.fire(autobuild.DELAY_MS);
    const { args, child } = await make.spawned(1);
    assert.ok(args.includes('--arch'), 'built again');
    child.emit('close', 1, null);
    await running;
  }
});

test('the signature never gets weaker', async () => {
  const run = async (signature, builtSignature) => {
    const w = world({ signature, builtSignature });
    await w.service.start();
    const done = w.fire(autobuild.DELAY_MS);
    await succeed(w, 1);
    return { w, done };
  };
  for (const built of [ADHOC, CERT.replace('Local Signing', 'Other'), CERT.replace('local.t-agent.browser', 'x')]) {
    const { w, done } = await run(CERT, built);
    const state = await done;
    assert.equal(state.state, 'failed');
    assert.match(state.reason, /not signed like the installed app.*npm run build:browser-app -- --install/);
    assert.equal(w.spawns.length, 1, 'not installed');
  }
  for (const [installed, built] of [[CERT, CERT], [ADHOC, ADHOC], [ADHOC, CERT]]) {
    const { w, done } = await run(installed, built);
    await installs(w, 2);
    assert.equal((await done).state, 'updated');
  }
  assert.equal(autobuild.parseSignature('x: code object is not signed at all').kind, 'unsigned');
  assert.equal(autobuild.parseSignature('garbage').kind, 'unknown');
  assert.match(autobuild.signatureProblem(autobuild.parseSignature('garbage'), autobuild.parseSignature(ADHOC)), /could not be read/);
});

test('missing or outdated build tools: npm ci first; its failure and its time limit say how to do it by hand', async () => {
  const ok = world({ tools: false });
  await ok.service.start();
  const done = ok.fire(autobuild.DELAY_MS);
  const ci = await ok.spawned(1);
  assert.deepEqual(ci.args, ['-n', '10', 'npm', 'ci', '--include=dev', '--no-audit', '--no-fund']);
  assert.equal(ci.options.cwd, path.join(ok.root, 'apps', 'browser'));
  assert.equal(ok.service.state().state, 'installing_tools');
  assert.ok(ok.pending(15 * 60 * 1000), 'a 15 minute limit');
  installTools(ok.root);
  ci.child.emit('close', 0, null);
  await succeed(ok, 2);
  await installs(ok, 3);
  assert.equal((await done).state, 'updated');

  // Another version than package-lock.json names counts as missing.
  const old = world();
  write(old.root, 'apps/browser/node_modules/.package-lock.json', JSON.stringify({ packages: { 'node_modules/electron': { version: '1.0.0' } } }));
  await old.service.start();
  const failing = old.fire(autobuild.DELAY_MS);
  const run = await old.spawned(1);
  assert.equal(run.args[3], 'ci');
  run.child.stderr.emit('data', 'npm error network unreachable\n');
  run.child.emit('close', 1, null);
  const state = await failing;
  assert.equal(state.state, 'failed');
  assert.equal(state.reason, 'Could not install the build tools (npm error network unreachable). To do it by hand: cd apps/browser && npm install');
  assert.equal(old.service.state().install_dir, old.root);
  assert.equal(old.spawns.length, 1, 'no build');

  const slow = world({ tools: false });
  await slow.service.start();
  const late = slow.fire(autobuild.DELAY_MS);
  const hung = await slow.spawned(1);
  slow.pending(autobuild.TOOLS_TIMEOUT_MS).fn();
  assert.deepEqual(slow.kills, [[hung.child.pid, 'SIGKILL']]);
  hung.child.emit('close', null, 'SIGKILL');
  assert.match((await late).reason, /took longer than 15 minutes/);
});

test('a failure is kept for its source hash and tried again for another one; paths are cleaned; a build without the hash fails', async () => {
  const w = world();
  await w.service.start();
  const done = w.fire(autobuild.DELAY_MS);
  const { child } = await w.spawned(1);
  child.stdout.emit('data', `\u001b[31mBuilding in ${path.join(os.tmpdir(), 'ta-x')} for ${w.home}/Applications\n`);
  child.stderr.emit('data', `Packaging failed: no file ${w.home}/x\n`);
  child.emit('close', 1, null);
  const state = await done;
  assert.equal(state.reason, 'Packaging failed: no file ~/x');
  assert.equal(state.log_tail.includes(w.home) || state.log_tail.includes(os.tmpdir()) || state.log_tail.includes('\u001b'), false);
  assert.match(state.log_tail, /<tmp>\/ta-x for ~\/Applications/);
  const next = world({ dataDir: w.dataDir, root: w.root, home: w.home });
  assert.deepEqual([(await next.service.start()).state, next.service.state().reason], ['failed', state.reason]);
  assert.equal(next.timers.length, 0);
  write(w.root, 'apps/browser/main/index.js', '// new\n');
  const changed = world({ dataDir: w.dataDir, root: w.root, home: w.home });
  assert.equal((await changed.service.start()).state, 'waiting');
  const again = changed.fire(autobuild.DELAY_MS);
  (await changed.spawned(1)).child.emit('close', 0, null);
  assert.match((await again).reason, /does not carry the new source hash/);
});

test('the time limit of the build ends its process group', async () => {
  const w = world();
  await w.service.start();
  const done = w.fire(autobuild.DELAY_MS);
  const { child } = await w.spawned(1);
  w.pending(autobuild.TIMEOUT_MS).fn();
  assert.deepEqual(w.kills, [[child.pid, 'SIGKILL']]);
  child.emit('close', null, 'SIGKILL');
  assert.equal((await done).reason, 'The build took longer than 20 minutes');
});

test('staging folders of ended builds are removed, and only those', async () => {
  const w = world();
  const dist = path.join(w.root, 'dist');
  const outside = folder('outside');
  write(outside, 'keep', 'x');
  const stage = name => write(dist, `${name}/out/file`, 'x');
  const left = () => fs.readdirSync(dist).sort();
  // 9999 is the only live process of the world.
  for (const name of ['.build-browser-1234', '.build-browser-9999', '.build-browser-12x', '.build-browser-', 'build-browser-1234', '.build-1234']) stage(name);
  write(dist, '.build-browser-77', 'a file');
  fs.symlinkSync(outside, path.join(dist, '.build-browser-55'));
  await w.service.start();
  const done = w.fire(autobuild.DELAY_MS);
  await w.spawned(1);
  const kept = ['.build-1234', '.build-browser-', '.build-browser-12x', '.build-browser-55', '.build-browser-77', '.build-browser-9999', 'build-browser-1234'];
  assert.deepEqual(left(), kept, 'the dead pid’s folder went before the build');
  assert.ok(fs.existsSync(path.join(outside, 'keep')));
  // The time limit: the build's own folder (its pid is the child's) goes.
  stage('.build-browser-5000');
  w.pending(autobuild.TIMEOUT_MS).fn();
  w.spawns[0].child.emit('close', null, 'SIGKILL');
  await done;
  assert.deepEqual(left(), kept);
  // The server's shutdown.
  const stopped = world();
  await stopped.service.start();
  stopped.fire(autobuild.DELAY_MS);
  await stopped.spawned(1);
  write(stopped.root, 'dist/.build-browser-5000/out/file', 'x');
  write(stopped.root, 'dist/.build-browser-9999/out/file', 'x');
  stopped.service.stop();
  assert.deepEqual(fs.readdirSync(path.join(stopped.root, 'dist')), ['.build-browser-9999']);
});

test('the lock: a live one is respected, a stale one taken over', async () => {
  const held = world();
  fs.writeFileSync(held.lock, JSON.stringify({ pid: 9999, at: new Date(held.clock).toISOString() }));
  await held.service.start();
  assert.equal((await held.fire(autobuild.DELAY_MS)).reason, 'Another T-Agent server is rebuilding the app');
  assert.equal(held.spawns.length, 0);
  assert.ok(fs.existsSync(held.lock));
  for (const lock of [{ pid: 1234, at: '2026-12-23T09:59:00Z' }, { pid: 9999, at: '2026-12-23T09:00:00Z' }]) {
    const stale = world();
    fs.writeFileSync(stale.lock, JSON.stringify(lock));
    await stale.service.start();
    const done = stale.fire(autobuild.DELAY_MS);
    (await stale.spawned(1)).child.emit('close', 1, null);
    await done;
    assert.ok(!fs.existsSync(stale.lock));
  }
});

test('the server stops: a waiting step never runs, a running build gets SIGTERM, a ready bundle stays', async () => {
  const waiting = world();
  await waiting.service.start();
  waiting.service.stop();
  assert.ok(waiting.timers[0].cancelled);
  assert.equal(waiting.service.state().state, 'skipped');
  const building = world();
  await building.service.start();
  building.fire(autobuild.DELAY_MS);
  const { child } = await building.spawned(1);
  building.service.stop();
  assert.deepEqual(building.kills, [[child.pid, 'SIGTERM']]);
  assert.ok(!fs.existsSync(building.lock));
  const ready = world({ running: true });
  await ready.service.start();
  const done = ready.fire(autobuild.DELAY_MS);
  await succeed(ready, 1);
  await done;
  ready.service.stop();
  assert.equal(ready.timers.at(-1).cancelled, true);
  assert.equal(ready.service.state().state, 'ready');
});

// A world whose app runs and whose new bundle waits (ready).
async function readyWorld(options = {}) {
  const w = world({ running: true, ...options });
  w.staged = path.join(w.home, 'Applications', autobuild.STAGED_NAME);
  w.stageNow = () => w.put(w.staged, { CFBundleIdentifier: 'local.t-agent.browser', [INFO_KEY]: w.hash });
  await w.service.start();
  const done = w.fire(autobuild.DELAY_MS);
  await succeed(w, 1);
  await done;
  w.states = [];
  w.service.onChange(state => w.states.push(state.state === 'installing' ? `${state.step} ${state.percent}` : state.state));
  return w;
}
const stageChild = async (w, count = 2) => {
  const spawned = await w.spawned(count);
  assert.ok(spawned.args.includes('--stage-only'));
  return spawned;
};
const progress = (child, value) => child.stdout.emit('data', `progress ${JSON.stringify(value)}\n`);
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); };

test('asked to restart: stage with progress, wait for the app to end, finish; the 60 s way stays out', async () => {
  const w = await readyWorld();
  assert.deepEqual(await w.service.startUpdate(), { ok: true });
  assert.equal(w.pending(autobuild.POLL_MS), undefined, 'the look for a closed app is off');
  const { child, args } = await stageChild(w);
  assert.deepEqual(args.slice(4), ['--stage-only', '--expect-hash', w.hash, '--install-dir', path.dirname(w.bundle)]);
  assert.equal(JSON.parse(fs.readFileSync(w.lock, 'utf8')).pid, 4242);
  progress(child, { step: 'checking', copied: 0, total: 0 });
  progress(child, { step: 'copying', copied: 40, total: 100 });
  w.stageNow();
  child.emit('close', 0, null);
  await w.service.idle();
  assert.deepEqual([w.service.state().state, w.service.state().step, w.service.state().percent], ['installing', 'restarting', 100]);
  assert.deepEqual(w.states, ['checking 0', 'copying 40', 'restarting 100']);
  // Still running: looked at again every 300 ms; told that it quits, then gone: finish.
  await w.fire(autobuild.EXIT_POLL_MS);
  assert.deepEqual(w.service.quitting(), { ok: true });
  assert.deepEqual(w.service.cancelUpdate().ok, false, 'no cancel after the app was told to quit');
  w.running = false;
  const step = w.fire(autobuild.EXIT_POLL_MS);
  const finish = await w.spawned(3);
  assert.deepEqual(finish.args.slice(4, 6), ['--finish-only', '--only-if-closed']);
  w.installedNow();
  finish.child.emit('close', 0, null);
  assert.equal((await step).state, 'updated');
  assert.ok(!fs.existsSync(w.lock));
});

test('asked to restart: the app that does not end in 30 s keeps the old version, the staged copy goes', async () => {
  const w = await readyWorld();
  await w.service.startUpdate();
  const { child } = await stageChild(w);
  w.stageNow();
  child.emit('close', 0, null);
  await w.service.idle();
  w.clock += autobuild.EXIT_WAIT_MS;
  const state = await w.fire(autobuild.EXIT_POLL_MS);
  assert.deepEqual([state.state, state.reason], ['ready', 'T-Agent Browser did not close in time']);
  assert.ok(!fs.existsSync(w.staged) && !fs.existsSync(w.lock));
  assert.ok(w.pending(autobuild.POLL_MS), 'the look for a closed app is back');
});

test('asked to restart: a failed stage keeps the bundle waiting; a weaker staged copy fails for good; cancel removes the copy', async () => {
  const broken = await readyWorld();
  await broken.service.startUpdate();
  let spawned = await stageChild(broken);
  broken.stageNow();
  spawned.child.stderr.emit('data', 'codesign --verify failed: invalid signature\n');
  spawned.child.emit('close', 1, null);
  await broken.service.idle();
  assert.equal(broken.service.state().state, 'ready');
  assert.match(broken.service.state().reason, /codesign --verify failed/);
  assert.ok(!fs.existsSync(broken.staged) && !fs.existsSync(broken.lock));

  const weaker = await readyWorld({ signature: CERT, builtSignature: CERT });
  await weaker.service.startUpdate();
  spawned = await stageChild(weaker);
  weaker.stageNow();
  weaker.builtSignature = ADHOC;
  spawned.child.emit('close', 0, null);
  await weaker.service.idle();
  assert.equal(weaker.service.state().state, 'failed');
  assert.ok(!fs.existsSync(weaker.staged));

  const stopped = await readyWorld();
  await stopped.service.startUpdate();
  spawned = await stageChild(stopped);
  stopped.stageNow();
  assert.deepEqual(stopped.service.cancelUpdate(), { ok: true });
  assert.deepEqual(stopped.kills, [[spawned.child.pid, 'SIGTERM']]);
  spawned.child.emit('close', null, 'SIGTERM');
  await stopped.service.idle();
  assert.deepEqual([stopped.service.state().state, stopped.service.state().reason], ['ready', null]);
  assert.ok(!fs.existsSync(stopped.staged) && !fs.existsSync(stopped.lock));
  assert.deepEqual(stopped.service.quitting().ok, false);
  // Also after the copy, while waiting for the app.
  await stopped.service.startUpdate();
  spawned = await stageChild(stopped, 3);
  stopped.stageNow();
  spawned.child.emit('close', 0, null);
  await stopped.service.idle();
  assert.deepEqual(stopped.service.cancelUpdate(), { ok: true });
  assert.ok(!fs.existsSync(stopped.staged));
});

test('asked to restart: only when a bundle waits and the lock is free; a staged copy left behind goes at the start and the stop', async () => {
  const idle = world({ installedHash: 'same' });
  await idle.service.start();
  assert.deepEqual(await idle.service.startUpdate(), { ok: false, reason: 'No new version is waiting' });
  const held = await readyWorld();
  fs.writeFileSync(held.lock, JSON.stringify({ pid: 9999, at: new Date(held.clock).toISOString() }));
  assert.deepEqual(await held.service.startUpdate(), { ok: false, reason: 'Another T-Agent server is rebuilding the app' });

  const left = world({ installedHash: 'same' });
  const staged = path.join(left.home, 'Applications', autobuild.STAGED_NAME);
  left.put(staged, {});
  await left.service.start();
  assert.ok(!fs.existsSync(staged));
  const stopping = await readyWorld();
  await stopping.service.startUpdate();
  await stageChild(stopping);
  stopping.stageNow();
  stopping.service.stop();
  assert.ok(!fs.existsSync(stopping.staged) && !fs.existsSync(stopping.lock));
  await settle();
});

test('off switches and other platforms; server.js starts and stops it', async () => {
  for (const env of [{ NODE_ENV: 'test' }, { TA_BROWSER_APP_AUTOBUILD: '0' }, { TA_BROWSER_APP_AUTOBUILD: 'false' }, { TA_BROWSER_APP_AUTOBUILD: 'off' }, { CI: 'true' }, { TA_PEER_TASK: '7' }, { TA_HOOK_TOKEN: 'x' }]) {
    const w = world({ env });
    const state = await w.service.start();
    assert.deepEqual([state.state, state.reason.startsWith('Off: '), w.timers.length, w.spawns.length], ['idle', true, 0, 0], JSON.stringify(env));
  }
  for (const env of [{ CI: 'false' }, { CI: '0' }, { TA_PEER_TASK: '7', pm_id: '2' }]) assert.equal(autobuild.blockedReason(env), null);
  const { serverEnv } = require('../test-support/agent-homes');
  assert.equal(serverEnv(folder('env'), {}).TA_BROWSER_APP_AUTOBUILD, '0');
  const linux = world({ platform: 'linux' });
  assert.equal(await linux.service.start(), null);
  assert.equal(linux.service.state(), null);
  assert.equal(autobuild.hostArch('ia32'), null);
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(server, /createBrowserAppAutobuild\(\{ dataDir: dataHome\.paths\(\)\.root \}\)/);
  assert.match(server, /browserAppRebuild\.stop\(\);/);
  assert.ok(server.indexOf('void browserAppRebuild.start()') > server.indexOf('server.listen('));
});
