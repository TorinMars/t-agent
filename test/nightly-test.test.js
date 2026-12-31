'use strict';
// The logic of the nightly full run (scripts/nightly-test.js): what the tests get, the notice, the locks and the pruning at the end.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const nightly = require('../scripts/nightly-test');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function gone(pid) {
  for (let i = 0; i < 50; i += 1) {
    try { process.kill(pid, 0); } catch { return; }
    await sleep(100);
  }
  assert.fail(`process ${pid} is still running`);
}

const tempDir = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-nightly-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('every start runs: without arguments and with --now', () => {
  assert.deepEqual(nightly.parseArgs([]), nightly.parseArgs(['--now']));
  assert.throws(() => nightly.parseArgs(['--report']), /Unknown argument/);
});

test('the whole run ends before a script limit of 360 minutes', () => {
  assert.ok(nightly.LIMITS.totalMs <= 350 * 60 * 1000);
});

test('the tests get no T-Agent credential, and a PATH with the tools', () => {
  const env = nightly.testEnv({ TA_HOOK_TOKEN: 'x', TA_SCHEDULE_TOKEN: 'y', TAGENT_HOME: '/h', TA_TEST_JOBS: '2', PATH: '/usr/bin', HOME: '/h' }, { homedir: '/h', execPath: '/n/bin/node' });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'PATH', 'TA_TEST_JOBS']);
  assert.deepEqual(env.PATH.split(path.delimiter).slice(0, 3), ['/n/bin', path.join('/h', '.local', 'bin'), path.join('/h', '.local', 'go', 'bin')]);
});

test('the failed files are read from the summary, and the notice names them with the commit and the log', () => {
  const output = 'x\n\nFAILED:\n  FAILED  test/a.test.js\n      re-run: node scripts/run-tests.js test/a.test.js\n  TIMED OUT  scripts/test-b-browser.cjs\n';
  const failed = nightly.failedFiles(output);
  assert.deepEqual(failed, ['test/a.test.js', 'scripts/test-b-browser.cjs']);
  assert.deepEqual(nightly.failedFiles('all passed'), []);
  const text = nightly.noticeText({ status: 'failed', commit: '0123456789abcdef', failed, log: '/l.log' });
  assert.match(text, /^Nightly tests failed at 012345678\./);
  assert.match(text, /test\/a\.test\.js/);
  assert.match(text, /Log: \/l\.log$/);
  assert.match(nightly.noticeText({ status: 'error', trial: true }), /^\[TEST, nothing is wrong\] Nightly tests could not run/);
});

test('without a credential nothing is sent', () => {
  let called = 0;
  const run = () => { called += 1; return { status: 0 }; };
  assert.equal(nightly.sendNotice('x', { env: {}, run }), false);
  assert.equal(called, 0);
  assert.equal(nightly.sendNotice('x', { env: { TA_SCHEDULE_TOKEN: 't' }, run }), true);
  assert.equal(called, 1);
});

test('a held lock is waited for with a limit and left in place; our own locks are removed', async t => {
  const dir = tempDir(t);
  const [first, second] = [path.join(dir, 'a.lock'), path.join(dir, 'b.lock')];
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, 'owner'), 'another\n');
  const held = [];
  await assert.rejects(nightly.takeLocks([first, second], held, { waitMs: 30, pollMs: 10, owner: 'me' }), /another/);
  assert.equal(fs.readFileSync(path.join(first, 'owner'), 'utf8'), 'me\n');
  nightly.releaseLocks(held);
  assert.equal(fs.existsSync(first), false);
  assert.equal(fs.existsSync(second), true);
});

test('the time limit ends the whole process group', { skip: process.platform === 'win32' }, async t => {
  const dir = tempDir(t);
  const fd = fs.openSync(path.join(dir, 'log'), 'a');
  t.after(() => fs.closeSync(fd));
  const script = "const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);console.log(c.pid);setInterval(()=>{},1000)";
  const result = await nightly.runGroup(process.execPath, ['-e', script], { cwd: dir, env: process.env, fd, limitMs: 1500, graceMs: 200 });
  assert.equal(result.timedOut, true);
  const pid = Number(fs.readFileSync(path.join(dir, 'log'), 'utf8'));
  assert.ok(pid > 0);
  await gone(pid);
});

