'use strict';
// The edit model of "Editing in the page" (docs/design/prototype-editing.md): a screen's HTML source is the truth, and an edit is a change of that source
// string at the place of one element. The source is read by a small tag reader that keeps every element's offsets, so what an edit does not touch stays byte for
// byte as it was. Elements are named by their number in document order (`eid`, from 1); markSource() writes that number on each start tag as data-tagent-eid,
// and only the copy that is drawn in the sandboxed screen carries it. Nothing comes back from the screen: the page saves its own source. No Node module, no
// DOM: it also runs in the browser and in tests.

const MARK = 'data-tagent-eid';
// A box that may take elements (the drop rule of the page and of the screen's bridge).
const CONTAINERS = new Set(['div', 'section', 'main', 'header', 'footer', 'nav', 'article', 'aside', 'form', 'ul', 'ol', 'li']);
// The only attributes the editor writes besides `style`: its marks of the layers panel ("The layers panel" in docs/design/prototype-editing.md).
const MARKS = new Set(['data-name', 'data-locked', 'hidden']);
const NAME_CHARS = 80;
// Elements a <div> cannot take the place of: the parts of a table or of a list of options.
const NOT_WRAPPED = new Set(['body', 'caption', 'col', 'colgroup', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'option', 'optgroup']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noscript', 'noembed', 'noframes']);
// Not selectable and not marked. html and head tags are ignored by the browser inside our body; the rest draws nothing.
const UNMARKED = new Set(['html', 'head', 'title', 'style', 'script', 'meta', 'link', 'base', 'template', 'noscript', 'br', 'wbr']);
const P_CLOSERS = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
// A start tag closes an open element of these names, up to (not through) one of the boundary names.
const SIBLING_CLOSE = {
  li: { close: ['li'], stop: ['ul', 'ol', 'menu'] }, dt: { close: ['dt', 'dd'], stop: ['dl'] }, dd: { close: ['dt', 'dd'], stop: ['dl'] },
  tr: { close: ['tr'], stop: ['table'] }, td: { close: ['td', 'th'], stop: ['tr', 'table'] }, th: { close: ['td', 'th'], stop: ['tr', 'table'] },
  option: { close: ['option'], stop: ['select', 'datalist', 'optgroup'] }, optgroup: { close: ['option', 'optgroup'], stop: ['select'] },
  tbody: { close: ['tbody', 'thead', 'tfoot'], stop: ['table'] }, tfoot: { close: ['tbody', 'thead'], stop: ['table'] },
};
const TAG_OPEN = /<([a-zA-Z][^\s/>]*)/y;
const ATTRIBUTE = /[\s/]*([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;

const decode = text => String(text).replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, '\u00a0')
  .replace(/&#(\d+);/g, (match, n) => String.fromCodePoint(Math.min(0x10ffff, Number(n)))).replace(/&#x([0-9a-f]+);/gi, (match, n) => String.fromCodePoint(Math.min(0x10ffff, parseInt(n, 16)))).replace(/&amp;/gi, '&');
const escapeHtmlText = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
const escapeAttribute = text => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// The source as a tree. An element: { tag, attrs: [{ name, value, start, end }], start, openEnd, closeStart, end, parent, children, eid }. `start..openEnd` is the
// start tag, `openEnd..closeStart` the content, `closeStart..end` the end tag (empty when there is none: void, self-closed or closed by a later tag).
function parseSource(source) {
  const html = String(source);
  const root = { tag: '#root', start: 0, openEnd: 0, closeStart: html.length, end: html.length, children: [], attrs: [], parent: null, eid: 0 };
  const stack = [root];
  const elements = [];
  let at = 0;
  const foreign = () => stack.some(node => node.tag === 'svg' || node.tag === 'math');
  // An element that no end tag of its own closes ends after its last character that is not white space.
  const trimmed = offset => { let end = offset; while (end > 0 && /\s/.test(html[end - 1])) end -= 1; return end; };
  // Pops the open elements from `index` on. `end`: after the end tag of the element at `index`, or null when something else closed it.
  const closeTo = (index, closeStart, end) => {
    while (stack.length > index) {
      const node = stack.pop();
      const own = stack.length === index && end !== null;
      node.closeStart = own ? closeStart : Math.max(node.openEnd, trimmed(closeStart));
      node.end = own ? end : node.closeStart;
    }
  };
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) { const end = html.indexOf('-->', lt + 4); at = end < 0 ? html.length : end + 3; continue; }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') { const end = html.indexOf('>', lt); at = end < 0 ? html.length : end + 1; continue; }
    if (html[lt + 1] === '/') {
      const end = html.indexOf('>', lt);
      const after = end < 0 ? html.length : end + 1;
      const name = /^<\/([a-zA-Z][^\s/>]*)/.exec(html.slice(lt, lt + 64));
      if (name) {
        const tag = name[1].toLowerCase();
        for (let i = stack.length - 1; i > 0; i -= 1) if (stack[i].tag === tag) { closeTo(i, lt, after); break; }
      }
      at = after;
      continue;
    }
    TAG_OPEN.lastIndex = lt;
    const open = TAG_OPEN.exec(html);
    if (!open) { at = lt + 1; continue; }
    const tag = open[1].toLowerCase();
    const attrs = [];
    let cursor = TAG_OPEN.lastIndex;
    for (;;) {
      ATTRIBUTE.lastIndex = cursor;
      const found = ATTRIBUTE.exec(html);
      if (!found) break;
      const value = found[2] !== undefined ? found[2] : found[3] !== undefined ? found[3] : found[4] !== undefined ? found[4] : '';
      attrs.push({ name: found[1].toLowerCase(), value: decode(value), start: found.index + found[0].indexOf(found[1]), end: ATTRIBUTE.lastIndex });
      cursor = ATTRIBUTE.lastIndex;
    }
    const gt = html.indexOf('>', cursor);
    if (gt < 0) break; // an unfinished tag at the end draws nothing
    const openEnd = gt + 1;
    const selfClosed = html[gt - 1] === '/' && foreign();
    if (!foreign()) {
      if (P_CLOSERS.has(tag)) for (let i = stack.length - 1; i > 0; i -= 1) if (stack[i].tag === 'p') { closeTo(i, lt, null); break; }
      const rule = SIBLING_CLOSE[tag];
      if (rule) {
        let found = 0;
        for (let i = stack.length - 1; i > 0 && !rule.stop.includes(stack[i].tag); i -= 1) if (rule.close.includes(stack[i].tag)) found = i;
        if (found) closeTo(found, lt, null);
      }
    }
    const parent = stack[stack.length - 1];
    const node = { tag, attrs, start: lt, openEnd, closeStart: openEnd, end: openEnd, parent, children: [], eid: 0 };
    parent.children.push(node);
    elements.push(node);
    at = openEnd;
    if (VOID.has(tag) || selfClosed) continue;
    if (RAW.has(tag) && !foreign()) {
      const end = new RegExp(`</${tag}(?=[\\s/>])`, 'ig');
      end.lastIndex = openEnd;
      const match = end.exec(html);
      const closeStart = match ? match.index : html.length;
      const stop = match ? html.indexOf('>', closeStart) : -1;
      node.closeStart = closeStart;
      node.end = stop < 0 ? html.length : stop + 1;
      at = node.end;
      continue;
    }
    stack.push(node);
  }
  closeTo(1, html.length, null);
  let eid = 0;
  const inside = node => { for (let up = node.parent; up; up = up.parent) if (up.tag === 'svg' || up.tag === 'template') return true; return false; };
  for (const node of elements) if (!UNMARKED.has(node.tag) && !inside(node)) { eid += 1; node.eid = eid; }
  return { html, root, elements, byEid: new Map(elements.filter(node => node.eid).map(node => [node.eid, node])) };
}

const insertAt = (tagSource, node) => {
  // The offset (in the source) where a new attribute goes: before the ">" or "/>" of the start tag.
  let offset = node.openEnd - 1;
  if (tagSource[offset - 1] === '/') offset -= 1;
  return offset;
};

// The copy that is drawn: every element that can be selected carries data-tagent-eid="<n>".
function markSource(source) {
  const { html, elements } = parseSource(source);
  let out = '';
  let from = 0;
  for (const node of elements) {
    if (!node.eid) continue;
    const at = insertAt(html, node);
    out += `${html.slice(from, at)} ${MARK}="${node.eid}"${html[at] === '/' ? ' ' : ''}`;
    from = at;
  }
  return out + html.slice(from);
}

// The declarations of a style attribute, split at ";" outside quotes and brackets (a data: URL has ";" of its own).
function parseStyle(style) {
  const out = [];
  let depth = 0;
  let quote = '';
  let part = '';
  const push = () => {
    part = part.replace(/\/\*[\s\S]*?(\*\/|$)/g, ' '); // a comment is no part of a declaration
    const colon = part.indexOf(':');
    if (colon > 0) { const name = part.slice(0, colon).trim(); const value = part.slice(colon + 1).trim(); if (name && value) out.push([name.startsWith('--') ? name : name.toLowerCase(), value]); }
    part = '';
  };
  let comment = false;
  let last = '';
  for (const char of String(style || '')) {
    if (comment) { if (char === '/' && last === '*') comment = false; } else if (!quote && char === '*' && last === '/') comment = true; else if (quote) { if (char === quote) quote = ''; } else if (char === '"' || char === "'") quote = char; else if (char === '(') depth += 1; else if (char === ')') depth = Math.max(0, depth - 1);
    else if (char === ';' && !depth) { push(); last = ''; continue; }
    last = char;
    part += char;
  }
  push();
  return out;
}

// What a person may type for a property: one value. A ";" or a brace would start more declarations.
function cleanValue(property, value) {
  const text = String(value === undefined || value === null ? '' : value).replace(/[;{}<>\n\r]/g, '').trim().slice(0, 200);
  if (!text) return '';
  if (/^(font-size|padding(-(top|right|bottom|left))?|margin(-(top|right|bottom|left))?|border(-(top|bottom)-(left|right))?-radius|border-width|(min-|max-)?(width|height)|(row-|column-)?gap|left|top|right|bottom|letter-spacing)$/.test(property)) return text.split(/\s+/).map(word => (/^-?(\d+|\d*\.\d+)$/.test(word) && word !== '0' ? `${word}px` : word)).join(' ');
  return text;
}

// The direct text of an element: [{ start, end }] of the runs between its child elements and comments that are not only white space.
function textRuns(html, node) {
  const runs = [];
  if (node.tag === '#root' || VOID.has(node.tag) || RAW.has(node.tag) || UNMARKED.has(node.tag)) return runs;
  let from = node.openEnd;
  const holes = node.children.map(child => [child.start, child.end]);
  const comment = /<!--[\s\S]*?(-->|$)/g;
  const content = html.slice(node.openEnd, node.closeStart);
  let match;
  while ((match = comment.exec(content))) {
    const start = node.openEnd + match.index;
    if (!holes.some(([a, b]) => start >= a && start < b)) holes.push([start, start + match[0].length]);
  }
  holes.sort((a, b) => a[0] - b[0]);
  for (const [a, b] of [...holes, [node.closeStart, node.closeStart]]) {
    if (html.slice(from, a).trim()) runs.push({ start: from, end: a });
    from = Math.max(from, b);
  }
  return runs;
}
// Where the text of an element can be edited: its one run of text, or an empty element with no children; else null.
function textPlace(html, node) {
  const runs = textRuns(html, node);
  if (runs.length === 1) return runs[0];
  if (!runs.length && !node.children.length && !VOID.has(node.tag) && !RAW.has(node.tag) && !UNMARKED.has(node.tag) && node.closeStart < node.end) return { start: node.openEnd, end: node.closeStart };
  return null;
}

const siblingsOf = node => node.parent.children.filter(child => child.eid);
const attributeOf = (node, name) => node.attrs.find(attr => attr.name === name) || null;
const movable = node => node.tag !== 'body';

// What the panel needs to know about an element, or null when there is none with this number.
function describeElement(source, eid) {
  const tree = parseSource(source);
  const node = tree.byEid.get(eid);
  if (!node) return null;
  const id = attributeOf(node, 'id');
  const classes = attributeOf(node, 'class');
  const style = attributeOf(node, 'style');
  const place = textPlace(tree.html, node);
  const siblings = siblingsOf(node);
  const index = siblings.indexOf(node);
  return {
    eid, tag: node.tag,
    label: `${node.tag}${id && id.value ? `#${id.value}` : ''}${classes ? classes.value.trim().split(/\s+/).filter(Boolean).map(name => `.${name}`).join('') : ''}`,
    style: Object.fromEntries(parseStyle(style ? style.value : '')),
    text: place ? decode(tree.html.slice(place.start, place.end)).trim() : null,
    leaf: !node.children.length && Boolean(place),
    parent: node.parent && node.parent.eid ? node.parent.eid : 0,
    canRemove: movable(node), canDuplicate: movable(node),
    canUp: movable(node) && index > 0, canDown: movable(node) && index >= 0 && index < siblings.length - 1,
  };
}

// Where an element is in the source: { start, end }, or null when there is none with this number.
function rangeOf(source, eid) {
  const node = parseSource(source).byEid.get(eid);
  return node ? { start: node.start, end: node.end } : null;
}
// The number of the innermost numbered element that holds the offset (the cursor of the code editor), or 0.
function eidAtOffset(source, offset) {
  let found = 0;
  for (const node of parseSource(source).elements) if (node.eid && node.start <= offset && offset < node.end) found = node.eid;
  return found;
}

const splice = (html, start, end, text) => html.slice(0, start) + text + html.slice(end);
// The number the element that starts at `offset` has in the new source.
function eidAt(html, offset) {
  const node = parseSource(html).elements.find(item => item.start === offset);
  return node ? node.eid : 0;
}
const pick = (source, eid) => {
  const tree = parseSource(source);
  const node = tree.byEid.get(eid);
  return node ? { tree, node, html: tree.html } : null;
};
const unchanged = (source, eid) => ({ html: String(source), eid });

// The longhands a shorthand stands for. Writing a shorthand takes them with it; writing a longhand goes after its shorthand.
const LONGHANDS = {
  padding: /^padding-(top|right|bottom|left)$/, margin: /^margin-(top|right|bottom|left)$/, 'border-radius': /^border-(top|bottom)-(left|right)-radius$/, gap: /^(row-|column-)gap$/,
  border: /^border(-(top|right|bottom|left))?(-(width|style|color))?$|^border-(top|right|bottom|left)$/, flex: /^flex-(grow|shrink|basis)$/, 'text-decoration': /^text-decoration-(line|style|color|thickness)$/,
};
const covers = (shorthand, name) => shorthand !== name && Boolean(LONGHANDS[shorthand]) && LONGHANDS[shorthand].test(name);
const IMPORTANT = /\s*!\s*important$/i;

// One property of the element's inline style; an empty value removes it. A shorthand takes its longhands with it, so it wins.
function setStyle(source, eid, property, value) {
  const found = pick(source, eid);
  if (!found || !/^[a-z-]{2,40}$/.test(property)) return unchanged(source, eid);
  const { node, html } = found;
  const attr = attributeOf(node, 'style');
  let next = cleanValue(property, value);
  const before = parseStyle(attr ? attr.value : '');
  const same = before.findIndex(([name]) => name === property);
  const list = before.filter(([name]) => !covers(property, name));
  const index = list.findIndex(([name]) => name === property);
  // What was !important stays so, and a longhand under an !important shorthand has to be.
  const over = list.findIndex(([name]) => covers(name, property));
  if (next && !IMPORTANT.test(next) && ((index >= 0 && IMPORTANT.test(list[index][1])) || (over >= 0 && IMPORTANT.test(list[over][1])))) next = `${next} !important`;
  if (next && index >= 0 && !list.some(([name], at) => at > index && covers(name, property))) list[index] = [property, next];
  else if (next) { if (index >= 0) list.splice(index, 1); list.push([property, next]); }
  else if (index >= 0) list.splice(index, 1);
  if (!next && same < 0 && list.length === before.length) return unchanged(source, eid);
  const text = list.map(([name, val]) => `${name}: ${val}`).join('; ');
  let out;
  if (attr && text) out = splice(html, attr.start, attr.end, `style="${escapeAttribute(text)}"`);
  else if (attr) { let start = attr.start; while (start > node.start && /\s/.test(html[start - 1])) start -= 1; out = splice(html, start, attr.end, ''); }
  else if (text) { const at = insertAt(html, node); out = splice(html, at, at, `${/\s/.test(html[at - 1]) ? '' : ' '}style="${escapeAttribute(text)}"${html[at] === '/' ? ' ' : ''}`); }
  else out = html;
  return { html: out, eid };
}

// The element's one run of text (the white space around it stays).
function setText(source, eid, value) {
  const found = pick(source, eid);
  if (!found) return unchanged(source, eid);
  const { node, html } = found;
  const place = textPlace(html, node);
  if (!place) return unchanged(source, eid);
  const run = html.slice(place.start, place.end);
  const lead = /^\s*/.exec(run)[0];
  const tail = run.trim() ? /\s*$/.exec(run)[0] : '';
  const text = String(value).replace(/\r\n?/g, '\n').trim();
  return { html: splice(html, place.start, place.end, `${lead}${escapeHtmlText(text)}${tail}`), eid };
}

// The white space in front of an element on its own line (kept with it, so the source stays tidy).
function indentOf(html, start) {
  let from = start;
  while (from > 0 && (html[from - 1] === ' ' || html[from - 1] === '\t')) from -= 1;
  if (from > 0 && html[from - 1] === '\n') from -= 1;
  else return '';
  return html.slice(from, start);
}

// Takes the element out; the selection goes to its parent.
function removeElement(source, eid) {
  const found = pick(source, eid);
  if (!found || !movable(found.node)) return unchanged(source, eid);
  const { node, html } = found;
  const indent = indentOf(html, node.start);
  const out = splice(html, node.start - indent.length, node.end, '');
  return { html: out, eid: node.parent.eid || 0 };
}
// An element that a later tag closed gets its end tag, so a copy or a swap does not take in what follows it.
const closedText = (html, node) => {
  const text = html.slice(node.start, node.end);
  if (node.closeStart < node.end || VOID.has(node.tag) || /\/>$/.test(text)) return text;
  const body = text.replace(/\s+$/, '');
  return `${body}</${node.tag}>${text.slice(body.length)}`;
};
function duplicateElement(source, eid) {
  const found = pick(source, eid);
  if (!found || !movable(found.node)) return unchanged(source, eid);
  const { node, html } = found;
  const first = closedText(html, node);
  const indent = indentOf(html, node.start);
  const out = splice(html, node.start, node.end, `${first}${indent}${first}`);
  return { html: out, eid: eidAt(out, node.start + first.length + indent.length) };
}
// Swaps the element with the element before (-1) or after (+1) it among its siblings.
function moveElement(source, eid, delta) {
  const found = pick(source, eid);
  if (!found || !movable(found.node)) return unchanged(source, eid);
  const { node, html } = found;
  const siblings = siblingsOf(node);
  const other = siblings[siblings.indexOf(node) + (delta < 0 ? -1 : 1)];
  if (!other || !movable(other)) return unchanged(source, eid);
  const [a, b] = delta < 0 ? [other, node] : [node, other];
  const aText = closedText(html, a);
  const bText = closedText(html, b);
  const between = html.slice(a.end, b.start);
  const out = splice(html, a.start, b.end, `${bText}${between}${aText}`);
  return { html: out, eid: eidAt(out, delta < 0 ? a.start : a.start + bText.length + between.length) };
}

// Where a new element goes, relative to an element: before it, after it, or inside it (as its last child).
const POSITIONS = ['before', 'after', 'inside'];
// An element that a later tag or the end of its parent closed gets its end tag, so what is put behind it is not read as its content.
const unclosed = (html, node) => Boolean(node) && node.closeStart === node.end && !VOID.has(node.tag) && !/\/>$/.test(html.slice(node.start, node.openEnd));
const closeNode = (html, node) => (unclosed(html, node) ? splice(html, node.end, node.end, `</${node.tag}>`) : html);

// Puts `text` (one element) at the place; `reindent` gives its lines the indentation of the place. Returns { html, eid } of the new element, or null.
function place(source, eid, position, text, reindent) {
  if (!POSITIONS.includes(position) || !/^\s*<[a-zA-Z]/.test(text)) return null;
  let tree = parseSource(source);
  const body = tree.elements.find(node => node.tag === 'body');
  let node = eid ? tree.byEid.get(eid) : body;
  if (eid && !node) return null;
  let where = eid ? position : 'inside';
  // Nothing goes beside the body, and nothing inside an element that has no content.
  if (node && node.tag === 'body') where = 'inside';
  else if (node && where === 'inside' && (VOID.has(node.tag) || RAW.has(node.tag) || node.tag === 'svg' || /\/>$/.test(tree.html.slice(node.start, node.openEnd)))) where = 'after';
  const lines = indent => (reindent ? text.replace(/\n/g, indent || '\n') : text);
  if (!node) { // a screen without a <body> tag: the end of the source is the end of the body
    const at = tree.html.replace(/\s+$/, '').length;
    const lead = at ? '\n' : '';
    const out = splice(tree.html, at, at, `${lead}${lines('\n')}`);
    return { html: out, eid: eidAt(out, at + lead.length) };
  }
  const id = node.eid;
  const again = html => { tree = parseSource(html); node = id ? tree.byEid.get(id) : tree.elements.find(item => item.tag === 'body'); };
  // The element whose end tag must be written first: the one the new element follows.
  const before = () => {
    if (where === 'after') return node;
    const list = where === 'inside' ? node.children : node.parent.children;
    return where === 'inside' ? list[list.length - 1] : list[list.indexOf(node) - 1];
  };
  const closed = closeNode(tree.html, before());
  if (closed !== tree.html) again(closed);
  const { html } = tree;
  let at;
  let lead = '';
  let tail = '';
  let indent;
  if (where === 'before') { at = node.start; indent = indentOf(html, node.start); tail = indent; }
  else if (where === 'after') { at = node.end; indent = indentOf(html, node.start); lead = indent; }
  else {
    const last = node.children[node.children.length - 1];
    const own = indentOf(html, node.start);
    indent = last ? indentOf(html, last.start) : own ? `${own}  ` : '';
    at = node.closeStart;
    while (at > node.openEnd && /\s/.test(html[at - 1])) at -= 1;
    lead = indent || (html.slice(node.openEnd, node.closeStart).includes('\n') ? '\n' : '');
    if (!last && lead && !html.slice(at, node.closeStart).includes('\n')) tail = own || '\n';
  }
  const out = splice(html, at, at, `${lead}${lines(indent)}${tail}`);
  return { html: out, eid: eidAt(out, at + lead.length) };
}

// A new element (a snippet of the component library) before, after or inside an element; eid 0 is the end of the body. Returns { html, eid } of the new one.
function insertElement(source, eid, position, snippet) {
  return place(source, eid, position, String(snippet).trim(), true) || unchanged(source, eid);
}

const within = (node, outer) => { for (let up = node; up; up = up.parent) if (up === outer) return true; return false; };
// Moves an element before, after or inside another (eid 0: the end of the body). Its own bytes stay. Not into itself.
function moveTo(source, eid, target, position) {
  const found = pick(source, eid);
  if (!found || !movable(found.node) || !POSITIONS.includes(position)) return unchanged(source, eid);
  const { tree, node, html } = found;
  const to = target ? tree.byEid.get(target) : null;
  if (target && (!to || within(to, node))) return unchanged(source, eid);
  const gone = tree.elements.filter(item => item.eid && within(item, node)).length;
  const indent = indentOf(html, node.start);
  const rest = splice(html, node.start - indent.length, node.end, '');
  const result = place(rest, target > eid ? target - gone : target, position, closedText(html, node), false);
  return result && result.html !== html ? result : unchanged(source, eid);
}

// The direct text of an element as a reader sees it: its runs joined, entities decoded, white space collapsed.
const ownText = (html, node) => decode(textRuns(html, node).map(run => html.slice(run.start, run.end).replace(/<!--[\s\S]*?(-->|$)/g, ' ')).join(' ')).replace(/\s+/g, ' ').trim();

const cleanName = value => String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_CHARS);

