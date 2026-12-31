// Running commands and copying files on linked engines (services/engine-exec.js, services/engine-exec-rule.js, services/engine-exec-settings.js,
// routes/engine-exec.js, scripts/engine-exec-files-child.js): the Engine API /v1/exec and /v1/files, the switch, the main-engine rule, the local relay
// with the terminal hook token, the record in the run list and the access log. Every home folder is a throwaway one; the commands are harmless
// (echo, printf, sleep) and nothing outside the temporary folders is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-engine-exec-'));
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
process.env.SHELL = '/bin/sh';
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(home, 'tasks');
process.env.SESSION_SECRET = 'engine-exec-test-secret-engine-exec-test-secret';

const express = require('express');
const engineExec = require('../services/engine-exec');
const { createEngineExec, createRunLog, describe, failure } = engineExec;
const { createEngineExecRule } = require('../services/engine-exec-rule');
const { createEngineExecSettings } = require('../services/engine-exec-settings');
const routes = require('../routes/engine-exec');

const servers = [];
function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
    server.once('error', reject);
    servers.push(server);
  });
}
test.after(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
});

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
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function call(url, headers = {}, init = {}) {
  const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20000), ...init });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body, text, headers: response.headers };
}
const JSON_HEADERS = { 'Content-Type': 'application/json' };

// Reads an NDJSON answer to its end: the lines, with the stdout and stderr text joined.
async function readRun(response) {
  const text = await response.text();
  const lines = text.split('\n').filter(Boolean).map(line => JSON.parse(line));
  const stream = name => Buffer.concat(lines.filter(line => line.type === name).map(line => Buffer.from(line.data, 'base64'))).toString('utf8');
  return { lines, stdout: stream('stdout'), stderr: stream('stderr'), exit: lines.find(line => line.type === 'exit'), started: lines.find(line => line.type === 'started'), status: response.status };
}

// ── An engine with a fake login: who calls is `callerRule` ──
function makeEngine({ exec = createEngineExec({ shellFor: () => '/bin/sh', killGraceMs: 200, pingMs: 0 }), enabled = true, rule = { allowed: true, from: 'K01', main: null }, identity = { name: 'Studio' } } = {}) {
  const state = { enabled, rule };
  const routers = routes.createEngineExecEngineRouters({
    exec: () => exec, settings: () => ({ enabled: () => state.enabled }), rule: () => ({ callerMayRunHere: () => state.rule }), identity: () => identity,
  });
  const app = express();
  app.use((req, res, next) => { req.engineAuth = { tokenId: 1, name: 'token name' }; next(); });
  app.use('/v1/exec', routers.exec);
  app.use('/v1/files', routers.files);
  return { app, state, exec };
}

