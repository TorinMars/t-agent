// The local relay of running commands and copying files (routes/engine-exec.js): /api/engine-exec with the terminal hook token, in front of the real
// Engine API of a linked engine (routes/engine-v1.js, a real token, the real run list and access log). Covers the credential, the engines list, the
// streamed run, Stop, a caller that goes away, the copies in both directions, the refusals of the other engine (switch off, not the main engine, too
// old, offline), the main-engine rule of this engine, the record on both sides, and the page routes. Temporary folders only; harmless commands only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const crypto = require('node:crypto');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-engine-exec-relay-'));
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
process.env.SHELL = '/bin/sh';
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(home, 'tasks');
process.env.SESSION_SECRET = 'engine-exec-relay-test-secret-engine-exec-relay';

const express = require('express');
const routes = require('../routes/engine-exec');
const engineExec = require('../services/engine-exec');
const { createEngineExec, createRunLog, accessAudit } = engineExec;

const servers = [];
function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1');
    server.once('listening', () => { servers.push(server); resolve(`http://127.0.0.1:${server.address().port}`); });
    server.once('error', reject);
  });
}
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

// routes/terminal.js with node-pty replaced, so a terminal's hook token can be read from its environment (the real verifyHookToken checks it).
function loadTerminal() {
  const terminalPath = path.resolve(__dirname, '../routes/terminal.js');
  const shells = [];
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(terminalPath, 'utf8'), {
    module: mod, __dirname: path.dirname(terminalPath), process, console, URL, setInterval, clearInterval, setTimeout, clearTimeout, Buffer,
    require(name) {
      if (name === '../lib/node-pty-runtime') return { repairSpawnHelperPermissions() {} };
      if (name === 'node-pty') return { spawn(shell, args, options) {
        const pty = { options, onData() {}, onExit(fn) { this.exit = fn; }, write() {}, pause() {}, resume() {}, resize() {}, kill() { this.exit && this.exit(); } };
        shells.push(pty);
        return pty;
      } };
      return require(name.startsWith('.') ? path.resolve(path.dirname(terminalPath), name) : name);
    },
  });
  const terminal = mod.exports;
  const { EventEmitter } = require('node:events');
  class Socket extends EventEmitter { readyState = 1; send() {} close() { this.readyState = 3; this.emit('close'); } }
  terminal.open = (taskId, id) => {
    terminal.handleWs(new Socket(), { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=test` }, { login: 'owner' });
    return shells[shells.length - 1];
  };
  return terminal;
}

async function call(url, headers = {}, init = {}) {
  const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20000), ...init });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body, text, headers: response.headers };
}
const JSON_HEADERS = { 'Content-Type': 'application/json' };
async function readRun(response) {
  const text = await response.text();
  const lines = text.split('\n').filter(Boolean).map(line => JSON.parse(line));
  const stream = name => Buffer.concat(lines.filter(line => line.type === name).map(line => Buffer.from(line.data, 'base64'))).toString('utf8');
  return { lines, stdout: stream('stdout'), stderr: stream('stderr'), exit: lines.find(line => line.type === 'exit'), started: lines.find(line => line.type === 'started'), status: response.status };
}

let db;
let terminal;
let hook;
let otherHook;
let token;
let relayBase;
let pageBase;
let engineBase;
let remoteId;
let relayState;
let relayExec;
let accessLog;
const ids = {};
const relayRuns = [];

test.before(async () => {
  db = require('../db');
  const tasks = require('../services/engine-tasks');
  const { createAccessToken } = require('../services/engine-auth');
  const { encryptToken } = require('../lib/token-crypto');
  const { createAccessLog, setAccessLog } = require('../services/access-log');
  accessLog = createAccessLog({ db, log: { warn() {} } });
  setAccessLog(accessLog);

  terminal = loadTerminal();
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const task = tasks.createTask('owner', { title: 'exec work' });
  const row = terminal.createTerminal(task.id, {});
  hook = { task: String(task.id), terminal: row.terminal_id, token: terminal.open(task.id, row.terminal_id).options.env.TA_HOOK_TOKEN };
  const second = terminal.createTerminal(task.id, {});
  otherHook = { task: String(task.id), terminal: second.terminal_id, token: terminal.open(task.id, second.terminal_id).options.env.TA_HOOK_TOKEN };

  // The linked engine: the real Engine API, which runs on the shared engineExec() singleton (its own run list, its audit goes to the access log).
  const engineApp = express();
  engineApp.use(express.json());
  engineApp.use('/v1', require('../routes/engine-v1'));
  engineBase = await listen(engineApp);
  token = createAccessToken(db, { principalId: 'owner' }).token;
  const insert = (owner, name, base, enabled = 1) => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher, enabled) VALUES (?, ?, ?, ?, ?)')
    .run(owner, name, base, encryptToken(token, process.env.SESSION_SECRET), enabled).lastInsertRowid;
  remoteId = insert('owner', 'Studio Mac', engineBase);

  // An engine from before this feature: no /v1/exec and no capability.
  const oldApp = express();
  oldApp.get('/v1/info', (req, res) => res.json({ capabilities: ['files:read'] }));
  ids.old = insert('owner', 'old', await listen(oldApp));
  // An engine whose switch is off, and one that does not take this engine as its main engine.
  const off = routes.createEngineExecEngineRouters({ settings: () => ({ enabled: () => false }), exec: () => createEngineExec({ shellFor: () => '/bin/sh' }) });
  const offApp = express();
  offApp.use((req, res, next) => { req.engineAuth = { tokenId: 1 }; next(); });
  offApp.use('/v1/exec', off.exec);
  offApp.use('/v1/files', off.files);
  ids.off = insert('owner', 'off', await listen(offApp));
  const notMain = routes.createEngineExecEngineRouters({
    settings: () => ({ enabled: () => true }), rule: () => ({ callerMayRunHere: () => ({ allowed: false, main: { instance_id: 'x', name: 'K09' } }) }), exec: () => createEngineExec({ shellFor: () => '/bin/sh' }),
  });
  const notMainApp = express();
  notMainApp.use((req, res, next) => { req.engineAuth = { tokenId: 1 }; next(); });
  notMainApp.use('/v1/exec', notMain.exec);
  notMainApp.use('/v1/files', notMain.files);
  ids.notMain = insert('owner', 'notmain', await listen(notMainApp));
  const closed = await listen(express());
  const port = new URL(closed).port;
  await new Promise(resolve => servers.pop().close(resolve));
  ids.gone = insert('owner', 'gone', `http://127.0.0.1:${port}`);
  insert('owner', 'switched off row', `${engineBase}/`, 0);
  insert('someone-else', 'theirs', `${engineBase}//`);

  // The relay of this engine, with its own run list (the outgoing side) and its own rule.
  relayState = { allowed: true, main: null };
  relayExec = createEngineExec({ runLog: createRunLog({ audit: accessAudit }), shellFor: () => '/bin/sh' });
  const relayApp = express();
  relayApp.use('/api/engine-exec', routes.createEngineExecRelayRouter({
    verifyToken: terminal.verifyHookToken, exec: () => relayExec, rule: () => ({ thisEngineMayManage: () => relayState }),
  }));
  relayApp.use('/api/engine-exec', (req, res) => res.status(418).json({ error: 'PASSED_ON' }));
  relayBase = await listen(relayApp);
  const pageApp = express();
  pageApp.use(express.json());
  pageApp.use('/api/engine-exec', routes.createEngineExecPageRouter({ exec: () => relayExec }));
  pageBase = await listen(pageApp);
  relayRuns.push(relayExec);
});

test.after(async () => {
  if (terminal) terminal.setHookEndpoint(null);
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  if (db) db.close();
});

const hookHeaders = (who = hook) => ({ 'X-T-Agent-Task': who.task, 'X-T-Agent-Terminal': who.terminal, 'X-T-Agent-Token': who.token });
const relayUrl = (route, query = {}) => `${relayBase}/api/engine-exec${route}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`;
const relayRun = (body, query = { engine: String(remoteId) }, init = {}) => fetch(relayUrl('/run', query), { method: 'POST', headers: { ...JSON_HEADERS, ...hookHeaders() }, body: JSON.stringify(body), ...init });
const engineEvents = () => db.prepare("SELECT kind, detail FROM access_events WHERE kind IN ('engine_exec', 'engine_copy') ORDER BY id").all();

test('the engine advertises engine:exec, and its routes need a token', async () => {
  const info = await call(`${engineBase}/v1/info`, { Authorization: `Bearer ${token}` });
  assert.ok(info.body.capabilities.includes('engine:exec'));
  assert.equal((await call(`${engineBase}/v1/exec/info`)).status, 401);
  assert.equal((await call(`${engineBase}/v1/exec/info`, { Authorization: 'Bearer tae_wrong' })).status, 401);
  assert.equal((await call(`${engineBase}/v1/files?path=~`)).status, 401);
  const direct = await call(`${engineBase}/v1/exec/info`, { Authorization: `Bearer ${token}` });
  assert.equal(direct.status, 200);
  assert.equal(direct.body.home, home);
});

test('the tunnel of a service link lets the two path families through', () => {
  const { checkTunnelTarget } = require('../lib/service-link-tunnel');
  for (const target of ['/v1/exec', '/v1/exec/info', '/v1/exec/runs/abc123/stop', `/v1/files?path=${encodeURIComponent('~/a b.txt')}&size=3&mkdir=1&by=task%2012`]) {
    assert.equal(checkTunnelTarget(target), target);
  }
});

test('credential: no terminal headers goes on, a wrong token or another machine is refused, a grant has no scope here', async () => {
  assert.deepEqual((await call(relayUrl('/engines'))).body, { error: 'PASSED_ON' }, 'no headers: passed on to the login gate');
  assert.deepEqual((await call(relayUrl('/engines'), { 'X-T-Agent-Task': hook.task })).body.error, 'ENGINE_EXEC_AUTH_REQUIRED');
  assert.deepEqual((await call(relayUrl('/engines'), { ...hookHeaders(), 'X-T-Agent-Token': 'f'.repeat(64) })).body.error, 'ENGINE_EXEC_AUTH_INVALID');
  assert.equal((await call(relayUrl('/engines'), { ...hookHeaders(), 'X-T-Agent-Task': '999999' })).status, 403);
  // Every route is behind it, including the ones that stream.
  for (const [method, route, query] of [['POST', '/run', { engine: 'x' }], ['PUT', '/files', { engine: 'x', path: '~/a', size: '0' }], ['GET', '/files', { engine: 'x', path: '~/a' }], ['GET', '/runs', { engine: 'x' }], ['POST', '/stop', { engine: 'x', id: 'a' }]]) {
    const answer = await call(relayUrl(route, query), { 'X-T-Agent-Task': hook.task, 'X-T-Agent-Token': 'bad' }, { method });
    assert.equal(answer.status, 401, `${method} ${route}`);
  }
  assert.equal((await call(relayUrl('/engines'), hookHeaders(otherHook))).status, 200, 'the token of another terminal of the same task is its own');
  // A request from another machine is not taken by the relay.
  const app = express();
  app.use('/api/engine-exec', routes.createEngineExecRelayRouter({ verifyToken: terminal.verifyHookToken, isLocal: () => false, rule: () => ({ thisEngineMayManage: () => ({ allowed: true }) }) }));
  app.use((req, res) => res.status(418).json({ error: 'PASSED_ON' }));
  const elsewhere = await listen(app);
  assert.equal((await call(`${elsewhere}/api/engine-exec/engines`, hookHeaders())).body.error, 'PASSED_ON');
  // A scheduled script's grant is refused with its own code.
  const grants = { verify: () => ({ grant: { id: 'g1', task_id: 1, item_title: 'nightly' } }), allows: () => false, noteRefusal() {} };
  const grantApp = express();
  grantApp.use('/api/engine-exec', routes.createEngineExecRelayRouter({ verifyToken: terminal.verifyHookToken, grants, rule: () => ({ thisEngineMayManage: () => ({ allowed: true }) }) }));
  const withGrant = await listen(grantApp);
  const refused = await call(`${withGrant}/api/engine-exec/engines`, { 'X-T-Agent-Grant': 'tsg_x' });
  assert.deepEqual([refused.status, refused.body.error], [403, 'TCLI_GRANT_SCOPE']);
});

test('engines: online, supported, switched off, not allowed, too old and offline are told apart', async () => {
  const answer = await call(relayUrl('/engines'), hookHeaders());
  assert.equal(answer.status, 200);
  const byName = Object.fromEntries(answer.body.engines.map(engine => [engine.name, engine]));
  assert.deepEqual(Object.keys(byName).sort(), ['Studio Mac', 'gone', 'notmain', 'off', 'old']);
  assert.deepEqual([byName['Studio Mac'].online, byName['Studio Mac'].supported, byName['Studio Mac'].disabled, byName['Studio Mac'].allowed, byName['Studio Mac'].home, byName['Studio Mac'].shell], [true, true, false, true, home, 'sh']);
  assert.deepEqual([byName.off.online, byName.off.supported, byName.off.disabled, byName.off.error], [true, true, true, 'ENGINE_EXEC_DISABLED']);
  assert.deepEqual([byName.notmain.online, byName.notmain.supported, byName.notmain.allowed, byName.notmain.error], [true, true, false, 'ENGINE_EXEC_NOT_MAIN']);
  assert.deepEqual([byName.old.online, byName.old.supported, byName.old.error], [true, false, 'ENGINE_EXEC_UNSUPPORTED']);
  assert.deepEqual([byName.gone.online, byName.gone.supported, byName.gone.error], [false, false, 'ENGINE_OFFLINE']);
});

test('run: the answer of the engine is passed on as it comes, by id or by name, and carries the exit code', async () => {
  const response = await relayRun({ command: 'echo first; sleep 0.6; echo second; exit 7', cwd: '~' }, { engine: 'studio mac' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /ndjson/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const firstAt = { time: 0 };
  while (!/first|"stdout"/.test(text)) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value); }
  firstAt.time = Date.now();
  let rest = '';
  for (;;) { const { value, done } = await reader.read(); if (done) break; rest += decoder.decode(value); }
  const lines = (text + rest).split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.ok(Date.now() - firstAt.time >= 300, 'the first line arrived before the command was done');
  assert.equal(lines[0].type, 'started');
  const out = Buffer.concat(lines.filter(line => line.type === 'stdout').map(line => Buffer.from(line.data, 'base64'))).toString();
  assert.equal(out, 'first\nsecond\n');
  assert.deepEqual([lines.at(-1).type, lines.at(-1).code], ['exit', 7]);
  const byId = await readRun(await relayRun({ command: 'echo by id' }));
  assert.equal(byId.stdout, 'by id\n');
});

test('run: the record is on both sides, with who, which engine, the folder, the exit and the bytes', async () => {
  fs.mkdirSync(path.join(home, 'proj'), { recursive: true });
  const run = await readRun(await relayRun({ command: 'printf abc; printf de >&2; exit 2', cwd: '~/proj' }));
  assert.equal(run.exit.code, 2);
  // This engine (the relay): an outgoing run.
  const out = relayExec.list().find(entry => entry.kind === 'exec' && /printf abc/.test(entry.command));
  assert.deepEqual([out.direction, out.engine, out.status, out.code, out.stdout_bytes, out.stderr_bytes, out.cwd], ['out', 'Studio Mac', 'exited', 2, 3, 2, '~/proj']);
  assert.match(out.by, /^task \d+ “exec work”, terminal /);
  // The linked engine: an incoming run, from the link or token name, with the same by-line from the session.
  const incoming = engineExec.engineExec().list().find(entry => entry.kind === 'exec' && /printf abc/.test(entry.command));
  assert.deepEqual([incoming.direction, incoming.status, incoming.code, incoming.stdout_bytes, incoming.cwd], ['in', 'exited', 2, 3, path.join(home, 'proj')]);
  assert.equal(incoming.by, out.by);
  // The access log has one line for each.
  const lines = engineEvents().filter(event => event.kind === 'engine_exec' && /printf abc/.test(event.detail)).map(event => event.detail);
  assert.equal(lines.length, 2);
  assert.ok(lines.some(line => line.startsWith('On Studio Mac, by task ')));
  assert.ok(lines.every(line => line.includes('exit 2') && line.includes('out 3 B, err 2 B')));
});

test('run: Stop through the relay ends the command, and the exit line says stopped', async () => {
  const response = await relayRun({ command: 'sleep 60' });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('\n')) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value); }
  const { id } = JSON.parse(text.split('\n')[0]);
  const listed = await call(relayUrl('/runs', { engine: String(remoteId) }), hookHeaders());
  assert.ok(listed.body.runs.some(entry => entry.id === id && entry.status === 'running'));
  assert.equal((await call(relayUrl('/stop', { engine: String(remoteId), id }), hookHeaders(), { method: 'POST' })).status, 200);
  let rest = '';
  for (;;) { const { value, done } = await reader.read(); if (done) break; rest += decoder.decode(value); }
  const exit = JSON.parse((text + rest).split('\n').filter(Boolean).at(-1));
  assert.deepEqual([exit.type, exit.stopped, exit.signal], ['exit', true, 'SIGTERM']);
  assert.equal((await call(relayUrl('/stop', { engine: String(remoteId), id }), hookHeaders(), { method: 'POST' })).body.error, 'RUN_NOT_RUNNING');
  assert.equal((await call(relayUrl('/stop', { engine: String(remoteId), id: 'bad id' }), hookHeaders(), { method: 'POST' })).body.error, 'INVALID_ARGUMENT');
  await until(() => relayExec.list().find(entry => entry.status === 'stopped' && /sleep 60/.test(entry.command)), 'the outgoing record is stopped');
});