// Sets or removes one of the editor's marks: data-name (`value` is the name; '' removes it), data-locked and hidden (`value` true or false). Not on the body.
function setMark(source, eid, name, value) {
  const found = pick(source, eid);
  if (!found || !movable(found.node) || !MARKS.has(name)) return unchanged(source, eid);
  const { node, html } = found;
  const flag = name !== 'data-name';
  const wanted = flag ? Boolean(value) : cleanName(value);
  const present = node.attrs.filter(attr => attr.name === name);
  const written = flag ? name : `${name}="${escapeAttribute(wanted)}"`;
  let out = html;
  if (!wanted) { // every copy of the attribute goes (the browser reads the first), from the last, so the offsets before stay
    for (const attr of present.slice().reverse()) {
      let start = attr.start;
      while (start > node.start && /\s/.test(out[start - 1])) start -= 1;
      out = splice(out, start, attr.end, '');
    }
  } else if (present.length) {
    if (flag || present[0].value === wanted) return unchanged(source, eid);
    out = splice(out, present[0].start, present[0].end, written);
  } else {
    let at = insertAt(html, node);
    if (node.attrs.some(attr => attr.end > at)) at = node.openEnd - 1; // the "/" belongs to an unquoted value
    out = splice(html, at, at, `${/\s/.test(html[at - 1]) ? '' : ' '}${written}${html[at] === '/' ? ' ' : ''}`);
  }
  return out === html ? unchanged(source, eid) : { html: out, eid };
}

