// Inline markdown in the text of a topic ("Inline markdown in topic text" in docs/design/mind-maps.md). Display only: the stored topic text stays what the person
// typed (the editor, the export, the import, the search, the sync and the sharing all use that raw text); the view draws the tree below instead. A topic is one
// line of text, so only the inline forms are read; headings, lists, tables, pictures and code fences stay plain text. No state.
//   parseInline(text) -> a tree of { type: 'text', text } | { type: 'code', text } | { type: 'strong' | 'em' | 'del', children }
//                        | { type: 'link', url, bare, label, children }
//   markdownLink(name, url) -> `[name](url)` as it is written into a topic for a pasted link, or the address alone for an empty name
//   inlineText(text)  -> the text as shown, without the markers (the drag ghost)
//   topicHtml(text)   -> the HTML the library puts in the topic: built from elements and text nodes, so every piece of the text is escaped by the DOM serializer.
// What is read: **bold** and __bold__, *italic* and _italic_, ~~strikethrough~~, `code`, [label](url) and bare http(s) addresses, and a backslash before one of
// \ * _ ~ ` [ ] ( ) shows that character as typed. The rules follow CommonMark's delimiter runs (a marker needs a non-space next to it on the inside; `_` also needs
// a word boundary on the outside, so snake_case_name stays plain), with one more guard: a `*` between two ASCII letters or digits stays plain (2*3*4, a*b*c), while
// Chinese text around `*` works. A marker with no partner stays plain; code is literal; only http: and https: addresses become links (`validUrl` in links.mjs).
import { escapeHtml } from './doc.mjs';
import { BARE, MAX_LABEL, linkLabel, markdownTarget, trimBare, validUrl } from './links.mjs';

const ESCAPABLE = '\\*_~`[]()';
const MAX_DELIMS = 2000; // a text with more markers than this is not paired (the work grows with their square); links and code are still read
const MAX_DEPTH = 40; // nesting drawn as elements; deeper parts are drawn as plain text
const LABEL_AT = new RegExp(`\\[([^\\[\\]\\n]{1,${MAX_LABEL}})\\]\\(`, 'y');
const BARE_AT = new RegExp(BARE, 'iy');
const SPACE = /\s/u;
const PUNCT = /[\p{P}\p{S}]/u;
const ASCII_ALNUM = /[A-Za-z0-9]/;

function charBefore(text, i) {
  if (i <= 0) return '';
  const unit = text.charCodeAt(i - 1);
  return unit >= 0xdc00 && unit <= 0xdfff && i >= 2 ? text.slice(i - 2, i) : text[i - 1];
}
const charAt = (text, i) => (i >= text.length ? '' : String.fromCodePoint(text.codePointAt(i)));
const isSpace = ch => ch === '' || SPACE.test(ch);
const isPunct = ch => ch !== '' && PUNCT.test(ch);

// The end of a bare address inside a text: the closing markers of `**https://a.test**` are not part of it.
function bareAddress(raw) {
  let url = raw;
  for (;;) {
    const trimmed = trimBare(url.replace(/[*_~]+$/, ''));
    if (trimmed === url) return url;
    url = trimmed;
  }
}

// What can open or close at a run of `*`, `_` or `~` (CommonMark's flanking rules, plus the ASCII guard for `*`).
function flanking(text, start, end, ch) {
  const before = charBefore(text, start);
  const after = charAt(text, end);
  const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
  const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
  if (ch === '_') return { canOpen: left && (!right || isPunct(before)), canClose: right && (!left || isPunct(after)) };
  if (ch === '*' && ASCII_ALNUM.test(before) && ASCII_ALNUM.test(after)) return { canOpen: false, canClose: false };
  return { canOpen: left, canClose: right };
}

// The closing run of exactly `size` backticks on the same line, or -1.
function codeEnd(text, from, size) {
  for (let j = from; j < text.length; j += 1) {
    if (text[j] === '\n') return -1;
    if (text[j] !== '`') continue;
    let run = 1;
    while (text[j + run] === '`') run += 1;
    if (run === size) return j;
    j += run - 1;
  }
  return -1;
}

