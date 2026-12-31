// "Update all": the idle wait of services/update-when-idle.js, and the update manager around it. Nothing updates by itself: only a request starts it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createUpdateWhenIdle, MAX_ATTEMPTS, TICK_MS } = require('../services/update-when-idle');
const { detectSupervisor } = require('../lib/update-supervisor');

const QUIET = 10 * 60_000;
const INTERVAL = 30 * 60_000;
const quietSnapshot = () => ({ terminals: [], inputs: [] });
const busySnapshot = () => ({ terminals: [{ state: 'running', subagents: 0, foreground: ['zsh'], shell: 'zsh' }], inputs: [] });
const settle = () => new Promise(resolve => setImmediate(resolve));

function harness(overrides = {}) {
  const box = {
    clock: 1_000_000,
    update: { status: 'available', remote_version: '2.0.0', restart_required: true },
    applying: false,
    restartPending: false,
    calls: [],
    restarts: [],
    timers: [],
    cleared: 0,
    snapshot: quietSnapshot,
    result: async () => ({ stage: 'restarting', remote_version: box.update.remote_version }),
    restartResult: async () => ({ stage: 'restarting', version: box.update.local_version }),
  };
  box.idle = createUpdateWhenIdle({
    updateState: () => box.update,
    isApplying: () => box.applying,
    restartPending: () => box.restartPending,
    apply: options => { box.calls.push(options); return box.result(); },
    restart: options => { box.restarts.push(options); return box.restartResult(); },
    log() {},
    supervisor: () => (overrides.supervisor === undefined ? 'pm2' : overrides.supervisor),
    checksEnabled: overrides.checksEnabled !== false,
    checkIntervalMs: INTERVAL,
    quietMs: QUIET,
    now: () => box.clock,
    setIntervalFn: (fn, ms) => { const timer = { fn, ms, unref() {} }; box.timers.push(timer); return timer; },
    clearIntervalFn: () => { box.cleared += 1; },
  });
  if (overrides.probe !== false) box.idle.setIdleProbe(() => box.snapshot());
  box.state = () => box.idle.publicState();
  box.fail = code => { box.result = async () => { throw new Error(code); }; };
  // Asked for by a person, and the first look done.
  box.ask = async () => { const asked = box.idle.request(); await settle(); return asked; };
  return box;
}

test('nothing starts by itself: no timer, no update, however long it waits', async () => {
  const box = harness();
  assert.equal(box.timers.length, 0, 'no scheduler is created');
  for (let step = 0; step < 5; step += 1) {
    box.clock += QUIET * 3;
    await box.idle.tick();
  }
  assert.equal(box.calls.length, 0);
  assert.equal(box.restarts.length, 0);
  assert.equal(box.state().requested, false);
  assert.equal(box.state().state, 'idle');
  assert.equal(box.state().quiet_until, null);
  assert.equal(box.timers.length, 0);
});

test('before anyone asked, the status says what "Update all" would wait for', () => {
  const box = harness();
  box.snapshot = () => ({ terminals: [{ state: 'running', subagents: 0, awaiting: false, foreground: ['claude'], shell: 'zsh', agent: 'claude', resumable: true }], inputs: [] });
  assert.deepEqual(box.state().blocked_by, [{ code: 'terminal_running', count: 1 }]);
  assert.equal(box.state().state, 'idle', 'asking about it starts nothing');
  assert.equal(box.timers.length, 0);
  box.snapshot = () => ({ terminals: [], inputs: [] });
  assert.equal('blocked_by' in box.state(), false, 'nothing in the way: no field');
  box.snapshot = () => ({ terminals: [{ state: 'running', foreground: [] }], inputs: [] });
  box.update = { ...box.update, restart_required: false };
  assert.equal('blocked_by' in box.state(), false, 'an update without a restart waits for nothing');
  box.update = { ...box.update, restart_required: true, status: 'current' };
  assert.equal('blocked_by' in box.state(), false, 'no update, nothing to wait for');
});

