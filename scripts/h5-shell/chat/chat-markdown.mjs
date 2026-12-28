// Markdown of an answer and of a plan, drawn as the page's other documents are (Design.jsx): the shipped marked and the highlighter of
// markdown-view-entry.js, loaded the first time they are needed. The text is shown, not trusted: raw HTML is text, only http(s) links are live and no
// picture is fetched here: a picture or file an answer references becomes an empty placeholder that ChatFiles.jsx fills ("Files in an answer" in
// docs/design/claude-chat-page.md).
import { useEffect, useState } from 'react';
import { PARAMS, findAddresses } from '../../../lib/own-link.js';
import { fileTarget } from './chat-files.mjs';

const MARKED_SRC = '/vendor/marked/marked-15.0.12.min.js'; // keep in step with scripts/vendor-libs.json
let ready = null;
let loading = null;

function loadScript(path) {
  return new Promise((resolve, reject) => {
    const node = document.createElement('script');
    node.src = typeof window.TAAsset === 'function' ? window.TAAsset(path) : path;
    node.onload = resolve;
    node.onerror = () => { node.remove(); reject(new Error(`Could not load ${path}`)); };
    document.head.append(node);
  });
}

function load() {
  if (!loading) {
    loading = Promise.all([window.marked ? null : loadScript(MARKED_SRC), import('../../markdown-view-entry.js')])
      .then(([, view]) => { ready = view.highlight; return ready; });
    loading.catch(() => { loading = null; });
  }
  return loading;
}

// Asked for ahead of the first draw, so that an answer does not show as its source first. Resolves also when it cannot be loaded.
export const preloadMarkdown = () => load().then(() => {}, () => {});

const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const HTTP = /^https?:\/\//i;
// An address shaped like a link to a T-Agent page (whether it is one of ours is decided at the click, by h5.js).
const PAGE_LINK = new RegExp(`^https?://[^/?#]+/(?:h5/?|open/?)?\\?(?:[^#]*&)?(?:${[...Object.values(PARAMS).map(names => names[0]), 'to'].join('|')})=`, 'i');

// A plain text cut around its addresses: [{ text }, { url }, ...]. An address ends where findAddresses ends it (Chinese text and full-width
// punctuation are not part of it). `pagesOnly`: only the page links are cut out.
export function splitAddresses(text, { pagesOnly = false } = {}) {
  const parts = [];
  let end = 0;
  for (const { index, url } of findAddresses(text)) {
    if (pagesOnly && !PAGE_LINK.test(url)) continue;
    if (index > end) parts.push({ text: text.slice(end, index) });
    parts.push({ url });
    end = index + url.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}

// Inline code longer than this gets a line of its own on a narrow screen, which scrolls sideways, instead of wrapping raggedly (chat-rows.jsx). The
// comma or full stop after it is wrapped too, so that it can be left out there rather than start the next line alone.
export const LONG_CODE = 36;
const AFTER_LONG = /(<code class="h5-chat-long">[^<]*<\/code>)([\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f,;.:!?])/g;

const anchor = (href, inner) => `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;

// The placeholder of a referenced file. Everything from the answer's text is escaped.
const ref = data => `<span class="h5-chat-ref" ${Object.entries(data).map(([name, value]) => `data-${name}="${escapeHtml(value)}"`).join(' ')}></span>`;
const REF = /<span class="h5-chat-ref" [^>]*><\/span>/g;
const plain = text => String(text || '').replace(/[`*]/g, '').trim();
// What a Markdown image or link shows as a file: its target, else null. A web address is a file here only when it is a picture; other web links
// stay links.
function fileOf(href, cwd, image) {
  const target = fileTarget(href, cwd);
  return target && (!target.web || image || target.kind === 'image') ? target : null;
}
// The placeholder of a thumbnail or a chip.
function fileRef(target, href, label) {
  const words = plain(label);
  const caption = words === href || (!target.web && words === target.path) ? '' : words;
  if (target.web) return ref({ type: 'web', src: target.url, name: target.host, caption });
  if (target.kind === 'image') return ref({ type: 'picture', src: target.path, name: target.name, caption });
  return ref({ type: 'file', src: target.path, name: caption || target.name, kind: target.kind, ...(target.line ? { line: target.line } : {}) });
}
// A file link inside a sentence: a link that opens the file when it is tapped (chat-rows.jsx), with no request before that. No `href`: it is not an
// address of the page.
const fileLink = (target, inner) => `<a class="h5-chat-filelink" role="link" tabindex="0" data-file="${escapeHtml(target.path)}"${target.line ? ` data-line="${target.line}"` : ''} title="${escapeHtml(target.path)}">${inner}</a>`;

