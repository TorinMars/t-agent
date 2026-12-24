// The two scripts around the pinned t-browser release: scripts/browser-app.js (npm run build:browser-app) and scripts/browser-app-pin.js ("Changing
// the pin" under "The app's source from a pinned t-browser release" in docs/design/browser-app-updates.md). Temporary folders, a tar made here as
// the release, fake commands; no network, nothing is built.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { main } = require('../scripts/browser-app');
const { run, parseArgs, pinUrl } = require('../scripts/browser-app-pin');
const { FILES } = require('../scripts/sync-browser-app-contract');
const { sourcesDir, sourceName } = require('../lib/browser-app-archives');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-pin-test-')));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const tmp = () => fs.mkdtempSync(path.join(base, 'd-'));
const write = (root, name, text) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const PIN = { repository: 'TorinMars/t-browser', version: '3.0.0', tag: 'v3.0.0', commit: 'a'.repeat(40), asset: 't-browser-3.0.0-src.tar.gz', size: 10, sha256: 'b'.repeat(64), source_hash: 'c'.repeat(64) };
const LOCK = JSON.stringify({ packages: { '': {}, 'node_modules/electron': { version: '1.0.0' } } });
function tools(dir) {
  write(dir, 'node_modules/.package-lock.json', JSON.stringify({ packages: { 'node_modules/electron': { version: '1.0.0' } } }));
  write(dir, 'node_modules/electron/package.json', '{}');
  write(dir, 'node_modules/@electron/packager/dist/index.js', '');
}
function source(dir) {
  write(dir, 'package.json', '{}');
  write(dir, 'package-lock.json', LOCK);
  write(dir, 'scripts/build-browser-app.js', '// build\n');
}

function byHand({ env = {}, root = null, argv = [], codes = [], platform = 'darwin' } = {}) {
  const w = { calls: [], lines: [], data: tmp(), root: root || tmp() };
  if (!root) write(w.root, 'browser-app.pin.json', JSON.stringify(PIN));
  w.dir = path.join(sourcesDir(w.data), sourceName(PIN));
  const fetcher = { ensureSource: async (pin, options) => { w.asked = [pin.version, options]; source(w.dir); return { dir: w.dir }; } };
  w.run = () => main(argv, {
    env, root: w.root, dataRoot: w.data, fetcher, platform, log: line => w.lines.push(line), error: line => w.lines.push(line),
    run: async (file, args, options = {}) => { w.calls.push({ file, args, cwd: options.cwd }); return codes[w.calls.length - 1] ?? 0; },
  });
  return w;
}

test('by hand: the pinned source, npm ci when needed, then its build script with the arguments and its exit code', async () => {
  const w = byHand({ argv: ['--install', '--arch', 'x64'], codes: [0, 3] });
  assert.equal(await w.run(), 3);
  assert.deepEqual(w.asked, ['3.0.0', { due: true }]);
  assert.deepEqual(w.calls[0].args, ['ci', '--include=dev', '--no-audit', '--no-fund']);
  assert.equal(w.calls[0].cwd, w.dir);
  assert.deepEqual(w.calls[1], { file: process.execPath, args: [path.join(w.dir, 'scripts', 'build-browser-app.js'), '--install', '--arch', 'x64'], cwd: undefined });
  // A failed npm ci ends it with its code.
  const failed = byHand({ codes: [7] });
  assert.equal(await failed.run(), 7);
  assert.equal(failed.calls.length, 1);
});

test('by hand: tools of an earlier source folder with the same lock file are copied', async () => {
  const w = byHand();
  const earlier = path.join(sourcesDir(w.data), '2.9.0-000000000000');
  source(earlier);
  tools(earlier);
  const temp = path.join(sourcesDir(w.data), `.tools.partial-${process.pid}`);
  const fetcher = { ensureSource: async () => { source(w.dir); return { dir: w.dir }; } };
  const calls = [];
  await main([], {
    env: {}, root: w.root, dataRoot: w.data, fetcher, platform: 'darwin', log() {}, error() {},
    run: async (file, args) => { calls.push([file, ...args]); if (file === '/bin/cp') fs.cpSync(args[1], args[2], { recursive: true }); return 0; },
  });
  assert.deepEqual(calls[0], ['/bin/cp', '-Rc', path.join(earlier, 'node_modules'), temp]);
  assert.equal(calls.length, 2, 'no npm ci');
  assert.ok(fs.existsSync(path.join(w.dir, 'node_modules', 'electron', 'package.json')));
});

