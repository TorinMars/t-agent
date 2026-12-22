// What the drawn blocks of a note get after their Markdown is in the page ("Markdown notes" in docs/design/mind-maps.md): a table scrolls inside its block,
// a code block gets syntax colours, its language and a Copy button, and a `mermaid` block is drawn as a diagram. Everything is loaded from the page's own
// files and only when a note has such a block. No block of a note runs anything or asks for anything outside the page.
import { mermaidProblem, mermaidSource } from './note-edit.mjs';

const HIGHLIGHT_SRC = '/js/markdown-view.js'; // the page's own build of highlight.js (the share page's Markdown view): window.MarkdownView.highlight
const MERMAID_SRC = '/vendor/mermaid/mermaid-12.1.0.min.js'; // keep the version in step with scripts/vendor-libs.json
const DRAW_MS = 6000;
const SVG_CACHE = 20;

const loads = new Map();
function loadScript(src, ready) {
  if (ready()) return Promise.resolve();
  if (!loads.has(src)) {
    const done = new Promise((resolve, reject) => {
      const node = document.createElement('script');
      node.src = typeof window.TAAsset === 'function' ? window.TAAsset(src) : src;
      node.onload = () => (ready() ? resolve() : reject(new Error(`Could not start ${src}`)));
      node.onerror = () => reject(new Error(`Could not load ${src}`));
      document.head.append(node);
    });
    done.catch(() => loads.delete(src)); // tried again next time
    loads.set(src, done);
  }
  return loads.get(src);
}

function colour(code, language) {
  loadScript(HIGHLIGHT_SRC, () => Boolean(window.MarkdownView && window.MarkdownView.highlight)).then(() => {
    if (!code.isConnected) return;
    // highlight.js output: escaped text and <span class> tags.
    const html = window.MarkdownView.highlight(code.textContent, language.toLowerCase());
    if (html !== null) code.innerHTML = html;
  }).catch(() => { /* the code stays without colours */ });
}

// The drawing Mermaid made, taken apart in an inert document: no element or attribute that could load, link or run stays.
function cleanSvg(text) {
  const inert = new DOMParser().parseFromString(text, 'text/html');
  const svg = inert.querySelector('svg');
  if (!svg) throw new Error('No drawing');
  for (const node of svg.querySelectorAll('script, img, image, iframe, object, embed, video, audio, source, link, base, meta')) node.remove();
  for (const link of svg.querySelectorAll('a')) {
    const group = inert.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.append(...link.childNodes);
    link.replaceWith(group);
  }
  const outside = /url\(\s*(?!['"]?#)[^)]*\)/gi;
  for (const style of svg.querySelectorAll('style')) style.textContent = style.textContent.replace(/@import[^;]*;?/gi, '').replace(outside, 'none');
  for (const node of [svg, ...svg.querySelectorAll('*')]) {
    for (const { name, value } of [...node.attributes]) {
      const lower = name.toLowerCase();
      if (lower.startsWith('on') || ((lower === 'href' || lower === 'xlink:href' || lower === 'src') && !value.startsWith('#'))) node.removeAttribute(name);
      else if (outside.test(value)) node.setAttribute(name, value.replace(outside, 'none'));
      outside.lastIndex = 0;
    }
  }
  return document.importNode(svg, true);
}

const drawn = new Map(); // source -> the cleaned drawing
let queue = Promise.resolve();
let count = 0;
function draw(source) {
  if (drawn.has(source)) return Promise.resolve(drawn.get(source).cloneNode(true));
  const run = async () => {
    await loadScript(MERMAID_SRC, () => Boolean(window.mermaid));
    // The same settings as the design document sheet (scripts/h5-shell/Design.jsx); the library keeps one set for the page.
    window.mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' });
    count += 1;
    const id = `mm-mermaid-${count}`;
    const holder = document.createElement('div');
    holder.setAttribute('translate', 'no');
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;visibility:hidden';
    document.body.append(holder);
    let timer = 0;
    try {
      const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Too slow')), DRAW_MS); });
      const { svg } = await Promise.race([window.mermaid.render(id, mermaidSource(source), holder), late]);
      const clean = cleanSvg(svg);
      drawn.set(source, clean);
      if (drawn.size > SVG_CACHE) drawn.delete(drawn.keys().next().value);
      return clean.cloneNode(true);
    } finally {
      clearTimeout(timer);
      holder.remove();
      const left = document.getElementById(`d${id}`); // what a failed drawing leaves behind
      if (left) left.remove();
    }
  };
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}

function diagram(pre, source, tr) {
  const box = document.createElement('div');
  box.className = 'mm-mermaid';
  pre.replaceWith(box);
  box.append(pre);
  const fail = message => {
    const line = document.createElement('p');
    line.className = 'mm-mermaid-error';
    line.textContent = tr(message);
    box.classList.add('mm-mermaid-failed');
    box.prepend(line);
  };
  const problem = mermaidProblem(source);
  if (problem) { fail(problem); return; }
  draw(source).then(svg => {
    if (!box.isConnected) return;
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', tr('Diagram'));
    box.replaceChildren(svg);
  }).catch(() => { if (box.isConnected) fail('This diagram could not be drawn'); });
}

// `tr`: the page's text function; `copyButton(source)`: a button that copies it.
export function enhance(view, { tr, copyButton }) {
  for (const box of view.querySelectorAll('.mm-task')) box.setAttribute('aria-label', tr('Task'));
  for (const table of view.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'mm-table';
    table.replaceWith(wrap);
    wrap.append(table);
  }
  for (const code of view.querySelectorAll('pre > code')) {
    const pre = code.parentElement;
    const found = [...code.classList].find(name => name.startsWith('language-'));
    const language = found ? found.slice(9) : '';
    const source = code.textContent.replace(/\n$/, '');
    if (language.toLowerCase() === 'mermaid') { diagram(pre, source, tr); continue; }
    const wrap = document.createElement('div');
    wrap.className = 'mm-code-block';
    pre.replaceWith(wrap);
    if (language) {
      const label = document.createElement('span');
      label.className = 'mm-code-lang';
      label.textContent = language;
      wrap.append(label);
      wrap.classList.add('mm-code-labelled');
    }
    wrap.append(copyButton(source), pre);
    if (language) colour(code, language);
  }
}
