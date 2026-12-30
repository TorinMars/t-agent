// No source file of the apps is hidden by an ignore rule. A hidden file exists only on the machine that wrote it: the build passes there and
// fails in every clean checkout.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
const checkout = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT }).status === 0;

const SOURCE = /\.(kt|kts|java|swift|go|c|cc|cpp|h|m|mm|aidl|xml|strings|py)$/;
// Where builds and downloads put files. A folder of these names below src/ is a source package and is not excused.
const GENERATED = [
  /^(?:(?!src\/)[^/]+\/)*(?:build|\.build|\.cxx|\.cache|\.gradle|\.kotlin|dist)\//,
  /\/src\/main\/(?:jniLibs|assets\/licenses|cpp\/include)\//,
  /(?:^|\/)xcuserdata\//,
  // librime's headers, which the Mac input method's check.sh and build.sh copy from the vendor download (apps/input-macos/.gitignore).
  /^apps\/input-macos\/Sources\/CRime\/include\/rime(?:_levers)?_api\.h$/,
];

test('no source file under apps/ is ignored', { skip: !checkout && 'not a git checkout' }, () => {
  const hidden = git(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', 'apps'])
    .filter(file => SOURCE.test(file) && !GENERATED.some(rule => rule.test(file)));
  assert.deepEqual(hidden, []);
});

// The same for a file that is not there yet, so that it also fails in a clean checkout: a package with the name of a runtime folder.
test('a source package under apps/ may be called data, logs or tasks', { skip: !checkout && 'not a git checkout' }, () => {
  const folders = new Set(git(['ls-files', '-z', '--', 'apps']).filter(file => /\/src\/.*\.(kt|java)$/.test(file)).map(path.posix.dirname));
  assert.ok(folders.size > 0);
  const probes = [...folders].flatMap(folder => ['data', 'logs', 'tasks'].map(name => `${folder}/${name}/Probe.kt`));
  const answer = spawnSync('git', ['check-ignore', '--no-index', '--stdin', '-z'], { cwd: ROOT, input: probes.join('\0'), encoding: 'utf8' });
  assert.ok(answer.status === 0 || answer.status === 1, answer.stderr);
  assert.deepEqual(answer.stdout.split('\0').filter(Boolean), []);
});
