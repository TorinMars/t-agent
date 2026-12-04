const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');
const tools = require('../services/workspace-tools');

const roots = [];
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tools-'));
  roots.push(dir);
  return dir;
}
test.after(() => { for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true }); });

function testDb() {
  const database = new Database(':memory:');
  database.exec(`
    CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo',
      priority TEXT NOT NULL DEFAULT 'normal', due_date TEXT, md_path TEXT, work_dir TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
      user_id TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
  `);
  return database;
}

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();

// A remote repository + a code directory cloned into the workspace
function repoIn(root, name) {
  const remote = path.join(temp(), `${name}.git`);
  execFileSync('git', ['init', '--bare', '-b', 'main', remote]);
  const seed = temp();
  git(seed, 'init', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'hello');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-u', 'origin', 'main');
  const dir = path.join(root, name);
  execFileSync('git', ['clone', '-b', 'main', remote, dir]);
  return { dir, remote };
}

test('A task directory itself is not a repo: find the several repos inside it (within 3 levels), without entering repos or node_modules', () => {
  const task = temp();
  repoIn(task, 'api');
  fs.mkdirSync(path.join(task, 'group'));
  repoIn(path.join(task, 'group'), 'web');
  fs.mkdirSync(path.join(task, 'a', 'b', 'c', 'too-deep'), { recursive: true });
  execFileSync('git', ['init', '-q', path.join(task, 'a', 'b', 'c', 'too-deep')]);
  fs.mkdirSync(path.join(task, 'node_modules', 'pkg'), { recursive: true });
  execFileSync('git', ['init', '-q', path.join(task, 'node_modules', 'pkg')]);
  fs.mkdirSync(path.join(task, 'api', 'vendor', 'inner'), { recursive: true });
  execFileSync('git', ['init', '-q', path.join(task, 'api', 'vendor', 'inner')]);
  fs.mkdirSync(path.join(task, 'docs'));
  assert.deepEqual(tools.findRepos(task), [path.join(task, 'api'), path.join(task, 'group', 'web')]);
  // When the task directory is itself a repo only it counts
  assert.deepEqual(tools.findRepos(path.join(task, 'api')), [path.join(task, 'api')]);
});

test('Which directory may be deleted with its task: protected directories, directories of other tasks and a directory shared with another task are refused', () => {
  const root = temp();
  const database = testDb();
  const add = (title, dir) => database.prepare('INSERT INTO tasks (title, work_dir, user_id) VALUES (?, ?, ?)').run(title, dir, 'u').lastInsertRowid;
  const taskOf = id => database.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  const own = path.join(root, 'own');
  const nested = path.join(own, 'nested');
  fs.mkdirSync(nested, { recursive: true });
  const ownId = add('own', own);
  add('nested', nested);
  const sharedId = add('shared', path.join(root, 'shared'));
  add('shares it', path.join(root, 'shared'));
  const rootId = add('root', root);
  const appId = add('app', path.resolve(__dirname, '..'));
  const homeId = add('home', os.homedir());

  assert.match(tools.taskDirectoryGuard(database, 'u', taskOf(ownId), root), /other tasks/);
  assert.equal(tools.taskDirectoryGuard(database, 'u', taskOf(sharedId), root), 'Other tasks also use this directory');
  assert.equal(tools.taskDirectoryGuard(database, 'u', taskOf(rootId), root), 'Protected directory');
  assert.match(tools.taskDirectoryGuard(database, 'u', taskOf(appId), root), /this program/);
  assert.equal(tools.taskDirectoryGuard(database, 'u', taskOf(homeId), root), 'Protected directory');
  assert.equal(tools.taskDirectoryGuard(database, 'u', { id: 0, work_dir: '' }, root), 'The task has no working directory');
  const free = add('free', path.join(root, 'free'));
  assert.equal(tools.taskDirectoryGuard(database, 'u', taskOf(free), root), null);
});

test('removeTaskDirectory deletes the folder with its content, and answers false when there is none', () => {
  const root = temp();
  const dir = path.join(root, 'gone');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), 'x');
  assert.equal(tools.removeTaskDirectory({ work_dir: dir }), true);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(tools.removeTaskDirectory({ work_dir: dir }), false);
  assert.equal(tools.removeTaskDirectory({ work_dir: '' }), false);
});
