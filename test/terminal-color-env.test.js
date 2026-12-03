// "Color in terminals" in docs/design/terminals.md: the service's own NO_COLOR / FORCE_COLOR / CLICOLOR_FORCE never reach a shell, and COLORTERM says true color.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-term-color-'));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.HOME = root;
const { terminalColorEnv } = require('../lib/terminal-color-env');
const db = require('../db');
const tasks = require('../test-support/older-tasks').olderTasks(require('../services/engine-tasks'), db);
const terminal = require('../routes/terminal');

test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('terminalColorEnv: the service color switches are dropped and COLORTERM is set', () => {
  const source = { PATH: '/usr/bin', NO_COLOR: '1', FORCE_COLOR: '1', CLICOLOR_FORCE: '1', CLICOLOR: '1', COLORTERM: '' };
  const next = terminalColorEnv(source);
  for (const name of ['NO_COLOR', 'FORCE_COLOR', 'CLICOLOR_FORCE']) assert.equal(Object.hasOwn(next, name), false, name);
  assert.equal(next.COLORTERM, 'truecolor');
  assert.equal(next.PATH, '/usr/bin');
  assert.equal(next.CLICOLOR, '1', 'other variables are left as they are');
  assert.equal(source.NO_COLOR, '1', 'the source is not changed');
});

test('a shell of the terminal route has color on every engine, even when the service was started with NO_COLOR', () => {
  const task = tasks.createTask('owner', { title: 'color' });
  const keys = ['NO_COLOR', 'FORCE_COLOR', 'CLICOLOR_FORCE', 'COLORTERM'];
  const before = Object.fromEntries(keys.map(name => [name, process.env[name]]));
  Object.assign(process.env, { NO_COLOR: '1', FORCE_COLOR: '1', CLICOLOR_FORCE: '1' });
  delete process.env.COLORTERM;
  try {
    for (const agent of [null, 'claude']) {
      const launch = terminal.terminalLaunch(task.id, `color-${agent || 'plain'}`, task.work_dir, { peer: false, agent });
      for (const name of ['NO_COLOR', 'FORCE_COLOR', 'CLICOLOR_FORCE']) assert.equal(Object.hasOwn(launch.env, name), false, `${agent || 'plain'}: ${name}`);
      assert.equal(launch.env.COLORTERM, 'truecolor');
      assert.equal(launch.env.TERM, 'xterm-256color');
    }
  } finally {
    for (const name of keys) { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; }
  }
});
