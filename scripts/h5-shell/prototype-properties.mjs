// The pure parts of the properties panel (PrototypeProperties.jsx; "The properties panel" in docs/design/prototype-editing.md): numbers and their units,
// colours, how a size is chosen, the alignment grid, shadows, what several elements share, align and distribute, and what the screen reports of the
// selected elements. No React, no DOM.

// What the screen is asked to compute for each selected element (the names of CSSStyleDeclaration; lib/prototype-doc.js sends exactly these).
export const COMPUTED = ['color', 'backgroundColor', 'fontSize', 'fontWeight', 'fontFamily', 'lineHeight', 'letterSpacing', 'textAlign', 'textDecorationLine', 'padding', 'paddingTop', 'paddingRight',
  'paddingBottom', 'paddingLeft', 'margin', 'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius', 'borderWidth', 'borderStyle', 'borderColor',
  'boxShadow', 'opacity', 'overflow', 'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'left', 'top', 'position', 'display', 'flexDirection', 'flexWrap', 'gap', 'justifyContent',
  'alignItems', 'alignSelf'];
export const camel = property => property.replace(/-([a-z])/g, (all, letter) => letter.toUpperCase());

// ---- Numbers. A field holds a number with its unit; a bare number is px; anything else is kept as typed.
const NUMBER = /^\s*(-?(?:\d+|\d*\.\d+))\s*([a-z%]*)\s*$/i;
export function parseNumber(value) {
  const found = NUMBER.exec(String(value ?? ''));
  return found ? { n: Number(found[1]), unit: found[2].toLowerCase() } : null;
}
export function normalizeValue(text, unit = 'px') {
  const value = String(text ?? '').trim();
  const number = parseNumber(value);
  return number && !number.unit && number.n !== 0 ? `${number.n}${unit}` : value;
}
const rounded = n => Math.round(n * 100) / 100;
// `value` moved by `delta`, in its own unit; a value that is no number starts from `fallback`. `min`: the least.
export function stepValue(value, delta, { fallback = '', min = -10000, unit = 'px' } = {}) {
  const number = parseNumber(value) || parseNumber(fallback) || { n: 0, unit };
  const next = rounded(Math.min(10000, Math.max(min, number.n + delta)));
  return `${next}${number.unit || (unit && next !== 0 ? unit : '')}`;
}

// ---- Colours. Read: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), transparent (named colours come through the computed value). Written: #rrggbb when
// opaque, else rgba().
export function parseColor(value) {
  const text = String(value || '').trim().toLowerCase();
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,8})$/.exec(text);
  if (hex && [3, 4, 6, 8].includes(hex[1].length)) {
    const full = hex[1].length < 6 ? [...hex[1]].map(c => c + c).join('') : hex[1];
    const [r, g, b, a = 255] = full.match(/../g).map(pair => parseInt(pair, 16));
    return { r, g, b, a: rounded(a / 255) };
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(text);
  if (!rgb) return null;
  const alpha = rgb[4] === undefined ? 1 : rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : Number(rgb[4]);
  const channel = part => Math.min(255, Math.round(Number(part)));
  return { r: channel(rgb[1]), g: channel(rgb[2]), b: channel(rgb[3]), a: Math.min(1, Math.max(0, alpha)) };
}
export const hexOf = color => (color ? `#${[color.r, color.g, color.b].map(n => n.toString(16).padStart(2, '0')).join('')}` : '#000000');
export const formatColor = color => (color.a >= 1 ? hexOf(color) : `rgba(${color.r}, ${color.g}, ${color.b}, ${rounded(color.a)})`);
export const percentOf = color => (color ? Math.round(color.a * 100) : 100);
export const withOpacity = (value, percent) => formatColor({ ...(parseColor(value) || { r: 0, g: 0, b: 0 }), a: Math.min(100, Math.max(0, percent)) / 100 });

// ---- Width and height, each Auto, Fill or Fixed. `flow`: the direction of a flex parent ('row' or 'column'), '' outside one. Along its main axis an element
// fills with `flex: 1 1 0` and no size of its own.
const AXIS = { width: 'row', height: 'column' };
const FILL_FLEX = /^1 1 0(px|%)?$/;
export function sizeMode(style, axis, flow = '') {
  if (flow === AXIS[axis] && FILL_FLEX.test(style.flex || '')) return 'fill';
  if (style[axis] === '100%') return 'fill';
  return style[axis] && style[axis] !== 'auto' ? 'fixed' : 'auto';
}
export function sizeStyles(mode, axis, flow = '', { style = {}, computed = '' } = {}) {
  const main = flow === AXIS[axis];
  const own = main && FILL_FLEX.test(style.flex || '') ? { flex: '' } : {};
  if (mode === 'fill') return main ? { [axis]: '', flex: '1 1 0' } : { [axis]: '100%' };
  if (mode === 'auto') return { [axis]: '', ...own };
  const number = parseNumber(computed);
  return { [axis]: number ? `${Math.round(number.n)}px` : '100px', ...own };
}

