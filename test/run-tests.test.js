// The test runner (scripts/run-tests.js), its manifest (scripts/test-manifest.js) and the selection of `npm run test:changed` (scripts/test-select.js).
// "Test runner" in docs/design/page-bundles-and-tests.md. Everything runs on fixture trees in a temporary folder with fake test files that pass,
// fail, hang, or leave a child behind; the real test files are never started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const runner = require('../scripts/run-tests');
const select = require('../scripts/test-select');
const realManifest = require('../scripts/test-manifest');

const emptyManifest = () => ({
  timeouts: { unit: 30, browser: 30, expensive: 30 }, fileTimeouts: {}, execsFreshFiles: { maxParallel: 2, files: [] }, expensive: [],
  fullRun: realManifest.fullRun, ignore: realManifest.ignore, pageRoots: realManifest.pageRoots, shellWide: [], areas: [],
});

function fixture(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-run-tests-')));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return { dir, cache: path.join(dir, 'cache'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const PASS = "require('node:test')('ok', () => {});\n";
const FAIL = "require('node:test')('bad', () => { throw new Error('boom'); });\n";

async function run(box, args, manifest = emptyManifest()) {
  let out = '';
  const code = await runner.main(['--root', box.dir, '--cache-dir', box.cache, ...args], { write: s => { out += s; }, manifest });
  return { code, out };
}

test('a run fails when a test changed the installed agent skills of the home folder, and names the file', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-run-tests-home-')));
  // The person's own Claude skills and the managed Claude home's skills (where T-Agent installs them) are both guarded.
  const skill = path.join(home, '.claude', 'skills', 'tcli', 'SKILL.md');
  const managed = path.join(home, '.config', 't-agent', 'claude', 'skills', 'tcli', 'SKILL.md');
  for (const file of [skill, managed]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'the installed skill\n'); }
  const writes = `require('node:test')('writes into the home folder', () => { for (const file of ${JSON.stringify([skill, managed])}) require('node:fs').writeFileSync(file, 'replaced by a test, longer than before\\n'); });\n`;
  const box = fixture({ 'test/a.test.js': PASS, 'test/b.test.js': writes });
  try {
    const guarded = async args => {
      let out = '';
      const code = await runner.main(['--root', box.dir, '--cache-dir', box.cache, ...args], { write: s => { out += s; }, manifest: emptyManifest(), guardHome: home });
      return { code, out };
    };
    const clean = await guarded(['test/a.test.js']);
    assert.equal(clean.code, 0, clean.out);
    assert.doesNotMatch(clean.out, /installed agent skills changed/);
    const dirty = await guarded(['test/a.test.js', 'test/b.test.js']);
    assert.equal(dirty.code, 1, 'every file passed, and the run still fails');
    assert.match(dirty.out, /files: 2 run, 2 passed/);
    assert.match(dirty.out, /FAILED: the installed agent skills changed during this run/);
    assert.ok(dirty.out.includes(`  ${skill}\n`), 'the file is named');
    assert.ok(dirty.out.includes(`  ${managed}\n`), 'the managed home\'s skill is named too');
    assert.deepEqual(runner.changedAgentFiles({ a: '1:1', b: '1:1' }, { a: '1:1', b: '2:1', c: '1:1' }), ['b', 'c']);
  } finally { box.cleanup(); fs.rmSync(home, { recursive: true, force: true }); }
});

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async pid => { for (let i = 0; i < 50 && alive(pid); i++) await new Promise(r => setTimeout(r, 100)); return !alive(pid); };

// ---------------------------------------------------------------- options, jobs, load, ordering

test('options: files, flags, values with = and the environment', () => {
  const o = runner.parseArgs(['--quiet', '--jobs=3', '--timeout', '9', 'test/a.test.js', '--base', 'main', '--browser-jobs', '2'], {});
  assert.deepEqual([o.quiet, o.jobs, o.timeout, o.files, o.base, o.browserJobs], [true, 3, 9, ['test/a.test.js'], 'main', 2]);
  const e = runner.parseArgs([], { TA_TEST_JOBS: '5', TA_TEST_BROWSER_JOBS: '1' });
  assert.deepEqual([e.jobs, e.browserJobs], [5, 1]);
  assert.equal(runner.parseArgs(['--jobs', '2'], { TA_TEST_JOBS: '5' }).jobs, 2, 'the option beats the environment');
  assert.equal(runner.parseArgs(['--changed-files', 'a.js,b.js'], {}).changed, true);
  assert.equal(runner.parseArgs(['--no-loads'], {}).noLoads, true);
  assert.throws(() => runner.parseArgs(['--jobs', '0'], {}), /positive/);
  assert.throws(() => runner.parseArgs(['--nope'], {}), /unknown option/);
});

test('worker counts: unit min(CPUs, 8) (6 on macOS), browser 4; the load warning', () => {
  assert.deepEqual(runner.defaultJobs({ cpus: 16, platform: 'linux' }), { unit: 8, browser: 4 });
  assert.deepEqual(runner.defaultJobs({ cpus: 4, platform: 'linux' }), { unit: 4, browser: 4 });
  assert.deepEqual(runner.defaultJobs({ cpus: 16, platform: 'darwin' }), { unit: 6, browser: 4 });
  // Both kinds at the same time: the CPUs are shared, 40% unit and 60% browser, never fewer than two workers of each kind.
  assert.deepEqual(runner.defaultJobs({ cpus: 12, platform: 'darwin', overlap: true }), { unit: 5, browser: 7 });
  assert.deepEqual(runner.defaultJobs({ cpus: 4, platform: 'linux', overlap: true }), { unit: 2, browser: 2 });
  assert.deepEqual(runner.defaultJobs({ cpus: 1, platform: 'linux', overlap: true }), { unit: 2, browser: 2 });
  assert.equal(runner.parseArgs(['--sequential']).sequential, true);
  assert.equal(runner.parseArgs([]).sequential, false);
  assert.equal(runner.parseArgs([], { TA_TEST_SEQUENTIAL: '1' }).sequential, true);
  assert.equal(runner.parseArgs([], { TA_TEST_SEQUENTIAL: '0' }).sequential, false);
  assert.equal(runner.loadWarning({ load: 3, cpus: 8 }), null);
  assert.match(runner.loadWarning({ load: 9, cpus: 8 }), /above the 8 CPUs/);
  assert.match(runner.loadWarning({ load: 20, cpus: 8 }), /more than twice the CPU count.*unreliable/);
});

test('ordering: slowest known first, unknown files count as the median, a broken timings file is ignored', () => {
  const timings = { files: { a: { seconds: 1 }, b: { seconds: 30 }, c: { seconds: 5 } } };
  assert.deepEqual(runner.orderFiles(['a', 'b', 'c', 'd'], timings), ['b', 'c', 'd', 'a']);
  assert.deepEqual(runner.orderFiles(['z', 'y'], { files: {} }), ['y', 'z']);
  const box = fixture({ 'cache/timings.json': '{ not json', 'cache/passed.json': '[1,2' });
  try {
    const cache = runner.loadCache(box.cache);
    assert.deepEqual(cache.timings.files, {});
    assert.deepEqual(cache.passed.files, {});
  } finally { box.cleanup(); }
});

test('pool: starts in the given order, respects the worker count and at most two files that run fresh programs', async () => {
  const order = [];
  let running = 0, peak = 0, freshRunning = 0, freshPeak = 0;
  const fresh = new Set(['f1', 'f2', 'f3', 'f4']);
  const results = await runner.runPool(['f1', 'f2', 'f3', 'f4', 'n1', 'n2', 'n3'], 5, async file => {
    order.push(file);
    running++; peak = Math.max(peak, running);
    if (fresh.has(file)) { freshRunning++; freshPeak = Math.max(freshPeak, freshRunning); }
    await new Promise(r => setTimeout(r, 30));
    running--;
    if (fresh.has(file)) freshRunning--;
    return { file };
  }, { fresh, maxFresh: 2 });
  assert.equal(results.length, 7);
  assert.deepEqual(order.slice(0, 2), ['f1', 'f2']);
  assert.ok(order.indexOf('n1') < order.indexOf('f3'), 'a waiting fresh file lets a normal file go first');
  assert.ok(peak <= 5 && freshPeak === 2, `peak ${peak}, fresh peak ${freshPeak}`);
  const one = [];
  await runner.runPool(['a', 'b', 'c'], 1, async file => { one.push(file); });
  assert.deepEqual(one, ['a', 'b', 'c']);
});

// ---------------------------------------------------------------- one file: the time limit

// The child that ignores SIGTERM ends by itself after 180 s, so that a run that is cut off leaves none for good.
test('time limit: the whole process group dies, even a child that ignores SIGTERM, and the leftovers are named', async () => {
  const box = fixture({
    'test/hang.test.js': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', "/* ta-grandchild-marker */ process.on('SIGTERM', () => {}); require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => process.exit(), 180000); setInterval(() => {}, 1000);", ${JSON.stringify(path.join(os.tmpdir(), 'ta-gc-pid-' + process.pid))}], { stdio: 'ignore' });
require('node:test')('hangs', () => new Promise(() => setInterval(() => {}, 1000)));
`,
  });
  const pidFile = path.join(os.tmpdir(), 'ta-gc-pid-' + process.pid);
  try {
    const result = await runner.runFile({ root: box.dir, file: 'test/hang.test.js', timeoutSec: 2, graceMs: 400, drainMs: 200 });
    assert.equal(result.status, 'timeout');
    assert.ok(result.seconds >= 1.9 && result.seconds < 15, `took ${result.seconds}`);
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(await waitDead(grandchild), 'the child that ignores SIGTERM is dead');
    assert.ok(result.leftovers.some(p => p.command.includes('ta-grandchild-marker') && p.pid === grandchild), 'the leftover list names the grandchild');
    const first = result.leftovers[0];
    assert.ok(first.pid && first.state && first.elapsed && first.command.length <= 200);
    let out = '';
    const write = s => { out += s; };
    const report = await runner.main(['--root', box.dir, '--cache-dir', box.cache, '--timeout', '2', 'test/hang.test.js'], { write, manifest: emptyManifest() });
    assert.equal(report, 1);
    assert.match(out, /TIMED OUT after 2 s: test\/hang\.test\.js/);
    assert.match(out, /pid \d+ {2}state \S+ {2}elapsed \S+ {2}.*ta-grandchild-marker/);
    if (process.platform === 'darwin') assert.match(out, /security scan/);
    assert.match(out, /re-run: node scripts\/run-tests\.js test\/hang\.test\.js/);
    assert.ok(await waitDead(Number(fs.readFileSync(pidFile, 'utf8'))));
  } finally { fs.rmSync(pidFile, { force: true }); box.cleanup(); }
});

test('a file that passes but leaves a process behind is reported and the process is killed', async () => {
  const marker = path.join(os.tmpdir(), 'ta-left-pid-' + process.pid);
  const box = fixture({
    'test/leaves.test.js': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', "require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000); // ta-left-marker", ${JSON.stringify(marker)}], { stdio: 'ignore' });
child.unref();
require('node:test')('ok', async () => { await new Promise(r => setTimeout(r, 400)); });
`,
  });
  try {
    const result = await runner.runFile({ root: box.dir, file: 'test/leaves.test.js', timeoutSec: 30, drainMs: 300 });
    assert.equal(result.status, 'passed');
    assert.ok(result.leftovers.some(p => p.command.includes('ta-left-marker')));
    assert.ok(await waitDead(Number(fs.readFileSync(marker, 'utf8'))));
  } finally { fs.rmSync(marker, { force: true }); box.cleanup(); }
});

