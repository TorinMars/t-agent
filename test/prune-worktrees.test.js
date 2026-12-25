const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { decide, parseArgs } = require('../scripts/prune-worktrees.js');

const script = path.join(__dirname, '..', 'scripts', 'prune-worktrees.js');
// No settings of the person's own git (hooks, signing) and nothing of a surrounding git command.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const OLD = '2020-01-01T00:00:00Z';

/** A bare origin, a main checkout and its worktrees folder, in a temporary folder of their own. */
function repository(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prune-worktrees-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const origin = path.join(base, 'origin.git');
  const main = path.join(base, 'project');
  const trees = path.join(base, 'project-worktrees');
  const git = (cwd, args, extra) => execFileSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (cwd, file, extra) => {
    fs.writeFileSync(path.join(cwd, file), `${file}\n`);
    git(cwd, ['add', file]);
    git(cwd, ['commit', '-q', '-m', file], extra);
  };
  git(base, ['init', '-q', '--bare', '-b', 'main', origin]);
  git(base, ['init', '-q', '-b', 'main', main]);
  fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules\n');
  git(main, ['add', '.gitignore']);
  commit(main, 'first', { GIT_COMMITTER_DATE: OLD });
  git(main, ['remote', 'add', 'origin', origin]);
  git(main, ['push', '-q', 'origin', 'main']);
  // The date given to git here is the one the worktree's HEAD reflog records.
  const add = (name, { old = true, folder = path.join(trees, name) } = {}) => {
    git(main, ['worktree', 'add', '-q', '-b', name, folder, 'origin/main'], old ? { GIT_COMMITTER_DATE: OLD } : {});
    return folder;
  };
  const cli = (args, cwd = main) => spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, cwd) => {
    const result = cli([...args, '--json'], cwd);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const branches = () => git(main, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').sort();
  const snapshot = () => [git(main, ['worktree', 'list', '--porcelain']), git(main, ['for-each-ref']), git(origin, ['for-each-ref'])].join('\n---\n');
  return { base, origin, main, trees, git, commit, add, cli, json, branches, snapshot };
}

const states = result => Object.fromEntries(result.worktrees.map(item => [path.basename(item.path), item.remove ? 'remove' : item.reason]));

test('the decision keeps whatever it cannot vouch for', () => {
  const now = 100 * 3600000;
  const good = { inside: true, locked: false, changed: 0, merged: true, movedAt: 0 };
  const reason = facts => decide({ ...good, ...facts }, { minAgeHours: 24, now }).reason;
  assert.deepEqual(decide(good, { minAgeHours: 24, now }), { remove: true, reason: null });
  assert.equal(reason({ inside: false }), 'outside the worktrees folder');
  assert.equal(reason({ locked: true }), 'locked');
  assert.equal(reason({ changed: null }), 'unreadable');
  assert.equal(reason({ changed: 2 }), 'dirty');
  assert.equal(reason({ merged: false }), 'not merged');
  assert.equal(reason({ movedAt: now - 3600000 }), 'recent');
  assert.equal(reason({ movedAt: null }), 'recent');
});

test('a dry run changes nothing and names why each worktree is kept; --yes removes only the finished ones', t => {
  const repo = repository(t);
  const done = repo.add('done');
  fs.mkdirSync(path.join(repo.main, 'node_modules'));
  fs.writeFileSync(path.join(repo.main, 'node_modules', 'keep'), '');
  fs.symlinkSync(path.join(repo.main, 'node_modules'), path.join(done, 'node_modules'));
  const dirty = repo.add('dirty');
  fs.writeFileSync(path.join(dirty, 'one'), '');
  fs.writeFileSync(path.join(dirty, 'two'), '');
  repo.commit(repo.add('unmerged'), 'work', { GIT_COMMITTER_DATE: OLD });
  repo.git(repo.main, ['worktree', 'lock', repo.add('locked')]);
  repo.add('fresh', { old: false }); // Its commit is old; only the worktree is new.
  const outside = repo.add('outside', { folder: path.join(repo.base, 'elsewhere') });
  const before = repo.snapshot();

  const text = repo.cli([]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Would remove 1, kept 5/);
  assert.match(text.stdout, /Dry run: nothing was changed\. Run again with --yes to remove them\./);
  const listed = repo.json(['--sizes']);
  assert.deepEqual(states(listed), {
    done: 'remove', dirty: 'dirty', unmerged: 'not merged', locked: 'locked', fresh: 'recent', elsewhere: 'outside the worktrees folder',
  });
  assert.equal(listed.worktrees.find(item => item.name === 'dirty').files, 2);
  assert.ok(listed.worktrees.every(item => item.sizeKb >= 0));
  assert.equal(repo.snapshot(), before);
  assert.ok(fs.existsSync(done));

  const remote = repo.git(repo.origin, ['for-each-ref']);
  const removed = repo.json(['--yes']);
  assert.equal(removed.totals.removed, 1);
  assert.equal(removed.totals.branchesDeleted, 1);
  assert.equal(fs.existsSync(done), false);
  assert.ok(fs.existsSync(path.join(repo.main, 'node_modules', 'keep')), 'the linked node_modules stays');
  assert.deepEqual(repo.branches(), ['dirty', 'fresh', 'locked', 'main', 'outside', 'unmerged']);
  assert.ok(fs.existsSync(outside));
  assert.ok(fs.existsSync(repo.main));
  assert.equal(repo.git(repo.origin, ['for-each-ref']), remote);

  // With no minimum age the new worktree goes too; run from inside another worktree, the main checkout stays.
  const later = repo.json(['--yes', '--min-age-hours', '0'], dirty);
  assert.equal(states(later).fresh, 'remove');
  assert.equal(later.worktrees.some(item => item.path === repo.main), false);
  assert.ok(fs.existsSync(path.join(repo.main, '.git')));
});

test('--branches deletes only merged branches without a worktree, never main or a remote branch', t => {
  const repo = repository(t);
  repo.git(repo.main, ['branch', 'merged']);
  repo.git(repo.main, ['branch', 'pushed']);
  repo.git(repo.main, ['push', '-q', 'origin', 'pushed']);
  repo.git(repo.main, ['switch', '-q', '-c', 'ahead']);
  repo.commit(repo.main, 'work');
  repo.git(repo.main, ['switch', '-q', '-c', 'current', 'main']);
  repo.add('held', { old: false });
  const before = repo.snapshot();
  const remote = repo.git(repo.origin, ['for-each-ref']);

  const listed = repo.json(['--branches']);
  assert.deepEqual(listed.branches.map(branch => branch.name).sort(), ['merged', 'pushed']);
  assert.deepEqual(listed.totals.branchesKept, { 'main or current': 2, 'not merged': 1, 'has a worktree': 1 });
  assert.equal(repo.snapshot(), before);

  assert.equal(repo.json(['--yes']).branches, undefined);
  assert.deepEqual(repo.branches(), ['ahead', 'current', 'held', 'main', 'merged', 'pushed']);
  const result = repo.json(['--yes', '--branches']);
  assert.equal(result.totals.branchesDeleted, 2);
  assert.deepEqual(repo.branches(), ['ahead', 'current', 'held', 'main']);
  assert.equal(repo.git(repo.origin, ['for-each-ref']), remote);
});

test('usage: --help, wrong arguments and a folder that is no repository', t => {
  const repo = repository(t);
  assert.equal(parseArgs(['--min-age-hours=2']).minAgeHours, 2);
  assert.match(repo.cli(['--help']).stdout, /^Usage:/);
  for (const args of [['--force'], ['--min-age-hours'], ['--min-age-hours', '-1']]) assert.equal(repo.cli(args).status, 1, args.join(' '));
  const none = repo.cli([], repo.base);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /not a git repository/i);
});
