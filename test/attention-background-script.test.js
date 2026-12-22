// "Run a script" as a background process ("Run a script" in docs/design/attention-schedules.md): real processes, no terminal. The process (the login shell in
// the task's folder, its own process group, no standard input, the output piped into the log), the time limit with SIGKILL after SIGTERM, a child in the
// group, the cleaned and masked log, the live partial log, the end of the server, the task's terminal list that does not change, the earlier script
// terminals that are removed, and tcli with the schedule grant (a good call and a refusal) from a run.
// A temporary data folder and HOME (profile files that only export a marker), a task in a temporary folder, short scripts.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-background-script-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
for (const name of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(process.env.HOME, name), '');
for (const name of ['.zprofile', '.bash_profile', '.profile']) fs.writeFileSync(path.join(process.env.HOME, name), 'export FROM_LOGIN_PROFILE=yes\n');
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_SESSION_NAME', 'TA_PEER_URL', 'TA_TCLI', 'TA_SCHEDULE_TOKEN', 'TA_SCHEDULE_URL', 'NO_COLOR']) delete process.env[name];

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const express = require('express');
const db = require('../db');
const terminal = require('../routes/terminal');
const { createAttentionService } = require('../services/attention');
const { getScheduleGrants } = require('../services/schedule-grants');
const { createMindmapService } = require('../services/mindmap');
const { createMindmapRelayRouter } = require('../routes/tcli-mindmap');

