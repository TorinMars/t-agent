// Markdown of an answer and of a plan, drawn as the page's other documents are (Design.jsx): the shipped marked and the highlighter of
// markdown-view-entry.js, loaded the first time they are needed. The text is shown, not trusted: raw HTML is text, only http(s) links are live and no
// picture is fetched.
import { useEffect, useState } from 'react';
import { PARAMS, findAddresses } from '../../../lib/own-link.js';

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

export function renderChatMarkdown(source, highlight, copyLabel) {
  const marked = new window.marked.Marked({
    renderer: {
      html({ text }) { return escapeHtml(text); },
      link({ href, tokens, raw }) {
        // A bare address runs on into Chinese text or full-width punctuation for marked: a page link ends where the terminal ends it.
        if (HTTP.test(raw || '') && findAddresses(raw).some(({ url }) => url !== raw && PAGE_LINK.test(url))) {
          return splitAddresses(raw).map(part => (part.url ? anchor(part.url, escapeHtml(part.url)) : escapeHtml(part.text))).join('');
        }
        const inner = this.parser.parseInline(tokens);
        return HTTP.test(href || '') ? anchor(href, inner) : inner;
      },
      image({ href, text }) {
        const label = escapeHtml(text || href || '');
        return HTTP.test(href || '') ? anchor(href, label) : label;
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
