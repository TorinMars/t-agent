// `tcli engine` ("tcli engine" in docs/design/tcli.md): the CLI (scripts/tcli-engine.js) spawned as a terminal runs it, against the real relay
// (routes/engine-exec.js) in front of the real Engine API routes and the real services (services/engine-exec.js) on temporary folders, plus a fake relay
// for the answers the real one cannot be made to give. Covered: the argument checks, list, exec (streams, stdout and stderr kept apart, the exit code,
// the time limit 124, a signal, --json, --stdin, Ctrl-C), put and get (modes, mkdir, trailing slash, --force, stdout, a cut copy), runs and stop,
// and the exit codes of the refusals.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tcli-engine-'));
const remoteHome = path.join(root, 'remote-home');
const work = path.join(root, 'work');
fs.mkdirSync(remoteHome);
fs.mkdirSync(work);

const routes = require('../routes/engine-exec');
const { createEngineExec, createRunLog } = require('../services/engine-exec');

const TCLI = path.join(__dirname, '..', 'scripts', 'tcli.js');
const servers = [];
const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => { servers.push(server); resolve(`http://127.0.0.1:${server.address().port}`); }); });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, ms = 8000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await sleep(30);
  }
}
test.after(async () => { await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }))); fs.rmSync(root, { recursive: true, force: true }); });

