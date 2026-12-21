'use strict';
// Item 2.2: the scripts that run inside a page for the bridge commands (snapshot, query, finding a target, inspecting it). Each is plain source
// text; the host (bridge-host.js) runs it in an isolated world of the tab (webContents.executeJavaScriptInIsolatedWorld), so the page's own
// scripts can neither see nor change the refs, and a page cannot call into this code. Every answer is JSON data; a problem is
// { error: { code, message } } with the codes of the v1 wire (REF_NOT_FOUND, ELEMENT_NOT_FOUND, ELEMENT_NOT_INTERACTABLE, BAD_PARAMS).
// "Built: the bridge client (item 2.2)" in docs/design/browser-app-engine-connection.md. Item 2.3 replaces the weaker parts with CDP.

// The library, run inside the page. It keeps the refs of the last snapshot in a Map of its own world.
const LIB = function lib() {
  if (globalThis.__taBridge) return globalThis.__taBridge;
  const state = { refs: new Map(), next: 1 };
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
  const rootOf = selector => {
    if (!selector) return document.body || document.documentElement;
    try { return document.querySelector(selector); } catch { return null; }
  };
  function snapshot({ mode = 'outline', selector = null, filter = null, maxBytes = 200000 } = {}) {
    const root = rootOf(selector);
    if (!root) return fail('ELEMENT_NOT_FOUND', `Nothing matches ${selector}`);
    const out = { url: location.href, title: document.title, viewport: { w: innerWidth, h: innerHeight } };
    let truncated = false;
    if (mode === 'text') { const text = root.innerText || ''; truncated = text.length > maxBytes; return { ...out, text: text.slice(0, maxBytes), truncated }; }
    if (mode === 'html') { const html = root.outerHTML || ''; truncated = html.length > maxBytes; return { ...out, html: html.slice(0, maxBytes), truncated }; }
    state.refs = new Map();
    state.next = 1;
    const elements = [];
    for (const el of root.querySelectorAll(INTERACTIVE)) {
      if (!visible(el)) continue;
      if (filter === 'interactive' && el.disabled) continue;
      const ref = `e${state.next++}`;
      state.refs.set(ref, new WeakRef(el));
      elements.push({ ref, ...describe(el) });
      if (elements.length >= 400) { truncated = true; break; }
    }
    return { ...out, elements, truncated };
  }
  function query({ selector, all = false, limit = 20 } = {}) {
    let found;
    try { found = all ? [...document.querySelectorAll(selector)] : [document.querySelector(selector)].filter(Boolean); } catch { return fail('BAD_PARAMS', 'The selector is not valid'); }
    const elements = [];
    for (const el of found.slice(0, Math.max(1, limit))) {
      const ref = `e${state.next++}`;
      state.refs.set(ref, new WeakRef(el));
      elements.push({ ref, ...describe(el), text: clip(el.innerText || el.textContent, 200) });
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
  function inspect({ target } = {}) {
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
      secret: tag === 'input' && (el.type === 'password' || /\b(cc-|one-time-code|current-password|new-password)/.test(el.autocomplete || '')),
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
  globalThis.__taBridge = { snapshot, query, locate, inspect, focus, select };
  return globalThis.__taBridge;
}.toString();

// The source of one call: `(<lib>)().<name>(<json arguments>)`.
function call(name, args) {
  if (!/^[a-z]+$/.test(name)) throw new Error('Unknown page function');
  return `(${LIB})().${name}(${JSON.stringify(args === undefined ? {} : args)})`;
}

module.exports = { LIB, call };
