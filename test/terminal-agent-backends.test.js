// Claude terminals on DeepSeek and GLM ("Agent backends" in docs/design/agent-backends.md), with real shells and a FAKE `claude` executable
// that prints the NAMES and harmless values of the variables it sees, which key (if any) the token equals, and where it saved its arguments. No real CLI,
// no model and no provider call. The settings service is replaced by a stand-in through the lazy getter of routes/terminal.js.
// Checked: the environment of each of the two provider pairs (and only of that terminal), the typed command, the key nowhere else (arguments, `ps`, rows,
// listings, system_state, the log), Official unchanged, the refusals, a resume on another backend, the Official model flags, the restore after a restart and the
// listings' `backend`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-agent-backends-pty-')));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
fs.mkdirSync(home);
fs.mkdirSync(bin);
process.env.HOME = home;
process.env.ANTHROPIC_API_KEY = 'host-anthropic-key-not-for-providers';
process.env.ANTHROPIC_BASE_URL = 'https://host-proxy.example';
for (const name of ['TA_CLAUDE_BACKEND', 'TA_AGENT_BACKEND', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR']) delete process.env[name];

const KEY_DEEPSEEK = 'sk-test-deepseek-PAIR-KEY-3c91aa07';
const KEY_GLM = 'sk-test-glm-PAIR-KEY-b7d2e154';
const keyFile = (name, value) => { const file = path.join(root, name); fs.writeFileSync(file, value); return file; };
const deepseekFile = keyFile('key-deepseek', KEY_DEEPSEEK);
const glmFile = keyFile('key-glm', KEY_GLM);
const argsDir = path.join(root, 'args');
fs.mkdirSync(argsDir);

// Which key a variable holds: the name of its backend, `other`, or `unset`. The fake also saves its arguments, one per line, in a file named in the output.
const checks = `
which() { if [ -z "$1" ]; then echo unset; elif [ "$1" = "$(cat '${deepseekFile}')" ]; then echo deepseek; elif [ "$1" = "$(cat '${glmFile}')" ]; then echo glm; else echo other; fi; }
show() { for n in "$@"; do eval "v=\\\${$n-__unset__}"; echo "FAKE-$n=$v"; done; }
KEY_IN_ARGS=clean
case "$*" in *"$(cat '${deepseekFile}')"*|*"$(cat '${glmFile}')"*) KEY_IN_ARGS=has-key;; esac
`;
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
${checks}
if [ $# -gt 0 ]; then printf '%s\\n' "$@" > '${argsDir}'/claude-$$.txt; else : > '${argsDir}'/claude-$$.txt; fi
echo "FAKE-ARGFILE=claude-$$.txt"
echo "FAKE-CLAUDE-BEGIN"
show ANTHROPIC_BASE_URL ANTHROPIC_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_FABLE_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_SMALL_FAST_MODEL CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_AUTO_COMPACT_WINDOW CLAUDE_CODE_MAX_CONTEXT_TOKENS API_TIMEOUT_MS TA_AGENT_BACKEND TA_CLAUDE_BACKEND CLAUDE_CONFIG_DIR
echo "FAKE-TOKEN=$(which "\${ANTHROPIC_AUTH_TOKEN+$ANTHROPIC_AUTH_TOKEN}")"
if [ -z "\${ANTHROPIC_API_KEY+x}" ]; then echo "FAKE-APIKEY=unset"; else echo "FAKE-APIKEY=set"; fi
echo "FAKE-ARGS=$KEY_IN_ARGS"
echo "FAKE-CLAUDE-END"
sleep 60
`, { mode: 0o755 });
for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
process.env.PATH = `${bin}:${process.env.PATH}`;

// Everything the server prints is kept, to prove no key is in it.
const logged = [];
for (const level of ['log', 'warn', 'error', 'info']) {
  const original = console[level].bind(console);
  console[level] = (...args) => { logged.push(args.map(String).join(' ')); original(...args); };
}

const db = require('../db');
const tasks = require('../services/engine-tasks');
const { claudeProjectName } = require('../lib/agent-sessions');
require('../services/peer-fs-settings').peerFsSettings().setEnabled(false);

// The stand-in of services/agent-backends.js: keys by owner and backend, GLM's region and the models of one owner.
const saved = new Map(); // `${owner}\0${backend}` -> config
const keysOf = (owner, backend, config) => saved.set(`${owner}\0${backend}`, { keySource: 'own', region: '', claudeModel: '', claudeSmallModel: '', ...config });
require('../services/agent-backends').createAgentBackends = () => ({ resolve: (owner, backend) => saved.get(`${owner}\0${backend}`) || null });

const terminal = require('../routes/terminal');
terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');

class Socket extends EventEmitter {
  readyState = 1;
  output = '';
  controls = [];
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
const argsOf = ws => fs.readFileSync(path.join(argsDir, seen(ws, 'ARGFILE')), 'utf8').split('\n').slice(0, -1);
const ran = async (agent, ws) => assert.ok(await until(() => ws.output.includes(`FAKE-${agent.toUpperCase()}-END`)), `the fake ${agent} ran: ${ws.output.slice(-400)}`);
const task = title => tasks.createTask('owner', { title });
const workDirOf = id => rowOf(id).work_dir;
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

test.after(() => {
  clearInterval(globalThis.keepLoop);
  terminal.shutdownTerminals();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// First in the file: the list of live terminals is read from the database once, when the first shell of this process starts.
test('after a service restart a Claude terminal on GLM comes back on GLM, the key read again', async () => {
  keysOf('owner', 'glm', { apiKey: KEY_GLM, region: 'intl' });
  const made = task('restore claude glm');
  const a = terminal.createTerminal(made.id, { agent: 'claude', backend: 'glm' });
  assert.equal(rowOf(a.terminal_id).backend, 'glm');
  db.prepare("INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES ('live_terminals_v1', ?, CURRENT_TIMESTAMP)")
    .run(JSON.stringify({ [`${made.id}:${a.terminal_id}`]: Date.now() - 1000 }));
  globalThis.keepLoop = setInterval(() => {}, 1000);
  const summary = terminal.restoreSessions({ intervalMs: 10, log() {} });
  assert.deepEqual(await summary.done, { started: 1, running: 0, failed: 0 });
  const ws = attach(made.id, a.terminal_id);
  await ran('claude', ws);
  assert.equal(seen(ws, 'TOKEN'), 'glm');
  assert.equal(seen(ws, 'ANTHROPIC_BASE_URL'), 'https://api.z.ai/api/anthropic');
  assert.equal(seen(ws, 'TA_AGENT_BACKEND'), 'glm');
  terminal.closeTaskTerminals(made.id);
});

const PAIRS = [
  { agent: 'claude', backend: 'deepseek', key: KEY_DEEPSEEK },
  { agent: 'claude', backend: 'glm', key: KEY_GLM },
];
for (const pair of PAIRS) {
  test(`${pair.agent} on ${pair.backend}: its environment and command, the key nowhere else, another terminal sees none of it`, async () => {
    keysOf('owner', 'deepseek', { apiKey: KEY_DEEPSEEK });
    keysOf('owner', 'glm', { apiKey: KEY_GLM, region: 'cn' });
    const made = task(`pair ${pair.agent} ${pair.backend}`);
    const created = terminal.createTerminal(made.id, { agent: pair.agent, backend: pair.backend, title: 'Provider one' });
    assert.equal(created.agent, pair.agent);
    assert.equal(created.backend, pair.backend);
    assert.equal(rowOf(created.terminal_id).backend, pair.backend);
    assert.equal(terminal.listTerminals(made.id).find(row => row.terminal_id === created.terminal_id).backend, pair.backend);
    assert.equal(terminal.terminalBackend(made.id, created.terminal_id), pair.backend);

    const ws = attach(made.id, created.terminal_id);
    await ran(pair.agent, ws);
    assert.equal(seen(ws, 'TOKEN'), pair.backend, 'the key of this backend, and no other');
    assert.equal(seen(ws, 'ARGS'), 'clean');
    assert.equal(seen(ws, 'TA_AGENT_BACKEND'), pair.backend);
    const args = argsOf(ws);
    assert.equal(seen(ws, 'TA_CLAUDE_BACKEND'), pair.backend);
    assert.equal(seen(ws, 'CLAUDE_CONFIG_DIR'), path.join(home, '.config', 't-agent', 'claude'), 'the managed home, with the provider on top of it');
    assert.equal(seen(ws, 'ANTHROPIC_BASE_URL'), pair.backend === 'glm' ? 'https://open.bigmodel.cn/api/anthropic' : 'http://127.0.0.1:1/api/deepseek-compat');
    assert.equal(seen(ws, 'ANTHROPIC_MODEL'), pair.backend === 'glm' ? 'glm-5.4[1m]' : 'deepseek-flash[1m]');
    assert.equal(seen(ws, 'ANTHROPIC_DEFAULT_OPUS_MODEL'), pair.backend === 'glm' ? 'glm-5.4[1m]' : 'deepseek-v4-pro[1m]');
    assert.equal(seen(ws, 'ANTHROPIC_DEFAULT_FABLE_MODEL'), pair.backend === 'glm' ? 'glm-5.4[1m]' : '__unset__');
    assert.equal(seen(ws, 'APIKEY'), 'unset', 'the host\'s Anthropic key does not reach it');
    const parsed = JSON.parse(args[args.indexOf('--settings') + 1]);
    assert.equal(parsed.env.ANTHROPIC_BASE_URL, seen(ws, 'ANTHROPIC_BASE_URL'), 'the --settings repeats the provider');
    assert.equal(parsed.env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.ok(args.includes('--session-id'));
    assert.equal(ws.output.includes(pair.key), false, 'the screen never shows the key');
    const ps = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(ps.includes(KEY_DEEPSEEK) || ps.includes(KEY_GLM), false, 'no process has a key on its command line');

    // Another terminal of the same task: Official, same agent. It sees nothing of the provider.
    const other = terminal.createTerminal(made.id, { agent: pair.agent });
    const wsOther = attach(made.id, other.terminal_id);
    await ran(pair.agent, wsOther);
    assert.equal(seen(wsOther, 'TOKEN'), 'unset');
    assert.equal(seen(wsOther, 'TA_AGENT_BACKEND'), '__unset__');
    assert.equal(seen(wsOther, 'TA_CLAUDE_BACKEND'), '__unset__');
    // An Official Claude terminal still runs on the managed home, without the host's Anthropic variables; a plain shell is untouched.
    assert.equal(seen(wsOther, 'CLAUDE_CONFIG_DIR'), path.join(home, '.config', 't-agent', 'claude'));
    assert.equal(seen(wsOther, 'ANTHROPIC_BASE_URL'), '__unset__');
    assert.equal(terminal.listTerminals(made.id).find(row => row.terminal_id === other.terminal_id).backend, undefined);
    const otherArgs = argsOf(wsOther);
    assert.equal(otherArgs.some(arg => /model_provider|ta-glm|ta-deepseek/.test(arg)), false);

    // A plain shell sees none of it either.
    const shell = terminal.createTerminal(made.id);
    const wsShell = attach(made.id, shell.terminal_id);
    assert.ok(await until(() => wsShell.controls.some(message => message.type === 'history')));
    wsShell.emit('message', Buffer.from('echo "plain:${ANTHROPIC_AUTH_TOKEN-unset}:${TA_AGENT_BACKEND-unset}:${CLAUDE_CONFIG_DIR-unset}"\r'), false);
    assert.ok(await until(() => /plain:unset:unset:unset\r?\n/.test(wsShell.output)), `the plain shell sees no backend and no Claude home: ${wsShell.output.slice(-200)}`);

    // Nothing stored or printed holds a key: rows, the listings, the shared state and the log.
    const dump = JSON.stringify({
      rows: db.prepare('SELECT * FROM task_terminals').all(), listing: terminal.listTerminals(made.id),
      state: db.prepare('SELECT key, value FROM system_state').all(), tasks: db.prepare('SELECT * FROM tasks').all(),
    });
    for (const key of [KEY_DEEPSEEK, KEY_GLM]) {
      assert.equal(dump.includes(key), false, 'no row, listing or state holds a key');
      assert.equal(logged.join('\n').includes(key), false, 'the log never has a key');
    }
    terminal.closeTaskTerminals(made.id);
  });
}

test('Official adds no provider flag and types the same command; its Claude shell no longer inherits the host\'s Anthropic variables', async () => {
  const made = task('official unchanged');
  const claude = terminal.createTerminal(made.id, { agent: 'claude' });
  const wsClaude = attach(made.id, claude.terminal_id);
  await ran('claude', wsClaude);
  const claudeArgs = argsOf(wsClaude);
  assert.deepEqual(claudeArgs.filter((arg, index) => index !== claudeArgs.indexOf('--settings') + 1), ['--session-id', rowOf(claude.terminal_id).agent_session_id, '--settings']);
  assert.equal(seen(wsClaude, 'ANTHROPIC_BASE_URL'), '__unset__', 'the service\'s base URL does not reach an Official Claude terminal either');
  assert.equal(seen(wsClaude, 'CLAUDE_CONFIG_DIR'), path.join(home, '.config', 't-agent', 'claude'));
  terminal.closeTaskTerminals(made.id);
});

test('a backend without a key is refused with 409 and makes no row; an agent without backends is INVALID_BACKEND', () => {
  const keyless = tasks.createTask('keyless', { title: 'no keys at all' });
  const rows = () => db.prepare('SELECT COUNT(*) AS n FROM task_terminals').get().n;
  const before = rows();
  for (const [agent, backend, code] of [['claude', 'glm', 'GLM_KEY_MISSING'], ['claude', 'deepseek', 'DEEPSEEK_KEY_MISSING']]) {
    assert.throws(() => terminal.createTerminal(keyless.id, { agent, backend }), error => error.message === code && error.statusCode === 409 && /key is saved/.test(error.detail), `${agent} ${backend}`);
  }
  assert.throws(() => terminal.createTerminal(keyless.id, { agent: 'claude', backend: 'glm' }), error => error.detail === 'No GLM API key or Coding Plan key is saved. Set it in Settings, Agent backends, then try again.');
  assert.equal(rows(), before, 'no terminal was made');
  const owned = task('invalid backends');
  for (const body of [{ agent: 'notebook', backend: 'deepseek' }, { backend: 'glm' }, { agent: 'claude', backend: 'gpt' }, { agent: 'codex', backend: 'glm' }, { agent: 'claude', backend: 7 }]) {
    assert.throws(() => terminal.createTerminal(owned.id, body), error => error.message === 'INVALID_BACKEND' && error.statusCode === 400, JSON.stringify(body));
  }
  // Official, spelled four ways, is no backend.
  for (const backend of [undefined, null, '', 'official']) assert.equal(rowOf(terminal.createTerminal(owned.id, { agent: 'claude', backend }).terminal_id).backend, null);
});

test('a session resumes on any backend: no BACKEND_MISMATCH, and the row records the backend asked for', () => {
  keysOf('owner', 'deepseek', { apiKey: KEY_DEEPSEEK });
  keysOf('owner', 'glm', { apiKey: KEY_GLM });
  const made = task('resume anywhere');
  for (const agent of ['claude']) {
    const sessionId = 'abcdef12-0000-4000-8000-0000000000a1';
    const first = terminal.createTerminal(made.id, { agent, backend: 'deepseek', session_id: sessionId });
    assert.equal(first.backend, 'deepseek');
    const toGlm = terminal.createTerminal(made.id, { agent, backend: 'glm', session_id: sessionId });
    assert.equal(toGlm.backend, 'glm');
    const toOfficial = terminal.createTerminal(made.id, { agent, session_id: sessionId });
    assert.equal(toOfficial.backend, undefined);
    assert.equal(rowOf(toOfficial.terminal_id).agent_session_id, sessionId);
    assert.equal(rowOf(toOfficial.terminal_id).backend, null);
  }
  terminal.closeTaskTerminals(made.id);
});

test('a resume on Official after a provider types the model of the transcript; on a provider it types none', async () => {
  keysOf('owner', 'glm', { apiKey: KEY_GLM, region: 'cn' });
  const made = task('resume flags');
  const dir = path.join(root, 'tasks', 'resume-flags');
  fs.mkdirSync(dir, { recursive: true });
  db.prepare('UPDATE tasks SET work_dir = ? WHERE id = ?').run(dir, made.id);

  // Claude: the model flag right after --resume <id>, before --settings.
  const folder = path.join(home, '.config', 't-agent', 'claude', 'projects', claudeProjectName(dir));
  fs.mkdirSync(folder, { recursive: true });
  const claudeId = 'c1a0de00-1111-4000-8000-000000000002';
  const answer = model => ({ type: 'assistant', message: { role: 'assistant', model, content: [] } });
  const user = { type: 'user', message: { content: 'hi' } };
  const transcript = rows => fs.writeFileSync(path.join(folder, `${claudeId}.jsonl`), jsonl(rows));
  transcript([user, answer('claude-sonnet-4-5'), answer('glm-5.4[1m]')]);
  const claudeOfficial = terminal.createTerminal(made.id, { agent: 'claude', session_id: claudeId });
  const wsClaude = attach(made.id, claudeOfficial.terminal_id);
  await ran('claude', wsClaude);
  assert.deepEqual(argsOf(wsClaude).slice(0, 4), ['--resume', claudeId, '--model', 'claude-sonnet-4-5']);
  assert.equal(argsOf(wsClaude)[4], '--settings');
  transcript([user, answer('deepseek-flash[1m]')]);
  assert.match(terminal.reopenCommand(made.id, claudeOfficial.terminal_id, dir, false), /^claude --resume c1a0de00-1111-4000-8000-000000000002 --model default /);
  transcript([user, answer('deepseek-flash[1m]'), answer('claude-opus-4-8')]);
  assert.doesNotMatch(terminal.reopenCommand(made.id, claudeOfficial.terminal_id, dir, false), /--model/);
  // A Claude terminal on a provider resumes with no model flag: its model is in its environment.
  transcript([user, answer('claude-sonnet-4-5'), answer('glm-5.4[1m]')]);
  const claudeGlm = terminal.createTerminal(made.id, { agent: 'claude', backend: 'glm', session_id: claudeId });
  assert.doesNotMatch(terminal.reopenCommand(made.id, claudeGlm.terminal_id, dir, false), /--model/);
  terminal.closeTaskTerminals(made.id);
});

test('the listings name the backend of Claude sessions: a row decides, else the transcript hints', async () => {
  keysOf('owner', 'glm', { apiKey: KEY_GLM });
  const made = task('listings');
  const dir = path.join(root, 'tasks', 'listings');
  fs.mkdirSync(dir, { recursive: true });
  db.prepare('UPDATE tasks SET work_dir = ? WHERE id = ?').run(dir, made.id);
  const record = db.prepare('SELECT id, work_dir, md_path FROM tasks WHERE id = ?').get(made.id);
  const folder = path.join(home, '.config', 't-agent', 'claude', 'projects', claudeProjectName(dir));
  fs.mkdirSync(folder, { recursive: true });
  const user = { type: 'user', message: { content: 'hi' } };
  const answer = model => ({ type: 'assistant', message: { role: 'assistant', model, content: [] } });
  const claude = (id, model) => fs.writeFileSync(path.join(folder, `${id}.jsonl`), jsonl([user, answer(model)]));
  claude('aaaaaaaa-1000-4000-8000-000000000001', 'glm-5.4[1m]'); // no row: the hint
  claude('aaaaaaaa-1000-4000-8000-000000000002', 'deepseek-flash'); // a row on Official says null
  claude('aaaaaaaa-1000-4000-8000-000000000003', 'claude-opus-4-8'); // a row on GLM says glm
  terminal.createTerminal(made.id, { agent: 'claude', session_id: 'aaaaaaaa-1000-4000-8000-000000000002' });
  terminal.createTerminal(made.id, { agent: 'claude', backend: 'glm', session_id: 'aaaaaaaa-1000-4000-8000-000000000003' });
  const byId = agent => Object.fromEntries(terminal.listAgentSessions(record, agent).map(row => [row.id.slice(-1), row.backend]));
  assert.deepEqual(byId('claude'), { 1: 'glm', 2: undefined, 3: 'glm' });
  assert.deepEqual(byId('codex'), {}, 'there are no Codex sessions to list');
  assert.deepEqual(byId('opencode'), {}, 'there are no OpenCode sessions to list');
  // The task's terminal list names the backend of the rows.
  const names = terminal.listTerminals(made.id).map(row => row.backend);
  assert.equal(names.filter(name => name === 'glm').length, 1);
  terminal.closeTaskTerminals(made.id);
});

test('there is no Codex or OpenCode terminal, no Codex version check and no Codex backend: a request for one is a plain shell', () => {
  keysOf('owner', 'deepseek', { apiKey: KEY_DEEPSEEK });
  keysOf('owner', 'glm', { apiKey: KEY_GLM });
  const made = task('codex gone');
  assert.equal('pairAvailable' in terminal, false);
  assert.equal('setCodexVersionProbe' in terminal, false);
  const plain = terminal.createTerminal(made.id, { agent: 'codex' });
  assert.equal(plain.agent, null);
  assert.equal(plain.backend, undefined);
  assert.equal(rowOf(plain.terminal_id).agent, null);
  const withSession = terminal.createTerminal(made.id, { agent: 'codex', session_id: 'c0dec0de-1111-4000-8000-000000000001' });
  assert.equal(rowOf(withSession.terminal_id).agent_session_id, null, 'no session is bound to a plain shell');
  assert.throws(() => terminal.createTerminal(made.id, { agent: 'codex', backend: 'deepseek' }), error => error.message === 'INVALID_BACKEND' && error.statusCode === 400);
  assert.deepEqual(terminal.listAgentSessions({ work_dir: root }, 'codex'), []);
  // OpenCode was removed the same way.
  const plainOpencode = terminal.createTerminal(made.id, { agent: 'opencode' });
  assert.equal(plainOpencode.agent, null);
  assert.equal(rowOf(plainOpencode.terminal_id).agent, null);
  assert.equal(rowOf(terminal.createTerminal(made.id, { agent: 'opencode', session_id: 'c0dec0de-1111-4000-8000-000000000002' }).terminal_id).agent_session_id, null);
  assert.throws(() => terminal.createTerminal(made.id, { agent: 'opencode', backend: 'glm' }), error => error.message === 'INVALID_BACKEND' && error.statusCode === 400);
  assert.deepEqual(terminal.listAgentSessions({ work_dir: root }, 'opencode'), []);
  terminal.closeTaskTerminals(made.id);
});

test('a server started inside a provider terminal passes neither marker nor key on', () => {
  const polluted = { PATH: '/usr/bin', TA_AGENT_BACKEND: 'glm', ANTHROPIC_AUTH_TOKEN: KEY_GLM, TA_CLAUDE_BACKEND: 'glm' };
  const made = task('inherited env');
  const launch = terminal.terminalLaunch(made.id, 'default', root, { peer: false });
  for (const name of Object.keys(polluted).filter(key => key !== 'PATH')) assert.equal(Object.hasOwn(launch.env, name), false, `${name} is not passed on from the service's own environment`);
  const old = Object.fromEntries(Object.keys(polluted).map(name => [name, process.env[name]]));
  Object.assign(process.env, polluted);
  try {
    const inside = terminal.terminalLaunch(made.id, 'default', root, { peer: false });
    for (const name of Object.keys(polluted).filter(key => key !== 'PATH')) assert.equal(Object.hasOwn(inside.env, name), false, `${name} is stripped`);
  } finally { for (const [name, value] of Object.entries(old)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
});