test('run: a caller that goes away ends the command on the other engine', async () => {
  const pidFile = path.join(root, 'relay-gone.pid');
  const controller = new AbortController();
  const response = await relayRun({ command: `echo $$ > ${pidFile}; sleep 60` }, { engine: String(remoteId) }, { signal: controller.signal });
  const reader = response.body.getReader();
  await reader.read();
  const pid = await until(() => { try { return Number(fs.readFileSync(pidFile, 'utf8')) || null; } catch { return null; } }, 'the pid file');
  controller.abort();
  await until(() => !alive(pid), 'the command ended with its caller');
  await until(() => relayExec.list().some(entry => entry.status === 'cancelled'), 'the outgoing record is cancelled');
});

test('run: the time limit and the argument errors of the engine come through', async () => {
  const limited = await readRun(await relayRun({ command: 'sleep 30', timeout_s: 0.3 }));
  assert.deepEqual([limited.exit.timed_out, limited.exit.signal], [true, 'SIGTERM']);
  const missing = await relayRun({ command: 'true', cwd: path.join(home, 'nowhere') });
  assert.deepEqual([missing.status, (await missing.json()).error], [400, 'CWD_NOT_FOUND']);
  assert.equal((await relayRun({})).status, 400);
  assert.deepEqual((await (await relayRun({ command: 'true' }, {})).json()).error, 'ENGINE_REQUIRED');
  assert.deepEqual((await (await relayRun({ command: 'true' }, { engine: 'nobody' })).json()).error, 'ENGINE_NOT_FOUND');
  assert.deepEqual((await (await relayRun({ command: 'true' }, { engine: 'theirs' })).json()).error, 'ENGINE_NOT_FOUND', 'an engine of another owner is not reachable');
});