test('a request waits for a whole quiet window, then applies without force', async () => {
  const box = harness();
  assert.equal(await box.ask(), true);
  assert.equal(box.timers.length, 1);
  assert.equal(box.timers[0].ms, TICK_MS);
  assert.equal(box.state().requested, true);
  assert.equal(box.state().state, 'waiting');
  assert.equal(box.state().quiet_until, new Date(box.clock + QUIET).toISOString());
  assert.equal(box.calls.length, 0);
  box.clock += QUIET - 1;
  await box.idle.tick();
  assert.equal(box.calls.length, 0);
  box.clock += 1;
  await box.idle.tick();
  assert.equal(box.calls.length, 1);
  assert.equal('force' in box.calls[0], false);
  assert.equal(box.state().state, 'applying');
});

test('a second request does not start a second timer', async () => {
  const box = harness();
  await box.ask();
  await box.ask();
  assert.equal(box.timers.length, 1);
});

test('a restart accepted from the page skips the look: no update starts', async () => {
  const box = harness();
  box.update.restart_required = false;
  box.restartPending = true;
  await box.ask();
  assert.equal(box.calls.length, 0, 'an update that needs no restart waits as well');
  box.restartPending = false;
  await box.idle.tick();
  assert.equal(box.calls.length, 1, 'it goes on once nothing is pending');
});

test('any reason resets the quiet window and hides quiet_until', async () => {
  const box = harness();
  await box.ask();
  box.clock += QUIET - 1000;
  box.snapshot = busySnapshot;
  await box.idle.tick();
  assert.deepEqual(box.state().waiting_for, [{ code: 'terminal_running', count: 1 }]);
  assert.equal(box.state().quiet_until, null);
  box.snapshot = quietSnapshot;
  box.clock += 2000;
  await box.idle.tick();
  assert.equal(box.calls.length, 0, 'the window starts again');
  assert.deepEqual(box.state().waiting_for, []);
  box.clock += QUIET;
  await box.idle.tick();
  assert.equal(box.calls.length, 1);
});

test('the probe is read again immediately before applying', async () => {
  const box = harness();
  await box.ask();
  box.clock += QUIET;
  let reads = 0;
  box.snapshot = () => (reads++ === 0 ? quietSnapshot() : busySnapshot());
  await box.idle.tick();
  assert.equal(reads, 2);
  assert.equal(box.calls.length, 0);
  assert.equal(box.state().waiting_for[0].code, 'terminal_running');
});

test('no probe, or one that throws, means nothing restarts', async () => {
  const none = harness({ probe: false });
  await none.ask();
  none.clock += QUIET * 2;
  await none.idle.tick();
  assert.equal(none.calls.length, 0);
  assert.equal(none.state().last_error, 'IDLE_PROBE_UNAVAILABLE');
  const broken = harness();
  broken.snapshot = () => { throw new Error('boom'); };
  await broken.ask();
  broken.clock += QUIET * 2;
  await broken.idle.tick();
  assert.equal(broken.calls.length, 0);
  assert.equal(broken.state().last_error, 'IDLE_PROBE_FAILED');
});

test('frontend-only update: applied at once, whatever is going on, and the request ends', async () => {
  const box = harness();
  box.update.restart_required = false;
  box.snapshot = busySnapshot;
  box.result = async () => ({ stage: 'completed', remote_version: '2.0.0' });
  await box.ask();
  assert.deepEqual(box.calls, [{ expectNoRestart: true }]);
  assert.equal(box.state().requested, false, 'done: nothing keeps waiting');
  assert.equal(box.cleared, 1, 'the timer is stopped');
});

test('an unknown restart_required goes through the gate', async () => {
  const box = harness();
  delete box.update.restart_required;
  box.snapshot = busySnapshot;
  await box.ask();
  assert.equal(box.calls.length, 0);
});

test('a target that starts to need a restart is not a failure', async () => {
  const box = harness();
  box.update.restart_required = false;
  box.fail('UPDATE_NEEDS_RESTART');
  await box.ask();
  assert.equal(box.state().last_error, null);
  assert.equal(box.state().state, 'waiting');
});

test('a dirty worktree stops for that version at once', async () => {
  const box = harness();
  box.update.restart_required = false;
  box.fail('WORKTREE_DIRTY');
  await box.ask();
  assert.equal(box.state().state, 'gave_up');
  assert.equal(box.state().last_error, 'WORKTREE_DIRTY');
  box.clock += INTERVAL * 5;
  await box.idle.tick();
  assert.equal(box.calls.length, 1);
});