// Pass 1: the text as plain pieces, code, links and runs of markers.
function tokenize(text, links) {
  const out = [];
  let plain = '';
  const flush = () => { if (plain) { out.push({ type: 'text', text: plain }); plain = ''; } };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) { plain += text[i + 1]; i += 2; continue; }
    if (ch === '`') {
      let size = 1;
      while (text[i + size] === '`') size += 1;
      const close = codeEnd(text, i + size, size);
      if (close < 0) { plain += text.slice(i, i + size); i += size; continue; }
      let content = text.slice(i + size, close);
      if (content.length > 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim()) content = content.slice(1, -1);
      flush();
      out.push({ type: 'code', text: content });
      i = close + size;
      continue;
    }
    if (links && ch === '[' && text[i - 1] !== '!') { // `![alt](url)` is a picture, which a topic does not draw: it stays text (its address is still a link)
      LABEL_AT.lastIndex = i;
      const found = LABEL_AT.exec(text);
      const target = found && markdownTarget(text, i + found[0].length);
      if (target && validUrl(target.url) && found[1].trim()) {
        flush();
        out.push({ type: 'link', url: target.url, bare: false, label: found[1], children: parseInline(found[1], { links: false }) });
        i = target.end;
        continue;
      }
    }
    if (links && (ch === 'h' || ch === 'H')) {
      BARE_AT.lastIndex = i;
      const found = BARE_AT.exec(text);
      const url = found ? bareAddress(found[0]) : '';
      if (url && validUrl(url)) {
        flush();
        out.push({ type: 'link', url, bare: true, label: url, children: [{ type: 'text', text: linkLabel({ bare: true, url }) }] });
        i += url.length;
        continue;
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      let end = i + 1;
      while (text[end] === ch) end += 1;
      const size = end - i;
      if (size > 3 || (ch === '~' && size !== 2)) { plain += text.slice(i, end); i = end; continue; }
      flush();
      out.push({ delim: true, ch, len: size, orig: size, ...flanking(text, i, end, ch) });
      i = end;
      continue;
    }
    plain += ch;
    i += 1;
  }
  flush();
  return out;
}

const asText = token => (token.delim ? { type: 'text', text: token.ch.repeat(token.len) } : token);

// Pass 2: pairs the runs of markers (CommonMark's delimiter-stack method): the nearest opener of the same marker, with the rule of three for `*` and `_`.
function pair(tokens) {
  if (tokens.filter(token => token.delim).length > MAX_DELIMS) return tokens;
  let bottoms = {};
  let c = 0;
  while (c < tokens.length) {
    const closer = tokens[c];
    if (!closer.delim || !closer.canClose || closer.len === 0) { c += 1; continue; }
    const key = `${closer.ch}${closer.canOpen ? 1 : 0}${closer.orig % 3}`;
    const floor = bottoms[key] === undefined ? -1 : bottoms[key];
    let o = c - 1;
    for (; o > floor; o -= 1) {
      const opener = tokens[o];
      if (!opener.delim || opener.ch !== closer.ch || !opener.canOpen || opener.len === 0) continue;
      if (closer.ch === '~') { if (opener.len === 2 && closer.len === 2) break; continue; }
      if ((opener.canClose || closer.canOpen) && (opener.orig + closer.orig) % 3 === 0 && !(opener.orig % 3 === 0 && closer.orig % 3 === 0)) continue;
      break;
    }
    if (o <= floor) { bottoms[key] = c - 1; c += 1; continue; }
    const opener = tokens[o];
    const use = closer.ch === '~' ? 2 : (opener.len >= 2 && closer.len >= 2 ? 2 : 1);
    const type = closer.ch === '~' ? 'del' : (use === 2 ? 'strong' : 'em');
    const node = { type, children: tokens.slice(o + 1, c).map(asText) };
    opener.len -= use;
    closer.len -= use;
    tokens.splice(o + 1, c - o - 1, node); // the node now sits between the opener (o) and the closer (o + 2)
    let next = o + 2;
    if (closer.len === 0) tokens.splice(next, 1);
    if (opener.len === 0) { tokens.splice(o, 1); next -= 1; }
    c = next; // a closer with markers left looks for another opener
    bottoms = {};
  }
  return tokens;
}

