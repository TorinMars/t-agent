// Directory rules for deleting, renaming and moving a task folder (tasks are still only stored in the database):
// which directories may be deleted with their task (`taskDirectoryGuard`, `removeTaskDirectory`) and where the Git repositories of a task folder are
// (`findRepos`). The import of unmanaged directories and the clean-up and restore of code directories were removed with the pages that used them
// (the page for them went in 2.88.0); the `repo_cleanups` table is kept for its data (it still travels with a moved or renamed task).
const fs = require('fs');
const os = require('os');
const path = require('path');

const SKIP_DIRS = new Set(['node_modules']);

function workRoot(workDir) {
  return path.resolve(workDir || process.env.TASKS_BASE_DIR || path.join(os.homedir(), 'tasks'));
}

function isDirectory(target) {
  try { return fs.statSync(target).isDirectory(); } catch { return false; }
}

// ---------- Delete the directory together with the task ----------
// Returns the reason it cannot be deleted, or null when it can. Deleting a directory is irreversible, so protected directories and directories shared by other tasks are always refused.
function taskDirectoryGuard(database, owner, task, workDir) {
  if (!task.work_dir) return 'The task has no working directory';
  const dir = path.resolve(task.work_dir);
  const root = workRoot(workDir);
  const others = database.prepare('SELECT work_dir FROM tasks WHERE user_id = ? AND id != ? AND work_dir IS NOT NULL').all(owner, task.id).map(row => path.resolve(row.work_dir));
  if (others.includes(dir)) return 'Other tasks also use this directory';
  const reason = protectedReason(dir, { root, others });
  return reason;
}

function removeTaskDirectory(task) {
  if (!task.work_dir || !isDirectory(task.work_dir)) return false;
  fs.rmSync(path.resolve(task.work_dir), { recursive: true, force: true });
  return true;
}

// Find Git repos inside a task directory: if the task directory is itself a repo only it counts; otherwise search downwards, at most MAX_DEPTH levels,
// without entering repos, hidden directories or node_modules.
const MAX_DEPTH = 3;
function findRepos(taskDir) {
  const root = path.resolve(taskDir);
  if (!isDirectory(root)) return [];
  if (fs.existsSync(path.join(root, '.git'))) return [root];
  const repos = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (fs.existsSync(path.join(full, '.git'))) repos.push(full);
      else if (depth < MAX_DEPTH) walk(full, depth + 1);
    }
  };
  walk(root, 1);
  return repos.sort();
}

// A repo directory must not be any of these: the filesystem root, the home directory, the workspace, a directory containing the workspace or this program, or a directory that contains other task directories.
function protectedReason(dir, { root, others }) {
  const home = os.homedir();
  const app = path.resolve(__dirname, '..');
  if (dir === path.parse(dir).root || dir === home || dir === root) return 'Protected directory';
  if (root.startsWith(dir + path.sep) || app === dir || app.startsWith(dir + path.sep)) return 'Contains the workspace or this program; it cannot be deleted';
  if (others.some(other => other !== dir && other.startsWith(dir + path.sep))) return 'Contains directories of other tasks; it cannot be deleted';
  return null;
}

module.exports = { taskDirectoryGuard, removeTaskDirectory, findRepos };
