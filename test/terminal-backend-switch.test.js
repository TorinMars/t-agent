// The switch of a running session's backend through the real routes, with real shells and FAKE `claude` and `codex` executables ("Switch" in
// docs/design/agent-backends.md). Official -> DeepSeek -> GLM -> Official on one row, for Claude and for Codex: the same terminal id, title and place; the CLI of
// the new shell is started with the resume of the same session and the variables of the new backend only; the old shell is gone; the key of the old backend is not
// in the new environment; the keys are nowhere else. No real CLI, no model, no provider. Needs the terminal launch of package B (Codex and GLM).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-backend-switch-')));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'backend-switch-test-secret-backend-switch-test';
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
for (const dir of [home, bin, path.join(root, 'tasks')]) fs.mkdirSync(dir, { recursive: true });
process.env.HOME = home;
for (const name of ['TA_CLAUDE_BACKEND', 'TA_AGENT_BACKEND', 'ANTHROPIC_AUTH_TOKEN', 'TA_CODEX_API_KEY']) delete process.env[name];

const KEYS = { deepseek: 'sk-test-DEEPSEEK-switch-KEY-1a2b3c', glm: 'sk-test-GLM-switch-KEY-9z8y7x' };
fs.writeFileSync(path.join(root, 'key-deepseek'), KEYS.deepseek);
fs.writeFileSync(path.join(root, 'key-glm'), KEYS.glm);
// Both fakes print what they see (never a key: only which key the variable equals), then wait so the shell stays busy.
const kind = variable => `if [ -z "\${${variable}+x}" ]; then echo "FAKE-KEY=unset"; elif [ "$${variable}" = "$(cat '${root}/key-deepseek')" ]; then echo "FAKE-KEY=deepseek"; elif [ "$${variable}" = "$(cat '${root}/key-glm')" ]; then echo "FAKE-KEY=glm"; else echo "FAKE-KEY=other"; fi`;
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
echo "FAKE-BEGIN claude"
echo "FAKE-ARGS=$*"
echo "FAKE-BACKEND=\${TA_AGENT_BACKEND-__unset__}"
echo "FAKE-BASE=\${ANTHROPIC_BASE_URL-__unset__}"
${kind('ANTHROPIC_AUTH_TOKEN')}
sid=""; prev=""
for a in "$@"; do case "$prev" in --session-id|--resume) sid="$a";; esac; prev="$a"; done
name=$(printf %s "$PWD" | sed 's/[^A-Za-z0-9]/-/g')
mkdir -p "$HOME/.claude/projects/$name"
[ -n "$sid" ] && printf '{"type":"user","message":{"content":"hello"}}\\n' >> "$HOME/.claude/projects/$name/$sid.jsonl"
echo "FAKE-END"
sleep 60
`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
case "$1" in --version) echo "codex-cli 0.172.0"; exit 0;; esac
# The model catalog dump the launch asks for once ("Codex model catalog" in docs/design/agent-backends.md).
case "$1" in debug) echo '{"models":[{"slug":"gpt-fake","priority":1,"input_modalities":["text"],"supported_reasoning_levels":[]}]}'; exit 0;; esac
echo "FAKE-BEGIN codex"
echo "FAKE-ARGS=$*"
echo "FAKE-BACKEND=\${TA_AGENT_BACKEND-__unset__}"
echo "FAKE-BASE=\${TA_CODEX_BASE_URL-__unset__}"
${kind('TA_CODEX_API_KEY')}
# Like Codex 0.172: a thread keeps the model provider it began under, so a resume under another provider is refused; a fork copies the history into a new thread.
provider=$(printf %s "$*" | sed -n 's/.*model_provider=\\(ta-[a-z]*\\).*/\\1/p'); [ -z "$provider" ] && provider=openai
newid() { uuidgen | tr 'A-Z' 'a-z'; }
write() {
  dir="$HOME/.codex/sessions/2026/12/02"; mkdir -p "$dir"
  printf '{"type":"session_meta","payload":{"id":"%s","cwd":"%s","timestamp":"%s","model_provider":"%s"%s}}\\n' "$1" "$PWD" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$provider" "$2" > "$dir/rollout-2026-12-02T00-00-00-$1.jsonl"
}
case "$1" in
  resume|fork)
    old=$(find "$HOME/.codex/sessions" -name "*-$2.jsonl" | head -1)
    was=$(grep -o '"model_provider":"[^"]*"' "$old" | head -1 | cut -d'"' -f4)
    if [ "$1" = resume ] && [ "$was" != "$provider" ]; then echo "Cannot change this thread's model provider from $was to $provider on resume"; exit 1; fi
    if [ "$1" = fork ]; then write "$(newid)" ",\\"forked_from_id\\":\\"$2\\""; fi;;
  *) write "$(newid)" "";;
esac
echo "FAKE-END"
sleep 60
`, { mode: 0o755 });
for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
process.env.PATH = `${bin}:${process.env.PATH}`;

