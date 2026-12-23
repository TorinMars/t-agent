// The document format of a mind map, and the rules that make any document (from the server, a .xmind file, the clipboard) safe to draw.
// A document is what the editor library (mind-elixir) reads: { nodeData, arrows, summaries, direction }. The server stores it as opaque JSON.
// Extra topic fields: `note` (Markdown text; a note written before was plain text, which is Markdown too), `markers` (XMind marker ids, kept for the round trip),
// `task` ({ instance, id }: the T-Attention task the topic is linked to, docs/design/mind-map-task-links.md), `session` ({ instance, task, terminal }: the
// agent session the topic is bound to) and `sent` ({ at }: when the topic was sent to a session; both docs/design/mind-map-session-links.md), `role` ('done': the
// map's Done group, at most one and never the root; "The Done group" in docs/design/mind-maps.md).
import { safeImage } from './image.mjs';
export const LIMITS = { topics: 20000, depth: 200, text: 20000, note: 20000, label: 200 }; // `note`: characters of a topic's Markdown note
export const RIGHT_ONLY = 1; // the library's value for a tree that grows to the right of the root: the one layout of every map

export class DocError extends Error {}

const SAFE_ID = /^[\w-]{1,64}$/;
let counter = 0;
export const newId = () => `mm${Date.now().toString(36)}${(counter += 1).toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// Only links that open a page or a mail: never javascript:, data: or a file on the device.
export function safeLink(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^(https?:\/\/|mailto:)/i.test(text) && text.length <= 2048 ? text : '';
}

// The link of a topic to a T-Attention task: `instance` is the engine that owns the task, `id` its id there. Anything else is no link.
const INSTANCE = /^[\w.-]{1,64}$/;
export function taskLink(value) {
  if (!value || typeof value !== 'object') return null;
  const { instance, id } = value;
  return typeof instance === 'string' && INSTANCE.test(instance) && Number.isSafeInteger(id) && id > 0 ? { instance, id } : null;
}

// The session a topic is bound to: the engine's instance id, the task id and the terminal id there. Anything else is no binding.
const TERMINAL = /^[A-Za-z0-9_-]{1,64}$/;
export function sessionRef(value) {
  if (!value || typeof value !== 'object') return null;
  const { instance, task, terminal } = value;
  return typeof instance === 'string' && INSTANCE.test(instance) && Number.isSafeInteger(task) && task > 0 && typeof terminal === 'string' && TERMINAL.test(terminal)
    ? { instance, task, terminal } : null;
}

// The mark of a topic that was sent to a session: when (an ISO time).
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/;
export function sentMark(value) {
  const at = value && typeof value === 'object' ? value.at : null;
  return typeof at === 'string' && ISO.test(at) && !Number.isNaN(Date.parse(at)) ? { at } : null;
}

// The fields of a topic that point outside the map, and the check of each.
export const LINK_FIELDS = { task: taskLink, session: sessionRef, sent: sentMark };

// A copy of a topic and its branch without task links, session bindings and sent marks: a pasted, duplicated or imported topic is not the linked one.
export function withoutTaskLinks({ task, session, sent, ...node }) {
  return Array.isArray(node.children) ? { ...node, children: node.children.map(withoutTaskLinks) } : node;
}

// A copy of a topic and its branch that is not the Done group: a pasted or exported copy of the group is an ordinary topic.
export function withoutDoneRole({ role, ...node }) {
  return Array.isArray(node.children) ? { ...node, children: node.children.map(withoutDoneRole) } : node;
}

const clip = (value, size) => (typeof value === 'string' ? value.slice(0, size) : '');

export function blankDoc(title) {
  return { nodeData: { id: newId(), topic: String(title || '').trim() || 'Central Topic', children: [] }, arrows: [], summaries: [], direction: RIGHT_ONLY };
}

// Keeps only the fields the editor needs, as plain data of the right type. What the library would draw as HTML or fetch (`dangerouslySetInnerHTML`, `style`, a picture
// that is not an embedded data URL: `safeImage` in image.mjs) is dropped, and so is `direction`, the side of a first-level topic in the both-sides layout that older maps may carry. A topic id that could not go into a selector, or is
// used twice, is replaced; `ids` maps old ids to new ones for the arrows and summaries.
function cleanTopic(raw, depth, state) {
  if (!raw || typeof raw !== 'object') throw new DocError('A topic is not valid');
  if (depth > LIMITS.depth) throw new DocError('This map is too deeply nested');
  state.topics += 1;
  if (state.topics > LIMITS.topics) throw new DocError('This map has too many topics');
  const usable = typeof raw.id === 'string' && SAFE_ID.test(raw.id) && !state.ids.has(raw.id);
  const id = usable ? raw.id : newId();
  if (typeof raw.id === 'string' && !state.ids.has(raw.id)) state.ids.set(raw.id, id); // the first topic with an id keeps it, also for the arrows
  const node = { id, topic: clip(raw.topic, LIMITS.text) };
  const note = clip(raw.note, LIMITS.note);
  if (note) node.note = note;
  const link = safeLink(raw.hyperLink);
  if (link) node.hyperLink = link;
  for (const [field, check] of Object.entries(LINK_FIELDS)) {
    const value = check(raw[field]);
    if (value) node[field] = value;
  }
  if (Array.isArray(raw.tags)) {
    const tags = raw.tags.map(tag => clip(typeof tag === 'string' ? tag : tag && tag.text, LIMITS.label).trim()).filter(Boolean).slice(0, 50);
    if (tags.length) node.tags = tags;
  }
  if (Array.isArray(raw.icons)) {
    const icons = raw.icons.map(icon => clip(icon, 16)).filter(Boolean).slice(0, 20);
    if (icons.length) node.icons = icons;
  }
  if (Array.isArray(raw.markers)) {
    const markers = raw.markers.map(marker => clip(marker, 64)).filter(Boolean).slice(0, 20);
    if (markers.length) node.markers = markers;
  }
  const image = safeImage(raw.image);
  if (image) node.image = image;
  if (raw.expanded === false) node.expanded = false;
  if (raw.role === 'done' && depth > 0 && !state.done) { node.role = 'done'; state.done = true; } // the first one in tree order keeps it
  node.children = Array.isArray(raw.children) ? raw.children.map(child => cleanTopic(child, depth + 1, state)) : [];
  return node;
}

const delta = value => ({ x: Number(value && value.x) || 0, y: Number(value && value.y) || 0 });

export function sanitizeDoc(raw) {
  if (!raw || typeof raw !== 'object' || !raw.nodeData || typeof raw.nodeData !== 'object') throw new DocError('This map cannot be read');
  const state = { topics: 0, ids: new Map() };
  const nodeData = cleanTopic(raw.nodeData, 0, state);
  const known = id => state.ids.get(id);
  const arrows = (Array.isArray(raw.arrows) ? raw.arrows : [])
    .filter(arrow => arrow && known(arrow.from) && known(arrow.to))
    .map(arrow => ({ id: SAFE_ID.test(arrow.id || '') ? arrow.id : newId(), label: clip(arrow.label, LIMITS.label), from: known(arrow.from), to: known(arrow.to), delta1: delta(arrow.delta1), delta2: delta(arrow.delta2), ...(arrow.bidirectional ? { bidirectional: true } : {}) }));
  const summaries = (Array.isArray(raw.summaries) ? raw.summaries : [])
    .filter(summary => summary && known(summary.parent) && Number.isInteger(summary.start) && Number.isInteger(summary.end))
    .map(summary => ({ id: SAFE_ID.test(summary.id || '') ? summary.id : newId(), parent: known(summary.parent), start: summary.start, end: summary.end, label: clip(summary.label, LIMITS.label) }));
  return { nodeData, arrows, summaries, direction: RIGHT_ONLY }; // whatever layout the source had
}

// The library writes a side on new and moved first-level topics; with one layout it means nothing, so it is not stored.
function withoutSide({ direction, ...node }) {
  return node.children ? { ...node, children: node.children.map(withoutSide) } : node;
}

// What is stored: the editor's document without its display settings.
export function plainDoc(data) {
  return { nodeData: withoutSide(data.nodeData), arrows: data.arrows || [], summaries: data.summaries || [], direction: RIGHT_ONLY };
}

export function countTopics(node) { return 1 + (node.children || []).reduce((sum, child) => sum + countTopics(child), 0); }
