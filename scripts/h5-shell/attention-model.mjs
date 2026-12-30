// The pure logic of the T-Attention page (Attention.jsx, attention-feed.mjs): groups, order, the "Needs you" count, how a live change event updates the
// list, and which change is a reminder. No DOM, no requests, so test/attention-model.test.js runs it in Node. Items are the JSON of `attention_items`
// (see "T-Attention" in docs/design/architecture-features-and-page.md): { id, title, notes, status, priority, due_date, source, attention_reason, link_url, link_label, updated_at, ... }.
// A server with sub-tasks adds `parent_id`, `custom_status`, `result` and `sort_order` (see `hasTree`); an older one sends none of them.
// One list of several engines (this machine and every connected service that has T-Attention, see "T-Attention on the page" in docs/design/page-attention.md): the feed
// tags each item with `engine` (the key of its engine, as h5.js names it: 'local', 'remote:7') and `key` ('<engine>:<id>'), since ids repeat between
// engines. `item.source` stays what it always was: who reported the task ('claude', 'user', ...). Every function here names an item by its `key` when it
// has one, else by its `id` (an untagged list, as the tests and an older page build it), and a `parent_id` always means an item of the same engine.
// The phone list is the "Home view" (`homeGroups`): its grouping is lib/attention-home.js, shared with `t-attention list --tree`.
import attentionHome from '../../lib/attention-home.js';

// ── Engines ──
export const REMOTE_CAPABILITY = 'attention:remote';
// The tasks live on the main engine (services/attention-main.js): an engine that lists it takes part, so its own list is the main engine's.
export const MAIN_CAPABILITY = 'attention:main';
// This machine's own instance id (`state.sources`' local entry), for the session of a task that the main engine holds.
export const localInstanceOf = sources => { const local = (Array.isArray(sources) ? sources : []).find(source => source && source.key === 'local'); return (local && local.instanceId) || null; };
export const engineOf = item => (item && item.engine) || 'local';
// The copy of a device known only through another one (`copy:<instance id>`, attention-feed.mjs): it can only be read here, so the page offers
// no change of it ("Page" in docs/design/attention-copies.md).
export const readOnlyOf = item => engineOf(item).startsWith('copy:');
export const keyOf = item => (item && item.key != null ? item.key : item ? item.id : null);
export const itemKey = (engine, id) => `${engine}:${id}`;
// An item as the feed keeps it: tagged with its engine and key (a new object; the item of the answer is not changed).
export const tagItem = (item, engine) => (item && item.id != null ? { ...item, engine, key: itemKey(engine, item.id) } : item);
// A key ('local:5', 'remote:7:5') or a bare id (an item of this machine) as { engine, id }; null when it cannot be read.
export function parseKey(ref) {
  if (typeof ref === 'number') return Number.isFinite(ref) ? { engine: 'local', id: ref } : null;
  const text = String(ref == null ? '' : ref);
  const cut = text.lastIndexOf(':');
  const id = Number(cut < 0 ? text : text.slice(cut + 1));
  if (!text || !Number.isFinite(id)) return null;
  return { engine: cut < 0 ? 'local' : text.slice(0, cut), id };
}
// The engines whose items the list shows, from `state.sources` of h5.js (the devices of the one task list, in the one order of devices, by name): the ones
// listed there (not hidden by "Show in task list"), and of those the remote ones only when online and advertising REMOTE_CAPABILITY. Before h5.js has
// said what is listed (or on a page without it), and whenever nothing would be left, this machine alone.
export function attentionEngines(sources) {
  const list = Array.isArray(sources) ? sources.filter(source => source && source.key) : [];
  const local = list.find(source => source.key === 'local') || { key: 'local', label: 'This machine', name: '' };
  const pick = source => ({ key: source.key, local: source.key === 'local', label: source.label || '', name: source.name || '', instanceId: source.instanceId || null });
  const listed = list.filter(source => source.listed === true);
  const out = listed.filter(source => source.key === 'local' || (!source.offline && Array.isArray(source.capabilities) && source.capabilities.includes(REMOTE_CAPABILITY)));
  return (out.length ? out : [local]).map(pick);
}
const parentKeyOf = item => {
  const parent = idOf(item && item.parent_id);
  if (parent === null) return null;
  return item.key != null ? itemKey(engineOf(item), parent) : parent;
};

export const STATUSES = ['todo', 'working', 'waiting_user', 'review', 'done', 'failed', 'cancelled'];
export const PRIORITIES = ['high', 'medium', 'low', 'none'];

// English labels (the Chinese ones are in public/js/i18n-zh-ui.js, keyed by these).
export const STATUS_LABELS = {
  todo: 'To do', working: 'Working', waiting_user: 'Needs you', review: 'Review', done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
};
export const PRIORITY_LABELS = { high: 'High', medium: 'Medium', low: 'Low', none: 'No priority' };

// The groups of the list, top to bottom. "Done & failed" is folded by default (Attention.jsx).
export const GROUPS = [
  { key: 'needs', label: 'Needs you', statuses: ['waiting_user'] },
  { key: 'review', label: 'Review', statuses: ['review'] },
  { key: 'working', label: 'Working', statuses: ['working'] },
  { key: 'todo', label: 'To do', statuses: ['todo'] },
  { key: 'closed', label: 'Done & failed', statuses: ['done', 'failed', 'cancelled'], folded: true },
];
const GROUP_OF = Object.fromEntries(GROUPS.flatMap(group => group.statuses.map(status => [status, group.key])));
export const groupOf = item => GROUP_OF[item && item.status] || 'todo';

// The statuses that ask for the user: a change INTO one of them is a reminder (toast, system notification, sound).
export const REMIND_STATUSES = ['waiting_user', 'failed', 'review'];
export const CLOSED_STATUSES = ['done', 'failed', 'cancelled'];

const RANK = { high: 0, medium: 1, low: 2, none: 3 };
const rank = item => (item.priority in RANK ? RANK[item.priority] : RANK.none);
const time = value => { const at = Date.parse(value || ''); return Number.isFinite(at) ? at : 0; };

const order = item => (item && typeof item.sort_order === 'number' && Number.isFinite(item.sort_order) ? item.sort_order : null);

// Within a group: `sort_order` (the highest first, the server's order of the group), then id (the highest first). Items of an older server have no
// `sort_order`: priority (high first), then due date (the earliest first, none last), then updated_at (the newest first), then id.
export function compareItems(a, b) {
  const orderA = order(a);
  const orderB = order(b);
  if (orderA !== null && orderB !== null) return orderB - orderA || (Number(b.id) || 0) - (Number(a.id) || 0);
  const byRank = rank(a) - rank(b);
  if (byRank) return byRank;
  const dueA = a.due_date || '';
  const dueB = b.due_date || '';
  if (dueA !== dueB) {
    if (!dueA) return 1;
    if (!dueB) return -1;
    return dueA < dueB ? -1 : 1;
  }
  const byUpdate = time(b.updated_at) - time(a.updated_at);
  if (byUpdate) return byUpdate;
  return (Number(a.id) || 0) - (Number(b.id) || 0);
}

// The order of the engine blocks inside a group: `engines` (keys, by name), an engine that is not in it after them. Without `engines`:
// this machine first, the others together.
const engineRank = engines => {
  const at = new Map((engines || ['local']).map((key, index) => [key, index]));
  return item => (at.has(engineOf(item)) ? at.get(engineOf(item)) : at.size);
};