const logged = [];
for (const level of ['log', 'warn', 'error', 'info']) {
  const original = console[level].bind(console);
  console[level] = (...args) => { logged.push(args.map(String).join(' ')); original(...args); };
}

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
  const service = terminal.agentBackendSettings();
  service.save('owner', { backend: 'deepseek', api_key: KEYS.deepseek });
  service.save('owner', { backend: 'glm', api_key: KEYS.glm });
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
// The fake CLI draws its first lines at once, which the activity tracker reads as work for a moment: a switch waits until the shell is quiet, as a person would.
const settled = async (taskId, id) => {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const state = (await call('GET', `/${taskId}/terminals/${id}/backends`)).body.state;
    if (state !== 'running' && state !== 'waiting') return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('the fake shell never became quiet');
};
const rowOf = id => db.prepare('SELECT * FROM task_terminals WHERE terminal_id = ?').get(id);

// What each backend must show in the CLI's own output.
const EXPECT = {
  claude: { official: { backend: '__unset__', key: 'unset' }, deepseek: { backend: 'deepseek', key: 'deepseek', base: 'http://127.0.0.1:1/api/deepseek-compat' }, glm: { backend: 'glm', key: 'glm', base: 'https://open.bigmodel.cn/api/anthropic' } },
  codex: { official: { backend: '__unset__', key: 'unset' }, deepseek: { backend: 'deepseek', key: 'deepseek', base: '"https://api.deepseek.com/"' }, glm: { backend: 'glm', key: 'glm', base: '"https://open.bigmodel.cn/api/v1"' } },
};

