// The T-Attention task of a restart ("The list and the reminder" in docs/design/terminals.md) over the real T-Attention service on a temporary database,
// and the words and rows of the list and the notice (public/js/restart-recover.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-restart-reminder-')));
process.env.T_AGENT_DATA_DIR = root;
const db = require('../db');
const { createAttentionService } = require('../services/attention');
const { createRestartReminder, reasonOf, titleOf, SETTLED_NOTE, REPLACED_NOTE } = require('../services/restart-reminder');
const R = require('../public/js/restart-recover');

const service = createAttentionService({ db });
const reminderFor = (engine = '', instanceId = 'engine-a') => createRestartReminder({ attention: () => service, instanceId: () => instanceId, engineName: () => engine, log: { warn() {} } });
const tasks = () => service.list({ includeDone: true }).filter(item => item.source === 'restart');
const row = (name, outcome, settled = false) => ({ name, outcome, settled });
test.beforeEach(() => db.prepare('DELETE FROM attention_items').run());
test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('one task per boot, made for the sessions that need the person and closed when all are settled', async () => {
  const reminder = reminderFor();
  await reminder.update('boot-1', [row('a', 'continued'), row('b', 'waiting'), row('c', 'not_continued')]);
  await reminder.update('boot-1', [row('a', 'continued'), row('b', 'waiting'), row('c', 'not_continued', true)]);
  assert.equal(tasks().length, 1);
  const [item] = tasks();
  assert.deepEqual([item.status, item.title, item.attention_reason, item.link_url, item.external_ref],
    ['waiting_user', 'Service restarted: 2 sessions need you', 'b, c', '/?restartList=engine-a', 'restart:engine-a:boot-1']);
  await reminder.update('boot-1', [row('a', 'continued'), row('b', 'waiting', true), row('c', 'not_continued', true)]);
  assert.deepEqual([tasks()[0].status, tasks()[0].result], ['done', SETTLED_NOTE]);
});

test('no task when everything continued by itself or was settled already; the switch off counts', async () => {
  const reminder = reminderFor();
  await reminder.update('boot-1', [row('a', 'continued'), row('b', 'waiting', true)]);
  assert.equal(tasks().length, 0);
  await reminder.update('boot-1', [row('a', 'off')]);
  assert.equal(tasks()[0].title, 'Service restarted: 1 session needs you');
});

test('a newer restart closes the older task of this engine only', async () => {
  await reminderFor().update('boot-1', [row('a', 'waiting')]);
  await reminderFor('K01', 'engine-b').update('boot-9', [row('z', 'waiting')]);
  await reminderFor().replaceOlder('boot-2');
  const byRef = Object.fromEntries(tasks().map(item => [item.external_ref, item]));
  assert.deepEqual([byRef['restart:engine-a:boot-1'].status, byRef['restart:engine-a:boot-1'].result], ['done', REPLACED_NOTE]);
  assert.equal(byRef['restart:engine-b:boot-9'].status, 'waiting_user');
  assert.match(byRef['restart:engine-b:boot-9'].title, / · K01$/);
});

test('long lists of names are cut to the field', () => {
  const names = Array.from({ length: 40 }, (_, i) => `session number ${i}`);
  const reason = reasonOf(names);
  assert.ok(reason.length <= 500);
  assert.match(reason, / and \d+ more$/);
  assert.equal(titleOf(3, ''), 'Service restarted: 3 sessions need you');
});

test('the unsettled sessions are stored without the old ones; a continue never typed counts as not continued', () => {
  const restore = require('../lib/terminal-restore');
  const now = 1e12;
  const entry = { outcome: 'pending', kind: 'terminal', at: 1, boot: 'b', since: now - 1000 };
  const read = restore.readUnsettled({ '1:a': entry, '1:b': { ...entry, since: now - restore.UNSETTLED_MAX_AGE_MS }, '1:c': { ...entry, outcome: 'x' }, bad: entry }, now);
  assert.deepEqual(read.map(row => [row.key, row.outcome, row.reason]), [['1:a', 'not_continued', 'the service stopped']]);
  assert.deepEqual(restore.readUnsettled('not json', now), []);
  assert.deepEqual(restore.readUnsettled(restore.writeUnsettled(read), now), read);
  assert.deepEqual(R.rowParts({ outcome: 'waiting', earlier: true }), ['Waiting for your answer', 'interrupted by an earlier restart']);
});

test('the notice names the sessions; the list says in words what happened', () => {
  const report = { enabled: true, interrupted: 5, continued: 1, waiting: 4 };
  assert.deepEqual(R.reportSentences(report, ['A', 'B']), ['The service restarted.', '2 sessions need you: A, B.', '1 continued by itself.']);
  assert.deepEqual(R.reportSentences({ ...report, continued: 0 }, ['A']), ['The service restarted.', '1 session needs you: A.']);
  assert.equal(R.reportSentences(report, ['A', 'B', 'C', 'D', 'E'])[1], '5 sessions need you: A, B, C and 2 more.');
  assert.deepEqual(R.rowParts({ outcome: 'not_continued', reason: 'the session was used meanwhile', subagents: true }), ['Not continued', 'someone typed into it first', 'sub-agents were running']);
  assert.deepEqual(R.rowParts({ outcome: 'off' }), ['Not continued', 'continuing is switched off']);
  assert.equal(R.reportSentences({ ...report, waiting: 0 }, [], ['A']).at(-1), 'Sub-agents were running in A.');
  const detail = { sessions: [{ outcome: 'waiting', title: 'Claude 2', task_title: 'Site', settled: false }, { outcome: 'continued', title: 'x', settled: false }, { outcome: 'off', title: 'gone', settled: true }] };
  assert.deepEqual(R.needNames(detail), ['Site · Claude 2']);
  assert.equal(R.openRows(detail).length, 2);
  assert.equal(R.canContinue({ outcome: 'waiting' }), false);
});
