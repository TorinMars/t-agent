// The search and file names of the editor ("Search" in docs/design/file-editor-api.md) with each back end forced, in temporary folders. The `rg`
// back end runs a small stand-in unless TAGENT_TEST_RG names a real ripgrep (no test needs the network or an installed rg).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const search = require('../services/file-search');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-search-')));
const work = path.join(root, 'work');
const task = { work_dir: work };
const write = (name, content) => {
  fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
  fs.writeFileSync(path.join(work, name), content);
};
const log = path.join(root, 'rg-args.log');

// Stands in for `rg --files` and `rg -l -F`: every file but the ignored folder, node_modules and .git.
const standIn = `#!${process.execPath}
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const out = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir || '.', { withFileTypes: true })) {
    const name = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!['.git', 'node_modules', 'ignored'].includes(e.name)) walk(name); }
    else if (e.isFile()) out.push(name);
  }
})('');
process.stdout.write(out.map(f => './' + f + '\\0').join(''));
`;

test.before(() => {
  write('a.txt', 'Hello world\nhello_there HELLO\n');
  write('src/b.js', 'const x = "hello";\n');
  write('docs/\u8bf4\u660e \u6587\u4ef6.md', '\u7b2c\u4e00\u884c\n\u8fd9\u91cc\u6709\u4e2d\u6587\u5185\u5bb9\u548c\u4e2d\u6587\n');
  write('binary.dat', Buffer.from('hello\0hello'));
  write('large.txt', `hello\n${'x'.repeat(1024 * 1024)}`);
  write('ignored/i.txt', 'hello');
  write('node_modules/m/index.js', 'hello');
  write('long.txt', `${'y'.repeat(900)}needle${'z'.repeat(900)}\n`);
  write('.gitignore', 'ignored/\n');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'hello outside');
  fs.symlinkSync(path.join(root, 'outside.txt'), path.join(work, 'hello-link.txt'));
  execFileSync('git', ['-C', work, 'init', '-q']);
  execFileSync('git', ['-C', work, 'add', '-f', 'a.txt', 'hello-link.txt']);
  fs.writeFileSync(path.join(root, 'rg'), standIn, { mode: 0o755 });
  process.env.TAGENT_RG = process.env.TAGENT_TEST_RG || path.join(root, 'rg');
});

test.after(() => {
  delete process.env.TAGENT_RG;
  delete process.env.TAGENT_FILE_SEARCH_BACKEND;
  fs.rmSync(root, { recursive: true, force: true });
});

const paths = result => [...new Set(result.matches.map(match => match.path))];

for (const backend of ['rg', 'git', 'walk']) {
  test(`search with ${backend}: the same shape and options`, async () => {
    process.env.TAGENT_FILE_SEARCH_BACKEND = backend;
    const all = await search.search(task, { q: 'hello' });
    // The walk has its own ignore list and reads no .gitignore.
    assert.deepEqual(paths(all), ['a.txt', ...(backend === 'walk' ? ['ignored/i.txt'] : []), 'src/b.js']);
    assert.deepEqual([all.truncated, all.limited_by], [false, null]);
    assert.deepEqual(all.matches.filter(m => m.path === 'a.txt').map(m => [m.line, m.column, m.length]), [[1, 1, 5], [2, 1, 5], [2, 13, 5]]);
    const exact = await search.search(task, { q: 'hello', case: '1', word: '1', include: '*.txt,*.js' , exclude: 'ignored' });
    assert.deepEqual(paths(exact), ['src/b.js']);
    const regex = await search.search(task, { q: 'w.r(l)d', regex: '1' });
    assert.deepEqual(regex.matches, [{ path: 'a.txt', line: 1, column: 7, length: 5, text: 'Hello world' }]);
    const chinese = await search.search(task, { q: '\u4e2d\u6587', include: 'docs/**' });
    assert.deepEqual(chinese.matches.map(m => [m.path, m.line, m.column]), [['docs/\u8bf4\u660e \u6587\u4ef6.md', 2, 4], ['docs/\u8bf4\u660e \u6587\u4ef6.md', 2, 9]]);
    const cut = (await search.search(task, { q: 'needle' })).matches[0];
    assert.equal(cut.text.length, 400);
    assert.equal(cut.text.slice(cut.column - 1 - cut.text_offset, cut.column - 1 - cut.text_offset + cut.length), 'needle');

    const names = await search.names(task, { q: 'b js' });
    assert.deepEqual(names.files, [{ path: 'src/b.js' }]);
    assert.deepEqual((await search.names(task, { q: '\u8bf4\u660e' })).files, [{ path: 'docs/\u8bf4\u660e \u6587\u4ef6.md' }]);
    assert.equal((await search.names(task, { q: 'hello-link' })).files.length, 0);
  });
}

