// The path of the selected topic ("The path of the selected topic" in docs/design/mind-maps.md): the row at the bottom left of the canvas. The rules that
// need no page are exported for test/mindmap-path.test.js; `createPathRow` draws them.
import { inlineText } from './markdown.mjs';

export const CUT = 24; // characters of one part
const SEPARATOR_UNITS = 3; // the chevron and its space

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null;
// Characters as the person sees them, so no surrogate pair or joined emoji is broken.
const characters = text => (segmenter ? Array.from(segmenter.segment(text), item => item.segment) : Array.from(text));

// The first line of a topic's text, without Markdown marks.
export const firstLine = text => inlineText(String(text == null ? '' : text)).split('\n').map(line => line.trim()).find(Boolean) || '';

export function cut(text, limit = CUT) {
  const list = characters(text);
  return list.length > limit ? `${list.slice(0, limit - 1).join('').trimEnd()}\u2026` : text;
}

// How wide a text is, in widths of a Latin character: an East Asian character or an emoji takes about two.
export const units = text => characters(text).reduce((sum, c) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u.test(c) ? 2 : 1), 0);

// `nodes`: the topics from the root to the selected one.
export const pathParts = (nodes, untitled = 'Untitled') => nodes.map(node => {
  const full = firstLine(node.topic) || untitled;
  return { id: node.id, full, label: cut(full) };
});

// Which parts are drawn in `budget` units: all of them, or the first, "\u2026" for the middle ones and the last two. -> { head, hidden, tail }
export function collapse(parts, budget) {
  const width = parts.reduce((sum, part) => sum + units(part.label), 0) + SEPARATOR_UNITS * Math.max(0, parts.length - 1);
  if (parts.length < 4 || width <= budget) return { head: parts, hidden: [], tail: [] };
  return { head: parts.slice(0, 1), hidden: parts.slice(1, -2), tail: parts.slice(-2) };
}

const UNIT_PX = 6.6; // a Latin character at the row's 12px
const KEPT = 10; // units of a part that stay when the row is too narrow: a short name is never cut to make room for a long one

// `el`: the view's element maker. `pick(id)` selects a topic; `menu(anchor, parts)` offers the hidden ones.
export function createPathRow({ el, tr, pick, menu }) {
  const node = el('nav', { class: 'mm-path', translate: 'no', hidden: true });
  let drawn = '';
  const button = (part, props) => el('button', { type: 'button', class: 'mm-path-part', onPointerdown: e => e.preventDefault(), ...props }, el('span', { text: part }));
  function update(nodes, width) {
    if (!nodes || nodes.length < 2) { node.hidden = true; node.replaceChildren(); drawn = ''; return; }
    const parts = pathParts(nodes, tr('Untitled'));
    const wide = matchMedia('(min-width: 600px)').matches;
    const { head, hidden, tail } = collapse(parts, Math.floor((wide ? width * 0.6 : width - 16) / UNIT_PX));
    node.style.maxWidth = wide ? '60%' : 'calc(100% - 16px)';
    const whole = `${tr('Path')}: ${parts.map(part => part.full).join(' \u203a ')}`;
    const shown = [...head, ...(hidden.length ? [null] : []), ...tail];
    const signature = JSON.stringify([whole, shown.map(part => part && part.id), hidden.map(part => part.id)]);
    node.hidden = false;
    if (signature === drawn) return;
    drawn = signature;
    node.title = whole;
    node.setAttribute('aria-label', whole);
    const last = parts[parts.length - 1];
    node.replaceChildren(...shown.flatMap((part, index) => {
      let item;
      if (!part) item = button('\u2026', { class: 'mm-path-part mm-path-more', 'aria-label': tr('Show the hidden topics'), 'aria-haspopup': 'menu', onClick: () => menu(item, hidden) });
      else if (part === last) item = el('span', { class: 'mm-path-part mm-path-current', 'aria-current': 'location' }, el('span', { text: part.label }));
      else item = button(part.label, { 'data-id': part.id, onClick: () => pick(part.id) });
      if (part) item.style.minWidth = `${Math.min(units(part.label), KEPT) * UNIT_PX + 8}px`;
      return index ? [el('span', { class: 'mm-path-sep', 'aria-hidden': 'true', text: '\u203a' }), item] : [item];
    }));
  }
  return { node, update };
}
