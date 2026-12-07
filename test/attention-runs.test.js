// Run records of T-Attention scheduled tasks ("Run records" in docs/design/attention-schedule-runs.md): services/attention.js writes them on every firing
// and run now, services/attention-runs.js keeps and serves them, lib/attention-run-log.js cleans a script's output. A real schema on an in-memory
// database, a clock the test moves and fake sessions (as in attention-schedule-service.test.js; no PTY).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-attention-runs-'));
process.env.T_AGENT_DATA_DIR = dataDir;

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createAttentionService, AttentionError } = require('../services/attention');
const { createAttentionScheduler } = require('../services/attention-scheduler');
const { createRunLog, cleanLog, redactLine } = require('../lib/attention-run-log');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const T0 = Date.parse('2026-11-20T00:30:00.000Z'); // Friday 08:30 in Taipei
function fakeSessions() {
  const state = { sessions: new Map(), sent: [], scripts: [], removed: [], tasks: new Map([[1, 'ok']]), typed: true };
  return {
    state,
    check: (taskId, terminalId) => state.sessions.get(`${taskId}:${terminalId}`) || 'gone',
    send: (taskId, terminalId, text) => { state.sent.push(text); return state.typed; },
    scriptTask: taskId => state.tasks.get(taskId) || 'gone',
    runScript: (taskId, options) => {
      if (state.failStart) throw new Error('no shell');
      const run = { taskId, ...options, terminal_id: `run-${state.scripts.length + 1}` };
      state.scripts.push(run);
      return { terminal_id: run.terminal_id };
    },
    removeTerminal: (taskId, terminalId) => { state.removed.push(`${taskId}:${terminalId}`); return true; },
    names: (taskId, terminalId) => ({ task: `Task ${taskId}`, terminal: terminalId === 't1' ? 'claude' : null }),
  };
}
function setup({ clock = { now: T0 } } = {}) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  const sessions = fakeSessions();
  const service = createAttentionService({ db, now: () => new Date(clock.now), timeZone: () => 'Asia/Taipei', sessions });
  const seen = [];
  service.onChange(change => seen.push(change));
  return { db, service, sessions, seen, clock, at: text => { clock.now = Date.parse(text); } };
}
const daily = (time = '09:00', extra = {}) => ({ kind: 'repeat', rule: { freq: 'daily', time }, ...extra });
const fails = (fn, code, status) => assert.throws(fn, error => error instanceof AttentionError && error.code === code && (status === undefined || error.statusCode === status));
const pick = run => [run.kind, run.trigger, run.outcome, run.summary];

test('a reminder: one record per firing (schedule), run now is manual, missed times are counted in the summary', () => {
  const { service, at } = setup();
  const item = service.create({ title: 'Standup', schedule: daily() });
  at('2026-11-20T01:00:00Z');
  service.fireDue();
  let { runs, has_more: more } = service.runs(item.id);
  assert.equal(more, false);
  assert.deepEqual(runs.map(pick), [['remind', 'schedule', 'ok', 'Reminder fired']]);
  assert.deepEqual(Object.keys(runs[0]), ['id', 'kind', 'trigger', 'started_at', 'finished_at', 'outcome', 'exit_code', 'duration_ms', 'missed', 'summary', 'terminal_id', 'run_id', 'has_log', 'log_truncated', 'log_removed']);
  assert.deepEqual([runs[0].started_at, runs[0].finished_at, runs[0].duration_ms, runs[0].exit_code, runs[0].terminal_id, runs[0].has_log, runs[0].log_truncated], ['2026-11-20T01:00:00.000Z', '2026-11-20T01:00:00.000Z', 0, null, null, false, false]);
  // Three days pass while the engine is off: one firing, the count in the summary.
  at('2026-11-23T01:30:00Z');
  service.fireDue();
  const ran = service.runNowRecord(item.id, { actor: 'user' });
  assert.deepEqual(pick(ran.run), ['remind', 'manual', 'ok', 'Reminder fired']);
  ({ runs } = service.runs(item.id));
  assert.deepEqual(runs.map(pick), [['remind', 'manual', 'ok', 'Reminder fired'], ['remind', 'schedule', 'ok', 'Reminder fired · missed 3 times, fired once'], ['remind', 'schedule', 'ok', 'Reminder fired']]);
  assert.deepEqual(runs.map(run => run.missed), [null, 3, null], 'the missed count of the firing that stood for three');
  assert.equal(service.runNow(item.id).id, item.id, 'runNow still answers the item');
  fails(() => service.runs(999), 'NOT_FOUND', 404);
});