let main;
let base;
test.before(async () => {
  main = makeEngine();
  base = await listen(main.app);
});
const post = (route, body, init = {}) => fetch(`${base}/v1/exec${route}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), ...init });

test('a command streams started, output and exit lines, and the exit carries the code and the timing', async () => {
  const run = await readRun(await post('', { command: 'echo hello; echo oops >&2; exit 3' }));
  assert.equal(run.status, 200);
  assert.deepEqual(run.lines.map(line => line.type).filter((type, index, all) => all.indexOf(type) === index).sort(), ['exit', 'started', 'stderr', 'stdout']);
  assert.equal(run.lines[0].type, 'started');
  assert.equal(run.lines.at(-1).type, 'exit');
  assert.equal(run.stdout, 'hello\n');
  assert.equal(run.stderr, 'oops\n');
  assert.equal(run.exit.code, 3);
  assert.equal(run.exit.signal, null);
  assert.equal(run.exit.timed_out, false);
  assert.equal(run.exit.stdout_bytes, 6);
  assert.equal(run.exit.stderr_bytes, 5);
  assert.equal(run.exit.truncated, false);
  assert.ok(Number.isInteger(run.exit.ms));
  assert.match(run.started.id, /^[a-z0-9]+$/);
  assert.equal(run.lines.find(line => line.type === 'stdout').encoding, 'base64');
});

test('the command runs in the home folder by default, or in the folder given (also with ~), with the login shell environment and no secrets', async () => {
  fs.mkdirSync(path.join(home, 'work'));
  const where = await readRun(await post('', { command: 'pwd; printf "%s|%s" "$HOME" "$SESSION_SECRET"' }));
  assert.equal(where.stdout, `${fs.realpathSync(home)}\n${home}|`);
  const inside = await readRun(await post('', { command: 'pwd', cwd: '~/work' }));
  assert.equal(inside.stdout, `${fs.realpathSync(path.join(home, 'work'))}\n`);
  const absolute = await readRun(await post('', { command: 'pwd', cwd: path.join(home, 'work') }));
  assert.equal(absolute.exit.code, 0);
});

test('a few harmless variables may be set, nothing else; stdin is passed', async () => {
  const run = await readRun(await post('', { command: 'printf "%s %s" "$TZ" "$CI"; cat', env: { TZ: 'UTC', CI: '1' }, stdin: 'from stdin' }));
  assert.equal(run.stdout, 'UTC 1from stdin');
  const refused = await post('', { command: 'true', env: { LD_PRELOAD: '/tmp/x' } });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, 'INVALID_ARGUMENT');
  assert.equal((await post('', { command: 'true', env: ['TZ'] })).status, 400);
  assert.equal((await post('', { command: 'true', stdin: 5 })).status, 400);
});

test('a bad request is a JSON error before any streaming starts', async () => {
  const cases = [
    [{}, 400, 'COMMAND_REQUIRED'],
    [{ command: '   ' }, 400, 'COMMAND_REQUIRED'],
    [{ command: 'true', cwd: path.join(home, 'missing') }, 400, 'CWD_NOT_FOUND'],
    [{ command: 'true', cwd: 'relative/folder' }, 400, 'INVALID_PATH'],
    [{ command: 'true', cwd: `${home}/a\0b` }, 400, 'INVALID_PATH'],
    [{ command: 'true', timeoutS: 0 }, 400, 'INVALID_ARGUMENT'],
    [{ command: 'true', timeoutS: 'soon' }, 400, 'INVALID_ARGUMENT'],
    [{ command: 'a\0b' }, 400, 'INVALID_ARGUMENT'],
  ];
  for (const [body, status, code] of cases) {
    const answer = await post('', body);
    assert.equal(answer.status, status, JSON.stringify(body));
    assert.equal((await answer.json()).error, code, JSON.stringify(body));
  }
  const bad = await fetch(`${base}/v1/exec`, { method: 'POST', headers: JSON_HEADERS, body: '{nope' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'INVALID_ARGUMENT');
});

test('the time limit ends the command and what it started: SIGTERM to the process group, exit with timed_out', async () => {
  const pidFile = path.join(root, 'bg.pid');
  const started = Date.now();
  const run = await readRun(await post('', { command: `sleep 60 & echo $! > ${pidFile}; wait`, timeoutS: 0.4 }));
  assert.equal(run.exit.timed_out, true);
  assert.equal(run.exit.signal, 'SIGTERM');
  assert.equal(run.exit.code, null);
  assert.ok(Date.now() - started < 5000);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  await until(() => !alive(pid), 'the background process of the command ended');
});

// The command ends by itself after about 180 s, so that a run that is cut off leaves none for good.
test('a command that ignores SIGTERM is killed after the grace time', async () => {
  const run = await readRun(await post('', { command: "trap '' TERM; i=0; while [ $i -lt 180 ]; do sleep 1; i=$((i+1)); done", timeoutS: 0.3 }));
  assert.equal(run.exit.timed_out, true);
  assert.equal(run.exit.signal, 'SIGKILL');
});

test('the time limit is at most 3600 s and defaults to 120 s', () => {
  const exec = createEngineExec({ shellFor: () => '/bin/sh' });
  assert.equal(exec.prepare({ command: 'true' }).timeoutS, 120);
  assert.equal(exec.prepare({ command: 'true', timeoutS: 99999 }).timeoutS, 3600);
  assert.equal(exec.prepare({ command: 'true', timeoutS: 5 }).timeoutS, 5);
});

test('output beyond the cap is dropped while the command runs to its end; the exit line says truncated', async () => {
  const engine = makeEngine({ exec: createEngineExec({ shellFor: () => '/bin/sh', outputCap: 1000, killGraceMs: 200, pingMs: 0 }) });
  const url = await listen(engine.app);
  const response = await fetch(`${url}/v1/exec`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ command: 'head -c 5000 /dev/zero | tr "\\0" x; echo done >&2' }) });
  const run = await readRun(response);
  assert.equal(run.stdout.length, 1000);
  assert.equal(run.exit.stdout_bytes, 5000);
  assert.equal(run.exit.truncated, true);
  assert.equal(run.exit.code, 0);
  assert.equal(run.stderr, 'done\n');
});

test('a caller that goes away ends the command', async () => {
  const pidFile = path.join(root, 'gone.pid');
  const controller = new AbortController();
  const response = await post('', { command: `echo $$ > ${pidFile}; echo up; sleep 60` }, { signal: controller.signal });
  const reader = response.body.getReader();
  await reader.read(); // the started line
  const pid = await until(() => { try { return Number(fs.readFileSync(pidFile, 'utf8')) || null; } catch { return null; } }, 'the pid file');
  assert.ok(alive(pid));
  controller.abort();
  await until(() => !alive(pid), 'the command ended with its caller');
  await until(() => main.exec.list().some(run => run.status === 'cancelled'), 'the run is recorded as cancelled');
});

test('runs: the running and the finished ones are listed without output, and Stop ends a running command', async () => {
  const response = await post('', { command: 'echo out-$((6*7)); sleep 60', by: 'task 9 "Build"' });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!/"stdout"/.test(text)) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value); }
  const listed = await call(`${base}/v1/exec/runs`);
  const running = listed.body.runs.find(run => run.status === 'running');
  assert.ok(running);
  assert.deepEqual([running.kind, running.direction, running.engine, running.by], ['exec', 'in', 'K01', 'task 9 "Build"']);
  assert.match(running.command, /sleep 60/);
  assert.ok(Buffer.from(text.match(/"data":"([^"]+)"/)[1], 'base64').toString().startsWith('out-42'));
  assert.ok(!JSON.stringify(listed.body).includes('out-42'), 'no output is kept in the list');
  const stopped = await call(`${base}/v1/exec/runs/${running.id}/stop`, {}, { method: 'POST' });
  assert.equal(stopped.status, 200);
  let rest = '';
  for (;;) { const { value, done } = await reader.read(); if (done) break; rest += decoder.decode(value); }
  const exit = JSON.parse((text + rest).split('\n').filter(Boolean).at(-1));
  assert.equal(exit.type, 'exit');
  assert.equal(exit.stopped, true);
  assert.equal(exit.signal, 'SIGTERM');
  const after = (await call(`${base}/v1/exec/runs`)).body.runs.find(run => run.id === running.id);
  assert.equal(after.status, 'stopped');
  assert.equal((await call(`${base}/v1/exec/runs/${running.id}/stop`, {}, { method: 'POST' })).body.error, 'RUN_NOT_RUNNING');
  assert.equal((await call(`${base}/v1/exec/runs/nothere/stop`, {}, { method: 'POST' })).body.error, 'RUN_NOT_FOUND');
});

test('info names the engine, the home folder, the platform and the shell', async () => {
  const info = await call(`${base}/v1/exec/info`);
  assert.deepEqual(info.body, { name: 'Studio', home, platform: process.platform, shell: 'sh', running: 0 });
});

test('the run list keeps the running ones and the last 50 finished, and the record text is cut', () => {
  const audit = [];
  const log = createRunLog({ audit: entry => audit.push(entry) });
  for (let index = 0; index < 60; index += 1) log.begin({ kind: 'exec', engine: 'K01', command: `echo ${index}` }).finish({ code: 0, status: 'exited' });
  const open = log.begin({ kind: 'exec', engine: 'K01', command: `${'x'.repeat(2000)}\nsecond line` });
  const list = log.list();
  assert.equal(list.length, 51);
  assert.equal(list[0].status, 'running');
  assert.ok(list[0].command.length <= 300);
  assert.ok(!list[0].command.includes('\n'));
  assert.equal(list.filter(run => run.status === 'exited').length, 50);
  assert.equal(audit.length, 60);
  open.finish({ status: 'exited', code: 0 });
  assert.equal(log.list().length, 50);
});

test('the access log line says who, where, what and how it ended', () => {
  const line = describe({ kind: 'exec', direction: 'in', engine: 'K01', by: 'task 3 “x”, terminal t-1', command: 'ls -la', cwd: '/srv', status: 'exited', code: 2, signal: null, ms: 1234, stdout_bytes: 10, stderr_bytes: 4, truncated: false, bytes: 0 });
  assert.equal(line, 'From K01, by task 3 “x”, terminal t-1: ls -la (in /srv) · exit 2, 1.2 s, out 10 B, err 4 B');
  assert.match(describe({ kind: 'exec', direction: 'out', engine: 'K02', command: 'sleep 9', cwd: '~', status: 'timeout', code: null, signal: 'SIGTERM', ms: 120000, stdout_bytes: 0, stderr_bytes: 0, truncated: true }), /^On K02: sleep 9 \(in ~\) · time limit, 120 s, out 0 B, err 0 B, output cut$/);
  assert.equal(describe({ kind: 'put', direction: 'in', engine: 'K01', path: '/tmp/a', status: 'exited', code: 0, ms: 500, bytes: 12 }), 'Copy from K01: /tmp/a · done, 0.5 s, 12 B');
  assert.equal(describe({ kind: 'get', direction: 'out', engine: 'K01', path: '/tmp/a', status: 'failed', error: 'NOT_FOUND', ms: 5, bytes: 0 }), 'Copy from K01: /tmp/a · failed (NOT_FOUND), 0.0 s, 0 B');
});

test('the shell is the terminal user\'s login shell: -lc for the shells that take it, -c for the others, /bin/sh when none is usable', () => {
  assert.deepEqual(engineExec.shellCommand('/bin/zsh', 'ls'), { file: '/bin/zsh', args: ['-lc', 'ls'] });
  assert.deepEqual(engineExec.shellCommand('/usr/bin/bash', 'ls'), { file: '/usr/bin/bash', args: ['-lc', 'ls'] });
  assert.deepEqual(engineExec.shellCommand('/bin/sh', 'ls'), { file: '/bin/sh', args: ['-c', 'ls'] });
  assert.equal(engineExec.defaultShellFor({ shell: '/usr/sbin/nologin' }), '/bin/sh');
  assert.equal(engineExec.defaultShellFor({ shell: '/does/not/exist' }), '/bin/sh');
  assert.equal(engineExec.defaultShellFor({ shell: '/bin/sh' }), '/bin/sh');
});

test('with a dropped terminal user the command and the copies are spawned with its uid, gid, home and shell', async () => {
  const calls = [];
  const exec = createEngineExec({
    terminalUser: () => ({ name: 'dev', uid: 1234, gid: 5678, home: path.join(root, 'devhome'), shell: '/bin/sh' }),
    spawnProcess: (file, args, options) => {
      calls.push({ file, args, options });
      throw Object.assign(new Error('stop here'), { code: 'EPERM' });
    },
    shellFor: user => user.shell,
  });
  fs.mkdirSync(path.join(root, 'devhome'));
  const prepared = exec.prepare({ command: 'id', cwd: '~' });
  const emitted = [];
  await prepared.run({ by: '', from: null }, event => emitted.push(event)).done;
  assert.equal(calls[0].options.uid, 1234);
  assert.equal(calls[0].options.gid, 5678);
  assert.equal(calls[0].options.cwd, path.join(root, 'devhome'));
  assert.equal(calls[0].options.env.HOME, path.join(root, 'devhome'));
  assert.equal(calls[0].options.env.USER, 'dev');
  assert.equal(calls[0].options.env.SESSION_SECRET, undefined);
  assert.equal(calls[0].options.detached, true);
  assert.equal(emitted.at(-1).type, 'exit');
  assert.equal(emitted.at(-1).error, 'EXEC_FAILED');
  assert.equal(exec.resolvePath('~/x'), path.join(root, 'devhome', 'x'));
  assert.throws(() => exec.put({ path: '~/x', size: 1 }, { on() {}, pipe() {} }), error => error.code === 'FILE_FAILED');
  assert.equal(calls[1].options.uid, 1234);
  assert.equal(calls[1].file, process.execPath);
});

// ── The switch and the rule ──
test('with the switch off every route answers 403 ENGINE_EXEC_DISABLED', async () => {
  const engine = makeEngine({ enabled: false });
  const url = await listen(engine.app);
  for (const [method, route] of [['GET', '/v1/exec/info'], ['GET', '/v1/exec/runs'], ['POST', '/v1/exec'], ['POST', '/v1/exec/runs/x/stop'], ['PUT', '/v1/files?path=/tmp/x&size=1'], ['GET', '/v1/files?path=/tmp/x']]) {
    const answer = await call(`${url}${route}`, JSON_HEADERS, { method, ...(method === 'POST' ? { body: '{}' } : {}) });
    assert.deepEqual([answer.status, answer.body.error], [403, 'ENGINE_EXEC_DISABLED'], `${method} ${route}`);
  }
});

test('a caller that is not the main engine gets 403 ENGINE_EXEC_NOT_MAIN, naming the main engine', async () => {
  const engine = makeEngine({ rule: { allowed: false, main: { instance_id: 'aaaa', name: 'K01' }, from: null } });
  const url = await listen(engine.app);
  for (const [method, route] of [['GET', '/v1/exec/info'], ['POST', '/v1/exec'], ['PUT', '/v1/files?path=/tmp/x&size=0'], ['GET', '/v1/files?path=/tmp/x']]) {
    const answer = await call(`${url}${route}`, JSON_HEADERS, { method, ...(method === 'POST' ? { body: '{"command":"true"}' } : {}) });
    assert.deepEqual([answer.status, answer.body.error], [403, 'ENGINE_EXEC_NOT_MAIN'], `${method} ${route}`);
    assert.match(answer.body.message, /main engine \(K01\)/);
  }
  assert.equal(engine.exec.list().length, 0, 'nothing ran');
});

function fakeMain({ mark = null, self = 'self-id', peers = [] } = {}) {
  return {
    mark: () => mark,
    selfId: () => self,
    named: () => (mark ? { instance_id: mark.instance_id, name: mark.name } : null),
    peerFor: instanceId => peers.find(peer => peer.instance === instanceId) || null,
  };
}
const linksOf = links => ({ linkForToken: tokenId => links.find(link => link.issued_token_id === tokenId) || null });

test('the rule: no main engine marked, any caller may; a marked main is the only caller, by its link', () => {
  const none = createEngineExecRule({ mainEngine: () => fakeMain(), serviceLinks: () => linksOf([{ id: 'l1', name: 'K01', issued_token_id: 5 }]) });
  assert.equal(none.callerMayRunHere(5).allowed, true);
  assert.equal(none.callerMayRunHere(5).from, 'K01');
  assert.equal(none.callerMayRunHere(99).allowed, true, 'a plain token while no main is marked');
  assert.equal(none.thisEngineMayManage().allowed, true);

  const mark = { instance_id: 'main-id', name: 'K01' };
  const links = [{ id: 'l1', name: 'K01', issued_token_id: 5 }, { id: 'l2', name: 'K02', issued_token_id: 6 }, { id: 'l3', name: 'K03', issued_token_id: 7, revoked: true }];
  const marked = createEngineExecRule({ mainEngine: () => fakeMain({ mark, peers: [{ id: 'l1', instance: 'main-id' }] }), serviceLinks: () => linksOf(links) });
  assert.equal(marked.callerMayRunHere(5).allowed, true, 'the link of the main engine');
  assert.equal(marked.callerMayRunHere(6).allowed, false, 'another linked engine');
  assert.equal(marked.callerMayRunHere(7).allowed, false, 'a revoked link');
  assert.equal(marked.callerMayRunHere(99).allowed, false, 'a token that belongs to no link');
  assert.deepEqual(marked.callerMayRunHere(6).main, { instance_id: 'main-id', name: 'K01' });
  assert.deepEqual([marked.thisEngineMayManage().allowed, marked.thisEngineMayManage().main.name], [false, 'K01']);

  // This engine is the main one: its sessions may manage the others, and nobody may manage it.
  const self = createEngineExecRule({ mainEngine: () => fakeMain({ mark: { instance_id: 'self-id', name: 'Me' } }), serviceLinks: () => linksOf(links) });
  assert.equal(self.thisEngineMayManage().allowed, true);
  assert.equal(self.callerMayRunHere(5).allowed, false);

  // The service of the main engine is not there (a test, a very early start): nothing is refused.
  const broken = createEngineExecRule({ mainEngine: () => { throw new Error('no service'); }, serviceLinks: () => linksOf([]) });
  assert.equal(broken.callerMayRunHere(1).allowed, true);
  assert.equal(broken.thisEngineMayManage().allowed, true);
});

test('the switch is a system_state row, on by default, and only a boolean is saved', () => {
  const rows = new Map();
  const db = {
    prepare: sql => ({
      get: key => (rows.has(key) ? { value: rows.get(key) } : undefined),
      run: (key, value) => { rows.set(key, value); },
    }),
  };
  const settings = createEngineExecSettings({ db });
  assert.equal(settings.enabled(), true);
  assert.deepEqual(settings.setEnabled(false), { enabled: false });
  assert.equal(rows.get('engine_exec_v1'), '{"enabled":false}');
  assert.equal(settings.enabled(), false);
  assert.throws(() => settings.setEnabled('no'), error => error.statusCode === 400);
  rows.set('engine_exec_v1', 'garbage');
  assert.equal(settings.enabled(), true);
});

// ── Files ──
const putFile = (query, body, init = {}) => {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return call(`${base}/v1/files?${new URLSearchParams(query)}`, { 'Content-Type': 'application/octet-stream' }, { method: 'PUT', body: data, ...init });
};
const getFile = query => call(`${base}/v1/files?${new URLSearchParams(query)}`);
const leftovers = folder => fs.readdirSync(folder).filter(name => name.includes('.tagent-'));

test('PUT writes the file as the terminal user, atomically, and answers path, bytes and mode', async () => {
  const target = path.join(home, 'put', 'a.txt');
  fs.mkdirSync(path.dirname(target));
  const answer = await putFile({ path: target }, 'hello copy');
  assert.deepEqual(answer.body, { path: fs.realpathSync(path.dirname(target)) + '/a.txt', bytes: 10, mode: 0o644 });
  assert.equal(fs.readFileSync(target, 'utf8'), 'hello copy');
  assert.equal(fs.statSync(target).mode & 0o777, 0o644);
  assert.deepEqual(leftovers(path.dirname(target)), []);
  // It replaces the file; the mode of the old file stays unless one is asked for.
  fs.chmodSync(target, 0o600);
  await putFile({ path: target }, 'second');
  assert.equal(fs.readFileSync(target, 'utf8'), 'second');
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  const asked = await putFile({ path: target, mode: '755' }, 'third');
  assert.equal(asked.body.mode, 0o755);
  assert.equal(fs.statSync(target).mode & 0o777, 0o755);
  assert.deepEqual(leftovers(path.dirname(target)), []);
});

test('PUT takes ~, makes the folders with mkdir=1, writes through a link, and can send an empty file', async () => {
  const missing = await putFile({ path: '~/deep/er/file.txt' }, 'x');
  assert.deepEqual([missing.status, missing.body.error], [404, 'NOT_FOUND']);
  const made = await putFile({ path: '~/deep/er/file.txt', mkdir: '1' }, 'x');
  assert.equal(made.status, 200);
  assert.equal(fs.readFileSync(path.join(home, 'deep/er/file.txt'), 'utf8'), 'x');
  const real = path.join(home, 'real.txt');
  fs.writeFileSync(real, 'old');
  fs.symlinkSync(real, path.join(home, 'link.txt'));
  await putFile({ path: '~/link.txt' }, 'through');
  assert.equal(fs.readFileSync(real, 'utf8'), 'through');
  assert.ok(fs.lstatSync(path.join(home, 'link.txt')).isSymbolicLink(), 'the link stays a link');
  const empty = await putFile({ path: '~/empty.bin' }, Buffer.alloc(0));
  assert.equal(empty.body.bytes, 0);
  assert.equal(fs.statSync(path.join(home, 'empty.bin')).size, 0);
});

test('PUT refuses a relative path, a NUL, a folder, a bad mode and a size that is missing, too large or does not match', async () => {
  assert.equal((await putFile({ path: 'relative.txt' }, 'x')).body.error, 'INVALID_PATH');
  assert.equal((await putFile({ path: `${home}/a\0b` }, 'x')).body.error, 'INVALID_PATH');
  assert.equal((await putFile({ path: '' }, 'x')).body.error, 'INVALID_PATH');
  fs.mkdirSync(path.join(home, 'afolder'));
  assert.deepEqual((await putFile({ path: '~/afolder' }, 'x')).body.error, 'IS_DIRECTORY');
  assert.equal((await putFile({ path: '~/m.txt', mode: '9999' }, 'x')).body.error, 'INVALID_ARGUMENT');
  assert.equal((await putFile({ path: '~/m.txt', mode: 'rwx' }, 'x')).body.error, 'INVALID_ARGUMENT');
  assert.equal(fs.existsSync(path.join(home, 'm.txt')), false);

  // No Content-Length: a chunked body needs size= in the query (what the tunnel of a service link does too).
  const chunked = await call(`${base}/v1/files?path=${encodeURIComponent('~/chunked.txt')}`, { 'Content-Type': 'application/octet-stream' }, {
    method: 'PUT', duplex: 'half', body: new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('abc')); controller.close(); } }),
  });
  assert.equal(chunked.body.error, 'LENGTH_REQUIRED');
  const sized = await call(`${base}/v1/files?path=${encodeURIComponent('~/chunked.txt')}&size=3`, { 'Content-Type': 'application/octet-stream' }, {
    method: 'PUT', duplex: 'half', body: new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('abc')); controller.close(); } }),
  });
  assert.equal(sized.body.bytes, 3);

  // Content-Length and size= must agree, and the bytes must be exactly that many.
  const disagree = await call(`${base}/v1/files?path=${encodeURIComponent('~/d.txt')}&size=9`, {}, { method: 'PUT', body: Buffer.from('abc') });
  assert.equal(disagree.body.error, 'INVALID_ARGUMENT');
});

test('PUT with a body that is shorter or longer than the size leaves nothing behind', async () => {
  const url = new URL(base);
  const raw = (size, body, query = '~/short.txt') => new Promise(resolve => {
    const req = http.request({ host: url.hostname, port: url.port, method: 'PUT', path: `/v1/files?path=${encodeURIComponent(query)}&size=${size}`, headers: { 'Transfer-Encoding': 'chunked' } }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.end(body);
  });
  assert.equal((await raw(10, 'abc')).body.error, 'INCOMPLETE_UPLOAD');
  assert.equal((await raw(2, 'abcdef', '~/long.txt')).body.error, 'SIZE_MISMATCH');
  assert.equal(fs.existsSync(path.join(home, 'short.txt')), false);
  assert.equal(fs.existsSync(path.join(home, 'long.txt')), false);
  assert.deepEqual(leftovers(home), []);
});

test('PUT above the size limit is 413 TOO_LARGE before any byte is read', async () => {
  const engine = makeEngine({ exec: createEngineExec({ shellFor: () => '/bin/sh', maxPutBytes: 8, pingMs: 0 }) });
  const url = await listen(engine.app);
  const answer = await call(`${url}/v1/files?path=${encodeURIComponent('~/big.txt')}`, {}, { method: 'PUT', body: Buffer.alloc(9) });
  assert.deepEqual([answer.status, answer.body.error], [413, 'TOO_LARGE']);
  assert.equal(fs.existsSync(path.join(home, 'big.txt')), false);
});

test('a copy cut off by its caller removes its temporary file', async () => {
  const url = new URL(base);
  const folder = path.join(home, 'cut');
  fs.mkdirSync(folder);
  await new Promise(resolve => {
    const req = http.request({ host: url.hostname, port: url.port, method: 'PUT', path: `/v1/files?path=${encodeURIComponent(path.join(folder, 'part.bin'))}&size=1000000`, headers: { 'Content-Length': '1000000' } });
    req.on('error', () => {});
    req.write(Buffer.alloc(1000));
    setTimeout(() => { req.destroy(); resolve(); }, 150);
  });
  await until(() => fs.readdirSync(folder).length === 0 && main.exec.list().some(run => run.kind === 'put' && run.status === 'failed' && /part\.bin$/.test(run.path)), 'the cut copy left nothing and is recorded');
  assert.equal(fs.existsSync(path.join(folder, 'part.bin')), false);
});

test('GET streams the file with its size; a folder is 400, a missing file 404, a NUL or a relative path 400', async () => {
  const file = path.join(home, 'get.bin');
  const bytes = Buffer.from(Array.from({ length: 200_000 }, (_, index) => index % 251));
  fs.writeFileSync(file, bytes);
  const answer = await fetch(`${base}/v1/files?path=${encodeURIComponent('~/get.bin')}`);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('content-length'), String(bytes.length));
  assert.equal(answer.headers.get('content-type'), 'application/octet-stream');
  assert.ok(Buffer.from(await answer.arrayBuffer()).equals(bytes));
  assert.deepEqual([(await getFile({ path: '~' })).status, (await getFile({ path: '~' })).body.error], [400, 'IS_DIRECTORY']);
  assert.deepEqual([(await getFile({ path: '~/nothing' })).status, (await getFile({ path: '~/nothing' })).body.error], [404, 'NOT_FOUND']);
  assert.equal((await getFile({ path: 'get.bin' })).body.error, 'INVALID_PATH');
  assert.equal((await getFile({ path: `${home}/get.bin\0` })).body.error, 'INVALID_PATH');
  assert.equal((await getFile({})).body.error, 'INVALID_PATH');
  fs.writeFileSync(path.join(home, 'empty.txt'), '');
  assert.equal((await getFile({ path: '~/empty.txt' })).text, '');
  await until(() => main.exec.list().some(run => run.kind === 'get' && run.status === 'exited' && run.bytes === bytes.length), 'the download is recorded');
});

test('a file cannot be read or written where the terminal user has no permission', { skip: process.getuid && process.getuid() === 0 }, async () => {
  const folder = path.join(home, 'locked');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'secret.txt'), 'x');
  fs.chmodSync(folder, 0o000);
  try {
    assert.equal((await getFile({ path: path.join(folder, 'secret.txt') })).body.error, 'PERMISSION_DENIED');
    assert.equal((await putFile({ path: path.join(folder, 'new.txt') }, 'x')).body.error, 'PERMISSION_DENIED');
  } finally { fs.chmodSync(folder, 0o755); }
});

test('every server message of the feature has a Chinese translation', () => {
  const JS = path.join(__dirname, '..', 'public', 'js');
  const sandbox = { TALocalKeys: { get: () => 'zh', set() {} } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n.js', 'i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js']) vm.runInContext(fs.readFileSync(path.join(JS, file), 'utf8'), sandbox);
  const messages = [...Object.values(engineExec.ERRORS), ...Object.values(routes.RELAY_ERRORS)].map(([, message]) => message)
    .concat(['enabled must be true or false', 'The request body is too large', 'The request body is not valid JSON']);
  assert.deepEqual(messages.filter(message => sandbox.I18n.t(message) === message), []);
});
