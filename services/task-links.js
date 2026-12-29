// The web links of a task (table task_links, schema 32; "Task links" in docs/design/task-links.md). The rows belong to the task on its own engine:
// they stay with an archived task, go with a deleted one (cascade) and move with it (services/task-move.js). Every function takes the database and a
// task id that the caller has already checked to be the person's.
const TaskLink = require('../public/js/task-link');

// tasks:links: GET, POST, PUT /v1/tasks/:id/links and DELETE /v1/tasks/:id/links/:linkId, and `links` on the tasks of GET /v1/tasks.
const CAPABILITY = 'tasks:links';
// Who added a link: '' the person, else the kind of program that did it through tcli.
const ADDED_BY = new Set(['', 'claude', 'codex', 'agent']);

const fault = (code, message, statusCode = 400, extra = {}) => Object.assign(new Error(message), { code, statusCode, ...extra });
const notAList = () => fault('INVALID_REQUEST', 'A list of links is required');
const tooMany = () => fault('TOO_MANY_LINKS', 'A task can hold at most 30 links');
const noLink = () => fault('NOT_FOUND', 'There is no such link', 404);

const rowsOf = (db, taskId) => db.prepare('SELECT * FROM task_links WHERE task_id = ? ORDER BY sort_order, id').all(taskId);
const view = row => ({ id: row.id, url: row.url, name: row.name, added_by: row.added_by });
const listLinks = (db, taskId) => rowsOf(db, taskId).map(view);

// One entry of a request -> { url, name }. `index` says which one is wrong.
function checkEntry(entry, index) {
  const url = TaskLink.clean(typeof entry?.url === 'string' ? entry.url.trim() : '');
  if (!url) throw fault('INVALID_URL', 'This is not a web link that can be saved', 400, { index });
  const name = typeof entry.name === 'string' ? entry.name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim() : '';
  if ([...name].length > TaskLink.MAX_NAME) throw fault('NAME_TOO_LONG', 'A link name can have at most 60 characters', 400, { index });
  return { url, name: name || TaskLink.defaultName(url) };
}

const insert = (db, taskId, link, order) => db.prepare('INSERT INTO task_links (task_id, url, name, sort_order, added_by) VALUES (?, ?, ?, ?, ?)')
  .run(taskId, link.url, link.name, order, link.added_by).lastInsertRowid;
const renumber = (db, ids) => { const set = db.prepare('UPDATE task_links SET sort_order = ? WHERE id = ?'); ids.forEach((id, index) => set.run(index, id)); };

// Adds one or several links, appended or inserted at index `at`. -> the whole list.
function addLinks(db, taskId, entries, at) {
  if (!Array.isArray(entries) || !entries.length) throw notAList();
  if (entries.length > TaskLink.MAX_LINKS) throw tooMany();
  const added = entries.map((entry, index) => ({ ...checkEntry(entry, index), added_by: ADDED_BY.has(entry.added_by) ? entry.added_by : '' }));
  return db.transaction(() => {
    const ids = rowsOf(db, taskId).map(row => row.id);
    if (ids.length + added.length > TaskLink.MAX_LINKS) throw tooMany();
    const place = Number.isInteger(at) ? Math.max(0, Math.min(ids.length, at)) : ids.length;
    ids.splice(place, 0, ...added.map(link => insert(db, taskId, link, 0)));
    renumber(db, ids);
    return listLinks(db, taskId);
  })();
}

// The save of the edit dialog, a merge: a row the dialog saw and no longer has is removed, a row with an id is updated, an entry without one is added,
// the order is that of `links`, and a row the dialog never saw (added elsewhere meanwhile) stays after the others. An entry whose row is gone
// (removed elsewhere meanwhile) stays removed. -> the whole list.
function saveLinks(db, taskId, { links, seen } = {}) {
  if (!Array.isArray(links) || !Array.isArray(seen)) throw notAList();
  if (links.length > TaskLink.MAX_LINKS) throw tooMany();
  const wanted = links.map((entry, index) => ({ ...checkEntry(entry, index), id: entry.id }));
  const sawIds = new Set(seen.map(Number));
  return db.transaction(() => {
    const rows = rowsOf(db, taskId);
    const existing = new Set(rows.map(row => row.id));
    const kept = new Set();
    const order = [];
    const update = db.prepare('UPDATE task_links SET url = ?, name = ? WHERE id = ?');
    for (const link of wanted) {
      if (link.id === undefined || link.id === null) { order.push(insert(db, taskId, { ...link, added_by: '' }, 0)); continue; }
      const id = Number(link.id);
      if (!existing.has(id) || kept.has(id)) continue;
      update.run(link.url, link.name, id);
      kept.add(id);
      order.push(id);
    }
    const remove = db.prepare('DELETE FROM task_links WHERE id = ?');
    for (const row of rows) {
      if (kept.has(row.id)) continue;
      if (sawIds.has(row.id)) remove.run(row.id);
      else order.push(row.id);
    }
    if (order.length > TaskLink.MAX_LINKS) throw tooMany();
    renumber(db, order);
    return listLinks(db, taskId);
  })();
}