// [{ key, label, folded, items }] in GROUPS order; empty groups are left out unless `keepEmpty`. Inside a group the items of one engine are one block,
// in the order of `engines` (by name), each block in the order of `compareItems`.
export function groupItems(items, { keepEmpty = false, engines = null } = {}) {
  const buckets = Object.fromEntries(GROUPS.map(group => [group.key, []]));
  for (const item of items || []) if (item && item.id != null) buckets[groupOf(item)].push(item);
  const rank = engineRank(engines);
  const compare = (a, b) => rank(a) - rank(b) || compareItems(a, b);
  return GROUPS
    .map(group => ({ key: group.key, label: group.label, folded: Boolean(group.folded), items: buckets[group.key].sort(compare) }))
    .filter(group => keepEmpty || group.items.length);
}

// Whether the list comes from a server with sub-tasks, a custom status, a result and the order of /move: its items have the `parent_id` key (null
// for a top-level task). An older server sends no such key: the page then offers no drag and none of these fields.
export const hasTree = items => (items || []).some(item => item && Object.prototype.hasOwnProperty.call(item, 'parent_id'));

// ── Sub-tasks: the tree inside a group ──

// The deepest indent drawn (levels 0 to MAX_INDENT); deeper sub-tasks are drawn at that indent.
export const MAX_INDENT = 3;
const idOf = value => (value === null || value === undefined || value === '' ? null : Number(value));

// The tree of one group: `items` are the group's items in their order (`groupItems`), `all` every item (for the parent of another group). A sub-task
// whose parent is in the same group is drawn under it (depth first, siblings in the group's order); one whose parent is in another group is a top-level
// row of its own group with `parent` (that parent, for the "↳ <title>" hint); one whose parent is not known is a plain top-level row. Never loops,
// even on a cycle in the data. Returns [{ item, depth, indent, parent, children: [...] }].
export function buildTree(items, all = items) {
  const list = items || [];
  const inGroup = new Map(list.map(item => [keyOf(item), item]));
  const known = new Map((all || []).filter(item => item && item.id != null).map(item => [keyOf(item), item]));
  const kids = new Map();
  for (const item of list) {
    const parent = parentKeyOf(item);
    if (parent !== null && parent !== keyOf(item) && inGroup.has(parent)) {
      if (!kids.has(parent)) kids.set(parent, []);
      kids.get(parent).push(item);
    }
  }
  const seen = new Set();
  const node = (item, depth, parent) => {
    seen.add(keyOf(item));
    const children = (kids.get(keyOf(item)) || []).filter(child => !seen.has(keyOf(child))).map(child => node(child, depth + 1, null));
    return { item, depth, indent: Math.min(depth, MAX_INDENT), parent, children };
  };
  const roots = [];
  for (const item of list) {
    if (seen.has(keyOf(item))) continue;
    const parent = parentKeyOf(item);
    if (parent !== null && parent !== keyOf(item) && inGroup.has(parent)) continue; // drawn under its parent
    roots.push(node(item, 0, parent !== null && parent !== keyOf(item) ? known.get(parent) || null : null));
  }
  // A cycle inside the group (a data error) leaves rows that no root reached: they are drawn as top-level rows.
  for (const item of list) if (!seen.has(keyOf(item))) roots.push(node(item, 0, null));
  return roots;
}

// ── The phone list: the Home view of the t-attention skill ──

// The sections of the phone list, top to bottom (then the "Done: N" line): Needs you (waiting_user, then review), Working, To do.
export const HOME_SECTIONS = attentionHome.HOME_SECTIONS.map(section => ({ key: section.key, label: section.label, statuses: [...section.statuses] }));

// The phone list (lib/attention-home.js `homeView`, the grouping of `t-attention list --tree`): every section (an empty one too) with whole trees, a
// tree in the section of its most urgent open task, each row with its own status; finished tasks only counted (`done`), except a finished parent
// that keeps an open sub-task under it. Inside a section the trees of one engine keep the order of `engines` (by name) after the status
// order of the shared rules, and `compareItems` decides between equals. Nodes have the shape of `buildTree` ({ item, depth, indent, parent: null,
// children }), so they draw (and collapse) the same way. An older server (no `parent_id`) gives one row per task, in the section of its status.
// -> { sections: [{ key, label, statuses, nodes }], done }
// A task that waits for its scheduled time (`isWaiting`) is not in these sections: it is in Scheduled or Recurring (`timedSections`).
export function homeGroups(items, { engines = null } = {}) {
  const rank = engineRank(engines);
  const view = attentionHome.homeView((items || []).filter(item => !isWaiting(item)), { keyOf, parentOf: parentKeyOf, compare: (a, b) => rank(a) - rank(b) || compareItems(a, b) });
  const node = entry => ({ item: entry.item, depth: entry.depth, indent: Math.min(entry.depth, MAX_INDENT), parent: null, children: entry.children.map(node) });
  return { sections: view.sections.map(section => ({ key: section.key, label: section.label, statuses: section.statuses, nodes: section.nodes.map(node) })), done: view.done };
}

// The line under the title of a phone row, by its section (the columns of the Home view): Needs you shows what the user has to do (what is pending,
// else the reason; a review with neither waits for the user's confirmation), Working the custom status and the first line of the notes, To do
// nothing. A row of another status in Needs you (the parent of a task that needs the user) shows nothing there. -> { kind, text } or null; `kind`
// 'reason', 'confirm' (the English text to translate) or 'progress'.
export function homeDetail(item, section) {
  if (!item) return null;
  if (section === 'needs_you') {
    if (item.status !== 'waiting_user' && item.status !== 'review') return null;
    const text = pendingLine(item);
    if (text) return { kind: 'reason', text };
    return item.status === 'review' ? { kind: 'confirm', text: 'Waits for your confirmation' } : null;
  }
  if (section === 'working') {
    // A line of the notes that only says the title again is left out (the notes of a command to an assignee begin with its title).
    const title = String(item.title || '').trim();
    const note = String(item.notes || '').split('\n').map(line => line.trim()).find(line => line && line !== title) || '';
    const text = [String(item.custom_status || '').trim(), note].filter(Boolean).join(' \u00b7 ');
    return text ? { kind: 'progress', text } : null;
  }
  return null;
}