function mergeText(tokens) {
  const out = [];
  for (const token of tokens.map(asText)) {
    const last = out[out.length - 1];
    if (token.type === 'text') {
      if (!token.text) continue;
      if (last && last.type === 'text') last.text += token.text;
      else out.push({ ...token });
    } else {
      if (token.children) token.children = mergeText(token.children);
      out.push(token);
    }
  }
  return out;
}

export function parseInline(input, { links = true } = {}) {
  const text = typeof input === 'string' ? input : String(input ?? '');
  return mergeText(pair(tokenize(text, links)));
}

const isPlain = tree => tree.every(node => node.type === 'text');
const textOf = tree => tree.map(node => (node.children ? textOf(node.children) : node.text)).join('');

export const inlineText = text => textOf(parseInline(text));

// The address as `[label](address)` can hold it: `markdownTarget` needs the round brackets balanced, so the ones without a partner are percent-encoded.
function balanced(url) {
  const chars = [...url];
  const open = [];
  chars.forEach((ch, i) => {
    if (ch === '(') open.push(i);
    else if (ch === ')') { if (open.length) open.pop(); else chars[i] = '%29'; }
  });
  for (const i of open) chars[i] = '%28';
  return chars.join('');
}

// A link with a name, for the topic's text ("Naming a pasted link" in docs/design/mind-maps.md). A label holds no square brackets (a backslash does not help
// there), so they become round ones; a name that would be read as markup is escaped with backslashes, any other is stored as typed.
export function markdownLink(name, url) {
  const clean = [...String(name ?? '').replace(/\s+/g, ' ').trim().replace(/\[/g, '(').replace(/\]/g, ')')];
  const fits = shown => (shown.length > MAX_LABEL ? '' : shown); // the limit is on the stored label, in UTF-16 units
  for (let size = Math.min(clean.length, MAX_LABEL); size > 0; size -= 1) {
    const plain = clean.slice(0, size).join('').trim();
    const label = fits(textOf(parseInline(plain, { links: false })) === plain ? plain : plain.replace(/[\\*_~`]/g, '\\$&'));
    if (!label) continue;
    const address = balanced(url);
    return validUrl(address) ? `[${label}](${address})` : url;
  }
  return url;
}

const TAGS = { strong: 'strong', em: 'em', del: 'del' };

// Appends the tree to `parent` with createElement and textContent only. A link is an <a class="mm-link"> (the click and tap handling find it by that class).
export function buildInline(tree, doc, parent, depth = 0) {
  for (const node of tree) {
    if (node.type === 'text') { parent.append(doc.createTextNode(node.text)); continue; }
    if (node.type === 'code') {
      const code = doc.createElement('code');
      code.className = 'mm-code';
      code.textContent = node.text;
      parent.append(code);
      continue;
    }
    if (depth >= MAX_DEPTH) { parent.append(doc.createTextNode(textOf([node]))); continue; }
    const el = doc.createElement(node.type === 'link' ? 'a' : TAGS[node.type]);
    if (node.type === 'link') {
      el.className = 'mm-link';
      el.href = node.url;
      el.target = '_blank';
      el.rel = 'noopener noreferrer';
      el.title = node.url;
      el.setAttribute('tabindex', '-1'); // the keys of the map keep their meaning; the link is for the pointer
    }
    buildInline(node.children, doc, el, depth + 1);
    parent.append(el);
  }
}

// The HTML of a topic's text for the library's `markdown` option, which sets it as the element's HTML. Text with no markup is escaped as before.
export function topicHtml(text, doc = (typeof document !== 'undefined' ? document : null)) {
  const tree = parseInline(text);
  if (isPlain(tree)) return escapeHtml(textOf(tree));
  if (!doc) return escapeHtml(text);
  const holder = doc.createElement('div');
  buildInline(tree, doc, holder);
  return holder.innerHTML;
}
