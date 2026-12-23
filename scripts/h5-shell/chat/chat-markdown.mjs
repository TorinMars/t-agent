// Markdown of an answer and of a plan, drawn as the page's other documents are (Design.jsx): the shipped marked and the highlighter of
// markdown-view-entry.js, loaded the first time they are needed. The text is shown, not trusted: raw HTML is text, only http(s) links are live and no
// picture is fetched.
import { useEffect, useState } from 'react';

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

export function renderChatMarkdown(source, highlight, copyLabel) {
  const marked = new window.marked.Marked({
    renderer: {
      html({ text }) { return escapeHtml(text); },
      link({ href, tokens }) {
        const inner = this.parser.parseInline(tokens);
        return HTTP.test(href || '') ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : inner;
      },
      image({ href, text }) {
        const label = escapeHtml(text || href || '');
        return HTTP.test(href || '') ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
      },
      code({ text, lang }) {
        const language = String(lang || '').trim().split(/\s+/)[0];
        const painted = highlight ? highlight(text, language) : null;
        return `<div class="h5-chat-code"><div class="h5-chat-code-head"><span>${escapeHtml(language)}</span><button type="button" class="h5-chat-copy">${escapeHtml(copyLabel)}</button></div><pre><code>${painted === null || painted === undefined ? escapeHtml(text) : painted}</code></pre></div>`;
      },
    },
  });
  return marked.parse(String(source), { gfm: true });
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
