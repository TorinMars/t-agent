// git for the editor ("Git" in docs/design/file-editor-api.md): each status, the base of a file, a repository above the working directory, and a
// repository whose configuration names programs, none of which may run. Temporary repositories only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const fileGit = require('../services/file-git');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-git-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function repository(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.email=a@example.com', '-c', 'user.name=a', ...args], { stdio: 'pipe' });
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  git('init', '-q', '-b', 'main');
  return { dir, git, write, task: { work_dir: dir } };
}
const statuses = result => Object.fromEntries(result.files.map(file => [file.path, file.old_path ? [file.status, file.old_path] : file.status]));

test('not a repository', async () => {
  const dir = path.join(root, 'plain');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'a'), 'a');
  assert.deepEqual(await fileGit.status({ work_dir: dir }), { repo: false, branch: null, detached: false, files: [], truncated: false });
  assert.equal((await fileGit.base({ work_dir: dir }, 'a')).exists, false);
});

test('each status, also before the first commit, and a detached head', async () => {
  const { task, git, write, dir } = repository('states');
  write('keep.txt', 'one\n');
  git('add', 'keep.txt');
  assert.deepEqual(statuses(await fileGit.status(task)), { 'keep.txt': 'added' });
  assert.equal((await fileGit.base(task, 'keep.txt')).exists, false);

  write('changed.txt', 'one\n');
  write('removed.txt', 'two\n');
  write('old name \u4e2d.txt', 'a long enough line so that the rename is seen as one\n'.repeat(3));
  write('dir/staged.txt', 'x\n');
  write('crlf.txt', 'a\r\nb\r\n');
  write('binary.dat', Buffer.from([0, 1, 2, 3]));
  write('large.txt', 'x'.repeat(5 * 1024 * 1024 + 1));
  git('add', '.');
  git('commit', '-qm', 'one');
  write('changed.txt', 'two\n');
  fs.rmSync(path.join(dir, 'removed.txt'));
  git('mv', 'old name \u4e2d.txt', 'new name \u4e2d.txt');
  write('dir/staged.txt', 'y\n');
  git('add', 'dir/staged.txt');
  write('added.txt', 'n\n');
  git('add', 'added.txt');
  write('fresh/untracked file.txt', 'u\n');
  const result = await fileGit.status(task);
  assert.deepEqual([result.repo, result.branch, result.detached], [true, 'main', false]);
  assert.deepEqual(statuses(result), {
    'changed.txt': 'modified', 'removed.txt': 'deleted', 'new name \u4e2d.txt': ['renamed', 'old name \u4e2d.txt'], 'dir/staged.txt': 'modified',
    'added.txt': 'added', 'fresh/untracked file.txt': 'untracked',
  });
  assert.equal((await fileGit.base(task, 'removed.txt')).content, 'two\n');
  assert.equal((await fileGit.base(task, 'crlf.txt')).content, 'a\nb\n');
  assert.deepEqual(await fileGit.base(task, 'binary.dat'), { path: 'binary.dat', exists: true, content: null, binary: true, too_large: false });
  assert.deepEqual(await fileGit.base(task, 'large.txt'), { path: 'large.txt', exists: true, content: null, binary: false, too_large: true });
  assert.equal((await fileGit.base(task, 'added.txt')).exists, false);
  assert.equal((await fileGit.base(task, 'dir')).exists, false);
  await assert.rejects(fileGit.base(task, '../x'), /FILE_PATH_INVALID/);
  await assert.rejects(fileGit.base(task, ':/changed.txt/../..'), /FILE_PATH_INVALID/);

  git('checkout', '-q', '--detach');
  const detached = await fileGit.status(task);
  assert.equal(detached.detached, true);
  assert.match(detached.branch, /^[0-9a-f]{7,}$/);
});

test('a repository above the working directory: only what is under it, paths relative to it', async () => {
  const { dir, git, write } = repository('above');
  write('sub/a.txt', 'a\n');
  write('other.txt', 'o\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  write('sub/a.txt', 'b\n');
  write('other.txt', 'p\n');
  const task = { work_dir: path.join(dir, 'sub') };
  assert.deepEqual(statuses(await fileGit.status(task)), { 'a.txt': 'modified' });
  assert.equal((await fileGit.base(task, 'a.txt')).content, 'a\n');
});

test('a conflict', async () => {
  const { task, git, write } = repository('conflict');
  write('c.txt', 'base\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'side');
  write('c.txt', 'side\n');
  git('commit', '-qam', 'side');
  git('checkout', '-q', 'main');
  write('c.txt', 'main\n');
  git('commit', '-qam', 'main');
  assert.throws(() => git('merge', 'side'));
  assert.deepEqual(statuses(await fileGit.status(task)), { 'c.txt': 'conflicted' });
});

test('a repository that names programs in its configuration runs none of them', async () => {
  const { dir, git, write, task } = repository('programs');
  const marker = path.join(root, 'ran');
  const program = path.join(root, 'program.sh');
  fs.writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> "${marker}"\ncat\n`, { mode: 0o755 });
  write('a.txt', 'aaaa\n');
  write('.gitattributes', '*.txt filter=mark diff=mark\n*.md filter=Other.Name\n');
  write('b.md', 'bbbb\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  for (const [key, value] of [
    ['core.fsmonitor', program], ['core.pager', program], ['diff.external', program], ['diff.mark.textconv', program], ['diff.mark.command', program],
    ['filter.mark.clean', program], ['filter.mark.smudge', program], ['filter.mark.required', 'true'], ['filter.Other.Name.process', program],
    ['core.sshCommand', program],
  ]) git('config', key, value);
  fs.mkdirSync(path.join(dir, '.git/hooks'), { recursive: true });
  for (const hook of ['post-index-change', 'pre-commit']) fs.copyFileSync(program, path.join(dir, '.git/hooks', hook));
  // Same size, another time: git has to read the content again, which is where a clean filter would run.
  const touch = () => { write('a.txt', 'cccc\n'); write('b.md', 'dddd\n'); };
  touch();
  const result = await fileGit.status(task);
  assert.deepEqual(statuses(result), { 'a.txt': 'modified', 'b.md': 'modified' });
  assert.equal((await fileGit.base(task, 'a.txt')).content, 'aaaa\n');
  assert.equal(fs.existsSync(marker), false, fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '');
  // The same repository does run them for a plain git, so the check above means something.
  touch();
  spawnSync('git', ['-C', dir, 'status'], { stdio: 'ignore', timeout: 10_000 });
  assert.equal(fs.existsSync(marker), true);
});