test('other failures retry at most three times, one interval apart', async () => {
  const box = harness();
  box.update.restart_required = false;
  box.fail('NPM_INSTALLING_FAILED');
  await box.ask();
  assert.equal(box.calls.length, 1);
  box.clock += INTERVAL - 1;
  await box.idle.tick();
  assert.equal(box.calls.length, 1, 'not before one interval');
  assert.equal(box.state().state, 'waiting');
  for (let attempt = 2; attempt <= MAX_ATTEMPTS + 2; attempt += 1) {
    box.clock += INTERVAL + 1;
    await box.idle.tick();
  }
  assert.equal(box.calls.length, MAX_ATTEMPTS);
  assert.equal(box.state().state, 'gave_up');
});

test('a retry is spaced even when the quiet window is already over', async () => {
  const box = harness();
  box.fail('NPM_INSTALLING_FAILED');
  await box.ask();
  box.clock += QUIET;
  await box.idle.tick();
  assert.equal(box.calls.length, 1);
  assert.equal(box.state().quiet_until, null, 'the attempt restarted the window');
  const failedAt = box.clock;
  await box.idle.tick();
  box.clock += QUIET;
  await box.idle.tick();
  assert.equal(box.calls.length, 1, 'quiet again, but one interval has not passed');
  assert.equal(box.state().quiet_until, new Date(failedAt + INTERVAL).toISOString());
});

test('a newer remote version starts a new count', async () => {
  const box = harness();
  box.update.restart_required = false;
  box.fail('WORKTREE_DIRTY');
  await box.ask();
  assert.equal(box.state().state, 'gave_up');
  box.update.remote_version = '2.0.1';
  assert.equal(box.state().state, 'waiting');
  await box.idle.tick();
  assert.equal(box.calls.length, 2);
});

test('an update from the page in progress stops the wait and is left alone', async () => {
  const box = harness();
  await box.ask();
  box.applying = true;
  box.clock += QUIET * 2;
  await box.idle.tick();
  assert.equal(box.calls.length, 0);
  assert.equal(box.state().quiet_until, null);
  box.applying = false;
  await box.idle.tick();
  assert.equal(box.calls.length, 0, 'the window starts again');
});

test('nothing to update answers false and starts nothing; a request ends when nothing is left', async () => {
  const current = harness();
  current.update = { status: 'current' };
  assert.equal(current.idle.request(), false);
  assert.equal(current.state().requested, false);
  assert.equal(current.timers.length, 0);
  const box = harness();
  await box.ask();
  box.update = { status: 'current' };
  await box.idle.tick();
  assert.equal(box.state().requested, false);
  assert.equal(box.state().state, 'idle');
  assert.equal(box.cleared, 1);
});

test('unsupervised or without version checks: refused with its reason, nothing applied', async () => {
  const bare = harness({ supervisor: null });
  assert.throws(() => bare.idle.request(), error => error.message === 'AUTO_UPDATE_UNSUPPORTED' && error.reason === 'NO_PROCESS_MANAGER' && error.statusCode === 409);
  assert.equal(bare.state().state, 'unsupported');
  assert.equal(bare.state().supported, false);
  const off = harness({ checksEnabled: false });
  assert.throws(() => off.idle.request(), error => error.reason === 'CHECKS_DISABLED');
  assert.equal(off.state().unsupported_reason, 'CHECKS_DISABLED');
  assert.equal(bare.calls.length + off.calls.length, 0);
});

// Code on disk that is newer than the running process: status restart_pending with the target a restart would load.
function pendingHarness(overrides = {}) {
  const box = harness(overrides);
  box.update = { status: 'restart_pending', local_version: '2.0.0', remote_version: '2.0.0', restart_target: 'abc123' };
  return box;
}

