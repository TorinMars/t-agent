// `tcli notebook` (scripts/tcli-notebook.js) and its relay (routes/tcli-notebook.js; "tcli notebook" in docs/design/shell-notebook.md): the credential
// gate, then the CLI spawned as a terminal runs it against the relay router over the real task, terminal and notebook modules with a real shell, in a
// temporary data folder and HOME. Covers naming a task, a notebook and a cell, every command, `run --wait`, the refusals and the exit codes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tcli-notebook-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'tcli-notebook-test-secret-tcli-notebook-test-secret';
process.env.HOME = path.join(root, 'home');
process.env.ZDOTDIR = process.env.HOME;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.HOME, '.zshrc'), '');
fs.writeFileSync(path.join(process.env.HOME, '.bash_profile'), '');
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_SESSION_NAME', 'TA_PEER_URL', 'TA_TCLI', 'TA_SCHEDULE_TOKEN']) delete process.env[name];
fs.mkdirSync(process.env.TASKS_BASE_DIR, { recursive: true });

const express = require('express');
const db = require('../db');
const terminal = require('../routes/terminal');
const engineTasks = require('../services/engine-tasks');
const { getNotebookKernels } = require('../services/notebook-kernels');
const { createNotebookRelayRouter } = require('../routes/tcli-notebook');

const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const TOKEN = 'e'.repeat(64);
const moving = new Set();
let base;
let otherBase;
const servers = [];
const listen = app => new Promise(resolve => { const server = http.createServer(app); servers.push(server); server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); });

let task;
let other;
let stranger;
let caller; // the terminal the command runs in

test.before(async () => {
  const app = express();
  app.use('/api/tcli', createNotebookRelayRouter({ verifyToken: (taskId, terminalId, token) => token === TOKEN, isMoving: id => moving.has(Number(id)), publicAddress: () => null }));
  app.use((req, res) => res.status(418).json({ passed_on: true }));
  base = await listen(app);
  const away = express();
  away.use('/api/tcli', createNotebookRelayRouter({ isLocal: () => false }));
  away.use((req, res) => res.status(418).json({ passed_on: true }));
  otherBase = await listen(away);
  task = engineTasks.createTask('owner', { title: 'Notebook command' });
  other = engineTasks.createTask('owner', { title: 'Second task' });
  stranger = engineTasks.createTask('someone-else', { title: 'Not mine' });
  caller = terminal.createTerminal(task.id, {}).terminal_id;
});

test.after(async () => {
  terminal.shutdownTerminals();
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); })));
  db.close();
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a shell that is still ending */ }
});