test('by hand: TA_BROWSER_APP_SOURCE takes a t-browser checkout; a folder without the build script, no pin and another platform are said', async () => {
  const checkout = tmp();
  source(checkout);
  tools(checkout);
  const w = byHand({ env: { TA_BROWSER_APP_SOURCE: checkout }, argv: ['--no-self-test'] });
  assert.equal(await w.run(), 0);
  assert.equal(w.asked, undefined);
  assert.deepEqual(w.calls.map(call => call.args), [[path.join(checkout, 'scripts', 'build-browser-app.js'), '--no-self-test']]);
  const empty = byHand({ env: { TA_BROWSER_APP_SOURCE: tmp() } });
  assert.equal(await empty.run(), 1);
  assert.match(empty.lines.join('\n'), /is missing/);
  const unpinned = byHand({ root: tmp() });
  assert.equal(await unpinned.run(), 1);
  assert.match(unpinned.lines[0], /no pin/);
  const linux = byHand({ platform: 'linux' });
  assert.equal(await linux.run(), 1);
  assert.deepEqual(linux.calls, []);
});

// A release archive made with tar, and its pin.
function release({ hash = 'd'.repeat(64) } = {}) {
  const dir = tmp();
  const top = path.join(dir, 't-browser-3.0.1');
  write(top, 'package.json', '{"version":"3.0.1"}');
  for (const name of FILES) write(top, `main/${name}`, `// ${name}\n`);
  write(top, 'main/index.js', '// main\n');
  execFileSync('tar', ['-czf', 'a.tar.gz', 't-browser-3.0.1'], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const archive = fs.readFileSync(path.join(dir, 'a.tar.gz'));
  const pin = { ...PIN, version: '3.0.1', tag: 'v3.0.1', asset: 't-browser-3.0.1-src.tar.gz', size: archive.length, sha256: crypto.createHash('sha256').update(archive).digest('hex'), source_hash: hash };
  const urls = [];
  const request = async url => { urls.push(url); return { status: 200, headers: {}, body: Readable.from([url.endsWith('.pin.json') ? Buffer.from(JSON.stringify(pin)) : archive]) }; };
  return { pin, urls, request };
}

test('the pin script writes the pin of a release and the contract copies, after checking the archive', async () => {
  const { pin, urls, request } = release();
  const root = tmp();
  const lines = [];
  const options = { root, request, sourceHash: () => pin.source_hash, log: line => lines.push(line), error: line => lines.push(line) };
  assert.equal(await run({ ...options, version: '3.0.1' }), 0, lines.join('\n'));
  assert.equal(urls[0], pinUrl('3.0.1'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'browser-app.pin.json'), 'utf8')), pin);
  assert.equal(fs.readFileSync(path.join(root, 'lib', 'browser-app-contract', 'tab-model.js'), 'utf8'), '// tab-model.js\n');
  assert.equal(await run({ ...options, check: true }), 0);
  const local = path.join(tmp(), 'pin.json');
  fs.writeFileSync(local, JSON.stringify(pin));
  assert.equal(await run({ ...options, from: local }), 0);
});

test('the pin script writes nothing for a wrong source hash, a wrong archive, another version or repository', async () => {
  const { pin, request } = release();
  const root = tmp();
  const quiet = { root, request, sourceHash: () => pin.source_hash, log() {}, error() {} };
  const local = value => { const file = path.join(tmp(), 'pin.json'); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  assert.equal(await run({ ...quiet, version: '3.0.1', sourceHash: () => 'e'.repeat(64) }), 1);
  assert.equal(await run({ ...quiet, from: local({ ...pin, sha256: 'f'.repeat(64) }) }), 1);
  assert.equal(await run({ ...quiet, version: '3.0.2' }), 1);
  assert.equal(await run({ ...quiet, from: local({ ...pin, repository: 'other/t-browser' }) }), 1);
  assert.equal(await run({ ...quiet, check: true }), 1, 'no pin was written');
  assert.deepEqual(fs.readdirSync(root), []);
});

test('the command line of the pin script', () => {
  assert.deepEqual(parseArgs(['3.0.1']), { version: '3.0.1' });
  assert.deepEqual(parseArgs(['--from', 'x']), { from: 'x' });
  assert.deepEqual(parseArgs(['--check']), { check: true });
  for (const args of [[], ['v3.0.1'], ['--from'], ['--check', 'x']]) assert.equal(parseArgs(args), null);
});
