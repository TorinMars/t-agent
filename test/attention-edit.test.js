// The logic of the T-Attention edit view (scripts/h5-shell/attention-edit.mjs): the dirty check behind "Discard changes?", the Reload merge, the
// options of the Parent search field, the "time has passed" check (with fixed clocks) and the capability of the delete choice.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'attention-edit.mjs')).href);
const NOW = new Date(2026, 11, 1, 14, 20);
const item = (id, title, extra = {}) => ({ id, key: `local:${id}`, engine: 'local', title, status: 'todo', priority: 'none', sort_order: id, schedule: null, notes: '', due_date: null, parent_id: null, ...extra });
const SHAPE = { timed: true, fields: true, now: NOW };

test('the dirty check: no edits, an edit, and an edit put back', async () => {
  const { editForm, isDirty } = await load();
  const opened = item(1, 'Release');
  const form = editForm(opened, SHAPE);
  assert.equal(isDirty(opened, form, true), false);
  assert.equal(isDirty(opened, { ...form, title: 'Release 2' }, true), true);
  assert.equal(isDirty(opened, { ...form, title: 'Release' }, true), false, 'put back');
  assert.equal(isDirty(opened, { ...form, due_date: '2026-12-24' }, true), true);
  assert.equal(isDirty(opened, { ...form, when: 'once' }, true), true, 'a schedule counts');
  assert.equal(isDirty(opened, { ...form, parent_id: '5' }, true), true);
});

test('changedOutside ignores a change that no field of the form shows', async () => {
  const { changedOutside } = await load();
  const opened = item(1, 'Release');
  assert.equal(changedOutside(opened, { ...opened, updated_at: 'later', sort_order: 9 }, SHAPE), false);
  assert.equal(changedOutside(opened, { ...opened, status: 'review' }, SHAPE), true);
});

test('Reload keeps the fields the person touched and refreshes the others, and takes the live item as the new snapshot', async () => {
  const { editForm, reloadMerge, editChanges } = await load();
  const opened = item(1, 'Release', { notes: 'one' });
  const live = item(1, 'Release', { notes: 'two', status: 'review' });
  const form = { ...editForm(opened, SHAPE), title: 'My title', priority: 'high' };
  const merged = reloadMerge(opened, live, form, SHAPE);
  assert.equal(merged.form.title, 'My title', 'touched');
  assert.equal(merged.form.priority, 'high', 'touched');
  assert.equal(merged.form.notes, 'two', 'untouched: live');
  assert.equal(merged.form.status, 'review', 'untouched: live');
  assert.equal(merged.opened, live);
  // Save now sends only what the person changed, against the live item.
  assert.deepEqual(editChanges(merged.opened, merged.form, true), { title: 'My title', priority: 'high' });
});

test('the Parent options: open tasks first with their path, then finished ones; never the task or its sub-tasks', async () => {
  const { parentOptions } = await load();
  const items = [
    item(1, 'Release 2.186'), item(2, 'Team'), item(3, 'Checklist', { parent_id: 2 }), item(4, 'Notes', { parent_id: 1 }), item(5, 'Deep', { parent_id: 4 }),
    item(6, 'Old', { status: 'done' }), item(7, 'Old notes', { status: 'done', parent_id: 6 }),
    { ...item(1, 'Other engine'), engine: 'remote:7', key: 'remote:7:1' },
  ];
  const options = parentOptions(items, items[0]);
  assert.deepEqual(options.filter(option => ![4, 5].includes(option.id)).map(option => [option.id, option.path, option.finished]), [
    // the list's order (newest first) inside each part
    [3, 'Team › Checklist', false], [2, 'Top level', false], [7, 'Old › Old notes', true], [6, 'Top level', true],
  ]);
  assert.ok(!options.some(option => option.id === 1), 'not the task itself');
  assert.ok(!options.some(option => option.title === 'Other engine'), 'its own engine only');
  const of4 = parentOptions(items, items[3]);
  assert.ok(!of4.some(option => [4, 5].includes(option.id)), 'not itself or its sub-task');
  assert.ok(of4.some(option => option.id === 1 && option.path === 'Top level'));
});

test('a time that has passed: Once with a time before now; not for No date, Repeats or All day', async () => {
  const { timePassed } = await load();
  const once = (onceDate, onceTime, extra = {}) => ({ when: 'once', onceDate, onceTime, ...extra });
  assert.equal(timePassed(once('2026-12-01', '09:00'), NOW), true);
  assert.equal(timePassed(once('2026-12-01', '14:19'), NOW), true);
  assert.equal(timePassed(once('2026-12-01', '14:20'), NOW), false, 'the minute of now is not past');
  assert.equal(timePassed(once('2026-12-01', '15:00'), NOW), false);
  assert.equal(timePassed(once('2026-12-02', '09:00'), NOW), false);
  assert.equal(timePassed(once('2026-11-30', '23:59'), NOW), true);
  assert.equal(timePassed(once('2026-11-30', '09:00', { allDay: true }), NOW), false);
  assert.equal(timePassed({ when: 'none' }, NOW), false);
  assert.equal(timePassed({ when: 'repeat', time: '01:00' }, NOW), false);
  assert.equal(timePassed(once('', ''), NOW), false);
});

test('the delete choice needs the capability: this machine yes, another engine when it lists it, unknown is no', async () => {
  const { deleteChildrenOn, subtaskCount } = await load();
  const sources = [{ key: 'remote:7', capabilities: ['attention:delete-children'] }, { key: 'remote:8', capabilities: ['attention:schedule'] }, { key: 'remote:9' }];
  assert.equal(deleteChildrenOn(sources, 'local'), true);
  assert.equal(deleteChildrenOn(sources, 'remote:7'), true);
  assert.equal(deleteChildrenOn(sources, 'remote:8'), false);
  assert.equal(deleteChildrenOn(sources, 'remote:9'), null);
  const items = [item(1, 'A'), item(2, 'B', { parent_id: 1 }), item(3, 'C', { parent_id: 2 })];
  assert.equal(subtaskCount(items, items[0]), 2, 'at any depth');
});
