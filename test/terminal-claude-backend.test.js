// Claude terminals on another backend (docs/design/claude-backends.md), with real shells and a FAKE `claude` executable that prints the NAMES and
// harmless values of the variables it sees and whether the token equals the test key; no real Claude Code, no model and no DeepSeek call.
// Checked: the validation and the 409 without a key, the environment of the backend terminal (and only of it), the key nowhere else (command lines,
// `ps`, rows, listings, logs, the settings JSON), a resume on another backend refused, the listing's `backend`, and the restore after a service restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-backend-pty-')));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
fs.mkdirSync(home);
fs.mkdirSync(bin);
process.env.HOME = home;
process.env.ANTHROPIC_API_KEY = 'host-anthropic-key-not-for-deepseek';
process.env.ANTHROPIC_BASE_URL = 'https://host-proxy.example';
// A test run from inside a backend terminal carries its markers: drop them (withoutBackendEnv would strip the host variables this test sets and
// the test would fail for the wrong reason), and name no Claude home of the service.
for (const name of ['TA_CLAUDE_BACKEND', 'TA_AGENT_BACKEND', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'TA_CODEX_API_KEY']) delete process.env[name];

const KEY = 'sk-test-deepseek-PTY-KEY-7f3a9c1d';
const expectFile = path.join(root, 'expected-token');
const argsDir = path.join(root, 'args');
fs.mkdirSync(argsDir);
fs.writeFileSync(expectFile, KEY);
// The fake Claude Code: prints what it sees, saves its arguments, then waits so the shell stays busy.
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
EXPECT=$(cat '${expectFile}')
printf '%s\\n' "$@" > '${argsDir}'/args-$$.txt
echo "FAKE-CLAUDE-BEGIN"
for n in ANTHROPIC_BASE_URL ANTHROPIC_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_SMALL_FAST_MODEL CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC TA_CLAUDE_BACKEND CLAUDE_CONFIG_DIR; do
  eval "v=\\\${$n-__unset__}"
  echo "FAKE-$n=$v"
done
if [ -z "\${ANTHROPIC_AUTH_TOKEN+x}" ]; then echo "FAKE-TOKEN=unset"; elif [ "$ANTHROPIC_AUTH_TOKEN" = "$EXPECT" ]; then echo "FAKE-TOKEN=match"; else echo "FAKE-TOKEN=other"; fi
if [ -z "\${ANTHROPIC_API_KEY+x}" ]; then echo "FAKE-APIKEY=unset"; else echo "FAKE-APIKEY=set"; fi
case "$*" in *"$EXPECT"*) echo "FAKE-ARGS=has-key";; *) echo "FAKE-ARGS=clean";; esac
echo "FAKE-CLAUDE-END"
sleep 60
`, { mode: 0o755 });
for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
process.env.PATH = `${bin}:${process.env.PATH}`;

// Everything the server prints is kept, to prove the key is in none of it.
const logged = [];
for (const level of ['log', 'warn', 'error', 'info']) {
  const original = console[level].bind(console);
  console[level] = (...args) => { logged.push(args.map(String).join(' ')); original(...args); };
}

const db = require('../db');
const config = require('../config');
const tasks = require('../services/engine-tasks');
const { createClaudeBackends } = require('../services/claude-backends');
require('../services/peer-fs-settings').peerFsSettings().setEnabled(false);
const terminal = require('../routes/terminal');
terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');
const settings = createClaudeBackends({ db, sessionSecret: config.sessionSecret });
// The settings service of the agent backends (package A) is not built on this branch: the terminal reads it through the lazy getter, so a stand-in over the older
// DeepSeek store is enough here (the new pairs are tested in test/terminal-agent-backends.test.js).
require('../services/agent-backends').createAgentBackends = () => ({
  resolve(owner, backend) {
    const found = settings.resolve(owner, backend);
    return found && { apiKey: found.apiKey, keySource: found.keySource, region: '', claudeModel: found.model, claudeSmallModel: found.smallModel, codexModel: '' };
  },
});

class Socket extends EventEmitter {
  readyState = 1;
  output = '';
  controls = [];
  // A page that attaches after the shell has already printed gets that text inside the `history` control (its replay), not as live output;
  // `output` holds both, as the page's terminal does.
  send(data) {
    if (!Buffer.isBuffer(data)) { this.output += data; return; }
    const message = JSON.parse(data.toString());
    this.controls.push(message);
    if (message.type === 'history' && typeof message.data === 'string') this.output += message.data;
  }
  close() { this.readyState = 3; this.emit('close'); }
}
const until = async (check, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise(resolve => setTimeout(resolve, 25)); }
  return check();
};
function attach(taskId, id, login = 'owner') {
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=page-${id}&proto=2` }, { login });
  return ws;
}
const seen = (ws, name) => (ws.output.match(new RegExp(`FAKE-${name}=(.*)`)) || [])[1]?.trim();
const rowOf = id => db.prepare('SELECT * FROM task_terminals WHERE terminal_id = ?').get(id);
const claudeRows = () => db.prepare("SELECT COUNT(*) AS n FROM task_terminals WHERE agent = 'claude'").get().n;