for (const agent of ['claude', 'codex']) {
  test(`${agent}: Official -> DeepSeek -> GLM -> Official on one row, the same conversation each time`, async () => {
    const task = tasks.createTask('owner', { title: `switch ${agent}` });
    const first = terminal.createTerminal(task.id, { agent, title: 'Keep me' });
    const other = terminal.createTerminal(task.id, { agent: null });
    const id = first.terminal_id;
    let ws = attach(task.id, id);
    assert.ok(await until(() => ws.output.includes('FAKE-END')), `the fake ${agent} ran: ${ws.output.slice(-300)}`);
    assert.equal(seen(ws, 'KEY'), 'unset');
    // The conversation exists on disk now: Claude knows its id from the start; a Codex session is bound from its rollout file.
    const options = await call('GET', `/${task.id}/terminals/${id}/backends`);
    assert.equal(options.status, 200);
    assert.equal(options.body.agent, agent);
    assert.equal(options.body.current, null);
    assert.equal(options.body.session, 'resume');
    assert.deepEqual(options.body.options.map(option => option.id), [null, 'deepseek', 'glm']);
    assert.ok(options.body.options.every(option => option.available), JSON.stringify(options.body.options));
    assert.deepEqual(options.body.options.map(option => option.key_set).slice(1), [true, true]);
    const firstId = rowOf(id).agent_session_id;
    assert.match(firstId, /^[0-9a-f-]{36}$/);
    // What each choice does with the conversation, said before the switch: Claude resumes everywhere; Codex forks onto a provider and starts fresh on Official.
    assert.deepEqual(options.body.options.map(option => option.session), agent === 'claude' ? ['resume', 'resume', 'resume'] : ['resume', 'fork', 'fork']);
    let sessionId = firstId; // the conversation the row is bound to now: a Codex fork binds a new thread each time
    const order = () => terminal.listTerminals(task.id).map(row => [row.terminal_id, row.title]);
    const before = order();
    assert.deepEqual(before.map(row => row[0]), [id, other.terminal_id]);

    let from = 'official';
    const earlier = [];
    for (const to of ['deepseek', 'glm', 'official']) {
      await settled(task.id, id);
      const oldWs = ws;
      const listed = (await call('GET', `/${task.id}/terminals/${id}/backends`)).body.options.find(option => (option.id || 'official') === to).session;
      const answer = await call('POST', `/${task.id}/terminals/${id}/backend`, { backend: to === 'official' ? null : to });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      // Claude: the same session resumes each time. Codex: a fork onto a provider (a new thread, the answer says so), a fresh conversation back on Official.
      const verb = agent === 'claude' ? 'resume' : to === 'official' ? 'fresh' : 'fork';
      assert.equal(listed, verb, 'the options said it beforehand');
      assert.deepEqual(answer.body, { terminal_id: id, agent, backend: to === 'official' ? null : to, changed: true, resumed: verb !== 'fresh', ...(verb === 'fork' ? { forked: true } : {}) });
      assert.equal(rowOf(id).backend, to === 'official' ? null : to);
      assert.equal(oldWs.readyState, 3, 'the page of the old shell was closed');
      assert.deepEqual(order(), before.map(([tid, title]) => [tid, tid === id ? 'Keep me' : title]), 'the same id, title and place');
      assert.equal(terminal.listTerminals(task.id).find(row => row.terminal_id === id).backend, to === 'official' ? undefined : to);
      ws = attach(task.id, id);
      assert.ok(await until(() => ws.output.includes('FAKE-END')), `${agent} on ${to}: ${ws.output.slice(-300)}`);
      assert.equal(ws.output.split('FAKE-BEGIN').length, 2, 'one shell, the old one is gone');
      const wanted = EXPECT[agent][to];
      assert.equal(seen(ws, 'BACKEND'), wanted.backend);
      assert.equal(seen(ws, 'KEY'), wanted.key, `only the key of ${to} is there (not ${from})`);
      if (wanted.base) assert.equal(seen(ws, 'BASE'), wanted.base);
      const args = seen(ws, 'ARGS');
      if (agent === 'claude') {
        assert.equal(rowOf(id).agent_session_id, sessionId, 'the same conversation');
        assert.ok(args.includes(`--resume ${sessionId}`), `the resume of the same session: ${args.slice(0, 200)}`);
      } else if (verb === 'fork') {
        assert.ok(args.startsWith(`fork ${sessionId} `), `a fork of the current thread, no resume: ${args.slice(0, 200)}`);
        assert.ok(args.includes(`model_provider=ta-${to}`), args.slice(0, 300));
        assert.ok(await until(() => rowOf(id).agent_session_id && rowOf(id).agent_session_id !== sessionId), 'the row follows the new thread');
        earlier.push(sessionId);
        sessionId = rowOf(id).agent_session_id;
        assert.match(sessionId, /^[0-9a-f-]{36}$/);
      } else {
        assert.equal(/^(resume|fork)\b/.test(args), false, `a fresh start, no resume and no fork: ${args.slice(0, 200)}`);
        assert.equal(args.includes('model_provider'), false);
        assert.equal(rowOf(id).agent_session_id === null || !earlier.includes(rowOf(id).agent_session_id), true, 'the row left the old thread');
        earlier.push(sessionId);
        // The new conversation is bound as soon as it is listed.
        assert.ok(await until(() => { terminal.listTerminals(task.id); const bound = rowOf(id).agent_session_id; return bound && !earlier.includes(bound); }), 'the row binds the new conversation');
        sessionId = rowOf(id).agent_session_id;
      }
      for (const key of Object.values(KEYS)) assert.equal(ws.output.includes(key), false, 'no key on the screen');
      from = to;
    }
    if (agent === 'codex') {
      // Every earlier thread is still on disk and listed (a real earlier conversation), none of them bound to the row any more.
      const listed = terminal.listAgentSessions(task, 'codex').map(entry => entry.id);
      for (const old of earlier) assert.ok(listed.includes(old), `the earlier thread ${old} is listed`);
      assert.ok(listed.includes(sessionId), 'the new conversation is listed too');
      assert.equal(earlier.includes(sessionId), false);
      assert.equal(terminal.listAgentSessions(task, 'codex').every(entry => !('provider' in entry) && !('forked_from' in entry)), true, 'the listing keeps its own shape');
      assert.equal(earlier.length, 3);
    }

    // The same backend: nothing restarts.
    const same = await call('POST', `/${task.id}/terminals/${id}/backend`, { backend: 'official' });
    assert.deepEqual(same.body, { terminal_id: id, agent, backend: null, changed: false, resumed: false });
    assert.equal(ws.readyState, 1);

    // Refusals leave the shell alone: a plain terminal, a bad id, a body without a backend.
    assert.equal((await call('GET', `/${task.id}/terminals/${other.terminal_id}/backends`)).body.error, 'INVALID_BACKEND');
    assert.equal((await call('POST', `/${task.id}/terminals/${other.terminal_id}/backend`, { backend: 'glm' })).status, 400);
    assert.equal((await call('POST', `/${task.id}/terminals/${id}/backend`, { backend: 'gpt' })).body.error, 'INVALID_BACKEND');
    assert.equal((await call('POST', `/${task.id}/terminals/${id}/backend`, {})).status, 400);
    assert.equal((await call('GET', `/${task.id}/terminals/nope/backends`)).status, 404);
    assert.equal(ws.readyState, 1);
    terminal.closeTaskTerminals(task.id);
  });
}