const hasAncestor = (node, tag) => { for (let up = node; up; up = up.parent) if (up.tag === tag) return true; return false; };
const selfClosedTag = (html, node) => /\/>$/.test(html.slice(node.start, node.openEnd));
// The elements of a wrap: numbered siblings in source order, or null when a <div> cannot hold them there.
function wrappable(tree, eids) {
  const nodes = [...new Set(eids)].map(eid => tree.byEid.get(eid));
  if (!nodes.length || nodes.some(node => !node || NOT_WRAPPED.has(node.tag))) return null;
  nodes.sort((a, b) => a.start - b.start);
  if (nodes.some(node => node.parent !== nodes[0].parent) || hasAncestor(nodes[0].parent, 'p')) return null;
  return nodes;
}

// Wraps siblings in a new <div> at the place of the first one: { attrs: the text of its attributes }. Returns { html, eid } of the <div>, or nothing changed.
function wrapElements(source, eids, { name = 'Group', style = '' } = {}) {
  const same = unchanged(source, eids[0] || 0);
  let tree = parseSource(source);
  let nodes = wrappable(tree, eids);
  if (!nodes) return same;
  // The element before the first one must not take the new <div> in.
  const list = nodes[0].parent.children;
  const closed = closeNode(tree.html, list[list.indexOf(nodes[0]) - 1]);
  if (closed !== tree.html) { tree = parseSource(closed); nodes = wrappable(tree, eids); if (!nodes) return same; }
  const { html } = tree;
  const [first] = nodes;
  const siblings = first.parent.children;
  const from = siblings.indexOf(first);
  const together = nodes.every((node, index) => siblings[from + index] === node);
  const open = `<div data-name="${escapeAttribute(cleanName(name))}"${style ? ` style="${escapeAttribute(style)}"` : ''}>`;
  const indent = indentOf(html, first.start);
  const step = indent ? `${indent}  ` : '';
  let inner;
  let rest = html;
  let end = first.end;
  if (together) { // one stretch of the source: its bytes stay, with what lies between them
    const last = nodes[nodes.length - 1];
    end = last.end;
    inner = html.slice(first.start, last.start) + closedText(html, last);
  } else { // the others are taken out (from the last) and follow the first
    for (const node of nodes.slice(1).reverse()) { const lead = indentOf(rest, node.start); rest = splice(rest, node.start - lead.length, node.end, ''); }
    inner = nodes.map(node => closedText(html, node)).join(step);
  }
  const out = splice(rest, first.start, end, `${open}${step}${inner}${indent}</div>`);
  return { html: out, eid: eidAt(out, first.start) };
}
const canWrap = (source, eids) => Boolean(wrappable(parseSource(source), eids));

