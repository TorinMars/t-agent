// The note of a topic is Markdown text ("Markdown notes" in docs/design/mind-maps.md). It is stored as the topic's `note` string, exactly as typed; a note
// written before this was plain text, and plain text is Markdown too. Here: the short plain-text form for the tooltip, the safe renderer of the preview, and
// the loader of the Markdown library.
//   noteExcerpt(note, max)  -> the first `max` characters as one block of plain text (the marks of headings, lists, quotes and emphasis taken off)
//   noteRenderer(Marked)    -> { parse(source) -> HTML, lex(source) -> tokens, renderToken(token) -> HTML } built with the library's `Marked` class, with the safety rules below
//   taskStates(renderer, source) -> the task boxes of the source in the order they are drawn (true: ticked)
//   splitNote / joinNote / noteText -> the note as blocks (the Markdown lexer's top-level pieces) and back, byte for byte
//   loadMarked()            -> Promise of the library's `Marked` class, loaded from the page's own files the first time
import { escapeHtml } from './doc.mjs';
import { inlineText } from './markdown.mjs';

export const NOTE_EXCERPT = 200;
const MARKED_SRC = '/vendor/marked/marked-15.0.12.min.js'; // keep the version in step with scripts/vendor-libs.json
const SAFE_LINK = /^(https?:|mailto:)/i;

