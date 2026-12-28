// Progress of a long command ("Progress of a long command" in docs/design/claude-chat.md): what the server keeps of a report, which background
// command a report belongs to (real processes with the file shape of Claude Code), `tcli progress`, the relay, the runner's report and the words
// of the page.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const express = require('express');
const { createTasks, cleanProgress } = require('../lib/chat-progress');
const { taskIdOfProcess, createReporter, endpointOf } = require('../scripts/progress-report');
const { createProgressRelayRouter } = require('../routes/tcli-progress');
const tcli = require('../scripts/tcli');
const runner = require('../scripts/run-tests');

const root = path.resolve(__dirname, '..');
const format = () => import('../scripts/h5-shell/chat/chat-format.mjs');
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-progress-')));
const started = id => ({ type: 'system', subtype: 'task_started', task_id: id, tool_use_id: `toolu_${id}`, description: id, is_backgrounded: true, task_type: 'local_bash' });

test('a report is cleaned, bounded and masked', () => {
  assert.equal(cleanProgress({ done: 1 }), null);
  assert.equal(cleanProgress({ done: -1, total: 3 }), null);
  assert.equal(cleanProgress({ done: 1, total: 0 }), null);
  assert.equal(cleanProgress(null), null);
  const out = cleanProgress({ done: 9, total: 5, failed: 1.5, eta_seconds: 60, label: `a\nb${'x'.repeat(60)}`, fails: Array(20).fill('token=abc'), running: 'no', id: 'z' }, text => text.replace('abc', '***'));
  assert.deepEqual([out.done, out.total, out.failed, out.eta_seconds, out.label.length, out.fails.length, out.fails[0], out.running], [5, 5, undefined, 60, 40, 10, 'token=***', undefined]);
});

test('a task keeps its last progress, also one that came before the task', () => {
  let now = 1000;
  const tasks = createTasks(() => now);
  assert.equal(tasks.progress('b1', { done: 0, total: 4 }), null, 'kept until the SDK names the task');
  assert.deepEqual(tasks.read(started('b1'))[0].progress, { done: 0, total: 4, at: 1000 });
  now = 2000;
  assert.equal(tasks.progress('b1', { done: 0, total: 4 }), null, 'the same numbers soon after are no news');
  now = 40_000;
  assert.equal(tasks.progress('b1', { done: 0, total: 4 })[0].progress.at, 40_000);
  assert.equal(tasks.progress('b1', { done: 2, total: 4 })[0].progress.done, 2);
  tasks.read({ subtype: 'task_notification', task_id: 'b1', status: 'completed' });
  assert.equal(tasks.list()[0].progress.done, 2, 'it stays when the command ended');
  tasks.reset();
  assert.deepEqual(tasks.read(started('b1'))[0].progress, undefined);
});

