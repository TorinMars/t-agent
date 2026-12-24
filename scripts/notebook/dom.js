// The few DOM helpers of the notebook view (plain DOM): elements, the page's icons and the output lines.
import { PATHS, DRAWN } from '../h5-shell/Icons.jsx';
import { parseLine, styleCss } from './sgr.mjs';

const SVG = 'http://www.w3.org/2000/svg';

export const tr = text => (typeof I18n !== 'undefined' ? I18n.t(text) : text);

export function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  return node;
}

// An icon of the page's set (scripts/h5-shell/Icons.jsx): a library path (filled, 1024 grid) or a self-drawn one (stroked, 24 grid).
export function icon(name, size = 14) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'nb-icon');
  const path = document.createElementNS(SVG, 'path');
  if (DRAWN[name]) {
    svg.setAttribute('viewBox', '0 0 24 24');
    path.setAttribute('d', DRAWN[name]);
    for (const [key, value] of [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.5'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) path.setAttribute(key, value);
  } else {
    svg.setAttribute('viewBox', '0 0 1024 1024');
    path.setAttribute('d', PATHS[name] || '');
    path.setAttribute('fill', 'currentColor');
  }
  svg.append(path);
  return svg;
}

// A button with a text; `label` is English and translated here.
export function textButton(className, label) {
  return el('button', className, { type: 'button', text: tr(label) });
}
// An icon-only button: its English label is its accessible name and its title.
export function iconButton(className, label, name, size = 14) {
  const node = el('button', className, { type: 'button' });
  node.append(icon(name, size));
  nameButton(node, label);
  return node;
}
export function nameButton(node, label) {
  node.setAttribute('aria-label', tr(label));
  node.title = tr(label);
}

// One output line as spans (textContent only).
export function lineNode(text, start) {
  const node = el('div', 'nb-line');
  const { runs, end } = parseLine(text, start);
  for (const run of runs) {
    const css = styleCss(run.style);
    if (!Object.keys(css).length) { node.append(document.createTextNode(run.text)); continue; }
    const span = document.createElement('span');
    Object.assign(span.style, css);
    span.textContent = run.text;
    node.append(span);
  }
  if (!runs.length) node.append(document.createTextNode('\u200b')); // an empty line keeps its height
  return { node, end };
}

export function saveFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el('a', '', { href: url, download: name });
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// The clipboard. A page on plain http has no navigator.clipboard: the old copy command is used then, and nothing can be read.
export async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return; }
  const area = el('textarea', '', { readonly: true });
  area.value = text;
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(area);
  area.select();
  const done = document.execCommand('copy');
  area.remove();
  if (!done) throw new Error('copy refused');
}
export const canReadClipboard = () => Boolean(navigator.clipboard && navigator.clipboard.readText);
