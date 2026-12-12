// The pure rules of continuing an interrupted turn (lib/terminal-restore.js; "Continuing an interrupted turn" in docs/design/terminals.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const restore = require('../lib/terminal-restore');

const MIN = 60 * 1000;
const now = 1_000_000_000_000;

test('the constants and the prompt text are the documented ones', () => {
  assert.equal(restore.CONTINUE_TEXT, 'The service restarted and your last turn was cut off. Check what was already done and continue from where you stopped.');
  assert.equal(restore.CONTINUE_MAX_AGE_MS, 30 * MIN);
  assert.equal(restore.CONTINUE_INTERVAL_MS, 3000);
  assert.equal(restore.MAX_RESTORED, 12, 'at most 12 continues: the restore limit');
});

test('only an agent turn in progress or waiting is remembered', () => {
  const of = (agent, state, awaiting = false) => restore.turnStateOf({ agent, state, awaiting });
  assert.equal(of('claude', 'running'), 'running');
  assert.equal(of('claude', 'done', true), 'waiting');
  assert.equal(of('claude', 'done'), null, 'a finished turn');
  assert.equal(of('claude', 'idle'), null);
  assert.equal(of(null, 'running'), null, 'a shell');
  assert.equal(of('notebook', 'running'), null);
});

test('which terminals continue', () => {
  const decide = (entry, options = {}) => restore.decideContinue(entry, { now, enabled: true, resumable: true, ...options });
  const running = { state: 'running', at: now - MIN };
  assert.deepEqual(decide(running), { outcome: 'continue' });
  assert.equal(decide({ state: 'waiting', at: now - MIN }).outcome, 'waiting', 'a question or an approval: the person answers');
  assert.equal(decide(null).outcome, null, 'finished or not an agent: no entry');
  assert.equal(decide({ state: null, at: 0, continued: now }).outcome, null);
  assert.equal(decide({ state: 'running', at: now - 30 * MIN }).outcome, 'continue', 'exactly 30 minutes still counts');
  assert.deepEqual(decide({ state: 'running', at: now - 30 * MIN - 1 }), { outcome: 'not_continued', reason: 'cut off too long ago' });
  assert.equal(decide(running, { resumable: false }).outcome, 'not_continued', 'no transcript');
  assert.equal(decide(running, { enabled: false }).outcome, 'off');
  assert.equal(decide({ state: 'waiting', at: now }, { enabled: false }).outcome, 'off');
  assert.equal(decide({ state: 'running', at: now - MIN, continued: now - 10 }).outcome, null, 'already continued: never twice for one interruption');
  assert.equal(decide({ state: 'running', at: now, continued: now - MIN }).outcome, 'continue', 'a newer turn is a new interruption');
});

test('the pacing: not before the agent is ready, at most one every 3 s', () => {
  assert.equal(restore.nextContinueAt({ last: 0, readyAt: 5000 }), 5000);
  assert.equal(restore.nextContinueAt({ last: 10000, readyAt: 5000 }), 13000);
  assert.equal(restore.nextContinueAt({ last: 10000, readyAt: 20000 }), 20000);
  const ready = (startedAt, lastOutputAt) => restore.continueReady({ now: 100000, startedAt, lastOutputAt });
  assert.equal(ready(99000, 0), false, 'the shell is too young');
  assert.equal(ready(90000, 99000), false, 'the agent drew something a moment ago');
  assert.equal(ready(90000, 97000), true);
});

test('what is remembered per terminal: the shape, and readable old and broken data', () => {
  const map = restore.readTurns(JSON.stringify({
    '3:abc': { state: 'running', at: 5 }, '3:def': { state: 'waiting', at: 6, continued: 7 }, '3:ghi': { at: 1, continued: 9 },
    'bad key': { state: 'running', at: 1 }, '3:x': { state: 'sleeping', at: 1 }, '3:y': 'text', '3:z': null,
  }));
  assert.deepEqual([...map.keys()], ['3:abc', '3:def', '3:ghi']);
  assert.deepEqual(map.get('3:ghi'), { state: null, at: 1, continued: 9 });
  assert.deepEqual(restore.writeTurns(map), { '3:abc': { state: 'running', at: 5 }, '3:def': { state: 'waiting', at: 6, continued: 7 }, '3:ghi': { at: 1, continued: 9 } });
  for (const bad of [null, undefined, '', 'not json', '[]', '5', 7, []]) assert.equal(restore.readTurns(bad).size, 0, String(bad));
  assert.equal(restore.readTurns({ '1:a': { state: 'running', at: 'no' } }).get('1:a').at, 0);
});

test('typing is told from a page\'s own replies; Claude Code\'s refusal is recognised', () => {
  for (const reply of ['\x1b[I', '\x1b[O', '\x1b[12;40R', '\x1b[?62;4c', '\x1b]11;rgb:0000/0000/0000\x07']) assert.equal(restore.isTyped(reply), false, JSON.stringify(reply));
  for (const key of ['a', '\r', '\x1b', '\x03', 'hello\x1b[I']) assert.equal(restore.isTyped(key), true, JSON.stringify(key));
  assert.equal(restore.resumeRefused('That session is running in the background (c1a0de00-1111-4000-8000-000000000001). Run `claude attach c1a0de00-1111-4000-8000-000000000001` to open it'), true);
  assert.equal(restore.resumeRefused('% claude --resume abc'), false);
});

test('the report: counts, the done flag, markers that clear, nothing without an interruption', () => {
  const report = restore.createRestartReport({ bootId: 'boot-1', now: 42, enabled: true });
  assert.equal(report.view(), null);
  report.add('3:a', 'pending');
  report.add('3:b', 'waiting');
  report.add('4:c', 'not_continued', 'cut off too long ago');
  report.add('4:d', 'pending');
  assert.equal(report.view().done, false, 'the restore is not finished');
  report.finish();
  assert.equal(report.view().done, false, 'a continue still waits');
  report.set('3:a', 'continued');
  report.set('4:d', 'not_continued');
  assert.deepEqual(report.view(), { boot_id: 'boot-1', at: 42, enabled: true, done: true, interrupted: 4, continued: 1, waiting: 3 });
  assert.deepEqual(report.markers(), { 3: { a: 'continued', b: 'waiting' }, 4: { c: 'not_continued', d: 'not_continued' } });
  assert.deepEqual(report.markers([4]), { 4: { c: 'not_continued', d: 'not_continued' } });
  assert.equal(report.clear('3:a'), true);
  assert.equal(report.clear('3:a'), false);
  assert.deepEqual(report.markers([3]), { 3: { b: 'waiting' } });
  assert.equal(report.view().interrupted, 4, 'a cleared marker does not change what the notice says');
  const off = restore.createRestartReport({ bootId: 'boot-2', enabled: false });
  off.add('1:a', 'off');
  off.finish();
  assert.deepEqual([off.view().enabled, off.view().interrupted, off.view().continued, off.view().waiting], [false, 1, 0, 0]);
});

test('planRestore names the terminals over the limit', () => {
  const entries = Array.from({ length: 3 }, (_, i) => ({ key: `1:t${i}`, task: 1, id: `t${i}`, lastUsed: now - i }));
  const plan = restore.planRestore(entries, { now, check: () => null, limit: 2 });
  assert.deepEqual(plan.over.map(entry => entry.key), ['1:t2']);
});
