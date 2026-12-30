'use strict';
// The logic of the nightly full run (scripts/nightly-test.js): the schedule window, what the tests get, the notice and the locks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const nightly = require('../scripts/nightly-test');

const tempDir = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-nightly-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a start runs only in the window of the schedule', () => {
  const at = (hour, minute) => nightly.inWindow(new Date(2026, 11, 30, hour, minute));
  assert.equal(at(4, 30), true);
  assert.equal(at(4, 39), true);
  assert.equal(at(4, 29), false);
  assert.equal(at(4, 40), false);
  assert.equal(at(16, 30), false);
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

test('--report sends a waiting notice once, and says when no run happened', t => {
  const dir = tempDir(t);
  const sent = [];
  const options = { send: text => { sent.push(text); return true; }, say: () => {} };
  nightly.writeState(dir, { lastRun: { at: new Date().toISOString() }, notice: { text: 'failed', sent: false } });
  assert.equal(nightly.report(dir, options), 0);
  assert.equal(nightly.report(dir, options), 0);
  assert.deepEqual(sent, ['failed']);

  const now = Date.parse('2026-12-30T08:00:00Z');
  const hours = n => new Date(now - n * 3600000).toISOString();
  assert.equal(nightly.reportOf({ lastRun: { at: hours(3) } }, { now }), null);
  assert.match(nightly.reportOf({ lastRun: { at: hours(30) } }, { now }).text, /No run since/);
  assert.equal(nightly.reportOf({ lastRun: { at: hours(30) }, toldMissing: hours(1) }, { now }), null);
  assert.equal(nightly.reportOf({ running: { at: hours(3), pid: 1 } }, { now, alive: () => true }), null);
  assert.match(nightly.reportOf({ lastRun: { at: hours(27) }, running: { at: hours(3), pid: 1 } }, { now, alive: () => false }).text, /without a result/);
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
  for (let i = 0; i < 50; i += 1) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('the grandchild is still running');
});

test('logs older than 14 days go', t => {
  const dir = tempDir(t);
  for (const name of ['old.log', 'new.log', 'state.json']) fs.writeFileSync(path.join(dir, name), '');
  const old = new Date(Date.now() - 15 * 86400000);
  fs.utimesSync(path.join(dir, 'old.log'), old, old);
  nightly.pruneLogs(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['new.log', 'state.json']);
});

test('the PM2 file runs the script at 04:30 only, and keeps tokens out of the saved environment', () => {
  const [app] = require('../ecosystem.nightly-test.config.js').apps;
  assert.equal(app.cron_restart, '30 4 * * *');
  assert.equal(app.autorestart, false);
  assert.equal(app.script, path.join(__dirname, '..', 'scripts', 'nightly-test.js'));
  for (const part of ['TA_', 'TOKEN', 'SECRET']) assert.ok(app.filter_env.includes(part), part);
});
