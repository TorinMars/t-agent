'use strict';
// scripts/release-publish.js in a throwaway git repository: the tag of the current release, the tags of earlier versions, and what it refuses.
// Nothing is pushed and no GitHub Release is made here (--no-push), except against a local bare repository with a fake `gh`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');

const script = path.resolve(__dirname, '..', 'scripts', 'release-publish.js');
const { noteFor } = require('../scripts/release-publish');
const record = require.resolve('../scripts/build-record');
const { inputDigest, writeRecord } = require(record);

function repository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-publish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  // Never the T-Agent of the terminal the tests run in: the script would hand it the assets.
  delete env.TA_HOOK_URL;
  delete env.TA_HOOK_TOKEN;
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

test('backfill finds the note of a version that has moved to the archive', t => {
  const { dir, git, release, run } = repository(t);
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs', 'versions-archive.md'), '# Version notes: archive\n\n> v1.0.0 Moved long ago\n');
  release('1.0.0', '');
  release('1.1.0', 'Still in DESIGN.md');
  const real = run('--backfill', '--no-push');
  assert.equal(real.status, 0, real.stderr);
  assert.match(git('tag', '-l', '--format=%(contents)', 'v1.0.0'), /^v1\.0\.0 Moved long ago/);
  assert.match(git('tag', '-l', '--format=%(contents)', 'v1.1.0'), /^v1\.1\.0 Still in DESIGN\.md/);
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

test('the Android app of the version is attached to the GitHub Release: the APK first, then its description, built once, attached once', t => {
  const { dir, git, release, run } = repository(t);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-remote-'));
  t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  fs.mkdirSync(path.join(dir, 'apps', 'android'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps', 'android', 'README.md'), 'android\n');
  release('2.0.0', 'With the app');
  git('remote', 'add', 'origin', bare);
  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');

  // A fake gh in node: `release view <tag>` succeeds once `release create` ran; `--json assets` lists what was uploaded; `release upload` keeps
  // a copy of each file (the script deletes its own after the upload) and writes down the call.
  const state = path.join(bare, 'gh-state');
  fs.mkdirSync(state);
  const gh = path.join(bare, 'fake-gh');
  fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const state = ${JSON.stringify(state)};
const args = process.argv.slice(2);
fs.appendFileSync(path.join(state, 'calls.txt'), args.map(arg => (arg.startsWith('/') ? path.basename(arg) : arg)).join(' ') + '\\n');
const uploads = () => fs.readdirSync(state).filter(name => name.startsWith('t-agent-'));
if (args[1] === 'create') fs.writeFileSync(path.join(state, 'made'), '');
if (args[1] === 'view') {
  if (!fs.existsSync(path.join(state, 'made'))) process.exit(1);
  if (args.includes('--json')) console.log(JSON.stringify({ assets: uploads().map(name => ({ name })) }));
}
if (args[1] === 'upload') fs.copyFileSync(args[3], path.join(state, path.basename(args[3])));
`, { mode: 0o755 });

  // A fake build: writes dist/t-agent.apk and its matching t-agent.json for the version of VERSION.json, and counts its runs.
  const builder = path.join(bare, 'fake-build.js');
  const bytes = Buffer.from('PK\u0003\u0004 fake apk');
  fs.writeFileSync(builder, `const fs = require('node:fs');
const record = require(${JSON.stringify(record)});
const inputs = record.inputDigest(process.cwd(), 'android');
const path = require('node:path');
const crypto = require('node:crypto');
const dist = path.join(process.cwd(), 'apps', 'android', 'dist');
fs.mkdirSync(dist, { recursive: true });
const bytes = Buffer.from(${JSON.stringify(bytes.toString('latin1'))}, 'latin1');
fs.writeFileSync(path.join(dist, 't-agent.apk'), bytes);
fs.writeFileSync(path.join(dist, 't-agent.json'), JSON.stringify({ version: JSON.parse(fs.readFileSync('VERSION.json', 'utf8')).app_version, version_code: 2000000, built_at: '2026-12-07T00:00:00.000Z', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
record.writeRecord(process.cwd(), 'android', inputs, ['t-agent.apk', 't-agent.json']);
fs.appendFileSync(${JSON.stringify(path.join(state, 'builds.txt'))}, 'built\\n');
`);
  run.env = { RELEASE_GH: gh, RELEASE_ANDROID_BUILD: builder };

  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Attached the Android app 2\.0\.0 \(\d+ bytes\)/);
  assert.match(first.stdout, /v2\.0\.0 at [0-9a-f]{8}: tag, push, release/);
  assert.deepEqual(fs.readFileSync(path.join(state, 'calls.txt'), 'utf8').trim().split('\n'), [
    'release view v2.0.0',
    'release create v2.0.0 --verify-tag --title v2.0.0 --notes With the app',
    'release view v2.0.0 --json assets',
    'release upload v2.0.0 t-agent-2.0.0.apk --clobber',
    'release upload v2.0.0 t-agent-2.0.0.json --clobber',
  ]);
  assert.equal(fs.readFileSync(path.join(state, 'builds.txt'), 'utf8'), 'built\n');
  assert.deepEqual(fs.readFileSync(path.join(state, 't-agent-2.0.0.apk')), bytes);
  const meta = JSON.parse(fs.readFileSync(path.join(state, 't-agent-2.0.0.json'), 'utf8'));
  assert.deepEqual(meta, { version: '2.0.0', version_code: 2000000, built_at: '2026-12-07T00:00:00.000Z', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });

  // Both assets are there: nothing is built or uploaded again.
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /The Android app 2\.0\.0 is attached already/);
  assert.deepEqual(fs.readFileSync(path.join(state, 'calls.txt'), 'utf8').trim().split('\n'), ['release view v2.0.0', 'release view v2.0.0 --json assets']);
  assert.equal(fs.readFileSync(path.join(state, 'builds.txt'), 'utf8'), 'built\n', 'no second build');

  // Only the APK is there (an upload that stopped half way): the dist of this version is used without a build, and both files are uploaded again.
  fs.rmSync(path.join(state, 't-agent-2.0.0.json'));
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  const half = run();
  assert.equal(half.status, 0, half.stderr);
  assert.match(half.stdout, /Attached the Android app 2\.0\.0/);
  assert.equal(fs.readFileSync(path.join(state, 'builds.txt'), 'utf8'), 'built\n', 'the build of this version is reused');
  assert.deepEqual(fs.readFileSync(path.join(state, 'calls.txt'), 'utf8').trim().split('\n').slice(-2), ['release upload v2.0.0 t-agent-2.0.0.apk --clobber', 'release upload v2.0.0 t-agent-2.0.0.json --clobber']);

  // A build of this version made before the last change of the sources (an early local build) is not attached as it is: built again.
  fs.writeFileSync(path.join(dir, 'apps', 'android', 'README.md'), 'android, changed\n');
  git('commit', '-q', '-am', 'A later source change');
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  fs.rmSync(path.join(state, 't-agent-2.0.0.json'));
  const moved = run();
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, /The Android app was not attached: apps\/android\/README\.md not as in the release commit [0-9a-f]{8}/);
  assert.deepEqual(fs.readFileSync(path.join(state, 'calls.txt'), 'utf8').trim().split('\n').filter(line => line.startsWith('release upload')), []);
  git('reset', '-q', '--hard', 'HEAD~1');
  fs.writeFileSync(path.join(dir, 'apps', 'android', 'dist', 'built-from.json'), JSON.stringify({ inputs: '0'.repeat(64), outputs: {} }));
  assert.match(run('--dry-run').stdout, /Android app: would be built \(the sources changed since the build here was made\)/);
  assert.equal(fs.readFileSync(path.join(state, 'builds.txt'), 'utf8'), 'built\n', 'a dry run builds nothing');
  const rebuilt = run();
  assert.match(rebuilt.stdout, /Attached the Android app 2\.0\.0/);
  assert.equal(fs.readFileSync(path.join(state, 'builds.txt'), 'utf8'), 'built\nbuilt\n');

  // --no-android leaves the app out; a build that fails is reported and does not fail the release.
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  const skipped = run('--no-android');
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.deepEqual(fs.readFileSync(path.join(state, 'calls.txt'), 'utf8').trim().split('\n'), ['release view v2.0.0']);
  fs.rmSync(path.join(dir, 'apps', 'android', 'dist'), { recursive: true });
  fs.rmSync(path.join(state, 't-agent-2.0.0.apk'));
  fs.rmSync(path.join(state, 't-agent-2.0.0.json'));
  fs.writeFileSync(builder, 'process.exit(1);\n');
  const failed = run();
  assert.equal(failed.status, 0, failed.stderr);
  assert.match(failed.stdout, /The Android app was not attached: the build of 2\.0\.0 failed/);
});

test('the mapping of the Android build is attached to the GitHub Release as its own asset, once, and nothing is uploaded when the build kept none', t => {
  const { dir, git, release, run } = repository(t);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-remote-'));
  t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  fs.mkdirSync(path.join(dir, 'apps', 'android'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps', 'android', 'README.md'), 'android\n');
  release('3.0.0', 'With a mapping');
  git('remote', 'add', 'origin', bare);
  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');
  const state = path.join(bare, 'gh-state');
  fs.mkdirSync(state);
  const gh = path.join(bare, 'fake-gh');
  fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const state = ${JSON.stringify(state)};
const args = process.argv.slice(2);
fs.appendFileSync(path.join(state, 'calls.txt'), args.map(arg => (arg.startsWith('/') ? path.basename(arg) : arg)).join(' ') + '\\n');
const uploads = () => fs.readdirSync(state).filter(name => name.startsWith('t-agent-'));
if (args[1] === 'create') fs.writeFileSync(path.join(state, 'made'), '');
if (args[1] === 'view') {
  if (!fs.existsSync(path.join(state, 'made'))) process.exit(1);
  if (args.includes('--json')) console.log(JSON.stringify({ assets: uploads().map(name => ({ name })) }));
}
if (args[1] === 'upload') fs.copyFileSync(args[3], path.join(state, path.basename(args[3])));
`, { mode: 0o755 });
  // The app itself is attached already (the fake build is not needed); only the mapping is in question.
  fs.writeFileSync(path.join(state, 't-agent-3.0.0.apk'), 'x');
  fs.writeFileSync(path.join(state, 't-agent-3.0.0.json'), '{}');
  run.env = { RELEASE_GH: gh };
  const calls = () => fs.readFileSync(path.join(state, 'calls.txt'), 'utf8').trim().split('\n');

  // No mapping in dist: nothing to upload.
  const none = run();
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(calls().filter(line => line.startsWith('release upload')), []);
  assert.doesNotMatch(none.stdout, /mapping/);

  // The build kept one: it goes up under its own name, the dry run does not touch GitHub.
  fs.mkdirSync(path.join(dir, 'apps', 'android', 'dist', 'mapping'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps', 'android', 'dist', 'mapping', 't-agent-3.0.0-mapping.txt.gz'), Buffer.from('gz'));
  // Without a record of its build the mapping stays here.
  assert.match(run().stdout, /The mapping of 3\.0\.0 was not attached: no record of what the build here was made from/);
  assert.deepEqual(calls().filter(line => line.startsWith('release upload')), []);
  writeRecord(dir, 'android', inputDigest(dir, 'android'), ['mapping/t-agent-3.0.0-mapping.txt.gz']);
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  const dry = run('--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(calls().filter(line => line.startsWith('release upload')), [], 'a dry run uploads nothing');
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Attached the mapping of 3\.0\.0/);
  assert.deepEqual(calls().filter(line => line.startsWith('release upload')), ['release upload v3.0.0 t-agent-3.0.0-mapping.txt.gz --clobber']);
  assert.deepEqual(fs.readFileSync(path.join(state, 't-agent-3.0.0-mapping.txt.gz')), Buffer.from('gz'));

  // Attached already: not uploaded again. --no-android leaves it out.
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  const again = run();
  assert.match(again.stdout, /The mapping of 3\.0\.0 is attached already/);
  assert.deepEqual(calls().filter(line => line.startsWith('release upload')), []);
  fs.rmSync(path.join(state, 't-agent-3.0.0-mapping.txt.gz'));
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  assert.equal(run('--no-android').status, 0);
  assert.deepEqual(calls().filter(line => line.startsWith('release upload')), []);
});

// A release with the helper's sources, a fake gh that keeps what was uploaded and a fake builder of the helper that records its sources as scripts/mesh/build.js does.
function meshRelease(t) {
  const { dir, git, release, run } = repository(t);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-remote-'));
  t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  fs.mkdirSync(path.join(dir, 'apps', 'mesh'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), 'dist/\n');
  const source = path.join(dir, 'apps', 'mesh', 'main.go');
  fs.writeFileSync(source, 'package main // one\n');
  release('4.0.0', 'With the helper');
  git('remote', 'add', 'origin', bare);
  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');
  const state = path.join(bare, 'gh-state');
  fs.mkdirSync(state);
  const gh = path.join(bare, 'fake-gh');
  fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const state = ${JSON.stringify(state)};
const args = process.argv.slice(2);
fs.appendFileSync(path.join(state, 'calls.txt'), args.map(arg => (arg.startsWith('/') ? path.basename(arg) : arg)).join(' ') + '\\n');
if (args[1] === 'create') fs.writeFileSync(path.join(state, 'made'), '');
if (args[1] === 'view') {
  if (!fs.existsSync(path.join(state, 'made'))) process.exit(1);
  if (args.includes('--json')) console.log(JSON.stringify({ assets: fs.readdirSync(state).filter(name => name.startsWith('tagent-mesh-')).map(name => ({ name })) }));
}
if (args[1] === 'upload') fs.copyFileSync(args[3], path.join(state, path.basename(args[3])));
`, { mode: 0o755 });
  const builds = path.join(state, 'builds.txt');
  const builder = path.join(bare, 'fake-build.js');
  fs.writeFileSync(builder, `const fs = require('node:fs');
const path = require('node:path');
const record = require(${JSON.stringify(record)});
const root = process.cwd();
const dist = path.join(root, 'apps', 'mesh', 'dist', 'release');
const inputs = record.inputDigest(root, 'mesh');
fs.mkdirSync(dist, { recursive: true });
record.removeRecord(root, 'mesh');
const made = [];
for (const name of ['tagent-mesh-darwin-arm64', 'tagent-mesh-darwin-amd64']) {
  fs.writeFileSync(path.join(dist, name), name + ' of ' + fs.readFileSync(path.join(root, 'apps', 'mesh', 'main.go')));
  fs.writeFileSync(path.join(dist, name + '.sha256'), 'sum of ' + name);
  made.push(name, name + '.sha256');
}
record.writeRecord(root, 'mesh', inputs, made);
fs.appendFileSync(${JSON.stringify(builds)}, 'built\\n');
`);
  run.env = { RELEASE_GH: gh, RELEASE_MESH_BUILD: builder };
  const count = () => (fs.existsSync(builds) ? fs.readFileSync(builds, 'utf8').split('\n').filter(Boolean).length : 0);
  const uploads = () => fs.readFileSync(path.join(state, 'calls.txt'), 'utf8').split('\n').filter(line => line.startsWith('release upload')).map(line => line.split(' ')[3]);
  // The release has no helper yet and the list of calls is empty: what a fresh release-publish of this version meets.
  const forget = () => { for (const name of fs.readdirSync(state)) if (name.startsWith('tagent-mesh-')) fs.rmSync(path.join(state, name)); fs.writeFileSync(path.join(state, 'calls.txt'), ''); };
  return { dir, git, run, state, source, builder, count, uploads, forget, dist: path.join(dir, 'apps', 'mesh', 'dist', 'release') };
}

const ORDER = ['tagent-mesh-darwin-arm64', 'tagent-mesh-darwin-amd64', 'tagent-mesh-darwin-arm64.sha256', 'tagent-mesh-darwin-amd64.sha256'];

test('the helper is built unless the build here was made from these sources', t => {
  const { run, state, count, uploads, forget, dist } = meshRelease(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Attached the private network helper/);
  assert.equal(count(), 1, 'nothing here: built');
  assert.deepEqual(uploads(), ORDER);

  forget();
  assert.match(run().stdout, /Attached the private network helper/);
  assert.equal(count(), 1, 'the same sources: the build is used as it is');
  assert.deepEqual(uploads(), ORDER);

  // No record (a build from before the record, as old files on the release computer are): built again.
  forget();
  fs.rmSync(path.join(dist, 'built-from.json'));
  fs.writeFileSync(path.join(dist, 'tagent-mesh-darwin-arm64'), 'old program');
  assert.match(run().stdout, /Attached the private network helper/);
  assert.equal(count(), 2);
  assert.match(fs.readFileSync(path.join(state, 'tagent-mesh-darwin-arm64'), 'utf8'), /package main \/\/ one/);

  // A program that is not the recorded one: built again.
  forget();
  fs.writeFileSync(path.join(dist, 'tagent-mesh-darwin-amd64'), 'something else');
  run();
  assert.equal(count(), 3);

  // One file of the four is on the release: all four go up again, so no checksum is of another build.
  fs.rmSync(path.join(state, 'tagent-mesh-darwin-amd64.sha256'));
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  run();
  assert.deepEqual(uploads(), ORDER);
  fs.writeFileSync(path.join(state, 'calls.txt'), '');
  assert.match(run().stdout, /The private network helper is attached already/);
  assert.deepEqual(uploads(), []);
});

test('sources that changed since the build make a new build, --dry-run only says so, and a build for other sources than the release commit is not attached', t => {
  const { dir, git, run, source, count, uploads, forget } = meshRelease(t);
  run();
  assert.match(run('--dry-run').stdout, /Private network helper: no rebuild \(the build here was made from these sources\)/);

  // The release commit moves on: a source change that was pushed as the next release.
  fs.writeFileSync(source, 'package main // two\n');
  assert.match(run('--dry-run').stdout, /Private network helper: would not be attached \(apps\/mesh\/main\.go not as in the release commit/);
  forget();
  const moved = run();
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, /was not attached: apps\/mesh\/main\.go not as in the release commit [0-9a-f]{8}\. Run this again/);
  assert.match(moved.stdout, /Not stored for the other engines: the private network helper/);
  assert.deepEqual(uploads(), []);
  assert.equal(count(), 1);

  fs.writeFileSync(path.join(dir, 'VERSION.json'), `${JSON.stringify({ app_version: '4.0.1' })}\n`);
  git('commit', '-q', '-am', 'Release v4.0.1');
  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');
  const dry = run('--dry-run');
  assert.match(dry.stdout, /Private network helper: would be built \(the sources changed since the build here was made\)/);
  assert.equal(count(), 1, 'a dry run builds nothing');
});

test('a helper build that fails, or leaves no record, attaches nothing old', t => {
  const { run, builder, uploads, forget, dist } = meshRelease(t);
  fs.mkdirSync(dist, { recursive: true });
  for (const name of ORDER) fs.writeFileSync(path.join(dist, name), `old ${name}`);
  assert.match(run('--dry-run').stdout, /Private network helper: would be built \(no record of what the build here was made from\)/);

  fs.writeFileSync(builder, 'process.exit(1);\n');
  const failed = run();
  assert.equal(failed.status, 0, failed.stderr);
  assert.match(failed.stdout, /The private network helper was not attached: the build failed/);
  assert.match(failed.stdout, /Not stored for the other engines: the private network helper \(no record/);
  assert.deepEqual(uploads(), []);

  forget();
  fs.writeFileSync(builder, '\n');
  assert.match(run().stdout, /was not attached: after the build, no record of what the build here was made from/);
  assert.deepEqual(uploads(), []);
});
