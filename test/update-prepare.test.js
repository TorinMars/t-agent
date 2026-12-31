// Updates prepared in the background (services/update-prepare.js, services/update-manager.js; "Updates are prepared in the background" in
// docs/design/update-check-and-versions.md): temporary Git repositories as the remote and the install, the real module and, for the update manager, the
// real file in a sandbox whose Git commands run in the temporary install. No network, no GitHub, no real database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const express = require('express');
const { createUpdatePrepare, PREFETCH_PREFIX, PREPARED_REF, FIRST_MS, EVERY_MS, SETTING_KEY } = require('../services/update-prepare');
const { createUpdateSourceSettingsRouter } = require('../routes/update-source');
const merge = require('../services/page-state-merge');
const registry = require('../lib/settings-registry');
const { declared } = require('../lib/server-state-keys');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-update-prepare-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const manifest = version => ({ ...require('../VERSION.json'), app_version: version });
const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// One release in the remote repository: the version files, a server file, and the lock file (its version field changes at every release, as a real one).
function release(cwd, version, { dependency = '1.0.0', file = 'server.js' } = {}) {
  const files = {
    'VERSION.json': JSON.stringify(manifest(version)),
    'package.json': JSON.stringify({ name: 'x', version, dependencies: { a: dependency } }),
    'package-lock.json': JSON.stringify({ name: 'x', version, packages: { '': { version, dependencies: { a: dependency } } } }),
    [file]: `// ${version}\n`,
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), text);
  }
  sh(cwd, 'add', '-A');
  sh(cwd, 'commit', '-qm', `v${version}`);
  return sh(cwd, 'rev-parse', 'HEAD');
}
function repositories() {
  const remote = fs.mkdtempSync(path.join(root, 'remote-'));
  sh(remote, 'init', '-q', '-b', 'main');
  const first = release(remote, '1.0.0');
  const install = `${remote}-install`;
  execFileSync('git', ['clone', '-q', remote, install], { stdio: 'ignore' });
  fs.mkdirSync(path.join(install, 'node_modules'));
  fs.writeFileSync(path.join(install, 'node_modules', 'marker'), 'as installed');
  return { remote, install, first };
}
function fakeDb(values = {}) {
  const rows = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
  return { rows, prepare: sql => ({ get: key => (rows.has(key) ? { value: rows.get(key) } : undefined), run: (key, value) => { if (/INSERT/.test(sql)) rows.set(key, value); } }), backup: async () => {} };
}
// HEAD, the work tree and node_modules: what a preparation must never change.
const snapshot = install => ({
  head: sh(install, 'rev-parse', 'HEAD'),
  status: sh(install, 'status', '--porcelain', '--untracked-files=no'),
  server: fs.readFileSync(path.join(install, 'server.js'), 'utf8'),
  modules: fs.readdirSync(path.join(install, 'node_modules')).map(name => `${name}:${fs.readFileSync(path.join(install, 'node_modules', name), 'utf8')}`),
});

function harness({ prefetchFails = false, values = {}, busy = () => false } = {}) {
  const repos = repositories();
  const db = fakeDb(values);
  const git = async args => sh(repos.install, ...args);
  const world = { ...repos, db, git, installs: [], prefetched: [], checks: 0, timers: [], state: { status: 'current', remote_version: '1.0.0', last_checked_at: null }, fail: new Set() };
  world.make = () => createUpdatePrepare({
    allowed: () => true, // a repository of its own
    db, git: async args => { if (world.fail.has(args[0])) throw new Error('GIT_SHOW_FAILED'); return git(args); },
    isGit: () => true, runningCommit: repos.first, busy,
    prefetch: async commit => { world.prefetched.push(commit); if (prefetchFails) throw new Error('NPM_PREFETCH_FAILED'); },
    state: () => world.state, lastCheckedAt: () => world.state.last_checked_at, check: async () => { world.checks += 1; },
    random: () => 0,
    setTimer: (fn, ms) => { const handle = { fn, ms, unref() { handle.unrefed = true; } }; world.timers.push(handle); return handle; },
    clearTimer: handle => { handle.cleared = true; },
  });
  world.preparation = world.make();
  // A new release in the remote, fetched into the tracking ref as a check does it.
  world.publish = async (version, options) => {
    const commit = release(repos.remote, version, options);
    await git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    world.state = { status: 'available', remote_version: version };
    return commit;
  };
  return world;
}

