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
  for (const args of [[], ['--real'], ['--real', '--claude-home', 'relative'], ['--fake', '--real', '--claude-home', os.tmpdir()], ['--fake', '--only', 'nothing']]) {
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
  const names = ['session', 'hooks', 'allow', 'deny', 'question', 'plan', 'queue', 'history', 'resume', 'compact', 'rename', 'close'];
  assert.deepEqual(lines.slice(1, -1).map(line => line.replace(/:.*/, '')), names.map((name, i) => `PASS ${i + 1} ${name}`), result.stdout);
  assert.equal(lines.at(-1), 'Summary: 12 passed, 0 failed, 0 not seen');
  assert.ok(!result.stdout.includes(home) && !result.stdout.includes(temp), 'no paths of the home or the temporary folder');
  assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).results.map(item => item.status), names.map(() => 'PASS'));
  assert.deepEqual(fs.readdirSync(path.join(home, 'projects')), ['-someone-else']);
  assert.deepEqual(fs.readdirSync(temp).filter(name => name.startsWith('ta-chat-check-')), []);
});
