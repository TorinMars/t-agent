// The mind map view: the list of maps and the editor around one map. Plain DOM (the page's React bundle is not available here and would cost more than this file).
import { PATHS } from '../h5-shell/Icons.jsx';
import { readShared, writeShared } from '../h5-shell/shared-store.mjs';
import { shortName, tagColor } from '../h5-shell/task-order.mjs';
import { localGet, localSet } from '../h5-shell/local-keys.mjs';
import { createEditor } from './editor.js';
import { createSaver } from './saver.mjs';
import { blankDoc, countTopics, sanitizeDoc, withoutTaskLinks, DocError } from './doc.mjs';
import { REASON_MAX, clipTaskTitle, filterTasks, saveBody, statusText } from './task-badge.mjs';
import { topicLabel } from './topic-menu.mjs';
import { buildXmind, describeLost, XmindError, XMIND_LIMITS } from './xmind.mjs';
import { FormatError, docFromNodes, firstRootTitle, importFile, parseOutline, toFreeMind, toMarkdown, toOpml, toOutlineText } from './formats.mjs';
import { PasteError, topicsFromClipboard } from './clipboard.mjs';
import { createNotePanel } from './note-panel.js';
import { createSessionPanel } from './session-panel.js';
import { createPathRow } from './path-row.mjs';
import { LAST_KEY, VIEWS_KEY, formatLast, parseLast, parseViews, rememberView, resolveLast, viewOf } from './view-memory.mjs';
import mapTitle from '../../lib/mindmap-title.js';
import { agoWords } from '../h5-shell/ago.mjs';

const tr = text => (typeof I18n !== 'undefined' ? I18n.t(text) : text);
// The person's own words inside a translated sentence or a dialog's title (I18n.keep, public/js/i18n.js).
const keep = value => (typeof I18n !== 'undefined' && I18n.keep ? I18n.keep(value) : value);
// The services whose maps are listed (`sources` of the mount options, in the one order of devices, by name): { key, label, base, online, instanceId }.
// `label` is the device's name (this machine's engine name too); `base` is where that service's maps are (`/api/mindmaps` here,
// `/api/remote-servers/:id/mindmaps` for a connected service, same shapes); `instanceId` gives its tag the colour it has in the task list. Without the
// option the view shows this machine only.
const LOCAL_KEY = 'local';
const LOCAL_SOURCE = { key: LOCAL_KEY, label: 'This machine', local: true, base: '/api/mindmaps', online: true };
// A draft is kept per service and map. This machine keeps the key it always had, so a draft written before maps were shared still comes back; a connected
// service's key has its source key in it, and the draft itself says which service it is for (checked again when it is read).
// Kept in this browser: a draft is the copy of this browser's unsaved edits (up to DRAFT_MAX); the saved map is on its service for every device.
const DRAFT_KEY = (sourceKey, id) => (sourceKey === LOCAL_KEY ? `h5-mindmap-draft:${id}` : `h5-mindmap-draft:${sourceKey}|${id}`);
const OFFLINE_CODES = new Set(['REMOTE_OFFLINE', 'REMOTE_CONNECTION_FAILED']);
const DRAFT_MAX = 1500000; // characters; a larger map is not kept in the browser (a retry still has it in memory)
const KEEPALIVE_MAX = 60000; // bytes the browser allows in a request that outlives the page
const FLUSH_WAIT_MS = 3000;
// The machine "Create on" starts with: the one a task or map was last made on (a source key here; the shared page state keeps the instance id), the
// same on every device and engine ("Create on" in docs/design/entry-symmetry.md).
const CREATE_ON_KEY = 'h5-create-on';
const CODE_MESSAGES = {
  MINDMAP_NOT_FOUND: 'This map no longer exists',
  INVALID_MINDMAP: 'The service refused this map because its content is not valid',
  MINDMAP_TOO_LARGE: 'This map is too large to save (8 MB limit)',
  MINDMAP_LIMIT: 'No more maps can be created (limit reached)',
};
// While a map or the list is shown, the page asks this engine every POLL_MS whether the open map changed (on any engine: maps are copied to every
// linked engine, "Mind maps on the main engine" in docs/design/mind-maps.md), and reads the list again every LIST_EVERY polls.
const POLL_MS = 10000;
const LIST_EVERY = 3;
const STATE_TEXT = { saved: 'Saved', dirty: 'Saving...', saving: 'Saving...', retrying: 'Not saved, retrying...', conflict: 'Conflict: not saved', rejected: 'Not saved' };

const SHORTCUTS = [
  ['Tab', 'Add subtopic'], ['Enter', 'Add topic after'], ['Shift+Enter', 'Add topic before'], ['Mod+Enter', 'Add parent topic'],
  ['F2 / Space', 'Edit topic'], ['Delete', 'Delete topic'], ['Arrows', 'Move selection'], ['Drag on empty space', 'Select topics'], ['Scroll / Space+drag / Right-drag', 'Move the map'], ['Right-click / Long press', 'Topic menu'], ['Mod+/', 'Collapse or expand'],
  ['Mod+Z', 'Undo'], ['Mod+Shift+Z / Mod+Y', 'Redo'], ['Mod+C / X / V', 'Copy, cut, paste topics'],
  ['Mod+= / Mod+-', 'Zoom in / out'], ['Mod+0', 'Actual size'], ['Mod+9', 'Fit map'], ['F3', 'Label'], ['F4', 'Note'], ['Alt+Up / Down', 'Move topic'],
  ['Mod+B / I / E', 'In a note: bold, italic, code'], ['Mod+Shift+X', 'In a note: strikethrough'], ['Mod+K', 'In a note: link'], ['Tab / Shift+Tab', 'In a note: indent or outdent'], ['Mod+Enter / Esc', 'In a note: end the block'],
];

class ApiError extends Error {
  constructor(code, status, json) { super(code); this.code = code; this.status = status; this.json = json; }
}

async function raw(method, url, body, { keepalive = false } = {}) {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  const text = body === undefined ? undefined : JSON.stringify(body);
  if (text !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: text, keepalive: keepalive && text !== undefined && text.length <= KEEPALIVE_MAX });
  const reply = await res.text();
  let json = {};
  try { json = reply ? JSON.parse(reply) : {}; } catch { json = {}; }
  return { status: res.status, json };
}

async function call(method, url, body) {
  let answer;
  try { answer = await raw(method, url, body); } catch { throw new ApiError('NETWORK', 0, {}); }
  if (answer.status < 200 || answer.status >= 300) throw new ApiError(answer.json.error || `HTTP_${answer.status}`, answer.status, answer.json);
  return answer.json;
}

const sourceName = src => (src.local && (!src.label || src.label === LOCAL_SOURCE.label) ? tr(LOCAL_SOURCE.label) : src.label); // "This machine" only on an older server without a name
// A connected service that did not answer (the proxy says 502). This machine never answers that way.
const isOffline = error => error instanceof ApiError && (error.status === 502 || OFFLINE_CODES.has(error.code));
const isUnsupported = error => error instanceof ApiError && (error.status === 501 || error.code === 'MINDMAPS_UNSUPPORTED');

// `src`: the service the request went to, named when it is offline.
function messageFor(error, src) {
  if (error instanceof XmindError || error instanceof DocError || error instanceof FormatError || error instanceof PasteError) return tr(error.message);
  if (error instanceof ApiError) {
    if (CODE_MESSAGES[error.code]) return tr(CODE_MESSAGES[error.code]);
    if (src && !src.local && isOffline(error)) return `${tr('This service is offline:')} ${sourceName(src)}`;
    if (isUnsupported(error)) return tr('This service is too old for mind maps. Update it first.');
    if (error.code === 'NETWORK') return tr('The service cannot be reached. Try again in a moment.');
    if (error.code === 'MINDMAP_HOME_OFFLINE' && error.json && typeof error.json.message === 'string') return tr(error.json.message);
  }
  return tr('Something went wrong');
}

function normalizeSources(list) {
  if (!Array.isArray(list)) return [LOCAL_SOURCE];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item.key !== 'string' || typeof item.base !== 'string' || seen.has(item.key)) continue;
    seen.add(item.key);
    const local = item.key === LOCAL_KEY;
    out.push({ key: item.key, label: String(item.label || (local ? LOCAL_SOURCE.label : item.key)), local, base: item.base.replace(/\/+$/, ''), online: local || item.online !== false, instanceId: typeof item.instanceId === 'string' ? item.instanceId : null });
  }
  return out;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, '');
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  node.append(...children.filter(child => child != null));
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function iconNode(name, size = 24) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 1024 1024');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
function iconButton(name, label, onClick, props = {}) {
  const text = tr(label);
  return el('button', { type: 'button', class: 'mm-icon', 'aria-label': text, title: text, onClick, ...props }, iconNode(name));
}

function parseTime(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  const date = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) ? `${text.replace(' ', 'T')}Z` : text); // SQLite's UTC format, which older Safari cannot parse
  return Number.isNaN(date.getTime()) ? null : date;
}
const { clipTitle, titleAfterRootEdit } = mapTitle; // the service takes 1 to 200 characters on one line; the title follows the root topic (lib/mindmap-title.js)
const safeFileName = (title, ext = 'xmind') => `${String(title || 'Mind map').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120).trim() || 'Mind map'}.${ext}`;
// The file kinds of Import (chosen by content as well as by name, formats.mjs `importFile`) and the end of a name that is not part of the map's title.
const IMPORT_ACCEPT = '.xmind,.mm,.opml,.md,.markdown,.txt';
const IMPORT_EXT = /\.(xmind|mm|opml|md|markdown|txt)$/i;
const depthOf = node => 1 + Math.max(0, ...(node.children || []).map(depthOf));
const parseXml = text => new DOMParser().parseFromString(text, 'text/xml');
const parseHtml = text => new DOMParser().parseFromString(text, 'text/html'); // inert: no script runs and nothing is loaded

// Copy as Markdown / outline text: the async clipboard where the page may use it (https or localhost), else a hidden text field and the copy command.
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall back below */ }
  const area = el('textarea', { readonly: true, 'aria-hidden': 'true', style: 'position:fixed;left:-9999px;top:0;opacity:0' });
  area.value = text;
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}
// What the clipboard holds as HTML and as text, for Import > From the clipboard; null when the page may not read it.
async function readClipboard() {
  const clip = navigator.clipboard;
  try {
    if (clip && clip.read) {
      const forms = { custom: '', html: '', text: '' };
      for (const item of await clip.read()) {
        if (!forms.html && item.types.includes('text/html')) forms.html = await (await item.getType('text/html')).text();
        if (!forms.text && item.types.includes('text/plain')) forms.text = await (await item.getType('text/plain')).text();
      }
      return forms;
    }
    if (clip && clip.readText) return { custom: '', html: '', text: await clip.readText() };
  } catch { /* not allowed, or nothing there */ }
  return null;
}