test('a version that appears is prepared without any change of HEAD, the work tree or node_modules, and the packages are fetched once', async () => {
  const w = harness();
  const before = snapshot(w.install);
  const commit = await w.publish('1.1.0', { dependency: '2.0.0' });
  await w.preparation.prepare();
  assert.deepEqual(snapshot(w.install), before);
  assert.equal(sh(w.install, 'rev-parse', PREPARED_REF), commit);
  const state = w.preparation.publicState('1.0.0');
  assert.equal(state.prepared.version, '1.1.0');
  assert.equal(state.prepared.deps, 'cached');
  assert.equal(state.prepared.restart_required, true);
  assert.equal(state.preparing, false);
  assert.deepEqual(w.prefetched, [commit]);
  await w.preparation.prepare();
  await w.preparation.drop();
  await w.preparation.prepare();
  assert.equal(w.prefetched.length, 1, 'once a version');
  assert.equal(w.preparation.publicState('1.1.0').prepared, null, 'once it is installed it is not "prepared"');
});

test('only a changed dependency is fetched: the version fields of the lock file do not count, and a fetch that fails leaves the preparation', async () => {
  const same = harness();
  await same.publish('1.1.0');
  await same.preparation.prepare();
  assert.deepEqual(same.prefetched, []);
  assert.equal(same.preparation.publicState('1.0.0').prepared.deps, 'none');
  const failing = harness({ prefetchFails: true });
  await failing.publish('1.1.0', { dependency: '2.0.0' });
  await failing.preparation.prepare();
  assert.equal(failing.preparation.publicState('1.0.0').prepared.deps, 'skipped');
});

test('a preparation that fails verification leaves nothing and is retried up to the limit', async () => {
  const w = harness();
  await w.publish('1.1.0');
  w.state.remote_version = '9.9.9'; // the announced version is not what the commit holds
  for (let attempt = 0; attempt < 5; attempt += 1) await w.preparation.prepare();
  assert.equal(w.preparation.publicState('1.0.0').prepared, null);
  assert.equal(w.preparation.publicState('1.0.0').prepare_error, 'VERSION_SOURCE_MISMATCH');
  assert.throws(() => sh(w.install, 'rev-parse', '--verify', PREPARED_REF));
  const tries = [];
  const logged = harness();
  await logged.publish('1.1.0');
  logged.fail.add('show');
  const made = createUpdatePrepare({ allowed: () => true, db: logged.db, git: async args => { if (args[0] === 'show') { tries.push(1); throw new Error('GIT_SHOW_FAILED'); } return logged.git(args); }, isGit: () => true, state: () => logged.state, prefetch: async () => {} });
  for (let attempt = 0; attempt < 6; attempt += 1) await made.prepare();
  assert.equal(tries.length, 3);
});

test('a dirty tree and a diverged branch stop it for that version at once', async () => {
  const dirty = harness();
  await dirty.publish('1.1.0');
  fs.writeFileSync(path.join(dirty.install, 'server.js'), '// mine\n');
  await dirty.preparation.prepare();
  assert.equal(dirty.preparation.publicState('1.0.0').prepare_error, 'WORKTREE_DIRTY');
  sh(dirty.install, 'checkout', '--', 'server.js');
  await dirty.preparation.prepare();
  assert.equal(dirty.preparation.publicState('1.0.0').prepared, null, 'not retried for that version');
  const diverged = harness();
  await diverged.publish('1.1.0');
  fs.writeFileSync(path.join(diverged.install, 'own.txt'), 'x');
  sh(diverged.install, 'add', '-A');
  sh(diverged.install, 'commit', '-qm', 'own');
  await diverged.preparation.prepare();
  assert.equal(diverged.preparation.publicState('1.0.0').prepare_error, 'BRANCH_DIVERGED');
});

