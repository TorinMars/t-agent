const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');

// "OpenCode removal migration" in docs/design/architecture-data.md. db/index.js is a singleton that migrates on require, so each "start" is a
// child process on a temporary data directory (never the real ~/.tagent, never opencode's own folders).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-opencode-removal-'));
const dbFile = path.join(root, 'db.sqlite');
const start = () => execFileSync(process.execPath, ['-e', "require('./db').close()"], {
  cwd: path.resolve(__dirname, '..'), env: { ...process.env, T_AGENT_DATA_DIR: root, T_AGENT_DB_PATH: dbFile }, stdio: 'pipe',
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const snapshot = () => {
  const db = new Database(dbFile);
  try {
    return {
      terminals: db.prepare('SELECT task_id, terminal_id, title, agent, agent_session_id, agent_started_at, backend, work_dir, start_command, title_custom FROM task_terminals ORDER BY terminal_id').all().map(row => ({ ...row })),
      task: { ...db.prepare('SELECT title, user_id, work_dir FROM tasks WHERE id = 1').get() },
      time: db.prepare('SELECT kind FROM usage_time ORDER BY uid').all().map(row => row.kind),
    };
  } finally { db.close(); }
};

test('OpenCode terminals become plain terminals, everything else stays (usage time rows included); a second start changes nothing', () => {
  start(); // a fresh database with the current schema
  const seed = new Database(dbFile);
  seed.prepare("INSERT INTO tasks (id, title, user_id, work_dir) VALUES (1, 'kept task', 'owner', '/work/dir')").run();
  const insert = seed.prepare('INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, agent_started_at, backend, work_dir, start_command, title_custom) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run(1, 'o1', 'OpenCode 1', 'opencode', 'ses_abcd1234ef56', 111, null, '/work/dir/sub', '', 0);
  insert.run(1, 'o2', 'My own name', 'opencode', null, 222, null, '/work/dir', 'opencode -c', 1);
  insert.run(1, 'c1', 'Claude 1', 'claude', 'sess-1', 333, 'glm', '/work/dir', '', 0);
  insert.run(1, 'n1', 'Notebook 1', 'notebook', null, null, null, '/work/dir', '', 0);
  insert.run(1, 'p1', 'Terminal 1', null, null, null, null, '/work/dir', 'ls', 0);
  seed.prepare(`INSERT INTO usage_time (uid, engine, client, day, hour, start, surface, kind, task, session, page_s, working_s, waiting_s, waits, rev, updated_at, sync_seq)
    VALUES ('u1', 'e1', 'computer', '2026-12-01', 3, 1, 'sessions', 'opencode', 'e1|1', 'e1|1|o1', 60, 0, 0, '', 1, 1, 0)`).run();
  seed.close();

  start();
  const after = snapshot();
  const plain = (terminal_id, title, extra = {}) => ({ task_id: 1, terminal_id, title, agent: null, agent_session_id: null, agent_started_at: null, backend: null, work_dir: '/work/dir', start_command: '', title_custom: 0, ...extra });
  assert.deepEqual(after.terminals, [
    { task_id: 1, terminal_id: 'c1', title: 'Claude 1', agent: 'claude', agent_session_id: 'sess-1', agent_started_at: 333, backend: 'glm', work_dir: '/work/dir', start_command: '', title_custom: 0 },
    { task_id: 1, terminal_id: 'n1', title: 'Notebook 1', agent: 'notebook', agent_session_id: null, agent_started_at: null, backend: null, work_dir: '/work/dir', start_command: '', title_custom: 0 },
    plain('o1', 'OpenCode 1', { work_dir: '/work/dir/sub' }),
    plain('o2', 'My own name', { start_command: 'opencode -c', title_custom: 1 }),
    plain('p1', 'Terminal 1', { start_command: 'ls' }),
  ], 'an OpenCode row keeps its title, directory and start command and loses the agent, session id and start time');
  assert.deepEqual(after.task, { title: 'kept task', user_id: 'owner', work_dir: '/work/dir' });
  assert.deepEqual(after.time, ['opencode'], 'a stored usage time row is never rewritten (it is read as terminal)');

  start(); // safe to run again
  assert.deepEqual(snapshot(), after);
});

test('a start without any OpenCode row does nothing and does not fail', () => {
  start();
  start();
  const db = new Database(dbFile);
  assert.equal(db.prepare("SELECT COUNT(*) FROM task_terminals WHERE agent = 'opencode'").pluck().get(), 0);
  db.close();
});