function download(content, name, type = 'application/vnd.xmind.workbook') {
  const file = new File([content], name, { type });
  // A Home Screen app on iOS cannot follow a download link; the share sheet can save the file.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: name }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(file);
  const link = el('a', { href: url, download: name, style: 'display:none' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function mountApp(root, { start = null, onClose, notify = () => {}, onLayers = () => {}, sources: given, tasks = null, sessions = null, open: openTarget = null }) {
  let disposed = false;
  let screen = 'list';
  let current = null; // { id, src, title, editor, saver, ... } the open map and the service it is on
  // The listed services (an empty list: not known yet, the list says "Loading..."), and what each one's list is, by source key:
  // { status: 'loading' | 'ready' | 'error' | 'offline' | 'unsupported', maps, error, seq, base }. A service whose answer is 501 is left out of the list.
  let sources = given === undefined ? [LOCAL_SOURCE] : normalizeSources(given);
  const lists = new Map();
  // Where this engine keeps the maps (`sync` of its list answer, services/mindmap-sync.js): undefined until it answered, null when it does not say
  // (the sync is off, or an older server: every service is listed as before), else { enabled, engines, older, cache_only, home_name, home_online,
  // waiting, main }; `main` ({ name, self, online }) is set once a main engine is marked: the maps are kept only there. With the sync every map is in this engine's own list; a linked engine is read itself only when it is too old to keep a copy (`older`).
  let syncInfo;
  let loadSeq = 0;
  // The map that was open last (the shared page state, the same on every device): opened once the lists have answered, unless the person opened or made
  // another map first. `null` once it was used, or it is gone. "Mind maps come back as you left them" in docs/design/mind-maps.md.
  let pendingLast = parseLast(readShared(LAST_KEY));
  let createOn = null; // "Create on": the service chosen in this view; null: the one chosen last time (CREATE_ON_KEY), else the first
  let importTarget = null;
  let dialog = null; // the open dialog: { close }
  let notes = null; // the note panel, made with the view
  let dismissNaming = null; // the open "Name this link" dialog: leaving the map answers it first, so the paste is not lost
  // `options`: the notice's own, such as `action: { label, run }` (`ui.notify`).
  const say = (text, kind, options) => (options ? notify(text, kind, options) : notify(text, kind));
  root.replaceChildren();
  root.classList.add('mm');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', tr('Mind maps'));

  // ── Layers for the back gesture: closing the view, leaving the editor, closing a dialog ──
  function pushLayers() {
    const layers = [closeAll];
    if (screen === 'editor') layers.push(() => { void leaveEditor(); });
    const noteLayer = notes && screen === 'editor' ? notes.layer() : null;
    if (noteLayer) layers.push(noteLayer);
    if (dialog) layers.push(dialog.close);
    onLayers(layers);
  }
  function closeAll() { if (screen === 'editor') void leaveEditor({ thenClose: true }); else onClose(); }

  // ── Dialogs (inside the view, so the terminal and its keys stay out of it) ──
  // `menu`: an element to drop a menu from (an MD2 menu under it), or 'sheet' (a bottom sheet, on touch); the content is then a list of items.
  function openDialog(titleText, content, buttons, { onDismiss, onClosed, beforeKey, menu = null, autoFocus = 'first' } = {}) {
    if (dialog) dialog.close();
    const opener = document.activeElement;
    const sheet = menu === 'sheet';
    const box = el('div', { class: menu ? (sheet ? 'mm-sheet' : 'mm-popmenu') : 'mm-dialog' });
    const wrap = el('div', { class: menu ? (sheet ? 'mm-dialog-wrap mm-sheet-wrap' : 'mm-dialog-wrap mm-menu-wrap') : 'mm-dialog-wrap', onPointerdown: e => { if (e.target === wrap) { e.preventDefault(); dismiss(); } } }, box); // no mouse events after it: what the dismissal focused keeps the focus
    // A popup menu names its wrap as the dialog, so that a submenu beside the box is inside it.
    const named = menu && !sheet ? wrap : box;
    named.setAttribute('role', 'dialog');
    named.setAttribute('aria-modal', 'true');
    named.setAttribute('aria-label', titleText);
    const close = () => {
      if (!dialog || dialog.box !== box) return;
      dialog = null;
      wrap.remove();
      document.removeEventListener('keydown', onKey, true);
      pushLayers();
      if (onClosed) onClosed();
      if (current && current.editor && screen === 'editor') current.editor.focus();
      else if (opener && opener.focus && opener.isConnected) opener.focus();
    };
    const dismiss = () => { close(); if (onDismiss) onDismiss(); };
    function onKey(e) {
      if (beforeKey && beforeKey(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End')) {
        const items = [...box.querySelectorAll('.mm-menu-item')].filter(n => !n.disabled);
        if (!items.length) return;
        e.preventDefault();
        e.stopPropagation();
        const at = items.indexOf(document.activeElement);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
        items[next].focus();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = [...box.querySelectorAll('button, input, textarea, a[href]')].filter(n => !n.disabled);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    if (!menu || sheet) box.append(el('h2', { class: sheet ? 'mm-sheet-title' : 'mm-dialog-title', text: titleText }));
    if (content) box.append(content);
    if (buttons && buttons.length) {
      box.append(el('div', { class: 'mm-dialog-actions' }, ...buttons.map(b => el('button', { type: 'button', id: b.id, class: b.primary ? 'mm-btn mm-btn-primary' : b.danger ? 'mm-btn mm-btn-danger' : 'mm-btn', text: b.label, onClick: () => { if (b.keepOpen) b.run(close); else { close(); b.run && b.run(); } } }))));
    }
    root.append(wrap);
    if (menu && !sheet) placeMenu(box, menu);
    document.addEventListener('keydown', onKey, true);
    dialog = { box, close: dismiss };
    pushLayers();
    const input = autoFocus === 'none' ? null : box.querySelector('input, textarea');
    const first = autoFocus === 'none' ? null : input || [...box.querySelectorAll('button')].find(n => !n.disabled);
    if (first) first.focus();
    if (input && input.select) input.select();
    return { close, dismiss, box };
  }
  // Under its button, right-aligned with it when it would run off the view, and above it when there is no room below.
  function placeMenu(box, anchor) {
    const area = root.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    const width = box.offsetWidth;
    const height = box.offsetHeight;
    let left = at.left - area.left;
    if (left + width > area.width - 8) left = Math.max(8, at.right - area.left - width);
    let top = at.bottom - area.top + 4;
    if (top + height > area.height - 8) top = Math.max(8, Math.min(at.top - area.top - height - 4, area.height - height - 8));
    Object.assign(box.style, { left: `${left}px`, top: `${top}px` });
  }
  // A menu of `entries`: { header }, { divider: true }, { caption } or { id, label, hint, run, disabled, info, sub }. On touch it is a bottom sheet with
  // the hint under each name, and the entries of a `sub` under a header. Else it is a popup of one line per entry ("Menus" in docs/design/mind-maps.md):
  // the hint is the row's `title` (an `info` row shows it at the right), and a `sub` opens as a submenu beside the row.
  function openMenu(anchor, titleText, entries) {
    const sheet = matchMedia('(pointer: coarse)').matches;
    let handle = null;
    let open = null; // the open submenu: { trigger, node }
    let timer = null;
    const subs = new Map(); // row with a submenu -> its entry
    const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
    const later = (ms, run) => { cancel(); timer = setTimeout(() => { timer = null; run(); }, ms); };
    const itemsOf = node => [...node.querySelectorAll('.mm-menu-item')].filter(item => !item.disabled);
    const closeSub = (refocus = false) => {
      cancel();
      if (!open) return;
      const { trigger, node } = open;
      open = null;
      const inside = node.contains(document.activeElement);
      node.remove();
      trigger.setAttribute('aria-expanded', 'false');
      if (refocus || inside) trigger.focus();
    };
    // Beside the menu, level with its row; on the other side or higher when it would leave the view.
    const placeSub = (node, trigger) => {
      const area = root.getBoundingClientRect();
      const box = handle.box.getBoundingClientRect();
      const width = node.offsetWidth;
      let left = box.right - area.left;
      if (left + width > area.width - 8) left = Math.max(8, box.left - area.left - width);
      const top = Math.max(8, Math.min(trigger.getBoundingClientRect().top - area.top - 4, area.height - node.offsetHeight - 8));
      Object.assign(node.style, { left: `${left}px`, top: `${top}px` });
    };
    const openSub = (trigger, focus) => {
      cancel();
      if (!open || open.trigger !== trigger) {
        closeSub();
        const entry = subs.get(trigger);
        const node = el('div', { class: 'mm-popmenu mm-submenu', onPointerenter: cancel },
          el('div', { class: 'mm-menu', role: 'menu', 'aria-label': tr(entry.label) }, ...entry.sub.filter(Boolean).map(render)));
        handle.box.after(node);
        open = { trigger, node };
        trigger.setAttribute('aria-expanded', 'true');
        placeSub(node, trigger);
        fullText(node);
      }
      if (focus) { const [first] = itemsOf(open.node); if (first) first.focus(); }
    };
    function render(entry) {
      if (entry.header) return el('div', { class: 'mm-menu-header', role: 'presentation', text: tr(entry.header) });
      if (entry.divider) return el('div', { class: 'mm-menu-divider', role: 'separator' });
      if (entry.caption) return el('p', { class: 'mm-menu-caption', text: tr(entry.caption) });
      // `raw`: the words are the person's own (a task's title) or already translated.
      const words = text => (entry.raw ? text : tr(text));
      const hint = entry.hint ? words(entry.hint) : '';
      const label = el('span', { class: 'mm-menu-label', text: words(entry.label) });
      const shown = hint && (sheet || entry.info) ? el('span', { class: 'mm-menu-hint', text: hint }) : null;
      const props = { type: 'button', class: `mm-menu-item mm-menu-item2${entry.danger ? ' mm-menu-danger' : ''}`, role: 'menuitem', id: entry.id, disabled: Boolean(entry.disabled), translate: entry.raw ? 'no' : false,
        title: !sheet && hint ? (entry.info ? `${label.textContent}\n${hint}` : hint) : false };
      if (entry.sub) {
        const trigger = el('button', { ...props, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onClick: () => openSub(trigger, true),
          onPointerenter: e => { if (e.pointerType === 'mouse') later(150, () => openSub(trigger, false)); },
          onPointerleave: () => { if (!open) cancel(); } },
        label, el('span', { class: 'mm-menu-chevron', 'aria-hidden': 'true' }, iconNode('treeChevron', 12)));
        subs.set(trigger, entry);
        return trigger;
      }
      return el('button', { ...props, onClick: () => { handle.close(); entry.run(); },
        onPointerenter: e => { if (open && !open.node.contains(e.currentTarget)) later(300, () => closeSub()); else cancel(); } }, label, shown);
    }
    // A name (or an info row's hint) that the popup cuts with an ellipsis is whole in the row's title.
    function fullText(node) {
      if (sheet) return;
      for (const item of node.querySelectorAll('.mm-menu-item')) {
        const label = item.querySelector('.mm-menu-label');
        if (label && label.scrollWidth > label.clientWidth && !item.title.startsWith(label.textContent)) item.title = item.title ? `${label.textContent}\n${item.title}` : label.textContent;
      }
    }
    // The keys of a submenu: ArrowRight opens it, ArrowLeft and Escape close it alone; the arrows walk inside it.
    const beforeKey = e => {
      const at = document.activeElement;
      const take = () => { e.preventDefault(); e.stopPropagation(); return true; };
      if (e.key === 'ArrowRight' && subs.has(at)) { openSub(at, true); return take(); }
      if (!open) return false;
      if (e.key === 'Escape' || e.key === 'ArrowLeft') { closeSub(true); return take(); }
      if (!open.node.contains(at)) {
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) closeSub();
        return false;
      }
      if (e.key === 'Tab') { closeSub(true); return take(); }
      const items = itemsOf(open.node);
      const i = items.indexOf(at);
      const next = { ArrowDown: (i + 1) % items.length, ArrowUp: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
      if (next === undefined) return false;
      items[next].focus();
      return take();
    };
    const listed = entries.filter(Boolean).flatMap(entry => (sheet && entry.sub ? [{ header: entry.label }, ...entry.sub] : [entry]));
    const list = el('div', { class: 'mm-menu', role: 'menu', 'aria-label': titleText }, ...listed.map(render));
    handle = openDialog(titleText, list, [], { menu: sheet ? 'sheet' : anchor, beforeKey, onClosed: cancel });
    fullText(handle.box);
    return handle;
  }
  const confirmDialog = (titleText, message, label, run) => openDialog(titleText, el('p', { class: 'mm-dialog-text', text: message }), [{ label: tr('Cancel') }, { label, danger: true, run }]);
  function promptDialog(titleText, value, label, run, { multiline = false, placeholder = '' } = {}) {
    const input = multiline
      ? el('textarea', { class: 'mm-input', rows: '6', placeholder })
      : el('input', { class: 'mm-input', type: 'text', placeholder });
    input.value = value;
    const submit = close => { const text = input.value; close(); run(text); };
    let handle = null;
    if (!multiline) input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); submit(handle.close); } });
    handle = openDialog(titleText, input, [{ label: tr('Cancel') }, { label, primary: true, keepOpen: true, run: submit }]);
    return handle;
  }

  // The name of a pasted link ("Naming a pasted link" in docs/design/mind-maps.md). `done` is called once: with the name, or with null for the address
  // alone (any way of leaving the dialog). A callback and not a promise: the editor acts within the same key press or tap, and before it is destroyed.
  function linkNameDialog(url, { initial = '' } = {}, done) {
    let answered = false;
    const answer = name => { if (!answered) { answered = true; dismissNaming = null; done(name); } };
    const input = el('input', { class: 'mm-input', type: 'text', id: 'mm-link-name', placeholder: tr('Link name'), 'aria-label': tr('Link name') });
    input.value = initial;
    const submit = close => { const name = input.value; close(); answer(name); };
    let handle = null;
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); submit(handle.close); } });
    const address = el('p', { class: 'mm-dialog-caption mm-naming-url', id: 'mm-link-url', title: url, translate: 'no', text: url });
    handle = openDialog(tr('Name this link'), el('div', { class: 'mm-naming' }, address, input), [
      { id: 'mm-link-plain', label: tr('Paste address only'), run: () => answer(null) },
      { id: 'mm-link-add', label: tr('Add'), primary: true, keepOpen: true, run: submit },
    ], { onDismiss: () => answer(null) });
    dismissNaming = handle.dismiss;
  }

  // ── List ──
  const rows = el('div', { class: 'mm-rows' });
  const importButton = iconButton('Import', 'Import', () => openImport(), { id: 'mm-import', 'aria-haspopup': 'menu' });
  const fileInput = el('input', { type: 'file', class: 'mm-file', tabindex: '-1', 'aria-hidden': 'true', onChange: onFilePicked });
  if (!matchMedia('(pointer: coarse)').matches) fileInput.setAttribute('accept', IMPORT_ACCEPT); // on a phone a file type the system does not know could not be chosen at all
  // "Create on" (the same idea and words as the New task form of the task list): only when more than one service can take a new map.
  const createSelect = el('select', { id: 'mm-create-on', class: 'mm-select', 'aria-label': tr('Create on'), onChange: () => { createOn = createSelect.value; } });
  const createRow = el('label', { class: 'mm-on', hidden: true }, el('span', { class: 'mm-on-label', text: tr('Create on') }), createSelect);
  let createSig = '';
  const listView = el('section', { class: 'mm-view mm-list' },
    el('header', { class: 'mm-top' },
      start, // the page's own node at the left end (a phone's menu button, MindmapLayer.jsx)
      iconButton('close', 'Close', () => closeAll(), { id: 'mm-close' }),
      el('h1', { class: 'mm-heading', text: tr('Mind maps') }),
      importButton,
      iconButton('add', 'New map', () => { void createMap(); }, { id: 'mm-new' })),
    createRow, rows, fileInput, el('div', { class: 'mm-drop', 'aria-hidden': 'true' }, el('span', { text: tr('Drop a file here to import') })));
  // A file dropped on the list is imported, as with From a file.
  const hasFiles = e => Boolean(e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files'));
  listView.addEventListener('dragover', e => { if (!hasFiles(e) || dialog) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; listView.dataset.drop = '1'; });
  listView.addEventListener('dragleave', e => { if (!listView.contains(e.relatedTarget)) delete listView.dataset.drop; });
  listView.addEventListener('drop', e => {
    delete listView.dataset.drop;
    if (!hasFiles(e) || dialog) return;
    e.preventDefault();
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) void importPicked(file, createTarget());
  });

  const sourceByKey = key => sources.find(src => src.key === key) || null;
  const listOf = src => lists.get(src.key) || { status: 'loading', maps: [] };
  const syncOn = () => Boolean(syncInfo && syncInfo.enabled);
  // The services whose maps are listed: this engine first alone (until it says whether it keeps every map), then with the sync this engine and the
  // older linked engines, without it every service.
  function listedSources() {
    if (syncInfo === undefined) return sources.filter(src => src.local);
    if (!syncOn()) return sources;
    const older = new Set(Array.isArray(syncInfo.older) ? syncInfo.older : []);
    return sources.filter(src => src.local || (src.instanceId && older.has(src.instanceId)));
  }
  // The services a map can be created on: online, and its list answered (so it is known to have maps at all). This machine always. With the sync
  // only this engine: a map made here is on every engine, so there is no "Create on".
  const createTargets = () => (syncOn() ? sources.filter(src => src.local)
    : listedSources().filter(src => (src.local ? listOf(src).status !== 'unsupported' : src.online && listOf(src).status === 'ready')));
  function createTarget() {
    const targets = createTargets();
    const last = createOn === null ? readShared(CREATE_ON_KEY) : null;
    return targets.find(src => src.key === createOn) || targets.find(src => src.key === last) || targets[0] || sourceByKey(LOCAL_KEY) || LOCAL_SOURCE;
  }
  // A map made on `src`: the next "Create on" starts there, here and on every other device (only when there was a choice).
  const noteCreated = src => { if (createTargets().length > 1) writeShared(CREATE_ON_KEY, src.key); };
  function updateCreateOn() {
    const targets = createTargets();
    const picked = createTarget();
    const sig = JSON.stringify([targets.map(src => [src.key, sourceName(src)]), picked.key]);
    if (sig === createSig) return; // rebuilding the options would close a select that is open
    createSig = sig;
    createSelect.replaceChildren(...targets.map(src => el('option', { value: src.key, translate: src.local ? false : 'no', text: sourceName(src) })));
    createSelect.value = picked.key;
    createRow.hidden = targets.length < 2;
  }

  // Reads one service's list. Each fails on its own: a slow or offline one neither delays nor blanks the others, and a late answer of an older read is ignored.
  async function loadSource(src) {
    const seq = (loadSeq += 1);
    const before = lists.get(src.key);
    if (!src.online) { lists.set(src.key, { status: 'offline', maps: [], seq, base: src.base }); renderList(); return; }
    // A list already shown stays while it is read again, so a rename or a return from the editor does not flash "Loading...".
    lists.set(src.key, before && before.status === 'ready' && before.base === src.base ? { ...before, seq } : { status: 'loading', maps: [], seq, base: src.base });
    renderList();
    let next;
    let sync = null;
    try {
      const answer = await call('GET', src.base);
      next = { status: 'ready', maps: Array.isArray(answer.maps) ? answer.maps : [] };
      sync = answer.sync && typeof answer.sync === 'object' ? answer.sync : null;
    } catch (error) {
      next = isUnsupported(error) ? { status: 'unsupported', maps: [] }
        : !src.local && isOffline(error) ? { status: 'offline', maps: [] }
          : { status: 'error', maps: [], error };
    }
    const now = lists.get(src.key);
    if (disposed || !now || now.seq !== seq || !sourceByKey(src.key)) return;
    lists.set(src.key, { ...next, seq, base: src.base });
    if (src.local) noteSync(next.status === 'ready' ? sync : (syncInfo || null));
    renderList();
    tryRestore();
  }
  // This engine said where it keeps the maps: the services listed follow (an older engine that came into view is read).
  function noteSync(sync) {
    const before = JSON.stringify(listedSources().map(src => src.key));
    syncInfo = sync;
    if (JSON.stringify(listedSources().map(src => src.key)) === before) return;
    for (const src of listedSources()) if (!src.local && !lists.has(src.key)) void loadSource(src);
  }
  // Opens the map that was open last, when the lists say where it is; the list stays when it is gone (its engine offline, or deleted).
  function tryRestore() {
    if (!pendingLast || disposed || screen !== 'list' || current) return;
    const result = resolveLast(pendingLast, listedSources(), lists);
    if (result.state === 'wait') return;
    const ref = pendingLast;
    pendingLast = null;
    if (result.state === 'open') void openMap(result.src, ref.id);
  }
  function loadList() {
    renderList();
    return Promise.all(listedSources().map(src => loadSource(src)));
  }
  // The list is read again when it comes into view (the page visible again), so a map made elsewhere shows up then.
  const refreshList = () => { if (!disposed && listShown()) void loadList(); };
  // A map made here (New map, an import, a new copy) is in the list at once, and a list read in the background
  // confirms it (and adds what only the service knows, such as "edited on"). The read is newer than any read started before the map was made, so an
  // answer from before the create is ignored ("List after a create" in docs/design/mind-maps.md).
  function addCreated(src, created) {
    const list = lists.get(src.key);
    if (list && list.status === 'ready' && created && typeof created.id === 'string') {
      let size = 0;
      try { size = new Blob([JSON.stringify(created)]).size; } catch { size = 0; }
      const summary = { id: created.id, title: created.title, revision: created.revision, created_at: created.created_at, updated_at: created.updated_at, size };
      lists.set(src.key, { ...list, maps: [summary, ...list.maps.filter(map => map.id !== created.id)] });
    }
    if (sourceByKey(src.key)) void loadSource(src); else renderList();
  }
  // The open map's title changed here: its row says so before the list is read again (the full-window list too, shown on the way back).
  function patchListed(state) {
    const list = lists.get(state.src.key);
    if (!list || !Array.isArray(list.maps)) return;
    let found = false;
    const maps = list.maps.map(map => { if (map.id !== state.id) return map; found = true; return { ...map, title: state.title }; });
    if (found) lists.set(state.src.key, { ...list, maps });
  }

  // The engine tag of a row (`tagged`: more than one service is listed): the device's name cut to 8 characters in the colour its instance id gives it in
  // the task list (task-order.mjs), muted when the service is offline.
  function tagOf(src) {
    const { index, color, background } = tagColor(src.instanceId);
    const name = sourceName(src);
    return el('span', { class: 'mm-row-tag', translate: 'no', title: name, 'data-source': src.key, 'data-color': String(index), style: `color:${color};background:${background}`, text: shortName(name) });
  }
  // With the sync the map is on every engine, so its tag says where it was edited last (the same tag, coloured by that engine's instance id).
  function editedTag(map) {
    const name = typeof map.by_name === 'string' && map.by_name ? map.by_name : null;
    if (!name) return null;
    const { index, color, background } = tagColor(map.by || null);
    const title = `${tr('Edited on')} ${name}`;
    return el('span', { class: 'mm-row-tag', translate: 'no', title, 'aria-label': title, 'data-edited': map.by || '', 'data-color': String(index), style: `color:${color};background:${background}`, text: shortName(name) });
  }
  function mapRow(src, map, tagged = false) {
    const when = parseTime(map.updated_at);
    const meta = when ? tr('Edited {1}').replace('{1}', agoWords(when.toISOString(), tr)) : '';
    const ref = `${src.key}|${map.id}`;
    const tag = !tagged ? null : src.local && syncOn() ? editedTag(map) : tagOf(src);
    return el('div', { class: 'mm-row', role: 'listitem', 'data-source': src.key, 'data-id': map.id, 'data-ref': ref },
      el('button', { type: 'button', class: 'mm-row-open', 'data-part': 'open', onClick: () => { void openMap(src, map.id); } },
        el('span', { class: 'mm-row-title', translate: 'no', title: map.title || tr('Untitled map'), text: map.title || tr('Untitled map') }),
        el('span', { class: 'mm-row-line' }, tag, el('span', { class: 'mm-row-meta', translate: 'no', text: meta }))),
      iconButton('taskMore', `More actions for ${map.title ? keep(map.title) : tr('Untitled map')}`, e => rowMenu(e.currentTarget, src, map), { 'data-part': 'more', 'aria-haspopup': 'menu' }));
  }
  // One "more" button per row, so Delete is not one stray tap away.
  function rowMenu(anchor, src, map) {
    openMenu(anchor, map.title ? keep(map.title) : tr('Untitled map'), [
      { id: 'mm-row-rename', label: 'Rename', run: () => renameMap(src, map) },
      { id: 'mm-row-delete', label: 'Delete', danger: true, run: () => deleteMap(src, map) },
    ]);
  }
  const note = (text, extra = '') => el('p', { class: `mm-note${extra}`, text });
  const retry = src => el('button', { type: 'button', class: 'mm-btn mm-retry', text: tr('Try again'), onClick: () => { void loadSource(src); } });

  // One list of the maps of every listed service, the last edited first ("Mind maps in one list" in docs/design/entry-symmetry.md): each row with its
  // engine tag when more than one service is listed, no group per service and no place of its own for this machine, so the page of every engine shows
  // the same list. A service that cannot list its maps now says so in one line under the list (its name, and "Loading...", "Offline" or the error
  // with Try again), in the one order of devices.
  const editedAt = map => { const when = parseTime(map.updated_at); return when ? when.getTime() : 0; };
  function renderList() {
    updateCreateOn();
    // The focus stays on the same button of the same row when a service's answer redraws the list.
    const active = document.activeElement;
    const focusRow = active && rows.contains(active) && active.closest('.mm-row');
    const focus = focusRow ? [focusRow.dataset.ref, active.dataset.part] : null;
    const shown = listedSources().filter(src => listOf(src).status !== 'unsupported');
    if (!shown.length) { rows.replaceChildren(note(tr(sources.length ? 'No mind maps yet. Create one or import a file.' : 'Loading...'))); return; }
    // Tags when more than one engine is involved: several services listed, or (with the sync) more than one engine keeping the maps.
    const tagged = shown.length > 1 || (syncOn() && Array.isArray(syncInfo.engines) && syncInfo.engines.length > 1);
    const rank = new Map(shown.map((src, index) => [src.key, index]));
    const all = shown.filter(src => listOf(src).status === 'ready').flatMap(src => listOf(src).maps.map(map => ({ src, map })));
    const maps = all
      .sort((a, b) => editedAt(b.map) - editedAt(a.map) || rank.get(a.src.key) - rank.get(b.src.key) || String(a.map.id).localeCompare(String(b.map.id)));
    const waiting = shown.filter(src => listOf(src).status !== 'ready');
    const parts = [];
    // A company computer whose home is away lists the maps it has (opened here lately, or made here), and says so.
    if (syncOn() && syncInfo.cache_only && syncInfo.home_online === false && syncInfo.home_name) {
      const waitingCount = Number(syncInfo.waiting) || 0;
      const text = `${tr(`${keep(syncInfo.home_name)} can't be reached. These are the maps opened on this computer lately; changes are kept here and move to ${keep(syncInfo.home_name)} when it is back.`)}${waitingCount ? ` ${tr(`${waitingCount} changes wait.`)}` : ''}`;
      parts.push(el('p', { class: 'mm-banner', role: 'status', 'data-part': 'home-offline', text }));
    }
    // The main engine keeps the maps and cannot be reached: this engine keeps none, so the list is empty and says why (no "No mind maps yet" under it).
    const mainAway = syncOn() && Boolean(syncInfo.main) && syncInfo.main.self === false && syncInfo.main.online === false;
    if (mainAway) {
      const name = syncInfo.main.name || tr('The main engine');
      parts.push(el('p', { class: 'mm-banner', role: 'status', 'data-part': 'main-offline', text: tr(`${keep(name)}, the main engine, is offline. Mind maps open again when it is back.`) }));
    }
    if (maps.length) parts.push(el('div', { class: 'mm-section-rows', role: 'list' }, ...maps.map(({ src, map }) => mapRow(src, map, tagged))));
    else if (mainAway && !waiting.length) { /* the banner says it */ }
    else if (waiting.length === shown.length && waiting.every(src => listOf(src).status === 'loading')) parts.push(note(tr('Loading...')));
    else if (!waiting.length || !all.length) parts.push(note(tr(waiting.length ? 'No mind maps' : 'No mind maps yet. Create one or import a file.')));
    for (const src of waiting) {
      const list = listOf(src);
      const name = tagged ? el('span', { class: 'mm-source-name', translate: 'no', text: sourceName(src) }) : null;
      const line = el('p', { class: 'mm-source', 'data-source': src.key, 'data-state': list.status }, name,
        list.status === 'offline' ? el('span', { class: 'mm-source-offline', text: tr('Offline') })
          : el('span', { class: 'mm-source-state', text: list.status === 'error' ? messageFor(list.error, src) : tr('Loading...') }));
      parts.push(list.status === 'error' ? el('div', { class: 'mm-source-error' }, line, retry(src)) : line);
    }
    rows.replaceChildren(...parts);
    if (focus) {
      const row = [...rows.querySelectorAll('.mm-row')].find(node => node.dataset.ref === focus[0]);
      const button = row && row.querySelector(`[data-part="${focus[1]}"]`);
      if (button) button.focus();
    }
  }

  // The services listed changed (connected, removed, hidden or shown again, offline or back). A new one, or one that came back, is read; the rest keep their lists.
  function setSources(list) {
    const next = normalizeSources(list);
    const before = new Map(sources.map(src => [src.key, src]));
    sources = next;
    for (const key of [...lists.keys()]) if (!sourceByKey(key)) lists.delete(key);
    if (!sourceByKey(createOn)) createOn = null;
    tryRestore();
    for (const src of listedSources()) {
      const old = before.get(src.key);
      const back = old && !old.online && src.online;
      if (!old || old.base !== src.base || old.online !== src.online || !lists.has(src.key)) void loadSource(src);
      // The open map's service is back: its waiting save goes now.
      if (back && current && current.src.key === src.key && current.saver) current.saver.wake();
    }
    renderList();
  }

  async function createMap() {
    const src = createTarget();
    try {
      const title = tr('Untitled map');
      const created = await call('POST', src.base, { title });
      noteCreated(src);
      showEditor(created, src);
      addCreated(src, created);
    } catch (error) { say(messageFor(error, src), 'error'); }
  }
  function renameMap(src, map) {
    promptDialog(tr('Rename map'), map.title || '', tr('Rename'), async value => {
      const title = value.trim();
      if (!title || title === map.title) return;
      try {
        await call('PUT', `${src.base}/${encodeURIComponent(map.id)}`, saveBody({ revision: map.revision, title }));
        await loadSource(src);
      } catch (error) {
        say(error.code === 'MINDMAP_CONFLICT' ? tr('This map was changed elsewhere. The list was reloaded.') : messageFor(error, src), 'error');
        void loadSource(src);
      }
    });
  }
  function deleteMap(src, map) {
    confirmDialog(tr('Delete map'), `${tr('Delete this map? This cannot be undone.')} ${keep(map.title || '')}`, tr('Delete'), async () => {
      try {
        await call('DELETE', `${src.base}/${encodeURIComponent(map.id)}`);
        clearDraft(src.key, map.id);
        await loadSource(src);
      } catch (error) { say(messageFor(error, src), 'error'); void loadSource(src); }
    });
  }

  function onFilePicked() {
    const file = fileInput.files && fileInput.files[0];
    const src = importTarget || createTarget(); // the service chosen when Import was pressed
    importTarget = null;
    fileInput.value = '';
    if (file) void importPicked(file, src);
  }
  // A file from From a file or a drop: .xmind, FreeMind, OPML, Markdown or outline text, told apart by content as well as by name.
  async function importPicked(file, src) {
    if (file.size > XMIND_LIMITS.file) { say(tr('This file is too large'), 'error'); return; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { doc, lost, title } = importFile({ name: file.name, bytes, parseXml });
      // The name is the first root topic's text; the file name is only the last choice (`importFile` already ends with it).
      await createFromDoc(src, clipTitle(title || file.name.replace(IMPORT_EXT, '')), doc, lost);
    } catch (error) { say(messageFor(error, src), 'error'); }
  }
  // A new map on `src` with `doc`, opened at once. `lost`: what the source had that the map cannot keep, said in the message.
  async function createFromDoc(src, title, doc, lost) {
    const data = { ...doc, nodeData: withoutTaskLinks(doc.nodeData) }; // an import is a copy: no task links
    const created = await call('POST', src.base, { title: title || clipTitle(doc.nodeData.topic) || tr('Imported map'), data });
    noteCreated(src);
    addCreated(src, created);
    const dropped = lost ? describeLost(lost, tr) : [];
    say(dropped.length ? `${tr('Imported.')} ${dropped.join(', ')}` : tr('Imported'), dropped.length ? 'warning' : 'success');
    await openMap(src, created.id);
  }

  function openImport() {
    openMenu(importButton, tr('Import'), [
      { id: 'mm-import-file', label: 'From a file\u2026', hint: '.xmind, .mm, .opml, .md, .txt', run: () => { importTarget = createTarget(); fileInput.click(); } },
      { id: 'mm-import-text', label: 'From text\u2026', hint: 'Paste an outline', run: () => openTextImport() },
      { id: 'mm-import-clipboard', label: 'From the clipboard', hint: 'Topics or an outline you copied', run: () => { void importClipboard(); } },
    ]);
  }
  async function importClipboard() {
    const src = createTarget();
    const forms = await readClipboard();
    let found = null;
    try { found = forms && topicsFromClipboard(forms, { parseHtml }); } catch (error) { say(messageFor(error, src), 'error'); return; }
    // The page may not read the clipboard (http, or the browser asks first and was refused): the person pastes into the text box instead.
    if (!found) { openTextImport(forms ? 'The clipboard has no topics or outline in it. Paste one here.' : 'The clipboard cannot be read here. Paste the outline into the box.'); return; }
    try { await createFromDoc(src, clipTitle(firstRootTitle(found.nodes)), docFromNodes(found.nodes, tr('Imported map')), null); } catch (error) { say(messageFor(error, src), 'error'); }
  }
  // New map from text: an outline typed or pasted, with a live count of what the map will be.
  function openTextImport(lead = 'Paste an outline: Markdown headings or lists, or lines indented with tabs or spaces.') {
    const src = createTarget();
    const input = el('textarea', { id: 'mm-import-text-input', class: 'mm-input mm-outline-input', rows: '10', spellcheck: 'false', translate: 'no', 'aria-label': tr('Outline'), placeholder: '# Q1 launch\n- Scope\n  - Login page\n- Risks' });
    const summary = el('p', { id: 'mm-import-count', class: 'mm-dialog-caption', role: 'status' });
    let doc = null;
    let name = '';
    const handle = openDialog(tr('New map from text'), el('div', { class: 'mm-import-text' }, el('p', { class: 'mm-dialog-text', text: tr(lead) }), input, summary),
      [{ label: tr('Cancel') }, { label: tr('Create map'), primary: true, keepOpen: true, run: close => {
        if (!doc) return;
        const made = doc;
        const madeName = clipTitle(name);
        close();
        void (async () => {
          try { await createFromDoc(src, madeName, made, null); } catch (error) { say(messageFor(error, src), 'error'); }
        })();
      } }]);
    const create = handle.box.querySelector('.mm-btn-primary');
    let timer = null;
    const update = () => {
      timer = null;
      doc = null;
      name = '';
      summary.textContent = '';
      summary.removeAttribute('data-error');
      if (input.value.trim()) {
        try {
          const { nodes } = parseOutline(input.value);
          if (nodes.length) { doc = docFromNodes(nodes, tr('Imported map')); name = firstRootTitle(nodes); }
        } catch (error) { summary.textContent = messageFor(error, src); summary.dataset.error = '1'; }
      }
      if (doc) {
        const topics = countTopics(doc.nodeData);
        const levels = depthOf(doc.nodeData);
        summary.textContent = [tr(topics === 1 ? '1 topic' : `${topics} topics`), tr(levels === 1 ? '1 level' : `${levels} levels`), `${tr('root:')} ${doc.nodeData.topic}`].join(' \u00b7 ');
      }
      create.disabled = !doc;
    };
    input.addEventListener('input', () => { if (timer) clearTimeout(timer); timer = setTimeout(update, 120); });
    update();
  }

  // ── Editor ──
  const titleField = el('input', { class: 'mm-title', type: 'text', translate: 'no', 'aria-label': tr('Map title'), maxlength: '200', onChange: () => commitTitle(), onKeydown: e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') titleField.blur();
    else if (e.key === 'Escape') { titleField.value = current ? current.title : ''; titleField.blur(); if (current && current.editor) current.editor.focus(); }
  } });
  const statusNode = el('span', { class: 'mm-status', role: 'status' });
  const canvas = el('div', { class: 'mm-canvas', translate: 'no' });
  const barButtons = {};
  const barButton = (key, icon, label, run) => {
    const button = iconButton(icon, label, () => run(), { id: `mm-action-${key}`, onPointerdown: e => e.preventDefault() });
    barButtons[key] = button;
    return button;
  };
  const bar = el('nav', { class: 'mm-bar', 'aria-label': tr('Map actions') },
    barButton('child', 'subnode', 'Add subtopic', () => act('addChild')),
    barButton('sibling', 'sisternode', 'Add topic after', () => act('addSibling')),
    barButton('edit', 'edit', 'Edit topic', () => act('edit')),
    barButton('delete', 'delete', 'Delete topic', () => act('remove')),
    barButton('fold', 'minusSquare', 'Collapse', () => act('toggleFold')),
    barButton('undo', 'undo', 'Undo', () => act('undo')),
    barButton('redo', 'redo', 'Redo', () => act('redo')),
    barButton('fit', 'fitWindow', 'Fit map', () => act('fit')));
  const exportButton = iconButton('export', 'Export', () => openExport(), { id: 'mm-export', 'aria-haspopup': 'menu' });
  const moreButton = iconButton('taskMore', 'More', () => openMore(), { id: 'mm-more' });
  // "A newer version was saved on <engine>", with Reload, while the open map has edits of its own that are not saved (without them it reloads by itself).
  const newerText = el('span', { class: 'mm-newer-text' });
  const newerBar = el('div', { id: 'mm-newer', class: 'mm-newer', role: 'status', hidden: true }, newerText,
    el('button', { type: 'button', id: 'mm-newer-reload', class: 'mm-text-btn', text: tr('Reload the newer version'), onClick: () => { if (current) void reloadMap(current); } }));
  const editorView = el('section', { class: 'mm-view mm-editor', hidden: true },
    el('header', { class: 'mm-top' },
      iconButton('back', 'Back to the list', () => { void leaveEditor(); }, { id: 'mm-back' }),
      titleField, statusNode, exportButton, moreButton),
    newerBar, canvas, bar);
  root.append(listView, editorView);
  // The note panel of the open map (note-panel.js): it puts the canvas and itself side by side.
  notes = createNotePanel({ root, editorView, canvas, newerBar, el, tr, say, copyText, openDialog, pushLayers, current: () => current, editing: () => screen === 'editor', dialog: () => dialog });

  // What is shown: the list or the editor.
  function layout() {
    listView.hidden = screen === 'editor';
    editorView.hidden = screen !== 'editor';
  }
  layout();

  function act(name) { if (current && current.editor) current.editor.actions[name](); }
  // "Picture…" of the More menu: the way on a phone, where a topic is not a place to paste into. Any picture the system offers (camera roll, files).
  const pictureInput = el('input', { type: 'file', class: 'mm-picture-file', accept: 'image/*', tabindex: '-1', 'aria-hidden': 'true', id: 'mm-picture-input', onChange: () => {
    const file = pictureInput.files && pictureInput.files[0];
    pictureInput.value = '';
    if (file && current && current.editor) void current.editor.setPicture(file);
  } });
  root.append(pictureInput);

  // The path of the selected topic ("The path of the selected topic" in docs/design/mind-maps.md), over the bottom left of the canvas.
  const pathRow = createPathRow({
    el, tr,
    pick: id => { const editor = current && current.editor; if (editor && editor.reveal(id)) editor.focus(); },
    menu: (anchor, parts) => openMenu(anchor, tr('Path'), parts.map((part, index) => ({ id: `mm-path-hidden-${index}`, raw: true, label: part.full, run: () => { const editor = current && current.editor; if (editor && editor.reveal(part.id)) editor.focus(); } }))),
  });
  const updatePath = () => { if (current && current.editor) pathRow.update(current.editor.selectedPath(), canvas.clientWidth); };
  const pathResize = new ResizeObserver(updatePath); // the window, or the note panel beside the canvas
  pathResize.observe(canvas);

  function updateBar() {
    if (!current || !current.editor) return;
    updatePath();
    const { editor } = current;
    const tpc = editor.selected();
    const node = tpc && tpc.nodeObj;
    barButtons.delete.disabled = !node || !node.parent;
    const hasChildren = Boolean(node && node.parent && node.children && node.children.length); // the central topic has no fold
    barButtons.fold.disabled = !hasChildren;
    const folded = Boolean(node && node.expanded === false);
    const label = tr(folded ? 'Expand' : 'Collapse');
    barButtons.fold.setAttribute('aria-label', label);
    barButtons.fold.title = label;
    barButtons.fold.firstChild.firstChild.setAttribute('d', PATHS[folded ? 'plusSquare' : 'minusSquare']);
    barButtons.undo.disabled = !editor.canUndo();
    barButtons.redo.disabled = !editor.canRedo();
  }

  function setStatus(state) {
    statusNode.textContent = tr(STATE_TEXT[state] || '');
    statusNode.dataset.state = state;
  }

  // The draft of a map on one service. It is used only when it says it is for that service (a draft of this machine written before sharing says nothing).
  function readDraftOf(sourceKey, id) {
    let draft = null;
    try { draft = JSON.parse(localGet(DRAFT_KEY(sourceKey, id))); } catch { return null; }
    if (!draft || typeof draft !== 'object') return null;
    const owner = draft.source === undefined ? LOCAL_KEY : draft.source;
    return owner === sourceKey && (draft.id === undefined || draft.id === id) ? draft : null;
  }
  // With the sync a map has one id on every engine, so a draft kept while the map was opened from another engine (`<source key>|<id>`, from before
  // the sync) belongs to this engine's copy of it too.
  const draftKeys = (src, id) => (src.local && syncOn() ? [LOCAL_KEY, ...sources.filter(item => !item.local).map(item => item.key)] : [src.key]);
  function readDraft(src, id) {
    for (const key of draftKeys(src, id)) {
      const draft = readDraftOf(key, id);
      if (draft) return draft;
    }
    return null;
  }
  const clearDraft = (sourceKey, id) => {
    localSet(DRAFT_KEY(sourceKey, id), null);
    if (sourceKey === LOCAL_KEY && syncOn()) for (const item of sources) if (!item.local) localSet(DRAFT_KEY(item.key, id), null);
  };
  function writeDraft(sourceKey, id, revision, title, doc) {
    try {
      const text = JSON.stringify({ source: sourceKey, id, revision, title, data: doc, at: Date.now() });
      if (text.length <= DRAFT_MAX) localSet(DRAFT_KEY(sourceKey, id), text);
    } catch { /* storage full or blocked: the retry still has the edits in memory */ }
  }

  // The zoom and position of each map, kept in this browser (they depend on the size of this screen): written when a map is left, read when it opens.
  const readViews = () => parseViews(localGet(VIEWS_KEY));
  function rememberCurrentView() {
    const state = current;
    const view = state && state.editor && state.editor.getView ? state.editor.getView() : null;
    if (!view) return;
    try { localSet(VIEWS_KEY, JSON.stringify(rememberView(readViews(), state.id, view, Date.now()))); } catch { /* storage full or blocked: the map is fitted next time */ }
  }
  // The map open now is the one to come back to (every device); only a service whose instance id is known can be named.
  const noteLast = (src, id) => { const value = formatLast(src.instanceId, id); if (value) writeShared(LAST_KEY, value); };

  // `src`: the service the map is on. Everything the editor sends goes there: saves, the check after a conflict, reload, save as a new copy.
  function showEditor(map, src, { doc: given, restored = false, draftConflict = null } = {}) {
    newerBar.hidden = true;
    let doc = given;
    try {
      if (!doc) doc = map.data ? sanitizeDoc(map.data) : blankDoc(map.title);
    } catch (error) { say(messageFor(error), 'error'); return; }
    screen = 'editor';
    pendingLast = null;
    noteLast(src, map.id);
    titleField.value = map.title || '';
    setStatus('saved');
    pushLayers();
    canvas.replaceChildren();
    pathRow.update(null);
    // `root`: the root topic's text as last seen, for the rule that the title follows the root topic while the two are the same.
    const state = { id: map.id, src: { key: src.key, label: src.label, local: src.local, base: src.base, instanceId: src.instanceId || null }, title: map.title || '', root: doc.nodeData.topic, editor: null, saver: null, leaving: false };
    current = state;
    layout();
    state.ready = startEditor(state, map, doc, { restored, draftConflict });
  }

  async function startEditor(state, map, doc, { restored, draftConflict }) {
    let editor;
    try {
      editor = await createEditor(canvas, doc, {
        t: tr,
        view: viewOf(readViews(), state.id),
        onChange: () => markChanged(state),
        onSelection: () => { if (state === current) { updateBar(); notes.follow(state); } },
        onSaveNow: () => { if (state.saver) void state.saver.flush(); },
        onOpenInfo: kind => openInfo(state, kind),
        onTopicMenu: info => { if (state === current && screen === 'editor') openTopicMenu(state, info); },
        onBack: () => { void leaveEditor(); },
        tasks,
        sessions,
        onSessionMenu: (anchor, topicId) => { if (state === current && screen === 'editor') sessionPanel.menu(state, anchor, topicId); },
        onTaskMenu: (anchor, topicId) => { if (state === current && screen === 'editor') openTaskMenu(state, anchor, topicId); },
        isBlocked: () => Boolean(dialog) || notes.holdsFocus(),
        askLinkName: linkNameDialog,
        notify: text => say(text, 'error'),
        info: text => say(text, 'success'),
      });
    } catch { say(tr('The editor could not start'), 'error'); if (state === current) void returnToList(); return; }
    if (state !== current || disposed) { editor.destroy(); return; }
    state.editor = editor;
    canvas.append(pathRow.node);
    const url = `${state.src.base}/${encodeURIComponent(state.id)}`;
    state.saver = createSaver({
      revision: map.revision,
      send: (body, options) => raw('PUT', url, saveBody(body), options),
      getSnapshot: () => ({ title: state.title, data: editor.getDoc() }),
      verify: async sent => {
        const { status, json } = await raw('GET', url);
        return status === 200 && json.title === sent.title && JSON.stringify(json.data) === JSON.stringify(sent.data);
      },
      onState: next => { if (state === current) setStatus(next); },
      onConflict: info => showConflict(state, info),
      onRejected: code => say(messageFor(new ApiError(code, 0, {})), 'error'),
      writeDraft: () => writeDraft(state.src.key, state.id, state.saver.revision, state.title, editor.getDoc()),
      clearDraft: () => clearDraft(state.src.key, state.id),
    });
    updateBar();
    if (restored) { state.saver.touch(); say(tr('Unsaved changes from this device were restored'), 'info'); }
    notes.editorReady(state);
    if (draftConflict) showDraftConflict(state, draftConflict);
  }

  function markChanged(state) {
    followRoot(state);
    if (state.saver) state.saver.touch();
    notes.mapChanged(state);
    if (state === current) updateBar();
  }
  // The title follows the root topic while the two are the same ("The title follows the root topic" in docs/design/mind-maps.md; the rule is
  // lib/mindmap-title.js, the one the server applies to a save without a title). Any change counts: an edit, undo and redo, a paste. The title is saved
  // with the map by the saver, as when it is typed in the title field.
  function followRoot(state) {
    if (!state.editor) return;
    const root = state.editor.rootText();
    if (root === state.root) return;
    const title = titleAfterRootEdit(state.title, state.root, root);
    if (clipTitle(root)) state.root = root;
    if (title === state.title) return;
    state.title = title;
    if (state !== current) return;
    if (document.activeElement !== titleField) titleField.value = title;
    patchListed(state);
  }

  function commitTitle() {
    if (!current) return;
    const value = clipTitle(titleField.value);
    if (!value) { titleField.value = current.title; return; }
    if (value === current.title) return;
    current.title = value;
    if (current.saver) current.saver.touch();
    patchListed(current);
  }

  // The copy goes to the service of the original.
  async function saveAsCopy(state, given, title) {
    try {
      const doc = given && { ...given, nodeData: withoutTaskLinks(given.nodeData) }; // the task's way back points at the first map
      const created = await call('POST', state.src.base, { title: clipTitle(`${title || tr('Untitled map')} ${tr('(copy)')}`), data: doc });
      clearDraft(state.src.key, state.id);
      await returnToList(true);
      const src = sourceByKey(state.src.key) || state.src;
      showEditor(created, src, { doc });
      addCreated(src, created);
      say(tr('Saved as a new copy'), 'success');
    } catch (error) { say(messageFor(error, state.src), 'error'); }
  }

  function showConflict(state, { gone }) {
    if (state !== current) return;
    newerBar.hidden = true;
    notes.flush(); // a copy saved from here has the text of an open note block
    const doc = state.editor ? state.editor.getDoc() : null;
    const buttons = [];
    if (!gone) buttons.push({ label: tr('Reload from the service'), run: () => { void reloadMap(state); } });
    buttons.push({ label: tr('Save as a new copy'), primary: true, run: () => { void saveAsCopy(state, doc, state.title); } });
    const message = tr(gone ? 'This map was deleted elsewhere. Your version can still be saved as a new copy.' : 'This map was changed elsewhere. Your latest changes were not saved.');
    openDialog(tr('Not saved'), el('p', { class: 'mm-dialog-text', text: message }), buttons);
  }

  function showDraftConflict(state, draft) {
    const message = tr('Unsaved changes from this device were found, but the map has changed since then.');
    openDialog(tr('Unsaved changes'), el('p', { class: 'mm-dialog-text', text: message }), [
      { label: tr('Discard my changes'), run: () => clearDraft(state.src.key, state.id) },
      { label: tr('Save mine as a new copy'), primary: true, run: () => { void saveAsCopy(state, draft.data, draft.title); } },
    ]);
  }

  // `from`: the engine a newer version came from, when the map reloads by itself.
  async function reloadMap(state, { from = null } = {}) {
    try {
      const map = await call('GET', `${state.src.base}/${encodeURIComponent(state.id)}`);
      if (state !== current) return;
      clearDraft(state.src.key, state.id);
      notes.hold(); // an open note panel comes back with the new map, with what is typed in it
      const picked = state.editor && state.editor.selectedPath(); // the same topic stays selected in the new map
      await returnToList(true);
      showEditor(map, state.src);
      const next = current;
      if (next && picked) void next.ready.then(() => { if (next === current && next.editor) next.editor.selectTopic(picked.at(-1).id); });
      if (from) say(tr(`Updated to the version saved on ${keep(from)}`), 'info');
    } catch (error) { say(messageFor(error, state.src), 'error'); }
  }

  // The open map changed (on another engine, or another page of this one): without unsaved edits here it reloads; with them the bar offers the
  // newer version (keeping on typing ends in the usual conflict, which offers a new copy). Only maps of this engine's own copy are asked about.
  async function checkNewer() {
    const state = current;
    if (!syncOn() || !state || !state.src.local || !state.saver || !state.editor || state.leaving) return;
    if (['conflict', 'rejected'].includes(state.saver.state)) return;
    let head;
    try { head = await call('GET', `${state.src.base}/${encodeURIComponent(state.id)}/head`); } catch (error) {
      if (error instanceof ApiError && error.code === 'MINDMAP_NOT_FOUND' && state === current && !state.saver.dirty) {
        say(tr(CODE_MESSAGES.MINDMAP_NOT_FOUND), 'warning');
        await returnToList();
      }
      return;
    }
    // A save of ours on its way: its answer says whether the head was ours (the same revision) or a conflict (then the conflict dialog says so).
    if (state === current && state.saver.state === 'saving') await state.saver.flush();
    if (state !== current || ['conflict', 'rejected'].includes(state.saver.state) || !(Number(head.revision) > state.saver.revision)) return;
    const from = typeof head.by_name === 'string' && head.by_name ? head.by_name : tr('another device');
    const busy = state.saver.dirty || notes.unsaved() || state.editor.isEditing() || document.activeElement === titleField || Boolean(dialog);
    if (!busy) { await reloadMap(state, { from }); return; }
    newerText.textContent = tr(`A newer version was saved on ${keep(from)}.`);
    newerBar.hidden = false;
  }
  let pollTimer = null;
  let polls = 0;
  const listShown = () => screen === 'list';
  function schedulePoll() {
    if (disposed) return;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (document.visibilityState !== 'hidden' && syncOn()) {
        polls += 1;
        await checkNewer().catch(() => {});
        const local = sources.find(src => src.local);
        if (local && listShown() && polls % LIST_EVERY === 0) await loadSource(local).catch(() => {});
      }
      schedulePoll();
    }, POLL_MS);
  }

  // Export: a file in one of the formats other mind map and outline apps open, or the whole map copied as text.
  const EXPORTS = [
    { key: 'xmind', label: 'XMind (.xmind)', hint: 'XMind 8, XMind 2020 and later', type: 'application/vnd.xmind.workbook', make: (title, data) => buildXmind({ title, data }) },
    { key: 'md', label: 'Markdown (.md)', hint: 'Headings and lists: Obsidian, Typora, Notion', type: 'text/markdown;charset=utf-8', make: (title, data) => toMarkdown([data.nodeData]) },
    { key: 'opml', label: 'OPML (.opml)', hint: 'MindNode, iThoughts, MindManager, Workflowy', type: 'text/x-opml;charset=utf-8', make: (title, data) => toOpml({ title, data }) },
    { key: 'mm', label: 'FreeMind (.mm)', hint: 'FreeMind, Freeplane', type: 'application/x-freemind;charset=utf-8', make: (title, data) => toFreeMind({ title, data }) },
    { key: 'txt', label: 'Outline text (.txt)', hint: 'One topic per line, indented with tabs', type: 'text/plain;charset=utf-8', make: (title, data) => toOutlineText([data.nodeData]) },
  ];
  function openExport() {
    if (!current || !current.editor) return;
    current.editor.finishEdit();
    const touch = matchMedia('(pointer: coarse)').matches;
    openMenu(exportButton, tr('Export'), [
      { header: 'Download' },
      ...EXPORTS.map(format => ({ id: `mm-export-${format.key}`, label: format.label, hint: format.hint, run: () => exportAs(format) })),
      { divider: true },
      { header: 'Copy' },
      { id: 'mm-copy-md', label: 'Copy as Markdown', hint: 'The whole map', run: () => { void copyMap(toMarkdown); } },
      { id: 'mm-copy-txt', label: 'Copy as outline text', hint: 'Paste into XMind, MindNode or notes', run: () => { void copyMap(toOutlineText); } },
      touch ? { caption: 'The file goes to the share sheet: save it to Files, send it, or open it in another app.' } : null,
    ]);
  }
  function exportAs(format) {
    if (!current || !current.editor) return;
    try { download(format.make(current.title, current.editor.getDoc()), safeFileName(current.title, format.key), format.type); }
    catch { say(tr('The map could not be exported'), 'error'); }
  }
  async function copyMap(make) {
    if (!current || !current.editor) return;
    const { editor } = current;
    let ok = false;
    try { ok = await copyText(make([editor.getDoc().nodeData])); } catch { ok = false; }
    if (current && current.editor === editor) editor.focus();
    say(tr(ok ? 'Copied' : 'The map could not be copied'), ok ? 'success' : 'error');
  }

  // The menu of one topic, opened by a right click or a long press ("Topic menu" in docs/design/mind-maps.md): its path, and its branch (the topic and
  // everything under it) copied or downloaded in the formats of Export. `info` comes from the editor: { anchor, title, path, doc, nodeData }.
  function openTopicMenu(state, info) {
    const touch = matchMedia('(pointer: coarse)').matches;
    const name = info.title.length > 60 ? `${info.title.slice(0, 59)}\u2026` : info.title;
    const own = taskEntries(state, info.nodeData.id);
    const bound = sessionPanel.entries(state, info.nodeData.id);
    openMenu(info.anchor, keep(name) || tr('Topic'), [
      ...(own.length ? [...own, { divider: true }] : []),
      ...(bound.length ? [...bound, { divider: true }] : []),
      { id: 'mm-topic-note', label: 'Note', hint: 'Write or read it as Markdown', run: () => openInfo(state, 'note') },
      info.done.mark !== 'hidden' ? { id: 'mm-topic-done', label: 'Mark as done', disabled: info.done.mark === 'disabled', hint: info.done.mark === 'disabled' ? 'Set a Done group first' : '', run: () => markDone(state, info.nodeData.id) } : null,
      info.done.canBeGroup ? { id: 'mm-topic-done-group', label: info.done.isGroup ? 'Stop using as the Done group' : 'Use as the Done group', run: () => { if (state.editor) state.editor.toggleDoneGroup(info.nodeData.id); } } : null,
      { divider: true },
      { id: 'mm-topic-copy-path', label: 'Copy path', run: () => { void copyTopic(state, () => info.path); } },
      { id: 'mm-topic-copy-md', label: 'Copy topic and children as Markdown', run: () => { void copyTopic(state, () => toMarkdown([info.nodeData])); } },
      { id: 'mm-topic-copy-txt', label: 'Copy topic and children as outline text', run: () => { void copyTopic(state, () => toOutlineText([info.nodeData])); } },
      { divider: true },
      { id: 'mm-topic-download', label: 'Download', sub: EXPORTS.map(format => ({ id: `mm-topic-export-${format.key}`, label: format.label, hint: format.hint, run: () => exportTopic(info, format) })) },
      touch ? { caption: 'The file goes to the share sheet: save it to Files, send it, or open it in another app.' } : null,
    ]);
  }
  // "Mark as done": the topic moves into the Done group and a notice offers to take that back.
  function markDone(state, topicId) {
    const moved = state.editor && state.editor.markDone(topicId);
    if (!moved) return;
    say(tr(`Moved to \u201c${keep(moved.name)}\u201d`), 'success', { action: { label: 'Undo', run: () => { if (state === current) moved.undo(); } } });
  }
  // ── Topics bound to sessions (docs/design/mind-map-session-links.md; session-panel.js) ──
  const sessionPanel = createSessionPanel({ sessions, el, tr, say, openDialog, openMenu, call, raw, current: () => current, sameMap: state => sameMap(state) });

  // ── Topics linked to tasks ("Topics linked to tasks" in docs/design/mind-maps.md). Everything about tasks comes through `options.tasks`. ──
  const creating = new Set(); // topic ids whose task is being made: no second one meanwhile
  // The open map may have been read again meanwhile (a newer version): the same map counts, not the same object.
  const sameMap = state => Boolean(current && current.editor && current.id === state.id && current.src.key === state.src.key);
  // The map and topic as the task side knows them, or null while the service's instance id is not known.
  function mapRef(state, topic) {
    const src = sourceByKey(state.src.key);
    const instance = (src && src.instanceId) || state.src.instanceId;
    return instance ? { instance, map: state.id, topic, title: state.title } : null;
  }
  // The page rejects with a message that is already in the person's language: it is shown as it is.
  const taskFailed = error => say((error && error.message) || tr('The task could not be updated'), 'error');
  // A task call that may throw or reject; a failure is said and what the person did to the topic stays. A success is not said here: the page's confirm and
  // send back have their own notice with Undo, which another notice would replace.
  const taskCall = run => new Promise(resolve => resolve(run())).then(() => {}, taskFailed);

  // The entries for one topic: none when the page offers no tasks now.
  function taskEntries(state, topicId) {
    if (!tasks || !tasks.available || !state.editor) return [];
    const node = state.editor.topicData(topicId);
    if (!node) return [];
    const map = mapRef(state, topicId);
    const link = { id: 'mm-task-link', label: 'Link to a task\u2026', run: () => openLinkDialog(state, topicId) };
    const ref = node.task;
    if (!ref) {
      if (!map) return [];
      return [{ id: 'mm-task-create', label: 'Create task', disabled: creating.has(topicId) || !clipTaskTitle(topicLabel(node.topic)), run: () => { void createTask(state, topicId); } }, link];
    }
    let resolved = null;
    try { resolved = tasks.resolve(ref); } catch { resolved = null; }
    const item = resolved && resolved.state !== 'missing' ? resolved.item : null;
    const status = statusText(resolved, tr);
    const info = { id: 'mm-task-info', info: true, raw: true, disabled: true, label: (item && item.title) || tr('Task'), hint: item && item.customStatus ? `${status} \u00b7 ${item.customStatus}` : status };
    const unlink = { id: 'mm-task-unlink', label: 'Unlink task', run: () => { void unlinkTask(state, topicId); } };
    if (resolved && resolved.state === 'missing') return [info, ...(map ? [link] : []), unlink];
    const review = Boolean(item && resolved.state === 'ok' && item.status === 'review');
    return [
      info,
      { id: 'mm-task-open', label: 'Open task', run: () => { void taskCall(() => tasks.open(ref)); } },
      item && item.hasSession ? { id: 'mm-task-session', label: 'Open session', run: () => { if (!tasks.openSession(ref)) say(tr('The session cannot be opened'), 'error'); } } : null,
      review ? { id: 'mm-task-confirm', label: 'Confirm done', run: () => { void taskCall(() => tasks.confirm(ref)); } } : null,
      review ? { id: 'mm-task-reject', label: 'Send back\u2026', run: () => openSendBack(ref) } : null,
      unlink,
    ].filter(Boolean);
  }
  function openTaskMenu(state, anchor, topicId) {
    const entries = taskEntries(state, topicId);
    if (entries.length) openMenu(anchor, tr('Task'), entries);
  }

  async function createTask(state, topicId) {
    const node = state.editor && state.editor.topicData(topicId);
    const map = mapRef(state, topicId);
    if (!node || !map || creating.has(topicId)) return;
    const title = clipTaskTitle(topicLabel(node.topic));
    if (!title) return;
    creating.add(topicId);
    try {
      let ref;
      // The page's own reason when it gives one (such as "waiting for the main engine").
      try { ref = await tasks.create({ title, notes: node.note || '', map }); } catch (error) { say((error && error.message) || tr('The task could not be created'), 'error'); return; }
      // The map may have been left, or the topic deleted, while the task was made: the task then loses its way back.
      const stored = sameMap(state) && await current.editor.setTask(topicId, ref);
      if (!stored) await new Promise(resolve => resolve(tasks.unlink(ref, map))).catch(() => {});
      say(tr('Task created'), 'success', { action: { label: 'Open', run: () => { void taskCall(() => tasks.open(ref)); } } });
    } finally { creating.delete(topicId); }
  }
  async function linkTask(state, topicId, ref) {
    const map = mapRef(state, topicId);
    if (!sameMap(state) || !map || !(await current.editor.setTask(topicId, ref))) return;
    await taskCall(() => tasks.link(ref, map));
  }
  async function unlinkTask(state, topicId) {
    const node = sameMap(state) ? current.editor.topicData(topicId) : null;
    const ref = node && node.task;
    if (!ref) return;
    const map = mapRef(state, topicId);
    await current.editor.setTask(topicId, null);
    if (map) await taskCall(() => tasks.unlink(ref, map));
  }

  // "Link to a task": the open tasks, filtered as the person types; Enter picks the first.
  function openLinkDialog(state, topicId) {
    const input = el('input', { id: 'mm-task-search', class: 'mm-input', type: 'search', autocomplete: 'off', placeholder: tr('Search tasks'), 'aria-label': tr('Search tasks') });
    const list = el('div', { class: 'mm-task-list', role: 'group', 'aria-label': tr('Open tasks') });
    let shown = [];
    let stop = null;
    let handle = null;
    const pick = item => { handle.close(); void linkTask(state, topicId, item.ref); };
    const draw = () => {
      let all = [];
      try { all = tasks.list() || []; } catch { all = []; }
      shown = filterTasks(all, input.value);
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.ref : null;
      list.replaceChildren(...(shown.length ? shown.map(item => el('button', { type: 'button', class: 'mm-menu-item mm-menu-item2 mm-task-pick', translate: 'no', 'data-ref': `${item.ref.instance}|${item.ref.id}`, onClick: () => pick(item) },
        el('span', { class: 'mm-menu-label', text: item.title || tr('Task') }),
        el('span', { class: 'mm-menu-hint', text: [statusText({ state: 'ok', item }, tr), item.customStatus].filter(Boolean).join(' \u00b7 ') })))
        : [el('p', { class: 'mm-dialog-caption', role: 'status', text: tr(all.length ? 'No matching tasks' : 'No open tasks') })]));
      if (focused) { const again = [...list.children].find(node => node.dataset.ref === focused); if (again) again.focus(); }
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      if (shown.length) pick(shown[0]);
    });
    const beforeKey = e => { // Up and Down walk from the search field through the tasks
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
      const items = [input, ...list.querySelectorAll('.mm-task-pick')];
      const at = items.indexOf(document.activeElement);
      if (at < 0) return false;
      e.preventDefault();
      e.stopPropagation();
      items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
      return true;
    };
    handle = openDialog(tr('Link to a task'), el('div', { class: 'mm-link-task' }, input, list), [{ label: tr('Cancel') }], { beforeKey, onClosed: () => { if (stop) stop(); stop = null; } });
    stop = tasks.subscribe ? tasks.subscribe(draw) : null;
    draw();
  }

  // "Send back" asks for a short reason.
  function openSendBack(ref) {
    const input = el('input', { id: 'mm-task-reason', class: 'mm-input', type: 'text', maxlength: String(REASON_MAX), placeholder: tr('What is still to do?'), 'aria-label': tr('Reason') });
    let handle = null;
    const send = close => {
      const reason = input.value.trim();
      if (!reason) return;
      close();
      void taskCall(() => tasks.reject(ref, reason));
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); send(handle.close); } });
    handle = openDialog(tr('Send back'), input, [{ label: tr('Cancel') }, { label: tr('Send back'), primary: true, keepOpen: true, run: send }]);
    const button = handle.box.querySelector('.mm-btn-primary');
    button.disabled = true;
    input.addEventListener('input', () => { button.disabled = !input.value.trim(); });
  }

  async function copyTopic(state, make) {
    let ok = false;
    try { ok = await copyText(make()); } catch { ok = false; }
    if (current && current.editor === state.editor && state.editor) state.editor.focus();
    say(tr(ok ? 'Copied' : 'The topic could not be copied'), ok ? 'success' : 'error');
  }
  function exportTopic(info, format) {
    const title = info.title || 'Mind map';
    try { download(format.make(title, info.doc), safeFileName(title, format.key), format.type); }
    catch { say(tr('The topic could not be exported'), 'error'); }
  }

  function openInfo(state, kind) {
    const tpc = state.editor && state.editor.selected();
    if (!tpc) return;
    const node = tpc.nodeObj;
    if (kind === 'note') notes.request(state);
    else if (kind === 'label') promptDialog(tr('Labels (comma separated)'), (node.tags || []).map(tag => (typeof tag === 'string' ? tag : tag.text)).join(', '), tr('Save'), value => { void state.editor.setInfo(tpc, { tags: value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) }); });
    else promptDialog(tr('Link (http, https or mailto)'), node.hyperLink || '', tr('Save'), value => { void state.editor.setInfo(tpc, { hyperLink: value.trim() }); });
  }

  function openMore() {
    if (!current || !current.editor) return;
    const { editor } = current;
    const item = (label, run, disabled = false) => el('button', { type: 'button', class: 'mm-menu-item', text: tr(label), disabled, onClick: () => { dialog.close(); run(); } });
    const hasSel = Boolean(editor.selected());
    // "Picture size" of a topic that has a picture: the longer side 120, 240 or 360 pixels, or the picture's own pixels (never more than that); the current one is checked.
    const sizes = editor.hasPicture() ? editor.pictureSizeChoices() : null;
    const sizeGroup = sizes ? el('div', { class: 'mm-menu-group', role: 'group', 'aria-labelledby': 'mm-size-header' },
      el('div', { class: 'mm-menu-header mm-size-header', id: 'mm-size-header', text: tr('Picture size') }),
      ...sizes.map(size => {
        const mark = el('span', { class: 'mm-check', 'aria-hidden': 'true' });
        if (size.current) mark.append(iconNode('check', 16));
        return el('button', { type: 'button', class: 'mm-menu-item mm-size-item', role: 'menuitemradio', 'aria-checked': String(size.current), 'data-size': size.key,
          onClick: () => { dialog.close(); void editor.setPictureSize(size.key); } }, mark, el('span', { text: tr(size.label) }));
      })) : null;
    // The task and session entries are the topic menu's own, in its order (tasks, sessions, then Note), so both menus use the same words. With no
    // topic selected they are listed disabled.
    const tpc = editor.selected();
    const taskOn = Boolean(tasks && tasks.available);
    const sessionOn = Boolean(sessions && sessions.available);
    const linked = tpc ? [
      ...taskEntries(current, tpc.nodeObj.id),
      ...(sessionOn ? sessionPanel.entries(current, tpc.nodeObj.id) : []),
    ] : [
      ...(taskOn ? [{ label: 'Create task', disabled: true }, { label: 'Link to a task\u2026', disabled: true }] : []),
      ...(sessionOn ? [{ label: 'Bind a session\u2026', disabled: true }] : []),
    ];
    const linkedItem = entry => {
      const words = text => (entry.raw ? text : tr(text));
      const info = entry.info && entry.hint ? el('span', { class: 'mm-menu-hint', text: words(entry.hint) }) : null;
      return el('button', { type: 'button', class: `mm-menu-item${info ? ' mm-menu-item2' : ''}`, id: entry.id || false, disabled: Boolean(entry.disabled), translate: entry.raw ? 'no' : false,
        title: entry.hint && !info ? words(entry.hint) : false, onClick: () => { dialog.close(); entry.run(); } }, el('span', { class: 'mm-menu-label', text: words(entry.label) }), info);
    };
    const list = el('div', { class: 'mm-menu' },
      ...linked.map(linkedItem),
      linked.length ? el('div', { class: 'mm-menu-divider', role: 'separator' }) : null,
      item('Note', () => act('note'), !hasSel),
      item('Labels', () => act('label'), !hasSel),
      item('Link', () => act('link'), !hasSel),
      item('Picture\u2026', () => pictureInput.click(), !hasSel),
      item('Add parent topic', () => act('addParent'), !hasSel),
      editor.hasPicture() ? item('Remove picture', () => { void editor.removePicture(); }) : null,
      sizeGroup,
      item('Copy topic', () => act('copyTopics'), !hasSel),
      item('Cut topic', () => act('cutTopics'), !hasSel),
      item('Paste topic', () => act('pasteTopics'), !hasSel),
      item('Zoom in', () => act('zoomIn')),
      item('Zoom out', () => act('zoomOut')),
      matchMedia('(pointer: coarse)').matches ? null : item('Keyboard shortcuts', openShortcuts));
    openDialog(tr('More'), list, []).box.classList.add('mm-more');
  }
  function openShortcuts() {
    const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
    const rowsList = SHORTCUTS.map(([keys, label]) => el('div', { class: 'mm-key-row' }, el('kbd', { text: tr(keys.replace(/Mod/g, apple ? 'Cmd' : 'Ctrl')) }), el('span', { text: tr(label) })));
    openDialog(tr('Keyboard shortcuts'), el('div', { class: 'mm-keys' }, ...rowsList), [{ label: tr('Close') }]);
  }

  // Saves what is pending (a short wait only) and shows the list. `silent`: a replacing open follows at once.
  async function returnToList(silent = false) {
    const state = current;
    rememberCurrentView();
    notes.mapClosed();
    if (state && state.editor) {
      if (state.saver) state.saver.dispose();
      state.editor.destroy();
    }
    current = null;
    canvas.replaceChildren();
    screen = 'list';
    layout();
    if (silent) return;
    writeShared(LAST_KEY, null); // left for the list on purpose: it opens on the list next time
    pushLayers();
    void loadList();
    const row = rows.querySelector('button, [tabindex]');
    (row || root.querySelector('#mm-new')).focus();
  }

  async function leaveEditor({ thenClose = false } = {}) {
    const state = current;
    if (!state || state.leaving) return;
    state.leaving = true;
    if (!notes.close()) { state.leaving = false; return; } // a note over its limit stays open
    if (dismissNaming) dismissNaming();
    if (state.editor) state.editor.finishEdit();
    commitTitle();
    if (state.saver && state.saver.dirty) {
      await Promise.race([state.saver.flush(), new Promise(resolve => setTimeout(resolve, FLUSH_WAIT_MS))]);
      if (state.saver.dirty && state.saver.state !== 'conflict') say(tr('Not saved yet. Your changes stay on this device and come back when you open this map again.'), 'warning');
    }
    if (thenClose) { await returnToList(true); pushLayers(); if (dialog) dialog.close(); onClose(); return; }
    await returnToList();
  }

  // Opens a map on its own service, with this device's draft of that map on that service if there is one. `fetched`: the map, when it was just read.
  let mapSeq = 0; // the latest open wins: an earlier one that answers late (the restore of the last map) is dropped
  async function openMap(src, id, fetched = null) {
    pendingLast = null; // the person's own choice wins over the map remembered
    const seq = (mapSeq += 1);
    try {
      const map = fetched || await call('GET', `${src.base}/${encodeURIComponent(id)}`);
      if (seq !== mapSeq) return;
      const draft = readDraft(src, id);
      if (!draft) { showEditor(map, src); return; }
      let doc = null;
      try { doc = sanitizeDoc(draft.data); } catch { clearDraft(src.key, id); showEditor(map, src); return; } // a draft that cannot be read must not lock the map
      if (draft.revision === map.revision) { showEditor({ ...map, title: draft.title || map.title }, src, { doc, restored: true }); return; }
      showEditor(map, src, { draftConflict: { ...draft, data: doc } });
    } catch (error) { say(messageFor(error, src), 'error'); if (screen === 'list') void loadSource(src); }
  }

  // Opens a map at a topic (a task's way back): the map as the list would open it, the topic selected, shown and in the middle. False when the map or the
  // topic is not there.
  let openSeq = 0;
  async function openAt({ instance, map, topic } = {}) {
    const seq = (openSeq += 1);
    // A later `open` has taken over: that one answers for the topic, this one reports nothing missing.
    const stale = () => disposed || seq !== openSeq;
    const taken = () => !disposed;
    if (!map) return false;
    pendingLast = null;
    // Until this engine said where it keeps the maps, the services to ask are not known (10 s at most).
    for (let i = 0; i < 200 && !stale() && (!sources.length || (syncInfo === undefined && (lists.get(LOCAL_KEY) || { status: 'loading' }).status === 'loading')); i += 1) await new Promise(resolve => setTimeout(resolve, 50));
    if (stale()) return taken();
    if (!current || current.id !== map) {
      const listed = listedSources().filter(src => src.online);
      let found = null;
      for (const src of [...listed.filter(src => src.instanceId === instance), ...listed.filter(src => src.instanceId !== instance)]) {
        try { found = { src, map: await call('GET', `${src.base}/${encodeURIComponent(map)}`) }; } catch { found = null; }
        if (stale()) return taken();
        if (found) break;
      }
      if (!found) return false;
      if (dialog) dialog.close();
      if (current) await leaveEditor(); // as when the person switches maps: what is unsaved is saved first
      if (stale()) return taken();
      if (current) return false;
      await openMap(found.src, map, found.map);
    } else if (dialog) dialog.close();
    const state = current;
    if (stale()) return taken();
    if (!state || state.id !== map) return false;
    await state.ready;
    if (stale()) return taken();
    if (current !== state || !state.editor) return false;
    return topic ? state.editor.reveal(topic) : true;
  }

  // ── Page events ──
  const onVisibility = () => {
    if (document.visibilityState !== 'hidden') { if (current && current.saver) current.saver.wake(); void checkNewer().catch(() => {}); refreshList(); return; }
    rememberCurrentView();
    notes.flush();
    if (current && current.saver) { current.editor && current.editor.finishEdit(); void current.saver.flush({ keepalive: true }); }
  };
  const onPageHide = () => { rememberCurrentView(); notes.flush(); if (current && current.saver) void current.saver.flush({ keepalive: true }); };
  const onOnline = () => { if (current && current.saver) current.saver.wake(); };
  const onListKey = e => {
    if (dialog || screen !== 'list') return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('online', onOnline);
  document.addEventListener('keydown', onListKey, true);

  pushLayers();
  void loadList();
  schedulePoll();
  root.querySelector('#mm-new').focus();
  if (openTarget) void openAt(openTarget);

  return {
    open: openAt,
    get busy() { return Boolean(current && current.saver && current.saver.dirty); },
    flush: options => { notes.flush(); return current && current.saver ? current.saver.flush(options) : Promise.resolve(); },
    setSources: list => { if (!disposed) setSources(list); },
    destroy() {
      disposed = true;
      if (pollTimer) clearTimeout(pollTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('keydown', onListKey, true);
      if (dialog) { const { close } = dialog; close(); }
      notes.destroy();
      sessionPanel.destroy(); pathResize.disconnect();
      rememberCurrentView();
      if (current && current.saver && current.saver.dirty) void current.saver.flush({ keepalive: true });
      if (current && current.saver) current.saver.dispose();
      if (current && current.editor) current.editor.destroy();
      current = null;
      root.replaceChildren();
    },
  };
}