// A time as MM-DD HH:MM in local time ('' for none), as the Home view writes it.
export function shortTime(value) {
  const at = Date.parse(value || '');
  if (!Number.isFinite(at)) return '';
  const date = new Date(at);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The rows a tree shows, top to bottom ([{ id, key, depth, indent, hasChildren }]); the sub-tasks of a key (or id) in `collapsed` are left out.
export function visibleRows(tree, collapsed = new Set()) {
  const out = [];
  const walk = nodes => {
    for (const entry of nodes) {
      out.push({ id: entry.item.id, key: keyOf(entry.item), depth: entry.depth, indent: entry.indent, hasChildren: entry.children.length > 0 });
      if (!collapsed.has(keyOf(entry.item))) walk(entry.children);
    }
  };
  walk(tree || []);
  return out;
}

// The direct sub-tasks of a key (or id) (any group), in the order of `compareItems`.
export const childrenOf = (items, ref) => (items || []).filter(item => item && parentKeyOf(item) === ref && keyOf(item) !== ref).sort(compareItems);

// The keys (or ids) of every sub-task of a key (or id), at any depth (any group). Never loops.
export function descendantsOf(items, ref) {
  const out = new Set();
  const queue = [ref];
  while (queue.length) {
    const current = queue.shift();
    for (const item of items || []) {
      if (item && parentKeyOf(item) === current && !out.has(keyOf(item)) && keyOf(item) !== ref) { out.add(keyOf(item)); queue.push(keyOf(item)); }
    }
  }
  return out;
}

// The tasks the Parent select offers for `item`: every other task of its own engine that is not one of its sub-tasks, in the list's order (by group).
export function parentChoices(items, item) {
  const blocked = descendantsOf(items, keyOf(item));
  blocked.add(keyOf(item));
  const engine = engineOf(item);
  return groupItems(items).flatMap(group => group.items).filter(entry => !blocked.has(keyOf(entry)) && engineOf(entry) === engine);
}

// The collapsed parents remembered in localStorage: a JSON list of ids (this machine's tasks) and keys ('remote:7:5', another engine's). Bad data reads
// as none.
const COLLAPSED_KEY_RE = /^[a-z][\w-]*(?::[\w-]+)*:\d+$/;
export function readCollapsed(text) {
  try {
    const list = JSON.parse(text || '[]');
    return new Set(Array.isArray(list) ? list.filter(id => Number.isFinite(id) || (typeof id === 'string' && id.length <= 200 && COLLAPSED_KEY_RE.test(id))) : []);
  } catch { return new Set(); }
}
// The name a collapsed parent is remembered by: its id for a task of this machine (as before there were engines), else its key.
export const collapseId = item => (engineOf(item) === 'local' ? item.id : keyOf(item));

// ── Moving: the body of POST /api/attention/:id/move, and the list the page shows before the answer ──

// The status a drop on the title of a group gives: the group's first status ("Done & failed" gives done; the phone's Needs you gives waiting_user).
export const statusesOfGroup = key => ([...GROUPS, ...HOME_SECTIONS].find(group => group.key === key) || { statuses: [] }).statuses;
export const statusOfGroup = key => statusesOfGroup(key)[0] || null;

// The list after the item `ref` (its key, or id) moved, as the page draws it until the server answers: `move` is the body of /move ({ before } |
// { after } | { position, status }, with the ids of its own engine). Only the moved item changes: its `sort_order` goes between its new neighbours of the
// group and engine (or above / below all of them) and, with `status`, its status. Its sub-tasks need no change: they are drawn under it. null when the
// move cannot be shown (an unknown item).
export function moveLocal(items, ref, move) {
  const list = Array.isArray(items) ? items : [];
  const moving = list.find(item => keyOf(item) === ref);
  if (!moving || !move) return null;
  const status = move.status || moving.status;
  const next = { ...moving, status };
  const peers = list.filter(item => keyOf(item) !== ref && groupOf(item) === groupOf(next) && engineOf(item) === engineOf(moving)).sort(compareItems);
  const at = item => order(item) ?? 0;
  let value;
  const target = move.before ?? move.after;
  if (target !== undefined && target !== null) {
    const index = peers.findIndex(item => item.id === target);
    if (index < 0) return null;
    if (move.before !== undefined) value = index > 0 ? (at(peers[index - 1]) + at(peers[index])) / 2 : at(peers[index]) + 1;
    else value = index < peers.length - 1 ? (at(peers[index]) + at(peers[index + 1])) / 2 : at(peers[index]) - 1;
  } else if (move.position === 'bottom') value = peers.length ? Math.min(...peers.map(at)) - 1 : 0;
  else value = peers.length ? Math.max(...peers.map(at)) + 1 : 0;
  next.sort_order = value;
  return list.map(item => (keyOf(item) === ref ? next : item));
}

// The list after a change drawn at once (`shown`, made from `before`) failed: every item that change touched goes back to its copy in `before`, unless a
// newer copy (a live event, an answer) replaced it in `now` meanwhile.
export function rollbackItems(now, before, shown) {
  const was = new Map((before || []).map(item => [keyOf(item), item]));
  const touched = new Map((shown || []).filter(item => was.get(keyOf(item)) !== item).map(item => [keyOf(item), item]));
  return (now || []).map(item => (touched.get(keyOf(item)) === item && was.has(keyOf(item)) ? was.get(keyOf(item)) : item));
}

// The move of a keyboard step in the edit view ('up', 'down', 'top') among the item's siblings of its group and engine (the rows of its engine drawn at
// the same level next to it): the body of /move (with ids), or null when it cannot go there. `ref` is the item's key (or id).
export function stepMove(items, ref, step) {
  const item = (items || []).find(entry => keyOf(entry) === ref);
  if (!item) return null;
  const group = groupItems(items).find(entry => entry.key === groupOf(item));
  if (!group) return null;
  const find = nodes => {
    for (const entry of nodes) {
      if (keyOf(entry.item) === ref) return nodes;
      const deeper = find(entry.children);
      if (deeper) return deeper;
    }
    return null;
  };
  const siblings = (find(buildTree(group.items, items)) || []).filter(entry => engineOf(entry.item) === engineOf(item)).map(entry => entry.item.id);
  const id = item.id;
  const index = siblings.indexOf(id);
  if (step === 'top') return index > 0 ? { before: siblings[0] } : null;
  if (step === 'up') return index > 0 ? { before: siblings[index - 1] } : null;
  if (step === 'down') return index >= 0 && index < siblings.length - 1 ? { after: siblings[index + 1] } : null;
  return null;
}

// A reminder that is due now: a "Remind me" task whose time came and that is not done yet (`schedule_state === 'due'`). A prompt or a script that is
// due is the engine's own business (a script runs; a prompt that was not sent is in Needs you already), so it is no reminder.
export const isDueReminder = item => Boolean(item) && item.schedule_state === 'due' && !CLOSED_STATUSES.includes(item.status) && thenOf(item).kind === 'remind';
// THE count of "Needs you": the number on the Attention button (the rail, and a phone's menu button) and in the header line of the panel. Tasks that wait
// for the person (waiting_user), tasks in review, and reminders that are due: each task once.
export const needsCount = items => (items || []).filter(item => item && (item.status === 'waiting_user' || item.status === 'review' || isDueReminder(item))).length;

// The list after one change event of GET /api/attention/stream ({ kind: 'created' | 'updated' | 'deleted', item, previous, event }). A new list is returned
// (the store compares by reference); an event for an item that is not known is added (created or updated), a delete of an unknown one changes nothing.
export function applyChange(items, change) {
  const list = Array.isArray(items) ? items : [];
  if (!change || !change.item || change.item.id == null) return list;
  const id = keyOf(change.item);
  const at = list.findIndex(item => keyOf(item) === id);
  if (change.kind === 'deleted') return at < 0 ? list : list.filter(item => keyOf(item) !== id);
  if (at < 0) return [...list, change.item];
  // An older copy (a late event after a newer list was read) does not replace a newer one.
  if (time(change.item.updated_at) && time(list[at].updated_at) > time(change.item.updated_at)) return list;
  const next = list.slice();
  next[at] = change.item;
  return next;
}

// A reminder for a change that moves a task INTO waiting_user, failed or review (a task created in one of them counts too); null for anything else.
export function reminderFor(change) {
  if (!change || change.kind === 'deleted' || !change.item) return null;
  const { item, previous } = change;
  // A scheduled "Remind me" task whose time came (the owner engine published it with `scheduled_due: true`, once per firing): "Due now: <title>".
  if (change.scheduled_due === true && !CLOSED_STATUSES.includes(item.status) && !REMIND_STATUSES.includes(item.status)) {
    return { id: item.id, status: item.status, label: 'Due now', title: String(item.title || ''), reason: String(item.attention_reason || ''), due: true };
  }
  if (!REMIND_STATUSES.includes(item.status)) return null;
  // A finished sub-task (review) is no reminder: the main task reports when the whole work is done; a sub-task that needs the person or failed still is.
  if (item.status === 'review' && item.parent_id !== null && item.parent_id !== undefined) return null;
  if (previous && previous.status === item.status) return null;
  // A move (POST /move publishes every task whose order or status changed with `reorder: true`; the renumbered neighbours with `event: null`) is a
  // reminder only when it changed the status.
  if (change.kind === 'updated' && change.reorder === true && (!change.event || change.event.type !== 'status')) return null;
  if (change.kind === 'updated' && MOVE_EVENTS.has(change.event && change.event.type) && !(change.event.to_status && change.event.to_status !== change.event.from_status)) return null;
  return { id: item.id, status: item.status, label: STATUS_LABELS[item.status], title: String(item.title || ''), reason: String(item.attention_reason || '') };
}

// Whether a reminder also shows the in-page notice. The one exception is a review that ends a plain Claude turn (the listener's plain_turn_end on this
// one change event); every other change keeps its notice. The sound and the system notification do not depend on this.
export const showsNotice = change => !(change && change.plain_turn_end === true && change.item && change.item.status === 'review');

// A link of a task may be opened: a web address, or a page address of this app (one leading '/', not '//').
export function safeLink(url) {
  const text = String(url || '').trim();
  if (/^https?:\/\/[^\s]+$/i.test(text)) return { url: text, external: true };
  if (/^\/(?![/\\])[^\s]*$/.test(text)) return { url: text, external: false };
  return null;
}

// The web links inside a read-only text (a reason, a summary, the last reply, a history line), as parts to draw: [{ text }] for plain text and
// [{ url, text }] for a link. Only http:// and https:// addresses are links (never javascript:, data: or any other scheme). An address ends at white
// space, at quotes or angle brackets and at CJK text or punctuation; trailing punctuation (.,;:!?'" and closing brackets, and the CJK ones) is left
// out of it, but a closing bracket that closes one inside the address stays (https://en.wikipedia.org/wiki/A_(b)).
const URL_IN_TEXT = /https?:\/\/[^\s<>"\u2018-\u201f\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]+/gi;
const TRAILING = /[.,;:!?'"\u2018-\u201f\u3001\u3002\uff01\uff0c\uff0e\uff1a\uff1b\uff1f]$/;
const CLOSERS = { ')': '(', ']': '[', '}': '{' };
const count = (text, char) => text.split(char).length - 1;
function trimUrl(url) {
  let out = url;
  for (;;) {
    const last = out.slice(-1);
    if (TRAILING.test(last)) { out = out.slice(0, -1); continue; }
    if (CLOSERS[last] && count(out, last) > count(out, CLOSERS[last])) { out = out.slice(0, -1); continue; }
    return out;
  }
}
export function linkParts(text) {
  const source = String(text ?? '');
  const parts = [];
  const plain = value => { if (!value) return; const last = parts[parts.length - 1]; if (last && !last.url) last.text += value; else parts.push({ text: value }); };
  let at = 0;
  for (const match of source.matchAll(URL_IN_TEXT)) {
    const url = trimUrl(match[0]);
    let host = '';
    try { const parsed = new URL(url); host = ['http:', 'https:'].includes(parsed.protocol) ? parsed.hostname : ''; } catch { host = ''; }
    if (!host) continue; // 'https://' alone, or not an address at all: left as text
    plain(source.slice(at, match.index));
    parts.push({ url, text: url });
    at = match.index + url.length;
  }
  plain(source.slice(at));
  return parts;
}

// The fields of the edit form that differ from the item, as the body of PATCH /api/attention/:id (null when nothing changed).
// Empty notes and an empty due date are sent as null (cleared).
// `opened`: the item as it was when the edit view opened (the form started from it). A field is sent only when the form differs from `opened`, so a
// field the person did not touch is never sent, even when the live `item` changed meanwhile (an agent moved the task to Review).
export function patchFor(live, form, opened = live) {
  const item = opened || live;
  const out = {};
  const title = String(form.title || '').trim();
  if (title !== String(item.title || '')) out.title = title;
  const notes = String(form.notes || '');
  if (notes !== String(item.notes || '')) out.notes = notes.trim() ? notes : null;
  if (form.status && form.status !== item.status) out.status = form.status;
  if (form.priority && form.priority !== (item.priority || 'none')) out.priority = form.priority;
  const due = String(form.due_date || '');
  if (due !== String(item.due_date || '')) out.due_date = due || null;
  // The fields of a server with sub-tasks, only when the form has them: an empty one is cleared (null).
  for (const key of ['custom_status', 'result']) {
    if (form[key] === undefined) continue;
    const value = String(form[key] || '').trim();
    if (value !== String(item[key] || '')) out[key] = value || null;
  }
  // The link and its label, when the form has them: an empty one is cleared (null).
  for (const key of ['link_url', 'link_label']) {
    if (form[key] === undefined) continue;
    const value = String(form[key] || '').trim();
    if (value !== String(item[key] || '')) out[key] = value || null;
  }
  if (form.parent_id !== undefined) {
    const parent = idOf(form.parent_id);
    if (parent !== idOf(item.parent_id)) out.parent_id = parent;
  }
  return Object.keys(out).length ? out : null;
}

// The date of today in the local time zone (YYYY-MM-DD), to mark an overdue due date.
export function today(now = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
export const overdue = (item, day = today()) => Boolean(item && item.due_date && !CLOSED_STATUSES.includes(item.status) && item.due_date < day);

// ── Context recall: the context card, the timeline and the jump back (see "T-Attention on the page" in docs/design/page-attention.md) ──

// `item.context` as an object (the API sends it parsed; a JSON string is read too). Never throws.
export function contextOf(item) {
  const raw = item && item.context;
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { const value = JSON.parse(raw); return value && typeof value === 'object' ? value : {}; } catch { return {}; }
}

// The one line under the title of a row that needs the user: what is pending, else the reason.
export function pendingLine(item) {
  const pending = contextOf(item).pending;
  if (pending && pending.text) return String(pending.text);
  return item && item.attention_reason ? String(item.attention_reason) : '';
}

// The timeline sentences: an English fixed part (`key`, translated by the page) and the variable text (shown as it is).
export const ACTIVITY_SENTENCES = {
  prompt: 'You asked', permission: 'Asked for permission', question: 'Asked you a question', resumed: 'Work resumed',
  turn_end: 'Finished a turn', error: 'Error', session_end: 'Session ended', note: 'Note',
};
export const STATUS_SENTENCES = {
  todo: 'Moved to To do', working: 'Started working', waiting_user: 'Now needs you', review: 'Ready for your review',
  done: 'Marked done', failed: 'Failed', cancelled: 'Cancelled',
};
const QUIET_FIELDS = new Set(['context', 'meta', 'attention_reason', 'activity', 'excerpt', 'updated_at', 'source', 'sort_order', 'completed_at', 'move', 'reason']);
// The fields with a sentence of their own; the others of an update are listed in one "Changed: …".
const OWN_FIELDS = new Set(['custom_status', 'result', 'parent_id']);
// The event types of a move. The server stores a move as an `updated` (or, with a new status, `status`) event whose data has `move`; a move that also
// changed the status has the status sentence; the order alone is "Moved", once for a run of moves.
export const MOVE_EVENTS = new Set(['moved', 'move', 'reordered']);
const dataOf = event => {
  if (!event || !event.data) return {};
  if (typeof event.data === 'object') return event.data;
  try { return JSON.parse(event.data) || {}; } catch { return {}; }
};

// The new value of a field in an event's data: the value itself, or `to` of a { from, to } pair.
const newValue = value => (value && typeof value === 'object' && !Array.isArray(value) && 'to' in value ? value.to : value);

// The sentences of the fields with their own (custom status, result, parent). `titleOf(id)` names a parent ('' when not known).
function fieldSentences(data, titleOf) {
  const out = [];
  if ('custom_status' in data) { const value = newValue(data.custom_status); out.push(value ? { key: 'Custom status', text: String(value), kind: 'custom_status' } : { key: 'Custom status cleared', text: '', kind: 'custom_status' }); }
  if ('result' in data) { const value = newValue(data.result); out.push(value ? { key: 'Result', text: String(value), kind: 'result' } : { key: 'Result cleared', text: '', kind: 'result' }); }
  if ('parent_id' in data) {
    const parent = idOf(newValue(data.parent_id));
    const title = parent === null ? '' : String(titleOf(parent) || '');
    out.push(parent === null ? { key: 'Now top-level', text: '', kind: 'parent' } : { key: 'Moved under', text: title || `#${parent}`, kind: 'parent', joined: true });
  }
  return out;
}

const AGENT_SCRIPT_SENTENCES = { set: 'Script set by an agent', changed: 'Script changed by an agent', removed: 'Script removed by an agent', run: 'Script run by an agent' };

// One event as its sentences ([] when it says nothing a person needs to read: an update of the context only, or of the order alone).
export function eventSentences(event, titleOf = () => '') {
  if (!event) return [];
  const data = dataOf(event);
  if (event.type === 'activity') {
    const text = String(data.text || '');
    // The notes of the row buttons are stored in English ("Handled", "Rejected: <reason>"): they read as sentences of their own, translated.
    if (data.kind === 'note' && text === 'Handled') return [{ key: 'Handled', text: '', kind: 'note' }];
    if (data.kind === 'note' && /^Rejected(?::|$)/.test(text)) return [{ key: 'Rejected', text: text.replace(/^Rejected:?\s*/, ''), kind: 'note' }];
    if (data.kind === 'approval' && data.by === 'steward') {
      if (data.decision === 'allow') return [{ key: 'The steward allowed', text: [data.tool, data.command].filter(Boolean).join(' '), kind: 'note' }];
      if (data.decision === 'leave') return [{ key: 'The steward left it to you', text: String(data.reason || ''), kind: 'note' }];
      return [{ key: 'The steward did not decide in time', text: '', kind: 'note' }];
    }
    return [{ key: ACTIVITY_SENTENCES[data.kind] || 'Note', text, kind: data.kind || 'note' }];
  }
  if (event.type === 'status') return [{ key: STATUS_SENTENCES[event.to_status] || 'Status changed', text: '', kind: 'status', status: event.to_status }, ...fieldSentences(data, titleOf)];
  if (event.type === 'created') return [{ key: 'Created', text: '', kind: 'created' }];
  // The own authorization of a scheduled script ("Schedule grants" in docs/design/attention-schedule-runs.md): issued, or revoked (with the reason in English,
  // a fixed set that the page translates: `reason: true`).
  // What an agent did to a script, with its terminal as the actor (`kind: 'updated'` shows it).
  if (event.type === 'script_by_agent') return [{ key: AGENT_SCRIPT_SENTENCES[data.what] || AGENT_SCRIPT_SENTENCES.changed, text: '', kind: 'updated' }];
  if (event.type === 'grant_issued') return [{ key: 'Script permissions issued', text: '', kind: 'note' }];
  if (event.type === 'grant_revoked') return [{ key: 'Script permissions revoked', text: String(data.reason || ''), kind: 'note', reason: true }];
  // Prompt schedules ("Deleting a session", "Pause" and "Delivering a prompt" in docs/design/attention-prompt-schedules.md): paused (the reason is one of a fixed set the
  // page translates), resumed, a bound session that was deleted, and a prompt that went to a new session of the same conversation.
  if (event.type === 'schedule_paused') return [{ key: 'Schedule paused', text: String(data.reason || ''), kind: 'note', reason: true }];
  if (event.type === 'schedule_resumed') return [{ key: 'Schedule resumed', text: '', kind: 'note' }];
  if (event.type === 'bound_session_deleted') return [{ key: 'The bound session was deleted', text: '', kind: 'note' }];
  if (event.type === 'prompt_rebound') return [{ key: data.resumed === false ? 'Sent to a new conversation: the earlier one could not be resumed' : 'Continued the conversation in a new session', text: '', kind: 'note' }];
  if (event.type === 'deleted') return [{ key: 'Deleted', text: '', kind: 'deleted' }];
  if (MOVE_EVENTS.has(event.type)) return [{ key: 'Moved', text: '', kind: 'moved' }, ...fieldSentences(data, titleOf)];
  if (event.type === 'updated' && data.move !== undefined) return [{ key: 'Moved', text: '', kind: 'moved' }, ...fieldSentences(data, titleOf)];
  if (event.type === 'updated') {
    const fields = Object.keys(data).filter(field => !QUIET_FIELDS.has(field) && !OWN_FIELDS.has(field));
    return [...(fields.length ? [{ key: 'Changed', text: fields.map(field => field.replace(/_/g, ' ')).join(', '), kind: 'updated' }] : []), ...fieldSentences(data, titleOf)];
  }
  return [];
}

// One event as a sentence (its first), or null.
export const eventSentence = (event, titleOf) => eventSentences(event, titleOf)[0] || null;

// The local calendar day of a time (YYYY-MM-DD), '' for none.
export function dayOf(value) {
  const at = Date.parse(value || '');
  return Number.isFinite(at) ? today(new Date(at)) : '';
}

// The events (the API sends them newest first) as days, oldest first, each with its sentences oldest first.
// A run of moves one after another (dragging a row up and down) is one "Moved", at the time of the last one. `titleOf(id)` names a parent.
export function timeline(events, titleOf) {
  const rows = (events || [])
    .filter(Boolean)
    .map(event => ({ event, at: Date.parse(event.at || '') }))
    .sort((a, b) => (a.at || 0) - (b.at || 0) || (Number(a.event.id) || 0) - (Number(b.event.id) || 0))
    .flatMap(row => eventSentences(row.event, titleOf).map((sentence, index) => ({ ...row, sentence, index })));
  const days = [];
  for (const row of rows) {
    const day = dayOf(row.event.at);
    if (!days.length || days.at(-1).day !== day) days.push({ day, items: [] });
    const items = days.at(-1).items;
    const entry = { id: row.index ? `${row.event.id}.${row.index}` : row.event.id, at: row.event.at, actor: row.event.actor || '', ...row.sentence };
    const last = items.at(-1);
    if (entry.kind === 'moved' && last && last.kind === 'moved') { items[items.length - 1] = entry; continue; }
    items.push(entry);
  }
  return days;
}

// Back to where the task runs: the T-Agent terminal it runs in, when that task is in the list of this machine the page shows; else the
// command that resumes the session; null when neither is known. `groups` is `state.taskList.groups` (tasks with their ids).
// Whether the session of a context ran on this machine: `context.host` (the listener's os.hostname()) against `localHost` (GET /api/attention
// `host`). Unknown on either side counts as this machine (older items, a listener that sent no host).
export function onThisMachine(context, localHost) {
  const host = context && typeof context.host === 'string' ? context.host.trim().toLowerCase() : '';
  const here = typeof localHost === 'string' ? localHost.trim().toLowerCase() : '';
  return !host || !here || host === here;
}

// An item of another engine (`sourceKey` 'remote:7'): `tasks` is `state.taskList.tasks` (the rows of the one list, each with its `source` and `ref`), and
// its terminal opens when that engine's task is listed there (`taskId` is then the row's ref, which `ui.actions.openRow` takes); `localHost` is then the
// host of that engine's answer.
// A session that is gone (its task is listed, the task's sessions are known and the terminal is not among them, `sessionGone`) does not open either:
// the way back is then the resume command, as for a task that is not listed.
export function jumpBack(context, { sourceKey, groups, tasks, localHost, localInstance } = {}) {
  const found = listedTask(context, { sourceKey, groups, tasks, localHost, localInstance });
  if (found && !sessionGone(found.row, found.terminalId)) return { kind: 'terminal', taskId: found.taskId, terminalId: found.terminalId };
  const resume = context && context.session && context.session.resume;
  return resume ? { kind: 'copy', command: String(resume) } : null;
}

// The row of the one task list that holds the T-Agent task of a context (`context.tagent`): this machine's (`groups`) or another engine's (`tasks`).
// `{ row, taskId, terminalId }` (`taskId` as `ui.actions.openRow` takes it), or null when the session ran on another machine or the task is not listed.
// A task moved to another engine since (services/task-move.js) has `tagent.moved_to` { instance, task_id, terminal_id }: it is looked for by that
// engine's instance id among the rows of the one list (their device tag), whatever machine the session first ran on.
function listedTask(context, { sourceKey, groups, tasks, localHost, localInstance } = {}) {
  const tagent = context && context.tagent;
  const moved = tagent && tagent.moved_to;
  // The tasks live on the main engine ("Tasks on the main engine" in docs/design/attention-schedules.md): `tagent.instance` is the engine whose session it is,
  // whatever engine holds the task. Its own machine's tasks are `groups`; another engine's task is found by that engine's instance id (the device tag).
  if (!moved && tagent && tagent.instance && tagent.task_id != null && tagent.terminal_id) {
    const terminalId = String(tagent.terminal_id);
    if (localInstance && tagent.instance === localInstance) {
      for (const group of groups || []) {
        for (const task of group.tasks || []) if (String(task.id) === String(tagent.task_id)) return { row: task, taskId: task.id, terminalId };
      }
      return null;
    }
    const task = (tasks || []).find(row => row && row.ref && row.device && row.device.instanceId === tagent.instance && String(row.id) === String(tagent.task_id));
    return task ? { row: task, taskId: task.ref, terminalId } : null;
  }
  if (moved && moved.instance && moved.task_id != null) {
    const task = (tasks || []).find(row => row && row.ref && row.device && row.device.instanceId === moved.instance && String(row.id) === String(moved.task_id));
    const terminalId = String(moved.terminal_id || tagent.terminal_id || '');
    return task && terminalId ? { row: task, taskId: task.ref, terminalId } : null;
  }
  if (!tagent || tagent.task_id == null || !tagent.terminal_id || !onThisMachine(context, localHost)) return null;
  const terminalId = String(tagent.terminal_id);
  if (sourceKey === 'local') {
    for (const group of groups || []) {
      for (const task of group.tasks || []) {
        if (String(task.id) === String(tagent.task_id)) return { row: task, taskId: task.id, terminalId };
      }
    }
  } else if (sourceKey) {
    const task = (tasks || []).find(row => row && row.source === sourceKey && row.ref && String(row.id) === String(tagent.task_id));
    if (task) return { row: task, taskId: task.ref, terminalId };
  }
  return null;
}

// The session rows of a task row of the task list when they are known: its `sessions` were read (not loading, no error). A folded task has none
// (h5.js lists the sessions only under an open task), so its sessions are not known. Each is `{ kind: 'terminal', id, title, agent, status }`.
function knownSessions(row) {
  const list = row && row.sessions;
  return list && !list.note && Array.isArray(list.rows) ? list.rows.filter(entry => entry && entry.kind === 'terminal') : null;
}

// Whether the session (terminal) of a listed task is gone: the task's sessions are known and it is not among them. Sessions that are not known (a
// folded task, a list still loading) count as there, so the chip and the jump stay until the list says otherwise.
export function sessionGone(row, terminalId) {
  const rows = knownSessions(row);
  return Boolean(rows) && !rows.some(entry => String(entry.id) === String(terminalId));
}

// The session a T-Attention item came from, for the session chip of its row and the jump of a tap on it ("Rows of a session" in
// docs/design/page-attention.md): null whenever `jumpBack` would not open a terminal (no `context.tagent`, another machine, the task not listed, the
// session gone). Else `{ taskId, terminalId, title, agent, status, device }`: `title` is the session's name in the task list ('' while its sessions
// are not known), `agent` its kind (else `context.session.agent`), `status` the state the task list shows ('running', 'waiting', 'idle': from the
// session row, else from the task row's `sessionStates`, the activity feed's terminals that are not idle; null while no activity is known), `waiting`
// the kind of the question it waits at ('select' | 'accept', the row's `waiting` or a `sessionStates` value of that name; else null) and `device` the
// device tag of the task row (null when the task list shows none).
export function sessionOf(context, { sourceKey, groups, tasks, localHost, localInstance } = {}) {
  const found = listedTask(context, { sourceKey, groups, tasks, localHost, localInstance });
  if (!found || sessionGone(found.row, found.terminalId)) return null;
  const entry = (knownSessions(found.row) || []).find(session => String(session.id) === found.terminalId) || null;
  const listed = found.row.source === sourceKey ? found.row : (tasks || []).find(row => row && row.source === sourceKey && String(row.id) === String(found.row.id)) || null;
  const states = found.row.sessionStates || (listed && listed.sessionStates) || null;
  const raw = entry && entry.status ? entry.status : states ? states[found.terminalId] || 'idle' : null;
  const waiting = (entry && entry.status ? entry.waiting : raw === 'select' || raw === 'accept' ? raw : null) || null;
  const status = raw === 'select' || raw === 'accept' ? 'waiting' : raw;
  const agent = (entry && entry.agent) || (context.session && context.session.agent) || null;
  // Whether its process runs (the row's `sessionLive`, the feed's `live`): an idle one is then drawn open.
  const live = found.row.sessionLive || (listed && listed.sessionLive) || null;
  const open = Boolean(live && live.includes(found.terminalId));
  return { taskId: found.taskId, terminalId: found.terminalId, title: (entry && entry.title) || '', agent, status, waiting, ...(open ? { open } : {}), device: (listed && listed.device) || null };
}

// Whether the shown session (`state.shownTarget` of h5.js: `{ sourceKey, taskId, terminalId }`, the task id as its engine knows it) is the one an
// item of `engine` came from: its row is marked on the wide layout.
export function isShownSession(context, engine, shown, localInstance = null) {
  const tagent = context && context.tagent;
  if (!tagent || !shown || tagent.task_id == null || !tagent.terminal_id) return false;
  // A session of another engine than the one that holds the task (tasks on the main engine): the shown target names it by its own engine key.
  if (tagent.instance && localInstance && tagent.instance !== localInstance) return false;
  if (tagent.instance && localInstance) return shown.sourceKey === 'local' && String(shown.taskId) === String(tagent.task_id) && String(shown.terminalId) === String(tagent.terminal_id);
  return shown.sourceKey === engine && String(shown.taskId) === String(tagent.task_id) && String(shown.terminalId) === String(tagent.terminal_id);
}

// The notice of a task that needs the person is keyed by the task, so that it goes away when the request is over.
export const NEEDS_NOTICE = 'attention-needs:';
// Whether `item` asks for something the person is looking at: a request of the Claude chat this page shows while the page is visible. Its request bar
// is on the screen, so such an item raises no notice ("No notice for the chat that is shown" in docs/design/claude-chat-page.md).
export function isShownChatRequest(item, state, visible) {
  if (!visible || !item || item.status !== 'waiting_user' || !state || !state.chat) return false;
  return isShownSession(contextOf(item), engineOf(item), state.shownTarget, localInstanceOf(state.sources));
}
// The notices to take back: their task no longer needs the person (answered here or elsewhere, or its turn ended), or it is now in the chat shown.
export function needsNoticeOver(key, state, visible) {
  if (!key.startsWith(NEEDS_NOTICE)) return false;
  const item = ((state.attention && state.attention.items) || []).find(entry => NEEDS_NOTICE + keyOf(entry) === key);
  return !item || item.status !== 'waiting_user' || isShownChatRequest(item, state, visible);
}

// The absolute path of a file of the context (`files[].path` is relative to `context.cwd`, or already absolute); null when it cannot be told.
export function contextFilePath(context, file) {
  const name = String((file && file.path) || '');
  if (!name) return null;
  if (name.startsWith('/')) return name;
  const cwd = String((context && context.cwd) || '');
  return cwd.startsWith('/') ? `${cwd.replace(/\/+$/, '')}/${name.replace(/^\.\//, '')}` : null;
}

// ── Schedules: the Scheduled and Recurring sections and the row line ("Scheduled and recurring tasks" in docs/design/page-attention.md). The owner
// engine keeps the schedule, computes `next_at` and fires it; the page only shows and edits it. The form of "When" and "Then" is in
// attention-schedule.mjs, which only the T-Attention chunk loads (this file is part of the first screen, through attention-feed.mjs). ──
// Item fields (from a server with schedules; an older one sends none of them): `schedule` ({ kind: 'once' | 'repeat', at, rule: { freq, days, day,
// interval, time }, starts, ends: { kind, date, count }, tz }), `then_action` (null = remind, or { kind: 'remind' } | { kind: 'prompt', task_id,
// terminal_id, text } | { kind: 'script', task_id, script, timeout_min }), `next_at` (ISO UTC), `schedule_state` ('waiting' | 'due' | null), `runs`,
// `last_fired_at`, `last_done_at`, and for a script `last_exit` (the exit code of its last run, when the server sends it).

// Monday = 1 (the contract's `days`). `short` and `long` are English words the page translates.
export const WEEKDAYS = [
  { n: 1, short: 'Mon', long: 'Monday', letter: 'M' }, { n: 2, short: 'Tue', long: 'Tuesday', letter: 'T' }, { n: 3, short: 'Wed', long: 'Wednesday', letter: 'W' },
  { n: 4, short: 'Thu', long: 'Thursday', letter: 'T' }, { n: 5, short: 'Fri', long: 'Friday', letter: 'F' }, { n: 6, short: 'Sat', long: 'Saturday', letter: 'S' },
  { n: 7, short: 'Sun', long: 'Sunday', letter: 'S' },
];

const parseJson = value => {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : null; } catch { return null; }
};
// `item.schedule` as an object (the API sends it parsed; a JSON string is read too), null when there is none or it is not one the page knows.
export function scheduleOf(item) {
  const schedule = parseJson(item && item.schedule);
  return schedule && (schedule.kind === 'once' || schedule.kind === 'repeat') ? schedule : null;
}
// What happens at the time: `{ kind: 'remind' }` (also for null), `{ kind: 'prompt', task_id, terminal_id, text }` or `{ kind: 'script', task_id,
// script, timeout_min }` (the script runs in a new terminal of that task of the owner engine).
export function thenOf(item) {
  const then = parseJson(item && item.then_action);
  return then && (then.kind === 'prompt' || then.kind === 'script') ? then : { kind: 'remind' };
}
// A task that waits for its scheduled time: it is listed in Scheduled (once) or Recurring (repeat) instead of its status section. A due one (fired, not
// done yet) is in its status section as before.
// The next time a waiting task will remind: the later time of a snoozed reminder ("Later"), else `next_at`.
export const nextTimeOf = item => (item && (item.snoozed_until || item.next_at)) || null;
// A paused schedule ("Pause" in docs/design/attention-prompt-schedules.md) is listed with the waiting ones: it has no next time and says "Paused".
export const isPaused = item => Boolean(scheduleOf(item)) && item.schedule_state === 'paused';
export const isWaiting = item => Boolean(scheduleOf(item)) && (item.schedule_state === 'waiting' || item.schedule_state === 'paused');
export const isRecurring = item => (scheduleOf(item) || {}).kind === 'repeat';

// The two sections after To do: Scheduled (once tasks waiting for their time) and Recurring (repeating tasks waiting for the next time), each the soonest
// first (`next_at`; none last), then the engine order, then the list order. -> [{ key, label, items }]
export const TIMED_SECTIONS = [{ key: 'scheduled', label: 'Scheduled' }, { key: 'recurring', label: 'Recurring' }];
export function timedSections(items, { engines = null } = {}) {
  const rank = engineRank(engines);
  const next = item => { const at = Date.parse(nextTimeOf(item) || ''); return Number.isFinite(at) ? at : Infinity; };
  const compare = (a, b) => (next(a) - next(b)) || rank(a) - rank(b) || compareItems(a, b);
  const waiting = (items || []).filter(item => item && item.id != null && isWaiting(item));
  return TIMED_SECTIONS.map(section => ({
    ...section, items: waiting.filter(item => (section.key === 'recurring') === isRecurring(item)).sort(compare),
  }));
}

const pad2 = n => String(n).padStart(2, '0');
const isoDay = date => (date.getDay() + 6) % 7 + 1; // Monday = 1
const dayKey = date => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
// A moment as the words of a row line or of "Next:", in this device's time: `{ rel, day, date, time }` with `rel` 'today' | 'tomorrow' |
// 'yesterday' (else null: then `day` is the short weekday and `date` MM-DD). null for no time.
export function momentOf(value, now = new Date()) {
  const at = Date.parse(value || '');
  if (!Number.isFinite(at)) return null;
  const date = new Date(at);
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const shift = days => dayKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + days));
  const key = dayKey(date);
  const rel = key === shift(0) ? 'today' : key === shift(1) ? 'tomorrow' : key === shift(-1) ? 'yesterday' : null;
  return { rel, day: WEEKDAYS[isoDay(date) - 1].short, date: `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`, time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}` };
}
// A moment as tokens (see `scheduleLine`): ['tomorrow', { raw: '09:30' }] or ['Mon', { raw: '12-01 10:00' }].
export const momentTokens = moment => (!moment ? [] : moment.rel ? [moment.rel, { raw: moment.time }] : [moment.day, { raw: `${moment.date} ${moment.time}` }]);

// The rule of a schedule in a few words, as tokens: 'Once'; 'Every day' / 'Weekdays' / 'Every Monday' / 'Every Mon, Thu' / 'Every 3 days' /
// 'Monthly on day 15', then the time. Each English phrase has its Chinese (i18n-zh-ui.js; the weekday names are filled in by its templates).
export function ruleTokens(schedule) {
  if (!schedule) return [];
  if (schedule.kind === 'once') return ['Once'];
  const rule = schedule.rule || {};
  // Every N minutes and hours: the rule has no clock time ("Every 10 min", "Every hour", "Every 2 hours"; "Every N minutes and hours" in docs/design/attention-schedules.md).
  if (rule.freq === 'minutes') return [`Every ${Number(rule.interval) || 1} min`];
  if (rule.freq === 'hours') return [Number(rule.interval) > 1 ? `Every ${Number(rule.interval)} hours` : 'Every hour'];
  const time = rule.time ? [{ raw: String(rule.time) }] : [];
  const days = Array.isArray(rule.days) ? [...new Set(rule.days.map(Number).filter(day => day >= 1 && day <= 7))].sort((a, b) => a - b) : [];
  let words = 'Every day';
  if (rule.freq === 'weekdays' || (rule.freq === 'weekly' && days.join() === '1,2,3,4,5')) words = 'Weekdays';
  else if (rule.freq === 'weekly' && days.length && days.length < 7) words = `Every ${days.length === 1 ? WEEKDAYS[days[0] - 1].long : days.map(day => WEEKDAYS[day - 1].short).join(', ')}`;
  else if (rule.freq === 'monthly') words = `Monthly on day ${Number(rule.day) || 1}`;
  else if (rule.freq === 'every' && Number(rule.interval) > 1) words = `Every ${Number(rule.interval)} days`;
  return [words, ...time];
}

// The schedule line of a row (null for a task without a schedule): `{ icon, kind, parts }`, each part a list of tokens (a string is an English word to
// translate, `{ raw }` is shown as it is, `{ name }` is a session name, never translated), the parts joined with " · ":
// - once, waiting: Once · Mon 12-01 10:00; recurring, waiting: Weekdays 09:30 · next tomorrow 09:30 · done today 09:41 (after the first done);
// - due (fired, not done yet): <rule> · due now (· done ... for a recurring one);
// - a prompt task adds "sends a prompt to <session>", a script task "runs a script in <task>" (`targetName(then)`, '' when not known: "sends a
//   prompt", "runs a script") and, once it ran, "last: exit <n>" (`last_exit`).
// `icon`: 'send' for a prompt task, 'terminalKeyboard' (the console glyph) for a script, 'sync' for a recurring one, 'clockCircle' for a once one.
const THEN_ICON = { prompt: 'send', script: 'terminalKeyboard' };
export function scheduleLine(item, { now = new Date(), targetName = () => '' } = {}) {
  const schedule = scheduleOf(item);
  if (!schedule) return null;
  const then = thenOf(item);
  const recurring = schedule.kind === 'repeat';
  const parts = [ruleTokens(schedule)];
  const next = momentOf(item.next_at, now);
  const later = item.schedule_state === 'waiting' ? momentOf(item.snoozed_until, now) : null;
  if (item.schedule_state === 'due') parts.push(['due now']);
  else if (later) parts.push(['later', ...momentTokens(later)]);
  else if (next) parts.push(recurring ? ['next', ...momentTokens(next)] : momentTokens(next));
  else if (item.schedule_state === 'paused') parts.push(['Paused']);
  else if (!CLOSED_STATUSES.includes(item.status) && item.schedule_state !== 'due') parts.push(['no next time']);
  const done = recurring ? momentOf(item.last_done_at, now) : null;
  if (done) parts.push(['done', ...momentTokens(done)]);
  const name = then.kind === 'remind' ? '' : String(targetName(then) || '');
  if (then.kind === 'prompt') parts.push(name ? ['sends a prompt to', { name }] : ['sends a prompt']);
  if (then.kind === 'script') {
    parts.push(name ? ['runs a script in', { name }] : ['runs a script']);
    if (Number.isInteger(item.last_exit)) parts.push(['last: exit', { raw: String(item.last_exit) }]);
  }
  return { icon: THEN_ICON[then.kind] || (recurring ? 'sync' : 'clockCircle'), kind: recurring ? 'recurring' : 'once', parts };
}
// The English text of tokens or of a line (tests, titles): parts joined with " · ".
export const tokensText = tokens => tokens.map(token => (typeof token === 'string' ? token : token.raw != null ? token.raw : token.name)).join(' ');
export const lineText = line => (line ? line.parts.map(tokensText).join(' \u00b7 ') : '');


// ── Later (snooze), quick add with a time, and the words of the notices of Done, Skip and Later ("Later and Undo" in docs/design/page-attention.md).
// All in this device's clock: the times are real clock times worked out from `now`. ──
export const SCHEDULE_CAPABILITY = 'attention:schedule';
export const SNOOZE_CAPABILITY = 'attention:snooze';
export const RESTORE_CAPABILITY = 'attention:restore';
// Whether an engine lists a capability: this machine always (the page and its engine are one version); another engine when the capabilities read
// from its `/info` (`sources` of h5.js) list it; null while that is not known (the request is tried, and its answer decides).
export function engineHas(sources, engine, capability) {
  if (!engine || engine === 'local') return true;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === engine);
  if (!source || !Array.isArray(source.capabilities)) return null;
  return source.capabilities.includes(capability);
}
// The wall time of a Date as the 'HH:mm' of a menu row, and as the date and time of a once schedule ('YYYY-MM-DDTHH:mm').
export const clockOf = date => `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
export const localStamp = date => `${dayKey(date)}T${clockOf(date)}`;
const atClock = (now, days, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0, 0, 0);
// The choices of the Later menu, from `now`: "In 1 hour" (to the minute), "This evening" 18:00 (left out once it is past: the time must lie ahead) and
// "Tomorrow" 09:00. -> [{ id, label, at: Date, time: 'HH:mm' }]; `label` is English, the page translates it.
export function laterChoices(now = new Date()) {
  const hour = new Date(now.getTime() + 3600000);
  hour.setSeconds(0, 0);
  const evening = atClock(now, 0, 18);
  const choices = [{ id: 'hour', label: 'In 1 hour', at: hour }];
  if (evening.getTime() > now.getTime()) choices.push({ id: 'evening', label: 'This evening', at: evening });
  choices.push({ id: 'tomorrow', label: 'Tomorrow', at: atClock(now, 1, 9) });
  return choices.map(choice => ({ ...choice, time: clockOf(choice.at) }));
}
// The choices of the "When" chip of quick add: "Today 18:00" (left out once it is past) and "Tomorrow 09:00". -> [{ id, label, at: Date }]
export function whenChoices(now = new Date()) {
  const evening = atClock(now, 0, 18);
  const choices = [];
  if (evening.getTime() > now.getTime()) choices.push({ id: 'today', label: 'Today 18:00', at: evening });
  choices.push({ id: 'tomorrow', label: 'Tomorrow 09:00', at: atClock(now, 1, 9) });
  return choices;
}
// A time in the words of a notice: "today 09:00", "tomorrow 09:00", "Fri 09:00" (within the next 6 days), else "12-05 09:00". `translate` turns the
// English word of the day into the page's language (the clock and the date stay). null for no time.
export function whenText(value, now = new Date(), translate = word => word) {
  const at = Date.parse(value instanceof Date ? value.toISOString() : value || '');
  if (!Number.isFinite(at)) return '';
  const moment = momentOf(new Date(at).toISOString(), now);
  if (moment.rel) return `${translate(moment.rel)} ${moment.time}`;
  const days = Math.round((new Date(new Date(at).getFullYear(), new Date(at).getMonth(), new Date(at).getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  return days > 1 && days < 7 ? `${translate(moment.day)} ${moment.time}` : `${moment.date} ${moment.time}`;
}
