// Claude and Codex terminals on DeepSeek and GLM ("Agent backends" in docs/design/agent-backends.md), with real shells and FAKE `claude` and `codex` executables
// that print the NAMES and harmless values of the variables they see, which key (if any) the token equals, and where they saved their arguments. The codex fake
// also writes a rollout file with a session_meta and a turn_context, so the session binds. No real CLI, no model and no provider call. The settings service of package
// A is replaced by a stand-in through the lazy getter of routes/terminal.js.
// Checked: the environment of each of the four provider pairs (and only of that terminal), the typed command, the key nowhere else (arguments, `ps`, rows,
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
process.env.OPENAI_API_KEY = 'host-openai-key-not-for-providers';
for (const name of ['TA_CLAUDE_BACKEND', 'TA_AGENT_BACKEND', 'ANTHROPIC_AUTH_TOKEN', 'TA_CODEX_API_KEY', 'CLAUDE_CONFIG_DIR']) delete process.env[name];

const KEY_DEEPSEEK = 'sk-test-deepseek-PAIR-KEY-3c91aa07';
const KEY_GLM = 'sk-test-glm-PAIR-KEY-b7d2e154';
const keyFile = (name, value) => { const file = path.join(root, name); fs.writeFileSync(file, value); return file; };
const deepseekFile = keyFile('key-deepseek', KEY_DEEPSEEK);
const glmFile = keyFile('key-glm', KEY_GLM);
const argsDir = path.join(root, 'args');
fs.mkdirSync(argsDir);

