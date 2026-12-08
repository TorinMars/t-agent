// scripts/tcli.js `report` group (scripts/tcli-report.js), spawned as a terminal would run it, against the report relay on loopback
// (routes/tcli-report.js over an in-memory agent reports service): bug and request (flags, files, stdin), a repeat, list with its filters, show, update,
// rm --yes, --json, the exit codes, the terminal credential and the refusal of a scheduled script. Its output is what the skill and the help promise.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { createAgentReports } = require('../services/agent-reports');
const { createReportRelayRouter } = require('../routes/tcli-report');
const { createScheduleGrants, hashScript } = require('../services/schedule-grants');

const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const TOKENS = { 'term-a': 'a'.repeat(64), 'term-b': 'b'.repeat(64) };
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-report-'));

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE engine_identity (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT, user_id TEXT);
  CREATE TABLE task_terminals (task_id INTEGER NOT NULL, terminal_id TEXT NOT NULL, agent TEXT, PRIMARY KEY (task_id, terminal_id));
`);
db.prepare("INSERT INTO tasks (id, title, user_id) VALUES (12, 'Work', 'owner')").run();
db.prepare("INSERT INTO task_terminals (task_id, terminal_id, agent) VALUES (12, 'term-a', 'claude'), (12, 'term-b', 'codex')").run();
const changes = [];
const service = createAgentReports({
  db, engine: () => ({ id: 'eng-T01', name: 'T01' }), version: () => '2.223.0', platform: () => 'darwin', settingChanged: group => changes.push(group),
});
const grants = createScheduleGrants({ db });
let base;
let server;

test.before(async () => {
  const app = express();
  app.use('/api/tcli', createReportRelayRouter({
    db, reports: () => service, grants, verifyToken: (task, terminal, token) => task === 12 && TOKENS[terminal] === token,
  }));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(work, { recursive: true, force: true }); });

function terminalEnv(terminal = 'term-a', overrides = {}) {
  return { PATH: process.env.PATH, HOME: work, TA_HOOK_URL: `${base}/hooks/terminal-activity?task=12&terminal=${terminal}`, TA_HOOK_TOKEN: TOKENS[terminal], ...overrides };
}
function run(args, { env = terminalEnv(), cwd = work, input } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd });
    const out = []; const err = [];
    child.stdout.on('data', c => out.push(c));
    child.stderr.on('data', c => err.push(c));
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}
const idOf = result => /\b(r-[0-9a-f]{8})\b/.exec(result.out)[1];

test('outside a T-Agent terminal: exit 2 with one clear line, after the usage checks', async () => {
  const env = { PATH: process.env.PATH, HOME: work };
  const result = await run(['report', 'list'], { env });
  assert.equal(result.code, 2);
  assert.match(result.err, /tcli works inside a T-Agent terminal/);
  assert.equal((await run(['report', 'bug', 'a title'], { env })).code, 1, 'a missing --body is a usage error first');
  assert.equal((await run(['report', 'bug', 'a title', '--body', 'x'], { env })).code, 2);
});

test('help: tcli report help documents every command, the fields, the rules and the exit codes; the top help has the group', async () => {
  const help = await run(['report', 'help'], { env: { PATH: process.env.PATH } });
  assert.equal(help.code, 0);
  for (const phrase of ['tcli report bug', 'tcli report request', 'tcli report list', 'tcli report show <id>', 'tcli report update <id>', 'tcli report rm <id> --yes', '--body-file F', '--expected', '--steps', '--area', '--severity',
    '--command', '--exit-code', '--error', '--status S', '--kind K', '--since 7d', '--mine', '--fixed-in', '--duplicate-of', '--note', 'deduplicated', 'REPORT_HAS_SECRET', 'REPORT_TOO_MANY',
    'Not for problems in the user\'s', 'Examples', 'Exit codes']) assert.ok(help.out.includes(phrase), phrase);
  const top = await run(['help'], { env: { PATH: process.env.PATH } });
  assert.match(top.out, /report\s+report a problem in T-Agent itself/);
  assert.equal((await run(['report', 'list', '--help'])).out, help.out);
  const bare = await run(['report']);
  assert.equal(bare.code, 1);
  assert.match(bare.err, /tcli report: tell the T-Agent developers/);
});

test('the whole session: report a bug, the same bug again, a request, list, show, update, rm', async () => {
  const made = await run(['report', 'bug', 'oss put fails on a space in the key', '--body', 'put refuses a key with a space', '--expected', 'it uploads', '--steps', '1. tcli oss put a.txt "my dir/a.txt"',
    '--area', 'tcli oss', '--severity', 'high', '--command', "tcli oss put a.txt 'my dir/a.txt'", '--exit-code', '1', '--error', 'tcli: INVALID_KEY']);
  assert.equal(made.code, 0, made.err);
  assert.match(made.out, /^Reported r-[0-9a-f]{8} \(bug, open\)\./);
  const id = idOf(made);
  assert.deepEqual(changes.filter(group => group === 'agent-reports').length, 1);

  const again = await run(['report', 'bug', 'OSS put fails on a space in the key!', '--body', 'again', '--area', 'TCLI OSS'], { env: terminalEnv('term-b') });
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /^Deduplicated: already reported as r-[0-9a-f]{8} \(bug, open\); counted again, seen 2 times/);
  assert.equal(idOf(again), id);

  const wish = await run(['report', 'request', 'tcli notify', 'with', 'an', 'image', '--body', 'send a screenshot with the message', '--area', 'tcli notify']);
  assert.equal(wish.code, 0, wish.err);
  assert.match(wish.out, /\(request, open\)/);
  const wishId = idOf(wish);

  const list = await run(['report', 'list']);
  assert.equal(list.code, 0);
  const lines = list.out.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`^${wishId}  request  open       x1    tcli notify  tcli notify with an image  T01  \\w+$`));
  assert.match(lines[1], new RegExp(`^${id}  bug      open       x2    tcli oss     oss put fails on a space in the key  T01  \\w+$`));

  const mine = await run(['report', 'list', '--mine'], { env: terminalEnv('term-b') });
  assert.deepEqual(mine.out.trim().split('\n').map(line => line.split(' ')[0]), [id], 'term-b only repeated the bug');
  assert.match((await run(['report', 'list', '--kind', 'request', '--area', 'NOTIFY'])).out, new RegExp(`^${wishId}`));
  assert.equal((await run(['report', 'list', '--kind', 'bug', '--area', 'notify'])).out.trim(), 'No reports.');
  assert.equal((await run(['report', 'list', '--since', '1h'])).out.trim().split('\n').length, 2);

  const json = JSON.parse((await run(['report', 'list', '--json'])).out);
  assert.equal(json.total, 2);
  assert.deepEqual(json.reports.map(item => item.id), [wishId, id]);

  const show = await run(['report', 'show', id]);
  assert.equal(show.code, 0);
  for (const phrase of [`${id}  bug  open  severity high  seen 2x`, 'oss put fails on a space in the key', 'area      tcli oss', 'engine    T01', 'T-Agent   2.223.0', 'platform  darwin', 'task      12', 'terminal  term-a', 'agent     claude',
    'What happened', 'put refuses a key with a space', 'Expected', 'Command', "tcli oss put a.txt 'my dir/a.txt'", 'Exit code  1', 'Error', 'tcli: INVALID_KEY', 'Occurrences (the last 2 of 2)', 'T01 task 12 terminal term-b']) {
    assert.ok(show.out.includes(phrase), `${phrase}\n${show.out}`);
  }
  const showJson = JSON.parse((await run(['report', 'show', id, '--json'])).out);
  assert.equal(showJson.engine.name, 'T01');
  assert.equal(showJson.agent, 'claude');
  assert.equal(showJson.exit_code, 1);

  const accepted = await run(['report', 'update', id, '--status', 'accepted', '--note', 'looking at it']);
  assert.equal(accepted.code, 0, accepted.err);
  assert.equal(accepted.out.trim(), `Updated ${id}: accepted`);
  const fixed = await run(['report', 'update', id, '--fixed-in', '2.223.0', '--note', 'The key check allows a space.']);
  assert.equal(fixed.out.trim(), `Updated ${id}: fixed in 2.223.0`);
  assert.equal((await run(['report', 'update', wishId, '--duplicate-of', id])).out.trim(), `Updated ${wishId}: duplicate of ${id}`);
  const after = await run(['report', 'show', id]);
  assert.match(after.out, /bug {2}fixed in 2\.223\.0 {2}severity high/);
  assert.match(after.out, /Resolution\n {2}The key check allows a space\./);
  assert.match(after.out, /History\n.*open -> accepted {2}by T01 task 12 terminal term-a\n {6}looking at it\n.*accepted -> fixed/);
  assert.equal((await run(['report', 'list'])).out.trim(), 'No reports.', 'fixed and duplicate are closed');
  assert.equal((await run(['report', 'list', '--status', 'all'])).out.trim().split('\n').length, 2);
  assert.match((await run(['report', 'list', '--status', 'fixed'])).out, new RegExp(`^${id}  bug      fixed`));

  // A closed report is not counted again: the same bug is a new report.
  const fresh = await run(['report', 'bug', 'oss put fails on a space in the key', '--body', 'back again', '--area', 'tcli oss']);
  assert.match(fresh.out, /^Reported /);
  assert.notEqual(idOf(fresh), id);

  const rmNo = await run(['report', 'rm', id]);
  assert.equal(rmNo.code, 1);
  assert.match(rmNo.err, /rm needs --yes/);
  const rm = await run(['report', 'rm', id, '--yes']);
  assert.equal(rm.code, 0);
  assert.equal(rm.out.trim(), `Removed ${id}`);
  const gone = await run(['report', 'show', id]);
  assert.equal(gone.code, 3);
  assert.match(gone.err, /No report .* \(REPORT_NOT_FOUND\)/);
});

test('long text from --body-file and from stdin; the title may be several words', async () => {
  const file = path.join(work, 'body.md');
  fs.writeFileSync(file, '# What happened\nThe list was empty.\n');
  const fromFile = await run(['report', 'bug', 'list is', 'empty', '--body-file', 'body.md', '--error-file', 'body.md']);
  assert.equal(fromFile.code, 0, fromFile.err);
  const id = idOf(fromFile);
  const shown = JSON.parse((await run(['report', 'show', id, '--json'])).out);
  assert.equal(shown.title, 'list is empty');
  assert.equal(shown.body, '# What happened\nThe list was empty.');
  assert.equal(shown.error, shown.body);
  const piped = await run(['report', 'request', 'read from stdin', '--body-file', '-'], { input: 'I want a pipe.\nSecond line.\n' });
  assert.equal(piped.code, 0, piped.err);
  assert.equal(JSON.parse((await run(['report', 'show', idOf(piped), '--json'])).out).body, 'I want a pipe.\nSecond line.');
  const dash = await run(['report', 'request', 'dash means stdin', '--body', '-'], { input: 'also from stdin' });
  assert.equal(dash.code, 0, dash.err);
  const two = await run(['report', 'request', 'two from stdin', '--body', '-', '--steps', '-'], { input: 'x' });
  assert.equal(two.code, 1);
  assert.match(two.err, /Only one text can come from stdin/);
  const both = await run(['report', 'request', 'both ways', '--body', 'a', '--body-file', 'body.md']);
  assert.equal(both.code, 1);
  assert.match(both.err, /not both/);
  const missing = await run(['report', 'request', 'no file', '--body-file', 'nope.md']);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /Cannot read .*nope\.md/);
});

test('usage errors exit 1 before anything is sent', async () => {
  for (const args of [
    ['report', 'bug'], ['report', 'bug', 'title only'], ['report', 'bug', 'title', '--body', '   '], ['report', 'bug', 'title', '--body', 'x', '--exit-code', 'abc'],
    ['report', 'bug', 'title', '--body', 'x', '--nope', '1'], ['report', 'show'], ['report', 'show', 'a', 'b'], ['report', 'update', 'r-00000000'], ['report', 'rm'], ['report', 'list', 'extra'],
    ['report', 'frobnicate'],
  ]) {
    const result = await run(args);
    assert.equal(result.code, 1, args.join(' '));
    assert.match(result.err, /^tcli: /);
  }
});

test('the server refuses what the rules forbid: bad values, too large, a secret; each exit 1 with its code, --json carries the error', async () => {
  const severity = await run(['report', 'bug', 'bad severity', '--body', 'x', '--severity', 'urgent']);
  assert.equal(severity.code, 1);
  assert.match(severity.err, /severity: must be low, normal, high \(INVALID_REPORT\)/);
  const long = await run(['report', 'bug', 'x'.repeat(201), '--body', 'x']);
  assert.equal(long.code, 1);
  assert.match(long.err, /\(REPORT_TOO_LARGE\)/);
  const secret = await run(['report', 'bug', 'leaky', '--body', 'x', '--error', 'failed with sk-live-ABCDEFGHIJKLMNOPQRSTUVWX1234']);
  assert.equal(secret.code, 1);
  assert.match(secret.err, /error: the text still holds a value that looks like a secret .* \(REPORT_HAS_SECRET\)/);
  assert.ok(!secret.err.includes('sk-live-ABCDEFGHIJKLMNOPQRSTUVWX1234'), 'the secret is not echoed');
  const json = JSON.parse((await run(['report', 'bug', 'leaky', '--body', 'x', '--error', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', '--json'])).err);
  assert.equal(json.error, 'REPORT_HAS_SECRET');
  assert.equal(json.exit, 1);
  assert.equal((await run(['report', 'list', '--status', 'weird'])).code, 1);
  assert.equal((await run(['report', 'list', '--since', 'soon'])).code, 1);
  assert.equal((await run(['report', 'update', 'r-00000000', '--status', 'open'])).code, 3);
  assert.equal((await run(['report', 'update', 'nope', '--status', 'open'])).code, 3);
  assert.equal((await run(['report', 'update', 'r-00000000', '--status', 'open', '--json'])).code, 3);
  const noDup = await run(['report', 'bug', 'to duplicate', '--body', 'x']);
  assert.equal((await run(['report', 'update', idOf(noDup), '--status', 'duplicate'])).code, 1);
  assert.equal((await run(['report', 'update', idOf(noDup), '--status', 'fixed', '--fixed-in', 'soon'])).code, 1);
});

test('the relay: server-set fields come from the token, never from the body; a wrong token, no token and a schedule grant are refused', async () => {
  const call = (route, { method = 'POST', body, headers } = {}) => fetch(`${base}/api/tcli/report${route}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const own = { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-b', 'X-T-Agent-Token': TOKENS['term-b'] };
  const answer = await (await call('/create', {
    headers: own,
    body: { kind: 'request', title: 'forged fields', body: 'x', id: 'r-deadbeef', engine: { id: 'evil', name: 'Evil' }, task_id: 99, terminal_id: 'term-a', status: 'fixed', count: 9, t_agent_version: '0.0.1', agent: 'nobody' },
  })).json();
  assert.equal(answer.deduplicated, false);
  const report = answer.report;
  assert.notEqual(report.id, 'r-deadbeef');
  assert.deepEqual([report.engine.id, report.task_id, report.terminal_id, report.status, report.count, report.t_agent_version, report.agent], ['eng-T01', 12, 'term-b', 'open', 1, '2.223.0', 'codex']);

  const wrong = await call('/list', { method: 'GET', headers: { ...own, 'X-T-Agent-Token': 'x'.repeat(64) } });
  assert.equal(wrong.status, 403);
  assert.equal((await wrong.json()).error, 'TCLI_AUTH_INVALID');
  const other = await call('/list', { method: 'GET', headers: { ...own, 'X-T-Agent-Terminal': 'term-a' } });
  assert.equal(other.status, 403, 'another terminal\'s token');
  const partial = await call('/list', { method: 'GET', headers: { 'X-T-Agent-Task': '12' } });
  assert.equal(partial.status, 401);
  assert.equal((await partial.json()).error, 'TCLI_AUTH_REQUIRED');
  const bare = await call('/list', { method: 'GET' });
  assert.equal(bare.status, 404, 'without the terminal headers the request goes on to the rest of the server');

  const { grant } = grants.ensure({ ownerInstance: 'eng-T01', itemId: 5, itemTitle: 'Nightly', taskId: 12, scriptHash: hashScript('echo hi') });
  const scheduled = await call('/list', { method: 'GET', headers: { 'X-T-Agent-Grant': grants.tokenFor(grant.id) } });
  assert.equal(scheduled.status, 403);
  const refused = await scheduled.json();
  assert.equal(refused.error, 'TCLI_GRANT_SCOPE');
  assert.match(refused.message, /not allowed to use tcli report/);

  assert.equal((await call('/nothing', { headers: own, body: {} })).status, 404);
  const rm = await call('/rm', { headers: own, body: { id: report.id } });
  assert.equal(rm.status, 400);
  assert.equal((await rm.json()).error, 'CONFIRM_REQUIRED');
  const huge = await call('/create', { headers: own, body: { kind: 'bug', title: 'huge', body: 'x'.repeat(300 * 1024) } });
  assert.equal(huge.status, 413);
  const broken = await fetch(`${base}/api/tcli/report/create`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...own }, body: '{not json' });
  assert.equal(broken.status, 400);
  assert.equal((await broken.json()).error, 'INVALID_REPORT');
});

test('a terminal makes at most 30 new reports in a day: REPORT_TOO_MANY, exit 1', async () => {
  const headers = { 'Content-Type': 'application/json', 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': TOKENS['term-a'] };
  const make = n => fetch(`${base}/api/tcli/report/create`, { method: 'POST', headers, body: JSON.stringify({ kind: 'bug', title: `flood ${n}`, body: 'x' }) });
  let refused = null;
  for (let n = 0; n < 40 && !refused; n += 1) { const res = await make(n); if (res.status === 429) refused = res; }
  assert.ok(refused, 'refused before 40');
  assert.equal((await refused.json()).error, 'REPORT_TOO_MANY');
  const cli = await run(['report', 'bug', 'one more flood', '--body', 'x']);
  assert.equal(cli.code, 1);
  assert.match(cli.err, /\(REPORT_TOO_MANY\)/);
  assert.equal((await run(['report', 'bug', 'flood 1', '--body', 'x'])).code, 0, 'a repeat is still counted');
});
