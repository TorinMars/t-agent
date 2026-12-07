// Run records over HTTP ("Run records" in docs/design/attention-schedule-runs.md): GET /api/attention/:id/runs and /runs/:runId/log with the session and
// tokens (a terminal's own token may read them), `run` in the answer of run now, /v1/attention with the capability attention:runs, the proxy of a
// connected service (/api/remote-servers/:id/attention: forwarded, an older engine 501 ATTENTION_RUNS_UNSUPPORTED, an unreachable one 502), and the
// CLI commands `t-attention runs` and `t-attention log`. The offline copy's 409 is in attention-copy.test.js.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-attention-runs-http-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'attention-runs-http-test-secret-attention-runs-http-test';
fs.mkdirSync(process.env.TASKS_BASE_DIR, { recursive: true });

// The proxy's browser session (the /api gates are tested with the real server.js elsewhere).
const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports(req, res, next) { req.session = { user: { login: 'owner' } }; next(); } };

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const express = require('express');
const db = require('../db');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');
const { defaultService } = require('../services/attention');
const { createAttentionRoutes } = require('../routes/attention');
const { checkTunnelTarget } = require('../lib/service-link-tunnel');

const servers = [];
const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); servers.push(server); });
async function call(method, url, body, headers = {}) {
  const response = await fetch(url, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: response.status, body: parsed };
}

const service = defaultService();
const scripts = [];
const liveLogs = new Map();
service.setSessions({
  check: () => 'gone',
  send: () => false,
  scriptTask: () => 'ok',
  runScript: (taskId, options) => { scripts.push(options); return { terminal_id: `script-${scripts.length}` }; },
  // The log so far of a background run: only run ids that the test has put here.
  liveLog: runId => liveLogs.get(runId) || null,
  removeTerminal: () => true,
});
let local, engine, proxy, cliToken, terminalToken, engineAuth;
const ids = {};

test.before(async () => {
  const localApp = express();
  const routes = createAttentionRoutes({ service });
  localApp.use('/api/attention', routes.bearer);
  localApp.use(express.json());
  localApp.use('/api/attention', routes.router);
  local = await listen(localApp);
  cliToken = service.createToken({ name: 'cli on my laptop' }).token;
  terminalToken = service.issueTerminalToken({ taskId: 1, terminalId: 'agent-1' }).token;

  const engineApp = express();
  engineApp.use('/v1', require('../routes/engine-v1'));
  engine = await listen(engineApp);
  const { token } = createAccessToken(db, { principalId: 'owner' });
  engineAuth = { Authorization: `Bearer ${token}` };
  // An engine of the version before: schedules, no run records.
  const older = express();
  older.get('/v1/info', (req, res) => res.json({ capabilities: ['tasks:read', 'attention:remote', 'attention:schedule'] }));
  older.use('/v1/attention', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Not found' }));
  const olderBase = await listen(older);
  const closed = await listen(express());
  await new Promise(resolve => servers.pop().close(resolve));
  const remote = base => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)').run('owner', base, base, encryptToken(token, process.env.SESSION_SECRET)).lastInsertRowid;
  ids.engine = remote(engine);
  ids.older = remote(olderBase);
  ids.closed = remote(closed);
  const proxyApp = express();
  proxyApp.use(express.json());
  proxyApp.use('/api/remote-servers', require('../routes/remote-servers'));
  proxy = await listen(proxyApp);
});

