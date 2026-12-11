// TA_CLAUDE_SETTINGS of a new Claude terminal (routes/terminal.js claudeSettings) holds T-Agent's own parts only: the session hook, the activity
// hooks and, with peer file access, the peer permission. The shared Claude settings of the removed rules and skills sync are not injected any more:
// a claude-settings.json a receiver kept, and the old role row, add nothing. The real claude binary is never started here: node-pty is mocked.
// Throwaway HOME and data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-settings-'));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
delete process.env.CLAUDE_CONFIG_DIR;
const db = require('../db');
const tasks = require('../services/engine-tasks');
const { peerFsSettings } = require('../services/peer-fs-settings');
const STATE_KEY = 'rule_sync_v1'; // the row of the removed rules and skills sync, as an older version left it
const shells = [];
const terminalPath = path.resolve(__dirname, '../routes/terminal.js');
const mod = { exports: {} };
vm.runInNewContext(fs.readFileSync(terminalPath, 'utf8'), {
  module: mod, __dirname: path.dirname(terminalPath), process, console, URL,
  setInterval, clearInterval, Buffer,
  require(name) {
    if (name === '../lib/node-pty-runtime') return { repairSpawnHelperPermissions() {} };
    if (name === 'node-pty') return { spawn(shell, args, options) {
      const pty = { options, input: [], killed: false,
        onData(fn) { this.data = fn; }, onExit(fn) { this.exit = fn; },
        write(text) { this.input.push(text); }, pause() {}, resume() {}, resize() {},
        kill() { this.killed = true; this.exit(); },
      };
      shells.push(pty);
      return pty;
    } };
    return require(name.startsWith('.') ? path.resolve(path.dirname(terminalPath), name) : name);
  },
});
const terminal = mod.exports;
class Socket extends EventEmitter {
  readyState = 1;
  sent = [];
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.emit('close'); }
}
const task = tasks.createTask('owner', { title: 'claude settings' });
const ENDPOINT = 'http://127.0.0.1:9/hooks/terminal-activity';
// The managed home of T-Agent's Claude sessions (lib/claude-home.js), where the removed sync kept the shared settings on a receiver.
const CLAUDE_DIR = path.join(home, '.config', 't-agent', 'claude');
const SHARED_FILE = path.join(CLAUDE_DIR, 'shared', 'claude-settings.json');
const SOURCE = { instance_id: '11111111-1111-4111-8111-111111111111', name: 'Home Mac', since: '2026-11-12T00:00:00.000Z' };

function setState(value) {
  db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(STATE_KEY, JSON.stringify(value));
}
function writeShared(settings) {
  fs.mkdirSync(path.dirname(SHARED_FILE), { recursive: true });
  fs.writeFileSync(SHARED_FILE, typeof settings === 'string' ? settings : JSON.stringify({ _comment: 'Synced by T-Agent from Home Mac.', ...settings }, null, 2));
}
// The settings a new Claude terminal gets.
function sessionSettings({ peer = false } = {}) {
  terminal.setHookEndpoint(ENDPOINT);
  peerFsSettings().setEnabled(peer);
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${task.id}&terminalId=${row.terminal_id}&clientId=test` }, { login: 'owner' });
  const pty = shells[shells.length - 1];
  assert.match(pty.input[0], /--settings "\$TA_CLAUDE_SETTINGS"/);
  const settings = JSON.parse(pty.options.env.TA_CLAUDE_SETTINGS);
  terminal.controlSession(task.id, 'delete', row.terminal_id);
  return settings;
}
const HOOK_ONLY = settings => {
  assert.deepEqual(Object.keys(settings), ['hooks']);
  assert.equal(settings.hooks.SessionStart[0].hooks[0].type, 'command');
};
const RECEIVED = {
  statusLine: { type: 'command', command: `bash ${path.join(CLAUDE_DIR, 'shared', 'statusline', 'statusline-command.sh')}`, padding: 0 },
  model: 'opus',
  permissions: { defaultMode: 'acceptEdits' },
  spinnerTipsEnabled: false,
};

test.after(() => {
  terminal.closeTaskTerminals(task.id);
  terminal.setHookEndpoint(null);
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('a new Claude terminal gets T-Agent\'s hooks and nothing else', () => {
  const settings = sessionSettings();
  HOOK_ONLY(settings);
  assert.match(settings.hooks.SessionStart.at(-1).hooks[0].command, /claude-session-hook\.js/);
  assert.ok(settings.hooks.Stop, 'the activity hooks of rules/claude/settings.json come too');
});

test('what the removed rules and skills sync left on a receiver is not injected', () => {
  setState({ role: 'receive', following: SOURCE, keep_local: [] });
  writeShared(RECEIVED);
  const settings = sessionSettings();
  HOOK_ONLY(settings);
  assert.equal(settings.model, undefined);
  assert.equal(settings.statusLine, undefined);
});

test('with peer file access the permission holds the read-only peer tools only (run_command and write_file ask as any command does)', () => {
  setState({ role: 'receive', following: SOURCE });
  writeShared(RECEIVED);
  const settings = sessionSettings({ peer: true });
  assert.deepEqual(Object.keys(settings).sort(), ['hooks', 'permissions']);
  assert.deepEqual(settings.permissions, { allow: ['list_engines', 'list_dir', 'read_file', 'search'].map(tool => `mcp__t-agent-peers__${tool}`) });
});
