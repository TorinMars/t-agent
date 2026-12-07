// The question before a session is deleted or a task is deleted or archived ("Deleting a session" in docs/design/attention-prompt-schedules.md):
// scripts/h5-shell/bound-schedules.mjs is pure, so the keys, the path, the merge of the answers of several engines, the lines and the three kinds of question
// are tested here; the dialogs themselves in scripts/test-h5-attention-bound-delete-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'bound-schedules.mjs')).href);
const at = new Date(2026, 10, 21, 2, 0).toISOString();

test('the keys and the path of the question', async () => {
  const { sessionKey, taskKey, boundPath, BOUND_LIMIT_MS, PAUSE_REASON } = await load();
  assert.equal(BOUND_LIMIT_MS, 3000);
  assert.equal(PAUSE_REASON, 'Its session was deleted');
  assert.equal(sessionKey('inst-a', 4, 't9'), 'inst-a|4|t9');
  assert.equal(sessionKey('', 4, 'default'), '|4|default', 'an engine without an instance id');
  assert.equal(taskKey('inst-a', 4), 'inst-a|4');
  assert.equal(boundPath('/api/attention', { sessions: ['a|1|t1', 'a|1|t2'] }), '/api/attention/bound?sessions=a%7C1%7Ct1%2Ca%7C1%7Ct2');
  assert.equal(boundPath('/api/remote-servers/7/attention', { tasks: ['a|1'] }), '/api/remote-servers/7/attention/bound?tasks=a%7C1');
  assert.equal(boundPath('/api/attention', { sessions: ['a|1|t1'], tasks: ['a|1'] }), '/api/attention/bound?sessions=a%7C1%7Ct1&tasks=a%7C1');
  assert.equal(boundPath('/api/attention'), '/api/attention/bound');
});

test('the answers of several engines become one list, the same schedule only once, each with the base to pause it through', async () => {
  const { mergeBound } = await load();
  const nightly = { id: 5, title: 'Nightly', next_at: at, schedule_text: 'Every day 02:00', paused: false };
  const merged = mergeBound([
    { base: '/api/attention', items: [nightly, { id: 6, title: 'Weekly', next_at: null, paused: true }] },
    { base: '/api/remote-servers/7/attention', items: [nightly, { id: 5, title: 'Other engine', next_at: at }] },
    { base: '/api/remote-servers/8/attention', items: null },
    null,
  ]);
  assert.deepEqual(merged.map(entry => [entry.id, entry.title, entry.base, entry.paused]), [
    [5, 'Nightly', '/api/attention', false], [6, 'Weekly', '/api/attention', true], [5, 'Other engine', '/api/remote-servers/7/attention', false],
  ]);
  assert.deepEqual(mergeBound(undefined), []);
});

test('a line of the list: the title and its next time in this device\'s time, or Paused', async () => {
  const { boundLine } = await load();
  assert.equal(boundLine({ title: 'Nightly', next_at: at }), 'Nightly · 11-21 02:00');
  assert.equal(boundLine({ title: 'Weekly', next_at: null, paused: true }, text => `<${text}>`), 'Weekly · <Paused>');
  assert.equal(boundLine({ title: 'No time', next_at: null }), 'No time');
});

test('the three questions: with items (list, Pause them and ..., error-coloured accept), none (no question) and a failed check (one line, no pause)', async () => {
  const { boundQuestion, pausedNote } = await load();
  const items = [{ id: 1, title: 'Nightly', next_at: at, paused: false }];
  const lead = [{ raw: 'Terminal 1' }];
  assert.equal(boundQuestion('session', { items: [], failed: false }), null, 'nothing bound and the check worked: the delete goes on as before');
  assert.equal(boundQuestion('nonsense', { items }), null);
  const session = boundQuestion('session', { items, lead });
  assert.equal(session.title, 'Delete this session?');
  assert.equal(session.confirmLabel, 'Delete');
  assert.equal(session.extraLabel, 'Pause them and delete');
  assert.equal(session.destructive, true);
  assert.deepEqual(session.body[0], { raw: 'Terminal 1' });
  assert.match(session.body[1], /^These scheduled tasks send prompts to this session\./);
  assert.deepEqual(session.body[2], { raw: 'Nightly · 11-21 02:00' });
  const archive = boundQuestion('task-archive', { items, lead });
  assert.deepEqual([archive.title, archive.confirmLabel, archive.extraLabel], ['Archive this task?', 'Archive', 'Pause them and archive']);
  const remove = boundQuestion('task-delete', { items, lead });
  assert.deepEqual([remove.title, remove.confirmLabel, remove.extraLabel], ['Delete this task?', 'Delete', 'Pause them and delete']);
  const failed = boundQuestion('session', { items: [], failed: true, lead });
  assert.equal(failed.extraLabel, '', 'no pause when the list is not known');
  assert.deepEqual(failed.body, [{ raw: 'Terminal 1' }, 'Could not check the scheduled tasks bound to this session.']);
  assert.equal(boundQuestion('task-archive', { failed: true }).body.at(-1), 'Could not check the scheduled tasks bound to this task.');
  // The words go through `say` (the page's translator).
  assert.equal(boundQuestion('session', { items, say: text => `[${text}]` }).title, '[Delete this session?]');
  assert.equal(pausedNote(0), 'Session deleted');
  assert.equal(pausedNote(2), 'Session deleted. Its scheduled tasks stay paused; Undo does not resume them.');
});
