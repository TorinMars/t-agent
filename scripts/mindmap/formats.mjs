// Other mind map and outline formats: Markdown, indented text and HTML lists (export, import and the clipboard), OPML, FreeMind / Freeplane (.mm), and the choice of
// a reader for an imported file. A file or a paste comes from outside, so it is handled as untrusted: size and topic limits first, only text goes into the document,
// links only through `safeLink`, and every result through `sanitizeDoc` (doc.mjs).
import { DocError, LIMITS, newId, safeLink, sanitizeDoc } from './doc.mjs';
import { XmindError, emptyLost, looksLikeZip, parseXmind } from './xmind.mjs';
import { FormatError, counter, docFromNodes, finish, firstRootTitle, oneLine, parseLines } from './text-formats.mjs';

// The text converters live in text-formats.mjs (no package behind them, so tcli can load them on a real install); the page keeps importing them from here.
export * from './text-formats.mjs';
export const TEXT_LIMIT = 8 * 1024 * 1024; // bytes of a text or XML file

const ARROW_DELTAS = () => ({ delta1: { x: 80, y: -40 }, delta2: { x: -80, y: -40 } }); // as for an XMind relationship: the file has no position for the curve

// ---------- HTML lists (the clipboard of Notion, Google Docs, web pages) ----------

const SKIP = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'head', 'title', 'meta', 'link']);
const LIST = new Set(['ul', 'ol']);
const nameOf = el => String(el.localName || el.nodeName || '').toLowerCase();

export function parseHtmlList(html, { parseHtml } = {}) {
  if (typeof parseHtml !== 'function') throw new FormatError('This file cannot be read as a mind map');
  const dom = parseHtml(String(html || ''));
  const top = dom && (dom.body || dom.documentElement);
  if (!top) return null;
  const lists = [];
  (function find(el) {
    for (const child of [...el.children]) {
      const name = nameOf(child);
      if (SKIP.has(name)) continue;
      if (LIST.has(name)) lists.push(child);
      else find(child);
    }
  })(top);
  if (!lists.length) return null;
  const check = counter();
  let levels = 0;
  // The own text and first link of a list item: its content without the nested lists.
  const ownContent = li => {
    let text = '';
    let link = '';
    (function walk(node) {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 3) text += child.nodeValue;
        else if (child.nodeType === 1) {
          const name = nameOf(child);
          if (SKIP.has(name) || LIST.has(name)) continue;
          if (name === 'br') { text += ' '; continue; }
          if (name === 'a' && !link && child.getAttribute('href')) link = child.getAttribute('href');
          walk(child);
          if (/^(p|div|h[1-6]|li|tr|summary|blockquote)$/.test(name)) text += ' ';
        }
      }
    })(li);
    return { text: text.replace(/\s+/g, ' ').trim(), link };
  };
  const nested = li => {
    const found = [];
    (function walk(node) {
      for (const child of [...node.children]) {
        const name = nameOf(child);
        if (SKIP.has(name)) continue;
        if (LIST.has(name)) found.push(child); else walk(child);
      }
    })(li);
    return found;
  };
  const readList = (listEl, depth) => {
    const out = [];
    for (const child of [...listEl.children]) {
      const name = nameOf(child);
      if (LIST.has(name)) { // a list right inside a list (Google Docs and older editors): the children of the item above it
        const kids = readList(child, depth + 1);
        const prev = out[out.length - 1];
        if (prev) prev.children.push(...kids); else out.push(...kids);
        continue;
      }
      if (name !== 'li') continue;
      const { text, link } = ownContent(child);
      const children = [];
      if (text) check(depth);
      for (const sub of nested(child)) children.push(...readList(sub, text ? depth + 1 : depth));
      if (!text) { out.push(...children); continue; }
      levels = Math.max(levels, depth + 1);
      const hyperLink = safeLink(link);
      out.push({ id: newId(), topic: text, children, ...(hyperLink ? { hyperLink } : {}) });
    }
    return out;
  };
  const nodes = lists.flatMap(list => readList(list, 0));
  return { nodes, levels };
}

// ---------- OPML and FreeMind ----------

const kids = (el, name) => [...el.children].filter(child => child.localName === name);
const firstKid = (el, name) => [...el.children].find(child => child.localName === name) || null;

function readXml(text, parseXml) {
  if (typeof parseXml !== 'function') throw new FormatError('This file cannot be read as a mind map');
  let dom;
  try { dom = parseXml(text); } catch { throw new FormatError('This file is damaged'); }
  const root = dom && dom.documentElement;
  if (!root || root.localName === 'parsererror' || dom.getElementsByTagName('parsererror').length) throw new FormatError('This file is damaged');
  return root;
}

function fromOpml(text, parseXml, fallbackTitle) {
  const root = readXml(text, parseXml);
  const head = firstKid(root, 'head');
  const headTitle = head && firstKid(head, 'title') ? oneLine(firstKid(head, 'title').textContent).trim() : '';
  const body = firstKid(root, 'body');
  const lost = emptyLost();
  const check = counter();
  const toTopic = (el, depth) => {
    check(depth);
    const node = { id: newId(), topic: el.getAttribute('text') || el.getAttribute('title') || '', children: [] };
    const note = el.getAttribute('_note');
    if (note) node.note = note;
    const url = el.getAttribute('url') || el.getAttribute('htmlUrl') || el.getAttribute('xmlUrl');
    if (url) { const link = safeLink(url); if (link) node.hyperLink = link; else lost.links += 1; }
    node.children = kids(el, 'outline').map(child => toTopic(child, depth + 1));
    return node;
  };
  const nodes = body ? kids(body, 'outline').map(el => toTopic(el, 0)) : [];
  return { doc: docFromNodes(nodes, headTitle || fallbackTitle), lost, headTitle, rootTitle: firstRootTitle(nodes) };
}

