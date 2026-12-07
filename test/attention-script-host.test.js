// The script host (services/attention-script-host.js): a script of the main engine's scheduled task that runs in a task of this engine. Starting a run
// (checks, the earlier terminals removed first, a task that is gone or archived), its state while it runs and after (a long poll that wakes at the end),
// an end that came before runScript returned, and what an ended run keeps. "A script on another engine" in docs/design/attention-schedules.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScriptHost, cleanStart, KEEP_MS } = require('../services/attention-script-host');

function fakeSessions({ states = {}, endAtOnce = null } = {}) {
  const runs = [];
  const removed = [];
  return {
    runs, removed,
    scriptTaskState: taskId => states[taskId] || 'ok',
    removeTerminal: (taskId, terminalId) => { removed.push(`${taskId}:${terminalId}`); },
    runScript: (taskId, options) => {
      const run = { taskId, ...options, terminal_id: `run-${runs.length + 1}` };
      runs.push(run);
      if (endAtOnce) options.onEnd({ ...endAtOnce, terminal_id: run.terminal_id });
      return { terminal_id: run.terminal_id };
    },
  };
}

test('a start body is checked: the task, the script, the time limit, the title and the terminals to remove', () => {
  assert.deepEqual(cleanStart({ task_id: '8', script: 'echo hi', timeout_min: 5, title: 'Nightly · 04:00', remove: [{ task_id: 8, terminal_id: 'old-1' }, { task_id: 'x', terminal_id: 'bad' }, { task_id: 8, terminal_id: '../x' }] }),
    { task_id: 8, script: 'echo hi', timeout_min: 5, title: 'Nightly · 04:00', remove: [{ task_id: 8, terminal_id: 'old-1' }], grant: null });
  for (const body of [{}, { task_id: 8, script: ' ', timeout_min: 5 }, { task_id: 8, script: 'x'.repeat(4001), timeout_min: 5 }, { task_id: 8, script: 'x', timeout_min: 0 }, { task_id: 8, script: 'x', timeout_min: 721 }, { task_id: -1, script: 'x', timeout_min: 5 }]) {
    assert.throws(() => cleanStart(body), { code: 'VALIDATION_FAILED' }, JSON.stringify(body).slice(0, 60));
  }
});

test('a run starts in the task, removes the earlier terminals first, and its end wakes a waiting poll', async () => {
  const sessions = fakeSessions();
  const host = createScriptHost({ sessions });
  const started = host.start({ task_id: 8, script: 'echo hi', timeout_min: 5, title: 'Nightly', remove: [{ task_id: 8, terminal_id: 'old-1' }] });
  assert.deepEqual(started, { terminal_id: 'run-1' });
  assert.deepEqual(sessions.removed, ['8:old-1']);
  assert.deepEqual([sessions.runs[0].taskId, sessions.runs[0].script, sessions.runs[0].timeoutMs, sessions.runs[0].title], [8, 'echo hi', 5 * 60 * 1000, 'Nightly']);
  assert.deepEqual(await host.status('run-1'), { state: 'running' });
  const waiting = host.status('run-1', 5000);
  sessions.runs[0].onEnd({ outcome: 'exit', exit: 3, duration_ms: 40, terminal_id: 'run-1', log: { log: 'x', truncated: false, bytes: 1 } });
  assert.deepEqual(await waiting, { state: 'ended', outcome: 'exit', exit: 3, duration_ms: 40, log: { log: 'x', truncated: false, bytes: 1 } });
  assert.equal(await host.status('nope'), null);
  // A poll that waits and hears nothing says it still runs.
  host.start({ task_id: 8, script: 'sleep 9', timeout_min: 1 });
  const at = Date.now();
  assert.deepEqual(await host.status('run-2', 60), { state: 'running' });
  assert.ok(Date.now() - at >= 50);
});

test('a task that is gone or archived is refused; an end before runScript returned is kept; an ended run is kept for a while', async () => {
  const sessions = fakeSessions({ states: { 4: 'gone', 5: 'archived' } });
  const host = createScriptHost({ sessions });
  assert.throws(() => host.start({ task_id: 4, script: 'x', timeout_min: 1 }), { code: 'SCRIPT_TASK_NOT_FOUND', statusCode: 404 });
  assert.throws(() => host.start({ task_id: 5, script: 'x', timeout_min: 1 }), { code: 'SCRIPT_TASK_ARCHIVED', statusCode: 409 });
  assert.equal(sessions.runs.length, 0);
  assert.throws(() => createScriptHost({ sessions: null }).start({ task_id: 1, script: 'x', timeout_min: 1 }), { code: 'SCRIPT_HOST_UNAVAILABLE' });

  let clock = 1000;
  const quick = createScriptHost({ sessions: fakeSessions({ endAtOnce: { outcome: 'ended', exit: null, duration_ms: 1, log: null } }), now: () => clock });
  quick.start({ task_id: 1, script: 'x', timeout_min: 1 });
  assert.deepEqual(await quick.status('run-1'), { state: 'ended', outcome: 'ended', exit: null, duration_ms: 1, log: null });
  clock += KEEP_MS + 1;
  quick.start({ task_id: 1, script: 'y', timeout_min: 1 });
  assert.equal(await quick.status('run-1'), null, 'an old ended run is forgotten when the next one starts');
});
