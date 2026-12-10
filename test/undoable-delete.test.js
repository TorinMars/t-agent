// The page's helper for Deleting with Undo (scripts/h5-shell/undoable-delete.mjs, "Deleting and undo" in docs/design/deleting-and-undo.md): the
// delete runs at once, the capsule offers Undo, a group of deletions while a capsule shows, the refusal that asks the question instead, failures.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'undoable-delete.mjs')).href);
const failure = (status, error) => Object.assign(new Error(error || 'failed'), { status, data: error ? { error } : null });

function page() {
  const shown = [];
  const liveIds = new Set();
  let next = 0;
  const asked = [];
  const reports = [];
  return {
    shown, liveIds, asked, reports,
    answer: true,
    notify(message, type, options) { next += 1; shown.push({ id: next, message, type, options }); liveIds.add(next); return next; },
    live(id) { return liveIds.has(id); },
  };
}

test('one deletion: removed at once, the capsule with Undo for UNDO_MS, Undo restores', async () => {
  const { createUndoableDeletes, UNDO_MS } = await load();
  assert.equal(UNDO_MS, 8000);
  const p = page();
  const calls = [];
  const undo = createUndoableDeletes({ notify: p.notify, live: p.live });
  const result = await undo.run({
    text: 'Chat deleted',
    remove: async () => { calls.push('remove'); return { ok: true, undo: { kind: 'learn-chat' } }; },
    restore: async () => { calls.push('restore'); },
    gone: answer => calls.push(`gone:${answer.undo.kind}`),
  });
  assert.deepEqual(result, { undoable: true, removed: true });
  assert.deepEqual(calls, ['remove', 'gone:learn-chat'], 'no question, the list changes at once');
  assert.equal(p.shown.length, 1);
  assert.deepEqual([p.shown[0].message, p.shown[0].type, p.shown[0].options.ms, p.shown[0].options.action.label], ['Chat deleted', 'info', UNDO_MS, 'Undo']);
  p.shown[0].options.action.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(2), ['restore']);
  p.shown[0].options.action.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(2), ['restore'], 'once');
});

test('a second deletion while the capsule shows: one capsule for both, Undo puts both back, newest first; after the capsule a new group', async () => {
  const { createUndoableDeletes } = await load();
  const p = page();
  const restored = [];
  const undo = createUndoableDeletes({ notify: p.notify, live: p.live });
  const del = name => undo.run({ text: `${name} deleted`, remove: async () => ({ undo: {} }), restore: async () => { restored.push(name); } });
  await del('Chat');
  await del('Task');
  assert.deepEqual(p.shown.map(item => item.message), ['Chat deleted', '2 deleted']);
  p.shown[1].options.action.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(restored, ['Task', 'Chat']);
  // The capsule went: the next deletion is a group of its own.
  p.liveIds.clear();
  await del('Note');
  assert.equal(p.shown.at(-1).message, 'Note deleted');
});

test('an engine that cannot keep the record: the question, then the plain delete; No deletes nothing; other errors are thrown', async () => {
  const { createUndoableDeletes, askInstead } = await load();
  assert.equal(askInstead(failure(409, 'DELETE_UNDO_UNSUPPORTED')), true);
  assert.equal(askInstead(failure(404)), true, 'an older engine without the route');
  assert.equal(askInstead(failure(404, 'PERSONAL_HOME_NOT_ALLOWED')), true, 'a main engine without the route');
  assert.equal(askInstead(failure(501, 'ATTENTION_X_UNSUPPORTED')), true);
  assert.equal(askInstead(failure(404, 'MEMORY_NOT_FOUND')), false, 'the record is gone: said as an error');
  assert.equal(askInstead(failure(503, 'ATTENTION_MAIN_OFFLINE')), false);
  const p = page();
  const asked = [];
  let answer = true;
  const calls = [];
  const undo = createUndoableDeletes({ notify: p.notify, live: p.live, confirm: async question => { asked.push(question.title); return answer; } });
  const spec = {
    text: 'Task deleted',
    remove: async () => { throw failure(409, 'DELETE_UNDO_UNSUPPORTED'); },
    restore: async () => {},
    gone: () => calls.push('gone'),
    fallback: { question: { title: 'Delete this task?' }, remove: async () => { calls.push('plain'); return null; }, done: 'Task deleted' },
  };
  assert.deepEqual(await undo.run(spec), { undoable: false, removed: true });
  assert.deepEqual(asked, ['Delete this task?']);
  assert.deepEqual(calls, ['plain', 'gone']);
  assert.deepEqual(p.shown.map(item => [item.message, item.type, Boolean(item.options && item.options.action)]), [['Task deleted', 'success', false]], 'never an Undo that cannot work');
  answer = false;
  assert.deepEqual(await undo.run(spec), { undoable: false, removed: false });
  assert.deepEqual(calls, ['plain', 'gone'], 'nothing deleted');
  await assert.rejects(undo.run({ ...spec, remove: async () => { throw failure(503, 'ATTENTION_MAIN_OFFLINE'); } }), /ATTENTION_MAIN_OFFLINE/);
  // A part with its own dialog: it opens, and that dialog asks and deletes.
  let opened = 0;
  assert.deepEqual(await undo.run({ ...spec, fallback: { open: () => { opened += 1; } } }), { undoable: false, removed: false, asked: true });
  assert.equal(opened, 1);
});

test('an Undo that fails is reported, and the other ones of the group still run', async () => {
  const { createUndoableDeletes } = await load();
  const p = page();
  const reports = [];
  const restored = [];
  const undo = createUndoableDeletes({ notify: p.notify, live: p.live, report: (entry, error) => reports.push(`${entry.text}: ${error.message}`) });
  await undo.run({ text: 'Chat deleted', remove: async () => ({ undo: {} }), restore: async () => { restored.push('chat'); } });
  await undo.run({ text: 'Note deleted', remove: async () => ({ undo: {} }), restore: async () => { throw failure(410, 'UNDO_EXPIRED'); } });
  p.shown.at(-1).options.action.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports, ['Note deleted: UNDO_EXPIRED']);
  assert.deepEqual(restored, ['chat']);
});