test.after(() => {
  clearInterval(globalThis.keepLoop);
  terminal.shutdownTerminals();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// First in the file: the list of live terminals is read from the database once, when the first shell of this process starts.
test('after a service restart the terminal comes back on the same backend, the key read again; one without a key fails clearly', async () => {
  settings.save('owner', { api_key: KEY });
  const withKey = tasks.createTask('owner', { title: 'restore with key' });
  const noKey = tasks.createTask('lonely', { title: 'restore without key' });
  const a = terminal.createTerminal(withKey.id, { agent: 'claude', backend: 'deepseek' });
  // A terminal that was made while its owner had a key; the owner of this one has none now.
  settings.save('lonely', { api_key: KEY });
  const b = terminal.createTerminal(noKey.id, { agent: 'claude', backend: 'deepseek' });
  settings.save('lonely', { clear: true });
  // The rows are all a restart keeps: no key anywhere in them.
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM task_terminals').all()).includes(KEY), false);
  db.prepare("INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES ('live_terminals_v1', ?, CURRENT_TIMESTAMP)")
    .run(JSON.stringify({ [`${withKey.id}:${a.terminal_id}`]: Date.now() - 1000, [`${noKey.id}:${b.terminal_id}`]: Date.now() - 2000 }));
  // The restore timers are unref'd on purpose (a stopping service is not held); a ref'd handle keeps the loop alive while this test waits for them.
  globalThis.keepLoop = setInterval(() => {}, 1000);
  const summary = terminal.restoreSessions({ intervalMs: 10, log() {} });
  assert.equal(summary.restoring, 2);
  assert.deepEqual(await summary.done, { started: 1, running: 0, failed: 1 });
  assert.deepEqual(terminal.liveTerminalIds(withKey.id), [a.terminal_id]);
  const ws = attach(withKey.id, a.terminal_id);
  assert.ok(await until(() => ws.output.includes('FAKE-CLAUDE-END')), `the restored terminal ran Claude again: ${ws.output.slice(-300)}`);
  assert.equal(seen(ws, 'TOKEN'), 'match');
  assert.equal(seen(ws, 'ANTHROPIC_BASE_URL'), 'http://127.0.0.1:1/api/deepseek-compat');
  assert.equal(seen(ws, 'TA_CLAUDE_BACKEND'), 'deepseek');
  assert.ok(logged.some(line => /restore of .* skipped: the shell could not start: No DeepSeek API key is saved/.test(line)), 'the failed restore says why');
  assert.equal(logged.join('\n').includes(KEY), false);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM system_state').all()).includes(KEY), false);
  const wsB = attach(noKey.id, b.terminal_id, 'lonely');
  assert.ok(await until(() => wsB.output.includes('Terminal failed to start')));
  assert.match(wsB.output, /No DeepSeek API key is saved/);
  assert.equal(wsB.output.includes(KEY), false);
  terminal.closeTaskTerminals(withKey.id);
  terminal.closeTaskTerminals(noKey.id);
});

test('the create request is validated, and a backend without a key is refused with 409 and makes nothing', () => {
  const task = tasks.createTask('keyless', { title: 'backend validation' }); // an owner who never saved a key
  for (const body of [{ agent: 'claude', backend: 'gpt' }, { agent: 'opencode', backend: 'deepseek' }, { agent: 'opencode', backend: 'glm' }, { backend: 'deepseek' }, { agent: 'claude', backend: 7 }]) {
    assert.throws(() => terminal.createTerminal(task.id, body), error => error.message === 'INVALID_BACKEND' && error.statusCode === 400, JSON.stringify(body));
  }
  const before = claudeRows();
  assert.throws(() => terminal.createTerminal(task.id, { agent: 'claude', backend: 'deepseek' }),
    error => error.message === 'DEEPSEEK_KEY_MISSING' && error.statusCode === 409 && /Settings, Claude backends/.test(error.detail));
  assert.throws(() => terminal.createTerminal(task.id, { agent: 'claude', backend: 'glm' }),
    error => error.message === 'GLM_KEY_MISSING' && error.statusCode === 409 && error.detail === 'No GLM API key is saved. Set it in Settings, Agent backends, then try again.');
  assert.equal(claudeRows(), before, 'no terminal was made');
  // No backend (or an empty one) is the Anthropic Claude as before.
  const plain = terminal.createTerminal(task.id, { agent: 'claude', backend: '' });
  assert.equal(plain.backend, undefined);
  assert.equal(rowOf(plain.terminal_id).backend, null);
});

test('a backend terminal runs Claude with the provider, the models and the key, and the key is nowhere else', async () => {
  settings.save('owner', { api_key: KEY, model: 'deepseek-v4-pro' });
  const task = tasks.createTask('owner', { title: 'backend env' });
  const made = terminal.createTerminal(task.id, { agent: 'claude', backend: 'deepseek', title: 'DeepSeek one' });
  assert.equal(made.agent, 'claude');
  assert.equal(made.backend, 'deepseek');
  assert.equal(rowOf(made.terminal_id).backend, 'deepseek');
  assert.equal(terminal.listTerminals(task.id).find(row => row.terminal_id === made.terminal_id).backend, 'deepseek', 'the listing names it');

  for (const file of fs.readdirSync(argsDir)) fs.rmSync(path.join(argsDir, file));
  const ws = attach(task.id, made.terminal_id);
  assert.ok(await until(() => ws.output.includes('FAKE-CLAUDE-END')), `the fake Claude ran: ${ws.output.slice(-300)}`);
  assert.equal(seen(ws, 'TOKEN'), 'match');
  assert.equal(seen(ws, 'ANTHROPIC_BASE_URL'), 'http://127.0.0.1:1/api/deepseek-compat');
  assert.equal(seen(ws, 'ANTHROPIC_MODEL'), 'deepseek-v4-pro', 'the person\'s model');
  assert.equal(seen(ws, 'ANTHROPIC_DEFAULT_OPUS_MODEL'), 'deepseek-v4-pro[1m]', 'the opus tier is Pro');
  assert.equal(seen(ws, 'ANTHROPIC_DEFAULT_SONNET_MODEL'), 'deepseek-v4-pro', 'the sonnet tier follows the person\'s model');
  assert.equal(seen(ws, 'CLAUDE_CODE_EFFORT_LEVEL'), 'max');
  assert.equal(seen(ws, 'ANTHROPIC_DEFAULT_HAIKU_MODEL'), 'deepseek-flash');
  assert.equal(seen(ws, 'ANTHROPIC_SMALL_FAST_MODEL'), 'deepseek-flash');
  assert.equal(seen(ws, 'CLAUDE_CODE_SUBAGENT_MODEL'), 'deepseek-flash');
  assert.equal(seen(ws, 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'), '1');
  assert.equal(seen(ws, 'TA_CLAUDE_BACKEND'), 'deepseek');
  assert.equal(seen(ws, 'CLAUDE_CONFIG_DIR'), path.join(home, '.config', 't-agent', 'claude'), 'the managed home of the session');
  assert.equal(seen(ws, 'APIKEY'), 'unset', 'the host\'s Anthropic key does not reach it');
  assert.equal(seen(ws, 'ARGS'), 'clean', 'the key is not an argument');

  // The settings JSON still holds the session hook and the activity hooks, repeats the provider (no secret) and has no key.
  const [argsFile] = fs.readdirSync(argsDir);
  const args = fs.readFileSync(path.join(argsDir, argsFile), 'utf8').split('\n');
  const settingsJson = args[args.indexOf('--settings') + 1];
  const parsed = JSON.parse(settingsJson);
  assert.ok(parsed.hooks.SessionStart.length >= 1, 'the session hook is still there');
  assert.equal(parsed.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:1/api/deepseek-compat');
  assert.equal(parsed.env.ANTHROPIC_MODEL, 'deepseek-v4-pro');
  assert.equal(parsed.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-v4-pro[1m]');
  assert.equal(parsed.env.CLAUDE_CODE_EFFORT_LEVEL, 'max');
  assert.equal(parsed.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(args.join('\n').includes(KEY), false);
  assert.ok(args.includes('--session-id'), 'a new session still starts with its own id');
  assert.equal(rowOf(made.terminal_id).agent_session_id, args[args.indexOf('--session-id') + 1]);

  // The command typed into the shell and the screen never show the key; `ps` neither.
  assert.equal(ws.output.includes(KEY), false);
  const ps = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(ps.includes(KEY), false, 'no process has the key on its command line');

  // Another terminal of the same task, a plain one and an Anthropic Claude, sees none of it.
  const other = terminal.createTerminal(task.id, { agent: 'claude' });
  const wsOther = attach(task.id, other.terminal_id);
  assert.ok(await until(() => wsOther.output.includes('FAKE-CLAUDE-END')));
  assert.equal(seen(wsOther, 'TOKEN'), 'unset');
  assert.equal(seen(wsOther, 'TA_CLAUDE_BACKEND'), '__unset__');
  assert.equal(seen(wsOther, 'ANTHROPIC_DEFAULT_OPUS_MODEL'), '__unset__', 'a plain Claude has no Pro tier from us');
  assert.equal(seen(wsOther, 'CLAUDE_CODE_EFFORT_LEVEL'), '__unset__');
  assert.equal(seen(wsOther, 'ANTHROPIC_BASE_URL'), '__unset__', 'an Anthropic Claude terminal no longer inherits the host\'s Anthropic variables');
  assert.equal(seen(wsOther, 'APIKEY'), 'unset');
  assert.equal(seen(wsOther, 'CLAUDE_CONFIG_DIR'), path.join(home, '.config', 't-agent', 'claude'), 'Official runs on the managed home too');
  assert.equal(wsOther.output.includes(KEY), false);
  const shell = terminal.createTerminal(task.id);
  const wsShell = attach(task.id, shell.terminal_id);
  assert.ok(await until(() => wsShell.controls.some(message => message.type === 'history')));
  wsShell.emit('message', Buffer.from('echo "plain:${ANTHROPIC_AUTH_TOKEN-unset}:${TA_CLAUDE_BACKEND-unset}"\r'), false);
  assert.ok(await until(() => /plain:unset:unset\r?\n/.test(wsShell.output)), `the plain shell sees no backend: ${wsShell.output.slice(-200)}`);

  // Nothing stored or printed holds the key: rows, the listing, the shared state, the live list and the log.
  const dump = JSON.stringify({
    rows: db.prepare('SELECT * FROM task_terminals').all(),
    listing: terminal.listTerminals(task.id),
    state: db.prepare('SELECT key, value FROM system_state').all(),
    tasks: db.prepare('SELECT * FROM tasks').all(),
  });
  assert.equal(dump.includes(KEY), false, 'no row, listing or state holds the key in the clear');
  assert.equal(logged.join('\n').includes(KEY), false, 'the log never has the key');
  assert.equal(JSON.stringify(settings.view('owner')).includes(KEY), false);
  terminal.closeTaskTerminals(task.id);
});

test('a session may start on any backend: moving an earlier session is allowed, and the row records the new one', () => {
  settings.save('owner', { api_key: KEY });
  const task = tasks.createTask('owner', { title: 'backend resume' });
  const onDeepseek = terminal.createTerminal(task.id, { agent: 'claude', backend: 'deepseek' });
  const onAnthropic = terminal.createTerminal(task.id, { agent: 'claude' });
  const idDeepseek = rowOf(onDeepseek.terminal_id).agent_session_id;
  const idAnthropic = rowOf(onAnthropic.terminal_id).agent_session_id;
  const moved = terminal.createTerminal(task.id, { agent: 'claude', session_id: idDeepseek });
  assert.equal(moved.backend, undefined, 'a resume with no backend is a resume on Official');
  assert.equal(rowOf(moved.terminal_id).backend, null);
  assert.equal(terminal.createTerminal(task.id, { agent: 'claude', backend: 'deepseek', session_id: idAnthropic }).backend, 'deepseek');
  const again = terminal.createTerminal(task.id, { agent: 'claude', backend: 'deepseek', session_id: idDeepseek });
  assert.equal(again.backend, 'deepseek');
  assert.equal(rowOf(again.terminal_id).agent_session_id, idDeepseek);
  assert.equal(terminal.createTerminal(task.id, { agent: 'claude', session_id: idAnthropic }).backend, undefined);
  // A session no terminal of this server knows (one the person ran by hand) can start on either backend.
  assert.equal(terminal.createTerminal(task.id, { agent: 'claude', backend: 'deepseek', session_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }).backend, 'deepseek');
  terminal.closeTaskTerminals(task.id);
});