// A container that has element children and no text of its own.
const unwrappable = (html, node) => Boolean(node) && CONTAINERS.has(node.tag) && node.children.length > 0 && !textRuns(html, node).length && !selfClosedTag(html, node);
const canUnwrap = (source, eid) => { const tree = parseSource(source); return unwrappable(tree.html, tree.byEid.get(eid)); };

// The container is replaced by its children. Returns { html, eid } of the first child (the parent when none is numbered).
function unwrapElement(source, eid) {
  let tree = parseSource(source);
  let node = tree.byEid.get(eid);
  if (!unwrappable(tree.html, node)) return unchanged(source, eid);
  // What was closed by the container's own tags gets its end tag first: the element before it and its last child.
  const again = html => { tree = parseSource(html); node = tree.byEid.get(eid); };
  const lastClosed = closeNode(tree.html, node.children[node.children.length - 1]);
  if (lastClosed !== tree.html) again(lastClosed);
  const list = node.parent.children;
  const beforeClosed = closeNode(tree.html, list[list.indexOf(node) - 1]);
  if (beforeClosed !== tree.html) again(beforeClosed);
  const { html } = tree;
  const parent = node.parent.eid || 0;
  const ownLine = (at, upTo) => { const lead = indentOf(html, at); return lead && /^[ \t]*(\r?\n|$)/.test(html.slice(upTo)) ? lead.length : 0; };
  let out = html;
  if (node.end > node.closeStart) out = splice(out, node.closeStart - ownLine(node.closeStart, node.end), node.end, '');
  const lead = ownLine(node.start, node.openEnd);
  out = splice(out, node.start - lead, node.openEnd, '');
  const child = node.children.find(item => item.eid);
  return { html: out, eid: child ? eidAt(out, child.start - (node.openEnd - (node.start - lead))) : parent };
}