test('the refusals of the other engine come through with their codes', async () => {
  const disabled = await relayRun({ command: 'true' }, { engine: String(ids.off) });
  assert.deepEqual([disabled.status, (await disabled.json()).error], [403, 'ENGINE_EXEC_DISABLED']);
  const notMain = await relayRun({ command: 'true' }, { engine: String(ids.notMain) });
  const body = await notMain.json();
  assert.deepEqual([notMain.status, body.error], [403, 'ENGINE_EXEC_NOT_MAIN']);
  assert.match(body.message, /K09/);
  const old = await relayRun({ command: 'true' }, { engine: String(ids.old) });
  assert.deepEqual([old.status, (await old.json()).error], [501, 'ENGINE_EXEC_UNSUPPORTED']);
  const gone = await relayRun({ command: 'true' }, { engine: String(ids.gone) });
  assert.deepEqual([gone.status, (await gone.json()).error], [502, 'ENGINE_OFFLINE']);
  const failed = relayExec.list().filter(entry => entry.status === 'failed').map(entry => entry.error);
  assert.ok(['ENGINE_EXEC_DISABLED', 'ENGINE_EXEC_NOT_MAIN', 'ENGINE_EXEC_UNSUPPORTED', 'ENGINE_OFFLINE'].every(code => failed.includes(code)), 'a refused run is recorded too');
  assert.deepEqual((await call(relayUrl('/runs', { engine: String(ids.off) }), hookHeaders())).body.error, 'ENGINE_EXEC_DISABLED');
  assert.deepEqual((await call(relayUrl('/runs', { engine: String(ids.old) }), hookHeaders())).body.error, 'ENGINE_EXEC_UNSUPPORTED');
});