test('a provider without a key is refused with 409 before anything is stopped; the keys are nowhere stored in the clear', async () => {
  const task = tasks.createTask('owner', { title: 'switch no key' });
  const made = terminal.createTerminal(task.id, { agent: 'claude' });
  const ws = attach(task.id, made.terminal_id);
  assert.ok(await until(() => ws.output.includes('FAKE-END')));
  terminal.agentBackendSettings().save('owner', { backend: 'glm', clear: true });
  const answer = await call('POST', `/${task.id}/terminals/${made.terminal_id}/backend`, { backend: 'glm' });
  assert.equal(answer.status, 409);
  assert.equal(answer.body.error, 'GLM_KEY_MISSING');
  assert.match(answer.body.message, /GLM/);
  assert.equal(rowOf(made.terminal_id).backend, null);
  assert.equal(ws.readyState, 1, 'the running shell was not touched');
  const options = await call('GET', `/${task.id}/terminals/${made.terminal_id}/backends`);
  assert.equal(options.body.options.find(option => option.id === 'glm').key_set, false);
  const dump = JSON.stringify({ rows: db.prepare('SELECT * FROM task_terminals').all(), tasks: db.prepare('SELECT * FROM tasks').all(), state: db.prepare('SELECT key, value FROM system_state').all(), log: logged });
  for (const key of Object.values(KEYS)) assert.equal(dump.includes(key), false, 'no key in rows, state or the log');
  terminal.closeTaskTerminals(task.id);
});
