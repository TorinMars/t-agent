// The runner of a chat's `!` commands (lib/chat-shell.js): a real shell in a temporary folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runShell, messagesOf } = require('../lib/chat-shell');
const { setting, changeRule, update, filesOf } = require('../lib/claude-settings-files');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-shell-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (command, more = {}) => runShell({ command, cwd: root, env: { PATH: process.env.PATH, SHELL: '/bin/sh' }, ...more }).done;

test('the folder, the output of both streams, the exit code and no input', async () => {
  const result = await run('pwd; echo oops >&2; cat; printf "a\\rb\\n\\033[31mred\\033[0m\\n"; exit 3');
  assert.equal(result.code, 3);
  assert.equal(result.stdout, `${root}\nb\nred`);
  assert.equal(result.stderr, 'oops');
});

test('a long output keeps its beginning and end; the time limit and Stop end the whole group', async () => {
  const long = await run('i=0; while [ $i -lt 3000 ]; do echo line$i; i=$((i+1)); done', { maxOutput: 200 });
  assert.equal(long.truncated, true);
  assert.match(long.stdout, /^line0\n[\s\S]*characters left out[\s\S]*line2999$/);
  const late = await run('sleep 30 & sleep 30', { timeoutMs: 200 });
  assert.equal(late.timedOut, true);
  assert.ok(late.durationMs < 10000);
  const handle = runShell({ command: 'sleep 30', cwd: root, env: { SHELL: '/bin/sh', PATH: process.env.PATH } });
  setTimeout(() => handle.stop(), 100);
  assert.equal((await handle.done).stopped, true);
});

test('a program left in the background does not hold the command open, and a folder that is not there is an error', async () => {
  const left = await run('sleep 5 & echo started');
  assert.equal(left.stdout, 'started');
  assert.ok(left.durationMs < 4000);
  const gone = await run('true', { cwd: path.join(root, 'nowhere') });
  assert.notEqual(gone.code, 0);
});

test('the messages of a command', () => {
  assert.deepEqual(messagesOf('ls', { code: 0, stdout: 'a', stderr: '' }), ['<bash-input>ls</bash-input>', '<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>']);
});

test('settings files: local over project over user, rules of "only me", a broken file is not written', () => {
  const claude = path.join(root, 'claude');
  const work = path.join(root, 'work');
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(path.join(claude, 'settings.json'), '{"a":1,"b":1}');
  update(filesOf(null, work).project, data => { data.b = 2; });
  assert.equal(setting(claude, work, 'a'), 1);
  assert.equal(setting(claude, work, 'b'), 2);
  changeRule(work, { action: 'add', behavior: 'allow', rule: 'Bash(ls:*)' });
  changeRule(work, { action: 'add', behavior: 'allow', rule: 'Bash(ls:*)' });
  assert.deepEqual(JSON.parse(fs.readFileSync(filesOf(null, work).local, 'utf8')).permissions.allow, ['Bash(ls:*)']);
  changeRule(work, { action: 'remove', behavior: 'allow', rule: 'Bash(ls:*)' });
  assert.deepEqual(JSON.parse(fs.readFileSync(filesOf(null, work).local, 'utf8')).permissions.allow, []);
  fs.writeFileSync(filesOf(null, work).local, '{ broken');
  assert.throws(() => changeRule(work, { action: 'add', behavior: 'deny', rule: 'x' }), /SETTINGS_UNREADABLE/);
  assert.equal(fs.readFileSync(filesOf(null, work).local, 'utf8'), '{ broken');
});
