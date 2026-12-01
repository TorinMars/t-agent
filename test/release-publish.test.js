'use strict';
// scripts/release-publish.js in a throwaway git repository: the tag of the current release, the tags of earlier versions, and what it refuses.
// Nothing is pushed and no GitHub Release is made here (--no-push), except against a local bare repository with a fake `gh`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const script = path.resolve(__dirname, '..', 'scripts', 'release-publish.js');
const { noteFor } = require('../scripts/release-publish');

function repository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-publish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const release = (version, note, extra = {}) => {
    fs.writeFileSync(path.join(dir, 'VERSION.json'), `${JSON.stringify({ app_version: version, ...extra }, null, 2)}\n`);
    if (note) fs.appendFileSync(path.join(dir, 'DESIGN.md'), `> v${version} ${note}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', `Release v${version}`);
    return git('rev-parse', 'HEAD');
  };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env: { ...env, RELEASE_ROOT: dir, ...(run.env || {}) } });
  return { dir, git, release, run };
}

test('the note of a version is its line in DESIGN.md', () => {
  const design = '# Design\n\n## Recent versions\n\n> v1.2.3 First note\n> v1.2.30 Another note\n';
  assert.equal(noteFor('1.2.3', design), 'First note');
  assert.equal(noteFor('1.2.30', design), 'Another note');
  assert.equal(noteFor('9.9.9', design), '');
});

test('the current release gets an annotated tag on its release commit, once', t => {
  const { git, release, run } = repository(t);
  release('1.0.0', 'The first one');
  const second = release('1.1.0', 'Tags and releases');
  // A later commit that is not a release: the tag still goes to the release commit.
  git('commit', '-q', '--allow-empty', '-m', 'A fix after the release');

  const dry = run('--dry-run', '--no-push');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /v1\.1\.0 at [0-9a-f]{8}: tag \(dry run, nothing changed\)\nTags and releases/);
  assert.equal(git('tag', '-l'), '', 'a dry run makes no tag');

  const real = run('--no-push');
  assert.equal(real.status, 0, real.stderr);
  assert.equal(git('rev-parse', 'v1.1.0^{commit}'), second);
  assert.equal(git('cat-file', '-t', 'v1.1.0'), 'tag', 'annotated');
  assert.match(git('tag', '-l', '--format=%(contents)', 'v1.1.0'), /^v1\.1\.0 Tags and releases/);

  const again = run('--no-push');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /nothing to do/);
  assert.equal(git('rev-parse', 'v1.1.0^{commit}'), second, 'an existing tag is never moved');
});

test('backfill tags every earlier version at the first commit that carries it and leaves existing tags alone', t => {
  const { dir, git, release, run } = repository(t);
  const first = release('1.0.0', 'The first one');
  // The same version in a second commit (a field that is not the version changed): the first commit stays the release commit.
  fs.writeFileSync(path.join(dir, 'VERSION.json'), `${JSON.stringify({ app_version: '1.0.0', api: 2 }, null, 2)}\n`);
  git('commit', '-q', '-am', 'Another field');
  const second = release('1.0.1', '');
  const third = release('1.1.0', 'With a note');
  git('tag', 'v1.0.1', first); // set by hand before, at another commit: it must stay

  const dry = run('--backfill', '--dry-run', '--no-push');
  assert.match(dry.stdout, /2 tags to create \(dry run, nothing changed\): v1\.0\.0 \.\.\. v1\.1\.0/);
  const real = run('--backfill', '--no-push');
  assert.equal(real.status, 0, real.stderr);
  assert.equal(git('rev-parse', 'v1.0.0^{commit}'), first);
  assert.equal(git('rev-parse', 'v1.1.0^{commit}'), third);
  assert.equal(git('rev-parse', 'v1.0.1^{commit}'), first, 'the existing tag was not moved');
  assert.notEqual(second, first);
  assert.match(git('tag', '-l', '--format=%(contents)', 'v1.1.0'), /^v1\.1\.0 With a note/);
  // The tag carries the date of its release commit.
  assert.equal(git('tag', '-l', '--format=%(taggerdate:iso-strict)', 'v1.0.0'), git('log', '-1', '--format=%cI', first));
  assert.match(run('--backfill', '--no-push').stdout, /Every version has a tag already/);
});

test('with a remote: the tag is pushed and the GitHub Release is asked for once, with the note', t => {
  const { dir, git, release, run } = repository(t);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-remote-'));
  t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  release('2.0.0', 'Published');
  git('remote', 'add', 'origin', bare);

  // Not pushed yet: refused, and no tag is made.
  const early = run();
  assert.notEqual(early.status, 0);
  assert.match(early.stderr, /is not on origin\/main: push the release first/);
  assert.equal(git('tag', '-l'), '');

  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');
  // A fake gh: `release view` fails until `release create` ran; every call is written down.
  const calls = path.join(dir, '..', `gh-calls-${process.pid}-${Date.now()}.txt`);
  t.after(() => fs.rmSync(calls, { force: true }));
  const gh = path.join(bare, 'fake-gh');
  fs.writeFileSync(gh, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\nif [ "$2" = view ]; then [ -f '${calls}.made' ]; exit $?; fi\nif [ "$2" = create ]; then : > '${calls}.made'; fi\n`, { mode: 0o755 });
  t.after(() => fs.rmSync(`${calls}.made`, { force: true }));
  run.env = { RELEASE_GH: gh };

  const real = run();
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /v2\.0\.0 at [0-9a-f]{8}: tag, push, release/);
  assert.equal(execFileSync('git', ['--git-dir', bare, 'rev-parse', 'v2.0.0^{commit}'], { encoding: 'utf8' }).trim(), git('rev-parse', 'HEAD'));
  assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), ['release view v2.0.0', 'release create v2.0.0 --verify-tag --title v2.0.0 --notes Published']);

  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /The GitHub Release v2\.0\.0 exists already/);
  assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 3, 'only a view the second time');
});

test('it refuses a release that is not committed and an unknown option', t => {
  const { dir, release, run } = repository(t);
  release('3.0.0', 'Committed');
  fs.writeFileSync(path.join(dir, 'VERSION.json'), `${JSON.stringify({ app_version: '3.0.1' }, null, 2)}\n`);
  const result = run('--no-push');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /commit the release first/);
  const unknown = run('--force');
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown option --force/);
});
