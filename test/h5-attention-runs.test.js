// The run records of a T-Attention task on the page (scripts/h5-shell/attention-runs.mjs; "Run records" in docs/design/page-attention.md): which
// tasks and engines have them, the request URLs, the answers made safe, the failures, the merging of pages and the time, duration and outcome texts.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'attention-runs.mjs')).href);
const run = (id, startedAt, extra = {}) => ({ id, kind: 'script', trigger: 'schedule', started_at: startedAt, finished_at: null, outcome: 'ok', exit_code: 0, duration_ms: 1200, summary: '', terminal_id: null, has_log: true, log_truncated: false, ...extra });

test('runsOn: this machine always, a linked engine by its capability, unknown as null', async () => {
  const { runsOn, RUNS_CAPABILITY } = await load();
  assert.equal(RUNS_CAPABILITY, 'attention:runs');
  const sources = [{ key: 'remote:7', capabilities: ['attention:schedule', 'attention:runs'] }, { key: 'remote:8', capabilities: ['attention:schedule'] }, { key: 'remote:9' }];
  assert.equal(runsOn(sources, 'local'), true);
  assert.equal(runsOn(sources, 'remote:7'), true);
  assert.equal(runsOn(sources, 'remote:8'), false);
  assert.equal(runsOn(sources, 'remote:9'), null);
  assert.equal(runsOn(sources, 'copy:abc'), null);
  assert.equal(runsOn(null, 'remote:7'), null);
});

test('hasRuns: a schedule or a prompt or script action; a plain task has none', async () => {
  const { hasRuns } = await load();
  assert.equal(hasRuns({ schedule: null, then_action: null }), false);
  assert.equal(hasRuns({ schedule: { kind: 'once', at: '2026-12-01T10:00', tz: 'UTC' } }), true);
  assert.equal(hasRuns({ schedule: JSON.stringify({ kind: 'repeat', rule: { freq: 'daily', time: '09:00' }, tz: 'UTC' }) }), true, 'a schedule as JSON text');
  assert.equal(hasRuns({ schedule: null, then_action: { kind: 'script', task_id: '1', script: 'ls' } }), true);
  assert.equal(hasRuns({ schedule: null, then_action: { kind: 'prompt', task_id: '1', terminal_id: 't1', text: 'hi' } }), true);
  assert.equal(hasRuns({ schedule: null, then_action: { kind: 'remind' } }), false);
  assert.equal(hasRuns(null), false);
});

test('refreshKey changes when a run starts or ends, not with other edits', async () => {
  const { refreshKey } = await load();
  const item = { title: 'A', last_fired_at: '2026-11-30T01:00:00Z', schedule_state: 'waiting', status: 'todo', last_exit: 0 };
  assert.equal(refreshKey(item), refreshKey({ ...item, title: 'B', notes: 'x' }));
  assert.notEqual(refreshKey(item), refreshKey({ ...item, last_fired_at: '2026-11-30T02:00:00Z' }));
  assert.notEqual(refreshKey(item), refreshKey({ ...item, schedule_state: 'due' }));
  assert.notEqual(refreshKey(item), refreshKey({ ...item, last_exit: 2 }));
  assert.equal(refreshKey(null), '');
});

test('the URLs: the item on its own engine base, limit and before, ids escaped', async () => {
  const { runsUrl, logUrl } = await load();
  assert.equal(runsUrl('/api/attention', 5), '/api/attention/5/runs?limit=20');
  assert.equal(runsUrl('/api/remote-servers/7/attention', 5, { before: 41, limit: 10 }), '/api/remote-servers/7/attention/5/runs?limit=10&before=41');
  assert.equal(runsUrl('/api/attention', 5, { before: '' }), '/api/attention/5/runs?limit=20');
  assert.equal(logUrl('/api/attention', 5, 'a/b'), '/api/attention/5/runs/a%2Fb/log');
});

