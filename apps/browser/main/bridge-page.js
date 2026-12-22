'use strict';
// Item 2.2: the scripts that run inside a page for the bridge commands (snapshot, query, finding a target, inspecting it). Each is plain source
// text; the host (bridge-host.js) runs it in an isolated world of the tab (webContents.executeJavaScriptInIsolatedWorld), so the page's own
// scripts can neither see nor change the refs, and a page cannot call into this code. Every answer is JSON data; a problem is
// { error: { code, message } } with the codes of the v1 wire (REF_NOT_FOUND, ELEMENT_NOT_FOUND, ELEMENT_NOT_INTERACTABLE, BAD_PARAMS).
// "Built: the bridge client (item 2.2)" in docs/design/browser-app-engine-connection.md. Item 2.3 added the input, picture and waiting helpers.

// The library, run inside the page. It keeps the refs of the last snapshot in a Map of its own world.
const LIB = function lib() {
  if (globalThis.__taBridge) return globalThis.__taBridge;
  const state = { refs: new Map(), ids: new WeakMap(), next: 1, last: [], prev: new Map() };
  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  const fail = (code, message) => ({ error: { code, message } });
  const clip = (text, max) => { const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim(); return value.length > max ? `${value.slice(0, max - 1)}\u2026` : value; };
  const visible = el => {
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  const nameOf = el => {
    const label = el.getAttribute('aria-label');
    if (label) return clip(label, 100);
    const by = el.getAttribute('aria-labelledby');
    if (by) { const text = by.split(/\s+/).map(id => { const node = document.getElementById(id); return node ? node.textContent : ''; }).join(' '); if (clip(text, 100)) return clip(text, 100); }
    if (el.labels && el.labels.length) return clip(el.labels[0].textContent, 100);
    const alt = el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder');
    if (alt) return clip(alt, 100);
    if (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type)) return clip(el.value, 100);
    return clip(el.innerText || el.textContent, 100);
  };
  const roleOf = el => {
    const role = el.getAttribute('role');
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(el.type))) return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio'].includes(el.type))) return 'textbox';
    if (tag === 'input') return el.type;
    return tag;
  };
  const describe = el => {
    const tag = el.tagName.toLowerCase();
    const box = el.getBoundingClientRect();
    const item = { tag, role: roleOf(el), name: nameOf(el) };
    if (tag === 'input') item.type = el.type;
    if ('value' in el && el.type !== 'password' && el.value) item.value = clip(el.value, 120);
    if (tag === 'a' && el.href) item.href = el.href;
    if (el.checked) item.checked = true;
    if (el.disabled) item.disabled = true;
    item.in_viewport = box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
    if (el === document.activeElement) item.focused = true;
    return item;
  };
  // A node that stays on the page keeps its ref from one snapshot to the next (snapshot --diff compares by ref).
  const refOf = el => {
    let ref = state.ids.get(el);
    const held = ref ? state.refs.get(ref) : null;
    if (!held || held.deref() !== el) { ref = `e${state.next++}`; state.ids.set(el, ref); state.refs.set(ref, new WeakRef(el)); }
    return ref;
  };
  const DIFF_FIELDS = ['tag', 'role', 'name', 'value', 'checked', 'disabled', 'href', 'focused'];
  const short = item => Object.fromEntries(DIFF_FIELDS.filter(key => item[key] !== undefined).map(key => [key, item[key]]));
  const secretOf = el => {
    const tag = el.tagName.toLowerCase();
    if (!['input', 'textarea', 'select'].includes(tag)) return false;
    return el.type === 'password' || /\b(cc-|one-time-code|current-password|new-password)/.test(el.autocomplete || '') || /(token|secret|session|passw|pwd|api[-_]?key|auth|signature|csrf|xsrf|cookie|ticket|code_verifier)/i.test(`${el.name || ''} ${el.id || ''}`);
  };
  const rootOf = selector => {
    if (!selector) return document.body || document.documentElement;
    try { return document.querySelector(selector); } catch { return null; }
  };
  function snapshot({ mode = 'outline', selector = null, filter = null, maxBytes = 200000, diff = false } = {}) {
    const root = rootOf(selector);
    if (!root) return fail('ELEMENT_NOT_FOUND', `Nothing matches ${selector}`);
    const out = { url: location.href, title: document.title, viewport: { w: innerWidth, h: innerHeight } };
    let truncated = false;
    if (mode === 'text') { const text = root.innerText || ''; truncated = text.length > maxBytes; return { ...out, text: text.slice(0, maxBytes), truncated }; }
    if (mode === 'html') { const html = root.outerHTML || ''; truncated = html.length > maxBytes; return { ...out, html: html.slice(0, maxBytes), truncated }; }
    for (const [ref, held] of state.refs) { const el = held.deref(); if (!el || !el.isConnected) state.refs.delete(ref); }
    const elements = [];
    for (const el of root.querySelectorAll(INTERACTIVE)) {
      if (!visible(el)) continue;
      if (filter === 'interactive' && el.disabled) continue;
      elements.push({ ref: refOf(el), ...describe(el) });
      if (elements.length >= 400) { truncated = true; break; }
    }
    // What was added, removed or changed since the last snapshot with the same selector and filter (at most 5 are kept).
    const key = `${selector || ''}|${filter || ''}`;
    const before = diff ? state.prev.get(key) : null;
    const now = new Map(elements.map(item => [item.ref, short(item)]));
    state.prev.delete(key);
    state.prev.set(key, now);
    if (state.prev.size > 5) state.prev.delete(state.prev.keys().next().value);
    state.last = elements.map(item => item.ref);
    if (!diff) return { ...out, elements, truncated };
    if (!before) return { ...out, elements, truncated, diff: { base: false } };
    const added = [];
    const changed = [];
    let same = 0;
    for (const item of elements) {
      const old = before.get(item.ref);
      if (!old) { added.push(item); continue; }
      const current = short(item);
      const was = {};
      for (const field of DIFF_FIELDS) if (old[field] !== current[field]) was[field] = old[field] === undefined ? null : old[field];
      if (Object.keys(was).length) changed.push({ ...item, was }); else same += 1;
    }
    const removed = [...before].filter(([ref]) => !now.has(ref)).map(([ref, item]) => ({ ref, ...item }));
    return { ...out, truncated, diff: { base: true, added, removed, changed, same } };
  }
  function query({ selector, all = false, limit = 20 } = {}) {
    let found;
    try { found = all ? [...document.querySelectorAll(selector)] : [document.querySelector(selector)].filter(Boolean); } catch { return fail('BAD_PARAMS', 'The selector is not valid'); }
    const elements = [];
    for (const el of found.slice(0, Math.max(1, limit))) {
      elements.push({ ref: refOf(el), ...describe(el), text: clip(el.innerText || el.textContent, 200) });
    }
    return { elements, total: found.length };
  }
  // A target of the wire: { ref } | { selector } | { text } | { x, y }.
  function find(target) {
    if (!target || typeof target !== 'object') return { fail: fail('BAD_PARAMS', 'A target is needed') };
    if (Number.isFinite(target.x) && Number.isFinite(target.y)) return { point: { x: target.x, y: target.y } };
    let el = null;
    if (typeof target.ref === 'string') {
      const held = state.refs.get(target.ref);
      el = held ? held.deref() : null;
      if (!el || !el.isConnected) return { fail: fail('REF_NOT_FOUND', `${target.ref} is not on the page any more: take a new snapshot`) };
    } else if (typeof target.selector === 'string') {
      try { el = document.querySelector(target.selector); } catch { return { fail: fail('BAD_PARAMS', 'The selector is not valid') }; }
    } else if (typeof target.text === 'string' && target.text) {
      const wanted = target.text.toLowerCase();
      el = [...document.querySelectorAll(`${INTERACTIVE},label,h1,h2,h3,p,span,li,td`)].find(node => visible(node) && clip(node.innerText || node.textContent, 200).toLowerCase().includes(wanted)) || null;
    } else return { fail: fail('BAD_PARAMS', 'A target is a ref, css:selector, text or x,y') };
    if (!el) return { fail: fail('ELEMENT_NOT_FOUND', 'Nothing matches the target') };
    return { el };
  }
  // The centre of the target in the viewport, after scrolling it into view, and a check that nothing covers it.
  function locate(target) {
    const found = find(target);
    if (found.fail) return found.fail;
    if (found.point) return { x: found.point.x, y: found.point.y };
    const el = found.el;
    if (el.disabled) return fail('ELEMENT_NOT_INTERACTABLE', 'The element is disabled');
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0 || !visible(el)) return fail('ELEMENT_NOT_INTERACTABLE', 'The element is hidden');
    const x = Math.round(box.left + box.width / 2);
    const y = Math.round(box.top + box.height / 2);
    const top = document.elementFromPoint(x, y);
    if (!top || !(top === el || el.contains(top) || top.contains(el))) return fail('ELEMENT_NOT_INTERACTABLE', 'Something covers the element');
    return { x, y, ...describe(el) };
  }
  // The description the risk classifier reads (lib/browser-shared/risk.js `seen`): what is at the target, without changing the page.
  function inspect({ target, fields } = {}) {
    // input.fill: the fields are what matters; any secret one makes the whole fill secret.
    if (fields) {
      const secret = fields.some(field => { const hit = find(field && field.target); return Boolean(hit.el) && secretOf(hit.el); });
      return { found: true, fields: fields.length, secret };
    }
    // No target: the element that has the focus (typing or a key press without a target).
    const found = target ? find(target) : { el: document.activeElement };
    if (found.fail) return { found: false };
    const el = found.el || document.elementFromPoint(found.point.x, found.point.y);
    if (!el || el === document.body) return { found: false };
    const tag = el.tagName.toLowerCase();
    const form = el.form || el.closest('form');
    const submitType = tag === 'button' ? (el.getAttribute('type') || 'submit') : tag === 'input' ? el.type : '';
    return {
      found: true, tag, role: roleOf(el), name: nameOf(el), context: form ? clip(form.getAttribute('aria-label') || form.id || '', 60) : '',
      href: tag === 'a' ? el.href : null, link_plain: tag === 'a', frame: tag === 'iframe' || tag === 'frame',
      secret: secretOf(el),
      editable: Boolean(el.isContentEditable), button_like: tag === 'button' || roleOf(el) === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(el.type)),
      is_submit: Boolean(form) && (submitType === 'submit'), download_attr: tag === 'a' && el.hasAttribute('download'),
      search_like: Boolean(form && (form.getAttribute('role') === 'search' || form.querySelector('input[type=search]'))),
    };
  }
  // Puts the focus on the target (for typing); optionally empties it.
  function focus({ target, clear = false } = {}) {
    if (target) {
      const found = find(target);
      if (found.fail) return found.fail;
      if (!found.el) return fail('BAD_PARAMS', 'Typing needs an element, not a point');
      found.el.scrollIntoView({ block: 'center' });
      found.el.focus();
    }
    const el = document.activeElement;
    if (!el || el === document.body) return fail('ELEMENT_NOT_INTERACTABLE', 'Nothing has the focus');
    if (clear) {
      if ('value' in el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); } else if (el.isContentEditable) el.textContent = '';
    }
    return { focused: describe(el) };
  }
  function select({ target, values } = {}) {
    const found = find(target);
    if (found.fail) return found.fail;
    const el = found.el;
    if (!el || el.tagName !== 'SELECT') return fail('ELEMENT_NOT_INTERACTABLE', 'The element is not a select');
    const wanted = new Set(values.map(String));
    let count = 0;
    for (const option of el.options) { option.selected = wanted.has(option.value) || wanted.has(option.text); if (option.selected) count += 1; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { selected: count };
  }
  // What is at a point of the viewport now (a click at x,y reports it); with `expect`, EXPECT_MISMATCH when its text does not hold it.
  function hit({ x, y, expect } = {}) {
    const el = document.elementFromPoint(x, y);
    if (!el) return fail('ELEMENT_NOT_FOUND', `Nothing is at ${x},${y}`);
    const flat = text => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    const hidden = secretOf(el);
    const own = hidden ? [] : [el.innerText == null ? el.textContent : el.innerText, el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('alt'), 'value' in el ? el.value : ''].map(flat).filter(Boolean);
    const control = el.closest('a[href],button,[role=button],[role=link],[role=menuitem],[role=tab],[role=option],label,summary');
    const outer = control && control !== el && !hidden ? [control.innerText == null ? control.textContent : control.innerText, control.getAttribute('aria-label')].map(flat).filter(Boolean) : [];
    const item = { ref: refOf(el), ...describe(el) };
    const text = (own[0] || '').slice(0, 200);
    if (expect !== undefined && ![...own, ...outer].some(value => value.toLowerCase().includes(flat(expect).toLowerCase()))) {
      return fail('EXPECT_MISMATCH', `The element at ${x},${y} is ${item.tag}${item.name ? ` ${JSON.stringify(flat(item.name).slice(0, 80))}` : ''}${text ? ` with the text ${JSON.stringify(text.slice(0, 120))}` : ' without text'}, not ${JSON.stringify(flat(expect).slice(0, 80))}; nothing was clicked`);
    }
    return { ref: item.ref, tag: item.tag, name: item.name, text };
  }
  // The element of an input command: found, visible, enabled and scrolled into view.
  function usable(target, { scroll = true } = {}) {
    const found = find(target);
    if (found.fail) return found;
    const el = found.el || document.elementFromPoint(found.point.x, found.point.y);
    if (!el) return { fail: fail('ELEMENT_NOT_FOUND', 'Nothing matches the target') };
    if (el.disabled || !visible(el)) return { fail: fail('ELEMENT_NOT_INTERACTABLE', 'Element is hidden or disabled') };
    if (scroll && !found.point) el.scrollIntoView({ block: 'center', inline: 'nearest' });
    return { el };
  }
  const brief = el => { const item = describe(el); return { ref: refOf(el), tag: item.tag, name: item.name }; };
  const fire = (el, ...types) => { for (const type of types) el.dispatchEvent(new Event(type, { bubbles: true })); };
  const valueSetter = el => Object.getOwnPropertyDescriptor(el.localName === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set;
  // A checkbox, a radio, a label of one, or an ARIA checkbox / switch / radio.
  const checkable = el => {
    const box = el.localName === 'label' && el.control ? el.control : el;
    if (box.localName === 'input' && ['checkbox', 'radio'].includes(box.type)) return box;
    return ['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio'].includes(box.getAttribute('role')) ? box : null;
  };
  const isChecked = box => (box.localName === 'input' ? box.checked : box.getAttribute('aria-checked') === 'true');
  function setChecked(el, on) {
    const box = checkable(el);
    if (!box) return fail('ELEMENT_NOT_INTERACTABLE', 'Not a checkbox or radio');
    if (isChecked(box) !== on) {
      if (!on && box.localName === 'input' && box.type === 'radio') { box.checked = false; fire(box, 'input', 'change'); } else el.click();
    }
    return isChecked(box) === on ? { checked: on } : fail('ELEMENT_NOT_INTERACTABLE', 'The page did not change it');
  }
  function setField(el, value) {
    const type = String(el.type || '').toLowerCase();
    if (el.localName === 'select') {
      const wanted = (Array.isArray(value) ? value : [value]).map(String);
      if (!el.multiple && wanted.length !== 1) return fail('BAD_PARAMS', 'This select takes one value');
      const options = [...el.options];
      const chosen = wanted.map(item => options.find(o => o.value === item) || options.find(o => (o.label || o.text || '').trim() === item.trim()));
      const missing = wanted.find((item, index) => !chosen[index]);
      if (missing !== undefined) return fail('BAD_PARAMS', `No option with the value or label ${JSON.stringify(missing.slice(0, 80))}`);
      for (const option of options) option.selected = chosen.includes(option);
      fire(el, 'input', 'change');
      return { kind: 'select', value: secretOf(el) ? `<redacted:${String(el.value).length}>` : el.multiple ? chosen.map(o => o.value) : el.value };
    }
    const box = checkable(el);
    if (box) {
      const on = value === true || value === 'true' ? true : value === false || value === 'false' ? false : null;
      if (on === null) return fail('BAD_PARAMS', 'A checkbox or radio takes true or false');
      const done = setChecked(el, on);
      return done.error ? done : { kind: box.type || box.getAttribute('role'), checked: on };
    }
    if (type === 'file') return fail('ELEMENT_NOT_INTERACTABLE', 'A file input: use upload');
    if (value !== null && typeof value === 'object') return fail('BAD_PARAMS', 'A text field takes a string');
    const text = String(value == null ? '' : value);
    const input = data => el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data }));
    if (el.isContentEditable) { el.focus(); el.textContent = text; input(text); return { kind: 'contenteditable' }; }
    if (!['input', 'textarea'].includes(el.localName) || el.readOnly) return fail('ELEMENT_NOT_INTERACTABLE', 'Not an editable form field');
    el.focus();
    valueSetter(el).call(el, text);
    if (text && !el.value && ['date', 'time', 'datetime-local', 'month', 'week', 'number', 'range', 'color'].includes(type)) return fail('BAD_PARAMS', `Not a valid ${type} value (the browser cleared it; a date is YYYY-MM-DD, a time HH:MM)`);
    input(type === 'password' ? null : text);
    fire(el, 'change');
    return { kind: el.localName === 'textarea' ? 'textarea' : type || 'text' };
  }
  function fill({ fields } = {}) {
    const done = fields.map(field => {
      const found = usable(field.target);
      const result = found.fail || setField(found.el, field.value);
      return result.error ? { target: field.label, ok: false, code: result.error.code, error: result.error.message } : { target: field.label, ok: true, ...result };
    });
    return { fields: done, filled: done.filter(item => item.ok).length };
  }
  function check({ target, checked = true } = {}) {
    const found = usable(target);
    if (found.fail) return found.fail;
    const item = brief(found.el);
    const done = setChecked(found.el, checked);
    return done.error ? done : { ...done, target: item };
  }
  // A paste event with the text and / or html; it runs the page's own handler, never the real clipboard.
  function paste({ target, text, html } = {}) {
    let el = document.activeElement;
    if (target) {
      const found = usable(target);
      if (found.fail) return found.fail;
      el = found.el;
      el.focus();
    }
    if (!el) return fail('ELEMENT_NOT_FOUND', 'Nothing has the focus');
    const data = new DataTransfer();
    if (text !== undefined) data.setData('text/plain', text);
    if (html !== undefined) data.setData('text/html', html);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true });
    el.dispatchEvent(event);
    return { handled: event.defaultPrevented, target: brief(el), types: [...data.types] };
  }
  // The box of an element in the viewport, scrolled into view (shot --target).
  function rect({ target } = {}) {
    const found = usable(target);
    if (found.fail) return found.fail;
    const box = found.el.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height };
  }
  const centre = el => { const box = el.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
  // The points of a drag: the source scrolled into view, the drop target only when it is off screen.
  function dragpoints({ target, to } = {}) {
    const source = usable(target);
    if (source.fail) return source.fail;
    const point = Number.isFinite(to.x) && Number.isFinite(to.y) && !to.ref && !to.selector && !to.text;
    const drop = point ? null : usable(to, { scroll: false });
    if (drop && drop.fail) return drop.fail;
    const where = () => ({ from: centre(source.el), to: drop ? centre(drop.el) : { x: to.x, y: to.y } });
    const inside = p => p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight;
    let points = where();
    if (drop && !inside(points.to)) { drop.el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); points = where(); }
    if (!inside(points.from) || !inside(points.to)) return fail('ELEMENT_NOT_INTERACTABLE', 'The source and the target do not fit in the viewport together; scroll, or drag in steps');
    return { ...points, html5: Boolean(source.el.closest('[draggable="true"]')), source: brief(source.el), target: drop ? brief(drop.el) : null };
  }
  // An HTML5 drag and drop with one DataTransfer: input sent by the debugger starts no native drag.
  function draghtml({ from, to } = {}) {
    const at = document.elementFromPoint(from.x, from.y);
    const source = (at && at.closest('[draggable="true"]')) || at;
    if (!source) return fail('ELEMENT_NOT_FOUND', 'No element at the source point');
    const data = new DataTransfer();
    const send = (type, el, p) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, dataTransfer: data }));
    if (!send('dragstart', source, from)) return { dropped: false, reason: 'the page cancelled dragstart' };
    send('drag', source, from);
    const over = document.elementFromPoint(to.x, to.y);
    if (!over) return fail('ELEMENT_NOT_FOUND', 'No element at the target point');
    send('dragenter', over, to);
    const accepted = !send('dragover', over, to);
    if (accepted) send('drop', over, to);
    send('dragend', source, to);
    return accepted ? { dropped: true } : { dropped: false, reason: 'the target did not accept the drop (no dragover handler called preventDefault)' };
  }
  // The file input is marked so that the debugger, which works in the page's own world, can find it.
  function uploadmark({ target, marker, count } = {}) {
    const found = find(target);
    if (found.fail) return found.fail;
    const el = found.el;
    if (!el || el.localName !== 'input' || el.type !== 'file') return fail('ELEMENT_NOT_INTERACTABLE', 'Not a file input (input type=file)');
    if (count > 1 && !el.multiple) return fail('BAD_PARAMS', 'This file input takes one file');
    el.setAttribute('data-tagent-upload', marker);
    return brief(el);
  }
  function uploadunmark({ marker } = {}) {
    for (const el of document.querySelectorAll(`[data-tagent-upload="${marker}"]`)) el.removeAttribute('data-tagent-upload');
    return {};
  }
  // shot --annotate: the refs of the last snapshot as boxes over the page, for the moment of the picture.
  function unannotate() { document.querySelectorAll('[data-tagent-overlay=""]').forEach(node => node.remove()); return {}; }
  function annotate() {
    unannotate();
    const layer = document.createElement('div');
    layer.setAttribute('data-tagent-overlay', '');
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:none;';
    let annotated = 0;
    for (const ref of state.last) {
      const held = state.refs.get(ref);
      const el = held && held.deref();
      if (!el || !el.isConnected || !visible(el)) continue;
      const box = el.getBoundingClientRect();
      const x = box.x + scrollX;
      const y = box.y + scrollY;
      const frame = document.createElement('div');
      frame.style.cssText = `position:absolute;box-sizing:border-box;left:${x}px;top:${y}px;width:${box.width}px;height:${box.height}px;border:2px solid #e91e63;border-radius:2px;`;
      const label = document.createElement('div');
      label.textContent = ref;
      label.style.cssText = `position:absolute;left:${x}px;top:${Math.max(0, y - 16)}px;font:bold 11px/16px monospace;color:#fff;background:#e91e63;padding:0 4px;border-radius:2px;white-space:nowrap;`;
      layer.append(frame, label);
      if (++annotated >= 500) break;
    }
    document.documentElement.appendChild(layer);
    return { annotated };
  }
  // page.wait: the selector, the text or the address, looked for in the document, open shadow roots and same-origin frames.
  function waitcheck({ selector, text, url_includes: part } = {}) {
    const norm = value => String(value == null ? '' : value).replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
    const want = text ? norm(text) : '';
    const roots = [document];
    const walk = root => {
      for (const el of root.querySelectorAll('*')) {
        if (roots.length >= 200) return;
        let inner = el.shadowRoot;
        if (!inner && (el.localName === 'iframe' || el.localName === 'frame') && visible(el)) { try { inner = el.contentDocument; } catch { inner = null; } }
        if (inner) { roots.push(inner); walk(inner); }
      }
    };
    if (selector || text) walk(document);
    let found = false;
    try { found = Boolean(selector) && roots.some(root => [...root.querySelectorAll(selector)].some(visible)); } catch { return fail('BAD_PARAMS', 'The selector is not valid'); }
    if (found) return { matched: 'selector' };
    const textOf = root => (root.nodeType === 9 ? (root.body || root.documentElement).innerText : [...root.childNodes].map(n => (n.nodeType === 3 ? n.textContent : n.nodeType === 1 && visible(n) ? n.innerText || n.textContent : '')).join(' '));
    if (want && roots.some(root => norm(textOf(root)).includes(want))) return { matched: 'text' };
    if (part && location.href.includes(part)) return { matched: 'url' };
    return { matched: null };
  }
  const viewport = () => ({ width: innerWidth, height: innerHeight, device_scale_factor: devicePixelRatio });
  globalThis.__taBridge = { snapshot, query, locate, inspect, focus, select, hit, fill, check, paste, dragpoints, draghtml, uploadmark, uploadunmark, annotate, unannotate, waitcheck, viewport, rect };
  return globalThis.__taBridge;
}.toString();

// The source of one call: `(<lib>)().<name>(<json arguments>)`.
function call(name, args) {
  if (!/^[a-z]+$/.test(name)) throw new Error('Unknown page function');
  return `(${LIB})().${name}(${JSON.stringify(args === undefined ? {} : args)})`;
}

module.exports = { LIB, call };
