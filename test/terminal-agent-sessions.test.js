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

test('a name given at creation, or by a rename, wins over the Claude session title, until a /rename inside Claude', () => {
  const named = terminal.createTerminal(task.id, { agent: 'claude', title: '\u8bc4\u5ba1 review' });
  assert.equal(named.title, '\u8bc4\u5ba1 review');
  const plain = terminal.createTerminal(task.id, { agent: 'claude' });
  const sessionOf = id => db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(id).agent_session_id;
  fs.mkdirSync(claudeFolder, { recursive: true });
  const fileOf = row => path.join(claudeFolder, `${sessionOf(row.terminal_id)}.jsonl`);
  // `--name` makes the given name the custom title of the named terminal's file; the other one was renamed inside Claude.
  for (const [row, custom] of [[named, named.title], [plain, 'Renamed in Claude']]) {
    fs.writeFileSync(fileOf(row), jsonl([{ type: 'user', message: { content: 'first prompt' } }, { type: 'ai-title', aiTitle: 'Generated name' }, { type: 'custom-title', customTitle: custom }]));
  }
  assert.deepEqual(titles()[named.terminal_id], ['claude', '\u8bc4\u5ba1 review'], 'the creation name stays: no generated title, first message or unchanged --name title replaces it');
  fs.appendFileSync(fileOf(named), jsonl([{ type: 'ai-title', aiTitle: 'Newer generated name' }, { type: 'user', message: { content: 'second prompt' } }]));
  assert.deepEqual(titles()[named.terminal_id], ['claude', '\u8bc4\u5ba1 review']);
  fs.appendFileSync(fileOf(named), jsonl([{ type: 'custom-title', customTitle: 'Renamed inside' }]));
  assert.deepEqual(titles()[named.terminal_id], ['claude', 'Renamed inside'], 'a /rename inside Claude changes a given name');
  assert.deepEqual(titles()[plain.terminal_id], ['claude', 'Renamed in Claude'], 'without a name the session title is followed');
  terminal.renameTerminal(task.id, plain.terminal_id, 'Sidebar name');
  fs.appendFileSync(path.join(claudeFolder, `${sessionOf(plain.terminal_id)}.jsonl`), jsonl([{ type: 'ai-title', aiTitle: 'Newer generated name' }]));
  assert.deepEqual(titles()[plain.terminal_id], ['claude', 'Sidebar name'], 'a rename also wins from then on');
  for (const row of [named, plain]) { // leave the task as the next tests expect it (they count terminals)
    fs.rmSync(path.join(claudeFolder, `${sessionOf(row.terminal_id)}.jsonl`));
    db.prepare('DELETE FROM task_terminals WHERE terminal_id = ?').run(row.terminal_id);
  }
});

for (const removed of ['codex', 'opencode']) {
  test(`${removed} is gone: a terminal made for it is a plain shell, an old row is listed as one, and its sessions are an empty list`, () => {
    const row = terminal.createTerminal(task.id, { agent: removed });
    assert.equal(row.agent, null);
    assert.equal(row.title, 'Terminal 3');
    assert.equal(db.prepare('SELECT agent FROM task_terminals WHERE terminal_id = ?').get(row.terminal_id).agent, null);
    assert.deepEqual(titles()[row.terminal_id], [null, 'Terminal 3']);
    // A row of an older version that still says the agent (before the data migration ran): listed without an agent, nothing to reopen, no session read.
    db.prepare('UPDATE task_terminals SET agent = ?, agent_session_id = ? WHERE terminal_id = ?').run(removed, 'eeeeeeee-1111', row.terminal_id);
    assert.deepEqual(titles()[row.terminal_id], [null, 'Terminal 3']);
    assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), null);
    assert.equal(terminal.terminalInfo(task.id, row.terminal_id).agent, null);
    assert.deepEqual(terminal.listAgentSessions(task, removed), []);
    assert.throws(() => terminal.listAgentSessions(task, 'gemini'), /INVALID_AGENT/);
    db.prepare('DELETE FROM task_terminals WHERE terminal_id = ?').run(row.terminal_id);
  });
}

test('a reopened agent terminal resumes its bound session', () => {
  const claude = db.prepare("SELECT terminal_id, agent_session_id FROM task_terminals WHERE agent = 'claude'").get();
  assert.equal(terminal.reopenCommand(task.id, claude.terminal_id, task.work_dir), `claude --resume ${claude.agent_session_id}`);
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
  } finally {
    for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test('a Claude terminal on a backend still gets its provider variables on top of the managed home', () => {
  const key = 'sk-test-deepseek-managed-home';
  const service = require('../services/agent-backends');
  const original = service.createAgentBackends;
  service.createAgentBackends = () => ({ resolve: (owner, backend) => (backend === 'deepseek' ? { apiKey: key, keySource: 'own', region: '', claudeModel: '', claudeSmallModel: '' } : null) });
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
