const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const filename = require.resolve('../services/update-manager');
const realRequire = createRequire(filename);

for (const changed of ['public/js/mobile.js', 'services/engine-tasks.js']) {
  test(`update execution chooses restart correctly for ${changed}`, async () => {
    const commands = [], timers = [];
    let backups = 0;
    const prunedAfter = [], protectedNames = [], logged = [];
    const remote = { ...require('../VERSION.json'), app_version: '99.0.0' };
    const mocks = {
      fs: { ...fs, mkdirSync() {} },
      child_process: { execFileSync: () => 'running' },
      '../db': { prepare: () => ({ get() {}, run() {} }), backup: async () => { backups++; } },
      '../config': { gitRemote: 'origin', gitBranch: 'main', updateCheckIntervalMs: 1000 },
      '../lib/update-command': { logUpdate(stage, message) { logged.push(message); }, recentLog: () => [], clearLog() {}, runUpdateCommand: async (file, args) => {
        commands.push([file, ...args]);
        if (file !== 'git') return '';
        if (args[0] === 'show') return JSON.stringify(remote);
        if (args[0] === 'diff') return changed;
        if (args[0] === 'rev-list') return '0 1';
        if (args[0] === 'rev-parse') return 'running';
        return '';
      },
      // Progress reporting is irrelevant to this test: run the command directly.
      runWithProgress: (label, run) => run(() => {}) },
      // The backup folder comes from the data folder; a test must never resolve the real ~/.tagent.
      '../lib/data-home': { prepare: () => ({ backupsDir: path.join(require('node:os').tmpdir(), 'update-no-restart-backups') }) },
      '../lib/backup-retention': { pruneBackups: (dir, options) => {
        prunedAfter.push(backups);
        protectedNames.push(...options.protect);
        return { removed: ['a.sqlite', 'a.sqlite-wal', 'b.sqlite'], kept: ['c.sqlite'] };
      } },
      '../lib/git-update-workspace': { prepareWorkspace: async () => null, trackedChanges: async () => [], dirtyError: changes => Object.assign(new Error('WORKTREE_DIRTY'), { details: changes.join(',') }) },
    };
    const context = { require: name => mocks[name] || realRequire(name), module: { exports: {} },
      __dirname: path.dirname(filename), process: { env: {}, platform: process.platform, execPath: process.execPath },
      setTimeout: (fn, delay) => { timers.push(delay); return { unref() {} }; }, console };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context);
    const state = await context.module.exports.apply();
    assert.equal(backups, 1);
    // Old backups are removed once, after the new one is written.
    assert.deepEqual(prunedAfter, [1]);
    assert.deepEqual(protectedNames, [path.basename(state.backup_path)]);
    assert.match(protectedNames[0], /^db-.+Z\.sqlite$/);
    assert.ok(logged.includes('Removed 2 older backups, kept 1'));
    assert.ok(commands.some(command => command[1] === 'merge'));
    const hot = changed.startsWith('public/');
    assert.equal(state.stage, hot ? 'completed' : 'restarting');
    assert.equal(commands.some(command => command[0].startsWith('npm')), !hot);
    assert.equal(timers.length, hot ? 0 : 1);
  });
}