const work = path.join(root, 'work');
fs.mkdirSync(work);
const taskId = Number(db.prepare("INSERT INTO tasks (title, work_dir) VALUES ('Background scripts', ?)").run(work).lastInsertRowid);
const INSTANCE = 'engine-background-1';
const grants = getScheduleGrants();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const terminalCount = () => db.prepare('SELECT COUNT(*) AS n FROM task_terminals WHERE task_id = ?').get(taskId).n;
const processes = () => execFileSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' }).split('\n').map(line => line.trim());
const running = marker => processes().some(line => line === marker);
// A marker is looked for among every process of the machine, and other test files run their own `sleep <number>` beside this one: the process id
// as a fraction makes it this file's alone.
const sleepFor = seconds => `sleep ${seconds}.${process.pid}`;
// A signalled process is still listed for a moment: waits until it is gone, at most `ms`.
const gone = async (marker, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (running(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  return !running(marker);
};

test.after(() => {
  terminal.shutdownTerminals();
  db.close();
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a process that is still ending */ }
});

const run = (script, options = {}) => new Promise((resolve, reject) => {
  try {
    const started = terminal.runBackgroundScript(taskId, { title: 'Run', script, ...options, onEnd: result => resolve({ started, result }) });
    assert.match(started.run_id, /^run_[0-9a-f]{16}$/);
    assert.equal(started.terminal_id, undefined, 'no terminal');
  } catch (error) { reject(error); }
});

test('exit 0 and exit 2: in the task folder, in the login shell, with TERM dumb and no colour variables forced; no terminal is made', async () => {
  const before = terminalCount();
  process.env.NO_COLOR = '1'; // the service's own: it is not passed on, and NO_COLOR is not forced either
  const ok = await run('echo "in $(pwd)"; echo "profile=$FROM_LOGIN_PROFILE term=$TERM nocolor=${NO_COLOR:-unset} colorterm=${COLORTERM:-unset} hook=${TA_HOOK_TOKEN:-none} att=${TA_ATTENTION_TOKEN:-none}"; exit 0');
  delete process.env.NO_COLOR;
  assert.deepEqual([ok.result.outcome, ok.result.exit, ok.result.signal], ['exit', 0, null]);
  const lines = ok.result.log.log.trim().split('\n');
  assert.equal(fs.realpathSync(lines[0].replace(/^in /, '')), fs.realpathSync(work));
  assert.equal(lines[1], 'profile=yes term=dumb nocolor=unset colorterm=unset hook=none att=none');
  const failed = await run('echo before; exit 2');
  assert.deepEqual([failed.result.outcome, failed.result.exit], ['exit', 2]);
  assert.ok(failed.result.duration_ms >= 0);
  assert.equal(terminalCount(), before, 'the task has no new terminal');
  assert.deepEqual(fs.readdirSync(path.join(process.env.T_AGENT_DATA_DIR, 'attention-scripts')), [], 'the script files are removed');
});

test('standard input is closed (a read gets end of file at once) and the output of both streams is one log in order, cleaned and masked', async () => {
  const stdin = await run('read line; echo "read status $?"');
  assert.equal(stdin.result.log.log, 'read status 1\n');
  const { result } = await run("echo one; sleep 0.3; echo two >&2; sleep 0.3; printf '\\033[32mgreen\\033[0m\\n'; echo 'API_KEY=abc123secret'; echo \"hook tsg_$(printf 'a%.0s' $(seq 1 40))\"; printf 'a\\rb\\n'; exit 3");
  assert.deepEqual([result.outcome, result.exit], ['exit', 3]);
  assert.equal(result.log.log, 'one\ntwo\ngreen\nAPI_KEY=[redacted]\nhook [redacted]\nb\n');
  assert.equal(result.log.truncated, false);
  const long = await run("awk 'BEGIN { for (i = 0; i < 4000; i++) printf \"%099d\\n\", i }'");
  assert.equal(long.result.log.truncated, true);
  assert.equal(long.result.log.bytes, 400000);
  assert.ok(long.result.log.log.startsWith(`${'0'.repeat(99)}\n`));
  assert.ok(long.result.log.log.endsWith(`${'0'.repeat(95)}3999\n`));
  assert.match(long.result.log.log, /… 137856 bytes omitted …\n/);
});

test('a signal that ends the process is "ended" and names the signal', async () => {
  const { result } = await run('kill -KILL $$');
  assert.deepEqual([result.outcome, result.exit, result.signal], ['ended', null, 'SIGKILL']);
});

test('the time limit: SIGTERM to the process group, SIGKILL 3 seconds later for a script that ignores it, a child of the script goes too', async () => {
  const stamp = 60 + Math.floor(Math.random() * 30);
  const child = sleepFor(stamp);
  const grandchild = sleepFor(stamp + 1);
  const started = Date.now();
  const { result } = await run(`trap '' TERM; ${child} & ${grandchild}; echo never`, { timeoutMs: 1000 });
  assert.equal(result.outcome, 'timeout');
  assert.ok(Date.now() - started < 2500, 'the run ends at its limit, not when the process is gone');
  await wait(300);
  assert.equal(running(child) || running(grandchild), true, 'it ignores SIGTERM: still there before the grace period ends');
  await wait(3500);
  assert.equal(running(child), false, 'the child in the group is killed');
  assert.equal(running(grandchild), false, 'the script is killed');
  assert.deepEqual(fs.readdirSync(path.join(process.env.T_AGENT_DATA_DIR, 'attention-scripts')), [], 'the script file is removed after the kill');
});

test('SIGTERM alone ends a script that does not ignore it, with its children', async () => {
  const marker = sleepFor(95 + Math.floor(Math.random() * 20));
  const { result } = await run(`${marker} & wait`, { timeoutMs: 800 });
  assert.equal(result.outcome, 'timeout');
  // Under the 3 s after which SIGKILL would follow.
  assert.equal(await gone(marker), true);
});

test('the log so far of an open run is readable and masked, also its unfinished line; it is gone when the run has ended', async () => {
  const ended = new Promise(resolve => { global.__endedRun = resolve; });
  const started = terminal.runBackgroundScript(taskId, {
    title: 'Open', script: 'echo started; echo "password=hunter2"; printf "half a line tsg_%s" "$(printf "b%.0s" $(seq 1 40))"; sleep 2; echo finished', onEnd: result => global.__endedRun(result),
  });
  await wait(900);
  const live = terminal.liveScriptLog(started.run_id);
  assert.deepEqual(live, { log: 'started\npassword=[redacted]\nhalf a line [redacted]', truncated: false, bytes: live.bytes });
  assert.ok(live.bytes > 0);
  const result = await ended;
  delete global.__endedRun;
  assert.equal(terminal.liveScriptLog(started.run_id), null);
  assert.match(result.log.log, /half a line \[redacted\]\n$/);
  assert.equal(terminal.liveScriptLog('run_0000000000000000'), null);
});

test('the live log through the service answers running: true for an open run, and the finished log after it', async () => {
  const service = createAttentionService({ db, timeZone: () => 'Asia/Taipei' });
  service.setSessions({ check: terminal.promptState, send: terminal.sendPrompt, scriptTask: terminal.scriptTaskState, runBackground: terminal.runBackgroundScript, liveLog: terminal.liveScriptLog, removeTerminal: terminal.removeScriptTerminal, names: terminal.terminalNames });
  const item = service.create({ title: 'Live', then_action: { kind: 'script', task_id: taskId, script: 'echo first; echo "token=sekret99"; sleep 2; echo last' } });
  const done = new Promise(resolve => {
    const stop = service.onChange(change => { if (change.item.id === item.id && change.event && change.event.type === 'script_done') { stop(); resolve(change); } });
  });
  const { run: record } = service.runNowRecord(item.id, { actor: 'user' });
  assert.deepEqual([record.outcome, record.terminal_id], ['running', null]);
  await wait(800);
  const [open] = service.runs(item.id).runs;
  assert.match(open.run_id, /^run_/);
  assert.equal(open.has_log, false);
  const live = service.runLog(item.id, open.id);
  assert.equal(live.running, true);
  assert.equal(live.log, 'first\ntoken=[redacted]\n');
  await done;
  const [finished] = service.runs(item.id).runs;
  assert.deepEqual([finished.outcome, finished.summary, finished.exit_code, finished.has_log, finished.terminal_id, finished.run_id], ['ok', 'Script exited 0', 0, true, null, open.run_id]);
  const ended = service.runLog(item.id, finished.id);
  assert.equal(ended.log, 'first\ntoken=[redacted]\nlast\n');
  assert.equal(ended.running, undefined);
});

test('through the service: five runs leave the task\'s terminal list unchanged; the item has run entries with a run id and no terminal in its context', async () => {
  const service = createAttentionService({ db, timeZone: () => 'Asia/Taipei' });
  service.setSessions({ check: terminal.promptState, send: terminal.sendPrompt, scriptTask: terminal.scriptTaskState, runBackground: terminal.runBackgroundScript, liveLog: terminal.liveScriptLog, removeTerminal: terminal.removeScriptTerminal, names: terminal.terminalNames });
  const ended = id => new Promise(resolve => {
    const stop = service.onChange(change => { if (change.item.id === id && change.event && ['script_done', 'script_failed'].includes(change.event.type)) { stop(); resolve(change); } });
  });
  const item = service.create({ title: 'Every ten minutes', schedule: { kind: 'repeat', rule: { freq: 'minutes', interval: 10 } }, then_action: { kind: 'script', task_id: taskId, script: 'exit 0' } });
  const before = { terminals: terminalCount(), live: terminal.liveTerminalIds(taskId).length };
  let last = null;
  for (let index = 0; index < 5; index += 1) {
    const done = ended(item.id);
    service.runNow(item.id, { actor: 'user' });
    last = await done;
    assert.equal(last.event.type, 'script_done');
  }
  assert.deepEqual({ terminals: terminalCount(), live: terminal.liveTerminalIds(taskId).length }, before, 'the session list is as it was');
  const current = service.get(item.id);
  assert.equal(current.script_runs.length, 5);
  assert.ok(current.script_runs.every(entry => /^run_/.test(entry.run_id) && entry.terminal_id === undefined && entry.ended_at && entry.outcome === 'exit'));
  assert.equal((current.context || {}).tagent, undefined, 'the item no longer points at a terminal');
  assert.equal(last.event.data.terminal_id, undefined);
  assert.match(last.event.data.run_id, /^run_/);
  const records = service.runs(item.id).runs;
  assert.equal(records.length, 5);
  assert.ok(records.every(record => record.terminal_id === null && /^run_/.test(record.run_id) && record.outcome === 'ok'));
});

test('a time limit ends the record with the reason and the note about the missing terminal', async () => {
  const service = createAttentionService({ db, timeZone: () => 'Asia/Taipei' });
  service.setSessions({ check: terminal.promptState, send: terminal.sendPrompt, scriptTask: terminal.scriptTaskState, runBackground: (id, options) => terminal.runBackgroundScript(id, { ...options, timeoutMs: 700 }), liveLog: terminal.liveScriptLog, removeTerminal: terminal.removeScriptTerminal });
  const item = service.create({ title: 'Waits', then_action: { kind: 'script', task_id: taskId, script: `sleep ${70 + Math.floor(Math.random() * 20)}`, timeout_min: 1 } });
  const done = new Promise(resolve => {
    const stop = service.onChange(change => { if (change.item.id === item.id && change.event && change.event.type === 'script_failed') { stop(); resolve(change); } });
  });
  service.runNow(item.id, { actor: 'user' });
  const change = await done;
  assert.equal(change.item.status, 'waiting_user');
  assert.match(change.item.attention_reason, /^Script stopped after 1 min at \d\d:\d\d$/);
  assert.equal((change.item.context || {}).tagent, undefined);
  const [record] = service.runs(item.id).runs;
  assert.deepEqual([record.outcome, record.terminal_id], ['stopped', null]);
  assert.equal(record.summary, 'Script stopped after 1 min \u00b7 it had no terminal; a script that waits for typed input ends at its time limit');
  await wait(3600); // the kill after the grace period, so no process is left behind
});

test('the first background run removes the terminals of the earlier runs and the pointer to them; the later ones have nothing to remove', async () => {
  const legacy = createAttentionService({ db, timeZone: () => 'Asia/Taipei' });
  legacy.setSessions({ check: terminal.promptState, send: terminal.sendPrompt, scriptTask: terminal.scriptTaskState, runScript: terminal.runScript, removeTerminal: terminal.removeScriptTerminal });
  const endedOf = (service, id) => new Promise(resolve => {
    const stop = service.onChange(change => { if (change.item.id === id && change.event && ['script_done', 'script_failed'].includes(change.event.type)) { stop(); resolve(change); } });
  });
  const item = legacy.create({ title: 'Older runs', then_action: { kind: 'script', task_id: taskId, script: 'exit 0' } });
  for (let index = 0; index < 2; index += 1) { const done = endedOf(legacy, item.id); legacy.runNow(item.id, { actor: 'user' }); await done; }
  const older = legacy.get(item.id).script_runs.map(entry => entry.terminal_id);
  assert.equal(older.length, 2);
  assert.ok(legacy.get(item.id).context.tagent, 'an older run points at its terminal');
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, older[1]).n);
  const before = terminalCount();
  const service = createAttentionService({ db, timeZone: () => 'Asia/Taipei' });
  service.setSessions({ check: terminal.promptState, send: terminal.sendPrompt, scriptTask: terminal.scriptTaskState, runBackground: terminal.runBackgroundScript, liveLog: terminal.liveScriptLog, removeTerminal: terminal.removeScriptTerminal });
  const done = endedOf(service, item.id);
  service.runNow(item.id, { actor: 'user' });
  await done;
  assert.equal(terminalCount(), before - 1, 'the newest older terminal is gone (the first run already removed the one before it)');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, older[1]).n, 0);
  const current = service.get(item.id);
  assert.equal((current.context || {}).tagent, undefined, 'the pointer to the removed terminal is cleared');
  assert.deepEqual(current.script_runs.map(entry => Boolean(entry.terminal_id)), [true, true, false], 'the entries stay');
  const again = endedOf(service, item.id);
  service.runNow(item.id, { actor: 'user' });
  await again;
  assert.equal(terminalCount(), before - 1, 'a later run has nothing to remove');
});