test('this engine must be the main engine (or none is marked) before its sessions manage the others', async () => {
  relayState = { allowed: false, main: { instance_id: 'main-id', name: 'K01' } };
  try {
    for (const [method, route, query] of [['GET', '/engines', {}], ['POST', '/run', { engine: String(remoteId) }], ['PUT', '/files', { engine: String(remoteId), path: '~/n', size: '0' }], ['GET', '/files', { engine: String(remoteId), path: '~/n' }], ['GET', '/runs', { engine: String(remoteId) }], ['POST', '/stop', { engine: String(remoteId), id: 'a' }]]) {
      const answer = await call(relayUrl(route, query), { ...JSON_HEADERS, ...hookHeaders() }, { method, ...(method === 'POST' ? { body: '{"command":"true"}' } : {}) });
      assert.deepEqual([answer.status, answer.body.error], [403, 'ENGINE_EXEC_NOT_MAIN'], `${method} ${route}`);
      assert.match(answer.body.message, /main engine \(K01\)/);
    }
  } finally { relayState = { allowed: true, main: null }; }
});

// ── Files ──
const relayPut = (query, body, init = {}) => call(relayUrl('/files', { engine: String(remoteId), ...query }), { ...hookHeaders(), 'Content-Type': 'application/octet-stream' }, { method: 'PUT', body: Buffer.from(body), ...init });
const relayGet = query => call(relayUrl('/files', { engine: String(remoteId), ...query }), hookHeaders());

