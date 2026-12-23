'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readBranch } = require('../lib/git-branch');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-branch-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const folder = name => { const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true }); return dir; };

test('the branch of a repository, with slashes and non-ASCII characters, and the short commit of a detached head', () => {
  const repo = folder('repo');
  write(path.join(repo, '.git/HEAD'), 'ref: refs/heads/main\n');
  assert.equal(readBranch(repo), 'main');
  write(path.join(repo, '.git/HEAD'), 'ref: refs/heads/feat/\u5206\u652f-\u00e9\n');
  assert.equal(readBranch(repo), 'feat/\u5206\u652f-\u00e9');
  write(path.join(repo, '.git/HEAD'), '0123456789abcdef0123456789abcdef01234567\n');
  assert.equal(readBranch(repo), '0123456');
});

test('a linked worktree names its git folder in a file, relative or absolute', () => {
  const main = folder('main');
  write(path.join(main, '.git/worktrees/one/HEAD'), 'ref: refs/heads/feat/one\n');
  const linked = folder('linked');
  write(path.join(linked, '.git'), `gitdir: ${path.join(main, '.git/worktrees/one')}\n`);
  assert.equal(readBranch(linked), 'feat/one');
  write(path.join(linked, '.git'), 'gitdir: ../main/.git/worktrees/one\n');
  assert.equal(readBranch(linked), 'feat/one');
});

test('nothing without a repository, with an unreadable or odd HEAD, or for a file that points elsewhere', () => {
  assert.equal(readBranch(folder('plain')), null);
  assert.equal(readBranch(path.join(root, 'missing')), null);
  assert.equal(readBranch('relative'), null);
  assert.equal(readBranch(null), null);
  const odd = folder('odd');
  fs.mkdirSync(path.join(odd, '.git/HEAD'), { recursive: true }); // not a file
  assert.equal(readBranch(odd), null);
  const linkedHead = folder('linked-head');
  write(path.join(root, 'outside-head'), 'ref: refs/heads/secret\n');
  fs.mkdirSync(path.join(linkedHead, '.git'));
  fs.symlinkSync(path.join(root, 'outside-head'), path.join(linkedHead, '.git/HEAD'));
  assert.equal(readBranch(linkedHead), null);
  const away = folder('away');
  write(path.join(root, 'elsewhere/HEAD'), 'ref: refs/heads/secret\n');
  write(path.join(away, '.git'), `gitdir: ${path.join(root, 'elsewhere')}\n`);
  assert.equal(readBranch(away), null, 'only a folder inside a .git');
  write(path.join(away, '.git'), 'something else\n');
  assert.equal(readBranch(away), null);
  write(path.join(odd, 'x/.git/HEAD'), 'ref: refs/tags/v1\n');
  assert.equal(readBranch(path.join(odd, 'x')), null);
  if (process.getuid && process.getuid() !== 0) {
    const closed = folder('closed');
    write(path.join(closed, '.git/HEAD'), 'ref: refs/heads/main\n');
    fs.chmodSync(path.join(closed, '.git/HEAD'), 0);
    assert.equal(readBranch(closed), null);
  }
});
