const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-agent-terminals-'));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
// The managed Claude home depends on the service environment ("The Claude home of a session" in docs/design/agent-homes.md): no other one here.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.TA_AGENT_BACKEND;
delete process.env.TA_CLAUDE_BACKEND;
const db = require('../db');
const tasks = require('../test-support/older-tasks').olderTasks(require('../services/engine-tasks'), db);
const terminal = require('../routes/terminal');

const task = tasks.createTask('owner', { title: 'agents' });
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const claudeRoot = path.join(home, '.config', 't-agent', 'claude');
const claudeFolder = path.join(claudeRoot, 'projects', task.work_dir.replace(/[^A-Za-z0-9]/g, '-'));
const titles = () => Object.fromEntries(terminal.listTerminals(task.id).map(row => [row.terminal_id, [row.agent || null, row.title]]));

test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('a Claude terminal keeps its session id and follows the session title', () => {
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  assert.equal(row.agent, 'claude');
  const stored = db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(row.terminal_id);
  assert.match(stored.agent_session_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(titles()[row.terminal_id], ['claude', 'Claude 2'], 'no session file yet: the stored name');
  fs.mkdirSync(claudeFolder, { recursive: true });
  const file = path.join(claudeFolder, `${stored.agent_session_id}.jsonl`);
  fs.writeFileSync(file, jsonl([{ type: 'user', message: { content: 'first prompt' } }, { type: 'ai-title', aiTitle: 'Generated name' }]));
  assert.deepEqual(titles()[row.terminal_id], ['claude', 'Generated name']);
  fs.appendFileSync(file, jsonl([{ type: 'custom-title', customTitle: 'Renamed in Claude' }]));
  assert.deepEqual(titles()[row.terminal_id], ['claude', 'Renamed in Claude']);
  assert.deepEqual(titles().default, [null, 'Terminal 1']);
});

test('a name given at creation, or by a rename, wins over the Claude session title', () => {
  const named = terminal.createTerminal(task.id, { agent: 'claude', title: '\u8bc4\u5ba1 review' });
  assert.equal(named.title, '\u8bc4\u5ba1 review');
  const plain = terminal.createTerminal(task.id, { agent: 'claude' });
  const sessionOf = id => db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(id).agent_session_id;
  fs.mkdirSync(claudeFolder, { recursive: true });
  for (const row of [named, plain]) {
    fs.writeFileSync(path.join(claudeFolder, `${sessionOf(row.terminal_id)}.jsonl`),
      jsonl([{ type: 'user', message: { content: 'first prompt' } }, { type: 'ai-title', aiTitle: 'Generated name' }, { type: 'custom-title', customTitle: 'Renamed in Claude' }]));
  }
  assert.deepEqual(titles()[named.terminal_id], ['claude', '\u8bc4\u5ba1 review'], 'the creation name stays');
  assert.deepEqual(titles()[plain.terminal_id], ['claude', 'Renamed in Claude'], 'without a name the session title is followed');
  terminal.renameTerminal(task.id, plain.terminal_id, 'Sidebar name');
  fs.appendFileSync(path.join(claudeFolder, `${sessionOf(plain.terminal_id)}.jsonl`), jsonl([{ type: 'ai-title', aiTitle: 'Newer generated name' }]));
  assert.deepEqual(titles()[plain.terminal_id], ['claude', 'Sidebar name'], 'a rename also wins from then on');
  for (const row of [named, plain]) { // leave the task as the next tests expect it (they count terminals)
    fs.rmSync(path.join(claudeFolder, `${sessionOf(row.terminal_id)}.jsonl`));
    db.prepare('DELETE FROM task_terminals WHERE terminal_id = ?').run(row.terminal_id);
  }
});

test('a new Codex terminal binds the session started after it and takes its thread name', () => {
  const row = terminal.createTerminal(task.id, { agent: 'codex' });
  const day = path.join(home, '.codex', 'sessions', '2026', '10', '25');
  fs.mkdirSync(day, { recursive: true });
  const meta = (id, timestamp) => ({ type: 'session_meta', payload: { id, cwd: task.work_dir, timestamp } });
  fs.writeFileSync(path.join(day, 'rollout-old.jsonl'), jsonl([meta('dddddddd-0000', new Date(Date.now() - 3600_000).toISOString())]));
  assert.equal(titles()[row.terminal_id][1], 'Codex 3', 'an older session is not claimed');
  fs.writeFileSync(path.join(day, 'rollout-new.jsonl'), jsonl([meta('eeeeeeee-1111', new Date(Date.now() + 1000).toISOString())]));
  fs.writeFileSync(path.join(home, '.codex', 'session_index.jsonl'), jsonl([{ id: 'eeeeeeee-1111', thread_name: 'Thread one' }, { id: 'eeeeeeee-1111', thread_name: 'Thread renamed' }]));
  assert.deepEqual(titles()[row.terminal_id], ['codex', 'Thread renamed']);
  assert.equal(db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(row.terminal_id).agent_session_id, 'eeeeeeee-1111');
});

test('a rename of a Codex terminal (the phone menu offers it) wins over a later thread rename', () => {
  const row = db.prepare("SELECT terminal_id FROM task_terminals WHERE agent = 'codex'").get();
  const index = path.join(home, '.codex', 'session_index.jsonl');
  const before = fs.readFileSync(index, 'utf8');
  assert.equal(terminal.renameTerminal(task.id, row.terminal_id, 'Phone name').title, 'Phone name');
  fs.appendFileSync(index, jsonl([{ id: 'eeeeeeee-1111', thread_name: 'Renamed later in Codex' }]));
  assert.deepEqual(titles()[row.terminal_id], ['codex', 'Phone name']);
  fs.writeFileSync(index, before); // the next tests read the thread names as they were
  db.prepare('UPDATE task_terminals SET title_custom = 0 WHERE terminal_id = ?').run(row.terminal_id);
});

test('a reopened agent terminal resumes its bound session', () => {
  const claude = db.prepare("SELECT terminal_id, agent_session_id FROM task_terminals WHERE agent = 'claude'").get();
  const codex = db.prepare("SELECT terminal_id, agent_session_id FROM task_terminals WHERE agent = 'codex'").get();
  assert.equal(terminal.reopenCommand(task.id, claude.terminal_id, task.work_dir), `claude --resume ${claude.agent_session_id}`);
  assert.equal(terminal.reopenCommand(task.id, codex.terminal_id, task.work_dir), 'codex resume eeeeeeee-1111');
  fs.rmSync(path.join(claudeFolder, `${claude.agent_session_id}.jsonl`));
  assert.equal(terminal.reopenCommand(task.id, claude.terminal_id, task.work_dir), `claude --session-id ${claude.agent_session_id}`, 'no file yet: start it again');
  assert.equal(terminal.reopenCommand(task.id, 'default', task.work_dir), null);
});

// "The environment of a Claude terminal" in docs/design/agent-homes.md: the service's Claude and Anthropic variables never reach a Claude shell.
test('a Claude terminal gets the managed CLAUDE_CONFIG_DIR and none of the service\'s Claude variables; a plain terminal keeps them', () => {
  const host = { ANTHROPIC_API_KEY: 'host-key', ANTHROPIC_BASE_URL: 'https://host-proxy.example', ANTHROPIC_MODEL: 'host-model', CLAUDE_CODE_OAUTH_TOKEN: 'host-token' };
  const before = Object.fromEntries(Object.keys(host).map(name => [name, process.env[name]]));
  Object.assign(process.env, host);
  try {
    const claude = terminal.terminalLaunch(task.id, 'env-claude', task.work_dir, { peer: false, agent: 'claude' });
    assert.equal(claude.env.CLAUDE_CONFIG_DIR, claudeRoot, 'the managed home of the terminal user');
    assert.equal(fs.statSync(claudeRoot).isDirectory(), true, 'and it exists before the shell starts');
    for (const name of Object.keys(host)) assert.equal(Object.hasOwn(claude.env, name), false, `${name} does not reach a Claude terminal`);
    assert.ok(!Object.keys(claude.env).some(name => /^(ANTHROPIC_|CLAUDE_)/.test(name) && name !== 'CLAUDE_CONFIG_DIR'), 'only CLAUDE_CONFIG_DIR itself');

    const plain = terminal.terminalLaunch(task.id, 'env-plain', task.work_dir, { peer: false });
    assert.equal(Object.hasOwn(plain.env, 'CLAUDE_CONFIG_DIR'), false, 'a plain terminal is not moved to the managed home');
    assert.equal(plain.env.ANTHROPIC_BASE_URL, host.ANTHROPIC_BASE_URL, 'and keeps the service\'s own environment');
    const codex = terminal.terminalLaunch(task.id, 'env-codex', task.work_dir, { peer: false, agent: 'codex' });
    assert.equal(Object.hasOwn(codex.env, 'CLAUDE_CONFIG_DIR'), false, 'Codex is unchanged');
    assert.equal(codex.env.ANTHROPIC_BASE_URL, host.ANTHROPIC_BASE_URL, 'and keeps the service\'s own environment');
  } finally {
    for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test('a Claude terminal on a backend still gets its provider variables on top of the managed home', () => {
  const key = 'sk-test-deepseek-managed-home';
  const service = require('../services/agent-backends');
  const original = service.createAgentBackends;
  service.createAgentBackends = () => ({ resolve: (owner, backend) => (backend === 'deepseek' ? { apiKey: key, keySource: 'own', region: '', claudeModel: '', claudeSmallModel: '', codexModel: '' } : null) });
  try {
    const launch = terminal.terminalLaunch(task.id, 'env-backend', task.work_dir, { peer: false, agent: 'claude', backend: 'deepseek' });
    assert.equal(launch.env.CLAUDE_CONFIG_DIR, claudeRoot);
    assert.equal(launch.env.ANTHROPIC_AUTH_TOKEN, key);
    assert.equal(launch.env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
    assert.equal(launch.env.TA_CLAUDE_BACKEND, 'deepseek');
    assert.equal(launch.env.ANTHROPIC_MODEL, 'deepseek-flash[1m]');
  } finally {
    service.createAgentBackends = original;
  }
});

test('a terminal row bound to a session from before the change resumes it; the legacy file is imported and left', () => {
  const sessionId = 'a11e9e00-0000-4000-8000-000000000001';
  const legacyFolder = path.join(home, '.claude', 'projects', task.work_dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(legacyFolder, { recursive: true });
  const text = jsonl([{ type: 'user', message: { content: 'before the change' } }]);
  fs.writeFileSync(path.join(legacyFolder, `${sessionId}.jsonl`), text);
  assert.equal(terminal.listAgentSessions(task, 'claude').some(row => row.id === sessionId), false, 'the legacy home is not listed');
  const row = terminal.createTerminal(task.id, { agent: 'claude', session_id: sessionId });
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --resume ${sessionId}`, 'a resume, not a new session with that id');
  const managed = path.join(claudeFolder, `${sessionId}.jsonl`);
  assert.equal(fs.readFileSync(managed, 'utf8'), text, 'the transcript is in the managed home');
  assert.equal(fs.statSync(managed).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(legacyFolder, `${sessionId}.jsonl`), 'utf8'), text, 'the legacy file is left where it is');
  assert.deepEqual(terminal.listAgentSessions(task, 'claude').map(item => item.id), [sessionId], 'listed from now on');
  fs.rmSync(managed);
  db.prepare('DELETE FROM task_terminals WHERE terminal_id = ?').run(row.terminal_id);
  fs.rmSync(path.join(home, '.claude'), { recursive: true, force: true });
});