test('fetchRuns and fetchLog go through the given request function and make the answer safe', async () => {
  const { fetchRuns, fetchLog } = await load();
  const calls = [];
  const request = async (method, url) => {
    calls.push([method, url]);
    if (url.endsWith('/log')) return { log: 'hello\n', truncated: true, bytes: 6 };
    return { runs: [run(1, '2026-11-29T01:00:00Z'), { id: 2, kind: 'weird', outcome: 'nope', started_at: '2026-11-30T01:00:00Z', duration_ms: 'x' }, null, { kind: 'script' }], has_more: 1 };
  };
  const page = await fetchRuns(request, '/api/attention', 3, { before: 9 });
  assert.deepEqual(calls[0], ['GET', '/api/attention/3/runs?limit=20&before=9']);
  assert.deepEqual(page.runs.map(entry => entry.id), [2, 1], 'records without an id are dropped, newest first');
  assert.equal(page.hasMore, true);
  assert.equal(page.runs[0].kind, 'remind');
  assert.equal(page.runs[0].outcome, 'failed', 'an unknown outcome is shown as failed');
  assert.equal(page.runs[0].duration_ms, null);
  assert.equal(page.runs[0].summary, '');
  assert.deepEqual(await fetchLog(request, '/api/attention', 3, 1), { log: 'hello\n', truncated: true, bytes: 6, running: false });
  assert.deepEqual(calls[1], ['GET', '/api/attention/3/runs/1/log']);
  assert.deepEqual((await fetchRuns(async () => null, '/api/attention', 3)), { runs: [], hasMore: false });
});

test('failureOf: offline, unsupported (501, or a list route that is not there), a log that is gone, else an error', async () => {
  const { failureOf } = await load();
  const error = (status, code) => Object.assign(new Error(code || `HTTP ${status}`), { status, data: code ? { error: code } : null });
  assert.equal(failureOf(error(409, 'ATTENTION_OWNER_OFFLINE')), 'offline');
  assert.equal(failureOf(error(409, 'SESSION_BUSY')), 'error');
  assert.equal(failureOf(error(501, 'ATTENTION_RUNS_UNSUPPORTED')), 'unsupported');
  assert.equal(failureOf(error(501)), 'unsupported');
  assert.equal(failureOf(error(404, 'NOT_FOUND')), 'unsupported');
  assert.equal(failureOf(error(404, 'LOG_NOT_FOUND'), { log: true }), 'gone');
  assert.equal(failureOf(error(404, 'RUN_NOT_FOUND'), { log: true }), 'gone');
  assert.equal(failureOf(error(500, 'INTERNAL')), 'error');
  assert.equal(failureOf(new Error('Failed to fetch')), 'error');
});

test('mergeRuns: a newer copy replaces its row, pages join newest first; more after a refresh', async () => {
  const { mergeRuns, moreAfterRefresh, oldestId, sortRuns } = await load();
  const first = [run(5, '2026-11-30T05:00:00Z', { outcome: 'running', duration_ms: null }), run(4, '2026-11-30T04:00:00Z')];
  const older = [run(3, '2026-11-30T03:00:00Z'), run(2, '2026-11-30T02:00:00Z')];
  const both = mergeRuns(first, older);
  assert.deepEqual(both.map(entry => entry.id), [5, 4, 3, 2]);
  assert.equal(oldestId(both), 2);
  assert.equal(oldestId([]), null);
  const again = mergeRuns(both, [run(6, '2026-11-30T06:00:00Z'), run(5, '2026-11-30T05:00:00Z', { outcome: 'failed', exit_code: 2 })]);
  assert.deepEqual(again.map(entry => entry.id), [6, 5, 4, 3, 2]);
  assert.equal(again[1].outcome, 'failed', 'the run that ended since replaces its row');
  // The same start: the later id first; ids as text too.
  assert.deepEqual(sortRuns([run('9', '2026-11-30T01:00:00Z'), run('10', '2026-11-30T01:00:00Z')]).map(entry => entry.id), ['10', '9']);
  assert.equal(moreAfterRefresh(2, { runs: first, hasMore: true }, false), true, 'only the first page loaded: its answer decides');
  assert.equal(moreAfterRefresh(40, { runs: first, hasMore: true }, false), false, 'older pages loaded: what was known stays');
});

test('runTime is the local MM-DD HH:mm', async () => {
  const { runTime } = await load();
  const at = new Date(2026, 10, 3, 7, 5);
  assert.equal(runTime(at.toISOString()), '11-03 07:05');
  assert.equal(runTime(''), '');
  assert.equal(runTime(null), '');
  assert.equal(runTime('not a date'), '');
});

test('durationText', async () => {
  const { durationText } = await load();
  assert.equal(durationText(null), '');
  assert.equal(durationText(undefined), '');
  assert.equal(durationText(-5), '');
  assert.equal(durationText(0), '<1 s');
  assert.equal(durationText(400), '<1 s');
  assert.equal(durationText(1000), '1 s');
  assert.equal(durationText(12345), '12 s');
  assert.equal(durationText(59400), '59 s');
  assert.equal(durationText(60000), '1 min');
  assert.equal(durationText(184000), '3 min 4 s');
  assert.equal(durationText(3600000), '1 h');
  assert.equal(durationText(3900000), '1 h 5 min');
});

