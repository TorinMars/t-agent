// T-Agent's own copy of Claude Code (lib/claude-managed.js; "Claude Code of T-Agent" in docs/design/agent-homes.md): where it lives, the choice between it and the
// system's `claude`, the operator's overrides, and the install (with a replaced `npm`: nothing is downloaded here).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const managed = require('../lib/claude-managed');

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-managed-')));
const fakeInstall = (home, version) => {
  const dir = managed.managedDir({ home });
  fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', managed.PACKAGE), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', managed.PACKAGE, 'package.json'), JSON.stringify({ name: managed.PACKAGE, version }));
  fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'claude'), '#!/bin/sh\necho fake\n', { mode: 0o755 });
};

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
      fakeInstall(home, managed.PINNED_VERSION);
      await new Promise(resolve => setTimeout(resolve, 20));
      return { error: null, stdout: '', stderr: '' };
    };
    const [one, two] = [managed.install({ home, run, env: { PATH: '/bin' } }), managed.install({ home, run })];
    assert.equal(managed.isInstalling(), true);
    assert.deepEqual(await one, { version: managed.PINNED_VERSION });
    assert.deepEqual(await two, { version: managed.PINNED_VERSION });
    assert.equal(calls.length, 1, 'the second call got the install that runs');
    assert.equal(calls[0].file, 'npm');
    assert.deepEqual(calls[0].args.slice(0, 3), ['install', '--prefix', managed.managedDir({ home })]);
    assert.equal(calls[0].args.at(-1), `${managed.PACKAGE}@${managed.PINNED_VERSION}`);
    assert.equal(calls[0].cwd, managed.managedDir({ home }));
    assert.equal(managed.isInstalling(), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(managed.managedDir({ home }), 'package.json'), 'utf8')).private, true, 'the folder is a project of its own');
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