// The CLI as a terminal runs it. -> { code, stdout, stderr, child } (a promise with the child on it)
function cli(base, args, { input, cwd = work, token = 'tok-1-t-me' } = {}) {
  const child = spawn(process.execPath, [TCLI, ...args], {
    cwd, env: { PATH: process.env.PATH, TA_HOOK_URL: `${base}/api/hook?task=1&terminal=t-me`, TA_HOOK_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const out = [];
  const err = [];
  child.stdout.on('data', chunk => out.push(chunk));
  child.stderr.on('data', chunk => err.push(chunk));
  child.stdin.end(input === undefined ? undefined : input);
  const done = new Promise(resolve => child.on('close', code => resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8'), text: Buffer.concat(out).toString('utf8') })));
  done.child = child;
  done.seen = () => Buffer.concat(out).toString('utf8');
  return done;
}

let base;
let engineExec;
let relayDb;
const state = { rule: { allowed: true, main: null }, switchOn: true, engineRule: { allowed: true, from: 'T01' } };
test.before(async () => {
  engineExec = createEngineExec({ homeDir: () => remoteHome, shellFor: () => '/bin/sh', killGraceMs: 200, pingMs: 0 });
  const engineRouters = routes.createEngineExecEngineRouters({
    exec: () => engineExec, settings: () => ({ enabled: () => state.switchOn }), rule: () => ({ callerMayRunHere: () => state.engineRule }), identity: () => ({ name: 'K01' }),
  });
  const engineApp = express();
  engineApp.use((req, res, next) => { req.engineAuth = { tokenId: 1 }; next(); });
  engineApp.get('/v1/info', (req, res) => res.json({ capabilities: ['engine:exec'] }));
  engineApp.use('/v1/exec', engineRouters.exec);
  engineApp.use('/v1/files', engineRouters.files);
  const engineBase = await listen(engineApp);
  const oldApp = express();
  oldApp.get('/v1/info', (req, res) => res.json({ capabilities: ['files:read'] }));
  const oldBase = await listen(oldApp);

  relayDb = new Database(':memory:');
  relayDb.exec(`CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL);
    CREATE TABLE remote_servers (id INTEGER PRIMARY KEY, owner_id TEXT, name TEXT, base_url TEXT, token_cipher TEXT, enabled INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);`);
  relayDb.prepare('INSERT INTO tasks (id, user_id, title) VALUES (1, ?, ?)').run('me', 'Driver');
  relayDb.prepare('INSERT INTO remote_servers (id, owner_id, name, base_url, token_cipher) VALUES (1, ?, ?, ?, ?)').run('me', 'K01', engineBase, 'x');
  relayDb.prepare('INSERT INTO remote_servers (id, owner_id, name, base_url, token_cipher) VALUES (2, ?, ?, ?, ?)').run('me', 'Old', oldBase, 'x');
  const relayExec = createEngineExec({ runLog: createRunLog(), shellFor: () => '/bin/sh' });
  const app = express();
  app.use('/api/engine-exec', routes.createEngineExecRelayRouter({
    db: relayDb, verifyToken: (task, terminal, token) => token === `tok-${task}-${terminal}`, tokenOf: () => 'engine-token',
    exec: () => relayExec, rule: () => ({ thisEngineMayManage: () => state.rule }),
  }));
  base = await listen(app);
});

const text = bytes => bytes.toString('utf8');

test('help: the group is in tcli help, and `tcli engine` without a command prints its help', async () => {
  const help = await cli(base, ['help']);
  assert.match(help.text, /^ {2}engine {3}run a command or copy a file on a$/m);
  const group = await cli(base, ['engine', 'help']);
  assert.equal(group.code, 0);
  assert.match(group.text, /tcli engine exec <engine>/);
  assert.match(group.text, /124/);
  assert.match(group.text, /tcli engine put K01 \.\/build\.tgz ~\/deploy\/ --mkdir/);
  const bare = await cli(base, ['engine']);
  assert.equal(bare.code, 1);
  assert.match(bare.stderr, /tcli engine: run a command/);
});

test('arguments: every wrong call is a usage error before any request', async () => {
  const cases = [
    [['engine', 'nothing'], /Unknown command "engine nothing"/],
    [['engine', 'exec'], /Usage: tcli engine exec/],
    [['engine', 'exec', 'K01'], /Usage: tcli engine exec/],
    [['engine', 'exec', 'K01', '--timeout', 'soon', '--', 'true'], /--timeout is a number of seconds above 0/],
    [['engine', 'exec', 'K01', '--timeout', '0', '--', 'true'], /--timeout is a number of seconds above 0/],
    [['engine', 'exec', 'K01', '--what', '--', 'true'], /Unknown option --what/],
    [['engine', 'put', 'K01', 'a'], /Usage: tcli engine put/],
    [['engine', 'put', 'K01', 'nofile.txt', '~/x'], /does not exist/],
    [['engine', 'put', 'K01', '.', '~/x'], /is not a file/],
    [['engine', 'put', 'K01', 'a.txt', 'relative'], /must be absolute or start with ~\//],
    [['engine', 'put', 'K01', 'a.txt', '~/x', '--mode', '99'], /--mode is three or four octal digits/],
    [['engine', 'get', 'K01', '~/x'], /Usage: tcli engine get/],
    [['engine', 'get', 'K01', 'relative', 'out'], /must be absolute or start with ~\//],
    [['engine', 'runs'], /Usage: tcli engine runs/],
    [['engine', 'stop', 'K01'], /Usage: tcli engine stop/],
  ];
  fs.writeFileSync(path.join(work, 'a.txt'), 'a');
  for (const [args, pattern] of cases) {
    const result = await cli(base, args);
    assert.equal(result.code, 1, args.join(' '));
    assert.match(result.stderr, pattern, args.join(' '));
  }
  const outside = await spawnPlain(['engine', 'list']);
  assert.equal(outside.code, 2);
  assert.match(outside.stderr, /works inside a T-Agent terminal/);
});

function spawnPlain(args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [TCLI, ...args], { env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stderr }));
  });
}

test('list: the linked engines and what each one lets this engine do', async () => {
  const listed = await cli(base, ['engine', 'list']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.text, /^K01 {2}\(id 1\) {2}ready$/m);
  assert.match(listed.text, /^ {2}\S+, shell sh, home /m);
  assert.match(listed.text, /^Old {2}\(id 2\) {2}older T-Agent: update it$/m);
  const json = JSON.parse((await cli(base, ['engine', 'list', '--json'])).text);
  assert.deepEqual(json.engines.map(engine => [engine.name, engine.supported]), [['K01', true], ['Old', false]]);
  state.switchOn = false;
  try { assert.match((await cli(base, ['engine', 'list'])).text, /^K01 {2}\(id 1\) {2}switched off there$/m); } finally { state.switchOn = true; }
});

test('exec: stdout and stderr stay apart, in order, and tcli exits with the exit code of the command', async () => {
  const run = await cli(base, ['engine', 'exec', 'K01', '--', 'echo', 'out; echo err >&2; exit 5']);
  assert.equal(run.code, 5);
  assert.equal(run.text, 'out\n');
  assert.equal(run.stderr, 'err\n');
  const ok = await cli(base, ['engine', 'exec', 'k01', '--', 'true']);
  assert.equal(ok.code, 0);
  assert.equal(ok.text, '');
});

test('exec: the working folder, quoting kept by one word, binary output and a long line come through exactly', async () => {
  fs.mkdirSync(path.join(remoteHome, 'app'));
  const where = await cli(base, ['engine', 'exec', 'K01', '--cwd', '~/app', '--', 'pwd']);
  assert.equal(where.text.trim(), fs.realpathSync(path.join(remoteHome, 'app')));
  const quoted = await cli(base, ['engine', 'exec', 'K01', '--', 'printf "%s|" "a b"  \'c  d\'']);
  assert.equal(quoted.text, 'a b|c  d|');
  const binary = await cli(base, ['engine', 'exec', 'K01', '--', 'printf "\\000\\377\\200abc"']);
  assert.ok(binary.stdout.equals(Buffer.from([0, 255, 128, 97, 98, 99])));
  const big = await cli(base, ['engine', 'exec', 'K01', '--', 'head -c 300000 /dev/zero | tr "\\0" y']);
  assert.equal(big.stdout.length, 300000);
  const missing = await cli(base, ['engine', 'exec', 'K01', '--cwd', '~/nowhere', '--', 'true']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /working folder does not exist.*\(CWD_NOT_FOUND\)/);
});

test('exec: output arrives while the command runs', async () => {
  const run = cli(base, ['engine', 'exec', 'K01', '--', 'echo early; sleep 1.5; echo late']);
  await until(() => run.seen().includes('early'), 'the first line before the end');
  assert.ok(!run.seen().includes('late'));
  const done = await run;
  assert.equal(done.text, 'early\nlate\n');
});

test('exec: the time limit is exit 124, a signal is 128 plus its number, stdin is passed', async () => {
  const slow = await cli(base, ['engine', 'exec', 'K01', '--timeout', '0.4', '--', 'sleep 30']);
  assert.equal(slow.code, 124);
  assert.match(slow.stderr, /the time limit was reached \(0\.4 s\)/);
  const killed = await cli(base, ['engine', 'exec', 'K01', '--', 'kill -9 $$']);
  assert.equal(killed.code, 137);
  const echoed = await cli(base, ['engine', 'exec', 'K01', '--stdin', '--', 'cat'], { input: 'piped in' });
  assert.equal(echoed.text, 'piped in');
});

test('exec --json: one object with the exit, the streams as text and the timing', async () => {
  const run = await cli(base, ['engine', 'exec', 'K01', '--json', '--', 'echo yes; echo no >&2; exit 3']);
  assert.equal(run.code, 3);
  const body = JSON.parse(run.text);
  assert.deepEqual([body.exit, body.code, body.stdout, body.stderr, body.timed_out, body.truncated], [3, 3, 'yes\n', 'no\n', false, false]);
  assert.ok(Number.isInteger(body.ms));
});

test('exec: Ctrl-C ends the command on the other engine and exits 130', async () => {
  const pidFile = path.join(root, 'ctrl-c.pid');
  const run = cli(base, ['engine', 'exec', 'K01', '--', `echo $$ > ${pidFile}; echo up; sleep 60`]);
  await until(() => run.seen().includes('up'), 'the command is running');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  run.child.kill('SIGINT');
  assert.equal((await run).code, 130);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 'the command ended there');
});

test('put and get: a file goes over and comes back with its mode, into folders made on the way', async () => {
  const source = path.join(work, 'payload.bin');
  const bytes = Buffer.from(Array.from({ length: 150_000 }, (_, index) => (index * 7) % 256));
  fs.writeFileSync(source, bytes);
  const put = await cli(base, ['engine', 'put', 'K01', 'payload.bin', '~/deploy/sub/', '--mkdir', '--mode', '755']);
  assert.equal(put.code, 0, put.stderr);
  assert.match(put.text, /^Copied .*payload\.bin \(146 KB\) to K01:.*deploy\/sub\/payload\.bin$/m);
  const remote = path.join(remoteHome, 'deploy/sub/payload.bin');
  assert.ok(fs.readFileSync(remote).equals(bytes));
  assert.equal(fs.statSync(remote).mode & 0o777, 0o755);
  const json = JSON.parse((await cli(base, ['engine', 'put', 'K01', 'payload.bin', '~/deploy/sub/payload.bin', '--json'])).text);
  assert.deepEqual([json.bytes, json.mode], [bytes.length, 0o755]);

  const back = await cli(base, ['engine', 'get', 'K01', '~/deploy/sub/payload.bin', 'copy.bin']);
  assert.equal(back.code, 0, back.stderr);
  assert.match(back.text, /^Saved .*copy\.bin \(146 KB\) from K01:~\/deploy\/sub\/payload\.bin$/m);
  assert.ok(fs.readFileSync(path.join(work, 'copy.bin')).equals(bytes));
  assert.deepEqual(fs.readdirSync(work).filter(name => name.includes('.tcli-part-')), []);
  const again = await cli(base, ['engine', 'get', 'K01', '~/deploy/sub/payload.bin', 'copy.bin']);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /exists; add --force/);
  assert.equal((await cli(base, ['engine', 'get', 'K01', '~/deploy/sub/payload.bin', 'copy.bin', '--force'])).code, 0);
  const toStdout = await cli(base, ['engine', 'get', 'K01', '~/deploy/sub/payload.bin', '-']);
  assert.ok(toStdout.stdout.equals(bytes));
  fs.mkdirSync(path.join(work, 'into'));
  assert.equal((await cli(base, ['engine', 'get', 'K01', '~/deploy/sub/payload.bin', 'into'])).code, 0);
  assert.ok(fs.existsSync(path.join(work, 'into', 'payload.bin')));
});

test('put and get: the refusals have exit codes', async () => {
  fs.writeFileSync(path.join(work, 'small.txt'), 's');
  const noFolder = await cli(base, ['engine', 'put', 'K01', 'small.txt', '~/not/there/small.txt']);
  assert.equal(noFolder.code, 3);
  assert.match(noFolder.stderr, /\(NOT_FOUND\)/);
  const missing = await cli(base, ['engine', 'get', 'K01', '~/missing.txt', 'x.txt']);
  assert.equal(missing.code, 3);
  assert.equal(fs.existsSync(path.join(work, 'x.txt')), false);
  const folder = await cli(base, ['engine', 'get', 'K01', '~', 'x.txt']);
  assert.equal(folder.code, 1);
  assert.match(folder.stderr, /\(IS_DIRECTORY\)/);
});

test('runs and stop: the runs of the other engine, and a running command is stopped by its id', async () => {
  const long = cli(base, ['engine', 'exec', 'K01', '--', 'echo up; sleep 60']);
  await until(() => long.seen().includes('up'), 'running');
  const listed = await cli(base, ['engine', 'runs', 'K01']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.text, /^\S+ {2}\d{4}-\d\d-\d\d \d\d:\d\d:\d\d {2}running {2}echo up; sleep 60 {2}\(task 1 “Driver”, terminal t-me\)$/m);
  const id = listed.text.match(/^(\S+) {2}\d{4}.*running/m)[1];
  const stopped = await cli(base, ['engine', 'stop', 'K01', id]);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.match(stopped.text, new RegExp(`^Stopping ${id} on K01$`, 'm'));
  const done = await long;
  assert.equal(done.code, 143, 'stopped by SIGTERM');
  assert.match(done.stderr, /the command was stopped/);
  const again = await cli(base, ['engine', 'stop', 'K01', id]);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /\(RUN_NOT_RUNNING\)/);
  const json = JSON.parse((await cli(base, ['engine', 'runs', 'K01', '--json'])).text);
  assert.ok(json.runs.some(run => run.id === id && run.status === 'stopped'));
  const unknown = await cli(base, ['engine', 'stop', 'K01', 'nothing']);
  assert.equal(unknown.code, 3);
});