test('logs older than 14 days go', t => {
  const dir = tempDir(t);
  for (const name of ['old.log', 'new.log', 'state.json']) fs.writeFileSync(path.join(dir, name), '');
  const old = new Date(Date.now() - 15 * 86400000);
  fs.utimesSync(path.join(dir, 'old.log'), old, old);
  nightly.pruneLogs(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['new.log', 'state.json']);
});

// As T-Agent stops a script at its time limit: SIGTERM to the script's process group. The tests run in groups of their own.
test('a stopped run gives its locks back and ends the groups below it', { skip: process.platform === 'win32' }, async t => {
  const dir = tempDir(t);
  const lock = path.join(dir, 'a.lock');
  const child = path.join(dir, 'run.js');
  fs.writeFileSync(child, `
    const fs = require('node:fs');
    const nightly = require(${JSON.stringify(require.resolve('../scripts/nightly-test'))});
    const held = [];
    process.on('SIGTERM', () => { nightly.stopRun(held); process.exit(143); });
    const inner = "const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});require('node:fs').writeFileSync('pid',String(c.pid));setInterval(()=>{},1000)";
    nightly.takeLocks([${JSON.stringify(lock)}], held, { waitMs: 100, pollMs: 10, owner: 'me' })
      .then(() => nightly.runGroup(process.execPath, ['-e', inner], { cwd: ${JSON.stringify(dir)}, env: process.env, fd: 2, limitMs: 20000 }));
  `);
  const run = spawn(process.execPath, [child], { detached: true, stdio: 'ignore' });
  const ended = new Promise(resolve => run.on('exit', resolve));
  t.after(() => { try { process.kill(-run.pid, 'SIGKILL'); } catch { /* gone */ } });
  const pidFile = path.join(dir, 'pid');
  for (let i = 0; i < 100 && !(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')); i += 1) await sleep(100);
  const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
  process.kill(-run.pid, 'SIGTERM');
  assert.equal(await ended, 143);
  assert.equal(fs.existsSync(lock), false);
  await gone(grandchild);
});

// A run with stand-ins for everything it would start: no git, no npm, no real locks and never the real prune script.
async function standInRun(t, { args = [], code = 0, prune } = {}) {
  const dir = tempDir(t);
  const order = [];
  const exit = await nightly.runNightly(nightly.parseArgs(args), {
    dir, env: {}, say: () => {}, locks: [path.join(dir, 'a.lock')],
    prepare: async () => ({ checkout: path.join(dir, 'checkout'), commit: '0123456789abcdef' }),
    install: async () => {},
    runTests: async () => { order.push('tests'); return { code, timedOut: false }; },
    prune: async options => { order.push('prune'); if (prune) await prune(options); },
  });
  const log = fs.readdirSync(dir).find(name => name.endsWith('.log'));
  return { exit, order, log: fs.readFileSync(path.join(dir, log), 'utf8') };
}

test('the worktrees are pruned after the tests, whatever their result', async t => {
  assert.deepEqual((await standInRun(t)).order, ['tests', 'prune']);
  const failed = await standInRun(t, { code: 1 });
  assert.deepEqual(failed.order, ['tests', 'prune']);
  assert.equal(failed.exit, 1);
});

test('--no-prune skips the pruning', async t => {
  assert.deepEqual((await standInRun(t, { args: ['--no-prune'] })).order, ['tests']);
});

test('a pruning that fails does not change the result', async t => {
  const run = await standInRun(t, { prune: async () => { throw new Error('boom'); } });
  assert.equal(run.exit, 0);
  assert.match(run.log, /Result: passed[\s\S]*Pruning did not work: boom/);
});

test('the prune script of the main checkout runs with --yes and its summary line is noted; a failure or a time limit is only noted', async t => {
  const main = tempDir(t);
  const script = path.join(main, 'scripts', 'prune-worktrees.js');
  fs.mkdirSync(path.dirname(script));
  const run = async (body, limitMs = 10000) => {
    fs.writeFileSync(script, body); // a stand-in
    const lines = [];
    await nightly.pruneWorktrees({ findMain: async () => main, limitMs, say: line => lines.push(line) });
    return lines.join('\n');
  };
  assert.equal(await run("console.log('x  removed\\n\\nWorktrees: 2. ' + process.argv.slice(2).join(' '))"), 'Pruning: Worktrees: 2. --yes');
  assert.match(await run("console.error('broken'); process.exit(1)"), /^Pruning did not work: broken/);
  assert.equal(await run('setTimeout(() => {}, 20000)', 500), 'Pruning did not work: it did not end in time');
});