// ---- The 3 x 3 alignment grid: a cell { x, y } (0..2) is `justify-content` along the direction and `align-items` across it.
const PLACES = ['flex-start', 'center', 'flex-end'];
const SAME = { 'flex-start': 0, start: 0, left: 0, normal: 0, center: 1, 'flex-end': 2, end: 2, right: 2, stretch: 0 };
export function gridStyles(direction, { x, y }, between = false) {
  const column = direction.startsWith('column');
  return { 'justify-content': between ? 'space-between' : PLACES[column ? y : x], 'align-items': PLACES[column ? x : y] };
}
// The cell the two properties say; with "space between" the main axis has no cell (its place is 0 and `between` is true).
export function gridCell(direction, justify, align) {
  const column = direction.startsWith('column');
  const between = justify === 'space-between';
  const main = between ? 0 : SAME[justify || 'normal'] ?? 0;
  const cross = SAME[align || 'normal'] ?? 0;
  return { x: column ? cross : main, y: column ? main : cross, between };
}

// ---- Shadows: None, the elevations of the theme (`shadows`, MUI's theme.shadows), or the person's own.
export const ELEVATIONS = [1, 2, 4, 8, 16, 24];
const squeezed = value => String(value || '').replace(/\s+/g, '').toLowerCase();
export function elevationOf(value, shadows) {
  if (!value || value === 'none') return 'none';
  const found = ELEVATIONS.find(level => squeezed(shadows[level]) === squeezed(value));
  return found ? String(found) : 'custom';
}

// ---- Several elements: the value they all have, else MIXED.
export const MIXED = Symbol('mixed');
export const shared = values => (values.every(value => value === values[0]) ? values[0] ?? '' : MIXED);
// A computed shorthand of four sides that differ ("1px 2px", two colours) has no one value.
export const sidesDiffer = (value, pattern) => (String(value || '').match(pattern) || []).length > 1;

// ---- Align and distribute freely placed elements. `items`: [{ eid, rect: { x, y, width, height }, left, top }] as the screen reports them. Returns
// { eid: { left } or { top } } for those that move.
export function alignStyles(items, to) {
  if (items.length < 2) return {};
  const [key, size, place] = ['left', 'center', 'right'].includes(to) ? ['x', 'width', 'left'] : ['y', 'height', 'top'];
  const from = Math.min(...items.map(item => item.rect[key]));
  const end = Math.max(...items.map(item => item.rect[key] + item.rect[size]));
  const out = {};
  for (const item of items) {
    const wanted = to === 'left' || to === 'top' ? from : to === 'right' || to === 'bottom' ? end - item.rect[size] : (from + end - item.rect[size]) / 2;
    const next = Math.round(item[place] + wanted - item.rect[key]);
    if (next !== Math.round(item[place])) out[item.eid] = { [place]: `${next}px` };
  }
  return out;
}
// Equal gaps between neighbours; the first and the last stay.
export function distributeStyles(items, direction) {
  if (items.length < 3) return {};
  const [key, size, place] = direction === 'horizontal' ? ['x', 'width', 'left'] : ['y', 'height', 'top'];
  const sorted = [...items].sort((a, b) => a.rect[key] - b.rect[key]);
  const last = sorted[sorted.length - 1];
  const gap = (last.rect[key] + last.rect[size] - sorted[0].rect[key] - sorted.reduce((sum, item) => sum + item.rect[size], 0)) / (sorted.length - 1);
  const out = {};
  let at = sorted[0].rect[key];
  for (const item of sorted) {
    const next = Math.round(item[place] + at - item.rect[key]);
    if (next !== Math.round(item[place])) out[item.eid] = { [place]: `${next}px` };
    at += item.rect[size] + gap;
  }
  return out;
}

// ---- What the screen says of the selected elements (`tagent-proto-edit-selected`). It is untrusted: only the known names, strings of a bounded length,
// finite numbers held to a range, at most ALL_LIMIT elements.
export const ALL_LIMIT = 200;
const VALUE_CHARS = 300;
const bounded = value => (typeof value === 'number' && Number.isFinite(value) ? Math.max(-20000, Math.min(20000, value)) : 0);
function computedOf(values) {
  const out = {};
  if (values && typeof values === 'object') for (const name of COMPUTED) if (Object.hasOwn(values, name) && typeof values[name] === 'string') out[name] = values[name].slice(0, VALUE_CHARS);
  return out;
}
export function readSelection(data) {
  const all = new Map();
  for (const item of Array.isArray(data.all) ? data.all.slice(0, ALL_LIMIT) : []) {
    if (!item || !Number.isSafeInteger(item.eid) || item.eid <= 0) continue;
    const rect = Array.isArray(item.rect) ? item.rect : [];
    all.set(item.eid, {
      computed: computedOf(item.computed), container: item.container === true, flow: item.flow === 'row' || item.flow === 'column' ? item.flow : '',
      rect: { x: bounded(rect[0]), y: bounded(rect[1]), width: Math.max(0, bounded(rect[2])), height: Math.max(0, bounded(rect[3])) }, left: bounded(item.left), top: bounded(item.top),
    });
  }
  return { computed: computedOf(data.computed), all };
}