// ---------------------------------------------------------------- a whole run

test('summary, counts, exit codes, quiet mode, failed files at the end with their command, timings file', async () => {
  const box = fixture({
    'test/a.test.js': PASS, 'test/b.test.js': FAIL, 'test/c.test.js': PASS.replace("'ok'", "'ok two'") + PASS,
    'scripts/test-x-browser.cjs': 'process.exit(0);\n', 'scripts/test-y-browser.cjs': 'process.exit(3);\n',
  });
  try {
    const res = await run(box, ['--jobs', '2', '--browser-jobs', '1']);
    assert.equal(res.code, 1);
    assert.match(res.out, /Unit tests: 3 files, 2 workers, and Browser scripts: 2 files, 1 workers, at the same time/);
    const seq = await run(box, ['--jobs', '2', '--browser-jobs', '1', '--sequential']);
    assert.equal(seq.code, 1);
    assert.match(seq.out, /Unit tests: 3 files, 2 workers =/);
    assert.match(seq.out, /Browser scripts: 2 files, 1 workers =/);
    assert.ok(seq.out.indexOf('Unit tests: 3 files') < seq.out.indexOf('Browser scripts: 2 files'));
    assert.match(seq.out, /files: 5 run, 3 passed, 2 failed, 0 skipped, 0 timed out/);
    assert.match(res.out, /files: 5 run, 3 passed, 2 failed, 0 skipped, 0 timed out/);
    assert.match(res.out, /tests: \d+ total, \d+ pass, \d+ fail/);
    assert.match(res.out, /wall time: [\d.]+ s/);
    assert.match(res.out, /slowest files:/);
    assert.match(res.out, /===== FAIL {2}test\/b\.test\.js/);
    assert.match(res.out, /boom/);
    assert.ok(res.out.slice(res.out.indexOf('FAILED:')).includes('re-run: node scripts/run-tests.js test/b.test.js'));
    assert.ok(res.out.slice(res.out.indexOf('FAILED:')).includes('scripts/test-y-browser.cjs'));
    const totals = res.out.match(/tests: (\d+) total, (\d+) pass, (\d+) fail/);
    assert.equal(Number(totals[1]), 4 + 1 + 1, 'a, b, c (two tests) and the two browser scripts');
    assert.equal(Number(totals[3]) > 0, true);
    const timings = JSON.parse(fs.readFileSync(path.join(box.cache, 'timings.json'), 'utf8'));
    assert.deepEqual(Object.keys(timings.files).sort(), ['scripts/test-x-browser.cjs', 'scripts/test-y-browser.cjs', 'test/a.test.js', 'test/b.test.js', 'test/c.test.js']);
    assert.equal(timings.files['test/b.test.js'].status, 'failed');

    const quiet = await run(box, ['--quiet', 'test/a.test.js', 'test/c.test.js']);
    assert.equal(quiet.code, 0);
    assert.match(quiet.out, /PASS +[\d.]+ s {2}test\/a\.test\.js\n/);
    assert.ok(!quiet.out.includes('=====  PASS'));

    const unitOnly = await run(box, ['--unit', '--quiet']);
    assert.ok(!unitOnly.out.includes('Browser scripts'));
    const browserOnly = await run(box, ['--browser', '--quiet']);
    assert.ok(!browserOnly.out.includes('Unit tests:'));
  } finally { box.cleanup(); }
});

test('--sequential: the two phases never overlap, no unit file runs while a browser script starts', async () => {
  const lock = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-phase-lock-'));
  const unit = name => `const fs = require('fs'); const f = ${JSON.stringify(path.join(lock, name))}; fs.writeFileSync(f, ''); require('node:test')('u', async () => { await new Promise(r => setTimeout(r, 300)); fs.rmSync(f); });\n`;
  const box = fixture({
    'test/u1.test.js': unit('u1'), 'test/u2.test.js': unit('u2'),
    'scripts/test-b1-browser.cjs': `if (require('fs').readdirSync(${JSON.stringify(lock)}).length) { console.error('a unit file is still running'); process.exit(1); }\n`,
  });
  try {
    const res = await run(box, ['--jobs', '2', '--quiet', '--sequential']);
    assert.equal(res.code, 0, res.out);
  } finally { box.cleanup(); fs.rmSync(lock, { recursive: true, force: true }); }
});

// A marker file per running unit file: a browser script that finds one knows that it runs beside a unit file.
const marking = (lock, name, ms) => `const fs = require('fs'); const f = ${JSON.stringify(path.join(lock, name))}; fs.writeFileSync(f, ''); require('node:test')('u', async () => { await new Promise(r => setTimeout(r, ${ms})); fs.rmSync(f); });\n`;

// Fixtures that prove an overlap with files instead of time windows (a loaded machine starts a process late, so a fixed
// window can be over before the other process starts). The generous bound only turns a run that never overlaps into a
// failure with a message, instead of a hang.
const HANDSHAKE_MS = 20000;
// A unit file: writes its marker, stays alive until the browser script has written `saw`, then removes its marker.
const handshakeUnit = (lock, name) => `const fs = require('fs'); const path = require('path'); const lock = ${JSON.stringify(lock)};
fs.writeFileSync(path.join(lock, ${JSON.stringify(name)}), '');
require('node:test')('u', async () => {
  const end = Date.now() + ${HANDSHAKE_MS};
  while (!fs.existsSync(path.join(lock, 'saw'))) {
    if (Date.now() > end) throw new Error('the browser script never ran beside this unit file');
    await new Promise(r => setTimeout(r, 20));
  }
  fs.rmSync(path.join(lock, ${JSON.stringify(name)}));
});\n`;
// A browser script: waits until the markers of all the named unit files exist (they are alive at that moment), then writes `saw`.
const handshakeBrowser = (lock, names) => `const fs = require('fs'); const path = require('path'); const lock = ${JSON.stringify(lock)};
(async () => {
  const end = Date.now() + ${HANDSHAKE_MS};
  while (!${JSON.stringify(names)}.every(n => fs.existsSync(path.join(lock, n)))) {
    if (Date.now() > end) { console.error('the unit files never ran beside the browser script'); process.exit(1); }
    await new Promise(r => setTimeout(r, 20));
  }
  fs.writeFileSync(path.join(lock, 'saw'), 'overlap');
})();\n`;

test('unit tests and browser scripts run at the same time by default, within the worker budget and with the slowest first', async () => {
  const lock = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-overlap-'));
  const saw = path.join(lock, 'saw');
  const box = fixture({
    // Both unit files and the browser script are alive together (2 unit workers and 1 browser worker): each waits for the others by markers.
    'test/u1.test.js': handshakeUnit(lock, 'u1'), 'test/u2.test.js': handshakeUnit(lock, 'u2'),
    'scripts/test-b1-browser.cjs': handshakeBrowser(lock, ['u1', 'u2']),
  });
  try {
    const res = await run(box, ['--jobs', '2', '--browser-jobs', '1', '--quiet']);
    assert.equal(res.code, 0, res.out);
    assert.ok(fs.existsSync(saw), 'the browser script ran while a unit file was still running');
  } finally { box.cleanup(); fs.rmSync(lock, { recursive: true, force: true }); }
});