test('files: a copy goes to the other engine as the terminal user and comes back, and both sides record it', async () => {
  const content = crypto.randomBytes(300_000);
  const put = await relayPut({ path: '~/relay/copy.bin', mkdir: '1', mode: '640' }, content);
  assert.equal(put.status, 200, put.text);
  assert.deepEqual([put.body.bytes, put.body.mode], [content.length, 0o640]);
  assert.ok(fs.readFileSync(path.join(home, 'relay/copy.bin')).equals(content));
  assert.equal(fs.statSync(path.join(home, 'relay/copy.bin')).mode & 0o777, 0o640);
  const got = await fetch(relayUrl('/files', { engine: String(remoteId), path: '~/relay/copy.bin' }), { headers: hookHeaders() });
  assert.equal(got.headers.get('content-length'), String(content.length));
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(content));
  await until(() => relayExec.list().filter(entry => entry.kind === 'get' && entry.status === 'exited').length >= 1, 'the download is recorded here');
  const outPut = relayExec.list().find(entry => entry.kind === 'put' && entry.direction === 'out');
  assert.deepEqual([outPut.engine, outPut.status, outPut.bytes, outPut.path], ['Studio Mac', 'exited', content.length, '~/relay/copy.bin']);
  assert.match(outPut.by, /^task \d+ /);
  const inPut = engineExec.engineExec().list().find(entry => entry.kind === 'put' && /copy\.bin$/.test(entry.path));
  assert.deepEqual([inPut.direction, inPut.status, inPut.bytes], ['in', 'exited', content.length]);
  const lines = engineEvents().filter(event => event.kind === 'engine_copy').map(event => event.detail);
  assert.ok(lines.some(line => line.startsWith('Copy to Studio Mac, by task ') && line.includes('~/relay/copy.bin') && line.endsWith(`${content.length} B`)), lines.join('\n'));
  assert.ok(lines.some(line => line.startsWith('Copy from ') && line.includes('copy.bin')));
});