test('a prompt: sent names the task and terminal; busy, not running and not found are recorded with the reason; a send that fails after the commit is failed', () => {
  const { service, sessions, at } = setup();
  sessions.state.sessions.set('1:t1', 'idle');
  const item = service.create({ title: 'Check', schedule: daily(), then_action: { kind: 'prompt', task_id: 1, terminal_id: 't1', text: 'Check the build' } });
  at('2026-11-20T01:00:00Z');
  service.fireDue();
  sessions.state.sessions.set('1:t1', 'busy');
  at('2026-11-21T01:00:00Z');
  service.fireDue();
  sessions.state.sessions.set('1:t1', 'stopped');
  at('2026-11-22T01:00:00Z');
  service.fireDue();
  sessions.state.sessions.delete('1:t1');
  at('2026-11-23T01:00:00Z');
  service.fireDue();
  sessions.state.sessions.set('1:t1', 'idle');
  sessions.state.typed = false;
  const lost = service.runNowRecord(item.id);
  assert.deepEqual([lost.run.outcome, lost.run.summary, lost.item.status], ['failed', 'Prompt not sent: the session is not running', 'waiting_user']);
  assert.deepEqual(service.runs(item.id).runs.map(pick), [
    ['prompt', 'manual', 'failed', 'Prompt not sent: the session is not running'],
    ['prompt', 'schedule', 'failed', 'Prompt not sent: the session was not found'],
    ['prompt', 'schedule', 'failed', 'Prompt not sent: the session is not running'],
    ['prompt', 'schedule', 'busy', 'Prompt not sent: the session is busy'],
    ['prompt', 'schedule', 'ok', 'Prompt sent to Task 1 · claude'],
  ]);
  // A run now refused (409 while busy) writes no record.
  sessions.state.sessions.set('1:t1', 'busy');
  fails(() => service.runNowRecord(item.id), 'SESSION_BUSY', 409);
  assert.equal(service.runs(item.id).runs.length, 5);
  // Without names from the adapter, the ids.
  sessions.state.sessions.set('1:t9', 'idle');
  sessions.state.typed = true;
  const other = service.create({ title: 'Other', then_action: { kind: 'prompt', task_id: 1, terminal_id: 't9', text: 'go' } });
  assert.equal(service.runNowRecord(other.id).run.summary, 'Prompt sent to Task 1 · t9');
});

