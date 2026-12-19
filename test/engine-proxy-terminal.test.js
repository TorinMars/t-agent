// The terminals of the engine proxy ("The engine proxy" in docs/design/vpn-engine-proxy.md): a shell started while the proxy is ready gets the proxy
// variables (a plain terminal, a Claude terminal and the run-as-another-user path), and a shell started after it left `ready` does not. A running
// terminal keeps the environment it was started with.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-proxy-terminal-'));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.TA_AGENT_BACKEND;
delete process.env.TA_CLAUDE_BACKEND;
const db = require('../db');
const tasks = require('../test-support/older-tasks').olderTasks(require('../services/engine-tasks'), db);
const terminal = require('../routes/terminal');
const { terminalEnvFor } = require('../lib/terminal-user');
const { createEngineProxy, NO_PROXY } = require('../lib/engine-proxy');

const task = tasks.createTask('owner', { title: 'proxy' });
test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const NAMES = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];

test('terminals started while the engine proxy is ready get the proxy variables; one started after it left does not; a running one keeps its own', () => {
  const before = Object.fromEntries(NAMES.map(name => [name, process.env[name]]));
  for (const name of NAMES) delete process.env[name];
  const engine = createEngineProxy({ env: process.env });
  try {
    const plainBefore = terminal.terminalLaunch(task.id, 'p0', task.work_dir, { peer: false });
    for (const name of NAMES) assert.equal(Object.hasOwn(plainBefore.env, name), false, `${name} before`);

    engine.activate(17890);
    const plain = terminal.terminalLaunch(task.id, 'p1', task.work_dir, { peer: false });
    const claude = terminal.terminalLaunch(task.id, 'p2', task.work_dir, { peer: false, agent: 'claude' });
    for (const launch of [plain, claude]) {
      assert.equal(launch.env.HTTPS_PROXY, 'http://127.0.0.1:17890');
      assert.equal(launch.env.http_proxy, 'http://127.0.0.1:17890');
      assert.equal(launch.env.ALL_PROXY, 'socks5h://127.0.0.1:17890');
      assert.equal(launch.env.NO_PROXY, NO_PROXY);
    }
    // The run-as-another-user path builds its environment from process.env too.
    const dropped = terminalEnvFor({ home: '/home/dev', name: 'dev' }, process.env);
    assert.equal(dropped.HTTPS_PROXY, 'http://127.0.0.1:17890');
    assert.equal(dropped.USER, 'dev');

    engine.deactivate();
    const after = terminal.terminalLaunch(task.id, 'p3', task.work_dir, { peer: false });
    for (const name of NAMES) assert.equal(Object.hasOwn(after.env, name), false, `${name} after`);
    assert.equal(plain.env.HTTPS_PROXY, 'http://127.0.0.1:17890', 'an environment that was built keeps what it had: a running shell is not changed');
  } finally {
    engine.deactivate();
    for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