// The marks of one line of Markdown that mean nothing in a tooltip: heading hashes, quote signs, list bullets and the box of a task.
function plainLine(line) {
  let text = line.trim();
  if (/^(`{3,}|~{3,})/.test(text) || /^([-*_])(\s*\1){2,}$/.test(text)) return '';
  text = text.replace(/^#{1,6}\s+/, '').replace(/^(>\s?)+/, '').replace(/^([-*+]|\d{1,9}[.)])\s+/, '');
  text = text.replace(/^\[( |x|X)\]\s+/, (all, mark) => (mark === ' ' ? '☐ ' : '☑ '));
  return inlineText(text).trim();
}

// The first `max` characters (code points) of a note as plain text, lines joined by line breaks, and an ellipsis when there is more.
export function noteExcerpt(note, max = NOTE_EXCERPT) {
  if (typeof note !== 'string' || !note) return '';
  const reach = max * 4 + 200; // a longer text is cut early: the work stays small for a 20,000 character note
  let cut = note.length > reach;
  const lines = [];
  let size = 0;
  for (const line of note.slice(0, reach).split(/\r\n|\r|\n/)) {
    const text = plainLine(line);
    if (!text) continue;
    lines.push(text);
    size += [...text].length + 1;
    if (size > max + 1) break;
  }
  const chars = [...lines.join('\n')];
  if (chars.length > max) cut = true;
  return cut ? `${chars.slice(0, max).join('').trimEnd()}\u2026` : chars.join('');
}

// The preview shows the note, it does not trust it: raw HTML is shown as text, only web and mail links are live (a link opens in a new tab with `noopener`), and a
// picture is never loaded (its alternative text is shown), so a note can neither run a script nor fetch anything. Line breaks of a plain-text note stay line breaks.
export function noteRenderer(Marked) {
  const marked = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html({ text }) { return escapeHtml(text); },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        if (!SAFE_LINK.test(href || '')) return `<span class="mm-note-link">${inner}</span>`;
        return `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ''} target="_blank" rel="noopener noreferrer">${inner}</a>`;
      },
      image({ href, text }) { return `<span class="mm-note-image">${escapeHtml(text || href || '')}</span>`; },
      // A task box can be ticked in the drawn note (note-panel.js); `toggleTask` of note-edit.mjs counts the boxes by this class.
      checkbox({ checked }) { return `<input class="mm-task" type="checkbox"${checked ? ' checked' : ''}> `; },
    },
  });
  return {
    parse: source => marked.parse(String(source == null ? '' : source), { async: false }),
    lex: source => marked.lexer(String(source)),
    renderToken: token => marked.parser([token]),
  };
}

export function taskStates(renderer, source) {
  return [...renderer.parse(source).matchAll(/<input class="mm-task" type="checkbox"( checked)?>/g)].map(match => Boolean(match[1]));
}

// ── The note as blocks ──
// The block editor shows a note as its top-level Markdown blocks (a paragraph, a heading, a whole list, a whole fenced code, a table, a quote, a rule, raw HTML shown
// as text), each drawn on its own; one block at a time is turned into its source. The text must come back exactly as it was: a block is `{ head, text, tail, token }`,
// `text` being the block's own source, `tail` the blank lines after it and `head` the blank lines before the first block, so joining them gives the note again.
// Line breaks are read as `\n`; a note that used `\r\n` all through gets them back on saving (`noteText`).
export const eolOf = source => {
  const text = String(source == null ? '' : source);
  const crlf = text.includes('\r\n') && !/\r(?!\n)|(?<!\r)\n/.test(text);
  return { text: text.replace(/\r\n?/g, '\n'), crlf };
};

const emptyBlock = (text = '') => ({ head: '', text, tail: '', token: null });

// `renderer` is the one of `noteRenderer`, or null when the library is not here (the note is then one block drawn as typed). Always at least one block.
export function splitNote(renderer, source) {
  const { text, crlf } = eolOf(source);
  const blocks = [];
  let head = '';
  let ok = true;
  if (renderer && text.trim()) {
    let tokens = [];
    try { tokens = renderer.lex(text); } catch { ok = false; }
    let at = 0;
    const add = (raw, token) => {
      const body = raw.replace(/\n+$/, '');
      const block = { head: '', text: body, tail: raw.slice(body.length), token };
      if (!body && !blocks.length) head += raw; // blank lines before the first block
      else if (!body) blocks[blocks.length - 1].tail += raw;
      else blocks.push(block);
    };
    for (const token of ok ? tokens : []) {
      const found = text.indexOf(token.raw, at);
      if (found < 0) { ok = false; break; }
      if (found > at) add(text.slice(at, found), null); // what the lexer keeps to itself (a link definition): a block of its own, drawn as source
      add(token.raw, token.type === 'space' ? null : token);
      at = found + token.raw.length;
    }
    if (ok && at < text.length) add(text.slice(at), null);
    if (ok && blocks.length) blocks[0].head = head;
  }
  if (!ok || !blocks.length) {
    const body = text.replace(/\n+$/, '');
    const lead = body.match(/^\n*/)[0];
    const one = { head: lead, text: body.slice(lead.length), tail: text.slice(body.length), token: null };
    return { blocks: [one], crlf };
  }
  return { blocks, crlf };
}

// The note's text (line breaks as `\n`) from its blocks: an empty block is left out, and the block before a following block always ends with a line break. A
// block started by the person (`apart`) also gets a blank line before it, so it does not run into the one above.
export function joinNote(blocks) {
  const used = blocks.filter(block => block.text);
  return used.map((block, i) => {
    const next = used[i + 1];
    let tail = next ? (block.tail || '\n\n') : block.tail;
    if (next && next.apart && !/\n[ \t]*\n/.test(tail)) tail = '\n\n';
    return (i === 0 ? block.head : '') + block.text + tail;
  }).join('');
}

// What is saved after an edit: no blank lines before or space after the text (as notes were always saved), the line breaks the note had.
export function noteText(blocks, crlf) {
  const text = joinNote(blocks).replace(/^\n+/, '').replace(/\s+$/, '');
  return crlf ? text.replace(/\n/g, '\r\n') : text;
}

// The HTML of one block. A block with no token (a link definition, a note the lexer could not take apart, no library) and one the renderer draws as nothing is
// drawn as its source: `source: true`.
export function renderBlock(renderer, block) {
  if (!block.text.trim()) return { html: '', source: false };
  if (renderer && block.token) {
    const html = renderer.renderToken(block.token);
    if (html.trim()) return { html, source: false };
  }
  return { html: '', source: true };
}

// The library is a vendor file of the page (public/vendor/marked), as the notebook and the design sheet use it: not part of this bundle, fetched by the hash the page
// knows (window.TAAsset) the first time a note is opened. A failed load is tried again next time.
let loading = null;
export function loadMarked() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No page'));
  if (window.marked && window.marked.Marked) return Promise.resolve(window.marked.Marked);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const node = document.createElement('script');
      node.src = typeof window.TAAsset === 'function' ? window.TAAsset(MARKED_SRC) : MARKED_SRC;
      node.onload = () => (window.marked && window.marked.Marked ? resolve(window.marked.Marked) : reject(new Error('The Markdown library did not start')));
      node.onerror = () => reject(new Error('Could not load the Markdown library'));
      document.head.append(node);
    });
    loading.catch(() => { loading = null; });
  }
  return loading;
}