// The shape Claude Code starts a background command with: a shell whose output is `<...>/tasks/<id>.output`, which runs the command with `eval`
// and does something after it, so it stays as the parent. The command sends its own output to a log. Every shell this machine has is tried: they
// redirect differently (dash, the /bin/sh of Ubuntu, does it in the shell itself and parks the output on a higher descriptor).
const SHELLS = ['/bin/dash', '/bin/bash', '/bin/zsh', '/bin/sh'].filter(file => fs.existsSync(file));
function backgroundShell(shell, dir, id, command, env = process.env) {
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  const output = fs.openSync(path.join(dir, 'tasks', `${id}.output`), 'w');
  const line = `true && eval '${command.replace(/'/g, `'\\''`)}' < /dev/null && pwd -P > '${path.join(dir, `${id}-cwd`)}'`;
  const child = spawn(shell, ['-c', line], { cwd: root, env, stdio: ['ignore', output, output] });
  fs.closeSync(output);
  return new Promise(resolve => child.on('close', resolve));
}

test('several background commands that run at once, their output redirected: each finds its own task', { timeout: 60_000 }, async () => {
  const dir = temp();
  const probe = path.join(dir, 'probe.js');
  fs.writeFileSync(probe, `const { taskIdOfProcess } = require(${JSON.stringify(path.join(root, 'scripts', 'progress-report'))});
setTimeout(() => console.log('id=' + taskIdOfProcess()), 300);
`);
  const node = `'${process.execPath}' '${probe}'`;
  await Promise.all(SHELLS.map(async (shell, n) => {
    const name = `${path.basename(shell)}${n}`;
    const ids = [`bsingle-${name}`, `bnested-${name}`, `bpiped-${name}`];
    const log = part => path.join(dir, `${name}-${part}.log`);
    await Promise.all([
      backgroundShell(shell, dir, ids[0], `${node} > '${log('one')}' 2>&1`),
      backgroundShell(shell, dir, ids[1], `sh -c "${node.replace(/'/g, '')} > '${log('two')}' 2>&1; true"`),
      backgroundShell(shell, dir, ids[2], `${node} 2>&1 | cat > '${log('three')}'`),
    ]);
    assert.deepEqual(['one', 'two', 'three'].map(part => fs.readFileSync(log(part), 'utf8').trim()), ids.map(id => `id=${id}`), shell);
  }));
});

test('a process that is no background command has no task id', () => {
  const ps = '10 5\n5 1\n';
  const lsof = (name, fd) => command => (command === 'ps' ? ps : `p10\ncnode\nf1\nn/tmp/a.log\np5\nc${name}\nf1\nn/tmp/a.log\nf${fd}\nn/tmp/claude-1/p/s/tasks/bzz9.output\n`);
  assert.equal(taskIdOfProcess({ pid: 10, platform: 'darwin', exec: lsof('dash', 11) }), 'bzz9', 'the output a shell parked');
  assert.equal(taskIdOfProcess({ pid: 10, platform: 'darwin', exec: lsof('claude', 11) }), null, 'a program that only holds the file open is no sign');
  assert.equal(taskIdOfProcess({ pid: 10, platform: 'darwin', exec: () => { throw new Error('no ps'); } }), null);
  const linux = name => ({ pid: 10, platform: 'linux', exec: () => ps, readdir: () => ['0', '1', '2', '11'], readFile: file => (file === '/proc/5/comm' ? `${name}\n` : 'node\n'),
    readlink: file => (file === '/proc/5/fd/11' ? '/tmp/claude-1/p/s/tasks/bzz9.output' : '/dev/null') });
  assert.equal(taskIdOfProcess(linux('sh')), 'bzz9');
  assert.equal(taskIdOfProcess(linux('claude')), null);
});

const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
const hookEnv = server => ({ ...process.env, TA_PROGRESS: '', TA_HOOK_URL: `http://127.0.0.1:${server.address().port}/hooks/terminal-activity?task=3&terminal=t1`, TA_HOOK_TOKEN: 'good' });

test('tcli progress from a redirected background command reaches the relay with its task id', { timeout: 60_000 }, async () => {
  const taken = [];
  const app = express();
  const db = { prepare: () => ({ get: () => ({ id: 3, user_id: 'owner' }) }) };
  app.use('/api/tcli', createProgressRelayRouter({ db, verifyToken: (task, terminal, token) => token === 'good', take: (...args) => { taken.push(args); return true; } }));
  const server = await listen(app);
  const dir = temp();
  try {
    const call = `'${process.execPath}' '${path.join(root, 'scripts', 'tcli.js')}' progress 3 8 --label Steps --failed 1 --fail-item b --eta 2m`;
    for (const [n, shell] of SHELLS.entries()) {
      const id = `btcli-${path.basename(shell)}${n}`;
      taken.length = 0;
      assert.equal(await backgroundShell(shell, dir, id, `${call} > '${path.join(dir, `x${n}.log`)}' 2>&1`, hookEnv(server)), 0, shell);
      assert.equal(taken.length, 1, shell);
      const [task, terminal, found, body] = taken[0];
      assert.deepEqual([task, terminal, found, body.done, body.total, body.failed, body.fails, body.eta_seconds, body.label], [3, 't1', id, 3, 8, 1, ['b'], 120, 'Steps'], shell);
    }
    taken.length = 0;
    const refused = { ...hookEnv(server), TA_HOOK_TOKEN: 'other' };
    assert.equal(await backgroundShell(SHELLS[0], dir, 'btcli0002', `${call} > '${path.join(dir, 'y.log')}' 2>&1`, refused), 0, 'a refusal fails no caller');
    assert.equal(taken.length, 0);
  } finally { server.close(); }
});

test('tcli progress never fails its caller', async () => {
  const sink = () => { const lines = []; return { lines, write: text => lines.push(text) }; };
  const run = async (argv, env) => { const stdout = sink(); const stderr = sink(); return [await tcli.main(argv, { env, stdout, stderr }), stdout.lines.join(''), stderr.lines.join('')]; };
  assert.deepEqual(await run(['progress', '1', '2'], {}), [0, '', ''], 'outside a session');
  assert.deepEqual(await run(['progress', '1', '2'], { TA_HOOK_URL: 'http://127.0.0.1:1/x?task=1&terminal=t', TA_HOOK_TOKEN: 'a' }), [0, '', ''], 'no server');
  for (const argv of [['progress', 'x', '2'], ['progress', '1'], ['progress', '1', '2', '--eta', 'soon'], ['progress', '1', '2', '--nope', '3'], ['progress', '1', '2', '--label']]) {
    const [code, out, err] = await run(argv, {});
    assert.deepEqual([code, out], [0, ''], argv.join(' '));
    assert.match(err, /tcli progress: /);
  }
  assert.match((await run(['progress', 'help'], {}))[1], /tcli progress <done> <total>/);
});

test('switched off for the test processes of a run, and outside a session', () => {
  const env = { TA_HOOK_URL: 'http://127.0.0.1:1/x?task=1&terminal=t', TA_HOOK_TOKEN: 'a' };
  assert.ok(endpointOf(env));
  assert.equal(endpointOf({ ...env, TA_PROGRESS: 'off' }), null);
  assert.equal(endpointOf({}), null);
  assert.equal(createReporter({ env: {}, taskId: () => { throw new Error('not asked'); } }).active, false);
  assert.equal(createReporter({ env, taskId: () => null }).active, false);
});

test('a reporter sends at most every so often, the newest state last', async () => {
  const sent = [];
  let now = 10_000;
  const reporter = createReporter({ env: { TA_HOOK_URL: 'http://h/x?task=1&terminal=t', TA_HOOK_TOKEN: 'a' }, everyMs: 60_000, taskId: () => 'b1', send: async (target, body) => { sent.push(body); return true; }, now: () => now });
  reporter.report({ done: 0, total: 3 });
  reporter.report({ done: 1, total: 3 });
  reporter.report({ done: 2, total: 3 });
  assert.deepEqual(sent.map(body => body.done), [0]);
  await reporter.flush({ done: 3, total: 3 });
  assert.deepEqual(sent.map(body => [body.id, body.done]), [['b1', 0], ['b1', 3]]);
});

test('the runner says files done, failures and the time left from the seconds of each file', async () => {
  const weights = new Map([['a', 100], ['b', 50], ['c', 50]]);
  assert.equal(runner.etaSeconds({ weights, finished: new Set(), running: new Map(), started: 0, now: 1000, workers: 2 }), 100, 'at the start: the seconds over the workers');
  assert.equal(runner.etaSeconds({ weights, finished: new Set(['a']), running: new Map(), started: 0, now: 50_000, workers: 2 }), 50, 'then by the speed so far');
  assert.equal(runner.etaSeconds({ weights, finished: new Set(), running: new Map([['a', 0]]), started: 0, now: 100_000, workers: 2 }), 100);
  const sent = [];
  let now = 0;
  const reporter = { report: state => sent.push(state), flush: state => { sent.push(state); return Promise.resolve(true); } };
  const progress = runner.createRunProgress({ reporter, weights, workers: 2, now: () => now, started: 0 });
  const running = new Map([['a', 0]]);
  progress.start(running);
  now = 70_000;
  progress.file({ file: 'b', status: 'timeout' });
  assert.deepEqual(sent.map(state => [state.done, state.total, state.failed]), [[0, 3, 0], [1, 3, 1]]);
  assert.deepEqual([sent[1].fails, sent[1].running, sent[1].label], [['b'], ['a (70 s)'], 'Tests']);
  await progress.end();
  assert.equal(sent.length, 3);
});

test('the words of the page: the line under the bar and the percentage in the footer', async () => {
  const { progressParts, footerProgress, redirectsOutput } = await format();
  const tr = (words, value) => words.replace('{1}', value);
  const words = (progress, state, now = 0) => progressParts(progress, { state, now, tr }).map(part => part.text).join(' | ');
  const base = { done: 363, total: 875, failed: 1, eta_seconds: 360, at: 0 };
  assert.equal(words(base, 'running'), '363 / 875 | 1 of them failed | About 6 min left');
  assert.equal(words(base, 'running', 120_000), '363 / 875 | 1 of them failed | About 4 min left', 'the time left goes down');
  assert.equal(words({ ...base, eta_seconds: 10 }, 'running'), '363 / 875 | 1 of them failed | Less than a minute left');
  assert.equal(words(base, 'running', 5 * 60_000), '363 / 875 | 1 of them failed | No update for 5 min');
  assert.equal(words({ done: 875, total: 875, failed: 0, at: 0 }, 'done'), '875 / 875 | All passed');
  assert.equal(words({ done: 875, total: 875, at: 0 }, 'done'), '875 / 875', 'nothing about failures was said');
  assert.equal(words({ done: 5, total: 8, failed: 0, at: 0 }, 'stopped'), '5 / 8');
  const entry = (state, background, progress) => ({ state, task: { background, progress } });
  assert.equal(footerProgress([entry('done', true, base), entry('running', false, base), entry('running', true)]), null);
  assert.deepEqual(footerProgress([entry('running', true), entry('running', true, { ...base, label: 'Tests' })]), { label: 'Tests', percent: 41 });
  assert.deepEqual(['npm t > a.log 2>&1', 'x >> out', 'x &> y', 'x 2>&1 | cat', 'x > /dev/null', 'a => b', 'x 2> err'].map(redirectsOutput), [true, true, true, false, false, false, false]);
});