test('a newer version replaces the prepared one, and the state is found again after a restart, or dropped when it is stale', async () => {
  const w = harness();
  await w.publish('1.1.0');
  await w.preparation.prepare();
  w.state.status = 'failed'; // a check that failed afterwards takes nothing back
  await w.preparation.prepare();
  assert.equal(w.preparation.publicState('1.0.0').prepared.version, '1.1.0');
  const newer = await w.publish('1.2.0');
  await w.preparation.prepare();
  assert.equal(w.preparation.publicState('1.0.0').prepared.commit, newer);
  const restarted = w.make();
  assert.equal(restarted.publicState('1.0.0').prepared, null, 'not told before the ref was looked at');
  await restarted.restore();
  assert.equal(restarted.publicState('1.0.0').prepared.version, '1.2.0');
  // The ref alone (a lost record) is enough.
  w.db.rows.delete('update_prepared_v1');
  const bare = w.make();
  await bare.restore();
  assert.equal(bare.publicState('1.0.0').prepared.commit, newer);
  sh(w.install, 'merge', '-q', '--ff-only', newer);
  const after = w.make();
  await after.restore();
  assert.equal(after.publicState('1.2.0').prepared, null);
  assert.throws(() => sh(w.install, 'rev-parse', '--verify', PREPARED_REF));
});

test('nothing happens while an update or a restart holds the lock, and two calls are one preparation', async () => {
  let held = true;
  const w = harness({ busy: () => held });
  await w.publish('1.1.0');
  await w.preparation.prepare();
  assert.equal(w.preparation.publicState('1.0.0').prepared, null);
  held = false;
  const one = w.preparation.prepare();
  const two = w.preparation.prepare();
  assert.equal(one, two);
  assert.equal(w.preparation.publicState('1.0.0').preparing, true);
  await one;
});

test('the engine looks by itself only while the setting is on: first after 2 minutes, then every 30, with an unref\'d timer', async () => {
  const off = harness({ values: { [SETTING_KEY]: { enabled: false } } });
  off.preparation.start();
  assert.equal(off.timers.length, 0);
  const w = harness();
  w.preparation.start();
  assert.equal(w.timers.length, 1);
  assert.equal(w.timers[0].ms, FIRST_MS);
  assert.equal(w.timers[0].unrefed, true);
  await w.publish('1.1.0');
  w.timers[0].fn();
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(w.checks, 1);
  assert.equal(w.preparation.publicState('1.0.0').prepared.version, '1.1.0');
  assert.equal(w.timers.length, 2);
  assert.equal(w.timers[1].ms, EVERY_MS);
  await w.preparation.setEnabled(false);
  assert.equal(w.timers[1].cleared, true);
  assert.equal(w.preparation.publicState('1.0.0').prepared, null);
  assert.equal(w.preparation.publicState('1.0.0').background_updates.enabled, false);
  assert.throws(() => sh(w.install, 'rev-parse', '--verify', PREPARED_REF));
  await w.preparation.prepare();
  assert.equal(w.preparation.publicState('1.0.0').prepared, null, 'off: a check only finds out');
  await w.preparation.setEnabled(true);
  assert.equal(w.timers.length, 3);
});