// ---- Several elements at once ("Several elements" in docs/design/prototype-editing.md). A selection is a list of numbers in the order they were chosen (the last
// is the primary one) that never holds an element together with one that holds it. Every operation reads the numbers on one reading of the source and works
// from the end of it (or renumbers), since each splice shifts what follows.
const SELECTION_LIMIT = 200;
const related = (a, b) => within(a, b) || within(b, a);
// The list as it can be: only numbers of this source, each once; a later one drops the earlier ones that hold it or lie in it.
function normalizeSelection(source, list) {
  const { byEid } = parseSource(source);
  const out = [];
  for (const eid of Array.isArray(list) ? list : []) {
    const node = byEid.get(eid);
    if (!node) continue;
    for (let i = out.length - 1; i >= 0; i -= 1) if (related(byEid.get(out[i]), node)) out.splice(i, 1);
    out.push(eid);
    if (out.length > SELECTION_LIMIT) out.shift();
  }
  return out;
}
// Shift+click: the element is taken out when it is in the list, else added.
const toggleSelection = (source, list, eid) => (list.includes(eid) ? list.filter(item => item !== eid) : normalizeSelection(source, [...list, eid]));
// The elements of a list that can be moved or removed, in source order.
const nodesOf = (tree, eids) => [...new Set(eids)].map(eid => tree.byEid.get(eid)).filter(node => node && movable(node)).sort((a, b) => a.eid - b.eid);
const countIn = (tree, node) => tree.elements.filter(item => item.eid && within(item, node)).length;