test('refusals: not the main engine, the permission off there, not their main, too old, offline, no such engine', async () => {
  state.rule = { allowed: false, main: { instance_id: 'm', name: 'T09' } };
  try {
    const here = await cli(base, ['engine', 'exec', 'K01', '--', 'true']);
    assert.equal(here.code, 2);
    assert.match(here.stderr, /Only the main engine \(T09\) can run commands on other engines/);
    assert.match(here.stderr, /hint: only the main engine manages the others/);
  } finally { state.rule = { allowed: true, main: null }; }
  state.switchOn = false;
  try {
    const off = await cli(base, ['engine', 'exec', 'K01', '--', 'true']);
    assert.equal(off.code, 2);
    assert.match(off.stderr, /\(ENGINE_EXEC_DISABLED\)/);
    assert.match(off.stderr, /hint: the user can turn it on in Settings/);
  } finally { state.switchOn = true; }
  state.engineRule = { allowed: false, main: { name: 'T00' } };
  try {
    assert.equal((await cli(base, ['engine', 'put', 'K01', 'small.txt', '~/s.txt'])).code, 2);
    assert.match((await cli(base, ['engine', 'runs', 'K01'])).stderr, /\(ENGINE_EXEC_NOT_MAIN\)/);
  } finally { state.engineRule = { allowed: true, from: 'T01' }; }
  const old = await cli(base, ['engine', 'exec', 'Old', '--', 'true']);
  assert.equal(old.code, 4);
  assert.match(old.stderr, /too old.*\(ENGINE_EXEC_UNSUPPORTED\)/s);
  assert.match(old.stderr, /hint: update T-Agent on that engine/);
  const nobody = await cli(base, ['engine', 'exec', 'Nobody', '--', 'true']);
  assert.equal(nobody.code, 3);
  assert.match(nobody.stderr, /\(ENGINE_NOT_FOUND\)/);
  const wrong = await cli(base, ['engine', 'list'], { token: 'nope' });
  assert.equal(wrong.code, 2);
  assert.match(wrong.stderr, /\(ENGINE_EXEC_AUTH_INVALID\)/);
});

test('a run that the engine never closes is an error, not a success', async () => {
  const app = express();
  app.post('/api/engine-exec/run', (req, res) => { res.status(200).type('application/x-ndjson'); res.write('{"type":"started","id":"x"}\n'); setTimeout(() => res.destroy(), 100); });
  const url = await listen(app);
  const run = await cli(url, ['engine', 'exec', 'K01', '--', 'true']);
  assert.equal(run.code, 4);
  assert.match(run.stderr, /ended before the command did|Cannot reach T-Agent/);
});
