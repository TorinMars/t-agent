const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const script = path.join(__dirname, '..', 'scripts', 'release.js');
const json = value => `${JSON.stringify(value, null, 2)}\n`;

function project(versions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  const v = { info: '1.2.3', pkg: '1.2.3', lock: '1.2.3', lockRoot: '1.2.3', ...versions };
  fs.writeFileSync(path.join(dir, 'VERSION.json'), json({ app_version: v.info, api_version: 1, schema_version: 6, published_at: '2020-01-01T00:00:00.000Z' }));
  fs.writeFileSync(path.join(dir, 'package.json'), json({ name: 'x', version: v.pkg }));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), json({ name: 'x', version: v.lock, packages: { '': { name: 'x', version: v.lockRoot }, 'node_modules/y': { version: '9.9.9' } } }));
  fs.writeFileSync(path.join(dir, 'DESIGN.md'), '# Design\n> v1.2.3 old note\n');
  return dir;
}
const run = (dir, ...args) => spawnSync(process.execPath, [script, ...args], { env: { ...process.env, RELEASE_ROOT: dir }, encoding: 'utf8' });
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

test('patch bumps every version field, the time and the design note, and nothing else', () => {
  const dir = project();
  const result = run(dir, 'patch', 'Something changed.');
  assert.equal(result.status, 0, result.stderr);
  const info = read(dir, 'VERSION.json');
  assert.deepEqual([info.app_version, info.api_version, info.schema_version], ['1.2.4', 1, 6], 'the protocol versions stay');
  assert.notEqual(info.published_at, '2020-01-01T00:00:00.000Z');
  assert.equal(read(dir, 'package.json').version, '1.2.4');
  const lock = read(dir, 'package-lock.json');
  assert.deepEqual([lock.version, lock.packages[''].version, lock.packages['node_modules/y'].version], ['1.2.4', '1.2.4', '9.9.9'], 'only the project, not its dependencies');
  assert.equal(fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8'), '# Design\n> v1.2.3 old note\n> v1.2.4 Something changed.\n');
  assert.equal(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), json({ name: 'x', version: '1.2.4' }), 'the file keeps its format');
});

test('minor, major and an exact version; a bad argument changes nothing', () => {
  assert.equal(read(project(), 'VERSION.json').app_version, '1.2.3');
  for (const [bump, expected] of [['minor', '1.3.0'], ['major', '2.0.0'], ['4.5.6', '4.5.6']]) {
    const dir = project();
    assert.equal(run(dir, bump).status, 0);
    assert.equal(read(dir, 'VERSION.json').app_version, expected);
  }
  const dir = project();
  const bad = run(dir, 'sideways');
  assert.notEqual(bad.status, 0);
  assert.equal(read(dir, 'VERSION.json').app_version, '1.2.3');
});

test('--dry-run changes nothing, and fields that disagree stop the release', () => {
  const dir = project();
  const dry = run(dir, 'patch', '--dry-run');
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /1\.2\.3 -> 1\.2\.4/);
  assert.equal(read(dir, 'VERSION.json').app_version, '1.2.3');

  const mixed = project({ lockRoot: '1.2.0' });
  const result = run(mixed, 'patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /disagree/);
  assert.equal(read(mixed, 'package.json').version, '1.2.3', 'nothing was written');
});

const notes = (dir, name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(row => row.startsWith('> v')) : []);
const twenty = Array.from({ length: 20 }, (_, i) => `> v1.0.${i + 1} note ${i + 1}`);

test('the 21st note moves the oldest one to an archive that is created; a dry run moves nothing', () => {
  const dir = project();
  const design = `# Design\n\n## Recent versions\n\n${twenty.join('\n')}\n`;
  fs.writeFileSync(path.join(dir, 'DESIGN.md'), design);
  const archive = 'docs/versions-archive.md';

  const dry = run(dir, 'patch', 'Newest.', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8'), design);
  assert.equal(fs.existsSync(path.join(dir, archive)), false);

  const result = run(dir, 'patch', 'Newest.');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1\.2\.3 -> 1\.2\.4\nMoved 1 older version note to docs\/versions-archive\.md/);
  assert.deepEqual(notes(dir, 'DESIGN.md'), [...twenty.slice(1), '> v1.2.4 Newest.']);
  assert.deepEqual(notes(dir, archive), [twenty[0]]);
});

