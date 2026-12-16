// Web links in the text of a topic ("Links in topic text" in docs/design/mind-maps.md). Display only: the stored topic text stays what the person typed (the
// editor, the export, the search and the sync all use that raw text); the view draws the parts below instead. Pure parsing here, no state.
//   parseLinks(text) -> [{ text } | { link: true, label, url, bare }]  (a markdown link `[label](url)` or a bare address; only http: and https:)
//   topicHtml(text)  -> the HTML the library puts in the topic: every piece of the text escaped by the DOM serializer, the links as <a> elements.
import { escapeHtml } from './doc.mjs';

const MAX_URL = 2048; // the same limit as the topic's own link field (`safeLink` in doc.mjs)
const MAX_LABEL = 500;
export const BARE_LIMIT = 48; // characters of a bare address shown on the page; the full address is the link and its tooltip

// A bare address stops at the first character that is not plain ASCII URL text, so the Chinese text written right after it stays text.
const BARE = "https?:\\/\\/[A-Za-z0-9\\-._~:/?#@!$&'()*+,;=%\\[\\]]+";
const FINDER = new RegExp(`\\[([^\\[\\]\\n]{1,${MAX_LABEL}})\\]\\(|${BARE}`, 'gi');
const TRAILING = /[.,;:!?'"]$/;

// http(s) with a host and no spaces or control characters: never javascript:, data:, file: or anything else.
export function validUrl(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_URL || !/^https?:\/\/[^\s\u0000-\u001f\u007f]+$/i.test(value)) return false;
  try { const parsed = new URL(value); return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname); } catch { return false; }
}

const count = (text, ch) => { let n = 0; for (const c of text) if (c === ch) n += 1; return n; };

// The end of a bare address: the closing brackets and the punctuation of the sentence around it are not part of it.
function trimBare(url) {
  let end = url;
  for (;;) {
    if (TRAILING.test(end)) { end = end.slice(0, -1); continue; }
    if (end.endsWith(')') && count(end, ')') > count(end, '(')) { end = end.slice(0, -1); continue; }
    if (end.endsWith(']') && count(end, ']') > count(end, '[')) { end = end.slice(0, -1); continue; }
    return end;
  }
}

// The address of `[label](address)` starting after the "(" at `from`: up to the matching ")" (an address may hold balanced brackets, as Wikipedia's do),
// with no space inside. Answers the address and the index after the ")", or null.
function markdownTarget(text, from) {
  let depth = 1;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (/\s/.test(ch)) return null;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return { url: text.slice(from, i), end: i + 1 };
    }
  }
  return null; // an unclosed bracket
}

export function parseLinks(input) {
  const text = typeof input === 'string' ? input : String(input ?? '');
  const parts = [];
  let plain = '';
  let last = 0;
  const flush = upTo => { plain += text.slice(last, upTo); last = upTo; };
  const push = part => { if (plain) parts.push({ text: plain }); plain = ''; parts.push(part); };
  FINDER.lastIndex = 0;
  let match;
  while ((match = FINDER.exec(text))) {
    if (match[1] !== undefined) {
      const target = markdownTarget(text, match.index + match[0].length);
      if (target && validUrl(target.url) && match[1].trim()) {
        flush(match.index);
        push({ link: true, label: match[1], url: target.url, bare: false });
        last = target.end;
        FINDER.lastIndex = target.end;
      } else FINDER.lastIndex = match.index + 1; // not a link: look again from the next character (a bare address may follow)
      continue;
    }
    const url = trimBare(match[0]);
    if (!validUrl(url)) { FINDER.lastIndex = match.index + 1; continue; }
    flush(match.index);
    push({ link: true, label: url, url, bare: true });
    last = match.index + url.length;
    FINDER.lastIndex = last;
  }
  flush(text.length);
  if (plain || !parts.length) parts.push({ text: plain });
  return parts;
}

export const hasLinks = parts => parts.some(part => part.link);

// What the page shows for a link: the label of a markdown link as typed; a bare address without its scheme and cut to one short line with an ellipsis.
export function linkLabel(part) {
  if (!part.bare) return part.label;
  const shown = part.url.replace(/^https?:\/\//i, '');
  return shown.length > BARE_LIMIT ? `${shown.slice(0, BARE_LIMIT - 1)}…` : shown;
}

// The HTML of a topic's text for the library's `markdown` option, which it sets as the element's HTML. The links are built as elements, so the label
// and the address are escaped by the serializer; text without a link is escaped as before.
export function topicHtml(text, doc = (typeof document !== 'undefined' ? document : null)) {
  const parts = parseLinks(text);
  if (!doc || !hasLinks(parts)) return escapeHtml(text);
  const holder = doc.createElement('div');
  for (const part of parts) {
    if (!part.link) { holder.append(doc.createTextNode(part.text)); continue; }
    const anchor = doc.createElement('a');
    anchor.className = 'mm-link';
    anchor.href = part.url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.title = part.url;
    anchor.setAttribute('tabindex', '-1'); // the keys of the map keep their meaning; the link is for the pointer
    anchor.textContent = linkLabel(part);
    holder.append(anchor);
  }
  return holder.innerHTML;
}

// A link of a clicked element (the view's click handler and the touch gestures), or null.
export const linkOf = el => (el && el.closest ? el.closest('a.mm-link') : null);