const WRAPPERS = new Set(['strong', 'em', 'del']);
// The file links of a block that holds nothing but file links and pictures (they are drawn as files), else null.
function aloneLinks(tokens, cwd) {
  const links = [];
  let files = 0;
  for (const token of tokens) {
    if (token.type === 'br' || (token.type === 'text' && !token.text.trim())) continue;
    if (token.type === 'image' && fileOf(token.href, cwd, true)) files += 1;
    else if (token.type === 'link' && token.tokens.some(child => child.type === 'image')) {
      if (!aloneLinks(token.tokens, cwd)) return null;
      files += 1;
    } else if (token.type === 'link' && String(token.raw).startsWith('[') && fileOf(token.href, cwd, false)) { links.push(token); files += 1; }
    else if (WRAPPERS.has(token.type)) {
      const inner = aloneLinks(token.tokens, cwd);
      if (!inner) return null;
      links.push(...inner);
      files += 1;
    } else return null;
  }
  return files ? links : null;
}

export function renderChatMarkdown(source, highlight, copyLabel, cwd = '') {
  const marked = new window.marked.Marked({
    // A block is a paragraph, or the text of a list item.
    walkTokens(token) {
      if ((token.type !== 'paragraph' && token.type !== 'text') || !token.tokens) return;
      for (const link of aloneLinks(token.tokens, cwd) || []) link.alone = true;
    },
    renderer: {
      // A paragraph of files only is a row of them that wraps.
      paragraph({ tokens }) {
        const inner = this.parser.parseInline(tokens);
        const rest = inner.replace(REF, '');
        if (rest !== inner && !rest.replace(/<br\s*\/?>|\s/g, '')) return `<div class="h5-chat-files">${inner.replace(/<br\s*\/?>/g, '')}</div>\n`;
        return `<p>${inner}</p>\n`;
      },
      html({ text }) { return escapeHtml(text); },
      link({ href, tokens, raw, text, alone }) {
        // A bare address runs on into Chinese text or full-width punctuation for marked: a page link ends where the terminal ends it.
        if (HTTP.test(raw || '') && findAddresses(raw).some(({ url }) => url !== raw && PAGE_LINK.test(url))) {
          return splitAddresses(raw).map(part => (part.url ? anchor(part.url, escapeHtml(part.url)) : escapeHtml(part.text))).join('');
        }
        const inner = this.parser.parseInline(tokens);
        // A picture inside a link keeps its own placeholder; the address follows it.
        if (tokens.some(token => token.type === 'image')) return HTTP.test(href || '') ? `${inner} ${anchor(href, escapeHtml(href))}` : inner;
        const file = String(raw).startsWith('[') ? fileOf(href, cwd, false) : null;
        if (file && alone) return fileRef(file, href, text);
        if (file && !file.web) return fileLink(file, inner);
        return HTTP.test(href || '') ? anchor(href, inner) : inner;
      },
      image({ href, text }) {
        const file = fileOf(href, cwd, true);
        return file ? fileRef(file, href, text) : escapeHtml(text || href || '');
      },
      codespan({ text }) { return text.length > LONG_CODE ? `<code class="h5-chat-long">${escapeHtml(text)}</code>` : false; },
      code({ text, lang }) {
        const language = String(lang || '').trim().split(/\s+/)[0];
        const painted = highlight ? highlight(text, language) : null;
        return `<div class="h5-chat-code"><div class="h5-chat-code-head"><span>${escapeHtml(language)}</span><button type="button" class="h5-chat-copy">${escapeHtml(copyLabel)}</button></div><pre><code>${painted === null || painted === undefined ? escapeHtml(text) : painted}</code></pre></div>`;
      },
    },
  });
  return marked.parse(String(source), { gfm: true }).replace(AFTER_LONG, '$1<span class="h5-chat-after">$2</span>');
}

// The highlighter once it is there: null until then (the text shows as it is).
export function useMarkdown() {
  const [highlight, setHighlight] = useState(() => ready);
  useEffect(() => {
    if (highlight) return undefined;
    let live = true;
    load().then(done => { if (live) setHighlight(() => done); }, () => { /* plain text stays */ });
    return () => { live = false; };
  }, [highlight]);
  return highlight;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    const field = document.createElement('textarea');
    field.value = text;
    field.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(field);
    field.select();
    const done = document.execCommand('copy');
    field.remove();
    return done;
  } catch { return false; }
}