test('a script: running, then exit 0, exit 2, the time limit, an early end and a start that failed; skipped while it runs; the log is kept, the script never', () => {
  const { service, sessions, at, seen, db } = setup();
  const item = service.create({ title: 'Nightly', schedule: daily(), then_action: { kind: 'script', task_id: 1, script: 'echo SECRET_SOURCE_TEXT', timeout_min: 5 } });
  at('2026-11-20T01:00:00Z');
  service.fireDue();
  let [run] = service.runs(item.id).runs;
  assert.deepEqual([...pick(run), run.terminal_id, run.finished_at, run.duration_ms], ['script', 'schedule', 'running', 'Script running', 'run-1', null, null]);
  at('2026-11-21T01:00:00Z');
  service.fireDue();
  assert.deepEqual(pick(service.runs(item.id).runs[0]), ['script', 'schedule', 'skipped', 'Skipped: the last run is still running']);
  at('2026-11-21T01:00:02Z');
  sessions.state.scripts[0].onEnd({ outcome: 'exit', exit: 0, duration_ms: 1200, terminal_id: 'run-1', log: { log: 'built\n', truncated: false, bytes: 6 } });
  run = service.runs(item.id).runs[1];
  assert.deepEqual([...pick(run), run.exit_code, run.duration_ms, run.finished_at, run.has_log], ['script', 'schedule', 'ok', 'Script exited 0', 0, 1200, '2026-11-21T01:00:02.000Z', true]);
  assert.deepEqual(service.runLog(item.id, run.id), { log: 'built\n', truncated: false, bytes: 6 });

  const failed = service.runNowRecord(item.id, { actor: 'user' });
  assert.deepEqual([failed.run.outcome, failed.run.trigger, failed.run.terminal_id], ['running', 'manual', 'run-2']);
  sessions.state.scripts[1].onEnd({ outcome: 'exit', exit: 2, duration_ms: 50, terminal_id: 'run-2', log: { log: 'oops\n', truncated: false, bytes: 5 } });
  service.runNow(item.id);
  sessions.state.scripts[2].onEnd({ outcome: 'timeout', exit: null, duration_ms: 300000, terminal_id: 'run-3', log: { log: '', truncated: false, bytes: 0 } });
  service.runNow(item.id);
  sessions.state.scripts[3].onEnd({ outcome: 'ended', terminal_id: 'run-4' });
  sessions.state.failStart = true;
  service.runNow(item.id);
  const top = service.runs(item.id, { limit: 6 }).runs;
  assert.deepEqual(top.map(entry => [entry.outcome, entry.summary, entry.exit_code, entry.has_log]), [
    ['failed', 'Script did not start', null, false],
    ['stopped', 'Script stopped: its terminal ended', null, false],
    ['stopped', 'Script stopped after 5 min', null, true],
    ['failed', 'Script exited 2', 2, true],
    ['skipped', 'Skipped: the last run is still running', null, false],
    ['ok', 'Script exited 0', 0, true],
  ]);
  fails(() => service.runLog(item.id, top[0].id), 'LOG_NOT_FOUND', 404);
  fails(() => service.runLog(item.id, 9999), 'RUN_NOT_FOUND', 404);
  const other = service.create({ title: 'Other' });
  fails(() => service.runLog(other.id, top[1].id), 'RUN_NOT_FOUND', 404);
  // The script's source is in no record, and no published change or event carries a log.
  const stored = JSON.stringify(db.prepare('SELECT * FROM attention_runs').all());
  assert.doesNotMatch(stored, /SECRET_SOURCE_TEXT/);
  for (const change of seen) assert.doesNotMatch(JSON.stringify(change), /oops|built\\n/);
  assert.doesNotMatch(JSON.stringify(service.events(item.id, 200)), /oops/);
});

test('recoverScripts at start ends open records as stopped (also one without a terminal) and prunes', () => {
  const { service, db, at } = setup();
  const item = service.create({ title: 'Long', then_action: { kind: 'script', task_id: 1, script: 'sleep 100' } });
  service.runNow(item.id);
  // A record left open with no terminal (the server stopped between the firing and the start).
  db.prepare("INSERT INTO attention_runs (item_id, kind, trigger, started_at, outcome, summary) VALUES (?, 'script', 'schedule', ?, 'running', 'Script running')").run(item.id, new Date(T0 - 1000).toISOString());
  at('2026-11-20T00:31:00Z');
  const scheduler = createAttentionScheduler({ service, timers: { setTimeout: () => 1, clearTimeout: () => {} }, now: () => Date.parse('2026-11-20T00:31:00Z') });
  scheduler.start();
  scheduler.stop();
  const runs = service.runs(item.id).runs;
  assert.deepEqual(runs.map(run => [run.outcome, run.summary]), [['stopped', 'Script stopped: the server stopped'], ['stopped', 'Script stopped: the server stopped']]);
  assert.ok(runs.every(run => run.finished_at === '2026-11-20T00:31:00.000Z'));
  assert.deepEqual(runs.map(run => run.duration_ms), [61000, 60000]);
});