test('files: the refusals of the other engine and of the relay come through', async () => {
  assert.equal((await relayGet({ path: '~' })).body.error, 'IS_DIRECTORY');
  assert.equal((await relayGet({ path: '~/missing.bin' })).body.error, 'NOT_FOUND');
  assert.equal((await relayGet({})).body.error, 'INVALID_PATH');
  assert.equal((await relayPut({ path: 'relative' }, 'x')).body.error, 'INVALID_PATH');
  assert.equal((await relayPut({ path: '~/m', mode: 'zz' }, 'x')).body.error, 'INVALID_ARGUMENT');
  assert.equal((await relayPut({ path: '~/nodir/x' }, 'x')).body.error, 'NOT_FOUND');
  const noSize = await call(relayUrl('/files', { engine: String(remoteId), path: '~/n' }), hookHeaders(), { method: 'PUT', duplex: 'half', body: new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('a')); controller.close(); } }) });
  assert.equal(noSize.body.error, 'LENGTH_REQUIRED');
  assert.equal((await call(relayUrl('/files', { engine: String(ids.off), path: '~/n', size: '1' }), hookHeaders(), { method: 'PUT', body: 'x' })).body.error, 'ENGINE_EXEC_DISABLED');
  assert.equal((await call(relayUrl('/files', { engine: String(ids.old), path: '~/n' }), hookHeaders())).body.error, 'ENGINE_EXEC_UNSUPPORTED');
  assert.equal((await call(relayUrl('/files', { engine: String(ids.gone), path: '~/n' }), hookHeaders())).body.error, 'ENGINE_OFFLINE');
});

