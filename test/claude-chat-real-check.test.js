// scripts/claude-chat-real-check.js against its scripted stand-in: every step passes, the temporary folders go away and of a given Claude home only the
// transcript folder of its own task folder is removed. No Claude program is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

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
  const names = ['session', 'hooks', 'allow', 'deny', 'question', 'plan', 'queue', 'history', 'resume', 'compact', 'rename', 'commands', 'attach', 'search', 'export', 'switch', 'views', 'restart', 'suggestion', 'stop-task', 'stop-turn-keeps-tasks', 'branch', 'close'];
  assert.match(lines[0], /^Claude chat check \(fake, model haiku, Claude Code \d+\.\d+\.\d+, program /);
  assert.deepEqual(lines.slice(1, -1).map(line => line.replace(/:.*/, '')), names.map((name, i) => `PASS ${i + 1} ${name}`), result.stdout);
  assert.equal(lines.at(-1), 'Summary: 23 passed, 0 failed, 0 not seen');
  assert.ok(!result.stdout.includes(home) && !result.stdout.includes(temp), 'no paths of the home or the temporary folder');
  const { results } = JSON.parse(fs.readFileSync(json, 'utf8'));
  assert.deepEqual(results.map(item => item.status), names.map(() => 'PASS'));
  // Every step, the one with the server that starts again included, was served by the stand-in.
  for (const item of results) assert.ok(!item.sdk || (item.sdk.length === 1 && item.sdk[0] === 'scripted'), `${item.name}: ${item.sdk}`);
  for (const name of ['session', 'restart']) assert.deepEqual(results.find(item => item.name === name).sdk, ['scripted'], name);
  assert.match(lines[0], /program <tmp>.programs.claude\)$/, 'no program of this computer');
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
  assert.deepEqual(lines.slice(1, -1).map(line => line.replace(/:.*/, '')), ['PASS 1 page-answer', 'PASS 2 page-request', 'PASS 3 page-phone-answer', 'PASS 4 page-phone-request', 'PASS 5 page-status', 'PASS 6 page-mode', 'PASS 7 page-running'], result.stdout);
  assert.deepEqual(fs.readdirSync(shots).sort(), ['page-answer.png', 'page-done.png', 'page-mode.png', 'page-phone-answer.png', 'page-phone-done.png', 'page-phone-request.png', 'page-request.png', 'page-running.png', 'page-status.png']);
});

test('a session that never starts: the cause on one line, the other steps skipped, at once', { timeout: 60_000 }, () => {
  const began = Date.now();
  const result = run(['--fake', '--verbose'], { ...process.env, CHAT_CHECK_FAKE_FAIL: '1' });
  const lines = result.stdout.trim().split('\n');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(lines[0], /Claude Code not reported/);
  assert.match(lines[1], /^FAIL 1 session: .*state error CHAT_START_FAILED: .*loadSdk is not a function.*server: \[claude-chat\] .*did not start/);
  assert.match(lines[2], /^ {2}events: .*state:error/);
  assert.deepEqual(lines.slice(3, -1), ['hooks', 'allow', 'deny', 'question', 'plan', 'queue', 'history', 'resume', 'compact', 'rename', 'commands', 'attach', 'search', 'export', 'switch', 'views', 'restart', 'suggestion', 'stop-task', 'stop-turn-keeps-tasks', 'branch', 'close'].map((name, i) => `SKIPPED ${i + 2} ${name} (the session did not start)`));
  assert.equal(lines.at(-1), 'Summary: 0 passed, 1 failed, 0 not seen, 22 skipped');
  assert.ok(Date.now() - began < 40_000);
});

test('the first line names the program the server started and the version it reported', { timeout: 60_000 }, () => {
  const result = run(['--fake', '--only', 'session', '--claude-bin', process.execPath]);
  assert.match(result.stdout.split('\n')[0], /Claude Code \d+\.\d+\.\d+, program .*node\)$/, result.stdout + result.stderr);
});

// The server that starts again sends the waiting message as soon as it listens: the stand-in must be in place by then, whatever runs first.
test('a server that starts again and acts at once is still served by the stand-in', { timeout: 90_000 }, () => {
  const preload = path.join(__dirname, '..', 'test-support', 'timers-first.js');
  const result = run(['--fake', '--only', 'restart'], { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} -r ${JSON.stringify(preload)}`.trim() });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^PASS 18 restart:/m);
});

// What the server of a fake run refuses. The preload is loaded into a small script here; nothing of Claude Code is installed or started for it.
test('the server of a fake run cannot load the real Agent SDK or start a claude program', { timeout: 60_000 }, async () => {
  const preload = path.join(__dirname, '..', 'scripts', 'claude-chat-real-check-server.js');
  const body = `
    const childProcess = require('node:child_process');
    const out = {};
    const tried = async (name, run) => { try { out[name] = String(await run()); } catch (error) { out[name] = 'refused: ' + error.message; } };
    (async () => {
      await tried('server', async () => { const sdk = await require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'claude-sdk'))}).loadSdk(); return typeof sdk.query; });
      await tried('import', () => import('@anthropic-ai/claude-agent-sdk'));
      await tried('require', () => require('@anthropic-ai/claude-agent-sdk'));
      for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) await tried(name, () => childProcess[name]('/nowhere/bin/claude', []));
      process.send({ type: 'out', out }, () => process.disconnect());
    })();`;
  const messages = [];
  const child = spawn(process.execPath, ['-r', preload, '-e', body], { env: { ...process.env, TA_CHAT_CHECK: '1', TA_CHAT_CHECK_FAKE: '1', TA_CHAT_CHECK_BIN: '' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let errors = '';
  child.stderr.on('data', part => { errors += part; });
  child.on('message', message => messages.push(message));
  await new Promise(resolve => child.on('close', resolve));
  const out = messages.find(message => message.type === 'out')?.out;
  assert.ok(out, errors);
  assert.equal(out.server, 'function', 'the server gets the stand-in');
  for (const name of ['import', 'require', 'spawn', 'spawnSync', 'execFile', 'execFileSync']) assert.match(out[name], /^refused: the fake check must not start/, name);
  assert.deepEqual(messages.filter(message => message.type === 'sdk').map(message => message.entry), ['scripted', ...Array(6).fill('real')]);
});