test('restart pending: a request restarts after the quiet window, through the restart injected for it', async () => {
  const box = pendingHarness();
  assert.equal(box.state().requested, false);
  assert.equal(box.state().state, 'idle');
  await box.ask();
  assert.equal(box.state().state, 'waiting');
  assert.equal(box.state().action, 'restart');
  assert.equal(box.state().quiet_until, new Date(box.clock + QUIET).toISOString());
  box.clock += QUIET - 1;
  await box.idle.tick();
  assert.equal(box.restarts.length, 0);
  box.clock += 1;
  await box.idle.tick();
  assert.deepEqual(box.restarts, [{ target: 'abc123' }]);
  assert.equal(box.calls.length, 0, 'no update is applied');
  assert.equal(box.state().state, 'applying');
  assert.equal(box.state().action, 'restart');
});

test('restart pending: any idle reason resets the quiet window', async () => {
  const reasons = [
    { terminals: [{ state: 'running', subagents: 0, foreground: ['zsh'], shell: 'zsh' }], inputs: [] },
    { terminals: [{ state: 'idle', subagents: 2, foreground: ['zsh'], shell: 'zsh' }], inputs: [] },
    { terminals: [{ state: 'idle', subagents: 0, foreground: ['vim'], shell: 'zsh' }], inputs: [] },
    { terminals: [], inputs: [Number.MAX_SAFE_INTEGER] },
  ];
  for (const snapshot of reasons) {
    const box = pendingHarness();
    await box.ask();
    box.clock += QUIET - 1000;
    box.snapshot = () => snapshot;
    await box.idle.tick();
    assert.equal(box.state().waiting_for.length, 1, JSON.stringify(snapshot));
    assert.equal(box.state().quiet_until, null);
    box.snapshot = quietSnapshot;
    box.clock += 2000;
    await box.idle.tick();
    assert.equal(box.restarts.length, 0, 'the window starts again');
    box.clock += QUIET;
    await box.idle.tick();
    assert.equal(box.restarts.length, 1);
  }
});

test('restart pending: a target that is no longer pending at the last check is left alone', async () => {
  const box = pendingHarness();
  box.restartResult = async () => ({ stage: 'stale' });
  await box.ask();
  box.clock += QUIET;
  await box.idle.tick();
  assert.equal(box.restarts.length, 1);
  assert.equal(box.state().state, 'waiting');
});

test('restart pending: a failed preparation (npm ci, node-pty) gives up for that target without restarting again', async () => {
  for (const code of ['NPM_INSTALLING_FAILED', 'NODE_PTY_LOAD_FAILED']) {
    const box = pendingHarness();
    box.restartResult = async () => { throw new Error(code); };
    await box.ask();
    box.clock += QUIET;
    await box.idle.tick();
    assert.equal(box.restarts.length, 1);
    assert.equal(box.state().state, 'gave_up');
    assert.equal(box.state().action, 'restart');
    assert.equal(box.state().last_error, code);
    box.clock += QUIET * 10;
    await box.idle.tick();
    await box.idle.tick();
    assert.equal(box.restarts.length, 1, 'never again for this target');
    box.update.restart_target = 'def456';
    assert.equal(box.state().state, 'waiting', 'a new target starts new');
  }
});

test('restart pending: a busy lock or a restart from the page meanwhile is not a failure', async () => {
  const box = pendingHarness();
  box.restartResult = async () => { throw new Error('RESTART_PENDING'); };
  await box.ask();
  box.clock += QUIET;
  await box.idle.tick();
  assert.equal(box.restarts.length, 1);
  assert.equal(box.state().state, 'waiting');
  assert.equal(box.state().last_error, null);
});

test('restart pending: an available update takes precedence, and its quiet window does not carry over to a restart', async () => {
  const box = pendingHarness();
  box.update = { status: 'available', remote_version: '3.0.0', local_version: '2.0.0', restart_target: 'abc123', restart_required: true };
  await box.ask();
  assert.equal(box.state().action, 'update');
  box.clock += QUIET - 1;
  box.update = { status: 'restart_pending', local_version: '2.0.0', remote_version: '2.0.0', restart_target: 'abc123' };
  await box.idle.tick();
  box.clock += 1;
  await box.idle.tick();
  assert.equal(box.restarts.length, 0, 'a fresh window for the restart');
  box.update = { status: 'available', remote_version: '3.0.0', restart_required: true };
  await box.idle.tick();
  box.clock += QUIET;
  await box.idle.tick();
  assert.equal(box.calls.length, 1);
  assert.equal(box.restarts.length, 0);
});