test('files: a tunnel that takes smaller files, or is down, is told before a byte is sent', async () => {
  const app = express();
  app.use('/api/engine-exec', routes.createEngineExecRelayRouter({
    verifyToken: terminal.verifyHookToken, exec: () => relayExec, rule: () => ({ thisEngineMayManage: () => ({ allowed: true }) }),
    tunnelLimit: () => 4,
  }));
  const url = await listen(app);
  const answer = await call(`${url}/api/engine-exec/files?${new URLSearchParams({ engine: String(remoteId), path: '~/t', size: '10' })}`, hookHeaders(), { method: 'PUT', body: Buffer.alloc(10) });
  assert.deepEqual([answer.status, answer.body.error], [413, 'TOO_LARGE']);
  const down = express();
  down.use('/api/engine-exec', routes.createEngineExecRelayRouter({
    verifyToken: terminal.verifyHookToken, exec: () => relayExec, rule: () => ({ thisEngineMayManage: () => ({ allowed: true }) }), tunnelLimit: () => null,
  }));
  const downUrl = await listen(down);
  const offline = await call(`${downUrl}/api/engine-exec/files?${new URLSearchParams({ engine: String(remoteId), path: '~/t', size: '1' })}`, hookHeaders(), { method: 'PUT', body: 'x' });
  assert.equal(offline.body.error, 'ENGINE_OFFLINE');
  assert.equal(fs.existsSync(path.join(home, 't')), false);
});