test('runPools: each kind has its own workers, the browser scripts take over idle unit workers, the order is kept per kind', async () => {
  const items = [
    ...['u1', 'u2', 'u3', 'u4'].map(file => ({ file, kind: 'unit' })),
    ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map(file => ({ file, kind: 'browser' })),
  ];
  const started = [];
  const running = { unit: 0, browser: 0 };
  const peak = { unit: 0, browser: 0, all: 0 };
  let lateBrowserPeak = 0;
  let unitQueueEmptyAt = null;
  const results = await runner.runPools(items, { unit: 2, browser: 1 }, async file => {
    const kind = file[0] === 'u' ? 'unit' : 'browser';
    started.push(file);
    running[kind]++;
    peak[kind] = Math.max(peak[kind], running[kind]);
    peak.all = Math.max(peak.all, running.unit + running.browser);
    if (file === 'u4') unitQueueEmptyAt = started.length;
    if (kind === 'browser' && started.includes('u4')) lateBrowserPeak = Math.max(lateBrowserPeak, running.browser);
    await new Promise(r => setTimeout(r, kind === 'unit' ? 40 : 60));
    running[kind]--;
    return { file };
  });
  assert.equal(results.length, 10);
  assert.ok(peak.unit <= 2, `unit peak ${peak.unit}`);
  assert.ok(peak.all <= 3, `all peak ${peak.all}: never more than unit + browser workers`);
  assert.deepEqual(started.filter(f => f[0] === 'u'), ['u1', 'u2', 'u3', 'u4']);
  assert.deepEqual(started.filter(f => f[0] === 'b'), ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
  assert.ok(started.slice(0, 3).filter(f => f[0] === 'b').length === 1, 'a browser script starts at once, beside the two unit files');
  assert.ok(lateBrowserPeak >= 2, `after the last unit file started the browser scripts use the idle unit workers (peak ${lateBrowserPeak}, at start ${unitQueueEmptyAt})`);
  assert.ok(peak.browser <= 3);
});

test('runPools: an exclusive file never runs beside a browser script, and no browser script starts while one is waiting or running', async () => {
  const items = [
    { file: 'x1', kind: 'unit' }, { file: 'u1', kind: 'unit' }, { file: 'u2', kind: 'unit' },
    { file: 'b1', kind: 'browser' }, { file: 'b2', kind: 'browser' },
  ];
  let browserRunning = 0, exclusiveRunning = 0, clash = 0, browserStartedWhileExclusive = 0;
  const log = [];
  await runner.runPools(items, { unit: 2, browser: 2 }, async file => {
    const browser = file[0] === 'b';
    const exclusive = file === 'x1';
    if (browser) { browserRunning++; if (exclusiveRunning) browserStartedWhileExclusive++; }
    if (exclusive) { exclusiveRunning++; if (browserRunning) clash++; }
    log.push(`start ${file}`);
    await new Promise(r => setTimeout(r, exclusive ? 120 : 30));
    if (browser) browserRunning--;
    if (exclusive) exclusiveRunning--;
    log.push(`end ${file}`);
    return { file };
  }, { exclusive: new Set(['x1']) });
  assert.equal(clash, 0);
  assert.equal(browserStartedWhileExclusive, 0);
  assert.ok(log.indexOf('start b1') > log.indexOf('end x1'), log.join(', '));
  assert.ok(log.indexOf('start u1') < log.indexOf('end x1'), 'the other unit files run beside the exclusive one');
});

test('an expensive unit test and the browser scripts never run together in an overlapping run, and it starts first', async () => {
  const lock = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-exclusive-'));
  const box = fixture({
    'test/exp.test.js': marking(lock, 'x', 800), 'test/u1.test.js': PASS,
    // Looks after 300 ms, while the expensive file (800 ms) would still be running if the runner had started both together.
    'scripts/test-b1-browser.cjs': `setTimeout(() => { if (require('fs').existsSync(${JSON.stringify(path.join(lock, 'x'))})) { console.error('the expensive file is running'); process.exit(1); } }, 300);\n`,
    'scripts/test-b2-browser.cjs': `setTimeout(() => { if (require('fs').existsSync(${JSON.stringify(path.join(lock, 'x'))})) { console.error('the expensive file is running'); process.exit(1); } }, 300);\n`,
  });
  const manifest = { ...emptyManifest(), expensive: [{ file: 'test/exp.test.js', inputs: [] }] };
  try {
    const res = await run(box, ['--jobs', '2', '--browser-jobs', '2', '--quiet', '--all'], manifest);
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /files: 4 run, 4 passed/);
  } finally { box.cleanup(); fs.rmSync(lock, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- shards

test('--shard: the option needs i/n with 1 <= i <= n', () => {
  assert.deepEqual(runner.parseArgs(['--shard', '2/5']).shard, { index: 2, count: 5 });
  assert.deepEqual(runner.parseArgs(['--shard=1/1']).shard, { index: 1, count: 1 });
  assert.equal(runner.parseArgs([]).shard, null);
  for (const bad of ['0/5', '6/5', '1', 'a/b', '1/0', '2/-3', '']) assert.throws(() => runner.parseArgs(['--shard', bad]), /--shard needs <i>\/<n>/, bad);
});

test('shards: every file is in exactly one shard, the cut is the same every time and the weights are balanced', () => {
  const weights = { default: { unit: 0.5, browser: 15 }, files: { 'test/big.test.js': 90, 'test/mid-1.test.js': 30, 'test/mid-2.test.js': 30, 'test/mid-3.test.js': 25, 'scripts/test-a-browser.cjs': 60 } };
  const files = ['test/big.test.js', 'test/mid-1.test.js', 'test/mid-2.test.js', 'test/mid-3.test.js', 'scripts/test-a-browser.cjs', 'scripts/test-b-browser.cjs'];
  for (let i = 0; i < 40; i++) files.push(`test/small-${i}.test.js`);
  for (const count of [1, 2, 3, 5, 6]) {
    const cut = runner.assignShards(files, count, weights);
    assert.equal(cut.size, files.length);
    for (const file of files) assert.ok(cut.get(file) >= 1 && cut.get(file) <= count, file);
    const again = runner.assignShards(files.slice().reverse(), count, weights);
    for (const file of files) assert.equal(again.get(file), cut.get(file), 'the order of the list does not matter');
    const total = cut.totals.reduce((a, b) => a + b, 0);
    assert.ok(Math.max(...cut.totals) <= total / count + 90, `balanced: ${cut.totals.join(', ')}`);
  }
  // The heaviest file goes first and alone to shard 1: a file bigger than an even share gets a shard of its own while the others fill the rest.
  const five = runner.assignShards(files, 5, weights);
  assert.equal(five.get('test/big.test.js'), 1);
  assert.ok(five.totals.slice(1).every(t => t < five.totals[0] + 1), `the others are not heavier than the shard of the big file: ${five.totals.join(', ')}`);
  assert.ok(five.totals[0] >= 90);
  // A file with no weight counts as the default of its kind (browser scripts are heavier than unit tests).
  assert.equal(runner.assignShards(['scripts/test-q-browser.cjs', 'test/q.test.js'], 2, weights).get('scripts/test-q-browser.cjs'), 1);
});

test('shards: a run of shard 1/3, 2/3 and 3/3 runs every file once; a skipped expensive file does not move the others', async () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(x => `test/${x}.test.js`);
  const files = Object.fromEntries(names.map(name => [name, PASS]));
  files['scripts/test-x-browser.cjs'] = 'process.exit(0);\n';
  files['scripts/test-weights.json'] = JSON.stringify({ version: 1, default: { unit: 0.5, browser: 15 }, files: { 'test/a.test.js': 40, 'test/b.test.js': 25, 'test/c.test.js': 20 } });
  const box = fixture(files);
  try {
    const seen = [];
    for (const index of [1, 2, 3]) {
      const res = await run(box, ['--quiet', '--shard', `${index}/3`]);
      assert.equal(res.code, 0, res.out);
      assert.match(res.out, new RegExp(`shard ${index}/3: \\d+ unit tests and \\d+ browser scripts, weight \\d+ s of 102 s`));
      for (const m of res.out.matchAll(/^PASS +[\d.]+ s {2}(\S+)/gm)) seen.push(m[1]);
    }
    assert.deepEqual(seen.sort(), [...names, 'scripts/test-x-browser.cjs'].sort(), 'every file once');
    const dry = await run(box, ['--dry-run', '--shard', '1/3']);
    assert.match(dry.out, /shard 1\/3:/);
    assert.ok(dry.out.includes('test/a.test.js') && !dry.out.includes('test/b.test.js'), dry.out);
    // A shard with nothing in it passes.
    const empty = await run(box, ['--quiet', 'test/a.test.js', '--shard', '2/2']);
    assert.equal(empty.code, 0);
    assert.match(empty.out, /Nothing to run \(named files, shard 2\/2\)/);
  } finally { box.cleanup(); }

  // The cut is made over the skipped expensive files too, so two machines (one with the hash of the last pass, one without) cut the same way.
  const plan = (skipped) => ({ unit: names.slice(0, 5).map(file => ({ file })), browser: [], skipped: skipped.map(file => ({ file })) });
  const weights = { default: { unit: 0.5, browser: 15 }, files: { 'test/a.test.js': 40, 'test/b.test.js': 25, 'test/c.test.js': 20, 'test/f.test.js': 33 } };
  const withSkip = plan(['test/f.test.js']);
  const without = { unit: [...plan([]).unit, { file: 'test/f.test.js' }], browser: [], skipped: [] };
  runner.applyShard(withSkip, { index: 1, count: 3 }, weights);
  runner.applyShard(without, { index: 1, count: 3 }, weights);
  assert.deepEqual(withSkip.unit.map(e => e.file), without.unit.map(e => e.file).filter(f => f !== 'test/f.test.js'));
});

test('shards: the committed weights are valid, and the real unit tests split into four shards of about the same weight, without the files that have a job of their own', () => {
  const weights = runner.loadWeights(ROOT);
  assert.ok(Object.keys(weights.files).length > 100, 'scripts/test-weights.json has the weights');
  for (const [file, seconds] of Object.entries(weights.files)) assert.ok(Number.isFinite(seconds) && seconds > 0, file);
  const alone = new Set(realManifest.ownJob);
  const unit = select.testFiles(select.listFiles(ROOT)).unit.filter(f => !alone.has(f));
  const cut = runner.assignShards(unit, 4, weights);
  assert.equal(cut.size, unit.length);
  const total = cut.totals.reduce((a, b) => a + b, 0);
  const biggest = Math.max(...unit.map(f => weights.files[f] || 0));
  assert.ok(Math.max(...cut.totals) <= total / 4 + biggest, `the shards of the real tests: ${cut.totals.map(Math.round).join(', ')}`);
});

test('ownJob: the files with a job of their own are in no shard, and the Test workflow runs each by name next to the shards and the "unit (Node 24)" summary', () => {
  const files = new Set(select.listFiles(ROOT));
  assert.ok(realManifest.ownJob.length > 0);
  for (const file of realManifest.ownJob) assert.ok(files.has(file), file);
  const plan = { unit: [{ file: 'test/a.test.js' }, { file: realManifest.ownJob[0] }], browser: [], skipped: [{ file: realManifest.ownJob[0] }] };
  for (const index of [1, 2]) {
    const copy = { unit: plan.unit.slice(), browser: [], skipped: plan.skipped.slice() };
    runner.applyShard(copy, { index, count: 2 }, { default: { unit: 0.5, browser: 15 }, files: {} }, new Set(realManifest.ownJob));
    assert.ok(!copy.unit.some(e => e.file === realManifest.ownJob[0]) && copy.skipped.length === 0, `shard ${index}/2 leaves the file with its own job out`);
  }
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/test.yml'), 'utf8');
  for (const file of realManifest.ownJob) assert.ok(workflow.includes(`run-tests.js --quiet ${file}`), `${file} has a step of its own in the workflow`);
  assert.match(workflow, /name: unit \(Node 24\)\n\s+needs: \[unit, go\]\n\s+if: \$\{\{ always\(\) \}\}/, 'the summary job fails unless every job passed');
  assert.match(workflow, /SHARDS: 4\b/);
  assert.match(workflow, /shard: \[1, 2, 3, 4\]/);
  assert.match(workflow, /if: \$\{\{ always\(\) && steps\.cache\.outputs\.cache-hit != 'true' \}\}/, 'the Go cache is saved after a failed run too');
  assert.ok(realManifest.expensive.find(e => e.file === realManifest.ownJob[0]).timeout >= 1500, 'a cold Go build needs more than the 600 s of the other expensive files');
});

test('scripts/test-weights.js: weights from a CI log and from the timings file, small files left out', () => {
  const weights = require('../scripts/test-weights');
  const log = ['unit shard 1\tRun tests\t2026-12-12T15:20:48.2Z PASS   354.8 s  test/android-core-go.test.js', 'x\ty\tz PASS     0.2 s  test/a.test.js', 'x\ty\tz FAIL    12.5 s  test/b.test.js', 'noise'].join('\n');
  assert.deepEqual(weights.weightsFromLog(log), { 'test/android-core-go.test.js': 354.8, 'test/a.test.js': 0.2, 'test/b.test.js': 12.5 });
  assert.deepEqual(weights.weightsFromTimings({ files: { 'test/a.test.js': { seconds: 3 }, 'test/b.test.js': { seconds: 'x' } } }), { 'test/a.test.js': 3 });
  assert.deepEqual(weights.build({ 'test/b.test.js': 12.54, 'test/a.test.js': 0.2, 'test/c.test.js': 2 }).files, { 'test/b.test.js': 12.5, 'test/c.test.js': 2 });
});

test('file arguments run exactly those files; an unknown file is a usage error', async () => {
  const box = fixture({ 'test/a.test.js': PASS, 'test/b.test.js': FAIL, 'scripts/test-x-browser.cjs': 'process.exit(0);\n' });
  try {
    const res = await run(box, ['--quiet', 'test/a.test.js', path.join(box.dir, 'scripts/test-x-browser.cjs')]);
    assert.equal(res.code, 0);
    assert.match(res.out, /Unit tests: 1 files/);
    assert.match(res.out, /Browser scripts: 1 files/);
    assert.ok(!res.out.includes('b.test.js'));
    assert.equal((await run(box, ['test/missing.test.js'])).code, 2);
  } finally { box.cleanup(); }
});

test('browser preload: CHROME_PATH reaches chromium.launch of a browser script, through --require and not through NODE_OPTIONS', async () => {
  const fakePlaywright = "const calls = []; module.exports = { chromium: { launch: async options => { calls.push(options || {}); return { calls }; } } };\n";
  const script = `
const test = require('node:test');
const assert = require('node:assert/strict');
test('launch', async () => {
  const { chromium } = require('playwright');
  assert.equal(process.env.NODE_OPTIONS || '', '', 'NODE_OPTIONS stays clean');
  assert.equal((await chromium.launch({ headless: true })).calls[0].executablePath, process.env.CHROME_PATH);
  assert.equal((await chromium.launch({ executablePath: '/own/chrome' })).calls[1].executablePath, '/own/chrome');
  assert.equal(require('node:child_process').execFileSync(process.execPath, ['-p', "String(process.execArgv.includes('--require'))"], { encoding: 'utf8' }).trim(), 'false', 'a child of the script does not get the preload');
});
`;
  const box = fixture({ 'node_modules/playwright/index.js': fakePlaywright, 'scripts/test-x-browser.cjs': script, 'test/unit.test.js': PASS });
  const saved = process.env.CHROME_PATH;
  try {
    process.env.CHROME_PATH = '/fake/chrome';
    const withPath = await run(box, ['scripts/test-x-browser.cjs']);
    assert.equal(withPath.code, 0, withPath.out);
    delete process.env.CHROME_PATH;
    // Without CHROME_PATH the preload does nothing: the script's first assertion (executablePath equals CHROME_PATH, undefined) still holds.
    const without = await run(box, ['scripts/test-x-browser.cjs']);
    assert.equal(without.code, 0, without.out);
  } finally { if (saved === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = saved; box.cleanup(); }
});

// ---------------------------------------------------------------- the hash skip of the expensive tests

test('expensive tests: a pass records the hash, the same inputs skip, a change or --all runs, a failure records nothing', async () => {
  const box = fixture({
    'test/heavy.test.js': PASS, 'test/other.test.js': PASS, 'inputs/data.txt': 'one\n', 'inputs/deep/more.txt': 'x\n',
  });
  const manifest = emptyManifest();
  manifest.expensive = [{ file: 'test/heavy.test.js', inputs: ['inputs/**'], toolchain: [process.execPath, '--version'] }];
  try {
    let res = await run(box, ['--quiet'], manifest);
    assert.match(res.out, /files: 2 run, 2 passed/);
    const passed = JSON.parse(fs.readFileSync(path.join(box.cache, 'passed.json'), 'utf8'));
    assert.match(passed.files['test/heavy.test.js'].hash, /^[0-9a-f]{64}$/);
    assert.ok(!passed.files['test/other.test.js'], 'only the expensive files are recorded');

    res = await run(box, ['--quiet'], manifest);
    assert.match(res.out, /skipped: test\/heavy\.test\.js: inputs unchanged since it last passed \(\d{4}-\d\d-\d\dT/);
    assert.match(res.out, /files: 1 run, 1 passed, 0 failed, 1 skipped/);

    res = await run(box, ['--quiet', '--all'], manifest);
    assert.match(res.out, /files: 2 run/);
    res = await run(box, ['--quiet', 'test/heavy.test.js'], manifest);
    assert.match(res.out, /files: 1 run/, 'a file named on the command line always runs');

    fs.writeFileSync(path.join(box.dir, 'inputs/deep/more.txt'), 'changed\n');
    res = await run(box, ['--quiet'], manifest);
    assert.match(res.out, /files: 2 run/, 'a changed input invalidates the record');

    // The same inputs, a failing test file: nothing new is recorded, and the next run does not skip.
    fs.writeFileSync(path.join(box.dir, 'inputs/data.txt'), 'two\n');
    fs.writeFileSync(path.join(box.dir, 'test/heavy.test.js'), FAIL);
    const before = fs.readFileSync(path.join(box.cache, 'passed.json'), 'utf8');
    res = await run(box, ['--quiet'], manifest);
    assert.equal(res.code, 1);
    assert.equal(fs.readFileSync(path.join(box.cache, 'passed.json'), 'utf8'), before);
    res = await run(box, ['--quiet'], manifest);
    assert.match(res.out, /files: 2 run/);

    // No cache (a fresh clone, CI): everything runs.
    fs.rmSync(box.cache, { recursive: true, force: true });
    fs.writeFileSync(path.join(box.dir, 'test/heavy.test.js'), PASS);
    res = await run(box, ['--quiet'], manifest);
    assert.match(res.out, /files: 2 run/);
  } finally { box.cleanup(); }
});

test('the hash covers the toolchain identity and the named environment variables', () => {
  const box = fixture({ 'a.txt': 'x' });
  try {
    const files = ['a.txt'];
    const base = { file: 'a.txt', inputs: ['a.txt'] };
    const plain = runner.hashInputs(box.dir, base, files);
    assert.equal(plain, runner.hashInputs(box.dir, base, files));
    assert.notEqual(plain, runner.hashInputs(box.dir, { ...base, toolchain: [process.execPath, '--version'] }, files));
    assert.notEqual(plain, runner.hashInputs(box.dir, { ...base, toolchain: ['/nonexistent-ta-tool'] }, files), 'an absent toolchain is its own identity');
    const withEnv = { ...base, env: ['TA_RUN_TESTS_FIXTURE_ENV'] };
    const one = runner.hashInputs(box.dir, withEnv, files);
    process.env.TA_RUN_TESTS_FIXTURE_ENV = '1';
    try { assert.notEqual(one, runner.hashInputs(box.dir, withEnv, files)); } finally { delete process.env.TA_RUN_TESTS_FIXTURE_ENV; }
  } finally { box.cleanup(); }
});

// ---------------------------------------------------------------- Ctrl+C

test('Ctrl+C (SIGINT) stops every child and exits with 130', async () => {
  const marker = path.join(os.tmpdir(), 'ta-int-pid-' + process.pid);
  const box = fixture({
    'test/sleep.test.js': `
require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid));
require('node:test')('sleeps', () => new Promise(() => setInterval(() => {}, 1000)));
`,
  });
  try {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/run-tests.js'), '--root', box.dir, '--cache-dir', box.cache, 'test/sleep.test.js'], { stdio: 'ignore' });
    const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
    for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise(r => setTimeout(r, 100));
    const sleeper = Number(fs.readFileSync(marker, 'utf8'));
    assert.ok(alive(sleeper));
    child.kill('SIGINT');
    const { code } = await exited;
    assert.equal(code, 130);
    assert.ok(await waitDead(sleeper));
  } finally { fs.rmSync(marker, { force: true }); box.cleanup(); }
});

// A runner that is killed outright (SIGKILL: no clean-up of its own) or loses its terminal (SIGHUP) leaves no test process behind: the watchdog
// preload (scripts/test-watchdog.cjs) ends the group of a runner that is gone ("Runner gone" in docs/design/page-bundles-and-tests.md).
for (const signal of ['SIGKILL', 'SIGHUP']) {
  test(`a runner ended by ${signal} leaves no test process behind`, async () => {
    const marker = path.join(os.tmpdir(), `ta-gone-pid-${signal}-${process.pid}`);
    const box = fixture({
      'test/sleep.test.js': `
require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid));
require('node:test')('sleeps', () => new Promise(() => setInterval(() => {}, 1000)));
`,
    });
    try {
      const child = spawn(process.execPath, [path.join(ROOT, 'scripts/run-tests.js'), '--root', box.dir, '--cache-dir', box.cache, 'test/sleep.test.js'],
        { stdio: 'ignore', env: { ...process.env, TMPDIR: box.dir } }); // a runner killed outright leaves its temporary folders: inside the box
      const exited = new Promise(resolve => child.on('exit', () => resolve()));
      for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise(r => setTimeout(r, 100));
      const sleeper = Number(fs.readFileSync(marker, 'utf8'));
      assert.ok(alive(sleeper));
      child.kill(signal);
      await exited;
      assert.ok(await waitDead(sleeper), 'the test process is gone');
    } finally { fs.rmSync(marker, { force: true }); box.cleanup(); }
  });
}

// ---------------------------------------------------------------- globs and the selection

test('globs: *, ** (with and without a slash), ? and {a,b}', () => {
  const m = select.matchesGlob;
  assert.ok(m('scripts/h5-shell/Attention.jsx', 'scripts/h5-shell/Attention*.jsx'));
  assert.ok(m('scripts/h5-shell/AttentionCalendar.jsx', 'scripts/h5-shell/Attention*.jsx'));
  assert.ok(!m('scripts/h5-shell/sub/Attention.jsx', 'scripts/h5-shell/Attention*.jsx'), '* stops at a slash');
  assert.ok(m('apps/macos/a/b.swift', 'apps/macos/**'));
  assert.ok(m('apps/macos/b.swift', 'apps/**/b.swift'));
  assert.ok(m('apps/x/y/b.swift', 'apps/**/b.swift'));
  assert.ok(!m('apps/macos', 'apps/macos/**'));
  assert.ok(m('a1.js', 'a?.js') && !m('a12.js', 'a?.js'));
  assert.ok(m('x.mjs', 'x.{js,mjs}') && !m('x.cjs', 'x.{js,mjs}'));
  assert.ok(m('a.b', 'a.b') && !m('axb', 'a.b'), 'a dot is a dot');
});

function selectionFixture() {
  const files = {
    'test/uses-lib.test.js': "const { a } = require('../lib/a');\n",
    'test/uses-deep.test.js': "const { b } = require('../lib/b.js');\n",
    'test/reads-source.test.js': "const text = require('fs').readFileSync('services/reader.js', 'utf8');\n",
    'test/reads-base.test.js': "fs.readFileSync(path.join(ROOT, 'public', 'js', 'loader.js'))\n",
    'test/other.test.js': "require('../lib/unrelated');\n",
    'test/names-doc.test.js': "readFileSync('docs/design/notes.md')\n",
    'test/mentions-longer.test.js': "const x = 'myloader.js';\n",
    'lib/a.js': "module.exports = { a: require('./b').b };\n",
    'lib/b.js': 'module.exports = { b: 1 };\n',
    'lib/unrelated.js': '', 'services/reader.js': '', 'public/js/loader.js': '',
    'lib/orphan.js': '', 'public/orphan.js': '', 'docs/design/notes.md': '', 'docs/design/lonely.md': '', '.github/workflows/test.yml': '',
    'scripts/h5-shell/Attention.jsx': '', 'scripts/h5-shell/AttentionCalendar.jsx': '', 'scripts/h5-shell/Learn.jsx': '', 'scripts/h5-shell/App.jsx': '',
    'scripts/test-h5-attention-browser.cjs': '', 'scripts/test-h5-attention-calendar-browser.cjs': '', 'scripts/test-h5-learn-browser.cjs': '',
    'scripts/test-session-redirect-browser.cjs': '',
    'package.json': '{}', 'server.js': '',
  };
  const manifest = {
    ...emptyManifest(),
    shellWide: ['scripts/h5-shell/App.jsx'],
    areas: [
      { name: 'attention', sources: ['scripts/h5-shell/Attention*.jsx'], tests: ['scripts/test-h5-attention-*browser.cjs'] },
      { name: 'learn', sources: ['scripts/h5-shell/Learn*.jsx'], tests: ['scripts/test-h5-learn-browser.cjs'] },
    ],
    expensive: [{ file: 'test/other.test.js', inputs: ['lib/heavy-input.js'] }],
  };
  return { files, manifest, list: Object.keys(files).sort(), readText: f => files[f] || '' };
}

function pick(changed) {
  const f = selectionFixture();
  const s = select.selectChanged({ files: f.list, changed, manifest: f.manifest, readText: f.readText });
  return { unit: [...s.unit.keys()].sort(), browser: [...s.browser.keys()].sort(), full: s.full, notes: s.notes, s };
}

test('selection: a changed test file selects itself', () => {
  const r = pick(['test/other.test.js', 'scripts/test-session-redirect-browser.cjs', 'test/deleted.test.js']);
  assert.deepEqual(r.unit, ['test/other.test.js']);
  assert.deepEqual(r.browser, ['scripts/test-session-redirect-browser.cjs']);
});

test('selection: a source file selects the unit tests that reach it through require, transitively', () => {
  const r = pick(['lib/b.js']);
  assert.deepEqual(r.unit, ['test/uses-deep.test.js', 'test/uses-lib.test.js']);
  assert.match(r.s.unit.get('test/uses-lib.test.js')[0], /requires lib\/b\.js/);
  assert.deepEqual(pick(['lib/a.js']).unit, ['test/uses-lib.test.js']);
});

test('selection: tests that name the file by path or base name, but not as the tail of a longer name', () => {
  assert.deepEqual(pick(['services/reader.js']).unit, ['test/reads-source.test.js']);
  assert.deepEqual(pick(['public/js/loader.js']).unit, ['test/reads-base.test.js'], 'myloader.js does not name loader.js');
});

test('selection: the tests of the Chrome extension are selected by the file they test, and a changed one selects itself', () => {
  const T = 'extensions/chrome/test/';
  const files = ['extensions/chrome/keys.js', 'extensions/chrome/page.js', 'extensions/chrome/orphan.js', `${T}keys.test.cjs`, `${T}page.test.cjs`, `${T}input-real.test.cjs`];
  const manifest = {
    ...emptyManifest(),
    extensionTests: [
      { name: 'keys', sources: ['extensions/chrome/keys.js'], tests: [`${T}keys.test.cjs`, `${T}input-real.test.cjs`] },
      { name: 'page', sources: ['extensions/chrome/page.js'], tests: [`${T}page.test.cjs`] },
    ],
  };
  const pickExt = changed => select.selectChanged({ files, changed, manifest, readText: () => '' });
  const keys = pickExt(['extensions/chrome/keys.js']);
  assert.deepEqual([...keys.unit.keys()].sort(), [`${T}input-real.test.cjs`, `${T}keys.test.cjs`]);
  assert.equal(keys.full.unit, null, 'no FULL RUN for a file the manifest names');
  assert.match(keys.unit.get(`${T}keys.test.cjs`)[0], /extension tests keys: extensions\/chrome\/keys\.js/);
  assert.deepEqual([...pickExt([`${T}page.test.cjs`]).unit.keys()], [`${T}page.test.cjs`]);
  assert.deepEqual([...pickExt([`${T}gone.test.cjs`]).unit.keys()], [], 'a deleted test selects nothing');
  assert.notEqual(pickExt(['extensions/chrome/orphan.js']).full.unit, null, 'a source that no test reaches is still a FULL RUN');
  const dead = select.checkAreaCoverage({ files, manifest: { ...manifest, extensionTests: [{ name: 'x', sources: ['extensions/chrome/nothing.js'], tests: [`${T}nothing.test.cjs`] }] } });
  assert.deepEqual(dead.deadGlobs, ['x extension tests: extensions/chrome/test/nothing.test.cjs', 'x extension sources: extensions/chrome/nothing.js']);
});

test('selection: a test that reads whole folders of sources is selected by any of them, and covers none', () => {
  const files = ['public/js/a.js', 'public/js/h5-shell.js', 'test/scan.test.js', 'test/other.test.js'];
  const manifest = { ...emptyManifest(), sourceScans: [{ test: 'test/scan.test.js', sources: ['public/js/*.js'] }] };
  const read = file => (file === 'test/other.test.js' ? "read('public/js/a.js')" : '');
  const one = select.selectChanged({ files, changed: ['public/js/a.js'], manifest, readText: read });
  assert.deepEqual([...one.unit.keys()].sort(), ['test/other.test.js', 'test/scan.test.js']);
  assert.match(one.unit.get('test/scan.test.js')[0], /reads every source of the page/);
  assert.notEqual(select.selectChanged({ files, changed: ['public/js/a.js'], manifest, readText: () => '' }).full.unit, null, 'a source that nothing else reaches is still a FULL RUN');
  const dead = select.checkAreaCoverage({ files, manifest: { ...manifest, sourceScans: [{ test: 'test/gone.test.js', sources: ['lib/*.js'] }] } });
  assert.deepEqual(dead.deadGlobs, ['source scan test: test/gone.test.js', 'source scan sources: lib/*.js']);
});

test('selection: a shared load selects every unit test that mentions the group, also one that computes the file name', () => {
  const files = ['public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'test/computed.test.js', 'test/listed.test.js', 'test/other.test.js'];
  // As in the real manifest the dictionaries are shell-wide, so the change is covered and is no full run.
  const manifest = { ...emptyManifest(), shellWide: ['public/js/i18n-zh-*.js'], sharedLoads: [{ name: 'dictionaries', sources: ['public/js/i18n-zh-*.js'], mention: 'i18n-zh-' }] };
  const read = file => ({
    'test/computed.test.js': "require(`../public/js/i18n-zh-${name}.js`)",
    'test/listed.test.js': "['i18n-zh-server.js']",
  })[file] || '';
  const picked = select.selectChanged({ files, changed: ['public/js/i18n-zh-ui.js'], manifest, readText: read });
  assert.deepEqual([...picked.unit.keys()].sort(), ['test/computed.test.js', 'test/listed.test.js']);
  assert.match(picked.unit.get('test/computed.test.js')[0], /loads the dictionaries: public\/js\/i18n-zh-ui\.js/);
  const dead = select.checkAreaCoverage({ files, manifest: { ...manifest, sharedLoads: [{ name: 'x', sources: ['nowhere/*.js'], mention: 'x' }] } });
  assert.ok(dead.deadGlobs.includes('x shared sources: nowhere/*.js'));
});

test('selection: each Chinese dictionary of the real tree selects the unit tests that load the dictionaries', () => {
  const files = select.listFiles(ROOT);
  const readText = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const name of ['ui', 'server', 'extra']) {
    const picked = select.selectChanged({ files, changed: [`public/js/i18n-zh-${name}.js`], manifest: realManifest, readText });
    for (const test of ['test/h5-own-words.test.js', 'test/h5-usage-names.test.js', 'test/i18n.test.js']) assert.ok(picked.unit.has(test), `${name}: ${test}`);
  }
});

test('selection: an area selects its browser scripts, shell-wide selects all of them', () => {
  const a = pick(['scripts/h5-shell/Attention.jsx']);
  assert.deepEqual(a.browser, ['scripts/test-h5-attention-browser.cjs', 'scripts/test-h5-attention-calendar-browser.cjs']);
  assert.match(a.s.browser.get('scripts/test-h5-attention-browser.cjs')[0], /area attention/);
  assert.equal(a.full.browser, null);
  const w = pick(['scripts/h5-shell/App.jsx']);
  assert.equal(w.browser.length, 4);
  assert.match(w.s.browser.get('scripts/test-h5-learn-browser.cjs')[0], /shell-wide/);
});

test('selection: documentation selects only the tests that name it; an unknown source file is a full run of the kind it can affect', () => {
  assert.deepEqual(pick(['docs/design/notes.md']).unit, ['test/names-doc.test.js']);
  const lonely = pick(['docs/design/lonely.md']);
  assert.deepEqual([lonely.unit, lonely.browser, lonely.full.unit, lonely.full.browser], [[], [], null, null]);

  const lib = pick(['lib/orphan.js']);
  assert.match(lib.full.unit, /lib\/orphan\.js: no test reaches it and no area covers it/);
  assert.equal(lib.full.browser, null);
  assert.equal(lib.unit.length, 7);
  const page = pick(['public/orphan.js']);
  assert.ok(page.full.unit && page.full.browser, 'a file of the page sources can affect both');
  assert.equal(page.browser.length, 4);
});

test('selection: package.json, the server, the runner and its manifest select a full run; ignored files select nothing', () => {
  for (const file of ['package.json', 'server.js', 'scripts/run-tests.js', 'scripts/test-manifest.js', 'db/schema.sql', 'package-lock.json']) {
    const r = pick([file]);
    assert.match(r.full.unit, new RegExp(file.replace(/\./g, '\\.')), file);
    assert.ok(r.full.browser, file);
  }
  const ignored = pick(['.github/workflows/test.yml']);
  assert.deepEqual([ignored.unit, ignored.browser, ignored.full.unit], [[], [], null]);
  assert.match(ignored.notes[0], /ignored by the manifest/);
});

test('selection: the changed files of a git work tree are the committed, staged, unstaged and untracked ones', () => {
  const box = fixture({ 'a.txt': '1', 'b.txt': '1', 'c.txt': '1', 'd.txt': '1' });
  const git = (...args) => { const r = spawnSync('git', args, { cwd: box.dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  try {
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'work');
    fs.writeFileSync(path.join(box.dir, 'a.txt'), '2');
    git('commit', '-qam', 'committed');
    fs.writeFileSync(path.join(box.dir, 'b.txt'), '2');
    git('add', 'b.txt');
    fs.writeFileSync(path.join(box.dir, 'c.txt'), '2');
    fs.writeFileSync(path.join(box.dir, 'new.txt'), '2');
    fs.rmSync(path.join(box.dir, 'd.txt'));
    assert.deepEqual(select.changedFiles(box.dir, 'main'), ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'new.txt']);
    assert.throws(() => select.changedFiles(box.dir, 'no-such-ref'), /failed/);
  } finally { box.cleanup(); }
});

test('selection: --dry-run prints the selection and its reasons and runs nothing', async () => {
  const box = fixture({ 'test/a.test.js': "readFileSync('lib/x.js')\n", 'lib/x.js': '', 'test/b.test.js': FAIL });
  try {
    const res = await run(box, ['--dry-run', '--changed-files', 'lib/x.js']);
    assert.equal(res.code, 0);
    assert.match(res.out, /Dry run/);
    assert.match(res.out, /Changed files \(1\): lib\/x\.js/);
    assert.match(res.out, /test\/a\.test\.js {2}<- names lib\/x\.js/);
    assert.ok(!res.out.includes('b.test.js'));
    assert.ok(!fs.existsSync(path.join(box.cache, 'timings.json')), 'nothing ran');
  } finally { box.cleanup(); }
});

test('selection: expensive tests follow their hash in the changed run', async () => {
  const box = fixture({ 'test/heavy.test.js': PASS, 'in/a.txt': '1', 'test/z.test.js': PASS });
  const manifest = emptyManifest();
  manifest.expensive = [{ file: 'test/heavy.test.js', inputs: ['in/**'] }];
  try {
    let res = await run(box, ['--dry-run', '--changed-files', 'unknown/none.md'], manifest);
    assert.match(res.out, /test\/heavy\.test\.js {2}<- its inputs differ from the last passing run/);
    await run(box, ['--quiet', 'test/heavy.test.js'], manifest);
    res = await run(box, ['--dry-run', '--changed-files', 'in/a.txt'], manifest);
    assert.match(res.out, /skipped: test\/heavy\.test\.js: inputs unchanged/);
  } finally { box.cleanup(); }
});

// ---------------------------------------------------------------- load records: what a browser script loaded decides what a bundle source selects

const bundleManifest = (extra = {}) => ({
  ...emptyManifest(),
  bundle: { outputs: ['public/js/h5-shell.js', 'public/js/chunks/**'], urlRoot: 'public', freshTest: 'test/page-bundles-fresh.test.js' },
  shellWide: ['public/css/h5.css'],
  areas: [{ name: 'switcher', sources: ['scripts/h5-shell/Switcher.jsx'], tests: ['scripts/test-h5-attention-browser.cjs'] }],
  ...extra,
});
const SHELL = 'scripts/h5-shell/Shell.jsx';
const LEARN = 'scripts/h5-shell/Learn.jsx';
const SWITCHER = 'scripts/h5-shell/Switcher.jsx';
const recordsFixture = () => ({
  'scripts/test-h5-learn-browser.cjs': { at: 'x', sources: [LEARN, SHELL, SWITCHER].sort() },
  'scripts/test-h5-attention-browser.cjs': { at: 'x', sources: [SHELL] },
  'scripts/test-h5-other-browser.cjs': { at: 'x', sources: [SHELL, 'scripts/h5-shell/Gone.jsx'] },
});
function pickWithLoads(changed, { loads, manifest = bundleManifest() } = {}) {
  const names = [
    'test/page-bundles-fresh.test.js', 'test/names-switcher.test.js', 'scripts/test-h5-learn-browser.cjs', 'scripts/test-h5-attention-browser.cjs',
    'scripts/test-h5-other-browser.cjs', 'scripts/test-h5-fresh-browser.cjs',
    SHELL, LEARN, SWITCHER, 'public/js/h5-shell.js', 'public/js/chunks/chunk-A.js', 'public/css/h5.css', 'lib/orphan.js',
  ];
  const texts = { 'test/names-switcher.test.js': "readFileSync('scripts/h5-shell/Switcher.jsx')\n" };
  const loadsInput = loads === undefined ? { sources: new Set([SHELL, LEARN, SWITCHER]), records: recordsFixture() } : loads;
  const s = select.selectChanged({ files: names.slice().sort(), changed, manifest, readText: f => texts[f] || '', loads: loadsInput });
  return { unit: [...s.unit.keys()].sort(), browser: [...s.browser.keys()].sort(), full: s.full, s };
}

test('load records: a lazy-screen source selects the scripts that loaded it and the scripts without a record, not its area', () => {
  const r = pickWithLoads([LEARN]);
  assert.deepEqual(r.browser, ['scripts/test-h5-fresh-browser.cjs', 'scripts/test-h5-learn-browser.cjs']);
  assert.match(r.s.browser.get('scripts/test-h5-learn-browser.cjs')[0], /loaded scripts\/h5-shell\/Learn\.jsx in its last passing run/);
  assert.match(r.s.browser.get('scripts/test-h5-fresh-browser.cjs')[0], /no load record yet/);
  assert.deepEqual(r.s.loadStats, { withRecord: 3, withoutRecord: 1 });
  assert.deepEqual([r.full.unit, r.full.browser], [null, null], 'a bundle source is covered');
  assert.ok(r.unit.includes('test/page-bundles-fresh.test.js'), 'the freshness test goes with a bundle source');
  // The area of the Switcher names the attention script, which never loaded it: the records replace the area for a bundle source.
  const sw = pickWithLoads([SWITCHER]);
  assert.deepEqual(sw.browser, ['scripts/test-h5-fresh-browser.cjs', 'scripts/test-h5-learn-browser.cjs']);
  assert.deepEqual(sw.unit, ['test/names-switcher.test.js', 'test/page-bundles-fresh.test.js'], 'the names rule still selects unit tests');
});

test('load records: a first-screen source selects every script that has it in its record, plus the scripts without a record', () => {
  const r = pickWithLoads([SHELL]);
  assert.deepEqual(r.browser, ['scripts/test-h5-attention-browser.cjs', 'scripts/test-h5-fresh-browser.cjs', 'scripts/test-h5-learn-browser.cjs', 'scripts/test-h5-other-browser.cjs']);
});

test('load records: a deleted source that only the records know still selects its scripts', () => {
  const r = pickWithLoads(['scripts/h5-shell/Gone.jsx']);
  assert.deepEqual(r.browser, ['scripts/test-h5-fresh-browser.cjs', 'scripts/test-h5-other-browser.cjs']);
  assert.deepEqual([r.full.unit, r.full.browser], [null, null]);
  assert.deepEqual(r.unit, ['test/page-bundles-fresh.test.js']);
});

test('load records: a build output alone selects no browser script but the freshness test; other page files keep areas and shell-wide', () => {
  const out = pickWithLoads(['public/js/h5-shell.js', 'public/js/chunks/chunk-A.js', 'public/js/chunks/chunk-GONE.js']);
  assert.deepEqual([out.browser, out.unit, out.full.unit, out.full.browser], [[], ['test/page-bundles-fresh.test.js'], null, null]);
  assert.match(out.s.unit.get('test/page-bundles-fresh.test.js')[0], /build output/);
  const css = pickWithLoads(['public/css/h5.css']);
  assert.equal(css.browser.length, 4, 'a file of the page that is not a bundle source stays shell-wide');
  assert.match(css.s.browser.get('scripts/test-h5-learn-browser.cjs')[0], /shell-wide/);
  assert.ok(!css.unit.includes('test/page-bundles-fresh.test.js'));
  const orphan = pickWithLoads(['lib/orphan.js']);
  assert.ok(orphan.full.unit, 'an unknown file is a full run as before');
});

test('load records: without records (null) every build output is shell-wide and a source follows its area', () => {
  const out = pickWithLoads(['public/js/chunks/chunk-A.js'], { loads: null });
  assert.equal(out.browser.length, 4);
  assert.match(out.s.browser.get('scripts/test-h5-learn-browser.cjs')[0], /shell-wide: public\/js\/chunks\/chunk-A\.js/);
  assert.deepEqual([out.full.unit, out.full.browser], [null, null]);
  const sw = pickWithLoads([SWITCHER], { loads: null });
  assert.deepEqual(sw.browser, ['scripts/test-h5-attention-browser.cjs'], 'the area applies again');
  assert.equal(sw.s.loadStats, undefined);
});

// A fixture with five browser scripts, each writing the file the preload would write (TA_TEST_LOADS_FILE), and a fake in-memory build.
const loadsScript = (paths, exit = 0) => `require('fs').writeFileSync(process.env.TA_TEST_LOADS_FILE, JSON.stringify({ paths: ${JSON.stringify(paths)}, contexts: 1 })); process.exit(${exit});\n`;
function recordsBox(extra = {}) {
  return fixture({
    'scripts/test-a-browser.cjs': loadsScript(['/js/h5-shell.js', '/js/chunks/c1.js', '/api/x']),
    'scripts/test-b-browser.cjs': loadsScript(['/js/h5-shell.js'], 1),
    'scripts/test-c-browser.cjs': loadsScript(['/js/chunks/old.js']),
    'scripts/test-d-browser.cjs': loadsScript(['/api/x', '/css/h5.css']),
    'scripts/test-e-browser.cjs': 'process.exit(0);\n',
    'scripts/h5-shell/entry.jsx': '', 'scripts/h5-shell/Learn.jsx': '', 'public/js/h5-shell.js': 'entry', 'public/js/chunks/c1.js': 'chunk',
    ...extra,
  });
}
const fakeBundles = (files) => async () => ({
  metafile: { outputs: {
    'public/js/h5-shell.js': { inputs: { 'scripts/h5-shell/entry.jsx': {}, 'node_modules/react/index.js': {} } },
    'public/js/chunks/c1.js': { inputs: { 'scripts/h5-shell/Learn.jsx': {}, 'node_modules/@mui/x/index.js': {} } },
  } },
  files,
});
async function runWith(box, args, { manifest = bundleManifest({ areas: [] }), bundles = fakeBundles(null) } = {}) {
  let out = '';
  const code = await runner.main(['--root', box.dir, '--cache-dir', box.cache, ...args], { write: s => { out += s; }, manifest, buildBundlesFor: bundles });
  return { code, out };
}
const readLoads = box => JSON.parse(fs.readFileSync(path.join(box.cache, 'loads.json'), 'utf8')).files;

test('load records: a pass writes the sources of the outputs it loaded; a failure, a stale output path or no file removes the record; no bundle gives an empty one', async () => {
  const box = recordsBox();
  try {
    fs.mkdirSync(box.cache, { recursive: true });
    const old = { at: 'old', sources: ['scripts/h5-shell/Old.jsx'] };
    fs.writeFileSync(path.join(box.cache, 'loads.json'), JSON.stringify({ version: 1, files: { 'scripts/test-b-browser.cjs': old, 'scripts/test-c-browser.cjs': old, 'scripts/test-e-browser.cjs': old } }));
    const res = await runWith(box, ['--quiet', '--browser']);
    assert.equal(res.code, 1, 'b fails');
    const records = readLoads(box);
    assert.deepEqual(Object.keys(records).sort(), ['scripts/test-a-browser.cjs', 'scripts/test-d-browser.cjs']);
    assert.deepEqual(records['scripts/test-a-browser.cjs'].sources, ['scripts/h5-shell/Learn.jsx', 'scripts/h5-shell/entry.jsx'], 'sorted, no node_modules');
    assert.match(records['scripts/test-a-browser.cjs'].at, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(records['scripts/test-d-browser.cjs'].sources, [], 'a script that loaded no bundle output has an empty record');
    assert.ok(!records['scripts/test-b-browser.cjs'] && !records['scripts/test-c-browser.cjs'] && !records['scripts/test-e-browser.cjs']);
  } finally { box.cleanup(); }
});

test('load records: bundles on disk that are not the in-memory build give no record; --no-loads and a failing build leave the records alone', async () => {
  const box = recordsBox();
  try {
    const stale = await runWith(box, ['--quiet', 'scripts/test-a-browser.cjs', 'scripts/test-d-browser.cjs'], { bundles: fakeBundles(new Map([['public/js/h5-shell.js', Buffer.from('entry')], ['public/js/chunks/c1.js', Buffer.from('NEWER')]])) });
    assert.equal(stale.code, 0, stale.out);
    assert.deepEqual(Object.keys(readLoads(box)), ['scripts/test-d-browser.cjs'], 'a is stale (c1.js differs from the build), d loaded no bundle');
    const fine = await runWith(box, ['--quiet', 'scripts/test-a-browser.cjs'], { bundles: fakeBundles(new Map([['public/js/h5-shell.js', Buffer.from('entry')], ['public/js/chunks/c1.js', Buffer.from('chunk')]])) });
    assert.equal(fine.code, 0, fine.out);
    assert.ok(readLoads(box)['scripts/test-a-browser.cjs']);
    const before = fs.readFileSync(path.join(box.cache, 'loads.json'), 'utf8');
    assert.equal((await runWith(box, ['--quiet', '--no-loads', 'scripts/test-a-browser.cjs'])).code, 1, 'with --no-loads TA_TEST_LOADS_FILE is not set, so the fake script cannot write its file');
    assert.equal(fs.readFileSync(path.join(box.cache, 'loads.json'), 'utf8'), before);
    const broken = await runWith(box, ['--quiet', 'scripts/test-e-browser.cjs'], { bundles: async () => { throw new Error('esbuild exploded'); } });
    assert.equal(broken.code, 0, broken.out);
    assert.equal(fs.readFileSync(path.join(box.cache, 'loads.json'), 'utf8'), before, 'the records of a run without a build are not touched');
  } finally { box.cleanup(); }
});

test('--changed-list replays a list of changed files, and the output tells which mode the selection used', async () => {
  const box = recordsBox({ 'changed.txt': 'scripts/h5-shell/Learn.jsx\npublic/js/h5-shell.js\n\n  public/js/chunks/c1.js  \n' });
  try {
    const manifest = bundleManifest({ areas: [] });
    assert.deepEqual(runner.parseArgs(['--changed-list', path.join(box.dir, 'changed.txt')], {}).changedFiles, ['scripts/h5-shell/Learn.jsx', 'public/js/h5-shell.js', 'public/js/chunks/c1.js']);
    assert.equal(runner.parseArgs(['--changed-list', path.join(box.dir, 'changed.txt')], {}).changed, true);
    assert.throws(() => runner.parseArgs(['--changed-list', path.join(box.dir, 'missing.txt')], {}), /cannot read/);
    fs.mkdirSync(box.cache, { recursive: true });
    fs.writeFileSync(path.join(box.cache, 'loads.json'), JSON.stringify({ version: 1, files: {
      'scripts/test-a-browser.cjs': { at: 'x', sources: ['scripts/h5-shell/Learn.jsx'] },
      'scripts/test-b-browser.cjs': { at: 'x', sources: ['scripts/h5-shell/entry.jsx'] },
      'scripts/test-c-browser.cjs': { at: 'x', sources: [] },
    } }));
    let res = await runWith(box, ['--dry-run', '--changed-list', path.join(box.dir, 'changed.txt')], { manifest });
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /Changed files \(3\)/);
    assert.match(res.out, /note: load records are used: .*3 browser scripts have a record, 2 have none/);
    assert.match(res.out, /Browser scripts selected: 3\n/);
    assert.match(res.out, /scripts\/test-a-browser\.cjs {2}<- loaded scripts\/h5-shell\/Learn\.jsx in its last passing run/);
    assert.match(res.out, /scripts\/test-d-browser\.cjs {2}<- no load record yet/);
    assert.ok(!res.out.includes('test-b-browser.cjs  <-') && !res.out.includes('test-c-browser.cjs  <-'));

    res = await runWith(box, ['--dry-run', '--no-loads', '--changed-list', path.join(box.dir, 'changed.txt')], { manifest });
    assert.match(res.out, /note: conservative mode: --no-loads was given; every build output selects every browser script/);
    assert.match(res.out, /Browser scripts selected: 5\n/);
    res = await runWith(box, ['--dry-run', '--changed-list', path.join(box.dir, 'changed.txt')], { manifest, bundles: async () => { throw new Error('esbuild exploded\nmore'); } });
    assert.match(res.out, /note: conservative mode: the bundles could not be built \(esbuild exploded\)/);
    assert.match(res.out, /Browser scripts selected: 5\n/);
  } finally { box.cleanup(); }
});

// ---------------------------------------------------------------- the browser preload records the requests

test('browser preload: TA_TEST_LOADS_FILE gets the pathnames of every request of every context, with and without CHROME_PATH, also after process.exit', () => {
  const stub = `
const requests = (urls) => urls.map(u => ({ url: () => u }));
const make = () => { const handlers = []; return { on: (name, fn) => { if (name === 'request') handlers.push(fn); }, emit: url => handlers.forEach(fn => fn({ url: () => url })), page() { return { context: () => this }; } }; };
const launches = [];
module.exports = { chromium: {
  launch: async options => { launches.push(options || {}); const browser = { newContext: async () => make(), newPage: async () => make().page() }; browser.launches = launches; return browser; },
  launchPersistentContext: async () => make(),
} };
`;
  const script = `
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const one = await browser.newContext();
  one.emit('http://127.0.0.1:1/js/h5-shell.js?v=3');
  one.emit('http://127.0.0.1:1/js/chunks/chunk-A.js');
  const page = await browser.newPage();
  page.context().emit('http://127.0.0.1:1/api/tasks');
  const persistent = await chromium.launchPersistentContext('/nowhere');
  persistent.emit('http://127.0.0.1:1/js/chunks/chunk-B.js');
  persistent.emit('not a url');
  require('fs').writeFileSync(process.env.TEST_REPORT, JSON.stringify(browser.launches));
  if (process.env.TEST_EXIT) process.exit(0);
})();
`;
  const box = fixture({ 'node_modules/playwright/index.js': stub, 'script.cjs': script });
  const preload = path.join(ROOT, 'scripts', 'test-browser-preload.cjs');
  const runChild = env => {
    const loads = path.join(box.dir, 'loads-' + Math.random().toString(36).slice(2) + '.json');
    const report = path.join(box.dir, 'report.json');
    const baseEnv = { ...process.env, TA_TEST_LOADS_FILE: '', CHROME_PATH: '' };
    delete baseEnv.TA_TEST_LOADS_FILE; delete baseEnv.CHROME_PATH;
    const result = spawnSync(process.execPath, ['--require', preload, 'script.cjs'], { cwd: box.dir, encoding: 'utf8', env: { ...baseEnv, TEST_REPORT: report, ...env(loads) } });
    assert.equal(result.status, 0, result.stderr);
    return { loads, launches: JSON.parse(fs.readFileSync(report, 'utf8')) };
  };
  try {
    const expected = ['/api/tasks', '/js/chunks/chunk-A.js', '/js/chunks/chunk-B.js', '/js/h5-shell.js'];
    for (const exit of ['', '1']) {
      const plain = runChild(loads => ({ TA_TEST_LOADS_FILE: loads, TEST_EXIT: exit }));
      const data = JSON.parse(fs.readFileSync(plain.loads, 'utf8'));
      assert.deepEqual(data.paths, expected);
      assert.equal(data.contexts, 3);
      assert.equal(plain.launches[0].executablePath, undefined, 'without CHROME_PATH the launch is left alone');
      const both = runChild(loads => ({ TA_TEST_LOADS_FILE: loads, CHROME_PATH: '/fake/chrome', TEST_EXIT: exit }));
      assert.deepEqual(JSON.parse(fs.readFileSync(both.loads, 'utf8')).paths, expected);
      assert.equal(both.launches[0].executablePath, '/fake/chrome');
      const chromeOnly = runChild(() => ({ CHROME_PATH: '/fake/chrome', TEST_EXIT: exit }));
      assert.equal(chromeOnly.launches[0].executablePath, '/fake/chrome');
      assert.ok(!fs.existsSync(chromeOnly.loads), 'no file without TA_TEST_LOADS_FILE');
    }
    // A process that never starts a browser writes no file (the runner makes no record of it, and `node --test`'s parent must not overwrite its child's).
    const idle = path.join(box.dir, 'idle.json');
    fs.writeFileSync(path.join(box.dir, 'idle.cjs'), "require('playwright');\n");
    const r = spawnSync(process.execPath, ['--require', preload, 'idle.cjs'], { cwd: box.dir, encoding: 'utf8', env: { ...process.env, TA_TEST_LOADS_FILE: idle } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(idle));
    assert.equal(runner.readLoadsFile(idle), null);
  } finally { box.cleanup(); }
});

test('browser preload: a browser script\'s contexts get reduced motion unless they or the script decide it', () => {
  const stub = `
const seen = [];
module.exports = { seen, chromium: {
  launch: async () => ({ newContext: async options => { seen.push(['context', options]); return {}; }, newPage: async options => { seen.push(['page', options]); return {}; } }),
  launchPersistentContext: async (dir, options) => { seen.push(['persistent', options]); return {}; },
} };
`;
  const body = `
const { chromium, seen } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  await browser.newContext({ viewport: { width: 1, height: 1 } });
  await browser.newContext({ MOTION: 'no-preference' });
  await browser.newPage();
  await chromium.launchPersistentContext('/nowhere', {});
  require('fs').writeFileSync(process.env.TEST_REPORT, JSON.stringify(seen));
})();
`;
  const box = fixture({ 'node_modules/playwright/index.js': stub, 'plain-browser.cjs': body.replace('MOTION', 'reducedMotion'), 'own-browser.cjs': body.replace('MOTION', 'reducedMotion') + '// emulateMedia(\n', 'other.cjs': body.replace('MOTION', 'reducedMotion') });
  const preload = path.join(ROOT, 'scripts', 'test-browser-preload.cjs');
  const env = { ...process.env };
  delete env.TA_TEST_LOADS_FILE; delete env.CHROME_PATH;
  const run = file => {
    const report = path.join(box.dir, `${file}.json`);
    const result = spawnSync(process.execPath, ['--require', preload, file], { cwd: box.dir, encoding: 'utf8', env: { ...env, TEST_REPORT: report } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(fs.readFileSync(report, 'utf8'));
  };
  try {
    // plain-browser.cjs names reducedMotion only in one context's options: the source check is about the script, so build it without the word.
    fs.writeFileSync(path.join(box.dir, 'plain-browser.cjs'), body.replace("{ MOTION: 'no-preference' }", "{ ['reduced' + 'Motion']: 'no-preference' }"));
    assert.deepEqual(run('plain-browser.cjs'), [
      ['context', { viewport: { width: 1, height: 1 }, reducedMotion: 'reduce' }],
      ['context', { reducedMotion: 'no-preference' }],
      ['page', { reducedMotion: 'reduce' }],
      ['persistent', { reducedMotion: 'reduce' }],
    ], 'every context gets reduced motion unless its options say otherwise');
    assert.deepEqual(run('own-browser.cjs')[0], ['context', { viewport: { width: 1, height: 1 } }], 'a script that decides the motion itself is left alone');
    assert.deepEqual(run('other.cjs')[0], ['context', { viewport: { width: 1, height: 1 } }], 'only browser scripts');
  } finally { box.cleanup(); }
});

// ---------------------------------------------------------------- the real manifest

test('the real area map covers every browser script and every file of the page source folders, and has no dead rule', () => {
  const files = select.listFiles(ROOT);
  const { uncoveredScripts, uncoveredSources, deadGlobs } = select.checkAreaCoverage({ files, manifest: realManifest });
  assert.deepEqual(uncoveredScripts, [], 'browser scripts that no area runs: add them to an area in scripts/test-manifest.js');
  assert.deepEqual(uncoveredSources, [], 'files of scripts/h5-shell, mindmap or notebook that no area or shell-wide rule claims');
  assert.deepEqual(deadGlobs, [], 'globs of the manifest that match no file');
});

test('the coverage check fails on a fixture with an uncovered script, an unclaimed source and a dead glob', () => {
  const manifest = { ...emptyManifest(), areas: [{ name: 'a', sources: ['scripts/h5-shell/A*.jsx', 'nowhere/*.js'], tests: ['scripts/test-a-browser.cjs'] }], shellWide: [] };
  const files = ['scripts/test-a-browser.cjs', 'scripts/test-b-browser.cjs', 'scripts/h5-shell/A.jsx', 'scripts/h5-shell/B.jsx', 'scripts/mindmap/m.js'];
  const r = select.checkAreaCoverage({ files, manifest });
  assert.deepEqual(r.uncoveredScripts, ['scripts/test-b-browser.cjs']);
  assert.deepEqual(r.uncoveredSources, ['scripts/h5-shell/B.jsx', 'scripts/mindmap/m.js']);
  assert.deepEqual(r.deadGlobs, ['a sources: nowhere/*.js']);
});

test('the real manifest names existing files, and test:quick is the unit run of the same runner', () => {
  const files = new Set(select.listFiles(ROOT));
  for (const entry of realManifest.expensive) {
    assert.ok(files.has(entry.file), entry.file);
    for (const glob of entry.inputs) assert.ok([...files].some(f => select.matchesGlob(f, glob)), `${entry.file}: ${glob}`);
  }
  for (const file of realManifest.execsFreshFiles.files) assert.ok(files.has(file), file);
  for (const file of Object.keys(realManifest.fileTimeouts)) assert.ok(files.has(file), file);
  const scripts = require('../package.json').scripts;
  assert.equal(scripts.test, 'node scripts/run-tests.js');
  assert.equal(scripts['test:quick'], 'node scripts/run-tests.js --unit');
  assert.equal(scripts['test:changed'], 'node scripts/run-tests.js --changed');
  assert.ok(!fs.existsSync(path.join(ROOT, 'scripts/test-quick.js')));
});

test('the installer tests are decided by the manifest, not by name', () => {
  const names = realManifest.expensive.map(e => e.file);
  for (const file of select.listFiles(ROOT).filter(f => /^test\/install-.*\.test\.js$/.test(f))) assert.ok(names.includes(file), `${file} is not in the manifest's expensive list`);
  for (const file of ['test/mac-app-build.test.js', 'test/mac-app-swift.test.js', 'test/attention-widget-swift.test.js']) assert.ok(names.includes(file), file);
});
