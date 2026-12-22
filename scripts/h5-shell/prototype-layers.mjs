// The pure parts of the layers panel of a computer's prototype editor (PrototypeLayers.jsx; "The layers panel" in docs/design/prototype-editing.md): the tree of
// one screen, read from the page's own draft source with the element reader of lib/prototype-edit.js (never from what the screen reports), which rows are open,
// which rows are drawn, and where a dragged row may go. No React, no DOM.
import edit from '../../lib/prototype-edit.js';

const { CONTAINERS, ownText, parseSource } = edit;
export const ROW_HEIGHT = 32;
export const INDENT = 12;
export const LABEL_CHARS = 32;
const ACTIONS = new Set(['button', 'a', 'summary']);
const FIELDS = new Set(['input', 'textarea', 'select']);
const IMAGES = new Set(['img', 'svg', 'picture', 'video', 'canvas']);
const TEXTS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'label', 'strong', 'em', 'b', 'i', 'small', 'blockquote', 'pre', 'code']);
const BOXES = new Set([...CONTAINERS, 'table', 'figure', 'dl', 'details', 'dialog', 'fieldset', 'menu', 'tbody', 'thead', 'tfoot', 'tr']);

const attribute = (node, name) => { const found = node.attrs.find(item => item.name === name); return found ? found.value : null; };
export const shorten = (text, limit = LABEL_CHARS) => (text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text);

// The name of a row: data-name, else the element's own text, else tag#id, tag.class or the tag.
function labelOf(node, name, text) {
  if (name) return name;
  if (text) return shorten(text);
  const id = attribute(node, 'id');
  if (id) return `${node.tag}#${id}`;
  const first = String(attribute(node, 'class') || '').trim().split(/\s+/)[0];
  return first ? `${node.tag}.${first}` : node.tag;
}
function kindOf(tag, holds, text) {
  if (ACTIONS.has(tag)) return 'action';
  if (FIELDS.has(tag)) return 'field';
  if (IMAGES.has(tag)) return 'image';
  if (holds) return 'container';
  if (text) return 'text';
  if (BOXES.has(tag)) return 'container';
  return TEXTS.has(tag) ? 'text' : 'other';
}
// The numbered elements directly under a node of the source (through html, head and body, which have no row of their own).
const under = node => node.children.flatMap(child => (child.tag === 'html' || child.tag === 'head' || child.tag === 'body' ? under(child) : child.eid ? [child] : []));

// The tree of a screen. The root row is the screen (the body; `eid` 0 when the source has no <body> tag). A row:
// { eid, tag, path, depth, parent, children, name (data-name), label, kind, holds (something can be dropped inside), locked, hidden, inLock, inHidden }.
// `path` names a row across edits (element numbers change with each one): the id, else the tag, and which of its equals among the siblings it is.
export function buildTree(source) {
  const parsed = parseSource(source);
  const { html } = parsed;
  const body = parsed.elements.find(node => node.tag === 'body');
  const root = { eid: body ? body.eid : 0, tag: 'body', path: 'body', depth: 0, parent: null, children: [], name: '', label: '', kind: 'container', holds: true, locked: false, hidden: false, inLock: false, inHidden: false };
  const byEid = new Map([[root.eid, root]]);
  const byPath = new Map([[root.path, root]]);
  const add = (parent, elements) => {
    const seen = new Map();
    for (const element of elements) {
      const id = attribute(element, 'id');
      const base = id ? `#${id}` : element.tag;
      seen.set(base, (seen.get(base) || 0) + 1);
      const name = String(attribute(element, 'data-name') || '').trim();
      const text = element.tag === 'svg' ? '' : ownText(html, element);
      const holds = CONTAINERS.has(element.tag) && (element.children.length > 0 || !text);
      const node = {
        eid: element.eid, tag: element.tag, path: `${parent.path}/${base}~${seen.get(base)}`, depth: parent.depth + 1, parent, children: [], name,
        label: labelOf(element, name, text), kind: kindOf(element.tag, holds, text), holds,
        locked: attribute(element, 'data-locked') !== null, hidden: attribute(element, 'hidden') !== null,
        inLock: parent.locked || parent.inLock, inHidden: parent.hidden || parent.inHidden,
      };
      parent.children.push(node);
      byEid.set(node.eid, node);
      byPath.set(node.path, node);
      add(node, element.children.filter(child => child.eid));
    }
  };
  add(root, under(parsed.root));
  return { root, byEid, byPath };
}

// The rows that are shown: every node whose ancestors are open (`closed`: the paths of the closed ones), in the order of the source.
export function visibleRows(tree, closed) {
  const rows = [];
  const walk = node => { rows.push(node); if (!closed.has(node.path)) node.children.forEach(walk); };
  walk(tree.root);
  return rows;
}
export function ancestorPaths(node) {
  const paths = [];
  for (let up = node.parent; up; up = up.parent) paths.push(up.path);
  return paths;
}
// Which rows are drawn: those in sight and a few more, and `keep` (the current row, which the tree points at).
export function rowWindow(count, scrollTop, height, keep = -1, extra = 8) {
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - extra);
  const last = Math.min(count, Math.ceil((scrollTop + (height || 600)) / ROW_HEIGHT) + extra);
  const list = [];
  for (let i = first; i < last; i += 1) list.push(i);
  if (keep >= 0 && keep < count && (keep < first || keep >= last)) list.push(keep);
  return list;
}

// Where a pointer at `fraction` (0 to 1) of a row would put a dragged one.
export function dropPosition(target, fraction) {
  if (!target.parent) return 'inside';
  if (target.holds && fraction >= 0.25 && fraction <= 0.75) return 'inside';
  return fraction < 0.5 ? 'before' : 'after';
}
// May `node` go before, after or inside `target`? Nothing beside the screen itself, into itself or what it holds, or into a locked element or a box that
// takes nothing (a void element, one that holds only text).
export function canDrop(node, target, position) {
  if (!node || !target || !node.parent) return false;
  for (let up = target; up; up = up.parent) if (up === node) return false;
  if (position === 'inside') return target.holds && !target.locked && !target.inLock;
  return Boolean(target.parent) && !target.inLock;
}

// The keys that move in the tree: { row } to select, { toggle: path } to open or close; null for any other key.
export function treeKey(key, rows, index, closed) {
  const node = rows[index];
  if (!node) return null;
  if (key === 'ArrowUp') return { row: rows[Math.max(0, index - 1)] };
  if (key === 'ArrowDown') return { row: rows[Math.min(rows.length - 1, index + 1)] };
  if (key === 'Home') return { row: rows[0] };
  if (key === 'End') return { row: rows[rows.length - 1] };
  if (key === 'ArrowRight') {
    if (!node.children.length) return { row: node };
    return closed.has(node.path) ? { toggle: node.path } : { row: node.children[0] };
  }
  if (key === 'ArrowLeft') {
    if (node.children.length && !closed.has(node.path)) return { toggle: node.path };
    return { row: node.parent || node };
  }
  return null;
}