// Changes one link only: its `url`, its `name` ('' gives the default name of the address) and / or its place `at` (an index; past the end is last).
// Everything is read and written in one transaction, so what another device changed in other links stays. A field not given is kept; so are the id
// and added_by. -> { before: { url, name, added_by, at }, link, at, links }.
function editLink(db, taskId, linkId, { url, name, at } = {}) {
  if (url === undefined && name === undefined && at === undefined) throw fault('INVALID_REQUEST', 'Nothing to change was given');
  if (at !== undefined && !(Number.isInteger(at) && at >= 0)) throw fault('INVALID_REQUEST', 'The place of a link is a whole number');
  return db.transaction(() => {
    const rows = rowsOf(db, taskId);
    const from = rows.findIndex(row => String(row.id) === String(linkId));
    if (from < 0) throw noLink();
    const row = rows[from];
    if (url !== undefined || name !== undefined) {
      const next = checkEntry({ url: url === undefined ? row.url : url, name: name === undefined ? row.name : name });
      db.prepare('UPDATE task_links SET url = ?, name = ? WHERE id = ?').run(next.url, next.name, row.id);
    }
    const to = at === undefined ? from : Math.min(at, rows.length - 1);
    if (to !== from) {
      const ids = rows.map(item => item.id);
      ids.splice(to, 0, ...ids.splice(from, 1));
      renumber(db, ids);
    }
    const links = listLinks(db, taskId);
    return { before: { url: row.url, name: row.name, added_by: row.added_by, at: from }, link: links[to], at: to, links };
  })();
}

// -> { removed: { url, name, added_by, at }, links }; `at` is the index it had, so it can be put back.
function removeLink(db, taskId, linkId) {
  return db.transaction(() => {
    const rows = rowsOf(db, taskId);
    const at = rows.findIndex(row => String(row.id) === String(linkId));
    if (at < 0) throw noLink();
    const [row] = rows.splice(at, 1);
    db.prepare('DELETE FROM task_links WHERE id = ?').run(row.id);
    renumber(db, rows.map(item => item.id));
    return { removed: { url: row.url, name: row.name, added_by: row.added_by, at }, links: listLinks(db, taskId) };
  })();
}

// The task rows of one owner with their `links` ([] when none), with one query for all of them.
function attachLinks(db, owner, tasks) {
  const byTask = new Map();
  for (const row of db.prepare('SELECT l.* FROM task_links l JOIN tasks t ON t.id = l.task_id WHERE t.user_id = ? ORDER BY l.sort_order, l.id').all(owner)) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
    byTask.get(row.task_id).push(view(row));
  }
  return tasks.map(task => ({ ...task, links: byTask.get(task.id) || [] }));
}

// For a task move: what goes into the manifest, and what of it the target keeps (the manifest is from another engine, so it is checked again).
const exportLinks = (db, taskId) => rowsOf(db, taskId).map(({ url, name, added_by, sort_order, created_at }) => ({ url, name, added_by, sort_order, created_at }));
function importLinks(db, taskId, links) {
  let order = 0;
  for (const link of (Array.isArray(links) ? links : []).slice(0, TaskLink.MAX_LINKS)) {
    const url = TaskLink.clean(link?.url);
    if (!url) continue;
    const name = typeof link.name === 'string' && link.name.trim() ? [...link.name.trim()].slice(0, TaskLink.MAX_NAME).join('') : TaskLink.defaultName(url);
    const id = insert(db, taskId, { url, name, added_by: ADDED_BY.has(link.added_by) ? link.added_by : '' }, order++);
    if (typeof link.created_at === 'string' && link.created_at) db.prepare('UPDATE task_links SET created_at = ? WHERE id = ?').run(link.created_at, id);
  }
}

module.exports = { CAPABILITY, listLinks, addLinks, saveLinks, editLink, removeLink, attachLinks, exportLinks, importLinks };
