// A plain shell brought back by the restore after a service restart answers a command once a page attaches (real node-pty).
// See "Sessions after a service restart" in docs/design/terminals.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-restore-pty-'));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
const db = require('../db');
const tasks = require('../services/engine-tasks');
const terminal = require('../routes/terminal');

class Socket extends EventEmitter {
  readyState = 1;
  output = '';
  controls = [];
  send(data) { if (Buffer.isBuffer(data)) this.controls.push(JSON.parse(data.toString())); else this.output += data; }
  close() { this.readyState = 3; this.emit('close'); }
}
const until = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise(resolve => setTimeout(resolve, 25)); }
  return check();
};

test.after(() => {
  terminal.shutdownTerminals();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('a restored plain shell is live with no page, and answers a command after a page attaches', async () => {
  const task = tasks.createTask('owner', { title: 'pty restore' });
  const id = terminal.createTerminal(task.id).terminal_id;
  // As left behind by a service that stopped: remembered, with no shell running.
  db.prepare("INSERT INTO system_state (key, value, updated_at) VALUES ('live_terminals_v1', ?, CURRENT_TIMESTAMP)").run(JSON.stringify({ [`${task.id}:${id}`]: Date.now() - 1000 }));
  terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');
  const keep = setInterval(() => {}, 1000); // the restore timers are unref'd on purpose; this keeps the loop alive while the test waits
  const summary = terminal.restoreSessions({ intervalMs: 10, log() {} });
  assert.equal(summary.restoring, 1);
  assert.deepEqual(await summary.done, { started: 1, running: 0, failed: 0 });
  assert.deepEqual(terminal.liveTerminalIds(task.id), [id], 'the row is live with no page');
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${task.id}&terminalId=${id}&clientId=page&proto=2` }, { login: 'owner' });
  assert.ok(await until(() => ws.controls.some(message => message.type === 'history')));
  assert.equal(ws.controls.find(message => message.type === 'history').restored, true);
  ws.emit('message', Buffer.from('echo restored-$((20+22))\r'), false);
  assert.ok(await until(() => ws.output.includes('restored-42')), 'the shell answers');
  terminal.closeTaskTerminals(task.id);
  clearInterval(keep);
});
