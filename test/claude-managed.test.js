// T-Agent's own copy of Claude Code (lib/claude-managed.js; "Claude Code of T-Agent" in docs/design/agent-homes.md): where it lives, the choice between it and the
// system's `claude`, the operator's overrides, and the install (with a replaced `npm`: nothing is downloaded here).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const managed = require('../lib/claude-managed');
const { createUpdater, START_DELAY_MS, RETRY_MS, DAILY_MS } = require('../lib/claude-managed-update');

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-managed-')));
const fillPrefix = (dir, version) => {
  fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', managed.PACKAGE), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', managed.PACKAGE, 'package.json'), JSON.stringify({ name: managed.PACKAGE, version }));
  fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'claude'), '#!/bin/sh\necho fake\n', { mode: 0o755 });
};
const fakeInstall = (home, version) => fillPrefix(managed.managedDir({ home }), version); // the layout from before versions/
const runFill = version => async (file, args) => { fillPrefix(args[2], version); return { error: null, stdout: '', stderr: '' }; };
// A clock for the updater: the timers that wait, run by hand.
const clock = () => {
  const waiting = [];
  return {
    waiting,
    setTimer: (run, delay) => { const timer = { run, delay, unref() { timer.unreffed = true; } }; waiting.push(timer); return timer; },
    clearTimer: timer => { const at = waiting.indexOf(timer); if (at >= 0) waiting.splice(at, 1); },
  };
};
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('the folder, the version and the program of the install; nothing installed is nothing', () => {
  const home = temp();
  try {
    assert.equal(managed.managedDir({ home }), path.join(home, '.config', 't-agent', 'claude-cli'));
    assert.equal(managed.binaryPath({ home }), null);
    assert.equal(managed.installedVersion({ home }), '');
    assert.equal(managed.preferredPath({ home, env: {} }), null);
    fakeInstall(home, '2.1.336');
    assert.equal(managed.installedVersion({ home }), '2.1.336');
    assert.equal(managed.binaryPath({ home }), path.join(managed.managedDir({ home }), 'node_modules', '.bin', 'claude'));
    assert.equal(managed.preferredPath({ home, env: {} }), managed.binaryPath({ home }), 'installed and not switched off: it is the one to use');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the person can choose the system\'s claude, and an operator\'s own CLAUDE_PATH or CLAUDE_CONFIG_DIR wins over the install', () => {
  const home = temp();
  try {
    fakeInstall(home, '2.1.336');
    assert.equal(managed.sourceChoice({ home }), 'managed', 'the default');
    assert.equal(managed.setSourceChoice('system', { home }), 'system');
    assert.equal(managed.sourceChoice({ home }), 'system');
    assert.equal(managed.preferredPath({ home, env: {} }), null);
    managed.setSourceChoice('managed', { home });
    assert.ok(managed.preferredPath({ home, env: {} }));
    assert.equal(managed.preferredPath({ home, env: { CLAUDE_PATH: '/opt/claude' } }), null, 'CLAUDE_PATH names the program');
    assert.equal(managed.preferredPath({ home, env: { CLAUDE_CONFIG_DIR: '/srv/claude-home' } }), null, 'an operator\'s own home is theirs');
    assert.throws(() => managed.setSourceChoice('other', { home }), /INVALID_CLAUDE_SOURCE/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('install: runs npm into its own folder at the pinned version, checks the result, and runs one at a time', async () => {
  const home = temp();
  try {
    const calls = [];
    const run = async (file, args, options) => {
      calls.push({ file, args, cwd: options.cwd, env: options.env });
      fillPrefix(args[2], managed.PINNED_VERSION);
      await new Promise(resolve => setTimeout(resolve, 20));
      return { error: null, stdout: '', stderr: '' };
    };
    const [one, two] = [managed.install({ home, run, env: { PATH: '/bin' } }), managed.install({ home, run })];
    assert.equal(managed.isInstalling(), true);
    assert.deepEqual(await one, { version: managed.PINNED_VERSION });
    assert.deepEqual(await two, { version: managed.PINNED_VERSION });
    assert.equal(calls.length, 1, 'the second call got the install that runs');
    assert.equal(calls[0].file, 'npm');
    const prefix = managed.activeDir({ home });
    assert.equal(path.dirname(prefix), path.join(managed.managedDir({ home }), 'versions'), 'a folder of its own');
    assert.deepEqual(calls[0].args.slice(0, 3), ['install', '--prefix', prefix]);
    assert.equal(calls[0].args.at(-1), `${managed.PACKAGE}@${managed.PINNED_VERSION}`);
    assert.equal(calls[0].cwd, prefix);
    assert.equal(managed.isInstalling(), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(prefix, 'package.json'), 'utf8')).private, true, 'the folder is a project of its own');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('install failures say why in English: no npm, a failed npm, a program that is missing; a bad version is refused', async () => {
  const home = temp();
  try {
    await assert.rejects(managed.install({ home, run: async () => ({ error: Object.assign(new Error('x'), { code: 'ENOENT' }), stdout: '', stderr: '' }) }), error => error.code === 'NPM_NOT_FOUND' && /npm was not found/.test(error.message));
    await assert.rejects(managed.install({ home, run: async () => ({ error: new Error('x'), stdout: '', stderr: 'npm ERR! network request failed\nnpm ERR! offline' }) }), error => error.code === 'CLAUDE_INSTALL_FAILED' && /network request failed/.test(error.message));
    await assert.rejects(managed.install({ home, run: async () => ({ error: null, stdout: '', stderr: '' }) }), error => error.code === 'CLAUDE_INSTALL_INCOMPLETE');
    await assert.rejects(managed.install({ home, version: '1.0; rm -rf /' }), /INVALID_CLAUDE_VERSION/);
    assert.equal(managed.isInstalling(), false, 'a failure frees the next try');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('an install goes beside the one in use and is switched to by a rename; the one before stays until the next install, older ones go', async () => {
  const home = temp();
  try {
    fakeInstall(home, '2.1.1');
    const root = managed.managedDir({ home });
    const flat = managed.binaryPath({ home });
    let during;
    await managed.install({ home, version: '2.1.2', run: async (file, args) => {
      during = [managed.installedVersion({ home }), managed.binaryPath({ home })];
      return runFill('2.1.2')(file, args);
    } });
    assert.deepEqual(during, ['2.1.1', flat], 'the old one stays usable while npm runs');
    assert.equal(managed.installedVersion({ home }), '2.1.2');
    const second = managed.binaryPath({ home });
    assert.ok(fs.existsSync(flat), 'the previous folder is kept');
    await managed.install({ home, version: '2.1.3', run: runFill('2.1.3') });
    assert.ok(fs.existsSync(second));
    assert.ok(!fs.existsSync(path.join(root, 'node_modules')), 'the one before the previous is removed');
    await assert.rejects(managed.install({ home, version: '2.1.4', run: async () => ({ error: new Error('x'), stdout: '', stderr: 'offline' }) }));
    assert.equal(managed.installedVersion({ home }), '2.1.3', 'a failed install changes nothing');
    assert.equal(fs.readdirSync(path.join(root, 'versions')).length, 2, 'and leaves no folder');
    await managed.install({ home, version: '2.1.4', run: runFill('2.1.4') });
    assert.ok(!fs.existsSync(second));
    assert.equal(fs.readdirSync(path.join(root, 'versions')).length, 2);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the automatic update: only a copy at another version, chosen, not overridden, with the switch on', async () => {
  const home = temp();
  try {
    let installs = 0;
    const made = (env = {}) => createUpdater({ home, env, install: async () => { installs += 1; }, log: () => {} });
    assert.equal(await made().check(), false, 'no copy: no first install by itself');
    fakeInstall(home, managed.PINNED_VERSION);
    assert.equal(await made().check(), false, 'at the pinned version');
    fakeInstall(home, '2.1.1');
    assert.equal(await made({ CLAUDE_PATH: '/opt/claude' }).check(), false);
    assert.equal(await made({ CLAUDE_CONFIG_DIR: '/srv/claude' }).check(), false);
    managed.setSourceChoice('system', { home });
    assert.equal(await made().check(), false);
    managed.setSourceChoice('managed', { home });
    assert.equal(managed.autoUpdate({ home }), true, 'on by default');
    managed.setAutoUpdate(false, { home });
    assert.equal(await made().check(), false);
    assert.throws(() => managed.setAutoUpdate('no', { home }), /INVALID_CLAUDE_AUTO_UPDATE/);
    managed.setAutoUpdate(true, { home });
    assert.equal(installs, 0);
    assert.equal(await made().check(), true);
    assert.equal(installs, 1);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('start waits a few seconds, installs once, logs the versions, and a press at the same time joins the run', async () => {
  const home = temp();
  try {
    fakeInstall(home, '2.1.1');
    const time = clock();
    const lines = [];
    let calls = 0;
    const updater = createUpdater({ home, env: {}, ...time, log: line => lines.push(line),
      install: options => managed.install({ ...options, run: async (file, args) => { calls += 1; await settle(); return runFill(managed.PINNED_VERSION)(file, args); } }) });
    updater.recheck();
    assert.equal(calls, 0, 'nothing before start');
    updater.start();
    updater.start();
    assert.deepEqual(time.waiting.map(timer => [timer.delay, timer.unreffed]), [[START_DELAY_MS, true]]);
    assert.equal(calls, 0);
    time.waiting.shift().run();
    assert.equal(updater.installing(), true);
    await updater.update();
    await settle();
    assert.equal(calls, 1, 'one npm run');
    assert.equal(managed.installedVersion({ home }), managed.PINNED_VERSION);
    assert.equal(time.waiting.length, 0, 'no further timer');
    assert.deepEqual(lines, [`Claude Code: updating T-Agent's copy from 2.1.1 to ${managed.PINNED_VERSION}.`, `Claude Code: T-Agent's copy is now ${managed.PINNED_VERSION}.`]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('after a failure: one try after 6 hours, then every 24 hours, until it is no longer wanted', async () => {
  const home = temp();
  try {
    fakeInstall(home, '2.1.1');
    const time = clock();
    const lines = [];
    let calls = 0;
    const updater = createUpdater({ home, env: {}, ...time, log: line => lines.push(line),
      install: async () => { calls += 1; throw Object.assign(new Error('Claude Code could not be installed: offline at /secret/path'), { code: 'CLAUDE_INSTALL_FAILED' }); } });
    updater.start();
    for (const delay of [START_DELAY_MS, RETRY_MS, DAILY_MS, DAILY_MS]) {
      assert.deepEqual(time.waiting.map(timer => timer.delay), [delay]);
      time.waiting.shift().run();
      await settle();
    }
    assert.equal(calls, 4);
    assert.match(updater.failure(), /offline/);
    assert.equal(lines[1], `Claude Code: the update from 2.1.1 to ${managed.PINNED_VERSION} failed (CLAUDE_INSTALL_FAILED).`);
    managed.setAutoUpdate(false, { home });
    time.waiting.shift().run();
    await settle();
    assert.deepEqual([calls, time.waiting.length], [4, 0]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