test.after(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const bearer = token => ({ Authorization: `Bearer ${token}` });
const weekly = { kind: 'repeat', rule: { freq: 'weekly', days: [1], time: '09:00' } };
const RUN_KEYS = ['id', 'kind', 'trigger', 'started_at', 'finished_at', 'outcome', 'exit_code', 'duration_ms', 'missed', 'summary', 'terminal_id', 'run_id', 'has_log', 'log_truncated', 'log_removed'];

test('run now answers the item and its record; the list pages newest first; a terminal token may read them; bad ids and limits', async () => {
  const created = await call('POST', `${local}/api/attention`, { title: 'Weekly review', schedule: weekly }, bearer(cliToken));
  const id = created.body.id;
  const ran = await call('POST', `${local}/api/attention/${id}/run-now`, {});
  assert.equal(ran.status, 200);
  assert.deepEqual(Object.keys(ran.body), ['item', 'run']);
  assert.deepEqual(Object.keys(ran.body.run), RUN_KEYS);
  assert.deepEqual([ran.body.item.runs, ran.body.run.kind, ran.body.run.trigger, ran.body.run.outcome, ran.body.run.summary], [1, 'remind', 'manual', 'ok', 'Reminder fired']);
  for (let index = 0; index < 2; index += 1) await call('POST', `${local}/api/attention/${id}/run-now`, {}, bearer(cliToken));
  const page = await call('GET', `${local}/api/attention/${id}/runs?limit=2`, undefined, bearer(terminalToken));
  assert.equal(page.status, 200);
  assert.deepEqual([page.body.runs.length, page.body.has_more], [2, true]);
  assert.ok(page.body.runs[0].id > page.body.runs[1].id);
  const rest = await call('GET', `${local}/api/attention/${id}/runs?limit=2&before=${page.body.runs[1].id}`);
  assert.deepEqual([rest.body.runs.length, rest.body.has_more, rest.body.runs[0].id], [1, false, ran.body.run.id]);
  assert.deepEqual([(await call('GET', `${local}/api/attention/${id}/runs?limit=0`)).body.error, (await call('GET', `${local}/api/attention/${id}/runs?limit=51`)).status], ['VALIDATION_FAILED', 400]);
  assert.equal((await call('GET', `${local}/api/attention/${id}/runs?before=x`)).status, 400);
  assert.deepEqual([(await call('GET', `${local}/api/attention/999999/runs`)).status, (await call('GET', `${local}/api/attention/abc/runs`)).body.error], [404, 'NOT_FOUND']);
  const noLog = await call('GET', `${local}/api/attention/${id}/runs/${ran.body.run.id}/log`, undefined, bearer(cliToken));
  assert.deepEqual([noLog.status, noLog.body.error], [404, 'LOG_NOT_FOUND']);
  assert.deepEqual((await call('GET', `${local}/api/attention/${id}/runs/999999/log`)).body.error, 'RUN_NOT_FOUND');
  assert.deepEqual((await call('GET', `${local}/api/attention/${id}/runs/x/log`)).body.error, 'RUN_NOT_FOUND');
});

test('a script run: the record and its log, read with a terminal token too; the item and the stream carry no log', async () => {
  const created = await call('POST', `${local}/api/attention`, { title: 'Nightly', then_action: { kind: 'script', task_id: 1, script: 'npm test' } }, bearer(cliToken));
  const ran = await call('POST', `${local}/api/attention/${created.body.id}/run-now`, {});
  assert.deepEqual([ran.body.run.kind, ran.body.run.outcome, ran.body.run.terminal_id, ran.body.run.finished_at], ['script', 'running', `script-${scripts.length}`, null]);
  scripts.at(-1).onEnd({ outcome: 'exit', exit: 1, duration_ms: 900, terminal_id: ran.body.run.terminal_id, log: { log: 'FAIL one test\n', truncated: false, bytes: 14 } });
  const [run] = (await call('GET', `${local}/api/attention/${created.body.id}/runs`)).body.runs;
  assert.deepEqual([run.outcome, run.exit_code, run.duration_ms, run.summary, run.has_log, run.log_truncated], ['failed', 1, 900, 'Script exited 1', true, false]);
  const log = await call('GET', `${local}/api/attention/${created.body.id}/runs/${run.id}/log`, undefined, bearer(terminalToken));
  assert.deepEqual([log.status, log.body], [200, { log: 'FAIL one test\n', truncated: false, bytes: 14 }]);
  const item = await call('GET', `${local}/api/attention/${created.body.id}`);
  assert.doesNotMatch(JSON.stringify(item.body), /FAIL one test/);
  assert.equal((await call('GET', `${local}/api/attention/${created.body.id}/runs/${run.id}/log`, undefined, bearer('tatt_wrong'))).status, 401);
});

test('/v1/attention and the proxy: runs and the log are forwarded; an older engine is 501 ATTENTION_RUNS_UNSUPPORTED; an unreachable one 502', async () => {
  const capabilities = (await call('GET', `${engine}/v1/info`, undefined, engineAuth)).body.capabilities;
  assert.ok(capabilities.includes('attention:runs'));
  for (const target of ['/v1/attention/12/runs?limit=5&before=9', '/v1/attention/12/runs/3/log']) assert.equal(checkTunnelTarget(target), target);
  const created = await call('POST', `${engine}/v1/attention`, { title: 'Engine script', then_action: { kind: 'script', task_id: 1, script: 'make' } }, engineAuth);
  const ran = await call('POST', `${engine}/v1/attention/${created.body.id}/run-now`, {}, engineAuth);
  assert.deepEqual([ran.status, ran.body.run.outcome], [200, 'running']);
  scripts.at(-1).onEnd({ outcome: 'timeout', duration_ms: 1800000, terminal_id: ran.body.run.terminal_id, log: { log: 'step 1\n', truncated: false, bytes: 7 } });
  const v1 = await call('GET', `${engine}/v1/attention/${created.body.id}/runs?limit=1`, undefined, engineAuth);
  assert.deepEqual([v1.status, v1.body.runs[0].outcome, v1.body.runs[0].summary, v1.body.has_more], [200, 'stopped', 'Script stopped after 30 min', false]);
  assert.equal((await call('GET', `${engine}/v1/attention/${created.body.id}/runs`)).status, 401, 'an Engine token is needed');

  const via = `${proxy}/api/remote-servers/${ids.engine}/attention/${created.body.id}`;
  const runs = await call('GET', `${via}/runs?limit=5`);
  assert.deepEqual([runs.status, runs.body.runs.length, runs.body.runs[0].id], [200, 1, v1.body.runs[0].id]);
  const log = await call('GET', `${via}/runs/${v1.body.runs[0].id}/log`);
  assert.deepEqual([log.status, log.body], [200, { log: 'step 1\n', truncated: false, bytes: 7 }]);
  const missing = await call('GET', `${via}/runs/999999/log`);
  assert.deepEqual([missing.status, missing.body.error], [404, 'RUN_NOT_FOUND']);
  assert.deepEqual((await call('GET', `${via}/runs/x/log`)).body.error, 'RUN_NOT_FOUND');
  const remindNow = await call('POST', `${proxy}/api/remote-servers/${ids.engine}/attention`, { title: 'Remote reminder', schedule: weekly });
  const remoteRan = await call('POST', `${proxy}/api/remote-servers/${ids.engine}/attention/${remindNow.body.id}/run-now`, {});
  assert.deepEqual([remoteRan.status, remoteRan.body.run.summary], [200, 'Reminder fired']);

  const older = await call('GET', `${proxy}/api/remote-servers/${ids.older}/attention/3/runs`);
  assert.deepEqual([older.status, older.body.error], [501, 'ATTENTION_RUNS_UNSUPPORTED']);
  assert.equal((await call('GET', `${proxy}/api/remote-servers/${ids.older}/attention/3/runs/1/log`)).body.error, 'ATTENTION_RUNS_UNSUPPORTED');
  assert.equal((await call('GET', `${proxy}/api/remote-servers/${ids.closed}/attention/3/runs`)).status, 502);
});

const CLI = path.resolve(__dirname, '../scripts/t-attention.js');
function cli(args) {
  return new Promise(resolve => {
    const home = fs.mkdtempSync(path.join(root, 'home-'));
    const child = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, HOME: home, TA_ATTENTION_URL: local, TA_ATTENTION_TOKEN: cliToken }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

test('the CLI: t-attention runs prints the records (and --json the answer), t-attention log the output', async () => {
  const created = await call('POST', `${local}/api/attention`, { title: 'CLI script', then_action: { kind: 'script', task_id: 1, script: 'make' } }, bearer(cliToken));
  const ran = await call('POST', `${local}/api/attention/${created.body.id}/run-now`, {});
  scripts.at(-1).onEnd({ outcome: 'exit', exit: 0, duration_ms: 2500, terminal_id: ran.body.run.terminal_id, log: { log: 'all good\n', truncated: false, bytes: 9 } });
  await call('POST', `${local}/api/attention/${created.body.id}/run-now`, {});
  const list = await cli(['runs', String(created.body.id)]);
  assert.equal(list.code, 0, list.stderr);
  const lines = list.stdout.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`^#${ran.body.run.id + 1} \\d\\d-\\d\\d \\d\\d:\\d\\d script \\(run now\\) running \\u00b7 Script running$`));
  assert.match(lines[1], new RegExp(`^#${ran.body.run.id} \\d\\d-\\d\\d \\d\\d:\\d\\d script \\(run now\\) ok \\u00b7 2.5s \\u00b7 Script exited 0 \\u00b7 log$`));
  const paged = await cli(['runs', String(created.body.id), '--limit', '1']);
  assert.match(paged.stdout, new RegExp(`More: t-attention runs ${created.body.id} --before ${ran.body.run.id + 1}`));
  const json = await cli(['runs', String(created.body.id), '--json']);
  assert.deepEqual(Object.keys(JSON.parse(json.stdout)), ['runs', 'has_more']);
  const log = await cli(['log', String(created.body.id), String(ran.body.run.id)]);
  assert.deepEqual([log.code, log.stdout], [0, 'all good\n']);
  const none = await cli(['log', String(created.body.id), String(ran.body.run.id + 1)]);
  assert.equal(none.code, 3, 'not found');
  assert.equal((await cli(['log', String(created.body.id)])).code, 1, 'a usage error');
  const empty = await call('POST', `${local}/api/attention`, { title: 'Never ran' }, bearer(cliToken));
  assert.equal((await cli(['runs', String(empty.body.id)])).stdout.trim(), `No runs of #${empty.body.id} yet`);
});

test('the failed filter lists the failed and stopped runs only; a bad value is 400; the proxy and /v1 pass it on', async () => {
  const created = await call('POST', `${local}/api/attention`, { title: 'Mixed', then_action: { kind: 'script', task_id: 1, script: 'make' } }, bearer(cliToken));
  const results = [{ outcome: 'exit', exit: 0 }, { outcome: 'exit', exit: 2 }, { outcome: 'timeout' }, { outcome: 'exit', exit: 0 }];
  for (const result of results) {
    const ran = await call('POST', `${local}/api/attention/${created.body.id}/run-now`, {});
    scripts.at(-1).onEnd({ ...result, duration_ms: 5, terminal_id: ran.body.run.terminal_id, log: { log: 'x\n', truncated: false, bytes: 2 } });
  }
  const all = (await call('GET', `${local}/api/attention/${created.body.id}/runs`)).body.runs;
  assert.deepEqual(all.map(run => run.outcome), ['ok', 'stopped', 'failed', 'ok']);
  const failed = await call('GET', `${local}/api/attention/${created.body.id}/runs?outcome=failed`, undefined, bearer(terminalToken));
  assert.deepEqual([failed.status, failed.body.runs.map(run => run.outcome), failed.body.has_more], [200, ['stopped', 'failed'], false]);
  const paged = await call('GET', `${local}/api/attention/${created.body.id}/runs?outcome=failed&limit=1`);
  assert.deepEqual([paged.body.runs.map(run => run.outcome), paged.body.has_more], [['stopped'], true]);
  const bad = await call('GET', `${local}/api/attention/${created.body.id}/runs?outcome=ok`);
  assert.deepEqual([bad.status, bad.body.error], [400, 'VALIDATION_FAILED']);
  // /v1 of this engine: the same service.
  const info = (await call('GET', `${engine}/v1/info`, undefined, engineAuth)).body.capabilities;
  assert.ok(info.includes('attention:background-script') && info.includes('attention:sub-daily'));
});

test('the log so far of a background run: running: true while it is open, the stored log after; a run that has no live log is 404 LOG_NOT_FOUND', async () => {
  const sessions = { check: () => 'gone', send: () => false, scriptTask: () => 'ok', runBackground: (taskId, options) => { scripts.push(options); return { run_id: `run_live${scripts.length}` }; }, liveLog: runId => liveLogs.get(runId) || null, removeTerminal: () => true };
  service.setSessions(sessions);
  try {
    const created = await call('POST', `${local}/api/attention`, { title: 'Live', then_action: { kind: 'script', task_id: 1, script: 'make' } }, bearer(cliToken));
    const ran = await call('POST', `${local}/api/attention/${created.body.id}/run-now`, {});
    assert.deepEqual([ran.body.run.outcome, ran.body.run.terminal_id, ran.body.run.run_id], ['running', null, `run_live${scripts.length}`]);
    const runUrl = `${local}/api/attention/${created.body.id}/runs/${ran.body.run.id}/log`;
    assert.equal((await call('GET', runUrl)).body.error, 'LOG_NOT_FOUND', 'nothing yet');
    liveLogs.set(ran.body.run.run_id, { log: 'half done\n', truncated: false, bytes: 10 });
    const live = await call('GET', runUrl, undefined, bearer(terminalToken));
    assert.deepEqual([live.status, live.body], [200, { log: 'half done\n', truncated: false, bytes: 10, running: true }]);
    scripts.at(-1).onEnd({ outcome: 'exit', exit: 0, duration_ms: 5, run_id: ran.body.run.run_id, log: { log: 'half done\nall done\n', truncated: false, bytes: 19 } });
    liveLogs.delete(ran.body.run.run_id);
    const done = await call('GET', runUrl);
    assert.deepEqual(done.body, { log: 'half done\nall done\n', truncated: false, bytes: 19 });
    assert.equal(JSON.stringify((await call('GET', `${local}/api/attention/${created.body.id}/runs`)).body).includes('half done'), false, 'the list has no log');
  } finally {
    service.setSessions({ check: () => 'gone', send: () => false, scriptTask: () => 'ok', runScript: (taskId, options) => { scripts.push(options); return { terminal_id: `script-${scripts.length}` }; }, liveLog: runId => liveLogs.get(runId) || null, removeTerminal: () => true });
  }
});

test('the CLI: t-attention runs --failed asks for the failed and stopped runs', async () => {
  const created = await call('POST', `${local}/api/attention`, { title: 'CLI failed', then_action: { kind: 'script', task_id: 1, script: 'make' } }, bearer(cliToken));
  for (const exit of [0, 3, 0]) {
    const ran = await call('POST', `${local}/api/attention/${created.body.id}/run-now`, {});
    scripts.at(-1).onEnd({ outcome: 'exit', exit, duration_ms: 5, terminal_id: ran.body.run.terminal_id, log: null });
  }
  const failed = await cli(['runs', String(created.body.id), '--failed']);
  assert.equal(failed.code, 0, failed.stderr);
  const lines = failed.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /script \(run now\) failed \u00b7 0\.0s \u00b7 Script exited 3/);
  const paged = await cli(['runs', String(created.body.id), '--failed', '--limit', '1']);
  assert.doesNotMatch(paged.stdout, /More:/, 'one failed run: nothing more');
  assert.equal((await cli(['runs', String(created.body.id), '--failed', '--json'])).code, 0);
});