test('detectSupervisor believes the environment only with proof of how the process started', () => {
  const facts = { hasIpc: false, ppid: 500, platform: 'linux', readFile: () => { throw new Error('no such file'); } };
  assert.equal(detectSupervisor({ ...facts, env: {} }), null);
  assert.equal(detectSupervisor({ ...facts, env: { pm_id: '0' }, hasIpc: true }), 'pm2');
  assert.equal(detectSupervisor({ ...facts, env: { pm_id: '0' } }), null, 'inherited from a terminal of a PM2 service');
  assert.equal(detectSupervisor({ ...facts, env: { pm_id: '0', autorestart: 'false' }, hasIpc: true }), null);
  assert.equal(detectSupervisor({ ...facts, env: { INVOCATION_ID: 'x' }, readFile: () => 'systemd\n' }), 'systemd');
  assert.equal(detectSupervisor({ ...facts, env: { INVOCATION_ID: 'x' }, readFile: () => 'zsh\n' }), null, 'inherited from a shell');
  const mac = { ...facts, platform: 'darwin', ppid: 1 };
  assert.equal(detectSupervisor({ ...mac, env: { XPC_SERVICE_NAME: 'com.tagent.client' } }), 'launchd');
  assert.equal(detectSupervisor({ ...mac, ppid: 700, env: { XPC_SERVICE_NAME: 'com.tagent.client' } }), null);
  assert.equal(detectSupervisor({ ...mac, env: { XPC_SERVICE_NAME: '0' } }), null);
  assert.equal(detectSupervisor({ ...mac, env: { XPC_SERVICE_NAME: 'application.com.apple.Terminal.1' } }), null);
  assert.equal(detectSupervisor({ ...mac, env: {} }), null);
});

