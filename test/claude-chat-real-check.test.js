// scripts/claude-chat-real-check.js against its scripted stand-in: every step passes, the temporary folders go away and of a given Claude home only the
// transcript folder of its own task folder is removed. No Claude program is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'claude-chat-real-check.js');
const run = (args, env = process.env) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 150_000, env });

test('it refuses to run without saying how', () => {
  for (const args of [[], ['--real'], ['--real', '--claude-home', 'relative'], ['--fake', '--real', '--claude-home', os.tmpdir()], ['--fake', '--only', 'nothing'], ['--fake', '--page']]) {
    const result = run(args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, /Usage/);
  }
});

test('every step passes against the stand-in, and only what it made is removed', { timeout: 180_000 }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-real-check-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'claude-home');
  fs.mkdirSync(path.join(home, 'projects', '-someone-else'), { recursive: true });
  fs.writeFileSync(path.join(home, 'projects', '-someone-else', 'keep.jsonl'), '{}\n');
  const json = path.join(root, 'result.json');
  const temp = path.join(root, 'tmp');
  fs.mkdirSync(temp);
  const result = run(['--fake', '--claude-home', home, '--json', json], { ...process.env, TMPDIR: temp });
  const lines = result.stdout.trim().split('\n');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const names = ['session', 'hooks', 'allow', 'deny', 'question', 'plan', 'queue', 'history', 'resume', 'compact', 'rename', 'commands', 'attach', 'search', 'export', 'switch', 'restart', 'close'];
  assert.match(lines[0], /^Claude chat check \(fake, model haiku, Claude Code \d+\.\d+\.\d+, program /);
  assert.deepEqual(lines.slice(1, -1).map(line => line.replace(/:.*/, '')), names.map((name, i) => `PASS ${i + 1} ${name}`), result.stdout);
  assert.equal(lines.at(-1), 'Summary: 18 passed, 0 failed, 0 not seen');
  assert.ok(!result.stdout.includes(home) && !result.stdout.includes(temp), 'no paths of the home or the temporary folder');
  assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).results.map(item => item.status), names.map(() => 'PASS'));
  assert.deepEqual(fs.readdirSync(path.join(home, 'projects')), ['-someone-else']);
  assert.deepEqual(fs.readdirSync(temp).filter(name => name.startsWith('ta-chat-check-')), []);
});

// The page mode needs a browser of Playwright; the run takes /tmp/tagent-release.lock like every browser run.
const { loadBrowser } = require('../scripts/claude-chat-real-check-page');
test('the page mode: the real page on a computer and a phone creates a chat, sends, allows, and saves pictures', { timeout: 240_000, skip: !loadBrowser() && 'Playwright\u2019s Chromium is not installed' }, t => {
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-real-check-shots-'));
  t.after(() => fs.rmSync(shots, { recursive: true, force: true }));
  const result = run(['--fake', '--page', '--shots', shots]);
  const lines = result.stdout.trim().split('\n');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(lines.slice(1, -1).map(line => line.replace(/:.*/, '')), ['PASS 1 page-answer', 'PASS 2 page-request', 'PASS 3 page-phone-answer', 'PASS 4 page-phone-request'], result.stdout);
  assert.deepEqual(fs.readdirSync(shots).sort(), ['page-answer.png', 'page-done.png', 'page-phone-answer.png', 'page-phone-done.png', 'page-phone-request.png', 'page-request.png']);
});

test('a session that never starts: the cause on one line, the other steps skipped, at once', { timeout: 60_000 }, () => {
  const began = Date.now();
  const result = run(['--fake', '--verbose'], { ...process.env, CHAT_CHECK_FAKE_FAIL: '1' });
  const lines = result.stdout.trim().split('\n');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(lines[0], /Claude Code not reported/);
  assert.match(lines[1], /^FAIL 1 session: .*state error CHAT_START_FAILED: .*loadSdk is not a function.*server: \[claude-chat\] .*did not start/);
  assert.match(lines[2], /^ {2}events: .*state:error/);
  assert.deepEqual(lines.slice(3, -1), ['hooks', 'allow', 'deny', 'question', 'plan', 'queue', 'history', 'resume', 'compact', 'rename', 'commands', 'attach', 'search', 'export', 'switch', 'restart', 'close'].map((name, i) => `SKIPPED ${i + 2} ${name} (the session did not start)`));
  assert.equal(lines.at(-1), 'Summary: 0 passed, 1 failed, 0 not seen, 17 skipped');
  assert.ok(Date.now() - began < 40_000);
});

test('the first line names the program the server started and the version it reported', { timeout: 60_000 }, () => {
  const result = run(['--fake', '--only', 'session', '--claude-bin', process.execPath]);
  assert.match(result.stdout.split('\n')[0], /Claude Code \d+\.\d+\.\d+, program .*node\)$/, result.stdout + result.stderr);
});