test('retention (the basics; the rules in test/attention-runs-retention.test.js): records of the last 7 days stay, none past 30 days; deleting the item deletes its records, done or cancel does not', () => {
  const { service, db, at } = setup();
  const item = service.create({ title: 'Often', schedule: daily() });
  const keep = service.create({ title: 'Kept' });
  db.prepare("INSERT INTO attention_runs (item_id, kind, trigger, started_at, finished_at, outcome, summary) VALUES (?, 'remind', 'schedule', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', 'ok', 'Reminder fired')").run(keep.id);
  for (let index = 0; index < 55; index += 1) service.runNow(item.id);
  assert.equal(db.prepare('SELECT COUNT(*) FROM attention_runs WHERE item_id = ?').pluck().get(item.id), 55, 'all started within 7 days');
  const page = service.runs(item.id, { limit: 50 });
  assert.deepEqual([page.runs.length, page.has_more], [50, true]);
  assert.equal(page.runs[0].id - page.runs[49].id, 49, 'the newest first');
  // The old record of another item goes at the next start.
  assert.equal(db.prepare('SELECT COUNT(*) FROM attention_runs WHERE item_id = ?').pluck().get(keep.id), 1);
  service.recoverScripts();
  assert.equal(db.prepare('SELECT COUNT(*) FROM attention_runs WHERE item_id = ?').pluck().get(keep.id), 0);
  // 31 days later a new firing prunes the old ones of its item.
  at('2026-12-21T01:00:00Z');
  service.runNow(item.id);
  assert.equal(service.runs(item.id).runs.length, 1);
  service.update(item.id, { status: 'cancelled' });
  assert.equal(service.runs(item.id).runs.length, 1, 'cancel keeps them');
  service.remove(item.id);
  assert.equal(db.prepare('SELECT COUNT(*) FROM attention_runs WHERE item_id = ?').pluck().get(item.id), 0);
});

test('pagination: newest first, limit 1..50, before a run id, has_more', () => {
  const { service } = setup();
  const item = service.create({ title: 'Paged', schedule: daily() });
  for (let index = 0; index < 5; index += 1) service.runNow(item.id);
  const first = service.runs(item.id, { limit: '2' });
  assert.deepEqual([first.runs.length, first.has_more], [2, true]);
  const second = service.runs(item.id, { limit: 2, before: String(first.runs[1].id) });
  assert.deepEqual([second.runs.length, second.has_more, second.runs[0].id], [2, true, first.runs[1].id - 1]);
  const last = service.runs(item.id, { limit: 2, before: second.runs[1].id });
  assert.deepEqual([last.runs.length, last.has_more], [1, false]);
  for (const limit of ['0', '51', 'x', '1.5']) fails(() => service.runs(item.id, { limit }), 'VALIDATION_FAILED', 400);
  fails(() => service.runs(item.id, { before: 'abc' }), 'VALIDATION_FAILED', 400);
});

test('never twice: a record that cannot be written does not stop, undo or double a firing', () => {
  const { service, db, sessions, at, seen } = setup();
  sessions.state.sessions.set('1:t1', 'idle');
  const remind = service.create({ title: 'Remind', schedule: daily() });
  const prompt = service.create({ title: 'Prompt', schedule: daily(), then_action: { kind: 'prompt', task_id: 1, terminal_id: 't1', text: 'hello' } });
  const script = service.create({ title: 'Script', schedule: daily(), then_action: { kind: 'script', task_id: 1, script: 'true' } });
  db.exec('DROP TABLE attention_runs');
  const warn = console.warn;
  const warnings = [];
  console.warn = message => warnings.push(message);
  try {
    at('2026-11-20T01:00:00Z');
    const fired = service.fireDue();
    assert.equal(fired.length, 3);
    assert.equal(service.fireDue().length, 0, 'not fired again');
    assert.deepEqual(sessions.state.sent, ['hello']);
    assert.equal(sessions.state.scripts.length, 1);
    assert.deepEqual([service.get(remind.id).runs, service.get(prompt.id).runs, service.get(script.id).runs], [1, 1, 1]);
    assert.equal(service.get(remind.id).schedule_state, 'due');
    assert.ok(seen.some(change => change.scheduled_due), 'the reminder is published');
    sessions.state.scripts[0].onEnd({ outcome: 'exit', exit: 0, terminal_id: 'run-1', log: { log: 'x', truncated: false, bytes: 1 } });
    assert.equal(service.get(script.id).status, 'todo', 'the run still ends');
    const ran = service.runNowRecord(remind.id);
    assert.equal(ran.run, null);
    assert.equal(ran.item.runs, 2);
  } finally { console.warn = warn; }
  assert.ok(warnings.length >= 3);
  assert.ok(warnings.every(message => /run record could not be/.test(message) && !/x\n/.test(message)));
});

