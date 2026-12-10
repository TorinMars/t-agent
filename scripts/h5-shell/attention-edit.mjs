// The logic of the T-Attention edit view (EditDialog in AttentionDialogs.jsx; "Edit view" in docs/design/page-attention.md), pure so test/attention-edit.test.js
// checks it without a page: the form of an item, what the person changed (the dirty check of "Discard changes?"), the Reload merge, the options of the
// Parent search field, the "time has passed" check of the When form and the capability of the delete choice.
import { descendantsOf, engineOf, groupOf, keyOf, parentChoices, patchFor } from './attention-model.mjs';
import { scheduleForm, schedulePatch } from './attention-schedule.mjs';

// attention:delete-children: DELETE <engine>/:id?children=lift|delete. This machine always has it (the page and its engine are one version); another
// engine when its /info lists it (null while that is not known yet). Without it the confirm dialog keeps today's flow (confirm, then the 409 message).
export const DELETE_CHILDREN_CAPABILITY = 'attention:delete-children';
export function deleteChildrenOn(sources, engine) {
  if (engine === 'local') return true;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === engine);
  if (!source || !Array.isArray(source.capabilities)) return null;
  return source.capabilities.includes(DELETE_CHILDREN_CAPABILITY);
}

// The edit form as it starts from an item. `timed`: the engine's items carry a schedule (the When / Then fields); `fields`: it has sub-tasks (custom
// status, result, parent).
export function editForm(item, { timed = false, fields = false, now = new Date() } = {}) {
  return {
    ...(timed ? scheduleForm(item, now) : {}),
    title: item.title || '', notes: item.notes || '', status: item.status, priority: item.priority || 'none', due_date: item.due_date || '',
    link_url: item.link_url || '', link_label: item.link_label || '',
    ...(fields ? { custom_status: item.custom_status || '', result: item.result || '', parent_id: item.parent_id == null ? '' : String(item.parent_id) } : {}),
  };
}

// What Save sends: the fields of the form that differ from the item the view opened with ({} when nothing changed).
export function editChanges(opened, form, timed) {
  return { ...(patchFor(opened, form, opened) || {}), ...(timed ? schedulePatch(opened, form) : {}) };
}
export const isDirty = (opened, form, timed) => Object.keys(editChanges(opened, form, timed)).length > 0;

// Whether the live item differs from the snapshot in a field the form shows (a move that only changes the order does not count).
export function changedOutside(opened, live, options = {}) {
  const now = options.now || new Date();
  return JSON.stringify(editForm(opened, { ...options, now })) !== JSON.stringify(editForm(live, { ...options, now }));
}

// Reload: every field the person has not touched takes the live value; a touched one (form differs from the snapshot's) keeps the form's value.
// Returns { form, opened } where `opened` is the live item (the new snapshot Save compares with).
export function reloadMerge(opened, live, form, options = {}) {
  const now = options.now || new Date();
  const was = editForm(opened, { ...options, now });
  const fresh = editForm(live, { ...options, now });
  const merged = {};
  for (const key of Object.keys({ ...fresh, ...form })) {
    const touched = JSON.stringify(form[key]) !== JSON.stringify(was[key]);
    merged[key] = touched || !(key in fresh) ? form[key] : fresh[key];
  }
  return { form: merged, opened: live };
}

// The options of the Parent field for `item`: its own engine's tasks, never the task itself or its sub-tasks, open ones first in the list's order, then
// the finished ones (`finished: true`). `path`: the titles from the top to the task ("A › B"), "Top level" for a task without a parent (its words are
// translated by the page).
export const TOP_LEVEL = 'Top level';
export function parentOptions(items, item) {
  const engine = engineOf(item);
  const byKey = new Map((items || []).filter(entry => engineOf(entry) === engine).map(entry => [keyOf(entry), entry]));
  const parentOf = entry => (entry.parent_id == null ? null : byKey.get(entry.key != null ? `${engine}:${entry.parent_id}` : Number(entry.parent_id)) || null);
  const pathOf = entry => {
    const titles = [];
    const seen = new Set();
    for (let at = entry; at && !seen.has(keyOf(at)); at = parentOf(at)) { seen.add(keyOf(at)); titles.unshift(at.title); }
    return titles.length > 1 ? titles.join(' › ') : TOP_LEVEL;
  };
  const all = parentChoices(items, item).map(entry => ({
    id: entry.id, title: entry.title, path: pathOf(entry), finished: groupOf(entry) === 'closed', status: entry.status,
  }));
  return [...all.filter(option => !option.finished), ...all.filter(option => option.finished)];
}

// How many tasks hang under a task (its sub-tasks at any depth) in the list: the N of the delete dialog.
export const subtaskCount = (items, item) => descendantsOf(items, keyOf(item)).size;

// "This time has passed": When is Once, with a time (not All day), and that wall time is before `now`. The form's date and time are the owner engine's
// wall time; the browser's clock is the best this page has, so a person in another zone from the engine may see a wrong warning at the edges.
export function timePassed(form, now = new Date()) {
  if (!form || form.when !== 'once' || form.allDay) return false;
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(form.onceDate || ''));
  const time = /^(\d{2}):(\d{2})$/.exec(String(form.onceTime || ''));
  if (!date || !time) return false;
  const at = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), Number(time[1]), Number(time[2]));
  return at.getTime() < now.getTime();
}