// ---- The update manager around it: the real file in a sandbox, its Git commands in the temporary install, "GitHub" the temporary remote. ----
function manager(w, { env = {}, npm = null } = {}) {
  const filename = require.resolve('../services/update-manager');
  const realRequire = createRequire(filename);
  const calls = [];
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const handlers = [];
  const runs = [];
  const mocks = {
    os: { ...os, tmpdir: () => tmp },
    fs: { ...fs, mkdirSync: (dir, options) => (String(dir).startsWith(os.tmpdir()) ? fs.mkdirSync(dir, options) : undefined), readFileSync: (file, ...rest) => fs.readFileSync(path.basename(String(file)) === 'VERSION.json' ? path.join(w.install, 'VERSION.json') : file, ...rest) },
    child_process: { execFileSync: () => w.first },
    '../db': w.db,
    '../config': { gitRemote: 'origin', gitBranch: 'main', updateCheckIntervalMs: 1000, updateCheckEnabled: true },
    '../lib/update-command': {
      logUpdate() {}, recentLog: () => [], clearLog() {}, runWithProgress: (label, run) => run(() => {}),
      runUpdateCommand: async (file, args, options, meta) => {
        calls.push([path.basename(file), ...args]);
        runs.push({ file: path.basename(file), args: [...args], options, meta });
        if (file === 'git') return sh(w.install, ...args);
        if (file === 'npm') {
          w.installs.push({ cwd: options.cwd, args: [...args], files: fs.readdirSync(options.cwd).filter(name => name.startsWith('package')).sort() });
          if (npm) return npm(options);
        }
        return '';
      },
    },
    '../lib/data-home': { prepare: () => ({ backupsDir: path.join(root, 'backups') }) },
  };
  const exits = [];
  const context = {
    require: name => mocks[name] || realRequire(name), module: { exports: {} }, __dirname: path.dirname(filename),
    AbortController,
    process: {
      env, pid: process.pid, platform: process.platform, execPath: process.execPath, exit: code => exits.push(code),
      on: (name, fn) => { handlers.push({ name, fn }); }, removeListener: (name, fn) => { const at = handlers.findIndex(item => item.fn === fn); if (at >= 0) handlers.splice(at, 1); },
    },
    setTimeout: () => ({ unref() {} }), setInterval: () => ({ unref() {} }), console,
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context);
  return { updates: context.module.exports, calls, runs, handlers, tmp };
}
const until = async (check, what) => {
  const end = Date.now() + 10_000;
  while (!check()) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};

test('a check someone asked for (the page, a nudge) prepares; Apply then uses the prepared commit without any network request', async () => {
  const w = harness();
  const { updates, calls } = manager(w);
  const commit = release(w.remote, '1.1.0');
  const before = snapshot(w.install);
  await updates.check({ force: true });
  await until(() => updates.publicState().prepared, 'prepared');
  assert.deepEqual(snapshot(w.install), before);
  assert.equal(updates.publicState().prepared.commit, commit);
  fs.renameSync(w.remote, `${w.remote}-gone`); // the network is gone: a fetch would fail
  calls.length = 0;
  const state = await updates.apply();
  assert.equal(state.stage, 'restarting');
  assert.equal(calls.some(call => call[1] === 'fetch'), false);
  assert.equal(sh(w.install, 'rev-parse', 'HEAD'), commit);
  assert.equal(updates.publicState().prepared, null);
});

test('the notes of the prepared version are read from its commit, not from the install folder', async () => {
  const w = harness();
  const { updates } = manager(w);
  release(w.remote, '1.0.1');
  fs.writeFileSync(path.join(w.remote, 'DESIGN.md'), '> v1.0.0 Now\n> v1.0.1 A fix\n> v1.1.0 A feature\n');
  release(w.remote, '1.1.0');
  await updates.check({ force: true });
  await until(() => updates.publicState().prepared, 'prepared');
  assert.equal(fs.existsSync(path.join(w.install, 'DESIGN.md')), false);
  const answer = await updates.releaseNotes('1.1.0');
  assert.deepEqual([answer.previous_version, ...answer.notes.map(row => `${row.version} ${row.note}`)], ['1.0.0', '1.1.0 A feature', '1.0.1 A fix']);
});

