// Fork a Claude session into a new terminal on another backend ("Fork" in docs/design/agent-backends.md), through the real routes, with real shells and a FAKE
// `claude` executable that copies the transcript of the session it is told to fork. The source keeps running untouched; the copy runs on DeepSeek with its own key
// only; refusals make nothing. No real CLI, no model, no provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-fork-')));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'fork-test-secret-fork-test-secret-fork';
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
for (const dir of [home, bin, path.join(root, 'tasks')]) fs.mkdirSync(dir, { recursive: true });
process.env.HOME = home;
for (const name of ['TA_CLAUDE_BACKEND', 'TA_AGENT_BACKEND', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR']) delete process.env[name]; // CLAUDE_CONFIG_DIR: a session of the person running the tests must not point the fake CLI at the real Claude home

const KEYS = { deepseek: 'sk-test-DEEPSEEK-fork-KEY-1a2b3c', glm: 'sk-test-GLM-fork-KEY-9z8y7x' };
fs.writeFileSync(path.join(root, 'key-deepseek'), KEYS.deepseek);
// The fake prints what it sees (never a key: only which key the variable equals). A fork copies the transcript of its source under the new id, as Claude Code does.
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
echo "FAKE-BEGIN claude"
echo "FAKE-ARGS=$*"
printf %s "$TA_CLAUDE_SETTINGS" > "$HOME/last-settings.json"
echo "FAKE-BACKEND=\${TA_AGENT_BACKEND-__unset__}"
if [ -z "\${ANTHROPIC_AUTH_TOKEN+x}" ]; then echo "FAKE-KEY=unset"; elif [ "$ANTHROPIC_AUTH_TOKEN" = "$(cat '${root}/key-deepseek')" ]; then echo "FAKE-KEY=deepseek"; else echo "FAKE-KEY=other"; fi
sid=""; src=""; fork=""; prev=""
for a in "$@"; do
  case "$prev" in --session-id) sid="$a";; --resume) src="$a";; esac
  [ "$a" = "--fork-session" ] && fork=1
  prev="$a"
done
cfg="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
name=$(printf %s "$PWD" | sed 's/[^A-Za-z0-9]/-/g')
mkdir -p "$cfg/projects/$name"
if [ -n "$fork" ] && [ -n "$src" ] && [ -n "$sid" ]; then
  cp "$cfg/projects/$name/$src.jsonl" "$cfg/projects/$name/$sid.jsonl"
elif [ -n "$sid" ]; then
  printf '{"type":"user","message":{"content":"hello from %s"}}\\n' "$sid" >> "$cfg/projects/$name/$sid.jsonl"