// ---- The product versions (android_version, mesh_version), in a throwaway git repository ----

function productProject() {
  const dir = project();
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  for (const folder of ['android', 'mesh']) fs.mkdirSync(path.join(dir, 'apps', folder), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps', 'android', 'README.md'), 'android\n');
  fs.writeFileSync(path.join(dir, 'apps', 'mesh', 'main.go'), 'package main\n');
  git('init', '-q', '-b', 'main');
  const commit = tag => { git('add', '-A'); git('commit', '-qm', tag || 'work'); if (tag) git('tag', tag); };
  commit('v1.2.3');
  const versions = () => { const info = read(dir, 'VERSION.json'); return [info.app_version, info.android_version, info.mesh_version]; };
  const release = (...args) => { const result = run(dir, ...args); assert.equal(result.status, 0, result.stderr); return result.stdout; };
  const android = text => fs.writeFileSync(path.join(dir, 'apps', 'android', 'README.md'), text);
  return { dir, git, commit, versions, release, android };
}

test('the first release with product versions gives an unchanged product the version before the bump, a changed one the new version', () => {
  const p = productProject();
  p.android('android, changed\n');
  p.commit();
  const out = p.release('patch');
  assert.deepEqual(p.versions(), ['1.2.4', '1.2.4', '1.2.3']);
  assert.match(out, /1\.2\.3 -> 1\.2\.4\nAndroid app: 1\.2\.3 -> 1\.2\.4\n {2}apps\/android\/README\.md\nPrivate network helper: unchanged since v1\.2\.3/);
});

test('later releases keep the version of an unchanged product, however many there are, and raise a changed one', () => {
  const p = productProject();
  p.release('patch');
  assert.deepEqual(p.versions(), ['1.2.4', '1.2.3', '1.2.3'], 'introducing the fields changes nothing');
  p.commit('v1.2.4');
  p.release('patch');
  assert.deepEqual(p.versions(), ['1.2.5', '1.2.3', '1.2.3']);
  p.commit('v1.2.5');
  // Uncommitted and untracked files count too.
  fs.writeFileSync(path.join(p.dir, 'apps', 'mesh', 'new.go'), 'package main\n');
  const out = p.release('patch');
  assert.deepEqual(p.versions(), ['1.2.6', '1.2.6', '1.2.6'], 'the APK holds the mesh member, so it changed as well');
  assert.match(out, /apps\/mesh\/new\.go/);
});

test('a missing tag counts as changed and says so; --android and --mesh raise a version whatever the sources say; a dry run writes nothing', () => {
  const p = productProject();
  const dry = p.release('patch', '--mesh', '--dry-run');
  assert.match(dry, /Android app: unchanged since v1\.2\.3\nPrivate network helper: 1\.2\.3 -> 1\.2\.4\n {2}raised by --mesh/);
  assert.equal(read(p.dir, 'VERSION.json').android_version, undefined);
  p.release('patch', 'A note.', '--mesh');
  assert.deepEqual(p.versions(), ['1.2.4', '1.2.3', '1.2.4']);
  assert.match(fs.readFileSync(path.join(p.dir, 'DESIGN.md'), 'utf8'), /> v1\.2\.4 A note\./);
  p.git('tag', '-d', 'v1.2.3');
  p.commit('v1.2.4');
  const out = p.release('patch', '--android');
  assert.deepEqual(p.versions(), ['1.2.5', '1.2.5', '1.2.4']);
  assert.match(out, /raised by --android\n {2}counted as changed: there is no tag v1\.2\.3/);
});

test('git that cannot compare counts as changed and never fails the release; a tree without apps gets no field', () => {
  const dir = project();
  fs.mkdirSync(path.join(dir, 'apps', 'android'), { recursive: true });
  const result = run(dir, 'patch');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(dir, 'VERSION.json').android_version, '1.2.4');
  assert.equal(read(dir, 'VERSION.json').mesh_version, undefined);
  assert.match(result.stdout, /counted as changed: there is no tag v1\.2\.3/);
  const plain = project();
  run(plain, 'patch');
  assert.deepEqual(Object.keys(read(plain, 'VERSION.json')).filter(key => key.endsWith('_version')), ['app_version', 'api_version', 'schema_version']);
});