// Which key a variable holds: the name of its backend, `other`, or `unset`. Both fakes also save their arguments, one per line, in a file named in the output.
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
show ANTHROPIC_BASE_URL ANTHROPIC_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_FABLE_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_SMALL_FAST_MODEL CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_AUTO_COMPACT_WINDOW CLAUDE_CODE_MAX_CONTEXT_TOKENS API_TIMEOUT_MS TA_AGENT_BACKEND TA_CLAUDE_BACKEND TA_CODEX_BASE_URL CLAUDE_CONFIG_DIR
echo "FAKE-TOKEN=$(which "\${ANTHROPIC_AUTH_TOKEN+$ANTHROPIC_AUTH_TOKEN}")"
if [ -z "\${ANTHROPIC_API_KEY+x}" ]; then echo "FAKE-APIKEY=unset"; else echo "FAKE-APIKEY=set"; fi
echo "FAKE-ARGS=$KEY_IN_ARGS"
echo "FAKE-CLAUDE-END"
sleep 60
`, { mode: 0o755 });
// The fake Codex: the rollout file Codex writes (session_meta, then a turn_context with the model it was asked for), so the terminal's session binds. The
// session_meta carries the current time: a new terminal binds only a session that started after it did (withAgentSessions), so a fixed date fails a day later.
fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
# The model catalog dump the launch asks for once ("Codex model catalog" in docs/design/agent-backends.md).
case "$1" in debug) echo '{"models":[{"slug":"gpt-fake","priority":1,"input_modalities":["text"],"supported_reasoning_levels":[]}]}'; exit 0;; esac
${checks}
if [ $# -gt 0 ]; then printf '%s\\n' "$@" > '${argsDir}'/codex-$$.txt; else : > '${argsDir}'/codex-$$.txt; fi
echo "FAKE-ARGFILE=codex-$$.txt"
ID=$(printf 'c0dec0de-0000-4000-8000-%012d' $$)
case "$1" in resume) ID="$2";; esac
DAY="$HOME/.codex/sessions/2026/12/02"
mkdir -p "$DAY"
MODEL="\${TA_CODEX_MODEL:-gpt-5.5}"
FILE=$(ls "$HOME"/.codex/sessions/*/*/*/rollout-*-$ID.jsonl 2>/dev/null | head -1)
[ -n "$FILE" ] || FILE="$DAY/rollout-2026-12-02T10-00-00-$ID.jsonl"
if [ ! -f "$FILE" ]; then printf '{"type":"session_meta","payload":{"id":"%s","cwd":"%s","timestamp":"%s"}}\\n{"type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"hello"}]}}\\n' "$ID" "$(pwd -P)" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$FILE"; fi
printf '{"type":"turn_context","payload":{"model":"%s"}}\\n' "$MODEL" >> "$FILE"
echo "FAKE-CODEX-BEGIN"
show TA_CODEX_BASE_URL TA_CODEX_MODEL TA_CODEX_CATALOG TA_AGENT_BACKEND TA_CLAUDE_BACKEND ANTHROPIC_BASE_URL CLAUDE_CONFIG_DIR
echo "FAKE-TOKEN=$(which "\${TA_CODEX_API_KEY+$TA_CODEX_API_KEY}")"
if [ -z "\${OPENAI_API_KEY+x}" ]; then echo "FAKE-OPENAIKEY=unset"; else echo "FAKE-OPENAIKEY=set"; fi
echo "FAKE-ARGS=$KEY_IN_ARGS"
echo "FAKE-CODEX-END"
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

// The stand-in of services/agent-backends.js (package A): keys by owner and backend, GLM's region and the models of one owner.
const saved = new Map(); // `${owner}\0${backend}` -> config
const keysOf = (owner, backend, config) => saved.set(`${owner}\0${backend}`, { keySource: 'own', region: '', claudeModel: '', claudeSmallModel: '', codexModel: '', ...config });
require('../services/agent-backends').createAgentBackends = () => ({ resolve: (owner, backend) => saved.get(`${owner}\0${backend}`) || null });

const terminal = require('../routes/terminal');
terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');
terminal.setCodexVersionProbe(() => '0.172.0'); // the fake `codex` would sleep instead of printing a version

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
test('after a service restart a Codex terminal on GLM comes back on GLM with the same flags, the key read again', async () => {
  keysOf('owner', 'glm', { apiKey: KEY_GLM, region: 'intl' });
  const made = task('restore codex glm');
  const a = terminal.createTerminal(made.id, { agent: 'codex', backend: 'glm' });
  assert.equal(rowOf(a.terminal_id).backend, 'glm');
  db.prepare("INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES ('live_terminals_v1', ?, CURRENT_TIMESTAMP)")
    .run(JSON.stringify({ [`${made.id}:${a.terminal_id}`]: Date.now() - 1000 }));
  globalThis.keepLoop = setInterval(() => {}, 1000);
  const summary = terminal.restoreSessions({ intervalMs: 10, log() {} });
  assert.deepEqual(await summary.done, { started: 1, running: 0, failed: 0 });
  const ws = attach(made.id, a.terminal_id);
  await ran('codex', ws);
  assert.equal(seen(ws, 'TOKEN'), 'glm');
  assert.equal(seen(ws, 'TA_CODEX_BASE_URL'), '"https://api.z.ai/api/v1"');
  assert.equal(seen(ws, 'TA_AGENT_BACKEND'), 'glm');
  const args = argsOf(ws);
  assert.deepEqual(args.slice(0, 4), ['-c', 'model_provider=ta-glm', '-c', 'model_providers.ta-glm.name=GLM']);
  assert.equal(args.includes('model_context_window=512000'), false, 'GLM international leaves the context window out');
  terminal.closeTaskTerminals(made.id);
});

const PAIRS = [
  { agent: 'claude', backend: 'deepseek', key: KEY_DEEPSEEK },
  { agent: 'claude', backend: 'glm', key: KEY_GLM },
  { agent: 'codex', backend: 'deepseek', key: KEY_DEEPSEEK },
  { agent: 'codex', backend: 'glm', key: KEY_GLM },
];
for (const pair of PAIRS) {
  test(`${pair.agent} on ${pair.backend}: its environment and command, the key nowhere else, another terminal sees none of it`, async () => {
    keysOf('owner', 'deepseek', { apiKey: KEY_DEEPSEEK, codexModel: '' });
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
    if (pair.agent === 'claude') {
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
    } else {
      const spec = pair.backend === 'glm' ? { provider: 'ta-glm', label: 'GLM', url: '"https://open.bigmodel.cn/api/v1"', model: 'glm-5.4', effort: 'max', window: 'model_context_window=512000' }
        : { provider: 'ta-deepseek', label: 'DeepSeek', url: '"https://api.deepseek.com/"', model: 'deepseek-flash', effort: 'high', window: 'model_context_window=1048576' };
      assert.equal(seen(ws, 'TA_CODEX_BASE_URL'), spec.url);
      assert.equal(seen(ws, 'TA_CODEX_MODEL'), spec.model);
      const catalog = seen(ws, 'TA_CODEX_CATALOG');
      assert.match(catalog, new RegExp(`^"/.*/codex-backends/${pair.backend}(-[a-z]+)?\\.json"$`), 'the catalog file lib/codex-catalog.js made, as a TOML string');
      assert.ok(fs.existsSync(JSON.parse(catalog)), 'the catalog file exists');
      assert.equal(seen(ws, 'TA_CLAUDE_BACKEND'), '__unset__');
      assert.equal(seen(ws, 'CLAUDE_CONFIG_DIR'), '__unset__', 'a Codex terminal is not moved to the managed Claude home');
      assert.equal(seen(ws, 'OPENAIKEY'), 'set', 'the host\'s own OpenAI variable is left alone: Codex reads the key named by env_key');
      assert.deepEqual(args, ['-c', `model_provider=${spec.provider}`, '-c', `model_providers.${spec.provider}.name=${spec.label}`,
        '-c', `model_providers.${spec.provider}.base_url=${spec.url}`, '-c', `model_providers.${spec.provider}.env_key=TA_CODEX_API_KEY`,
        '-c', `model_providers.${spec.provider}.wire_api=responses`, '-c', `model_catalog_json=${catalog}`, '-c', `model_reasoning_effort=${spec.effort}`, '-c', spec.window,
        '-c', 'web_search=disabled', '-m', spec.model], 'the arguments the shell expanded');
    }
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
    assert.equal(seen(wsOther, 'TA_CODEX_BASE_URL'), '__unset__');
    // An Official Claude terminal still runs on the managed home, without the host's Anthropic variables; Codex and a plain shell are untouched.
    assert.equal(seen(wsOther, 'CLAUDE_CONFIG_DIR'), pair.agent === 'claude' ? path.join(home, '.config', 't-agent', 'claude') : '__unset__');
    assert.equal(seen(wsOther, 'ANTHROPIC_BASE_URL'), pair.agent === 'claude' ? '__unset__' : 'https://host-proxy.example');
    assert.equal(terminal.listTerminals(made.id).find(row => row.terminal_id === other.terminal_id).backend, undefined);
    const otherArgs = argsOf(wsOther);
    assert.equal(otherArgs.some(arg => /model_provider|ta-glm|ta-deepseek/.test(arg)), false);

    // A plain shell sees none of it either.
    const shell = terminal.createTerminal(made.id);
    const wsShell = attach(made.id, shell.terminal_id);
    assert.ok(await until(() => wsShell.controls.some(message => message.type === 'history')));
    wsShell.emit('message', Buffer.from('echo "plain:${TA_CODEX_API_KEY-unset}:${ANTHROPIC_AUTH_TOKEN-unset}:${TA_AGENT_BACKEND-unset}:${CLAUDE_CONFIG_DIR-unset}"\r'), false);
    assert.ok(await until(() => /plain:unset:unset:unset:unset\r?\n/.test(wsShell.output)), `the plain shell sees no backend and no Claude home: ${wsShell.output.slice(-200)}`);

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
  const codex = terminal.createTerminal(made.id, { agent: 'codex' });
  const wsCodex = attach(made.id, codex.terminal_id);
  await ran('codex', wsCodex);
  assert.deepEqual(argsOf(wsCodex), []);
  assert.equal(rowOf(codex.terminal_id).backend, null);
  // A reopen after the session exists resumes it, still with nothing added.
  await until(() => terminal.listTerminals(made.id).length > 0 && rowOf(codex.terminal_id) && (terminal.listTerminals(made.id), rowOf(codex.terminal_id).agent_session_id));
  const sessionId = rowOf(codex.terminal_id).agent_session_id;
  assert.ok(sessionId, 'the Codex session bound to its terminal');
  assert.equal(terminal.reopenCommand(made.id, codex.terminal_id, workDirOf(codex.terminal_id), false), `codex resume ${sessionId}`);
  terminal.closeTaskTerminals(made.id);
});

test('a backend without a key is refused with 409 and makes no row; an agent without backends is INVALID_BACKEND', () => {
  const keyless = tasks.createTask('keyless', { title: 'no keys at all' });
  const rows = () => db.prepare('SELECT COUNT(*) AS n FROM task_terminals').get().n;
  const before = rows();
  for (const [agent, backend, code] of [['claude', 'glm', 'GLM_KEY_MISSING'], ['codex', 'glm', 'GLM_KEY_MISSING'], ['codex', 'deepseek', 'DEEPSEEK_KEY_MISSING'], ['claude', 'deepseek', 'DEEPSEEK_KEY_MISSING']]) {
    assert.throws(() => terminal.createTerminal(keyless.id, { agent, backend }), error => error.message === code && error.statusCode === 409 && /API key is saved/.test(error.detail), `${agent} ${backend}`);
  }
  assert.throws(() => terminal.createTerminal(keyless.id, { agent: 'codex', backend: 'glm' }), error => error.detail === 'No GLM API key is saved. Set it in Settings, Agent backends, then try again.');
  assert.equal(rows(), before, 'no terminal was made');
  const owned = task('invalid backends');
  for (const body of [{ agent: 'opencode', backend: 'glm' }, { agent: 'notebook', backend: 'deepseek' }, { backend: 'glm' }, { agent: 'claude', backend: 'gpt' }, { agent: 'codex', backend: 7 }]) {
    assert.throws(() => terminal.createTerminal(owned.id, body), error => error.message === 'INVALID_BACKEND' && error.statusCode === 400, JSON.stringify(body));
  }
  // Official, spelled four ways, is no backend.
  for (const backend of [undefined, null, '', 'official']) assert.equal(rowOf(terminal.createTerminal(owned.id, { agent: 'codex', backend }).terminal_id).backend, null);
});

test('a session resumes on any backend: no BACKEND_MISMATCH, and the row records the backend asked for', () => {
  keysOf('owner', 'deepseek', { apiKey: KEY_DEEPSEEK });
  keysOf('owner', 'glm', { apiKey: KEY_GLM });
  const made = task('resume anywhere');
  for (const agent of ['claude', 'codex']) {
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

test('a resume on a provider types the Codex flags after `codex resume <id>`; on Official after a provider it types the model of the transcript', async () => {
  keysOf('owner', 'glm', { apiKey: KEY_GLM, region: 'cn' });
  const made = task('resume flags');
  const dir = path.join(root, 'tasks', 'resume-flags');
  fs.mkdirSync(dir, { recursive: true });
  db.prepare('UPDATE tasks SET work_dir = ? WHERE id = ?').run(dir, made.id);
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '02');
  fs.mkdirSync(day, { recursive: true });
  const codexId = 'c0dec0de-1111-4000-8000-000000000001';
  const rollout = rows => fs.writeFileSync(path.join(day, `rollout-2026-12-02T09-00-00-${codexId}.jsonl`), jsonl([{ type: 'session_meta', payload: { id: codexId, cwd: dir, timestamp: '2026-12-02T09:00:00.000Z' } }, ...rows]));
  const turn = model => ({ type: 'turn_context', payload: { model } });
  rollout([turn('gpt-5.5'), turn('deepseek-flash')]);

  // Codex: provider flags between `resume <id>` and nothing else.
  const onGlm = terminal.createTerminal(made.id, { agent: 'codex', backend: 'glm', session_id: codexId });
  const wsGlm = attach(made.id, onGlm.terminal_id);
  await ran('codex', wsGlm);
  const glmArgs = argsOf(wsGlm);
  assert.deepEqual(glmArgs.slice(0, 3), ['resume', codexId, '-c']);
  assert.equal(glmArgs.at(-1), 'glm-5.4');
  assert.equal(glmArgs.includes('gpt-5.5'), false, 'a provider terminal names the provider\'s model, not the old one');

  // Codex: Official after a provider names the newest model that is no provider's; and a transcript without a provider turn gets nothing.
  const onOfficial = terminal.createTerminal(made.id, { agent: 'codex', session_id: codexId });
  const wsOfficial = attach(made.id, onOfficial.terminal_id);
  await ran('codex', wsOfficial);
  assert.deepEqual(argsOf(wsOfficial), ['resume', codexId, '-m', 'gpt-5.5']);
  rollout([turn('gpt-5.5')]);
  assert.equal(terminal.reopenCommand(made.id, onOfficial.terminal_id, dir, false), `codex resume ${codexId}`);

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

test('the listings name the backend of Claude and Codex sessions: a row decides, else the transcript hints', async () => {
  keysOf('owner', 'glm', { apiKey: KEY_GLM });
  const made = task('listings');
  const dir = path.join(root, 'tasks', 'listings');
  fs.mkdirSync(dir, { recursive: true });
  db.prepare('UPDATE tasks SET work_dir = ? WHERE id = ?').run(dir, made.id);
  const record = db.prepare('SELECT id, work_dir, md_path FROM tasks WHERE id = ?').get(made.id);
  const folder = path.join(home, '.config', 't-agent', 'claude', 'projects', claudeProjectName(dir));
  fs.mkdirSync(folder, { recursive: true });
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '03');
  fs.mkdirSync(day, { recursive: true });
  const user = { type: 'user', message: { content: 'hi' } };
  const answer = model => ({ type: 'assistant', message: { role: 'assistant', model, content: [] } });
  const claude = (id, model) => fs.writeFileSync(path.join(folder, `${id}.jsonl`), jsonl([user, answer(model)]));
  const codex = (id, model) => fs.writeFileSync(path.join(day, `rollout-2026-12-03T09-00-00-${id}.jsonl`),
    jsonl([{ type: 'session_meta', payload: { id, cwd: dir, timestamp: '2026-12-03T09:00:00.000Z' } }, { type: 'turn_context', payload: { model } }]));
  claude('aaaaaaaa-1000-4000-8000-000000000001', 'glm-5.4[1m]'); // no row: the hint
  claude('aaaaaaaa-1000-4000-8000-000000000002', 'deepseek-flash'); // a row on Official says null
  claude('aaaaaaaa-1000-4000-8000-000000000003', 'claude-opus-4-8'); // a row on GLM says glm
  codex('bbbbbbbb-1000-4000-8000-000000000001', 'deepseek-flash'); // no row: the hint
  codex('bbbbbbbb-1000-4000-8000-000000000002', 'glm-5.4'); // a row on Official
  codex('bbbbbbbb-1000-4000-8000-000000000003', 'gpt-5.5'); // a row on GLM
  terminal.createTerminal(made.id, { agent: 'claude', session_id: 'aaaaaaaa-1000-4000-8000-000000000002' });
  terminal.createTerminal(made.id, { agent: 'claude', backend: 'glm', session_id: 'aaaaaaaa-1000-4000-8000-000000000003' });
  terminal.createTerminal(made.id, { agent: 'codex', session_id: 'bbbbbbbb-1000-4000-8000-000000000002' });
  terminal.createTerminal(made.id, { agent: 'codex', backend: 'glm', session_id: 'bbbbbbbb-1000-4000-8000-000000000003' });
  const byId = agent => Object.fromEntries(terminal.listAgentSessions(record, agent).map(row => [row.id.slice(-1), row.backend]));
  assert.deepEqual(byId('claude'), { 1: 'glm', 2: undefined, 3: 'glm' });
  assert.deepEqual(byId('codex'), { 1: 'deepseek', 2: undefined, 3: 'glm' });
  // The task's terminal list names the backend of both agents' rows.
  const names = terminal.listTerminals(made.id).map(row => row.backend);
  assert.equal(names.filter(name => name === 'glm').length, 2);
  terminal.closeTaskTerminals(made.id);
});

test('Codex on DeepSeek needs Codex 0.164.0: an older one is BACKEND_UNAVAILABLE (CODEX_TOO_OLD), read once per binary; GLM and unreadable versions pass', () => {
  keysOf('owner', 'deepseek', { apiKey: KEY_DEEPSEEK });
  keysOf('owner', 'glm', { apiKey: KEY_GLM });
  const made = task('codex version');
  let reads = 0;
  let version = 'codex-cli 0.150.0\n';
  terminal.setCodexVersionProbe(() => { reads += 1; return version; });
  assert.equal(terminal.pairAvailable('claude', 'deepseek'), true, 'Claude has no version condition');
  assert.equal(terminal.pairAvailable('codex', 'glm'), true);
  assert.equal(reads, 0, 'the version is read only where a condition needs it');
  assert.deepEqual(terminal.pairAvailable('codex', 'deepseek'), { reason: 'CODEX_TOO_OLD', message: 'Codex 0.150.0 is too old for DeepSeek. Update Codex to 0.164.0 or newer.' });
  const before = db.prepare('SELECT COUNT(*) AS n FROM task_terminals').get().n;
  assert.throws(() => terminal.createTerminal(made.id, { agent: 'codex', backend: 'deepseek' }),
    error => error.message === 'BACKEND_UNAVAILABLE' && error.statusCode === 409 && error.reason === 'CODEX_TOO_OLD' && /too old for DeepSeek/.test(error.detail));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_terminals').get().n, before, 'no terminal was made');
  assert.equal(reads, 1, 'one read for this binary');
  assert.equal(terminal.createTerminal(made.id, { agent: 'codex', backend: 'glm' }).backend, 'glm');
  terminal.setCodexVersionProbe(() => '0.164.0');
  assert.equal(terminal.pairAvailable('codex', 'deepseek'), true, 'the minimum itself runs');
  terminal.setCodexVersionProbe(() => '0.173.2');
  assert.equal(terminal.pairAvailable('codex', 'deepseek'), true);
  terminal.setCodexVersionProbe(() => null);
  assert.equal(terminal.pairAvailable('codex', 'deepseek'), true, 'a version that cannot be read does not block');
  terminal.setCodexVersionProbe(() => 'no version here');
  assert.equal(terminal.pairAvailable('codex', 'deepseek'), true);
  terminal.setCodexVersionProbe(() => '0.172.0');
  terminal.closeTaskTerminals(made.id);
});

test('a server started inside a provider terminal passes neither marker nor key on', () => {
  const polluted = { PATH: '/usr/bin', TA_AGENT_BACKEND: 'glm', TA_CODEX_API_KEY: KEY_GLM, TA_CODEX_BASE_URL: '"x"', TA_CODEX_MODEL: 'glm-5.4', ANTHROPIC_AUTH_TOKEN: KEY_GLM, TA_CLAUDE_BACKEND: 'glm' };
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

test('a Codex session that began under another provider is continued by `codex fork`, one that began under the same provider by `codex resume`', async () => {
  keysOf('owner', 'glm', { apiKey: KEY_GLM, region: 'cn' });
  const made = task('fork across providers');
  const dir = path.join(root, 'tasks', 'fork-across');
  fs.mkdirSync(dir, { recursive: true });
  db.prepare('UPDATE tasks SET work_dir = ? WHERE id = ?').run(dir, made.id);
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '02');
  fs.mkdirSync(day, { recursive: true });
  const write = (id, provider) => fs.writeFileSync(path.join(day, `rollout-2026-12-02T10-00-00-${id}.jsonl`), jsonl([{ type: 'session_meta', payload: { id, cwd: dir, timestamp: '2026-12-02T10:00:00.000Z', model_provider: provider } }]));
  const official = 'c0dec0de-2222-4000-8000-000000000001';
  const onGlm = 'c0dec0de-2222-4000-8000-000000000002';
  write(official, 'openai');
  write(onGlm, 'ta-glm');

  const forked = terminal.createTerminal(made.id, { agent: 'codex', backend: 'glm', session_id: official });
  const wsFork = attach(made.id, forked.terminal_id);
  await ran('codex', wsFork);
  assert.deepEqual(argsOf(wsFork).slice(0, 3), ['fork', official, '-c'], 'a thread of Official cannot be resumed under GLM: it is forked');
  assert.equal(rowOf(forked.terminal_id).backend, 'glm');

  const same = terminal.createTerminal(made.id, { agent: 'codex', backend: 'glm', session_id: onGlm });
  const wsSame = attach(made.id, same.terminal_id);
  await ran('codex', wsSame);
  assert.deepEqual(argsOf(wsSame).slice(0, 3), ['resume', onGlm, '-c'], 'a thread of GLM resumes on GLM');
  assert.equal(terminal.reopenCommand(made.id, same.terminal_id, dir, false).startsWith(`codex resume ${onGlm} `), true);
  assert.equal(terminal.reopenCommand(made.id, forked.terminal_id, dir, false).startsWith(`codex fork ${official} `), true, 'a restart before the copy is bound forks again');
});