test('tcli with the grant works from a background run, and a call the grant refuses ends the run failed with the reason', async () => {
  // The address a run's tcli calls: a relay on this machine (the real mind map relay with the real grants), set as the server does when it listens.
  const app = express();
  const dataDir = path.join(root, 'mindmaps');
  fs.mkdirSync(dataDir);
  app.use('/api/tcli', createMindmapRelayRouter({ db, verifyToken: () => false, grants, service: createMindmapService({ dataDir, log: () => {} }) }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  test.after(() => { server.closeAllConnections(); server.close(); });
  terminal.setHookEndpoint(`http://127.0.0.1:${server.address().port}/hooks/terminal-activity`);
  const service = createAttentionService({ db, timeZone: () => 'Asia/Taipei' });
  service.setSessions({ check: terminal.promptState, send: terminal.sendPrompt, scriptTask: terminal.scriptTaskState, runBackground: terminal.runBackgroundScript, liveLog: terminal.liveScriptLog, removeTerminal: terminal.removeScriptTerminal });
  service.setGrants({ service: grants, instance: () => INSTANCE });
  const ended = id => new Promise(resolve => {
    const stop = service.onChange(change => { if (change.item.id === id && change.event && ['script_done', 'script_failed'].includes(change.event.type)) { stop(); resolve(change); } });
  });
  const item = service.create({ title: 'Lists maps', then_action: { kind: 'script', task_id: taskId, script: 'node "$TA_TCLI" mindmap list; echo "tcli exit $?"', grant_scopes: ['mindmap'] } });
  const grant = grants.forItem(INSTANCE, item.id);
  let done = ended(item.id);
  service.runNow(item.id, { actor: 'user' });
  let change = await done;
  assert.equal(change.event.type, 'script_done');
  const [record] = service.runs(item.id).runs;
  assert.ok(grants.get(grant.id).last_used_at, `the relay took the grant: ${service.runLog(item.id, record.id).log}`);
  assert.match(service.runLog(item.id, record.id).log, /tcli exit 0/);
  // The person revokes it: the next call is refused, the script goes on and exits 0, and the run is failed with the reason anyway (R7).
  grants.revokeItem(INSTANCE, item.id, 'Revoked by you');
  done = ended(item.id);
  service.runNow(item.id, { actor: 'user' });
  change = await done;
  assert.equal(change.event.type, 'script_failed');
  assert.equal(change.item.status, 'waiting_user');
  assert.match(change.item.attention_reason, /^tcli was refused at \d\d:\d\d: The authorization of the scheduled task “Lists maps” was revoked: revoked by you$/);
  const [refused] = service.runs(item.id).runs;
  assert.equal(refused.outcome, 'failed');
  assert.match(refused.summary, /tcli was refused at \d\d:\d\d/);
  assert.match(service.runLog(item.id, refused.id).log, /tcli exit 2/);
  assert.equal(JSON.stringify([refused, change.event]).includes(grants.tokenFor(grant.id).slice(-64)), false, 'no token in a record or an event');
});

test('the end of the server ends the open runs: every process group gets SIGTERM and then SIGKILL (the last test: it stops every shell)', async () => {
  const marker = sleepFor(110 + Math.floor(Math.random() * 20));
  const stubborn = sleepFor(131 + Math.floor(Math.random() * 20));
  const opened = terminal.runBackgroundScript(taskId, { title: 'Open', script: `${marker} & trap '' TERM; ${stubborn}`, onEnd: () => {} });
  await wait(700);
  assert.equal(running(marker) && running(stubborn), true);
  terminal.shutdownTerminals();
  assert.equal(opened.run_id.startsWith('run_'), true);
  assert.equal(await gone(marker), true, 'the child of the script is gone');
  assert.equal(await gone(stubborn), true, 'the one that ignores SIGTERM is gone too');
});
