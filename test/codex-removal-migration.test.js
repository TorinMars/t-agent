const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');

// "Codex removal migration" in docs/design/architecture-data.md. db/index.js is a singleton that migrates on require, so each "start" is a
// child process on a temporary data directory (never the real ~/.tagent, never ~/.codex).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-codex-removal-'));
const dbFile = path.join(root, 'db.sqlite');
const start = () => execFileSync(process.execPath, ['-e', "require('./db').close()"], {
  cwd: path.resolve(__dirname, '..'), env: { ...process.env, T_AGENT_DATA_DIR: root, T_AGENT_DB_PATH: dbFile }, stdio: 'pipe',
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const rows = db => db.prepare('SELECT task_id, terminal_id, title, agent, agent_session_id, agent_started_at, backend, work_dir, start_command, title_custom FROM task_terminals ORDER BY terminal_id').all().map(row => ({ ...row }));

test('Codex terminals become plain terminals, Codex chats and the catalog folder go, everything else stays; a second start changes nothing', () => {
  start(); // a fresh database with the current schema
  const seed = new Database(dbFile);
  seed.prepare("INSERT INTO tasks (id, title, user_id, work_dir) VALUES (1, 'kept task', 'owner', '/work/dir')").run();
  const insert = seed.prepare('INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, agent_started_at, backend, work_dir, start_command, title_custom) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run(1, 'x1', 'Codex 1', 'codex', 'thread-1', 111, 'deepseek', '/work/dir/sub', '', 0);
  insert.run(1, 'x2', 'My own name', 'codex', null, 222, null, '/work/dir', 'codex resume', 1);
  insert.run(1, 'c1', 'Claude 1', 'claude', 'sess-1', 333, 'glm', '/work/dir', '', 0);
  insert.run(1, 'o1', 'OpenCode 1', 'opencode', 'oc-1', 444, null, '/work/dir', '', 0);
  insert.run(1, 'p1', 'Terminal 1', null, null, null, null, '/work/dir', 'ls', 0);
  const chat = seed.prepare('INSERT INTO agent_conversations (id, task_id, agent, session_id, title, mode) VALUES (?, 1, ?, ?, ?, ?)');
  chat.run('chat-codex', 'codex', 'thread-1', 'Codex chat', 'default');
  chat.run('chat-claude', 'claude', 'sess-1', 'Claude chat', 'default');
  seed.close();
  const catalog = path.join(root, 'codex-backends');
  fs.mkdirSync(catalog);
  fs.writeFileSync(path.join(catalog, 'deepseek.json'), '{}');
  const other = path.join(root, 'other-folder');
  fs.mkdirSync(other);

  start();
  const snapshot = () => {
    const db = new Database(dbFile);
    try {
      return {
        terminals: rows(db),
        chats: db.prepare('SELECT id, agent FROM agent_conversations ORDER BY id').all().map(row => ({ ...row })),
        task: { ...db.prepare('SELECT title, user_id, work_dir FROM tasks WHERE id = 1').get() },
      };
    } finally { db.close(); }
  };
  const after = snapshot();
  const plain = (terminal_id, title, extra = {}) => ({ task_id: 1, terminal_id, title, agent: null, agent_session_id: null, agent_started_at: null, backend: null, work_dir: '/work/dir', start_command: '', title_custom: 0, ...extra });
  assert.deepEqual(after.terminals, [
    { task_id: 1, terminal_id: 'c1', title: 'Claude 1', agent: 'claude', agent_session_id: 'sess-1', agent_started_at: 333, backend: 'glm', work_dir: '/work/dir', start_command: '', title_custom: 0 },
    { task_id: 1, terminal_id: 'o1', title: 'OpenCode 1', agent: 'opencode', agent_session_id: 'oc-1', agent_started_at: 444, backend: null, work_dir: '/work/dir', start_command: '', title_custom: 0 },
    plain('p1', 'Terminal 1', { start_command: 'ls' }),
    plain('x1', 'Codex 1', { work_dir: '/work/dir/sub' }),
    plain('x2', 'My own name', { start_command: 'codex resume', title_custom: 1 }),
  ], 'a Codex row keeps its title, directory and start command and loses the agent, session id, start time and backend');
  assert.deepEqual(after.chats, [{ id: 'chat-claude', agent: 'claude' }]);
  assert.deepEqual(after.task, { title: 'kept task', user_id: 'owner', work_dir: '/work/dir' });
  assert.equal(fs.existsSync(catalog), false, 'the catalog folder of T-Agent\'s own data is removed');
  assert.equal(fs.existsSync(other), true, 'other folders are left alone');

  start(); // safe to run again
  assert.deepEqual(snapshot(), after);
});

test('a start without a catalog folder or any Codex row does nothing and does not fail', () => {
  start();
  start();
  const db = new Database(dbFile);
  assert.equal(db.prepare("SELECT COUNT(*) FROM task_terminals WHERE agent = 'codex'").pluck().get(), 0);
  db.close();
});