test('rg gets the project ignore rules and no config of its own', async () => {
  if (process.env.TAGENT_TEST_RG) return;
  fs.rmSync(log, { force: true });
  process.env.TAGENT_FILE_SEARCH_BACKEND = 'rg';
  await search.search(task, { q: 'a.b' });
  await search.search(task, { q: 'a.b', regex: '1' });
  const [plain, regex] = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const args of [plain, regex]) assert.ok(args.includes('--no-config') && args.includes('--hidden') && args.includes('!node_modules'));
  assert.deepEqual(plain.slice(plain.indexOf('-e')), ['-e', 'a.b', '--', '.']);
  assert.ok(plain.includes('-F') && plain.includes('-l'));
  assert.ok(regex.includes('--files') && !regex.includes('a.b'));
});

test('limits: matches, files and time, with the matches found so far', async () => {
  process.env.TAGENT_FILE_SEARCH_BACKEND = 'walk';
  const two = await search.search(task, { q: 'hello', limit: '2' });
  assert.deepEqual([two.matches.length, two.truncated, two.limited_by], [2, true, 'matches']);
  process.env.TAGENT_FILE_SEARCH_MAX_FILES = '2';
  assert.equal((await search.search(task, { q: 'hello' })).limited_by, 'files');
  delete process.env.TAGENT_FILE_SEARCH_MAX_FILES;
  // A pattern that backtracks for ever: the child is killed and the server goes on.
  write('zz.txt', `${'a'.repeat(60)}!\n`);
  process.env.TAGENT_FILE_SEARCH_TIME_MS = '500';
  const started = Date.now();
  const slow = await search.search(task, { q: 'hello|(a+)+$', regex: '1' });
  delete process.env.TAGENT_FILE_SEARCH_TIME_MS;
  assert.deepEqual([slow.truncated, slow.limited_by], [true, 'time']);
  assert.ok(slow.matches.length > 0);
  assert.ok(Date.now() - started < 8000);
  fs.unlinkSync(path.join(work, 'zz.txt'));
  for (const limit of ['0', 'x']) await assert.rejects(search.search(task, { q: 'a', limit }), /FILE_LIMIT_INVALID/);
});

test('names rank the file name before the folders, shorter first; an empty query gives the newest', async () => {
  const order = ['app', 'app.js', 'my-app.js', 'a-p-p.js', 'app/x.js', 'a/p/p.js'];
  assert.deepEqual(order.map(file => search.nameRank(file, 'app')), [0, 1, 2, 3, 4, 5]);
  assert.equal(search.nameRank('abc', 'app'), null);
  process.env.TAGENT_FILE_SEARCH_BACKEND = 'walk';
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(work, 'src/b.js'), later, later);
  const newest = await search.names(task, { limit: '1' });
  assert.deepEqual(newest, { files: [{ path: 'src/b.js' }], truncated: true });
});

test('globs and lines', () => {
  const [plain, deep, braces, folder] = search.globsOf('*.js,src/**/x.?s,*.{md,txt},docs/');
  assert.ok(plain.test('a/b.js') && !plain.test('a/b.jsx'));
  assert.ok(deep.test('src/x.ts') && deep.test('src/a/b/x.js') && !deep.test('lib/src/x.ts'));
  assert.ok(braces.test('a.md') && braces.test('d/a.txt') && !braces.test('a.js'));
  assert.ok(folder.test('docs/a') && folder.test('x/docs/a') && !folder.test('docs2/a'));
  assert.throws(() => search.globsOf('{a'), /FILE_PATH_INVALID/);
  assert.deepEqual([...search.matchLines('ab\nab', search.compile({ q: 'x*', regex: true }))], []);
});