test('the packages of a new version are fetched in a temporary folder of their own, never in the install', async () => {
  const w = harness();
  const { updates } = manager(w);
  release(w.remote, '1.1.0', { dependency: '2.0.0' });
  const before = snapshot(w.install);
  await updates.check({ force: true });
  await until(() => updates.publicState().prepared, 'prepared');
  assert.equal(updates.publicState().prepared.deps, 'cached');
  assert.equal(w.installs.length, 1);
  assert.deepEqual(w.installs[0].args, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']);
  assert.deepEqual(w.installs[0].files, ['package-lock.json', 'package.json']);
  assert.ok(w.installs[0].cwd.startsWith(os.tmpdir()) && !w.installs[0].cwd.startsWith(w.install));
  assert.ok(path.basename(w.installs[0].cwd).startsWith(`${PREFETCH_PREFIX}${process.pid}-`));
  assert.equal(fs.existsSync(w.installs[0].cwd), false, 'removed afterwards');
  assert.deepEqual(snapshot(w.install), before);
});

// A pre-fetch that only ends when it is told to, as a slow npm would.
const hanging = options => new Promise((resolve, reject) => {
  const stop = () => reject(new Error('NPM_PREFETCH_FAILED'));
  if (options.signal.aborted) stop(); else options.signal.addEventListener('abort', stop);
});
const PROXY = { HTTPS_PROXY: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1', NO_PROXY: 'localhost' };

test('the pre-fetch has the environment and the time limit of the update\'s install, an Apply that takes over ends it, and none of the background commands is in the update log', async () => {
  const w = harness();
  let first = true;
  const { updates, runs, handlers } = manager(w, { env: { ...PROXY }, npm: options => { if (!first) return ''; first = false; return hanging(options); } });
  release(w.remote, '1.1.0', { dependency: '2.0.0' });
  await updates.check({ force: true });
  await until(() => w.installs.length === 1, 'the pre-fetch runs');
  const prefetch = runs.find(run => run.file === 'npm');
  assert.equal(handlers.filter(item => item.name === 'exit').length, 1);
  assert.equal(updates.publicState().preparing, true);
  const background = runs.filter(run => run.meta?.silent);
  assert.ok(background.some(run => run.args[0] === 'update-ref'), 'the Git steps of the preparation are silent');
  assert.equal(runs.some(run => run.args.join(' ').includes('update-prepared') && !run.meta?.silent), false);
  const applied = await updates.apply();
  assert.equal(prefetch.options.signal.aborted, true);
  assert.equal(applied.stage, 'restarting');
  assert.equal(handlers.filter(item => item.name === 'exit').length, 0);
  const install = runs.filter(run => run.file === 'npm')[1];
  for (const [name, value] of Object.entries(PROXY)) assert.deepEqual([prefetch.options.env[name], install.options.env[name]], [value, value], name);
  assert.equal(prefetch.options.timeout, install.options.timeout);
  assert.equal(prefetch.options.timeout, 10 * 60_000);
});

test('the exit of the service ends the pre-fetch and removes its folder, and the setting turned off ends it', async () => {
  for (const end of ['exit', 'off']) {
    const w = harness();
    const { updates, runs, handlers } = manager(w, { npm: hanging });
    release(w.remote, '1.1.0', { dependency: '2.0.0' });
    await updates.check({ force: true });
    await until(() => w.installs.length === 1, 'the pre-fetch runs');
    if (end === 'exit') handlers.find(item => item.name === 'exit').fn();
    else await updates.background.set(false);
    assert.equal(runs.find(run => run.file === 'npm').options.signal.aborted, true, end);
    if (end === 'exit') assert.equal(fs.existsSync(w.installs[0].cwd), false, 'removed at once');
    await until(() => !updates.publicState().preparing, 'ended');
    assert.equal(fs.existsSync(w.installs[0].cwd), false, end);
  }
});

test('a folder that a service left when it died is removed at the next start; one of a running engine stays', async () => {
  const w = harness();
  const { updates, tmp } = manager(w);
  const dead = execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).trim();
  const folders = { dead: `${PREFETCH_PREFIX}${dead}-aaaaaa`, own: `${PREFETCH_PREFIX}${process.pid}-bbbbbb`, running: `${PREFETCH_PREFIX}${process.ppid}-cccccc`, other: 'something-else' };
  for (const name of Object.values(folders)) fs.mkdirSync(path.join(tmp, name, 'node_modules'), { recursive: true });
  updates.start();
  assert.deepEqual(fs.readdirSync(tmp).sort(), [folders.running, folders.other].sort());
});

test('a silent command leaves nothing in the update log, whether it works or fails, and its signal ends it', async () => {
  const { runUpdateCommand, recentLog, clearLog } = require('../lib/update-command');
  clearLog();
  const meta = { stage: 'prefetching', errorCode: 'NPM_PREFETCH_FAILED', silent: true };
  await runUpdateCommand(process.execPath, ['-e', ''], {}, meta);
  await assert.rejects(runUpdateCommand(process.execPath, ['-e', 'process.exit(1)'], {}, meta), /NPM_PREFETCH_FAILED/);
  const controller = new AbortController();
  const running = runUpdateCommand(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { signal: controller.signal }, meta);
  controller.abort();
  await assert.rejects(running, /NPM_PREFETCH_FAILED/);
  assert.deepEqual(recentLog(), []);
});

test('the state the page reads about the background download holds no path, ref or error text', async () => {
  const w = harness();
  await w.publish('1.1.0');
  await w.preparation.prepare();
  const keys = ['background_updates', 'prepare_error', 'prepared', 'preparing'];
  const state = w.preparation.publicState('1.0.0');
  assert.deepEqual(Object.keys(state).sort(), keys);
  assert.deepEqual(Object.keys(state.prepared).sort(), ['at', 'commit', 'deps', 'restart_required', 'version']);
  const failed = harness();
  await failed.publish('1.1.0');
  fs.writeFileSync(path.join(failed.install, 'server.js'), '// mine\n');
  await failed.preparation.prepare();
  const blocked = failed.preparation.publicState('1.0.0');
  assert.equal(blocked.prepare_error, 'WORKTREE_DIRTY');
  assert.doesNotMatch(JSON.stringify([state, blocked]), /refs\/|server\.js|t-agent-update|[\\/]/);
});

test('the engine\'s own timer check downloads nothing by itself, and Apply waits for a preparation that is under way', async () => {
  const w = harness();
  const { updates } = manager(w);
  release(w.remote, '1.1.0');
  await updates.check({ force: true, background: true });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(updates.publicState().prepared, null);
  await updates.check({ force: true });
  assert.equal(updates.publicState().preparing, true);
  const applying = updates.apply();
  assert.equal(updates.publicState().status, 'updating');
  assert.equal((await applying).stage, 'restarting');
});

test('the setting: its routes, its registry entry and its declared keys', async () => {
  const sets = [];
  const app = express();
  app.use(createUpdateSourceSettingsRouter({ source: () => ({}), background: () => ({ view: () => ({ enabled: true, supported: true }), set: async value => { sets.push(value); return { enabled: value, supported: true }; } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/update-background`;
  const put = body => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.deepEqual(await (await fetch(url)).json(), { enabled: true, supported: true });
    assert.equal((await (await put({ enabled: false })).json()).enabled, false);
    assert.equal((await put({ enabled: 'no' })).status, 400);
    assert.deepEqual(sets, [false]);
  } finally { server.closeAllConnections(); server.close(); }
  assert.equal(registry.findSetting('engines.update-background').scope, 'device');
  assert.equal(declared('system_state', 'update_background_v1').scope, 'device');
  assert.equal(declared('system_state', 'update_prepared_v1').scope, 'runtime');
});

test('"Later" of two engines keeps both versions', () => {
  const state = (version, at) => ({ recent: {}, keys: { 'update-later': { value: { v: { [version]: at } }, at, by: 'a' } } });
  const { state: merged } = merge.merge(state('2.0.0', 1000), state('2.1.0', 2000), 3000);
  assert.deepEqual(Object.keys(merged.keys['update-later'].value.v).sort(), ['2.0.0', '2.1.0']);
});

test('the rules of the notice', async () => {
  const model = await import('../scripts/h5-shell/update-ready-model.mjs');
  const status = { prepared: { version: '2.1.0' }, is_update_admin: true, status: 'available' };
  const page = { known: true };
  assert.equal(model.readyToTell(status, page).version, '2.1.0');
  for (const [over, onPage] of [[{ is_update_admin: false }, {}], [{ prepared: null }, {}], [{ status: 'updating' }, {}], [{ status: 'blocked' }, {}], [{ update_when_idle: { requested: true } }, {}],
    [{}, { dialogOpen: true }], [{}, { updatedNotice: 'pending' }], [{}, { known: false }], [{}, { kept: { v: { '2.1.0': 1 } } }]]) {
    assert.equal(model.readyToTell({ ...status, ...over }, { ...page, ...onPage }), null, JSON.stringify([over, onPage]));
  }
  assert.ok(model.readyToTell(status, { ...page, kept: { v: { '2.0.9': 1 } } }), 'a newer version shows it again');
  assert.equal(model.compareVersions('2.10.0', '2.9.9'), 1);
  assert.equal(model.readyToTell({ ...status, prepared: { version: '2.1.0', restart_required: false } }, page), null, 'it installs by itself');
});

// ---- A version that needs no restart installs by itself. ----
const PAGE_FILE = { file: 'scripts/h5-shell/view.jsx' };
const merged = calls => calls.filter(call => call[0] === 'git' && call[1] === 'merge');
const settle = () => new Promise(resolve => setTimeout(resolve, 300));

test('a version that needs no restart installs by itself through the apply path: backup, fast-forward, no install, no exit', async () => {
  const w = harness();
  let backups = 0;
  w.db.backup = async () => { backups += 1; };
  const { updates, calls } = manager(w);
  const commit = release(w.remote, '1.1.0', PAGE_FILE);
  await updates.check({ force: true });
  await until(() => sh(w.install, 'rev-parse', 'HEAD') === commit && updates.publicState().stage === 'completed', 'installed');
  const state = updates.publicState();
  assert.deepEqual([state.status, state.restart_required, state.local_version, state.prepared], ['current', false, '1.1.0', null]);
  assert.equal(backups, 1);
  assert.equal(merged(calls).length, 1);
  assert.equal(w.installs.length, 0);
  // The person presses the button a moment too late: nothing is blocked by it.
  assert.equal((await updates.apply()).stage, 'completed');
  assert.equal(updates.publicState().status, 'current');
});

test('it does not install: a restart is needed, the setting is off, or the checkout may not be written', async () => {
  for (const [name, options, prepare] of [
    ['a restart is needed', {}, () => {}],
    ['the setting is off', PAGE_FILE, w => { w.db.rows.set(SETTING_KEY, JSON.stringify({ enabled: false })); }],
    ['under a test', PAGE_FILE, null],
  ]) {
    const w = harness();
    if (prepare) prepare(w);
    const { updates, calls } = manager(w, prepare ? {} : { env: { NODE_ENV: 'test' } });
    release(w.remote, '1.1.0', options);
    if (!prepare) { sh(w.install, 'fetch', '-q', 'origin'); } // a check there fetches nothing
    await updates.check({ force: true });
    await settle();
    assert.equal(merged(calls).length, 0, name);
    assert.equal(sh(w.install, 'rev-parse', 'HEAD'), w.first, name);
  }
});

test('an install that fails is not tried again at once, and one a person has to look at never again', async () => {
  const w = harness();
  let backups = 0;
  w.db.backup = async () => { backups += 1; throw new Error('BACKUP_FAILED'); };
  const { updates, calls } = manager(w);
  release(w.remote, '1.1.0', PAGE_FILE);
  await updates.check({ force: true });
  await until(() => updates.publicState().status === 'blocked', 'failed');
  await updates.check({ force: true });
  await settle();
  assert.equal(backups, 1, 'not again within one check interval');
  for (let count = 2; count <= 3; count += 1) {
    await new Promise(resolve => setTimeout(resolve, 1100));
    await updates.check({ force: true });
    await until(() => backups === count && updates.publicState().status === 'blocked', `attempt ${count}`);
  }
  await new Promise(resolve => setTimeout(resolve, 1100));
  await updates.check({ force: true });
  await settle();
  assert.equal(backups, 3, 'given up');
  assert.equal(merged(calls).length, 0);
});

test('a restored preparation asks again whether it needs a restart', async () => {
  const w = harness();
  const commit = await w.publish('1.1.0', PAGE_FILE);
  await w.preparation.prepare();
  const row = JSON.parse(w.db.rows.get('update_prepared_v1'));
  w.db.rows.set('update_prepared_v1', JSON.stringify({ ...row, prepared: { ...row.prepared, restart_required: true } }));
  const again = w.make();
  await again.restore();
  assert.deepEqual([again.publicState('1.0.0').prepared.commit, again.publicState('1.0.0').prepared.restart_required], [commit, false]);
});