test('files: a caller that goes away mid-copy leaves nothing on the other engine', async () => {
  const url = new URL(relayBase);
  const folder = path.join(home, 'relay-cut');
  fs.mkdirSync(folder);
  await new Promise(resolve => {
    const req = http.request({
      host: url.hostname, port: url.port, method: 'PUT', headers: { ...hookHeaders(), 'Content-Length': '5000000' },
      path: `/api/engine-exec/files?${new URLSearchParams({ engine: String(remoteId), path: path.join(folder, 'part.bin') })}`,
    });
    req.on('error', () => {});
    req.write(Buffer.alloc(2000));
    setTimeout(() => { req.destroy(); resolve(); }, 200);
  });
  await until(() => fs.readdirSync(folder).length === 0 && relayExec.list().some(entry => entry.kind === 'put' && entry.status === 'failed' && /part\.bin$/.test(entry.path)), 'nothing was left and the cut copy is recorded');
});

// ── The page ──
test('page: the switch is read and saved, the runs of this engine are listed and Stop works', async () => {
  const state = { enabled: true };
  const app = express();
  app.use(express.json());
  app.use('/api/engine-exec', routes.createEngineExecPageRouter({ settings: () => ({ enabled: () => state.enabled, setEnabled: value => { if (typeof value !== 'boolean') throw new Error('x'); state.enabled = value; return { enabled: value }; } }), exec: () => relayExec }));
  const url = await listen(app);
  assert.deepEqual((await call(`${url}/api/engine-exec/settings`)).body, { enabled: true });
  assert.deepEqual((await call(`${url}/api/engine-exec/settings`, JSON_HEADERS, { method: 'PUT', body: '{"enabled":false}' })).body, { enabled: false });
  assert.equal(state.enabled, false);
  assert.equal((await call(`${url}/api/engine-exec/settings`, JSON_HEADERS, { method: 'PUT', body: '{"enabled":"no"}' })).status, 400);
  const recent = (await call(`${pageBase}/api/engine-exec/recent`)).body.runs;
  assert.ok(recent.length > 3);
  assert.ok(recent.every(entry => !('output' in entry) && !('data' in entry)));
  assert.equal((await call(`${pageBase}/api/engine-exec/recent/nothere/stop`, {}, { method: 'POST' })).body.error, 'RUN_NOT_FOUND');
  assert.equal((await call(`${pageBase}/api/engine-exec/recent/${recent.find(entry => entry.status !== 'running').id}/stop`, {}, { method: 'POST' })).body.error, 'RUN_NOT_RUNNING');
});

test('page: the real switch is the default, stored under engine_exec_v1, and the real Engine API follows it', async () => {
  const settings = require('../services/engine-exec-settings').engineExecSettings();
  assert.equal(settings.enabled(), true);
  settings.setEnabled(false);
  try {
    assert.equal(db.prepare("SELECT value FROM system_state WHERE key = 'engine_exec_v1'").get().value, '{"enabled":false}');
    const answer = await call(`${engineBase}/v1/exec/info`, { Authorization: `Bearer ${token}` });
    assert.deepEqual([answer.status, answer.body.error], [403, 'ENGINE_EXEC_DISABLED']);
    const files = await call(`${engineBase}/v1/files?path=~`, { Authorization: `Bearer ${token}` });
    assert.equal(files.body.error, 'ENGINE_EXEC_DISABLED');
  } finally { settings.setEnabled(true); }
  assert.equal((await call(`${engineBase}/v1/exec/info`, { Authorization: `Bearer ${token}` })).status, 200);
});