test('the log: control sequences and markers removed, CRLF and CR handled, secrets masked, head and tail kept past 256 KB', () => {
  const clean = cleanLog('\x1b[1;31mred\x1b[0m\r\nline\r\n10%\r50%\r100%\nab\bc\x1b]0;title\x07 \x1b(Bend\x1b]7771;0123456789abcdef;exit;0\x07\n\x07bell\n');
  assert.deepEqual(clean, { log: 'red\nline\n100%\nac end\nbell\n', truncated: false, bytes: 26 });
  // A CR goes back to the start of the line and writes over it (a terminal can send CR CR LF at a line's end).
  assert.equal(cleanLog('kept\r\r\n10%\r5%\n').log, 'kept\n5%%\n');
  // A marker or a colour cut across two chunks.
  const split = createRunLog();
  split.push('one \x1b[3');
  split.push('2mtwo\x1b]7771;0123456789');
  split.push('abcdef;start;42\x07 three\r');
  split.push('\nfour');
  assert.deepEqual(split.finish(), { log: 'one two three\nfour', truncated: false, bytes: 18 });
  // An escape left open at the end is dropped.
  const open = createRunLog();
  open.push('done\n\x1b]7771;0123');
  assert.equal(open.finish().log, 'done\n');
  // Secrets.
  assert.equal(redactLine('export GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123'), 'export GITHUB_TOKEN=[redacted]');
  assert.equal(redactLine('curl -H "Authorization: Bearer abc.def-123" https://user:pass@example.com/x'), 'curl -H "Authorization: Bearer [redacted]" https://[redacted]@example.com/x');
  assert.equal(redactLine('password: hunter2, api_key=sk-proj-abcdefghijklmnopqrstu'), 'password: [redacted], api_key=[redacted]');
  assert.equal(redactLine('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc'), 'jwt [redacted]');
  assert.equal(redactLine('author: Torin, 3 tokens left'), 'author: Torin, 3 tokens left', 'plain words are kept');
  const pem = cleanLog('a\n-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3\n-----END OPENSSH PRIVATE KEY-----\nb\n');
  assert.equal(pem.log, 'a\n[redacted]\n[redacted]\n[redacted]\nb\n');
  // Over 256 KB: the first 64 KB, the line with the count, the last 192 KB.
  const big = createRunLog();
  const line = `${'x'.repeat(99)}\n`;
  for (let index = 0; index < 4000; index += 1) big.push(line.replace('x', String(index % 10)));
  const result = big.finish();
  assert.equal(result.truncated, true);
  assert.equal(result.bytes, 400000);
  const [head, rest] = result.log.split(/… (\d+) bytes omitted …\n/).filter((part, index) => index !== 1);
  const omitted = Number(/… (\d+) bytes omitted/.exec(result.log)[1]);
  assert.equal(Buffer.byteLength(head), 64 * 1024 + 1, 'the head, cut inside a line, and the line feed before the count');
  assert.equal(Buffer.byteLength(rest), 192 * 1024);
  assert.equal(omitted, 400000 - 64 * 1024 - 192 * 1024);
  assert.ok(result.log.startsWith('0xxx'));
  assert.ok(result.log.endsWith(`9${'x'.repeat(98)}\n`));
  // Multi-byte characters are not cut in two.
  const wide = createRunLog({ maxBytes: 40, headBytes: 10 });
  wide.push('é'.repeat(100));
  const cut = wide.finish();
  assert.ok(!cut.log.includes('�'));
  assert.equal(cut.bytes, 200);
});