test('outcomeText and outcomeColor', async () => {
  const { outcomeText, outcomeColor, KIND_LABELS } = await load();
  assert.deepEqual(KIND_LABELS, { remind: 'Reminder', prompt: 'Prompt', script: 'Script' });
  assert.equal(outcomeText(run(1, null, { outcome: 'ok', exit_code: 0 })), 'Exit 0');
  assert.equal(outcomeText(run(1, null, { outcome: 'failed', exit_code: 2 })), 'Exit 2');
  assert.equal(outcomeText(run(1, null, { outcome: 'failed', exit_code: null })), 'Failed');
  assert.equal(outcomeText(run(1, null, { kind: 'prompt', outcome: 'ok' })), 'Sent');
  assert.equal(outcomeText(run(1, null, { kind: 'prompt', outcome: 'busy' })), 'Session busy');
  assert.equal(outcomeText(run(1, null, { kind: 'remind', outcome: 'ok' })), 'Reminded');
  assert.equal(outcomeText(run(1, null, { outcome: 'running' })), 'Running');
  assert.equal(outcomeText(run(1, null, { outcome: 'stopped' })), 'Stopped');
  assert.equal(outcomeText(run(1, null, { outcome: 'skipped' })), 'Skipped');
  assert.equal(outcomeText(null), '');
  assert.equal(outcomeColor('ok'), 'success.main');
  assert.equal(outcomeColor('failed'), 'error.main');
  assert.equal(outcomeColor('busy'), 'warning.main');
  assert.equal(outcomeColor('skipped'), 'warning.main');
  assert.equal(outcomeColor('stopped'), 'text.disabled');
  assert.equal(outcomeColor('mystery'), 'text.disabled');
});

test('logFileName keeps letters of any language and makes a safe name', async () => {
  const { logFileName } = await load();
  assert.equal(logFileName('Nightly backup', 12), 'Nightly-backup-run-12.log');
  assert.equal(logFileName('../../etc/passwd', 'a/b'), 'etc-passwd-run-a_b.log');
  assert.equal(logFileName('', 3), 'task-run-3.log');
  assert.equal(logFileName('\u5907\u4efd \u811a\u672c', 1), '\u5907\u4efd-\u811a\u672c-run-1.log', 'a Chinese title stays');
});

test('the failed filter in the URL, the fields of a background run, the live log and "View log" waiting for its list', async () => {
  const { runsUrl, normalizeRun, fetchRuns, fetchLog, showsLog, wantLog, takeWantedLog } = await load();
  assert.equal(runsUrl('/api/attention', 7, { failed: true }), '/api/attention/7/runs?limit=20&outcome=failed');
  assert.equal(runsUrl('/api/attention', 7, { before: 9, limit: 5, failed: true }), '/api/attention/7/runs?limit=5&before=9&outcome=failed');
  assert.equal(runsUrl('/api/attention', 7), '/api/attention/7/runs?limit=20', 'no filter, no parameter');
  const urls = [];
  const request = async (method, url) => { urls.push(url); return { runs: [], has_more: false }; };
  await fetchRuns(request, '/api/attention', 7, { failed: true });
  assert.deepEqual(urls, ['/api/attention/7/runs?limit=20&outcome=failed']);
  // A run in the background: its run id, no terminal; while it runs its log can be read.
  const running = normalizeRun({ id: 5, kind: 'script', outcome: 'running', run_id: 'run_ab', terminal_id: null, has_log: false });
  assert.deepEqual([running.run_id, running.terminal_id, running.log_live, running.log_removed, showsLog(running)], ['run_ab', null, true, false, true]);
  const ended = normalizeRun({ id: 5, kind: 'script', outcome: 'ok', run_id: 'run_ab', has_log: true });
  assert.deepEqual([ended.log_live, showsLog(ended)], [false, true]);
  const removed = normalizeRun({ id: 4, kind: 'script', outcome: 'ok', has_log: false, log_removed: true });
  assert.deepEqual([removed.log_removed, showsLog(removed)], [true, false]);
  assert.equal(showsLog(normalizeRun({ id: 3, kind: 'remind', outcome: 'ok', has_log: true })), false, 'only a script has a log');
  const live = await fetchLog(async () => ({ log: 'so far\n', truncated: false, bytes: 7, running: true }), '/api/attention', 7, 5);
  assert.deepEqual([live.log, live.running], ['so far\n', true]);
  assert.equal((await fetchLog(async () => ({ log: 'x' }), '/api/attention', 7, 5)).running, false);
  // The request of "View log" is consumed once, by the task it names.
  wantLog('local:7');
  assert.deepEqual([takeWantedLog('local:8'), takeWantedLog('local:7'), takeWantedLog('local:7')], [false, true, false]);
});