fi
echo "FAKE-END"
sleep 60
`, { mode: 0o755 });
for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
process.env.PATH = `${bin}:${process.env.PATH}`;

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports(req, res, next) { req.session = { user: { login: 'owner', work_dir: path.join(root, 'tasks') } }; next(); } };
const express = require('express');
const db = require('../db');
const tasks = require('../services/engine-tasks');
require('../services/peer-fs-settings').peerFsSettings().setEnabled(false);
const terminal = require('../routes/terminal');
terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');

let base;
let server;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', require('../routes/tasks'));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/tasks`;
  terminal.agentBackendSettings().save('owner', { backend: 'deepseek', api_key: KEYS.deepseek });
});
test.after(async () => {
  terminal.shutdownTerminals();
  await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

class Socket extends EventEmitter {
  readyState = 1;
  output = '';
  send(data) {
    if (!Buffer.isBuffer(data)) { this.output += data; return; }
    const message = JSON.parse(data.toString());
    if (message.type === 'history' && typeof message.data === 'string') this.output += message.data;
  }
  close() { this.readyState = 3; this.emit('close'); }
}
const until = async (check, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise(resolve => setTimeout(resolve, 25)); }
  return check();
};
const attach = (taskId, id) => {
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=page-${id}-${Math.random()}&proto=2` }, { login: 'owner' });
  return ws;
};
const seen = (ws, name) => (ws.output.match(new RegExp(`FAKE-${name}=(.*)`)) || [])[1]?.trim();
const call = async (method, url, body) => {
  const response = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
};
const rowOf = id => db.prepare('SELECT * FROM task_terminals WHERE terminal_id = ?').get(id);

test('a fork copies the conversation into a new terminal on DeepSeek and leaves the source alone', async () => {
  const task = tasks.createTask('owner', { title: 'fork' });
  const source = terminal.createTerminal(task.id, { agent: 'claude', title: 'Source' });
  const plain = terminal.createTerminal(task.id, { agent: null });
  // The person's own ~/.claude/CLAUDE.md: copied once into the managed home, and left out of the session ("Instruction files of the person" in docs/design/agent-homes.md).
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '@~/.claude/shared/CLAUDE.shared.md\n# My rules\n');
  const sourceWs = attach(task.id, source.terminal_id);
  assert.ok(await until(() => sourceWs.output.includes('FAKE-END')), sourceWs.output.slice(-300));
  const sessionSettings = JSON.parse(fs.readFileSync(path.join(home, 'last-settings.json'), 'utf8'));
  assert.deepEqual(sessionSettings.claudeMdExcludes, [path.join(home, '.claude', 'CLAUDE.md')], 'the session leaves out the person\'s own CLAUDE.md');
  const managedMd = fs.readFileSync(path.join(home, '.config', 't-agent', 'claude', 'CLAUDE.md'), 'utf8');
  assert.match(managedMd, /# My rules/);
  assert.ok(managedMd.startsWith(`@${path.join(home, '.config', 't-agent', 'claude', 'shared', 'CLAUDE.shared.md')}`));
  const sourceRow = { ...rowOf(source.terminal_id) };

  const made = await call('POST', `/${task.id}/terminals`, { agent: 'claude', backend: 'deepseek', fork_from: source.terminal_id });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.terminal_id;
  assert.notEqual(id, source.terminal_id);
  assert.equal(made.body.agent, 'claude');
  assert.equal(made.body.backend, 'deepseek');
  assert.equal(made.body.fork_from, source.terminal_id);
  const row = rowOf(id);
  assert.match(row.agent_session_id, /^[0-9a-f-]{36}$/);
  assert.notEqual(row.agent_session_id, sourceRow.agent_session_id, 'its own session id');
  assert.equal(row.fork_from, sourceRow.agent_session_id);
  assert.equal(row.backend, 'deepseek');
  assert.equal(row.work_dir, sourceRow.work_dir, 'the directory of the source, where Claude looks for the session');

  const ws = attach(task.id, id);
  assert.ok(await until(() => ws.output.includes('FAKE-END')), ws.output.slice(-400));
  assert.equal(seen(ws, 'ARGS').split(' --settings')[0].replace(/ --name.*/, ''), `--resume ${sourceRow.agent_session_id} --fork-session --session-id ${row.agent_session_id}`);
  assert.equal(seen(ws, 'BACKEND'), 'deepseek');
  assert.equal(seen(ws, 'KEY'), 'deepseek');
  assert.equal(ws.output.includes(KEYS.deepseek), false, 'no key on the screen');
  assert.ok(terminal.listTerminals(task.id).some(entry => entry.terminal_id === id && entry.backend === 'deepseek'));

  // The source is untouched: its shell, its row and its session.
  assert.equal(sourceWs.readyState, 1);
  assert.equal(sourceWs.output.split('FAKE-BEGIN').length, 2, 'the source started once');
  assert.deepEqual({ ...rowOf(source.terminal_id) }, sourceRow);

  // Refusals make nothing.
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM task_terminals WHERE task_id = ?').get(task.id).n;
  const before = count();
  const refuse = async (body, status, error) => {
    const answer = await call('POST', `/${task.id}/terminals`, body);
    assert.equal(answer.status, status, JSON.stringify(body));
    assert.equal(answer.body.error, error, JSON.stringify(body));
    return answer.body;
  };
  await refuse({ agent: 'claude', fork_from: 'nope' }, 404, 'TERMINAL_NOT_FOUND');
  await refuse({ agent: 'claude', fork_from: plain.terminal_id }, 400, 'INVALID_FORK');
  await refuse({ agent: null, fork_from: source.terminal_id }, 400, 'INVALID_FORK');
  await refuse({ agent: 'claude', fork_from: source.terminal_id, session_id: row.agent_session_id }, 400, 'INVALID_FORK');
  await refuse({ agent: 'claude', fork_from: source.terminal_id, backend: 'gpt' }, 400, 'INVALID_BACKEND');
  const missing = await refuse({ agent: 'claude', fork_from: source.terminal_id, backend: 'glm' }, 409, 'GLM_KEY_MISSING');
  assert.match(missing.message, /GLM/);
  const fresh = terminal.createTerminal(task.id, { agent: 'claude' }); // never started: no message, nothing to copy
  const before2 = count();
  const empty = await refuse({ agent: 'claude', fork_from: fresh.terminal_id, backend: 'deepseek' }, 409, 'NOTHING_TO_FORK');
  assert.match(empty.message, /nothing to copy/);
  assert.equal(count(), before2);
  assert.equal(before2, before + 1);

  // A fork on Official is allowed too (no backend field), and a fork of a fork copies the fork.
  const official = await call('POST', `/${task.id}/terminals`, { agent: 'claude', fork_from: id });
  assert.equal(official.status, 201, JSON.stringify(official.body));
  assert.equal(official.body.backend, undefined);
  assert.equal(rowOf(official.body.terminal_id).backend, null);
  assert.equal(rowOf(official.body.terminal_id).fork_from, row.agent_session_id);
  terminal.closeTaskTerminals(task.id);
});

test('a fork whose first start never happened is copied again at the next start, not started empty', async () => {
  const task = tasks.createTask('owner', { title: 'fork restart' });
  const source = terminal.createTerminal(task.id, { agent: 'claude' });
  const sourceWs = attach(task.id, source.terminal_id);
  assert.ok(await until(() => sourceWs.output.includes('FAKE-END')));
  const made = await call('POST', `/${task.id}/terminals`, { agent: 'claude', backend: 'deepseek', fork_from: source.terminal_id });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.terminal_id;
  // The server forgets the command made at creation (a restart before the first connection): the row alone decides.
  const dropped = await call('POST', `/${task.id}/terminals/${id}/backend`, { backend: 'official' });
  assert.equal(dropped.status, 200, JSON.stringify(dropped.body));
  const ws = attach(task.id, id);
  assert.ok(await until(() => ws.output.includes('FAKE-END')), ws.output.slice(-400));
  const row = rowOf(id);
  assert.ok(seen(ws, 'ARGS').startsWith(`--resume ${rowOf(source.terminal_id).agent_session_id} --fork-session --session-id ${row.agent_session_id}`), seen(ws, 'ARGS'));
  // Once its own transcript exists a later start is a plain resume of it.
  terminal.closeTaskTerminals(task.id);
  const again = attach(task.id, id);
  assert.ok(await until(() => again.output.includes('FAKE-END')), again.output.slice(-400));
  assert.ok(seen(again, 'ARGS').startsWith(`--resume ${row.agent_session_id}`), seen(again, 'ARGS'));
  assert.equal(seen(again, 'ARGS').includes('--fork-session'), false);
  terminal.closeTaskTerminals(task.id);
});

test('T-Agent\'s own Claude Code starts the session when it is installed, with no self-update, until the person chooses the system\'s', async () => {
  const managed = require('../lib/claude-managed');
  const dir = managed.managedDir({ home });
  fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', managed.PACKAGE), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', managed.PACKAGE, 'package.json'), JSON.stringify({ version: managed.PINNED_VERSION }));
  fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'claude'), `#!/bin/sh\necho "FAKE-MANAGED=$0"\necho "FAKE-AUTOUPD=$DISABLE_AUTOUPDATER"\nexec '${bin}/claude' "$@"\n`, { mode: 0o755 });
  const task = tasks.createTask('owner', { title: 'managed claude' });
  const ownBin = path.join(dir, 'node_modules', '.bin', 'claude');
  const first = terminal.createTerminal(task.id, { agent: 'claude' });
  const ws = attach(task.id, first.terminal_id);
  assert.ok(await until(() => ws.output.includes('FAKE-END')), ws.output.slice(-400));
  assert.equal(seen(ws, 'MANAGED'), ownBin, 'the program of the install ran');
  assert.equal(seen(ws, 'AUTOUPD'), '1');
  assert.match(seen(ws, 'ARGS'), /^--session-id /, 'with the same arguments as ever');
  // The person switches to the system's claude: the next session uses the one on the PATH.
  managed.setSourceChoice('system', { home });
  const second = terminal.createTerminal(task.id, { agent: 'claude' });
  const other = attach(task.id, second.terminal_id);
  assert.ok(await until(() => other.output.includes('FAKE-END')), other.output.slice(-400));
  assert.equal(seen(other, 'MANAGED'), undefined, 'the system\'s claude ran');
  assert.equal(other.output.includes('FAKE-AUTOUPD'), false);
  managed.setSourceChoice('managed', { home });
  terminal.closeTaskTerminals(task.id);
});