const env = (terminalId = caller, taskId = task.id) => ({ PATH: process.env.PATH, HOME: process.env.HOME, TA_HOOK_URL: `${base}/hooks/terminal-activity?task=${taskId}&terminal=${terminalId}`, TA_HOOK_TOKEN: TOKEN });
function tcli(args, { input, environment = env() } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, 'notebook', ...args], { env: environment, cwd: root });
    const out = []; const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? undefined : input);
  });
}
async function ok(args, options) {
  const result = await tcli(args, options);
  assert.equal(result.code, 0, `tcli notebook ${args.join(' ')} -> ${result.code}: ${result.err}${result.out}`);
  assert.ok(!result.out.includes(TOKEN) && !result.err.includes(TOKEN));
  return result;
}
const json = async (args, options) => JSON.parse((await ok([...args, '--json'], options)).out);
async function refused(args, exit, pattern, options) {
  const result = await tcli(args, options);
  assert.equal(result.code, exit, `tcli notebook ${args.join(' ')} -> ${result.code}: ${result.err}${result.out}`);
  if (pattern) assert.match(result.err + result.out, pattern);
  assert.ok(!result.err.includes(TOKEN));
  return result;
}
const api = async (method, route, body) => {
  const response = await fetch(`${base}/api/tcli/notebooks${route}`, {
    method, headers: { 'X-T-Agent-Task': String(task.id), 'X-T-Agent-Terminal': caller, 'X-T-Agent-Token': TOKEN, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 500; i += 1) { if (await check()) return; await sleep(30); }
  throw new Error(`timed out waiting for ${what}`);
}
const cellsOf = async (ref, extra = []) => (await json(['show', ref, ...extra])).cells;

test('the gate: the terminal credential and this machine only, and no scheduled script', async () => {
  assert.equal((await fetch(`${base}/api/tcli/notebooks/list`)).status, 418);
  const headers = { 'X-T-Agent-Task': String(task.id), 'X-T-Agent-Terminal': caller, 'X-T-Agent-Token': TOKEN };
  assert.equal((await fetch(`${otherBase}/api/tcli/notebooks/list`, { headers })).status, 418);
  assert.equal((await fetch(`${base}/api/tcli/notebooks/list`, { headers: { 'X-T-Agent-Task': String(task.id) } })).status, 401);
  assert.equal((await fetch(`${base}/api/tcli/notebooks/list`, { headers: { ...headers, 'X-T-Agent-Token': 'f'.repeat(64) } })).status, 403);
  await refused(['list'], 2, /token is not valid/, { environment: { ...env(), TA_HOOK_TOKEN: 'f'.repeat(64) } });
  await refused(['list'], 2, /T-Agent terminal/, { environment: { PATH: process.env.PATH } });
  const grant = await fetch(`${base}/api/tcli/notebooks/list`, { headers: { 'X-T-Agent-Grant': `tsg_${'a'.repeat(40)}` } });
  assert.equal(grant.status, 403);
});

test('new, list and show: the task of the terminal or another one of the person, the notebook by id, title or path', async () => {
  assert.match((await ok(['list'])).out, /has no notebook/);
  const created = await json(['new', 'Release check']);
  assert.equal(created.path, 'notebooks/Release-check.ipynb');
  assert.equal(created.existing, false);
  assert.equal(created.page_link, `${base}/h5?openTerminal=local:${task.id}:${created.id}`);
  assert.match(created.link, /\/open\?to=/);
  assert.ok(fs.existsSync(path.join(task.work_dir, created.path)));
  for (const ref of [created.id, 'Release check', 'release CHECK', created.path, `./${created.path}`, path.join(task.work_dir, created.path)]) {
    assert.equal((await json(['show', ref])).id, created.id, ref);
  }
  const listed = await json(['list']);
  assert.deepEqual(listed.notebooks, [{ id: created.id, title: 'Release check', path: created.path, kernel: 'stopped', cells: 1 }]);
  assert.match((await ok(['show', 'Release check'])).out, /kernel stopped \(\w+\)\n#1 {2}[0-9a-f]+ {2}code {2}idle/);

  // Files that are not open, and opening one.
  fs.writeFileSync(path.join(task.work_dir, 'notebooks', 'spare.ipynb'), '');
  assert.deepEqual((await json(['list', '--files'])).files, ['notebooks/spare.ipynb']);
  const opened = await json(['new', '--file', 'notebooks/spare.ipynb']);
  assert.equal(opened.title, 'spare');
  assert.match((await ok(['new', '--file', 'notebooks/spare.ipynb'])).out, /^Already open /);
  await refused(['new', '--file', '../outside.ipynb'], 1, /INVALID_NOTEBOOK_PATH/);

  // Another task, by id and by title.
  const second = await json(['new', 'Elsewhere', '--task', 'second task']);
  assert.equal(second.task_id, Number(other.id));
  assert.equal((await json(['show', 'Elsewhere', '--task', String(other.id)])).id, second.id);
  await refused(['show', 'Elsewhere'], 3, /NOTEBOOK_NOT_FOUND/);
  await refused(['list', '--task', String(stranger.id)], 3, /TASK_NOT_FOUND/);
  await refused(['list', '--task', 'Not mine'], 3, /TASK_NOT_FOUND/);
  assert.equal((await api('GET', `/t/${stranger.id}/${second.id}`)).status, 404);
  engineTasks.createTask('owner', { title: 'Twice' });
  engineTasks.createTask('owner', { title: 'Twice' });
  await refused(['list', '--task', 'Twice'], 1, /TASK_AMBIGUOUS/);

  // An ambiguous title lists the candidates.
  const twinA = await json(['new', 'Twin']);
  const twinB = await json(['new', 'Twin']);
  const answer = await refused(['show', 'Twin'], 1, /NOTEBOOK_AMBIGUOUS/);
  assert.ok(answer.err.includes(twinA.id) && answer.err.includes(twinB.id));
  const asJson = JSON.parse((await tcli(['show', 'Twin', '--json'])).err);
  assert.equal(asJson.error, 'NOTEBOOK_AMBIGUOUS');
  assert.equal(asJson.candidates.length, 2);
});

test('cells: add, set, type, move and rm, from arguments, a file and stdin, with ids and places', async () => {
  const nb = (await json(['new', 'Cells'])).id;
  const [first] = await cellsOf(nb);
  const events = [];
  const unsubscribe = getNotebookKernels().subscribe(task, nb, text => events.push(JSON.parse(text)));

  const zhSource = '# \u4e2d\u6587 \u6ce8\u91ca\necho "\u4f60\u597d"';
  const added = await json(['cell', 'add', nb], { input: `${zhSource}\r\n` });
  assert.equal(added.place, 2);
  const file = path.join(root, 'cell.sh');
  fs.writeFileSync(file, 'echo from-file\n\n');
  const fromFile = await json(['cell', 'add', nb, '--file', file, '--at', '1']);
  const note = await json(['cell', 'add', nb, '--markdown', '--source', '## Title\n', '--before', first.id]);
  const last = await json(['cell', 'add', nb, '--source', '--version', '--after', added.id]);
  let cells = await cellsOf(nb);
  assert.deepEqual(cells.map(cell => cell.id), [fromFile.id, note.id, first.id, added.id, last.id]);
  assert.equal(cells[3].source, zhSource, 'CR LF becomes LF and the last newline goes');
  assert.equal(cells[0].source, 'echo from-file\n', 'only one newline goes');
  assert.equal(cells[1].source, '## Title\n', '--source is taken as given');
  assert.equal(cells[1].type, 'markdown');
  assert.equal(events.filter(event => event.type === 'ops')[0].by, `tcli:${caller}`);

  await ok(['cell', 'set', nb, '#1', '--source', 'echo changed']);
  await ok(['cell', 'set', nb, last.id], { input: 'echo from-stdin\n' });
  await ok(['cell', 'type', nb, note.id, 'code']);
  await ok(['cell', 'move', nb, fromFile.id, '--to', '3']);
  cells = await cellsOf(nb);
  assert.deepEqual(cells.map(cell => cell.id), [note.id, first.id, fromFile.id, added.id, last.id]);
  assert.equal(cells[2].source, 'echo changed');
  assert.equal(cells[0].type, 'code');
  await ok(['cell', 'move', nb, last.id, '--before', note.id]);
  await ok(['cell', 'move', nb, note.id, '--after', added.id]);
  assert.deepEqual((await cellsOf(nb)).map(cell => cell.id), [last.id, first.id, fromFile.id, added.id, note.id]);
  await refused(['cell', 'move', nb, note.id, '--after', note.id], 1, /next to itself/);

  // --rev guards '#n'.
  const revision = (await json(['show', nb])).revision;
  await ok(['cell', 'set', nb, '#1', '--source', 'echo one', '--rev', String(revision)]);
  await refused(['cell', 'set', nb, '#1', '--source', 'echo two', '--rev', String(revision)], 1, /the notebook changed; read it again/);
  assert.equal((await cellsOf(nb))[0].source, 'echo one');

  await refused(['cell', 'rm', nb, '#1'], 1, /needs --yes/);
  assert.equal((await cellsOf(nb)).length, 5);
  await ok(['cell', 'rm', nb, '#1', note.id, '--yes']);
  assert.deepEqual((await cellsOf(nb)).map(cell => cell.id), [first.id, fromFile.id, added.id]);
  await refused(['cell', 'set', nb, '#9', '--source', 'x'], 3, /CELL_NOT_FOUND/);
  await refused(['cell', 'set', nb, 'deadbeef', '--source', 'x'], 3, /CELL_NOT_FOUND/);
  assert.match((await ok(['show', nb, '--cell', added.id])).out, /#3 {2}\S+ {2}code {2}idle\n {4}# /);
  unsubscribe();
});

test('limits: more than 200 changes and a source over 1 MB are refused', async () => {
  const nb = (await json(['new', 'Limits'])).id;
  const ops = Array.from({ length: 201 }, (_, index) => ({ op: 'insert', index, cell: { type: 'code', source: '' } }));
  const answer = await api('POST', `/t/${task.id}/${nb}/ops`, { ops });
  assert.deepEqual([answer.status, answer.body.error], [400, 'INVALID_NOTEBOOK_OPS']);
  const big = path.join(root, 'big.sh');
  fs.writeFileSync(big, 'x'.repeat(1024 * 1024 + 10));
  await refused(['cell', 'add', nb, '--file', big], 1, /at most 1 MB/);
  await refused(['cell', 'add', nb], 1, /at most 1 MB/, { input: 'x'.repeat(1024 * 1024 + 10) });
  assert.equal((await cellsOf(nb)).length, 1);
});

test('run --wait: exit codes, output, a failure that drops the rest, the line cut; run without --wait', async () => {
  const nb = (await json(['new', 'Runs'])).id;
  const a = await json(['cell', 'add', nb, '--source', 'NAME=world']);
  const b = await json(['cell', 'add', nb, '--source', 'echo "hello $NAME"; printf "\\033[31mred\\033[0m\\n"']);
  const passed = await ok(['run', nb, a.id, b.id, '--wait']);
  assert.match(passed.out, /done exit 0 in [\d.]+ s\n {2}\| hello world\n {2}\| red\n/);
  assert.match((await ok(['show', nb, '--outputs'])).out, /output:\n {2}\| hello world/);
  assert.ok(!(await ok(['show', nb])).out.includes('| hello'), 'outputs only with --outputs');

  const many = await json(['cell', 'add', nb, '--source', 'seq 1 100']);
  const cutRun = await json(['run', nb, many.id, '--wait', '--lines', '3']);
  assert.equal(cutRun.ok, true);
  assert.deepEqual([cutRun.cells[0].lines, cutRun.cells[0].earlier], [['98', '99', '100'], 97]);
  assert.match((await ok(['show', nb, '--outputs', '--cell', many.id])).out, /\| \u2026 60 earlier lines\n {2}\| 61\n/);

  const bad = await json(['cell', 'add', nb, '--source', 'false']);
  const failed = await refused(['run', nb, bad.id, a.id, '--wait'], 1, /failed exit 1/);
  assert.match(failed.out, /not run \(an earlier cell did not succeed/);
  assert.equal((await tcli(['run', nb, '--all', '--wait', '--json'])).code, 1);

  const later = await json(['run', nb, a.id]);
  assert.deepEqual(later.queued, [a.id]);
  const note = await json(['cell', 'add', nb, '--markdown', '--source', 'text']);
  assert.match((await ok(['run', nb, note.id, '--wait'])).out, /Nothing to run/);
  await refused(['run', nb], 1, /Usage/);
});

test('run --wait: a timeout, an interrupted cell, a program that waits for input', async () => {
  const nb = (await json(['new', 'Waits'])).id;
  const sleeper = await json(['cell', 'add', nb, '--source', 'sleep 30']);
  const timed = await refused(['run', nb, sleeper.id, '--wait', '--timeout', '2'], 1, /Still running after 2 s/);
  assert.match(timed.out, /still running/);
  assert.equal((await cellsOf(nb))[1].state, 'running');
  await ok(['interrupt', nb]);
  await until(async () => (await cellsOf(nb))[1].state === 'stopped', 'the cell to stop');

  // Interrupted while the command waits.
  const waiting = tcli(['run', nb, sleeper.id, '--wait']);
  await until(async () => (await cellsOf(nb))[1].state === 'running', 'the cell to run');
  await ok(['interrupt', nb]);
  const stopped = await waiting;
  assert.equal(stopped.code, 1);
  assert.match(stopped.out, /stopped exit 130/);

  const reader = await json(['cell', 'add', nb, '--source', 'read -r ANSWER; echo "got $ANSWER"']);
  const reading = tcli(['run', nb, reader.id, '--wait']);
  await until(async () => (await json(['show', nb])).kernel.waiting_input, 'the input question');
  await ok(['input', nb, '\u597d\u7684', '--enter']);
  const got = await reading;
  assert.equal(got.code, 0, got.err + got.out);
  assert.match(got.out, /\| got \u597d\u7684/);
  assert.match(got.err, /seems to wait for input/);
  await refused(['input', nb, 'x'], 1, /NO_RUNNING_CELL/);
});

test('restart, stop, clear, rename and rm; a cell of the notebook cannot wait for itself', async () => {
  const made = await json(['new', 'Controls']);
  const nb = made.id;
  const set = await json(['cell', 'add', nb, '--source', 'echo "value=$KEPT"; KEPT=yes']);
  await ok(['run', nb, set.id, '--wait']);
  assert.match((await ok(['run', nb, set.id, '--wait'])).out, /value=yes/);
  await ok(['restart', nb]);
  await until(async () => (await json(['show', nb])).kernel.state === 'idle', 'the new shell');
  assert.match((await ok(['run', nb, set.id, '--wait'])).out, /\| value=\n/);
  assert.match((await ok(['stop', nb])).out, /kernel stopped/);
  await ok(['clear', nb, set.id]);
  assert.deepEqual((await cellsOf(nb, ['--outputs']))[1].lines, []);
  await ok(['run', nb, set.id, '--wait']);
  await ok(['clear', nb]);
  assert.equal((await cellsOf(nb))[1].state, 'idle');

  // The shell of a notebook has that notebook's id as its terminal.
  const inside = { environment: env(nb) };
  await refused(['run', nb, set.id, '--wait'], 1, /NOTEBOOK_SELF_WAIT/, inside);
  assert.equal((await cellsOf(nb))[1].state, 'idle', 'nothing was queued');
  await ok(['run', nb, set.id], inside);
  await until(async () => (await cellsOf(nb))[1].state === 'done', 'the queued cell');

  assert.match((await ok(['rename', nb, 'Controls 2'])).out, /Renamed/);
  assert.equal((await json(['show', 'Controls 2'])).id, nb);
  await refused(['rename', nb, 'x'.repeat(41)], 1, /at most 40/);
  await refused(['rm', nb], 1, /needs --yes/);
  const removed = await ok(['rm', nb, '--yes']);
  assert.ok(removed.out.includes(`The file is kept: ${path.join(task.work_dir, made.path)}`));
  assert.ok(fs.existsSync(path.join(task.work_dir, made.path)));
  await refused(['show', nb], 3, /NOTEBOOK_NOT_FOUND/);
});

test('an archived or moving task takes no changes and can still be read', async () => {
  const made = await json(['new', 'Frozen', '--task', String(other.id)]);
  const at = ['--task', String(other.id)];
  for (const [state, code, set, unset] of [
    ['archived', 'TASK_ARCHIVED', () => db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(other.id), () => db.prepare('UPDATE tasks SET archived_at = NULL WHERE id = ?').run(other.id)],
    ['moving', 'TASK_MOVING', () => moving.add(Number(other.id)), () => moving.delete(Number(other.id))],
  ]) {
    set();
    try {
      for (const args of [['new', 'No'], ['cell', 'add', made.id, '--source', 'x'], ['cell', 'set', made.id, '#1', '--source', 'x'], ['run', made.id, '--all'], ['restart', made.id], ['clear', made.id], ['rename', made.id, 'No'], ['rm', made.id, '--yes']]) {
        await refused([...args, ...at], 1, new RegExp(code));
      }
      assert.equal((await json(['show', made.id, ...at])).cells.length, 1, `${state}: reading works`);
    } finally { unset(); }
  }
});