// The text of FreeMind rich content (XHTML): one line per paragraph, the rest of the whitespace collapsed.
function richText(el) {
  const lines = [];
  let current = '';
  const flush = force => { if (force || current.trim()) lines.push(current.replace(/\s+/g, ' ').trim()); current = ''; };
  (function walk(node) {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 3 || child.nodeType === 4) { current += child.nodeValue; continue; }
      if (child.nodeType !== 1) continue;
      const name = nameOf(child);
      if (name === 'head' || name === 'style' || name === 'script') continue;
      if (name === 'br') { flush(true); continue; }
      const block = /^(p|div|li|h[1-6]|tr|pre|blockquote)$/.test(name);
      if (block) flush(false);
      walk(child);
      if (block) flush(name === 'p');
    }
  })(el);
  flush(false);
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.join('\n');
}

function fromFreeMind(text, parseXml) {
  const root = readXml(text, parseXml);
  const first = firstKid(root, 'node');
  if (!first) throw new FormatError('This file has no topics in it');
  const lost = emptyLost();
  const check = counter();
  const idMap = new Map();
  const links = [];
  const toTopic = (el, depth) => {
    check(depth);
    const id = newId();
    const given = el.getAttribute('ID');
    if (given && !idMap.has(given)) idMap.set(given, id);
    const rich = kids(el, 'richcontent');
    const nodeHtml = rich.find(r => (r.getAttribute('TYPE') || '').toUpperCase() === 'NODE');
    const noteHtml = rich.find(r => (r.getAttribute('TYPE') || '').toUpperCase() === 'NOTE');
    const textAttr = el.getAttribute('TEXT');
    const node = { id, topic: textAttr !== null && textAttr !== '' ? textAttr : (nodeHtml ? richText(nodeHtml) : ''), children: [] };
    const note = noteHtml ? richText(noteHtml) : '';
    if (note) node.note = note;
    const href = el.getAttribute('LINK');
    if (href) { const link = safeLink(href); if (link) node.hyperLink = link; else lost.links += 1; }
    if (el.getAttribute('FOLDED') === 'true') node.expanded = false;
    for (const arrow of kids(el, 'arrowlink')) {
      const start = arrow.getAttribute('STARTARROW');
      const end = arrow.getAttribute('ENDARROW');
      links.push({ from: id, to: arrow.getAttribute('DESTINATION'), label: arrow.getAttribute('MIDDLE_LABEL') || '', bidirectional: !!start && start !== 'None' && !!end && end !== 'None' });
    }
    node.children = kids(el, 'node').map(child => toTopic(child, depth + 1));
    return node;
  };
  const nodeData = toTopic(first, 0);
  const arrows = links.filter(link => idMap.has(link.to)).map(link => ({ id: newId(), label: link.label, from: link.from, to: idMap.get(link.to), ...ARROW_DELTAS(), ...(link.bidirectional ? { bidirectional: true } : {}) }));
  return { doc: finish({ nodeData, arrows, summaries: [] }), lost };
}

// ---------- Choosing a reader ----------

function decodeText(bytes) {
  if (bytes.length > TEXT_LIMIT) throw new FormatError('This file is too large');
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* not UTF-8: try the common Chinese encoding, then UTF-8 with replacements */ }
  try { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

// The first element name of an XML text, past the declaration, comments and a doctype; '' when the text does not start with markup.
function firstTag(text) {
  const rest = text.replace(/^\ufeff/, '').replace(/^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*/i, '');
  if (!rest.startsWith('<')) return '';
  const m = /^<([A-Za-z][\w:.-]*)/.exec(rest);
  return m ? m[1].toLowerCase() : '<';
}

const baseName = name => String(name || '').split(/[\\/]/).pop().replace(/\.[^.]*$/, '').trim();
const titleOf = (...candidates) => candidates.map(value => oneLine(value).trim()).find(Boolean) || '';

export function importFile({ name, bytes, parseXml } = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const fileTitle = baseName(name);
  if (looksLikeZip(data) || /\.xmind$/i.test(String(name || ''))) {
    const { doc, lost } = parseXmind(data, { parseXml }); // its XmindError messages reach the page as they are
    return { doc, lost, format: 'xmind', title: titleOf(doc.nodeData.topic, fileTitle) };
  }
  const text = decodeText(data);
  const tag = firstTag(text);
  if (tag === 'opml') {
    const { doc, lost, headTitle, rootTitle } = fromOpml(text, parseXml, fileTitle);
    return { doc, lost, format: 'opml', title: titleOf(rootTitle, headTitle, fileTitle) };
  }
  if (tag === 'map') {
    const { doc, lost } = fromFreeMind(text, parseXml);
    return { doc, lost, format: 'freemind', title: titleOf(doc.nodeData.topic, fileTitle) };
  }
  if (tag) throw new FormatError('This file cannot be read as a mind map');
  const { nodes, marked } = parseLines(text);
  const doc = docFromNodes(nodes, fileTitle);
  return { doc, lost: emptyLost(), format: marked ? 'markdown' : 'text', title: titleOf(firstRootTitle(nodes), fileTitle) };
}

export { XmindError };