// The real update manager with its git, npm, database and exit mocked, as in update-no-restart.test.js.
const filename = require.resolve('../services/update-manager');
const realRequire = createRequire(filename);
let bootCounter = 0;
function loadManager(world) {
  const remote = { ...require('../VERSION.json'), app_version: world.remoteVersion || '99.0.0' };
  const mocks = {
    fs: { ...fs, mkdirSync() {} },
    child_process: { execFileSync: () => 'running' },
    '../db': {
      prepare: sql => ({
        get: key => (world.rows.has(key) ? { value: world.rows.get(key) } : undefined),
        run: (key, value) => { assert.match(sql, /INSERT INTO system_state/); world.rows.set(key, value); },
      }),
      backup: async () => {},
    },
    // One boot id per loaded manager: loading it again simulates the restart of the process (the real lib/boot-id.js holds one id per process).
    '../lib/boot-id': { bootId: `boot-${++bootCounter}` },
    '../config': { gitRemote: 'origin', gitBranch: 'main', updateCheckEnabled: true, updateCheckIntervalMs: INTERVAL, updateCheckStartupDelayMs: 1000, updateIdleQuietMs: QUIET },
    '../lib/update-command': { logUpdate() {}, recentLog: () => [], clearLog() {}, runUpdateCommand: async (file, args) => {
      world.commands.push([file, ...args]);
      if (file.startsWith('npm') && world.npmFails) throw new Error('NPM_INSTALLING_FAILED');
      if (file === process.execPath && world.ptyFails) throw new Error('NODE_PTY_LOAD_FAILED');
      if (file !== 'git') return '';
      if (args[0] === 'show') return JSON.stringify(remote);
      if (args[0] === 'diff' && world.diffFails) throw new Error('GIT_DIFF_FAILED');
      if (args[0] === 'diff') return args.includes('package-lock.json') ? world.lock || '' : world.changed;
      if (args[0] === 'rev-list') return '0 1';
      if (args[0] === 'rev-parse') return world.head || 'running';
      return '';
    }, runWithProgress: (label, run) => run(() => {}) },
    '../lib/data-home': { prepare: () => ({ backupsDir: path.join(require('node:os').tmpdir(), 'update-when-idle-backups') }) },
    '../lib/git-update-workspace': {
      prepareWorkspace: async (git, force) => { world.prepared.push(force); return null; },
      trackedChanges: async () => world.dirty,
      dirtyError: changes => Object.assign(new Error('WORKTREE_DIRTY'), { details: changes.join(',') }),
    },
  };
  const context = {
    require: name => mocks[name] || realRequire(name), module: { exports: {} }, __dirname: path.dirname(filename),
    process: { env: { pm_id: '0' }, send() {}, ppid: 2, platform: process.platform, execPath: process.execPath },
    setTimeout: (fn, delay) => { world.timers.push(delay); return { unref() {} }; },
    setInterval: (fn, delay) => { world.intervals.set(delay, fn); return { unref() {} }; },
    console,
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context);
  return context.module.exports;
}
const newWorld = changed => ({ rows: new Map(), commands: [], timers: [], intervals: new Map(), prepared: [], dirty: [], changed });
// Versions are equal and HEAD has server code the running commit lacks: restart_pending.
const pendingWorld = (over = {}) => ({ ...newWorld('services/x.js'), remoteVersion: require('../VERSION.json').app_version, head: 'head-1', ...over });
const afterQuiet = async tick => {
  const realNow = Date.now;
  Date.now = () => realNow() + QUIET + 1000;
  try { tick(); await flush(); } finally { Date.now = realNow; }
};
const flush = async () => { for (let i = 0; i < 50; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const ran = (world, command) => world.commands.some(entry => entry.includes(command));

test('update manager: a version that needs a restart is never applied by itself', async () => {
  for (const changed of ['services/x.js']) {
    const world = newWorld(changed);
    const manager = loadManager(world);
    manager.setIdleProbe(() => quietSnapshot());
    manager.start();
    await manager.check();
    await flush();
    await afterQuiet(() => {});
    const status = manager.publicState();
    assert.equal(status.status, 'available');
    assert.equal(ran(world, 'merge'), false, 'nothing is merged');
    assert.equal(world.intervals.has(TICK_MS), false, 'no idle timer exists');
    assert.equal(world.commands.some(entry => entry[0].startsWith('npm')), false);
    assert.deepEqual(world.timers.filter(delay => delay === 750), [], 'no exit is scheduled');
    assert.equal(status.update_when_idle.requested, false);
    assert.equal(status.update_when_idle.state, 'idle');
    assert.equal('auto_update' in status, false);
  }
});

test('update manager: a version that needs no restart is applied by itself, without an exit', async () => {
  const world = newWorld('public/js/app.js');
  const manager = loadManager(world);
  manager.start();
  await manager.check();
  await flush();
  assert.equal(ran(world, 'merge'), true);
  assert.equal(world.commands.some(entry => entry[0].startsWith('npm')), false);
  assert.deepEqual(world.timers.filter(delay => delay === 750), [], 'no exit is scheduled');
});

test('update manager: "Update all" for a frontend-only update applies it without a restart', async () => {
  const world = newWorld('public/js/app.js');
  const manager = loadManager(world);
  manager.setIdleProbe(() => quietSnapshot());
  const answer = await manager.updateWhenIdle();
  await flush();
  assert.equal(answer.requested, true);
  assert.equal(manager.publicState().status, 'current');
  assert.equal(ran(world, 'merge'), true);
  assert.equal(world.commands.some(entry => entry[0].startsWith('npm')), false);
  assert.deepEqual(world.timers, [], 'no exit is scheduled');
  assert.deepEqual(world.prepared, [false], 'never forced');
});

test('update manager: "Update all" for an update that needs a restart waits for the quiet window, then restarts', async () => {
  const world = newWorld('services/x.js');
  const manager = loadManager(world);
  manager.setIdleProbe(() => quietSnapshot());
  const answer = await manager.updateWhenIdle();
  assert.equal(answer.requested, true);
  assert.equal(answer.update_when_idle.state, 'waiting');
  await flush();
  assert.equal(ran(world, 'merge'), false, 'the quiet window is still running');
  assert.notEqual(manager.publicState().update_when_idle.quiet_until, null);
  await afterQuiet(world.intervals.get(TICK_MS));
  assert.equal(ran(world, 'merge'), true);
  assert.deepEqual(world.prepared, [false], 'never forced');
  assert.deepEqual(world.timers, [750], 'the exit is scheduled');
  assert.equal(manager.publicState().update_when_idle.state, 'applying');
  const next = loadManager(world).publicState();
  assert.equal(next.status, 'current');
  assert.equal(next.update_when_idle.requested, false, 'the new process has no request');
  assert.equal(next.update_when_idle.state, 'idle');
});

test('update manager: a dirty worktree stops "Update all" and force is not used', async () => {
  const world = newWorld('public/js/app.js');
  world.dirty = ['server.js'];
  const manager = loadManager(world);
  manager.setIdleProbe(() => quietSnapshot());
  await manager.updateWhenIdle();
  await flush();
  const status = manager.publicState();
  assert.equal(status.status, 'blocked');
  assert.equal(status.update_when_idle.state, 'gave_up');
  assert.equal(status.update_when_idle.last_error, 'WORKTREE_DIRTY');
  assert.deepEqual(world.prepared, []);
});

test('update manager: a nothing-to-update request answers requested false', async () => {
  const world = newWorld('public/js/app.js');
  world.remoteVersion = require('../VERSION.json').app_version;
  const manager = loadManager(world);
  const answer = await manager.updateWhenIdle();
  assert.equal(answer.requested, false);
  assert.equal(answer.update_when_idle.requested, false);
});

test('update manager: nothing of the removed automatic update is left in its interface', () => {
  const manager = loadManager(newWorld('public/js/app.js'));
  assert.equal('auto_update' in manager.publicState(), false);
  for (const name of ['setAutoUpdateEnabled', 'exportForSync', 'importFromSync', 'AUTO_SYNC_GROUP']) assert.equal(name in manager, false, name);
});

test('update manager: restart pending restarts through server-restart after npm ci when the lock file changed', async () => {
  const world = pendingWorld({ lock: 'package-lock.json' });
  const manager = loadManager(world);
  manager.setIdleProbe(() => quietSnapshot());
  await manager.check();
  const before = manager.publicState();
  assert.equal(before.status, 'restart_pending');
  assert.equal(before.restart_target, 'head-1');
  assert.equal(before.update_when_idle.state, 'idle', 'nothing restarts by itself');
  const answer = await manager.updateWhenIdle();
  assert.equal(answer.requested, true);
  assert.equal(answer.update_when_idle.action, 'restart');
  assert.equal(answer.update_when_idle.state, 'waiting');
  world.timers.length = 0;
  const tick = world.intervals.get(TICK_MS);
  await flush();
  assert.equal(world.commands.some(entry => entry[0].startsWith('npm')), false, 'the quiet window is still running');
  await afterQuiet(tick);
  const npm = world.commands.findIndex(entry => entry[0].startsWith('npm'));
  const pty = world.commands.findIndex(entry => entry[0] === process.execPath);
  assert.ok(npm >= 0 && world.commands[npm].includes('ci'), 'npm ci ran');
  assert.deepEqual(world.commands[npm].slice(1), ['ci', '--omit=dev', '--ignore-scripts=false'], 'the same production-only install as an update');
  assert.ok(pty > npm, 'node-pty is checked after npm ci');
  assert.equal(ran(world, 'merge'), false, 'nothing is merged');
  assert.deepEqual(world.timers, [750], 'the exit of lib/server-restart.js is scheduled');
  assert.equal(manager.restartPending(), true, 'pending() blocks updates until the exit');
  await assert.rejects(manager.apply(), /RESTART_PENDING/);
  const status = manager.publicState();
  assert.equal(status.stage, 'restarting');
  assert.equal(status.update_when_idle.state, 'applying');
  assert.equal(status.update_when_idle.action, 'restart');
  const next = loadManager(world).publicState();
  assert.equal(next.status, 'current');
  assert.notEqual(next.boot_id, manager.bootId);
});

test('update manager: restart pending without a lock file change skips npm ci', async () => {
  const world = pendingWorld();
  const manager = loadManager(world);
  manager.setIdleProbe(() => quietSnapshot());
  await manager.check();
  await manager.updateWhenIdle();
  world.timers.length = 0;
  const tick = world.intervals.get(TICK_MS);
  await flush();
  await afterQuiet(tick);
  assert.equal(world.commands.some(entry => entry[0].startsWith('npm')), false);
  assert.ok(world.commands.some(entry => entry[0] === process.execPath), 'node-pty is still checked');
  assert.deepEqual(world.timers, [750]);
});

test('update manager: a failed npm ci or node-pty check gives up without a restart', async () => {
  for (const [over, code] of [[{ lock: 'package-lock.json', npmFails: true }, 'NPM_INSTALLING_FAILED'], [{ ptyFails: true }, 'NODE_PTY_LOAD_FAILED']]) {
    const world = pendingWorld(over);
    const manager = loadManager(world);
    manager.setIdleProbe(() => quietSnapshot());
    await manager.check();
    await manager.updateWhenIdle();
    world.timers.length = 0;
    const tick = world.intervals.get(TICK_MS);
    await flush();
    await afterQuiet(tick);
    assert.deepEqual(world.timers, [], `${code}: no exit is scheduled`);
    assert.equal(manager.restartPending(), false);
    const status = manager.publicState();
    assert.equal(status.status, 'restart_pending', 'the old code keeps running and the status says so');
    assert.equal(status.error, code);
    assert.equal(status.update_when_idle.state, 'gave_up');
    assert.equal(status.update_when_idle.action, 'restart');
    assert.equal(status.update_when_idle.last_error, code);
  }
});

test('update manager: HEAD moved since the check, or git cannot tell: no restart', async () => {
  for (const change of [world => { world.head = 'head-2'; }, world => { world.changed = null; world.diffFails = true; }]) {
    const world = pendingWorld();
    const manager = loadManager(world);
    manager.setIdleProbe(() => quietSnapshot());
    await manager.check();
    await manager.updateWhenIdle();
    world.timers.length = 0;
    const tick = world.intervals.get(TICK_MS);
    await flush();
    change(world);
    await afterQuiet(tick);
    assert.deepEqual(world.timers, []);
    assert.equal(world.commands.some(entry => entry[0] === process.execPath), false, 'nothing was prepared');
    assert.equal(manager.publicState().update_when_idle.state, 'waiting', 'the next check decides again');
  }
});

test('update manager: a restart accepted from the page stops the restart that waited', async () => {
  const world = pendingWorld();
  const manager = loadManager(world);
  manager.setIdleProbe(() => quietSnapshot());
  await manager.check();
  await manager.updateWhenIdle();
  world.timers.length = 0;
  const tick = world.intervals.get(TICK_MS);
  await flush();
  manager.requestRestart();
  world.commands.length = 0;
  await afterQuiet(tick);
  assert.deepEqual(world.timers, [750], 'only the exit of the restart from the page');
  assert.equal(world.commands.some(entry => entry[0] === process.execPath), false, 'nothing was prepared');
});

function routeApp(stubs) {
  const express = require('express');
  const targets = { '../services/update-manager': stubs.updates, '../middleware/auth': (req, res, next) => next() };
  const saved = new Map();
  for (const [name, exports] of Object.entries(targets)) {
    const resolved = require.resolve(name);
    saved.set(resolved, require.cache[resolved]);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  }
  const routerPath = require.resolve('../routes/system');
  delete require.cache[routerPath];
  const router = require('../routes/system');
  delete require.cache[routerPath];
  for (const [resolved, entry] of saved) {
    if (entry) require.cache[resolved] = entry; else delete require.cache[resolved];
  }
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = stubs.session; next(); });
  app.use('/api/system', router);
  return app;
}

test('routes: POST /api/system/update-when-idle needs an admin and a confirmation; the switch route is gone', async () => {
  let asked = 0;
  const stubs = { session: {}, updates: { updateWhenIdle: async () => { asked += 1; return { status: 'available', requested: true }; }, publicState: () => ({ status: 'idle' }) } };
  const server = http.createServer(routeApp(stubs));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/api/system/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let response = await post('update-when-idle', { confirm: true });
    assert.equal(response.status, 403);
    assert.equal(asked, 0);
    stubs.session.user = { login: 'local' };
    response = await post('update-when-idle', {});
    assert.equal(response.status, 400);
    assert.equal(asked, 0);
    response = await post('update-when-idle', { confirm: true });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'available', requested: true, is_update_admin: true });
    assert.equal(asked, 1);
    response = await post('auto-update', { enabled: true });
    assert.equal(response.status, 404, 'the switch no longer exists');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