// What the panel shows for several: the primary one's name, the properties all share, and the names of those they do not (`mixed`).
function describeSelection(source, eids) {
  const all = eids.map(eid => describeElement(source, eid)).filter(Boolean);
  if (!all.length) return null;
  const primary = all[all.length - 1];
  const names = [...new Set(all.flatMap(item => Object.keys(item.style)))];
  const mixed = names.filter(name => !all.every(item => item.style[name] === primary.style[name]));
  return {
    ...primary, count: all.length, mixed, style: Object.fromEntries(Object.entries(primary.style).filter(([name]) => !mixed.includes(name))), text: null, leaf: false,
    parent: all.some(item => item.parent) ? primary.parent || 1 : 0, canRemove: all.some(item => item.canRemove), canDuplicate: all.some(item => item.canDuplicate),
    canUp: moveElements(source, eids, -1).html !== source, canDown: moveElements(source, eids, 1).html !== source,
  };
}
// `styles`: { eid: { property: value } }. A style does not change the numbers.
function styleElements(source, styles) {
  let html = String(source);
  for (const [eid, properties] of Object.entries(styles)) for (const [property, value] of Object.entries(properties)) html = setStyle(html, Number(eid), property, value).html;
  return html;
}
function removeElements(source, eids) {
  let html = String(source);
  for (const node of nodesOf(parseSource(source), eids).reverse()) html = removeElement(html, node.eid).html;
  return { html, eids: [] };
}
// Each one after itself; the copies are selected, in the order of the originals in the list.
function duplicateElements(source, eids) {
  const tree = parseSource(source);
  const nodes = nodesOf(tree, eids);
  let html = String(source);
  for (const node of [...nodes].reverse()) html = duplicateElement(html, node.eid).html;
  if (html === String(source)) return { html, eids };
  let before = 0;
  const copies = new Map();
  for (const node of nodes) { const size = countIn(tree, node); copies.set(node.eid, node.eid + before + size); before += size; }
  return { html, eids: eids.map(eid => copies.get(eid)).filter(Boolean) };
}
// All one place among their siblings, their order kept. Nothing happens unless they are siblings of one parent and none is at that end.
function moveElements(source, eids, delta) {
  const tree = parseSource(source);
  const nodes = nodesOf(tree, eids);
  const same = { html: String(source), eids };
  if (!nodes.length || nodes.some(node => node.parent !== nodes[0].parent)) return same;
  const siblings = siblingsOf(nodes[0]);
  if (nodes.some(node => siblings.indexOf(node) === (delta < 0 ? 0 : siblings.length - 1))) return same;
  let html = String(source);
  const moved = new Map();
  for (const node of delta < 0 ? nodes : [...nodes].reverse()) {
    const result = moveElement(html, node.eid, delta);
    if (result.html === html) return same;
    html = result.html;
    moved.set(node.eid, result.eid);
  }
  return { html, eids: eids.map(eid => moved.get(eid) || eid) };
}
// Puts the elements `texts` one after the other at (target, position); returns { html, eids } of what was put there, or null.
function placeAll(source, target, position, texts) {
  let html = String(source);
  const starts = [];
  let previous = 0;
  for (const text of texts) {
    const result = previous ? place(html, previous, 'after', text, false) : place(html, target, position, text, false);
    if (!result || !result.eid) return null;
    html = result.html;
    previous = result.eid;
    starts.push(result.eid);
  }
  return { html, eids: starts };
}
// All to one place (eid 0: the end of the body), in source order. Not into one of themselves.
function moveAllTo(source, eids, target, position) {
  const tree = parseSource(source);
  const nodes = nodesOf(tree, eids);
  const same = { html: String(source), eids };
  const to = target ? tree.byEid.get(target) : null;
  if (!nodes.length || !POSITIONS.includes(position) || (target && (!to || nodes.some(node => within(to, node))))) return same;
  const gone = nodes.filter(node => node.eid < target).reduce((sum, node) => sum + countIn(tree, node), 0);
  const result = placeAll(removeElements(source, eids).html, target ? target - gone : 0, position, nodes.map(node => closedText(tree.html, node)));
  if (!result || result.html === String(source)) return same;
  const placed = new Map(nodes.map((node, index) => [node.eid, result.eids[index]]));
  return { html: result.html, eids: eids.map(eid => placed.get(eid)).filter(Boolean) };
}
// The source of the selected elements, in source order (what Copy keeps).
function copyElements(source, eids) {
  const tree = parseSource(source);
  return nodesOf(tree, eids).map(node => closedText(tree.html, node));
}
// After an element, or at the end of the body (eid 0 or the body); the pasted ones are selected.
function pasteElements(source, after, texts) {
  const result = texts.length ? placeAll(source, after, after ? 'after' : 'inside', texts) : null;
  return result || { html: String(source), eids: [] };
}

module.exports = { CONTAINERS, NAME_CHARS, ownText, setMark, wrapElements, unwrapElement, canWrap, canUnwrap, MARK, POSITIONS, SELECTION_LIMIT, normalizeSelection, toggleSelection, describeSelection, styleElements, removeElements, duplicateElements, moveElements, moveAllTo, copyElements, pasteElements, parseSource, markSource, parseStyle, cleanValue, describeElement, rangeOf, eidAtOffset, setStyle, setText, removeElement, duplicateElement, moveElement, insertElement, moveTo };
